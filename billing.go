package main

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

const dateTime = "2006-01-02 15:04:05"

func value(raw json.RawMessage) (float64, bool) {
	if len(raw) == 0 {
		return 0, false
	}
	var text string
	if json.Unmarshal(raw, &text) != nil {
		text = string(raw)
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
	return n, err == nil && !math.IsNaN(n) && !math.IsInf(n, 0) && math.Abs(n) <= 1e14
}
func readNum(row map[string]json.RawMessage, keys ...string) (float64, bool) {
	for _, k := range keys {
		if n, ok := value(row[k]); ok {
			return n, true
		}
	}
	return 0, false
}
func text(raw json.RawMessage) (out string) {
	_ = json.Unmarshal(raw, &out)
	return strings.TrimSpace(out)
}
func humanTime(raw json.RawMessage) time.Time {
	if n, ok := value(raw); ok && n > 0 {
		if n < 1e11 {
			return time.Unix(int64(n), 0)
		}
		return time.UnixMilli(int64(n))
	}
	s := text(raw)
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t
	}
	t, _ := time.ParseInLocation(dateTime, s, beijing)
	return t
}

type creditPack struct {
	Name    string     `json:"name"`
	Left    float64    `json:"left"`
	Total   float64    `json:"total"`
	Expires *time.Time `json:"expires,omitempty"`
}

type creditGrant struct {
	Name    string     `json:"name"`
	At      time.Time  `json:"at"`
	Amount  float64    `json:"amount"`
	Source  string     `json:"source,omitempty"`
	Expires *time.Time `json:"expires,omitempty"`
}

func recentGrants(rows []map[string]json.RawMessage, now time.Time) ([]creditGrant, bool) {
	since := now.In(beijing).AddDate(0, 0, -6).Format("2006-01-02")
	var grants []creditGrant
	partial := false
	for _, row := range rows {
		at := humanTime(row["CreateTime"])
		amount, known := readNum(row, "CapacitySizePrecise", "CapacitySize")
		if at.IsZero() || at.After(now) {
			partial = true
			continue
		}
		if at.In(beijing).Format(time.DateOnly) < since {
			continue
		}
		if !known || amount < 0 {
			partial = true
			continue
		}
		if amount == 0 {
			continue
		}
		name := text(row["PackageName"])
		if name == "" {
			name = text(row["ProductName"])
		}
		if name == "" {
			name = "积分包"
		}
		var attributes []struct {
			Key   string
			Value string
		}
		_ = json.Unmarshal(row["AccountAttributes"], &attributes)
		grant := creditGrant{Name: name, At: at.UTC(), Amount: amount}
		for _, attr := range attributes {
			if attr.Key == "grantReason" {
				grant.Source = strings.TrimSpace(attr.Value)
				break
			}
		}
		for _, key := range []string{"DeductionEndTime", "ExpiredTime", "CycleEndTime"} {
			due := humanTime(row[key])
			if !due.IsZero() && !due.After(now.AddDate(2, 0, 0)) && (grant.Expires == nil || due.Before(*grant.Expires)) {
				utc := due.UTC()
				grant.Expires = &utc
			}
		}
		grants = append(grants, grant)
	}
	sort.SliceStable(grants, func(i, j int) bool { return grants[i].At.After(grants[j].At) })
	return grants, partial
}

