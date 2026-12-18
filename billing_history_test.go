package main

import (
	"encoding/json"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
)

func TestUsageReportsMissingDebitAndRepeatedPage(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		calls      int
	}{
		{"missing credit", `{"code":0,"data":{"data":[{"requestId":"one","requestTime":"2026-12-02 00:00:00"}]}}`, 1},
		{"repeated page", `{"code":0,"data":{"total":2,"data":[{"requestId":"one","requestTime":"2026-12-02 00:00:00","credit":3}]}}`, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
				calls++
				return 200, tc.body
			})
			r := invokeQuery(s, "GET", "/usage", "wb1", "1", "10")
			var out usageSummary
			if err := json.Unmarshal(r.Body, &out); err != nil || r.StatusCode != 200 || calls != tc.calls || out.Requests != 1 || !out.Truncated || len(out.Details) != 1 {
				t.Fatalf("partial usage reported incorrectly: %d %s, calls=%d", r.StatusCode, r.Body, calls)
			}
			if tc.calls == 1 && !out.Details[0].Unknown {
				t.Fatal("missing debit was recorded as a known zero")
			}
		})
	}
}

func TestUsageNormalizesTimestampsBeforeFilteringAndGrouping(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":0,"data":{"total":4,"data":[
			{"requestId":"a","requestTime":"2026-12-01T17:20:00Z","credit":2},
			{"requestId":"a","requestTime":"2026-12-02 01:20:00","credit":2},
			{"requestId":"b","requestTime":"2026-12-02T01:15:00.125Z","credit":1},
			{"requestId":"c","requestTime":"2026-12-02T08:00:00+09:00","credit":-1}
		]}}`
	})
	res := invokeQuery(s, "GET", "/usage", "wb1", "1", "10")
	var out usageSummary
	if json.Unmarshal(res.Body, &out) != nil || out.Truncated || out.Requests != 3 || out.Credits != 2 || len(out.Days) != 1 || out.Days[0].Name != "2026-12-02" {
		t.Fatalf("wrong Beijing day or double-counted request: %s", res.Body)
	}
	if len(out.Series) != 3 || out.Series[0].Bucket != "01:00" || out.Series[1].Bucket != "07:00" || out.Series[2].Bucket != "09:00" {
		t.Fatalf("wrong hourly buckets: %#v", out.Series)
	}
	if len(out.Details) != 3 || out.Details[0].Time != "2026-12-02 09:15:00.125" || out.Details[2].Time != "2026-12-02 01:20:00" {
		t.Fatalf("wrong detail times or order: %#v", out.Details)
	}
}

func TestUsageKeepsValidRowsButDoesNotArchiveIncompleteBills(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":0,"data":{"total":4,"data":[
			{"requestId":"ok","requestTime":"2026-12-01 23:59:59","credit":3},
			{"requestId":"bad","requestTime":"invalid","credit":5},
			{"requestId":"wrong-type","requestTime":false,"credit":9},
			{"requestId":"outside","requestTime":"2026-12-02T16:00:00Z","credit":7}
		]}}`
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	res := invoke(s, "GET", "/usage", "wb1", "7")
	var out usageSummary
	if json.Unmarshal(res.Body, &out) != nil || !out.Truncated || out.Requests != 1 || out.Credits != 3 {
		t.Fatalf("expected only the valid row with partial status: %s", res.Body)
	}
	if history := invoke(s, "GET", "/usage-history", "wb1", ""); string(history.Body) != `{"days":[]}` {
		t.Fatalf("partial bill was archived: %s", history.Body)
	}
}

