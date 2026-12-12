package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"time"
)

type balanceSnapshot struct {
	At   int64           `json:"at"`
	Data json.RawMessage `json:"data"`
}

const todayUsageTTL = 5 * time.Minute

type todayUsageSnapshot struct {
	Day       string   `json:"day"`
	At        int64    `json:"at"`
	Credits   *float64 `json:"credits"`
	Truncated bool     `json:"truncated,omitempty"`
}

func todayUsageFrom(out usageSummary, now time.Time) todayUsageSnapshot {
	row := todayUsageSnapshot{
		Day: now.In(beijing).Format("2006-01-02"), At: now.UnixMilli(),
		Truncated: out.Truncated || !out.validRows,
	}
	if !row.Truncated || out.knownDebits > 0 {
		row.Credits = &out.Credits
	}
	return row
}

func (s *service) cachedTodayUsage(c credential, now time.Time) *todayUsageSnapshot {
	s.balanceMu.Lock()
	defer s.balanceMu.Unlock()
	row, ok := s.todayUsageCache[stateIdentity(c)]
	if !ok || row.Day != now.In(beijing).Format("2006-01-02") || row.At > now.UnixMilli() {
		return nil
	}
	return &row
}

func (s *service) saveTodayUsage(c credential, row todayUsageSnapshot) {
	s.balanceMu.Lock()
	defer s.balanceMu.Unlock()
	if s.todayUsageCache == nil {
		s.todayUsageCache = map[string]todayUsageSnapshot{}
	}
	key := stateIdentity(c)
	if previous, ok := s.todayUsageCache[key]; ok && previous.At > row.At {
		return
	}
	if len(s.todayUsageCache) >= 128 {
		var oldest string
		for id, candidate := range s.todayUsageCache {
			if oldest == "" || candidate.At < s.todayUsageCache[oldest].At {
				oldest = id
			}
		}
		delete(s.todayUsageCache, oldest)
	}
	s.todayUsageCache[key] = row
}

func (s *service) todayUsage(cb string, c credential) response {
	s.todayUsageFetchMu.Lock()
	defer s.todayUsageFetchMu.Unlock()
	now := s.now().In(beijing)
	if row := s.cachedTodayUsage(c, now); row != nil && now.UnixMilli()-row.At < todayUsageTTL.Milliseconds() {
		return reply(200, row)
	}
	if _, ok := s.frozenAccounts()[stateIdentity(c)]; ok {
		return upstreamFailure(&wbFailure{Restricted: true})
	}
	day := now.Format("2006-01-02")
	out, failed := s.readUsage(cb, c, day+" 00:00:00", day+" 23:59:59", 0, 2)
	if failed != nil {
		return *failed
	}
	if out.restricted {
		return upstreamFailure(&wbFailure{Restricted: true})
	}
	row := todayUsageFrom(out, now)
	s.saveTodayUsage(c, row)
	return reply(200, row)
}

func (s *service) saveBalanceSnapshot(c credential, now time.Time, data json.RawMessage) {
	s.balanceMu.Lock()
	defer s.balanceMu.Unlock()
	if s.balances == nil {
		s.balances = map[string]balanceSnapshot{}
	}
	key := stateIdentity(c)
	if s.balances[key].At > now.UnixMilli() {
		return
	}
	if len(s.balances) >= 128 {
		var oldest string
		for id, row := range s.balances {
			if oldest == "" || row.At < s.balances[oldest].At {
				oldest = id
			}
		}
		delete(s.balances, oldest)
	}
	s.balances[key] = balanceSnapshot{At: now.UnixMilli(), Data: data}
}

func (s *service) balanceSnapshot(c credential) *balanceSnapshot {
	s.balanceMu.Lock()
	defer s.balanceMu.Unlock()
	row, ok := s.balances[stateIdentity(c)]
	now := s.now()
	if !ok || row.At < now.Add(-24*time.Hour).UnixMilli() || row.At > now.UnixMilli() {
		return nil
	}
	return &row
}

func readUsageLedger(path string) (map[string]usageBucket, error) {
	days := map[string]usageBucket{}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return days, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &days); err != nil {
		return nil, err
	}
	if days == nil {
		return nil, errors.New("invalid usage archive")
	}
	return days, nil
}

func (s *service) archiveUsage(c credential, rows []usageBucket) {
	if s.statePath == "" || len(rows) == 0 {
		return
	}
	s.ledgerMu.Lock()
	defer s.ledgerMu.Unlock()
	path := filepath.Join(s.statePath+".usage", stateIdentity(c)+".json")
	days, err := readUsageLedger(path)
	if err != nil {
		logf("usage archive unavailable: %v", err)
		return
	}
	now := s.now().In(beijing)
	today, first := now.Format("2006-01-02"), now.AddDate(0, 0, -180).Format("2006-01-02")
	changed := false
	for date := range days {
		if date < first || date >= today {
			delete(days, date)
			changed = true
		}
	}
	for _, row := range rows {
		if row.Name < first || row.Name >= today || days[row.Name] == row {
			continue
		}
		days[row.Name] = row
		changed = true
	}
	if changed {
		if err := writeStateFile(path, marshal(days)); err != nil {
			logf("cannot save usage archive: %v", err)
		}
	}
}

func (s *service) archivedUsage(c credential) response {
	rows := []usageBucket{}
	if s.statePath != "" {
		s.ledgerMu.Lock()
		days, err := readUsageLedger(filepath.Join(s.statePath+".usage", stateIdentity(c)+".json"))
		s.ledgerMu.Unlock()
		if err != nil {
			return failure(503, "用量账本无法读取")
		}
		now := s.now().In(beijing)
		first, today := now.AddDate(0, 0, -180).Format("2006-01-02"), now.Format("2006-01-02")
		for day, row := range days {
			if day >= first && day < today {
				rows = append(rows, row)
			}
		}
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Name > rows[j].Name })
	return reply(200, map[string]any{"days": rows})
}