func packages(rows []map[string]json.RawMessage, now time.Time) ([]creditPack, float64, bool) {
	type packageKey struct {
		name    string
		expires time.Time
	}
	groups := map[packageKey]creditPack{}
	unknown := false
	for _, row := range rows {
		cycle := humanTime(row["CycleEndTime"])
		if !cycle.IsZero() && !cycle.After(now) {
			continue
		}
		name := text(row["PackageName"])
		if name == "" {
			name = text(row["ProductName"])
		}
		if name == "" {
			name = "积分包"
		}
		cycleSize, hasCycleSize := readNum(row, "CycleCapacitySizePrecise", "CycleCapacitySize", "CycleTotalCapacity")
		cycleRemain, hasCycleRemain := readNum(row, "CycleCapacityRemainPrecise", "CycleCapacityRemain", "CycleRemainCapacity")
		cycleUsed, hasCycleUsed := readNum(row, "CycleCapacityUsedPrecise", "CycleCapacityUsed", "CycleUsedCapacity")
		grantSize, hasGrantSize := readNum(row, "CapacitySizePrecise", "CapacitySize")
		grantRemain, hasGrantRemain := readNum(row, "CapacityRemainPrecise", "CapacityRemain")
		grantUsed, hasGrantUsed := readNum(row, "CapacityUsedPrecise", "CapacityUsed")
		if end := humanTime(row["DeductionEndTime"]); !end.IsZero() && !end.After(now) {
			continue
		}
		if end := humanTime(row["ExpiredTime"]); !end.IsZero() && !end.After(now) {
			continue
		}
		if end := humanTime(row["PackageEndTime"]); !end.IsZero() && !end.After(now) {
			continue
		}
		var left, total float64
		var hasLeft, hasTotal bool
		switch {
		case hasCycleRemain:
			left, hasLeft = max(0, cycleRemain), true
		case hasCycleSize && hasCycleUsed:
			left, hasLeft = max(0, cycleSize-cycleUsed), true
		case hasGrantRemain:
			left, hasLeft = max(0, grantRemain), true
		case hasGrantSize && hasGrantUsed:
			left, hasLeft = max(0, grantSize-grantUsed), true
		}
		if !hasLeft {
			unknown = true
			continue
		} // unknown is not zero
		switch {
		case hasCycleSize:
			total, hasTotal = max(0, cycleSize), true
		case hasCycleRemain && hasCycleUsed:
			total, hasTotal = max(0, left+cycleUsed), true
		case hasGrantSize:
			total, hasTotal = max(0, grantSize), true
		case hasGrantRemain && hasGrantUsed:
			total, hasTotal = max(0, left+grantUsed), true
		}
		if !hasTotal {
			total = left
		}
		var due time.Time
		if left > 0 {
			for _, k := range []string{"CycleEndTime", "DeductionEndTime", "ExpiredTime", "PackageEndTime"} {
				t := humanTime(row[k])
				if t.After(now) && !t.After(now.AddDate(2, 0, 0)) && (due.IsZero() || t.Before(due)) {
					due = t.UTC()
				}
			}
		}
		key := packageKey{name, due}
		p := groups[key]
		p.Name, p.Left, p.Total = name, p.Left+max(0, left), p.Total+max(0, total)
		if !due.IsZero() {
			p.Expires = &due
		}
		groups[key] = p
	}
	out := make([]creditPack, 0, len(groups))
	var balance float64
	for _, p := range groups {
		out = append(out, p)
		balance += p.Left
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if (a.Expires == nil) != (b.Expires == nil) {
			return a.Expires != nil
		}
		if a.Expires != nil && !a.Expires.Equal(*b.Expires) {
			return a.Expires.Before(*b.Expires)
		}
		return a.Name < b.Name
	})
	return out, balance, unknown
}

type resourcePage struct {
	Accounts   []map[string]json.RawMessage
	TotalCount json.RawMessage
}

func readResourcePage(out wbReply) resourcePage {
	var data struct {
		resourcePage
		Response struct{ Data resourcePage }
	}
	var fallback struct{ Data resourcePage }
	_ = json.Unmarshal(out.Data, &data)
	if data.Response.Data.Accounts != nil || len(data.Response.Data.TotalCount) > 0 {
		return data.Response.Data
	}
	if data.Accounts != nil || len(data.TotalCount) > 0 {
		return data.resourcePage
	}
	_ = json.Unmarshal(out.Response, &fallback)
	return fallback.Data
}

