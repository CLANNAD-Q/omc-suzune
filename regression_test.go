package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// scheduleFixture allows scheduled host calls, which carry no callback id.
func scheduleFixture(t *testing.T, site string, upstream func(upstreamRequest) (int, string)) *service {
	t.Helper()
	s := fixture(t, site, upstream)
	base := s.host
	s.host = func(method string, arg any) (json.RawMessage, error) {
		if method != "host.http.do" {
			return base(method, arg)
		}
		var call struct {
			Callback string `json:"host_callback_id"`
			Request  upstreamRequest
		}
		if err := json.Unmarshal(marshal(arg), &call); err != nil {
			t.Fatal(err)
		}
		status, body := upstream(call.Request)
		return marshal(upstreamResult{status, []byte(body)}), nil
	}
	return s
}

func TestScheduledTickRecoversFromPanic(t *testing.T) {
	s := newService(func(string, any) (json.RawMessage, error) { panic("host exploded") })
	s.statePath = ""
	state := emptyState()
	state.Settings.Checkin = true
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	// The panic must stay inside the tick instead of taking the host down.
	s.scheduleTickSafely(context.Background())
	s.scheduleTickSafely(context.Background())
}

func TestTravelDailyLimitStopsRetryingForTheDay(t *testing.T) {
	now := time.Date(2026, 12, 2, 1, 0, 0, 0, time.UTC) // 09:00 Beijing
	calls := 0
	s := scheduleFixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		switch r.URL {
		case buddyPath + "info":
			return 200, `{"code":0,"data":{"buddy":{"id":17}}}`
		case buddyPath + "travel/status":
			return 200, `{"code":0,"data":{"state":"idle","daily_limit_reached":true}}`
		default:
			t.Fatalf("unexpected outbound request: %s", r.URL)
			return 500, ""
		}
	})
	s.now = func() time.Time { return now }
	s.statePath = ""
	state := emptyState()
	state.Settings.Travel = true
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}

	s.scheduleTick(context.Background())
	if calls == 0 {
		t.Fatal("travel was never attempted")
	}
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded.History) != 0 {
		t.Fatalf("automatic skip polluted the history: %#v", loaded.History)
	}
	if _, ok := loaded.Slots["travel-limit:"+stateIdentity(c)]; !ok {
		t.Fatalf("no day marker was stored: %#v", loaded.Slots)
	}

	// Next slot of the same day must not touch the upstream again.
	attempts := calls
	now = now.Add(31 * time.Minute)
	s.scheduleTick(context.Background())
	if calls != attempts {
		t.Fatalf("retried after the daily limit: %d -> %d", attempts, calls)
	}

	// A manual attempt still answers the user and is recorded.
	if res := s.recordActivity("callback", account{Index: "wb1"}, c, "travel", nil, false); !strings.Contains(string(res.Body), "上限") {
		t.Fatalf("manual travel at limit: %s", res.Body)
	}
	loaded, err = s.dataLocked()
	if err != nil || len(loaded.History) != 1 {
		t.Fatalf("manual skip was not recorded: %v %#v", err, loaded.History)
	}

	// The next Beijing day is allowed to travel again.
	now = now.Add(24 * time.Hour)
	s.scheduleTick(context.Background())
	if calls == attempts {
		t.Fatal("travel never resumed on the next day")
	}
}