func TestHistoryPersistsClosedDaysAndKeepsMissingDatesEmpty(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":0,"data":{"total":2,"data":[
			{"requestId":"fixture-secret","requestTime":"2026-12-01 01:00:00","credit":4},
			{"requestId":"today","requestTime":"2026-12-02 00:00:00","credit":1}
		]}}`
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	if res := invoke(s, "GET", "/usage", "wb1", "7"); res.StatusCode != 200 {
		t.Fatalf("usage: %d %s", res.StatusCode, res.Body)
	}
	reopened := fixture(t, siteCN, nil)
	reopened.statePath = s.statePath
	r := invoke(reopened, "GET", "/usage-history", "wb1", "")
	if r.StatusCode != 200 || string(r.Body) != `{"days":[{"name":"2026-12-01","requests":1,"credits":4}]}` {
		t.Fatalf("unexpected history: %d %s", r.StatusCode, r.Body)
	}
}

func TestAccountSummaryIncludesLastBalanceAndGrantSource(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":0,"data":{"TotalCount":1,"Accounts":[{"PackageName":"Rewards","CapacitySize":10,"CapacityRemain":8,
			"CreateTime":"2026-12-01 20:00:00","AccountAttributes":[{"Key":"grantReason","Value":"签到奖励"}]}]}}`
	})
	if r := invoke(s, "GET", "/credits", "wb1", ""); r.StatusCode != 200 {
		t.Fatalf("credits: %d %s", r.StatusCode, r.Body)
	}
	r := invoke(s, "GET", "/accounts", "", "")
	if !strings.Contains(string(r.Body), `"balance_snapshot"`) ||
		!strings.Contains(string(r.Body), `"amount":10,"source":"签到奖励"`) ||
		strings.Contains(string(r.Body), "never-return") {
		t.Fatalf("expected redacted balance snapshot and grant: %s", r.Body)
	}
}

func TestOrganizationQuotaAndCheckinStatusAreReadOnly(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch {
		case strings.HasSuffix(r.URL, "/get-enterprise-user-usage"):
			return 200, `{"code":0,"data":{"limitNum":"100","credit":"15","cycleResetTime":"2026-12-31 00:00:00"}}`
		case strings.HasSuffix(r.URL, "/get-user-daily-usage"):
			return 200, `{"code":0,"data":{"data":[{"date":"2026-12-01","credit":15}]}}`
		case r.URL == intlAPI+"/v2/billing/meter/checkin-activity-status":
			return 200, `{"code":0,"data":{"active":false}}`
		default:
			t.Fatalf("unexpected request: %s", r.URL)
			return 500, ""
		}
	})
	c := credential{Site: siteCN, UID: "fixture", Access: "never-return", Enterprise: "test-org"}
	r := s.organizationUsage("callback", c)
	if r.StatusCode != 200 || !strings.Contains(string(r.Body), `"left":85`) || !strings.Contains(string(r.Body), `"credits":15`) {
		t.Fatalf("unexpected organization data: %d %s", r.StatusCode, r.Body)
	}
	c.Site, c.Enterprise = siteIntl, ""
	r = s.checkinStatus("callback", c)
	if r.StatusCode != 200 || !strings.Contains(string(r.Body), `"status":"closed"`) {
		t.Fatalf("unexpected checkin status: %d %s", r.StatusCode, r.Body)
	}
}

func TestTodayUsageUsesBeijingWindowAndCachesSnapshot(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		if !strings.Contains(string(r.Body), `"startTime":"2026-12-02 00:00:00"`) ||
			!strings.Contains(string(r.Body), `"endTime":"2026-12-02 23:59:59"`) {
			t.Fatalf("unexpected billing window: %s", r.Body)
		}
		return 200, `{"code":0,"data":{"total":1,"data":[{"requestId":"fixture","requestTime":"2026-12-02 00:00:00","credit":18.4}]}}`
	})
	for range 2 {
		if r := invoke(s, "GET", "/today-usage", "wb1", ""); r.StatusCode != 200 || !strings.Contains(string(r.Body), `"credits":18.4`) {
			t.Fatalf("unexpected usage summary: %d %s", r.StatusCode, r.Body)
		}
	}
	if r := invoke(s, "GET", "/accounts", "", ""); !strings.Contains(string(r.Body), `"today_usage"`) || calls != 1 {
		t.Fatalf("summary did not survive account-list reload: calls=%d %s", calls, r.Body)
	}
}

func TestTodayUsageDistinguishesMissingDebitFromZero(t *testing.T) {
	for _, tc := range []struct {
		name, body, want string
	}{
		{"empty valid bill", `{"code":0,"data":{"total":0,"data":[]}}`, `"credits":0`},
		{"unknown debit", `{"code":0,"data":{"total":1,"data":[{"requestId":"fixture","requestTime":"2026-12-02 00:00:00"}]}}`, `"credits":null,"truncated":true`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := fixture(t, siteCN, func(r upstreamRequest) (int, string) { return 200, tc.body })
			if r := invoke(s, "GET", "/today-usage", "wb1", ""); r.StatusCode != 200 || !strings.Contains(string(r.Body), tc.want) {
				t.Fatalf("unexpected usage summary: %d %s", r.StatusCode, r.Body)
			}
		})
	}
}