func (s *service) credits(cb string, c credential, auto bool) response {
	if c.Enterprise != "" {
		return failure(409, "企业账号请在 OAuth 凭证页查看组织配额")
	}
	if _, ok := s.frozenAccounts()[stateIdentity(c)]; ok {
		return upstreamFailure(&wbFailure{Restricted: true})
	}
	return s.shareRead(billingReadKey{account: stateIdentity(c)}, func() response {
		now := s.now()
		if auto {
			ttl := int64(s.options.Load().CreditCacheSeconds) * 1000
			if cached := s.balanceSnapshot(c); cached != nil && now.UnixMilli()-cached.At < ttl &&
				time.UnixMilli(cached.At).In(beijing).Format(time.DateOnly) == now.In(beijing).Format(time.DateOnly) {
				return send(200, "application/json; charset=utf-8", cached.Data)
			}
		}
		return s.readCredits(cb, c, now)
	})
}

func (s *service) readCredits(cb string, c credential, now time.Time) response {
	// Include packages that were granted and expired earlier today. packages()
	// still excludes expired balances.
	local := now.In(beijing)
	start := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, beijing)
	rows, complete, restricted, failed := s.creditRows(cb, c, now, start)
	if failed != nil {
		return *failed
	}
	packs, balance, unknown := packages(rows, now)
	grants, partial := recentGrants(rows, now)
	result := map[string]any{
		"site": c.Site, "balance": balance, "packages": packs,
		"truncated": !complete || unknown, "unknown": unknown, "grants": grants,
		"grants_partial": partial || !complete, "read_at": now.UnixMilli(),
	}
	if restricted {
		result["restricted"] = true
	}
	out := reply(200, result)
	if !restricted {
		s.saveBalanceSnapshot(c, now, out.Body)
	}
	return out
}

func (s *service) grants(cb string, c credential) response {
	if c.Enterprise != "" {
		return failure(409, "组织账号没有个人积分流水")
	}
	now := s.now()
	start := now.In(beijing).AddDate(0, 0, -6)
	start = time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, beijing)
	rows, complete, restricted, failed := s.creditRows(cb, c, now, start)
	if failed != nil {
		return *failed
	}
	if restricted {
		return upstreamFailure(&wbFailure{Restricted: true})
	}
	grants, partial := recentGrants(rows, now)
	return reply(200, map[string]any{"grants": grants, "truncated": !complete || partial})
}

func (s *service) creditRows(cb string, c credential, now, start time.Time) ([]map[string]json.RawMessage, bool, bool, *response) {
	base, path := chinaAPI, "/v2/billing/meter/get-user-resource"
	if c.Site == siteIntl {
		base, path = intlAPI, "/billing/meter/get-user-resource"
	}
	const pageSize, maxPages = 200, 5
	var rows []map[string]json.RawMessage
	complete := false
	restricted := false
	for page := 1; page <= maxPages; page++ {
		body := map[string]any{
			"PageNumber": page, "PageSize": pageSize, "ProductCode": "p_tcaca", "Status": []int{0, 3},
			"PackageEndTimeRangeBegin": start.In(beijing).Format(dateTime),
			"PackageEndTimeRangeEnd":   now.In(beijing).AddDate(10, 0, 0).Format(dateTime),
		}
		out, err := s.call(cb, c, "POST", base+path, body)
		if err != nil && !err.Restricted && err.Status == 404 && page == 1 && c.Site == siteCN {
			path = "/billing/meter/get-user-resource"
			out, err = s.call(cb, c, "POST", base+path, body)
		}
		if err != nil {
			if page == 1 {
				r := upstreamFailure(err)
				return nil, false, false, &r
			}
			restricted = err.Restricted
			break
		}
		p := readResourcePage(out)
		total, known := value(p.TotalCount)
		if p.Accounts == nil {
			if known && total == 0 {
				complete = true
				break
			}
			if page == 1 {
				r := failure(502, "WorkBuddy 未返回积分包明细")
				return nil, false, false, &r
			}
			break
		}
		rows = append(rows, p.Accounts...)
		if (known && float64(len(rows)) >= total) || (!known && len(p.Accounts) < pageSize) {
			complete = true
			break
		}
		if len(p.Accounts) == 0 {
			break
		}
	}
	return rows, complete, restricted, nil
}

