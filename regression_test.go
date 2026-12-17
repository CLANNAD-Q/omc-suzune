package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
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

func TestScheduledInternationalCheckin(t *testing.T) {
	for _, tc := range []struct {
		name                   string
		disableDuringPreflight bool
	}{
		{"enabled", false},
		{"disabled during preflight", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			state := emptyState()
			state.Settings.CheckinAt = "00:00"
			state.Settings.CheckinRandomMinutes = 0
			state.Settings.Checkin, state.Settings.Tasks, state.Settings.Travel = true, true, true
			status, claims := 0, 0
			var s *service
			s = scheduleFixture(t, siteIntl, func(r upstreamRequest) (int, string) {
				switch r.URL {
				case intlCheckinStatusURL:
					status++
					if tc.disableDuringPreflight {
						state.Settings.CheckinIntl = false
						if res := s.settings(request{Method: "POST", Body: marshal(state.Settings)}); res.StatusCode != 200 {
							t.Fatalf("disable plan: %d %s", res.StatusCode, res.Body)
						}
					}
					return 200, checkinAvailableReply
				case intlCheckinClaimURL:
					claims++
					return 200, checkinReceiptReply
				default:
					t.Fatalf("international scheduler touched unrelated URL %s", r.URL)
					return 500, ""
				}
			})
			s.statePath = filepath.Join(t.TempDir(), "state.json")
			s.now = func() time.Time { return time.Date(2026, 12, 2, 2, 0, 0, 0, time.UTC) }
			if err := s.saveLocked(state); err != nil {
				t.Fatal(err)
			}
			s.scheduleTick(context.Background())
			if status != 0 || claims != 0 {
				t.Fatal("domestic plan ran an international action")
			}
			state.Settings.Checkin = false
			state.Settings.CheckinIntl = true
			if res := s.settings(request{Method: "POST", Body: marshal(state.Settings)}); res.StatusCode != 200 {
				t.Fatalf("enable plan: %d %s", res.StatusCode, res.Body)
			}
			s.scheduleTick(context.Background())
			s.scheduleTick(context.Background())
			wantClaims, wantOutcome := 1, "claimed"
			if tc.disableDuringPreflight {
				wantClaims, wantOutcome = 0, "skipped"
			}
			if status != 1 || claims != wantClaims {
				t.Fatalf("status=%d claims=%d, want 1 and %d", status, claims, wantClaims)
			}
			st, err := s.dataLocked()
			if err != nil || len(st.History) != 1 || !st.History[0].Auto || st.History[0].Outcome != wantOutcome {
				t.Fatalf("automatic check-in history: %#v (%v)", st.History, err)
			}
		})
	}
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
	if res := s.recordActivity(context.Background(), "callback", account{Index: "wb1"}, c, "travel", nil, false); !strings.Contains(string(res.Body), "上限") {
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
	state.Settings.CheckinRandomMinutes = 0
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
	res := s.recordActivity(context.Background(), "", account{Index: "wb1"}, c, "checkin", nil, true)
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

func TestUsagePaginationStopsOnFetchedCountWithDuplicatesAndInvalidID(t *testing.T) {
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
	if calls != 1 || out.Requests != 1 || !out.Truncated {
		t.Fatalf("expected one page, one unique request and a partial result for the missing ID: calls=%d requests=%d truncated=%v", calls, out.Requests, out.Truncated)
	}
}

func TestStopSchedulePreventsClaimAfterStatusUnblocks(t *testing.T) {
	statusStarted := make(chan struct{})
	releaseStatus := make(chan struct{})
	claimed := 0
	s := scheduleFixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case checkinStatusURL:
			close(statusStarted)
			<-releaseStatus
			return 200, checkinAvailableReply
		case checkinClaimURL:
			claimed++
			return 200, checkinReceiptReply
		default:
			t.Fatalf("unexpected url: %s", r.URL)
			return 500, ""
		}
	})
	s.statePath = ""
	state := emptyState()
	state.Settings.Checkin = true
	state.Settings.CheckinAt = "00:00"
	state.Settings.CheckinRandomMinutes = 0
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.scheduleTick(ctx)
	}()
	<-statusStarted
	cancel()
	close(releaseStatus)
	<-done
	if claimed != 0 {
		t.Fatalf("claim was sent after stop cancellation: %d", claimed)
	}
}

