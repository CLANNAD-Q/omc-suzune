package main

import "time"

// A read is shared only after checking credentials and account restrictions.
// Empty start/end denote a balance read. No tokens or detail rows are cached.
type billingReadKey struct {
	account, start, end string
}

type billingRead struct {
	done   chan struct{}
	result response
}

type cachedReport struct {
	at   time.Time
	body []byte
}

func (s *service) shareRead(key billingReadKey, read func() response) response {
	s.readsMu.Lock()
	if pending := s.reads[key]; pending != nil {
		s.readsMu.Unlock()
		<-pending.done
		return pending.result
	}
	if s.reads == nil {
		s.reads = make(map[billingReadKey]*billingRead)
	}
	pending := &billingRead{done: make(chan struct{})}
	s.reads[key] = pending
	s.readsMu.Unlock()
	defer func() {
		s.readsMu.Lock()
		delete(s.reads, key)
		if pending.result.StatusCode == 0 {
			pending.result = failure(500, "账单读取中断")
		}
		close(pending.done)
		s.readsMu.Unlock()
	}()
	pending.result = read()
	return pending.result
}

const reportTTL = 20 * time.Second

func (s *service) cachedReport(key billingReadKey, now time.Time) (response, bool) {
	s.readsMu.Lock()
	defer s.readsMu.Unlock()
	row, ok := s.usageReports[key]
	if !ok || now.Before(row.at) || now.Sub(row.at) >= reportTTL {
		return response{}, false
	}
	return send(200, "application/json; charset=utf-8", row.body), true
}

func (s *service) rememberReport(key billingReadKey, now time.Time, body []byte) {
	s.readsMu.Lock()
	defer s.readsMu.Unlock()
	if s.usageReports == nil {
		s.usageReports = make(map[billingReadKey]cachedReport)
	}
	delete(s.usageReports, key)
	if len(body) == 0 || len(body) > 64*1024 {
		return
	}
	for k, row := range s.usageReports {
		if now.Sub(row.at) >= reportTTL || now.Before(row.at) {
			delete(s.usageReports, k)
		}
	}
	if len(s.usageReports) < 128 {
		s.usageReports[key] = cachedReport{now, body}
	}
}