type usageBucket struct {
	Name     string  `json:"name"`
	Requests int     `json:"requests"`
	Credits  float64 `json:"credits"`
}

func billingOrigin(c credential) string {
	if c.Site == siteIntl {
		return intlAPI
	}
	return "https://www.workbuddy.cn"
}

func (s *service) organizationUsage(cb string, c credential) response {
	if c.Enterprise == "" {
		return failure(409, "此账号没有组织额度")
	}
	origin := billingOrigin(c)
	res, err := s.call(cb, c, "POST", origin+"/billing/meter/get-enterprise-user-usage", struct{}{})
	if err != nil {
		return upstreamFailure(err)
	}
	var quota struct {
		LimitNum, Credit, CycleResetTime json.RawMessage
	}
	decode := json.Unmarshal(res.Data, &quota)
	limit, limitOK := value(quota.LimitNum)
	used, usedOK := value(quota.Credit)
	if decode != nil || !limitOK || !usedOK || limit < 0 || used < 0 {
		return failure(502, "WorkBuddy 未返回完整的组织额度")
	}
	out := map[string]any{"total": limit, "used": used, "left": max(0, limit-used)}
	if reset := humanTime(quota.CycleResetTime); !reset.IsZero() {
		out["resets_at"] = reset.UTC()
	}
	now := s.now().In(beijing)
	from, to := now.AddDate(0, 0, -6).Format("2006-01-02"), now.Format("2006-01-02")
	daily, err := s.call(cb, c, "POST", origin+"/billing/meter/get-user-daily-usage", map[string]any{
		"startTime": from + " 00:00:00", "endTime": to + " 23:59:59", "pageNum": 1, "pageSize": 31,
	})
	if err != nil && err.Restricted {
		return upstreamFailure(err)
	}
	type dailyUsage struct {
		Date   string
		Credit json.RawMessage
	}
	var data struct{ Data []dailyUsage }
	if json.Unmarshal(daily.Data, &data) != nil {
		_ = json.Unmarshal(daily.Data, &data.Data)
	}
	if err != nil || data.Data == nil {
		out["usage_error"] = "近 7 天组织用量未能读取"
		return reply(200, out)
	}
	days := make([]usageBucket, 0, len(data.Data))
	for _, row := range data.Data {
		day := row.Date
		if len(day) > 10 {
			day = day[:10]
		}
		credit, ok := value(row.Credit)
		if _, dateErr := time.Parse("2006-01-02", day); dateErr != nil || !ok || day < from || day > to {
			out["usage_partial"] = true
			continue
		}
		days = append(days, usageBucket{Name: day, Credits: credit})
	}
	sort.Slice(days, func(i, j int) bool { return days[i].Name > days[j].Name })
	out["days"] = days
	return reply(200, out)
}

type usageSeriesPoint struct {
	Bucket   string  `json:"bucket"`
	Model    string  `json:"model"`
	Requests int     `json:"requests"`
	Credits  float64 `json:"credits"`
}

type usageSummary struct {
	Requests    int                `json:"requests"`
	Credits     float64            `json:"credits"`
	Days        []usageBucket      `json:"days"`
	Models      []usageBucket      `json:"models"`
	Granularity string             `json:"granularity,omitempty"`
	Series      []usageSeriesPoint `json:"series,omitempty"`
	Truncated   bool               `json:"truncated"`
	Restricted  bool               `json:"restricted,omitempty"`
	Details     []usageDetailRow   `json:"details,omitempty"`
	knownDebits int
}
type usageDetailRow struct {
	Model   string  `json:"model"`
	Time    string  `json:"time"`
	Credits float64 `json:"credits"`
	Client  string  `json:"client,omitempty"`
	Unknown bool    `json:"unknown,omitempty"`
}
type usageRow struct {
	ID     json.RawMessage `json:"requestId"`
	Model  string
	Credit json.RawMessage
	Time   string `json:"requestTime"`
	Client string
}