func TestBusyAccountKeepsSlotAndHistoryClean(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0}`
	})
	s.statePath = ""
	state := emptyState()
	state.Settings.Checkin = true
	state.Settings.CheckinAt = "00:00"
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}
	if !s.reserve("checkin", c) {
		t.Fatal("reserve failed")
	}
	// A manual action now holds the account.
	s.mu.Lock()
	s.busy[identity(c)] = true
	s.mu.Unlock()
	res := s.recordActivity("", account{Index: "wb1"}, c, "checkin", nil, true)
	if res.StatusCode != 409 {
		t.Fatalf("expected a busy conflict, got %d %s", res.StatusCode, res.Body)
	}
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := loaded.Slots["checkin:"+stateIdentity(c)]; ok {
		t.Fatal("the reserved slot was not released")
	}
	if len(loaded.History) != 0 {
		t.Fatalf("a busy run recorded history: %#v", loaded.History)
	}
	if calls != 0 {
		t.Fatalf("the upstream was called: %d", calls)
	}
}

func TestScheduledBusinessConflictKeepsSlotAndHistory(t *testing.T) {
	calls := 0
	var cancel context.CancelFunc
	s := scheduleFixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		cancel()
		return 403, `{"code":403,"msg":"no active buddy"}`
	})
	state := emptyState()
	state.Settings.Travel = true
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		var ctx context.Context
		ctx, cancel = context.WithCancel(context.Background())
		s.scheduleTick(ctx)
		cancel()
	}
	loaded, err := s.dataLocked()
	if err != nil || calls != 1 || len(loaded.History) != 1 || len(loaded.Slots) != 1 {
		t.Fatalf("business conflict retried or lost history: calls=%d history=%#v slots=%#v err=%v", calls, loaded.History, loaded.Slots, err)
	}
	if e := loaded.History[0]; e.Kind != "travel" || e.Outcome != "failed" || !e.Auto || !strings.Contains(e.Message, "猫猫") {
		t.Fatalf("unexpected conflict history: %#v", e)
	}
}

func TestBodyAuthCodeIsClassified(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":401,"msg":"access token expired"}`
	})
	res := invoke(s, "GET", "/probe", "wb1", "")
	if res.StatusCode != 502 || !strings.Contains(string(res.Body), "登录") {
		t.Fatalf("body-level 401 was not classified as an auth failure: %d %s", res.StatusCode, res.Body)
	}
}

