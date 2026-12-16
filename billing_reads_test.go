package main

import (
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func automatic(s *service, path, days string) response {
	return s.handle(request{Method: "GET", Path: management + path, Callback: "callback",
		Query: url.Values{"auth_index": {"wb1"}, "days": {days}, "auto": {"1"}}})
}

func TestAutomaticCreditReadsShareSnapshotsAndReportIncompleteGrants(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0,"data":{"TotalCount":2,"Accounts":[
			{"CreateTime":"2026-12-02 00:00:00","CapacitySize":15,"CapacityRemain":2},
			{"CapacityRemain":7}
		]}}`
	})
	start := s.now()
	a := automatic(s, "/credits", "")
	s.now = func() time.Time { return start.Add(time.Second * 59) }
	b := automatic(s, "/credits", "")
	if calls != 1 || a.StatusCode != 200 || string(a.Body) != string(b.Body) || !strings.Contains(string(b.Body), `"grants_partial":true`) || !strings.Contains(string(b.Body), `"amount":15`) {
		t.Fatalf("wrong credit snapshot or grant coverage: %s, calls=%d", b.Body, calls)
	}
	s.now = func() time.Time { return start.Add(time.Minute) }
	automatic(s, "/credits", "")
	invoke(s, "GET", "/credits", "wb1", "")
	lifecycle(t, s, "plugin.reconfigure", "积分缓存时间: 0")
	automatic(s, "/credits", "")
	if calls != 4 {
		t.Fatalf("manual, expired or zero TTL read reused a snapshot, calls=%d", calls)
	}
}

func TestUsageAutomaticCacheIsScopedAndRefreshesToday(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0,"data":{"total":2,"data":[
		  {"requestId":"yesterday","requestTime":"2026-12-01 18:00:00","credit":12},
		  {"requestId":"today","requestTime":"2026-12-02 00:00:00","credit":3}
		]}}`
	})
	automatic(s, "/usage", "7")
	automatic(s, "/usage", "7")
	if r := automatic(s, "/today-usage", ""); calls != 1 || !strings.Contains(string(r.Body), `"credits":3`) {
		t.Fatalf("lost today's data or queried twice: %s, calls=%d", r.Body, calls)
	}
	automatic(s, "/usage", "30")
	invoke(s, "GET", "/usage", "wb1", "7")
	start := s.now()
	s.now = func() time.Time { return start.Add(reportTTL) }
	automatic(s, "/usage", "7")
	if calls != 4 {
		t.Fatalf("period, manual refresh or expiry ignored, calls=%d", calls)
	}
}

func TestTodayGrantsIncludeExpiredPackagesWithoutInflatingBalance(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if !strings.Contains(string(r.Body), `"PackageEndTimeRangeBegin":"2026-12-02 00:00:00"`) {
			t.Fatalf("grant window does not start at Beijing midnight: %s", r.Body)
		}
		return 200, `{"code":0,"data":{"TotalCount":1,"Accounts":[
		  {"CreateTime":"2026-12-02 00:00:00","PackageEndTime":"2026-12-02 00:00:30","CapacitySize":8,"CapacityRemain":5}
		]}}`
	})
	body := string(automatic(s, "/credits", "").Body)
	if !strings.Contains(body, `"amount":8`) || !strings.Contains(body, `"balance":0`) || !strings.Contains(body, `"grants_partial":false`) {
		t.Fatalf("expired package counted incorrectly: %s", body)
	}
}

func TestConcurrentReadsAndPanicCleanup(t *testing.T) {
	s := newService(nil)
	key := billingReadKey{account: "one"}
	var calls atomic.Int32
	var wg sync.WaitGroup
	const count = 12
	wg.Add(count)
	start := make(chan struct{})
	for range count {
		go func() {
			defer wg.Done()
			<-start
			r := s.shareRead(key, func() response {
				calls.Add(1)
				time.Sleep(50 * time.Millisecond)
				return reply(200, "result")
			})
			if r.StatusCode != 200 {
				t.Errorf("bad shared response: %d", r.StatusCode)
			}
		}()
	}
	close(start)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("duplicate concurrent reads: %d", calls.Load())
	}
	func() {
		defer func() { _ = recover() }()
		s.shareRead(key, func() response { panic("interrupted") })
	}()
	if r := s.shareRead(key, func() response { return reply(200, "retry") }); r.StatusCode != 200 {
		t.Fatal("failed read blocked subsequent requests")
	}
}