// Keep date-only charges distinct from midnight, and normalize instants before
// filtering, deduplication, bucketing and sorting the displayed details.
func beijingUsageTime(raw string) string {
	raw = strings.TrimSpace(raw)
	if len(raw) == len(time.DateOnly) {
		if _, err := time.Parse(time.DateOnly, raw); err == nil {
			return raw
		}
		return ""
	}
	raw = strings.Replace(raw, "T", " ", 1)
	for _, layout := range []string{dateTime, dateTime + "Z07:00", "2006-01-02 15:04"} {
		if at, err := time.ParseInLocation(layout, raw, beijing); err == nil {
			return at.In(beijing).Format(dateTime + ".999999999")
		}
	}
	return ""
}

func parseUsageInstant(raw string, isEnd bool) (time.Time, bool) {
	trimmed := strings.Replace(strings.TrimSpace(raw), "T", " ", 1)
	if trimmed == "" {
		return time.Time{}, false
	}
	if at, err := time.ParseInLocation(dateTime, trimmed, beijing); err == nil {
		return at, true
	}
	if at, err := time.ParseInLocation("2006-01-02 15:04", trimmed, beijing); err == nil {
		if isEnd {
			return at.Add(59 * time.Second), true
		}
		return at, true
	}
	if at, err := time.ParseInLocation(time.DateOnly, trimmed, beijing); err == nil {
		if isEnd {
			return time.Date(at.Year(), at.Month(), at.Day(), 23, 59, 59, 0, beijing), true
		}
		return at, true
	}
	return time.Time{}, false
}

func resolveUsageWindow(now time.Time, period, endDay, startAtRaw, endAtRaw, customDaysRaw string) (string, string, *response) {
	today := now.Format(time.DateOnly)
	if startAtRaw != "" || endAtRaw != "" {
		if startAtRaw == "" || endAtRaw == "" {
			r := failure(400, "请同时填写开始和结束时间")
			return "", "", &r
		}
		startAt, okStart := parseUsageInstant(startAtRaw, false)
		endAt, okEnd := parseUsageInstant(endAtRaw, true)
		if !okStart || !okEnd {
			r := failure(400, "时间格式无效，请使用北京时间日期或时间")
			return "", "", &r
		}
		if startAt.After(endAt) {
			r := failure(400, "开始时间不能晚于结束时间")
			return "", "", &r
		}
		endDate := endAt.Format(time.DateOnly)
		if endDate > today {
			r := failure(400, "用量查询结束日期不能晚于北京时间今天")
			return "", "", &r
		}
		startDay, _ := time.ParseInLocation(time.DateOnly, startAt.Format(time.DateOnly), beijing)
		endMidnight, _ := time.ParseInLocation(time.DateOnly, endDate, beijing)
		spanDays := int(endMidnight.Sub(startDay)/(24*time.Hour)) + 1
		if spanDays < 1 || spanDays > 90 {
			r := failure(400, "自定义时间范围最多支持 90 天")
			return "", "", &r
		}
		return startAt.Format(dateTime), endAt.Format(dateTime), nil
	}
	if customDaysRaw != "" {
		n, err := strconv.Atoi(strings.TrimSpace(customDaysRaw))
		if err != nil || n < 1 || n > 90 {
			r := failure(400, "自定义天数仅支持 1–90 天")
			return "", "", &r
		}
		anchor := now
		if endDay != "" {
			parsed, err := time.ParseInLocation(time.DateOnly, endDay, beijing)
			if err != nil || endDay > today || endDay < now.AddDate(-1, 0, 0).Format(time.DateOnly) {
				r := failure(400, "用量查询结束日期须为近 1 年内的北京时间日期")
				return "", "", &r
			}
			anchor = parsed
		}
		return anchor.AddDate(0, 0, 1-n).Format(time.DateOnly) + " 00:00:00", anchor.Format(time.DateOnly) + " 23:59:59", nil
	}
	if period == "" {
		period = "7"
	}
	if period != "1" && period != "7" && period != "30" {
		r := failure(400, "范围仅支持 1、7 或 30 天")
		return "", "", &r
	}
	n, _ := strconv.Atoi(period)
	anchor := now
	if endDay != "" {
		parsed, err := time.ParseInLocation(time.DateOnly, endDay, beijing)
		if err != nil || endDay > today || endDay < now.AddDate(0, 0, -1).Format(time.DateOnly) {
			r := failure(400, "用量查询结束日期须为北京时间今天或昨天")
			return "", "", &r
		}
		anchor = parsed
	}
	return anchor.AddDate(0, 0, 1-n).Format(time.DateOnly) + " 00:00:00", anchor.Format(time.DateOnly) + " 23:59:59", nil
}