func TestTravelClaimAcceptsStringRecordID(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case buddyPath + "info":
			return 200, `{"code":0,"data":{"buddy":{"id":1}}}`
		case buddyPath + "travel/status":
			return 200, `{"code":0,"data":{"state":"arrived","record_id":"17"}}`
		case buddyPath + "travel/claim":
			if !strings.Contains(string(r.Body), `"record_id":17`) {
				t.Fatalf("bad claim body: %s", r.Body)
			}
			return 200, `{"code":0}`
		default:
			t.Fatalf("unexpected outbound request: %s", r.URL)
			return 500, ""
		}
	})
	res := invoke(s, "POST", "/travel", "wb1", "")
	if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"done"`) {
		t.Fatalf("string record id was rejected: %d %s", res.StatusCode, res.Body)
	}
}

func TestReservePrunePreservesActiveTravelLimitAndCheckinHold(t *testing.T) {
	s := newService(nil)
	// 08:00 Beijing is before default CheckinAt (09:05).
	now := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	c := credential{Type: siteCN, Site: siteCN, UID: "u", Access: "a"}
	other := credential{Type: siteCN, Site: siteCN, UID: "other", Access: "a"}
	state := emptyState()
	state.Settings.Travel = true
	activeLimit := "travel-limit:" + stateIdentity(other)
	staleLimit := "travel-limit:old"
	activeHold := "hold:checkin:" + stateIdentity(other)
	staleHold := "hold:checkin:old"
	state.Slots[activeLimit] = beijingDay(now)
	state.Slots[staleLimit] = beijingDay(now.AddDate(0, 0, -1))
	state.Slots[activeHold] = now.Add(5 * time.Minute).Unix()
	state.Slots[staleHold] = now.AddDate(0, 0, -1).Add(5 * time.Minute).Unix()
	for i := 0; i < 4096; i++ {
		state.Slots[fmt.Sprintf("checkin:stale-%d", i)] = 1
	}
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	if !s.reserve("travel", c) {
		t.Fatal("reserve should succeed")
	}
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := loaded.Slots[activeLimit]; !ok {
		t.Fatal("active travel-limit marker was pruned before CheckinAt")
	}
	if _, ok := loaded.Slots[activeHold]; !ok {
		t.Fatal("active legacy hold:checkin marker was pruned")
	}
	if _, ok := loaded.Slots[staleLimit]; ok {
		t.Fatal("stale travel-limit marker was not pruned")
	}
	if _, ok := loaded.Slots[staleHold]; ok {
		t.Fatal("stale hold:checkin marker was not pruned")
	}
}

func TestReserveSkipsFrozenAccount(t *testing.T) {
	s := newService(nil)
	s.now = func() time.Time { return time.Date(2026, 12, 2, 2, 0, 0, 0, time.UTC) }
	c := credential{Type: siteCN, Site: siteCN, UID: "u", Access: "a"}
	state := emptyState()
	state.Settings.Checkin = true
	state.Settings.Tasks = true
	state.Settings.Travel = true
	state.Frozen[stateIdentity(c)] = frozenEntry{Code: "11140", Message: "restricted"}
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"checkin", "task-sync", "travel"} {
		if s.reserve(kind, c) {
			t.Fatalf("reserve(%s) should skip frozen account", kind)
		}
	}
	loaded, err := s.dataLocked()
	if err != nil || len(loaded.Slots) != 0 {
		t.Fatalf("frozen account wrote slots: err=%v slots=%#v", err, loaded.Slots)
	}
}

func TestAdoptHandlesIncompleteTaskAndRestriction(t *testing.T) {
	t.Run("benign 403 incomplete task does not freeze", func(t *testing.T) {
		s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
			switch r.URL {
			case buddyPath + "info":
				return 200, `{"code":0,"data":{"buddy":{}}}`
			case buddyPath + "agreement":
				return 200, `{"code":0}`
			case buddyPath + "first":
				return 403, `{"code":403,"msg":"first_buddy task not completed"}`
			default:
				t.Fatalf("unexpected url: %s", r.URL)
				return 500, ""
			}
		})
		res := invoke(s, "POST", "/adopt", "wb1", "")
		if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"skipped"`) {
			t.Fatalf("unexpected adopt result: %d %s", res.StatusCode, res.Body)
		}
		if state, _ := s.dataLocked(); len(state.Frozen) != 0 {
			t.Fatalf("benign adopt refusal froze account: %#v", state.Frozen)
		}
	})

	t.Run("restriction 11140 wins over incomplete task text", func(t *testing.T) {
		s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
			switch r.URL {
			case buddyPath + "info":
				return 200, `{"code":0,"data":{"buddy":{}}}`
			case buddyPath + "agreement":
				return 200, `{"code":0}`
			case buddyPath + "first":
				return 403, `{"code":11140,"msg":"first_buddy task not completed"}`
			default:
				t.Fatalf("unexpected url: %s", r.URL)
				return 500, ""
			}
		})
		res := invoke(s, "POST", "/adopt", "wb1", "")
		if res.StatusCode != 409 || !strings.Contains(string(res.Body), "限制") {
			t.Fatalf("restriction was masked by adopt: %d %s", res.StatusCode, res.Body)
		}
		if state, _ := s.dataLocked(); len(state.Frozen) != 1 {
			t.Fatalf("restriction did not freeze account: %#v", state.Frozen)
		}
	})

	t.Run("successful adopt", func(t *testing.T) {
		s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
			switch r.URL {
			case buddyPath + "info":
				return 200, `{"code":0,"data":{"buddy":{}}}`
			case buddyPath + "agreement", buddyPath + "first":
				return 200, `{"code":0}`
			default:
				t.Fatalf("unexpected url: %s", r.URL)
				return 500, ""
			}
		})
		res := invoke(s, "POST", "/adopt", "wb1", "")
		if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"done"`) {
			t.Fatalf("adopt failed: %d %s", res.StatusCode, res.Body)
		}
	})
}

func TestUsagePaginationStopsOnFetchedCountWithDuplicates(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0,"data":{"total":3,"data":[
			{"requestId":"dup","model":"m","credit":"1","requestTime":"2026-12-02 00:00:00"},
			{"requestId":"dup","model":"m","credit":"1","requestTime":"2026-12-02 00:00:00"},
			{"requestId":"","model":"m","credit":"1","requestTime":"2026-12-02 00:01:00"}
		]}}`
	})
	res := invoke(s, "GET", "/usage", "wb1", "1")
	var out usageSummary
	if res.StatusCode != 200 || json.Unmarshal(res.Body, &out) != nil {
		t.Fatalf("usage failed: %d %s", res.StatusCode, res.Body)
	}
	if calls != 1 || out.Requests != 1 || out.Truncated {
		t.Fatalf("unexpected pagination with duplicates: calls=%d requests=%d truncated=%v", calls, out.Requests, out.Truncated)
	}
}