func TestScheduleSkipsAccountDisabledWhileQueued(t *testing.T) {
	disabledB := false
	var calls []string
	s := newService(func(method string, arg any) (json.RawMessage, error) {
		input := marshal(arg)
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[{"auth_index":"wb-a","provider":"workbuddy","label":"A","status":"active"},{"auth_index":"wb-b","provider":"workbuddy","label":"B","status":"active"}]}`), nil
		case "host.auth.get_runtime":
			var in struct {
				Index string `json:"auth_index"`
			}
			_ = json.Unmarshal(input, &in)
			dis := in.Index == "wb-b" && disabledB
			return marshal(map[string]any{"auth": map[string]any{"auth_index": in.Index, "provider": siteCN, "disabled": dis}}), nil
		case "host.auth.get":
			var in struct {
				Index string `json:"auth_index"`
			}
			_ = json.Unmarshal(input, &in)
			return marshal(map[string]any{"json": credential{Type: siteCN, Site: siteCN, UID: "uid-" + in.Index, Access: "tok"}}), nil
		case "host.http.do":
			var call struct {
				Request upstreamRequest
			}
			_ = json.Unmarshal(input, &call)
			uid := call.Request.Headers.Get("X-User-Id")
			calls = append(calls, uid+":"+call.Request.URL)
			if uid == "uid-wb-a" {
				// Simulate B being disabled while A is running.
				disabledB = true
			}
			if call.Request.URL == checkinStatusURL {
				return marshal(upstreamResult{200, []byte(checkinAvailableReply)}), nil
			}
			return marshal(upstreamResult{200, []byte(checkinReceiptReply)}), nil
		default:
			t.Fatalf("unexpected method: %s", method)
			return nil, nil
		}
	})
	s.now = func() time.Time { return time.Date(2026, 12, 1, 16, 1, 0, 0, time.UTC) }
	s.sleep = func(time.Duration) {}
	s.statePath = ""
	state := emptyState()
	state.Settings.Checkin = true
	state.Settings.CheckinAt = "00:00"
	state.Settings.CheckinRandomMinutes = 0
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		time.Sleep(50 * time.Millisecond)
		cancel()
	}()
	s.scheduleTick(ctx)
	for _, c := range calls {
		if strings.HasPrefix(c, "uid-wb-b:") {
			t.Fatalf("disabled account B still ran: %v", calls)
		}
	}
	if len(calls) != 2 {
		t.Fatalf("expected only account A status+claim calls, got %v", calls)
	}
}

func TestCheckinMidnightPacerRolloverDoesNotClaimOrMisdate(t *testing.T) {
	// 2026-12-01 23:59:59.8 Beijing == 15:59:59.8 UTC
	now := time.Date(2026, 12, 1, 15, 59, 59, 800_000_000, time.UTC)
	claimed := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case checkinStatusURL:
			return 200, checkinAvailableReply
		case checkinClaimURL:
			claimed++
			return 200, checkinReceiptReply
		default:
			t.Fatalf("unexpected url: %s", r.URL)
			return 500, ""
		}
	})
	s.now = func() time.Time { return now }
	s.sleep = func(d time.Duration) { now = now.Add(d) }
	s.lastUpstream = now.Add(-100 * time.Millisecond)

	res := invoke(s, "POST", "/checkin", "wb1", "")
	if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"skipped"`) || claimed != 0 {
		t.Fatalf("midnight rollover during pacer wait was not aborted: status=%d body=%s claimed=%d", res.StatusCode, res.Body, claimed)
	}
	st, err := s.dataLocked()
	if err != nil || len(st.Checked) != 0 {
		t.Fatalf("rollover wrote checked state: err=%v checked=%#v", err, st.Checked)
	}
	// On the new day (now is already 2026-12-02 00:00:00.7 Beijing), check-in should work normally.
	if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 200 || !strings.Contains(string(res.Body), `"claimed"`) || claimed != 1 {
		t.Fatalf("next-day checkin failed after rollover skip: %d %s claimed=%d", res.StatusCode, res.Body, claimed)
	}
}