func (s *service) usageDetail(cb string, c credential, period, detail, endDay string, auto bool) response {
	return s.usageWindow(cb, c, period, detail, endDay, "", "", "", auto)
}

func (s *service) usageWindow(cb string, c credential, period, detail, endDay, startAtRaw, endAtRaw, customDaysRaw string, auto bool) response {
	limit := 0
	if detail != "" {
		var err error
		limit, err = strconv.Atoi(detail)
		if err != nil || limit < 0 || limit > 250 {
			return failure(400, "用量明细仅支持 0–250 条")
		}
	}
	now := s.now().In(beijing)
	start, end, bad := resolveUsageWindow(now, period, endDay, startAtRaw, endAtRaw, customDaysRaw)
	if bad != nil {
		return *bad
	}
	if _, ok := s.frozenAccounts()[stateIdentity(c)]; ok {
		return upstreamFailure(&wbFailure{Restricted: true})
	}
	key := billingReadKey{stateIdentity(c), start, end}
	if limit > 0 {
		return s.fetchReport(cb, c, key, limit, now)
	}
	return s.shareRead(key, func() response {
		if auto {
			if cached, ok := s.cachedReport(key, now); ok {
				return cached
			}
		}
		return s.fetchReport(cb, c, key, limit, now)
	})
}

func (s *service) fetchReport(cb string, c credential, key billingReadKey, limit int, now time.Time) response {
	out, failed := s.readUsage(cb, c, key.start, key.end, limit, 12)
	if failed != nil {
		return *failed
	}
	result := reply(200, out)
	fullDayBounds := strings.HasSuffix(key.start, " 00:00:00") && strings.HasSuffix(key.end, " 23:59:59")
	if !out.Truncated && !out.Restricted {
		if fullDayBounds {
			s.archiveUsage(c, out.Days)
			today := now.Format(time.DateOnly)
			if key.end == today+" 23:59:59" {
				// A complete multi-day report already contains the current day's debit.
				var debit float64
				for _, row := range out.Days {
					if row.Name == today {
						debit = row.Credits
					}
				}
				s.saveTodayUsage(c, todayUsageFrom(usageSummary{Credits: debit}, now))
			}
		}
		if limit == 0 {
			s.rememberReport(key, now, result.Body)
		}
	} else {
		s.rememberReport(key, now, nil)
	}
	return result
}