func TestOneDayUsageWithTodayEndDayCachesTodayUsage(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0,"data":{"total":1,"data":[{"requestId":"r1","requestTime":"2026-12-02 09:00:00","credit":12.5}]}}`
	})
	req := request{Method: "GET", Path: management + "/usage", Callback: "callback", Query: url.Values{
		"auth_index": {"wb1"}, "days": {"1"}, "end_day": {"2026-12-02"},
	}}
	if res := s.handle(req); res.StatusCode != 200 {
		t.Fatalf("usage failed: %d %s", res.StatusCode, res.Body)
	}
	if res := invoke(s, "GET", "/today-usage", "wb1", ""); res.StatusCode != 200 || !strings.Contains(string(res.Body), `"credits":12.5`) {
		t.Fatalf("today-usage failed: %d %s", res.StatusCode, res.Body)
	}
	if calls != 1 {
		t.Fatalf("1-day usage with today end_day did not populate today-usage cache: calls=%d", calls)
	}
}

func TestCustomDaysAndTimeRangeUsageWindows(t *testing.T) {
	var seen []string
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		seen = append(seen, string(r.Body))
		return 200, `{"code":0,"data":{"total":2,"data":[
			{"requestId":"cross-midnight","requestTime":"2026-12-01 23:59:00","credit":5.94},
			{"requestId":"today-early","requestTime":"2026-12-02 01:15:00","credit":2.06}
		]}}`
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")

	// Custom sub-day range captures the 23:59 boundary row cleanly without archiving partial day.
	req := request{Method: "GET", Path: management + "/usage", Callback: "callback", Query: url.Values{
		"auth_index": {"wb1"}, "start_at": {"2026-12-01 23:59"}, "end_at": {"2026-12-02 02:00"},
	}}
	res := s.handle(req)
	var out usageSummary
	if res.StatusCode != 200 || json.Unmarshal(res.Body, &out) != nil || out.Truncated || out.Requests != 2 || out.Credits != 8 {
		t.Fatalf("custom range usage failed: %d %s", res.StatusCode, res.Body)
	}
	if !strings.Contains(seen[0], `"startTime":"2026-12-01 23:59:00"`) || !strings.Contains(seen[0], `"endTime":"2026-12-02 02:00:59"`) {
		t.Fatalf("unexpected custom upstream window: %s", seen[0])
	}
	if history := invoke(s, "GET", "/usage-history", "wb1", ""); string(history.Body) != `{"days":[]}` {
		t.Fatalf("partial time-slice query should not archive partial days: %s", history.Body)
	}

	// Custom days supports arbitrary 1..90 window and validates bounds.
	daysReq := request{Method: "GET", Path: management + "/usage", Callback: "callback", Query: url.Values{
		"auth_index": {"wb1"}, "custom_days": {"14"}, "end_day": {"2026-12-02"},
	}}
	if res := s.handle(daysReq); res.StatusCode != 200 || !strings.Contains(seen[1], `"startTime":"2026-11-19 00:00:00"`) {
		t.Fatalf("custom_days query failed: %d %s seen=%v", res.StatusCode, res.Body, seen)
	}
	for _, bad := range []url.Values{
		{"auth_index": {"wb1"}, "custom_days": {"91"}},
		{"auth_index": {"wb1"}, "start_at": {"2026-12-02 10:00"}, "end_at": {"2026-12-02 09:00"}},
		{"auth_index": {"wb1"}, "start_at": {"2026-09-01 00:00"}, "end_at": {"2026-12-02 23:59"}},
		{"auth_index": {"wb1"}, "start_at": {"2026-12-02 00:00"}},
	} {
		if r := s.handle(request{Method: "GET", Path: management + "/usage", Callback: "callback", Query: bad}); r.StatusCode != 400 {
			t.Fatalf("expected 400 for invalid range %v, got %d %s", bad, r.StatusCode, r.Body)
		}
	}
}
