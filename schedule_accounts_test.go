package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPerAccountDailyPermissions(t *testing.T) {
	st := emptyState()
	st.Settings.Checkin, st.Settings.CheckinIntl, st.Settings.Tasks, st.Settings.Travel = true, true, true, true
	st.CheckinAccounts = map[string]bool{"sign": true, "both": true}
	st.ClaimAccounts = map[string]bool{"claim": true, "both": true}
	c := credential{Type: siteCN, Site: siteCN, UID: "user", Access: "access"}
	for _, tc := range []struct {
		index       string
		sign, claim bool
	}{
		{"none", false, false},
		{"sign", true, false},
		{"claim", false, true},
		{"both", true, true},
	} {
		a := account{Index: tc.index, Disabled: true}
		for kind, want := range map[string]bool{"checkin": tc.sign, "task-sync": tc.claim, "travel": false} {
			if got := st.enabledFor(kind, c, a); got != want {
				t.Errorf("disabled %s %s = %v, want %v", tc.index, kind, got, want)
			}
		}
	}
	a := account{Index: "both", Disabled: true}
	c.Site = siteIntl
	if st.enabledFor("task-sync", c, a) || !st.enabledFor("checkin", c, a) {
		t.Fatal("international account must only check in")
	}
	c.Site, c.Enterprise = siteCN, "org"
	if st.enabledFor("task-sync", c, a) || st.enabledFor("checkin", c, a) {
		t.Fatal("organization account allowed")
	}
	c.Enterprise, a.Unavailable = "", true
	if st.enabledFor("task-sync", c, a) || st.enabledFor("checkin", c, a) {
		t.Fatal("unavailable login allowed")
	}
}

func TestExplicitRewardsReplaceLegacyGrowth(t *testing.T) {
	s := newService(nil)
	plan := scheduleWire{scheduleOptions: defaults(), ClaimAccounts: map[string]bool{"off": true}}
	plan.Tasks = true
	if r := s.settings(request{Method: "POST", Body: marshal(plan)}); r.StatusCode != 200 {
		t.Fatal(string(r.Body))
	}
	state, err := s.dataLocked()
	if err != nil || state.Settings.Tasks || !state.ClaimAccounts["off"] {
		t.Fatalf("explicit rewards kept the global plan: %v %v", state.Settings, err)
	}
	plan.ClaimAccounts = map[string]bool{"": true}
	if r := s.settings(request{Method: "POST", Body: marshal(plan)}); r.StatusCode != 400 {
		t.Fatalf("accepted an empty account key: %s", r.Body)
	}
	state.ClaimAccounts["off"] = false
	saved, err := s.dataLocked()
	if err != nil || !saved.ClaimAccounts["off"] {
		t.Fatal("invalid save or a caller mutation changed the persisted plan")
	}
}