func TestCheckinRechecksAccountAfterWaitingToSubmit(t *testing.T) {
	disabled := false
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if r.URL != checkinStatusURL {
			t.Fatalf("unexpected upstream call after disabling the account: %s", r.URL)
		}
		return 200, checkinAvailableReply
	})
	host := s.host
	s.host = func(method string, args any) (json.RawMessage, error) {
		if method == "host.auth.get_runtime" && disabled {
			return json.RawMessage(`{"auth":{"auth_index":"wb1","provider":"workbuddy","disabled":true}}`), nil
		}
		return host(method, args)
	}
	s.sleep = func(time.Duration) { disabled = true }
	res := invoke(s, "POST", "/checkin", "wb1", "")
	if res.StatusCode != 409 || !strings.Contains(string(res.Body), "已停用") {
		t.Fatalf("checkin did not report the disabled account: %d %s", res.StatusCode, res.Body)
	}
}

func TestCheckinRateLimitTakesPriorityOverBodyCode(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 429, `{"code":403,"msg":"temporarily unavailable"}`
	})
	if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 429 {
		t.Fatalf("rate limit was misclassified: %d %s", res.StatusCode, res.Body)
	}
	state, err := s.dataLocked()
	if err != nil || len(state.Frozen) != 0 || !state.Checkin.Paused {
		t.Fatalf("rate limit did not pause sign-ins cleanly: frozen=%v paused=%v err=%v", state.Frozen, state.Checkin.Paused, err)
	}
	if res := invoke(s, "POST", "/checkin", "wb1", ""); !strings.Contains(string(res.Body), "签到已暂停") || calls != 1 {
		t.Fatalf("paused checkin reached the upstream: %d %s, calls=%d", res.StatusCode, res.Body, calls)
	}
}

func TestResetStatePreservesLegacyTodayCheckinHold(t *testing.T) {
	now := time.Date(2026, 12, 2, 2, 0, 0, 0, time.UTC) // 10:00 Beijing
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 200, checkinAvailableReply
	})
	s.now = func() time.Time { return now }
	s.statePath = ""
	c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}
	state := emptyState()
	state.Slots["hold:checkin:"+stateIdentity(c)] = now.Add(5 * time.Minute).Unix()
	state.Slots["hold:checkin:stale"] = now.AddDate(0, 0, -1).Add(5 * time.Minute).Unix()
	state.Slots["checkin:other"] = beijingDay(now)
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	if res := s.resetState([]byte(`{"confirm":true}`)); res.StatusCode != 200 {
		t.Fatalf("reset failed: %d %s", res.StatusCode, res.Body)
	}
	if res := invoke(s, "POST", "/checkin", "wb1", ""); !strings.Contains(string(res.Body), `"skipped"`) || calls != 0 {
		t.Fatalf("legacy hold did not survive reset: %s calls=%d", res.Body, calls)
	}
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := loaded.Slots["hold:checkin:stale"]; ok {
		t.Fatal("stale legacy hold was not cleared by reset")
	}
	if _, ok := loaded.Slots["checkin:other"]; ok {
		t.Fatal("regular slot was not cleared by reset")
	}
}