func (s *service) readUsage(cb string, c credential, start, end string, limit, maxPages int) (usageSummary, *response) {
	base := billingOrigin(c)
	hourly := len(start) >= 10 && len(end) >= 10 && start[:10] == end[:10]
	granularity := "day"
	if hourly {
		granularity = "hour"
	}
	out := usageSummary{Days: []usageBucket{}, Models: []usageBucket{}, Granularity: granularity}
	seen := map[string]int{}
	days, models := map[string]usageBucket{}, map[string]usageBucket{}
	series := map[string]usageSeriesPoint{}
	const pageSize = 250
	add := func(m map[string]usageBucket, key string, credit float64) {
		b := m[key]
		b.Name = key
		b.Requests++
		b.Credits += credit
		m[key] = b
	}
	addSeries := func(bucket, model string, credit float64) {
		key := bucket + "\x00" + model
		p := series[key]
		p.Bucket = bucket
		p.Model = model
		p.Requests++
		p.Credits += credit
		series[key] = p
	}
	fetched := 0
	for page := 1; page <= maxPages; page++ {
		res, err := s.call(cb, c, "POST", base+"/billing/meter/get-user-request-usage", map[string]any{"startTime": start, "endTime": end, "pageNum": page, "pageSize": pageSize})
		if err != nil {
			if page == 1 {
				r := upstreamFailure(err)
				return out, &r
			}
			out.Restricted = err.Restricted
			out.Truncated = true
			break
		}
		var data struct {
			Total json.RawMessage
			Data  []json.RawMessage
		}
		if json.Unmarshal(res.Data, &data) != nil || data.Data == nil {
			if page == 1 {
				r := failure(502, "WorkBuddy 未返回用量数据")
				return out, &r
			}
			out.Truncated = true
			break
		}
		fetched += len(data.Data)
		previousRequests := out.Requests
		for _, raw := range data.Data {
			var row usageRow
			if json.Unmarshal(raw, &row) != nil || len(row.ID) == 0 || string(row.ID) == "null" || string(row.ID) == `""` {
				out.Truncated = true
				continue
			}
			row.Time = beijingUsageTime(row.Time)
			if row.Time == "" {
				out.Truncated = true
				continue
			}
			day := row.Time[:10]
			if len(row.Time) == len(time.DateOnly) {
				if day < start[:10] || day > end[:10] {
					out.Truncated = true
					continue
				}
			} else {
				cmp := row.Time
				if len(cmp) > len(dateTime) {
					cmp = cmp[:len(dateTime)]
				}
				if cmp < start || cmp > end {
					out.Truncated = true
					continue
				}
			}
			key := string(row.ID) + "@" + row.Time
			if previous, exists := seen[key]; exists {
				if previous != page {
					out.Truncated = true
				}
				continue
			}
			seen[key] = page
			credit, valid := value(row.Credit)
			if !valid {
				credit = 0
				out.Truncated = true
			} else {
				out.knownDebits++
			}
			model := strings.TrimSpace(row.Model)
			if model == "" {
				model = "未标记模型"
			}
			out.Requests++
			out.Credits += credit
			add(days, day, credit)
			add(models, model, credit)
			bucket := day
			if hourly {
				bucket = "unknown-hour"
				if len(row.Time) > len(time.DateOnly) {
					bucket = row.Time[11:13] + ":00"
				}
			}
			addSeries(bucket, model, credit)
			if limit > 0 {
				out.Details = append(out.Details, usageDetailRow{Model: model, Time: row.Time, Credits: credit, Client: row.Client, Unknown: !valid})
			}
		}
		if len(data.Data) > 0 && out.Requests == previousRequests {
			out.Truncated = true
			break
		}
		total, known := value(data.Total)
		if known && float64(fetched) >= total {
			break
		}
		if len(data.Data) == 0 || (!known && len(data.Data) < pageSize) || page == maxPages {
			out.Truncated = out.Truncated || (known && float64(fetched) < total) || (!known && len(data.Data) >= pageSize)
			break
		}
	}
	for _, b := range days {
		out.Days = append(out.Days, b)
	}
	for _, b := range models {
		out.Models = append(out.Models, b)
	}
	if len(series) > 0 {
		out.Series = make([]usageSeriesPoint, 0, len(series))
		for _, p := range series {
			out.Series = append(out.Series, p)
		}
		sort.Slice(out.Series, func(i, j int) bool {
			if out.Series[i].Bucket != out.Series[j].Bucket {
				return out.Series[i].Bucket < out.Series[j].Bucket
			}
			return out.Series[i].Model < out.Series[j].Model
		})
	}
	sort.Slice(out.Days, func(i, j int) bool { return out.Days[i].Name < out.Days[j].Name })
	sort.Slice(out.Models, func(i, j int) bool {
		a, b := out.Models[i], out.Models[j]
		if a.Credits != b.Credits {
			return a.Credits > b.Credits
		}
		return a.Name < b.Name
	})
	if limit > 0 {
		sort.SliceStable(out.Details, func(i, j int) bool { return out.Details[i].Time > out.Details[j].Time })
		out.Details = out.Details[:min(limit, len(out.Details))]
	}
	return out, nil
}