func TestDisabledClaimOnlySchedule(t *testing.T) {
	const listURL = chinaAPI + "/v2/activity/growth/tasks"
	const rewardURL = chinaAPI + "/activity/growth/tasks/chat_5/claim"
	now := time.Date(2026, 12, 17, 9, 10, 0, 0, beijing)
	cred := credential{Type: siteCN, Site: siteCN, UID: "user", Access: "access", Disabled: true}
	calls := []string{}
	s := newService(func(method string, arg any) (json.RawMessage, error) {
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[{"auth_index":"off","provider":"workbuddy","disabled":true,"status":"disabled","priority":17}]}`), nil
		case "host.auth.get_runtime":
			return json.RawMessage(`{"auth":{"auth_index":"off","provider":"workbuddy","disabled":true,"status":"disabled","priority":17}}`), nil
		case "host.auth.get":
			return marshal(map[string]any{"json": cred}), nil
		case "host.http.do":
			r := arg.(map[string]any)["request"].(upstreamRequest)
			calls = append(calls, r.Method+" "+r.URL)
			switch r.URL {
			case listURL:
				return marshal(upstreamResult{200, []byte(`{"code":0,"data":{"tasks":[
					{"task_code":"skill_1","accept_status":"not_accepted"},
					{"task_code":"expert_5","accept_status":"accepted","current":2,"target":5},
					{"task_code":"create_canvas","accept_status":"claimed"},
					{"task_code":"automation_1","accept_status":"completed","locked":true},
					{"task_code":"playbook_prompt","accept_status":"completed","valid_end":"2025-01-01T00:00:00Z"},
					{"task_code":"unsupported","accept_status":"completed"},
					{"task_code":"chat_5","accept_status":"accepted","current":5,"target":5},
					{"task_code":"chat_5","accept_status":"completed"}
				]}}`)}), nil
			case rewardURL:
				return marshal(upstreamResult{200, []byte(`{"code":0}`)}), nil
			}
			t.Fatalf("unexpected upstream call: %v", calls)
		default:
			t.Fatalf("unexpected host operation (including any routing or credential mutation): %s", method)
		}
		return nil, nil
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	s.now = func() time.Time { return now }
	s.sleep = func(time.Duration) {}
	plan := scheduleWire{scheduleOptions: defaults(), ClaimAccounts: map[string]bool{"off": true, "ignored": false}}
	if r := s.settings(request{Method: "POST", Body: marshal(plan)}); r.StatusCode != 200 || !strings.Contains(string(r.Body), `"claim_accounts":{"off":true}`) {
		t.Fatalf("claim-only save: %s", r.Body)
	}
	for _, path := range []string{"/checkin", "/task-sync", "/tasks", "/travel", "/adopt"} {
		if res := invoke(s, "POST", path, "off", ""); res.StatusCode != 409 {
			t.Fatalf("claim permission leaked to %s: %s", path, res.Body)
		}
	}
	for _, path := range []string{"/probe", "/checkin-status", "/growth", "/credits", "/today-usage"} {
		if res := invoke(s, "GET", path, "off", ""); res.StatusCode != 409 {
			t.Fatalf("claim permission leaked to %s: %s", path, res.Body)
		}
	}
	cred.Expires = now.Add(-time.Minute).UnixMilli()
	s.scheduleTick(context.Background())
	cred.Expires = now.Add(time.Hour).UnixMilli()
	now = now.Add(-time.Second)
	s.scheduleTick(context.Background())
	if len(calls) != 0 {
		t.Fatalf("expired or early execution: %v", calls)
	}
	now = now.Add(time.Second)
	s.scheduleTick(context.Background())
	other := newService(s.host)
	other.now, other.statePath, other.sleep = s.now, s.statePath, s.sleep
	other.scheduleTick(context.Background())
	if len(calls) != 2 || calls[0] != "GET "+listURL || calls[1] != "POST "+rewardURL {
		t.Fatalf("only one completed task should be claimed: %v", calls)
	}
	state, err := other.dataLocked()
	if err != nil || !state.ClaimAccounts["off"] || len(state.History) != 1 || state.History[0].Kind != "task-claim" || !state.History[0].Auto || state.History[0].Outcome != "done" {
		t.Fatalf("bad claim history: %v %v", err, state.History)
	}
	if a, code, _ := other.account("off"); code != 0 || !a.Disabled {
		t.Fatal("account no longer disabled after claiming")
	}
	if res := other.resetState([]byte(`{"confirm":true}`)); res.StatusCode != 200 || strings.Contains(string(res.Body), "claim_accounts") {
		t.Fatalf("reset retained reward selection: %s", res.Body)
	}
}

func TestDailyWriteRechecksPlanAndCredential(t *testing.T) {
	for _, kind := range []string{"checkin", "task-sync"} {
		for _, change := range []string{"deselect", "expire", "freeze", "next day"} {
			t.Run(kind+"/"+change, func(t *testing.T) {
				var s *service
				c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}
				state := emptyState()
				state.Settings.CheckinByAccount = true
				state.CheckinAccounts = map[string]bool{"wb1": true}
				state.ClaimAccounts = map[string]bool{"wb1": true}
				calls := 0
				s = scheduleFixture(t, siteCN, func(r upstreamRequest) (int, string) {
					calls++
					if calls != 1 {
						t.Fatalf("write after %s: %s", change, r.URL)
					}
					switch change {
					case "deselect":
						if res := s.settings(request{Method: "POST", Body: marshal(defaults())}); res.StatusCode != 200 {
							t.Fatal("cannot clear plan")
						}
					case "expire":
						c.Expires = s.now().Add(-time.Minute).UnixMilli()
					case "freeze":
						s.freezeAccount(c, "11140", "restricted")
					case "next day":
						tomorrow := s.now().Add(24 * time.Hour)
						s.now = func() time.Time { return tomorrow }
					}
					if kind == "checkin" {
						return 200, checkinAvailableReply
					}
					return 200, `{"code":0,"data":{"tasks":[{"task_code":"chat_5","accept_status":"completed"}]}}`
				})
				base := s.host
				s.host = func(method string, arg any) (json.RawMessage, error) {
					if method == "host.auth.get" {
						return marshal(map[string]any{"json": c}), nil
					}
					return base(method, arg)
				}
				if err := s.saveLocked(state); err != nil {
					t.Fatal(err)
				}
				s.recordActivity(context.Background(), "", account{Index: "wb1"}, c, kind, nil, true)
				if calls != 1 {
					t.Fatalf("expected one status read, got %d", calls)
				}
			})
		}
	}
}