func TestUnknownBalancePackageMarksTruncatedAndUnknown(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":0,"data":{"Response":{"Data":{"Accounts":[
		{"PackageName":"Unknown","CapacitySize":100}
		]}}}}`
	})
	res := invoke(s, "GET", "/credits", "wb1", "")
	var out struct {
		Balance   float64      `json:"balance"`
		Packages  []creditPack `json:"packages"`
		Truncated bool         `json:"truncated"`
		Unknown   bool         `json:"unknown"`
	}
	if res.StatusCode != 200 || json.Unmarshal(res.Body, &out) != nil {
		t.Fatalf("credits failed: %d %s", res.StatusCode, res.Body)
	}
	if !out.Truncated || !out.Unknown || len(out.Packages) != 0 || out.Balance != 0 {
		t.Fatalf("unknown balance was not flagged: %s", res.Body)
	}
}

func TestLargeValidStateFileOver1MiBLoadsWithoutCorruption(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	s := newService(nil)
	s.statePath = statePath
	state := emptyState()
	state.Settings.Checkin = true
	state.History = make([]event, 150)
	longMsg := strings.Repeat("记录", 4500) // ~9 KB per event -> ~1.35 MB total
	for i := range state.History {
		state.History[i] = event{At: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), Index: "wb1", Kind: "checkin", Outcome: "done", Message: longMsg}
	}
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(statePath)
	if err != nil || info.Size() <= 1<<20 {
		t.Fatalf("expected >1 MiB state file, got size=%d err=%v", info.Size(), err)
	}
	reloaded := newService(nil)
	reloaded.statePath = statePath
	loaded, err := reloaded.dataLocked()
	if err != nil {
		t.Fatalf("large valid state failed to load: %v", err)
	}
	if !loaded.Settings.Checkin || len(loaded.History) != 150 || reloaded.recovered != "" {
		t.Fatalf("large valid state was reset or truncated: checkin=%v history=%d recovered=%q", loaded.Settings.Checkin, len(loaded.History), reloaded.recovered)
	}
}

func TestCreditsSeparatesCycleAndGrantScopesAndHandlesZeroTotalCount(t *testing.T) {
	t.Run("cycle fields do not mix with slice grant fields", func(t *testing.T) {
		s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
			return 200, `{"code":0,"data":{"Response":{"Data":{"Accounts":[
				{"PackageName":"Slice","CycleCapacitySize":20,"CycleCapacityUsed":5,"CapacityRemain":100,"CycleEndTime":"2026-12-03 12:00:00"},
				{"PackageName":"Mismatched","CapacitySize":100,"CycleCapacityUsed":10}
			]}}}}`
		})
		res := invoke(s, "GET", "/credits", "wb1", "")
		var out struct {
			Balance   float64      `json:"balance"`
			Packages  []creditPack `json:"packages"`
			Truncated bool         `json:"truncated"`
			Unknown   bool         `json:"unknown"`
		}
		if res.StatusCode != 200 || json.Unmarshal(res.Body, &out) != nil {
			t.Fatalf("credits failed: %d %s", res.StatusCode, res.Body)
		}
		if out.Balance != 15 || len(out.Packages) != 1 || out.Packages[0].Total != 20 || out.Packages[0].Expires == nil || !out.Truncated || !out.Unknown {
			t.Fatalf("unexpected slice/mismatched credit parsing: %s", res.Body)
		}
	})

	t.Run("null Accounts with TotalCount zero is valid empty balance", func(t *testing.T) {
		s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
			return 200, `{"code":0,"data":{"Response":{"Data":{"TotalCount":0,"Accounts":null}}}}`
		})
		res := invoke(s, "GET", "/credits", "wb1", "")
		if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"balance":0`) || !strings.Contains(string(res.Body), `"truncated":false`) {
			t.Fatalf("zero total count with null Accounts failed: %d %s", res.StatusCode, res.Body)
		}
	})
}

func TestRestrictionCodesAndClosedActivityClassification(t *testing.T) {
	t.Run("11-128 unapproved channel freezes account", func(t *testing.T) {
		s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
			return 400, `{"code":"11-128","msg":"unapproved channel"}`
		})
		if res := invoke(s, "GET", "/probe", "wb1", ""); res.StatusCode != 409 || !strings.Contains(string(res.Body), "限制") {
			t.Fatalf("11-128 did not freeze: %d %s", res.StatusCode, res.Body)
		}
		if st, _ := s.dataLocked(); len(st.Frozen) != 1 {
			t.Fatalf("11-128 did not persist freeze: %#v", st.Frozen)
		}
	})

	t.Run("429 never freezes even with 11140 code", func(t *testing.T) {
		s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
			return 429, `{"code":11140,"msg":"rate limited"}`
		})
		if res := invoke(s, "GET", "/probe", "wb1", ""); res.StatusCode != 429 {
			t.Fatalf("429 was misclassified: %d %s", res.StatusCode, res.Body)
		}
		if st, _ := s.dataLocked(); len(st.Frozen) != 0 {
			t.Fatalf("429 froze account: %#v", st.Frozen)
		}
	})

	t.Run("410 or 12331 reports closed activity without freezing", func(t *testing.T) {
		for _, tc := range []struct {
			status int
			body   string
		}{
			{410, `{"code":410,"msg":"gone"}`},
			{200, `{"code":12331,"msg":"activity closed"}`},
		} {
			s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
				return tc.status, tc.body
			})
			res := invoke(s, "GET", "/growth", "wb1", "")
			if res.StatusCode != 200 {
				t.Fatalf("unexpected growth wrapper status: %d %s", res.StatusCode, res.Body)
			}
			res = invoke(s, "POST", "/adopt", "wb1", "")
			if res.StatusCode != 409 || !strings.Contains(string(res.Body), "结束") {
				t.Fatalf("closed activity misclassified: %d %s", res.StatusCode, res.Body)
			}
			if st, _ := s.dataLocked(); len(st.Frozen) != 0 {
				t.Fatalf("closed activity froze account: %#v", st.Frozen)
			}
		}
	})
}

func TestTravelDepartReadsConfigLocations(t *testing.T) {
	var departedBody string
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case buddyPath + "info":
			return 200, `{"code":0,"data":{"buddy":{"id":1}}}`
		case buddyPath + "travel/status":
			return 200, `{"code":0,"data":{"state":"idle","daily_limit_reached":false}}`
		case buddyPath + "travel/config":
			return 200, `{"code":0,"data":{"locations":[{"id":null},{},{"id":-1},{"id":"9","name":"海边"},{"id":4,"name":"森林"}]}}`
		case buddyPath + "travel/depart":
			departedBody = string(r.Body)
			return 200, `{"code":0,"data":{}}`
		default:
			t.Fatalf("unexpected url: %s", r.URL)
			return 500, ""
		}
	})
	res := invoke(s, "POST", "/travel", "wb1", "")
	if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"done"`) || !strings.Contains(departedBody, `"location_id":9`) {
		t.Fatalf("travel depart did not use config location: %d %s body=%s", res.StatusCode, res.Body, departedBody)
	}
}

func TestTravelDoesNotReportExplicitFailureAsClaimed(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case buddyPath + "info":
			return 200, `{"code":0,"data":{"buddy":{"id":1}}}`
		case buddyPath + "travel/status":
			return 200, `{"code":0,"data":{"state":"arrived","record_id":17}}`
		case buddyPath + "travel/claim":
			return 200, `{"code":0,"success":false,"message":"reward unavailable"}`
		default:
			t.Fatalf("unexpected url: %s", r.URL)
			return 500, ""
		}
	})
	res := invoke(s, "POST", "/travel", "wb1", "")
	if res.StatusCode != 502 || strings.Contains(string(res.Body), "旅行奖励已领取") {
		t.Fatalf("failed claim was reported as successful: %d %s", res.StatusCode, res.Body)
	}
	state, err := s.dataLocked()
	if err != nil || len(state.History) != 1 || state.History[0].Outcome != "failed" {
		t.Fatalf("failed claim did not reach history correctly: %v %v", state.History, err)
	}
}

func TestCreditsReportsRestrictionWithPartialBalance(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		if calls == 1 {
			return 200, `{"code":0,"data":{"TotalCount":2,"Accounts":[{"PackageName":"Plan","CapacityRemain":10}]}}`
		}
		return 403, `{"code":11140}`
	})
	res := invoke(s, "GET", "/credits", "wb1", "")
	var out struct {
		Balance               float64
		Restricted, Truncated bool
	}
	if err := json.Unmarshal(res.Body, &out); err != nil || res.StatusCode != 200 || out.Balance != 10 || !out.Restricted || !out.Truncated {
		t.Fatalf("expected a partial balance with account restriction: %d %s", res.StatusCode, res.Body)
	}
	state, err := s.dataLocked()
	if err != nil || len(state.Frozen) != 1 || calls != 2 {
		t.Fatalf("restriction was not persisted or pagination continued: frozen=%v calls=%d err=%v", state.Frozen, calls, err)
	}
}

func TestTasksSupportAlreadyAcceptedClaimableExpiredAndDynamicExperts(t *testing.T) {
	var order []string
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case chinaAPI + "/v2/activity/growth/tasks":
			return 200, `{"code":0,"data":{"tasks":[
				{"task_code":"expired_task","accept_status":"not_accepted","valid_end":"2026-12-01 00:00:00","jump_url":"https://example.com?expertId=ex_abc12345"},
				{"task_code":"expert_use_custom1","accept_status":"not_accepted","jump_url":"https://example.com?deeplink=https%3A%2F%2Fapp%2F%3FexpertId%3Dex_abc12345"},
				{"task_code":"chat_5","accept_status":"claimable","progress":{"current":0,"target":5}},
				{"task_code":"first_buddy","accept_status":"not_accepted","task_type":"auto","progress":{"current":1,"target":1}},
				{"task_code":"wb_wechat_oa_subscribe_task","accept_status":"not_accepted"}
			]}}`
		case chinaAPI + "/activity/growth/tasks/first_buddy/claim":
			order = append(order, "claim:first_buddy")
			return 200, `{"code":0}`
		case chinaAPI + "/activity/growth/tasks/chat_5/claim":
			order = append(order, "claim:chat_5")
			return 200, `{"code":0}`
		case chinaAPI + "/v2/activity/growth/tasks/accept":
			order = append(order, "accept:"+string(r.Body))
			return 200, `{"code":0,"data":{"results":[{"status":"already_accepted","task_code":"expert_use_custom1"}]}}`
		default:
			t.Fatalf("unexpected url: %s", r.URL)
			return 500, ""
		}
	})
	res := invoke(s, "POST", "/task-sync", "wb1", "")
	if res.StatusCode != 200 || !strings.Contains(string(res.Body), "领奖 2、接取 1") {
		t.Fatalf("unexpected task sync result: %d %s", res.StatusCode, res.Body)
	}
	if len(order) != 3 || order[0] != "claim:first_buddy" {
		t.Fatalf("expected first_buddy first, got %v", order)
	}
}

func TestPoolImportAcceptsRealmField(t *testing.T) {
	c, ok := tokenRecord(json.RawMessage(`{"uid":"u1","access_token":"tok1","realm":"intl","enterpriseId":42}`))
	if !ok || c.Site != siteIntl || c.Enterprise != "42" {
		t.Fatalf("failed to parse realm/numeric enterpriseId: ok=%v cred=%#v", ok, c)
	}
}

func TestBodyCode403Classification(t *testing.T) {
	reply := `{"code":403,"msg":"device anomaly"}`
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, reply
	})
	res := invoke(s, "GET", "/credits", "wb1", "")
	if res.StatusCode != 409 || !strings.Contains(string(res.Body), "已限制") {
		t.Fatalf("expected body code 403 to freeze account, got %d %s", res.StatusCode, res.Body)
	}
	st, err := s.dataLocked()
	if err != nil || len(st.Frozen) != 1 {
		t.Fatalf("account not frozen on body code 403: err=%v frozen=%#v", err, st.Frozen)
	}

	reply = `{"code":403,"msg":"需要验证码"}`
	s2 := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, reply
	})
	res2 := invoke(s2, "GET", "/credits", "wb1", "")
	if res2.StatusCode != 502 || !strings.Contains(string(res2.Body), "403") {
		t.Fatalf("expected explicit code 403 error for captcha on HTTP 200, got %d %s", res2.StatusCode, res2.Body)
	}
	st2, err := s2.dataLocked()
	if err != nil || len(st2.Frozen) != 0 {
		t.Fatalf("captcha on body code 403 froze account: err=%v frozen=%#v", err, st2.Frozen)
	}
}

func TestUsageDetailEmitsTrendSeries(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":0,"data":{"total":4,"data":[
			{"requestId":"r1","model":"deepseek-v3","credit":2.5,"requestTime":"2026-12-02 04:15:00"},
			{"requestId":"r2","model":"claude-sonnet","credit":1.5,"requestTime":"2026-12-02 04:45:00"},
			{"requestId":"r3","model":"deepseek-v3","credit":3.0,"requestTime":"2026-12-02 09:10:00"},
			{"requestId":"r4","model":"claude-sonnet","credit":2,"requestTime":"2026-12-02"}
		]}}`
	})
	s.now = func() time.Time { return time.Date(2026, 12, 2, 4, 0, 0, 0, time.UTC) } // 12:00 Beijing

	res1 := invoke(s, "GET", "/usage", "wb1", "1")
	if res1.StatusCode != 200 {
		t.Fatalf("1-day usage failed: %d %s", res1.StatusCode, res1.Body)
	}
	var out1 usageSummary
	if err := json.Unmarshal(res1.Body, &out1); err != nil {
		t.Fatal(err)
	}
	if out1.Granularity != "hour" || len(out1.Series) != 4 {
		t.Fatalf("expected hourly 4-point series, got granularity=%q series=%#v", out1.Granularity, out1.Series)
	}
	if out1.Series[0].Bucket != "04:00" || out1.Series[0].Model != "claude-sonnet" || out1.Series[0].Credits != 1.5 {
		t.Fatalf("unexpected first hourly point: %#v", out1.Series[0])
	}

	if point := out1.Series[3]; point.Bucket != "unknown-hour" || point.Model != "claude-sonnet" || point.Credits != 2 {
		t.Fatalf("expected date-only charge in unknown-hour bucket: %#v", point)
	}

	res7 := invoke(s, "GET", "/usage", "wb1", "7")
	if res7.StatusCode != 200 {
		t.Fatalf("7-day usage failed: %d %s", res7.StatusCode, res7.Body)
	}
	var out7 usageSummary
	if err := json.Unmarshal(res7.Body, &out7); err != nil {
		t.Fatal(err)
	}
	if out7.Granularity != "day" || len(out7.Series) != 2 {
		t.Fatalf("expected daily 2-point series, got granularity=%q series=%#v", out7.Granularity, out7.Series)
	}
	if point := out7.Series[0]; point.Bucket != "2026-12-02" || point.Credits != 3.5 || point.Requests != 2 {
		t.Fatalf("expected date-only charge in the daily total: %#v", point)
	}
	if out7.Series[1].Bucket != "2026-12-02" || out7.Series[1].Model != "deepseek-v3" || out7.Series[1].Credits != 5.5 || out7.Series[1].Requests != 2 {
		t.Fatalf("unexpected daily point: %#v", out7.Series[1])
	}
}

func TestFrozenAccountBlocksCreditsAndUsageLocally(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0}`
	})
	state := emptyState()
	c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}
	state.Frozen[stateIdentity(c)] = frozenEntry{Code: "11140", Message: "账号异常"}
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ path, days string }{{"/credits", ""}, {"/usage", "1"}} {
		res := invoke(s, "GET", tc.path, "wb1", tc.days)
		if res.StatusCode != 409 || !strings.Contains(string(res.Body), "限制") {
			t.Fatalf("frozen account was not blocked at %s: %d %s", tc.path, res.StatusCode, res.Body)
		}
	}
	if calls != 0 {
		t.Fatalf("frozen account reached upstream: %d", calls)
	}
}

func TestUsageReportsRestrictionOnSubsequentPage(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		if calls == 1 {
			return 200, `{"code":0,"data":{"total":2,"data":[{"requestId":"r1","model":"m","credit":3,"requestTime":"2026-12-02 01:00:00"}]}}`
		}
		return 403, `{"code":11140}`
	})
	res := invoke(s, "GET", "/usage", "wb1", "1")
	var out usageSummary
	if err := json.Unmarshal(res.Body, &out); err != nil || res.StatusCode != 200 || !out.Truncated || !out.Restricted || out.Requests != 1 {
		t.Fatalf("expected partial usage with restricted flag: %d %s", res.StatusCode, res.Body)
	}
	state, err := s.dataLocked()
	if err != nil || len(state.Frozen) != 1 || calls != 2 {
		t.Fatalf("restriction was not persisted: frozen=%v calls=%d err=%v", state.Frozen, calls, err)
	}
}

func TestCanceledScheduledTaskSyncReleasesSlot(t *testing.T) {
	calls := 0
	s := scheduleFixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0,"data":{"tasks":[]}}`
	})
	s.statePath = ""
	state := emptyState()
	state.Settings.Tasks = true
	state.Settings.TasksAt = "00:00"
	state.Settings.CheckinRandomMinutes = 0
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.lastUpstream = s.now()
	s.sleep = func(time.Duration) { cancel() }
	s.scheduleTick(ctx)
	if calls != 0 {
		t.Fatalf("canceled tick still called upstream: %d", calls)
	}
	c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if _, reserved := loaded.Slots["task-sync:"+stateIdentity(c)]; reserved {
		t.Fatalf("canceled task-sync kept its daily slot: %#v", loaded.Slots)
	}
	s.lastUpstream = time.Time{}
	s.sleep = nil
	s.scheduleTick(context.Background())
	if calls != 1 {
		t.Fatalf("released slot did not run on next tick: calls=%d", calls)
	}
}
