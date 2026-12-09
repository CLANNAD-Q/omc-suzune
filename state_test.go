package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCorruptStateIsBackedUpAndReset(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	const broken = `{"settings":{"auto_checkin":tru`
	if err := os.WriteFile(statePath, []byte(broken), 0o600); err != nil {
		t.Fatal(err)
	}
	s := fixture(t, siteCN, nil)
	s.statePath = statePath
	res := s.settings(request{Method: "GET"})
	if res.StatusCode != 200 {
		t.Fatalf("corrupt state should be recovered instead of failing: %d %s", res.StatusCode, res.Body)
	}
	var out struct {
		Persistence persistenceStatus `json:"persistence"`
		Settings    scheduleOptions   `json:"settings"`
		History     []event           `json:"history"`
	}
	if err := json.Unmarshal(res.Body, &out); err != nil {
		t.Fatal(err)
	}
	if out.Persistence.Recovered == "" || strings.ContainsAny(out.Persistence.Recovered, `/\`) {
		t.Fatalf("recovery was not reported as a file name: %s", res.Body)
	}
	if out.Settings != defaults() {
		t.Fatalf("defaults were not restored: %s", res.Body)
	}
	if out.History == nil {
		t.Fatalf("history must be an empty array: %s", res.Body)
	}
	backup := filepath.Join(filepath.Dir(statePath), out.Persistence.Recovered)
	if raw, err := os.ReadFile(backup); err != nil || string(raw) != broken {
		t.Fatalf("corrupt file was not preserved: %v %q", err, raw)
	}
	if raw, err := os.ReadFile(statePath); err != nil || !json.Valid(raw) {
		t.Fatalf("state file was not rebuilt: %v %s", err, raw)
	}
}

func TestInvalidScheduleIsRepairedInsteadOfDiscarded(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	state := emptyState()
	state.Settings.TravelMinutes = 0
	state.History = []event{{Kind: "checkin", Outcome: "done", Message: "kept"}}
	if err := os.WriteFile(statePath, marshal(state), 0o600); err != nil {
		t.Fatal(err)
	}
	s := newService(nil)
	s.statePath = statePath
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatalf("a bad schedule value must not fail the whole state: %v", err)
	}
	if loaded.Settings != defaults() || len(loaded.History) != 1 || loaded.History[0].Message != "kept" {
		t.Fatalf("repair lost data: %#v", loaded)
	}
	if s.recovered != "" {
		t.Fatalf("repair must not report a file recovery: %q", s.recovered)
	}
}

func TestStateCacheSeesExternalRewrite(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	s := newService(nil)
	s.statePath = statePath
	if err := s.saveLocked(emptyState()); err != nil {
		t.Fatal(err)
	}
	if loaded, err := s.dataLocked(); err != nil || loaded.Settings.Checkin {
		t.Fatalf("unexpected initial state: %v %#v", err, loaded)
	}
	// Another writer changes the file behind the cache.
	other := emptyState()
	other.Settings.Checkin = true
	if err := os.WriteFile(statePath, marshal(other), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded, err := s.dataLocked()
	if err != nil || !loaded.Settings.Checkin {
		t.Fatalf("cache hid an external rewrite: %v %#v", err, loaded)
	}
}

func TestResponsesWithoutExplicitCodeCountAsSuccess(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case buddyPath + "info":
			return 200, `{"data":{"buddy":{"id":17}}}`
		case buddyPath + "travel/status":
			return 200, `{"data":{"state":"arrived","record_id":17}}`
		case buddyPath + "travel/claim":
			return 200, `{"data":{}}`
		default:
			return 200, `{"data":{}}`
		}
	})
	if res := invoke(s, "POST", "/checkin", "wb1", ""); !strings.Contains(string(res.Body), `"claimed"`) {
		t.Fatalf("checkin without code field: %d %s", res.StatusCode, res.Body)
	}
	if res := invoke(s, "POST", "/travel", "wb1", ""); !strings.Contains(string(res.Body), `"done"`) {
		t.Fatalf("travel without code field: %d %s", res.StatusCode, res.Body)
	}
}

func TestReservePrunesStaleSlotsWhenFull(t *testing.T) {
	s := newService(nil)
	s.now = func() time.Time { return time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC) }
	c := credential{Type: siteCN, Site: siteCN, UID: "u", Access: "a"}
	other := credential{Type: siteCN, Site: siteCN, UID: "other", Access: "a"}
	state := emptyState()
	state.Settings.Checkin = true
	current := dueSlot(s.now(), "checkin", state.Settings)
	state.Slots["checkin:"+stateIdentity(other)] = current
	for i := 0; i < 4096; i++ {
		state.Slots[fmt.Sprintf("checkin:stale-%d", i)] = 1
	}
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	if !s.reserve("checkin", c) {
		t.Fatal("reserve should succeed")
	}
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded.Slots) != 2 {
		t.Fatalf("stale slots were not pruned: %d entries", len(loaded.Slots))
	}
	if _, ok := loaded.Slots["checkin:"+stateIdentity(c)]; !ok {
		t.Fatal("new reservation was lost")
	}
	if _, ok := loaded.Slots["checkin:"+stateIdentity(other)]; !ok {
		t.Fatal("a current slot for another account was pruned")
	}
}

func TestUsageDetailLimitBoundary(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":0,"data":{"total":0,"data":[]}}`
	})
	if res := invokeQuery(s, "GET", "/usage", "wb1", "7", "250"); res.StatusCode != 200 {
		t.Fatalf("detail=250 should be accepted: %d %s", res.StatusCode, res.Body)
	}
	if res := invokeQuery(s, "GET", "/usage", "wb1", "7", "251"); res.StatusCode != 400 {
		t.Fatalf("detail=251 should be rejected: %d %s", res.StatusCode, res.Body)
	}
}

func TestExportAllIsNotBoundedBySelectionLimit(t *testing.T) {
	s := fixture(t, siteCN, nil)
	old := s.host
	total := poolLimit + 20
	s.host = func(method string, arg any) (json.RawMessage, error) {
		switch method {
		case "host.auth.list":
			files := make([]map[string]any, 0, total)
			for i := 0; i < total; i++ {
				files = append(files, map[string]any{"auth_index": fmt.Sprintf("wb-%03d", i), "provider": siteCN, "label": fmt.Sprintf("acct-%03d", i)})
			}
			return marshal(map[string]any{"files": files}), nil
		case "host.auth.get":
			var in struct {
				Index string `json:"auth_index"`
			}
			if err := json.Unmarshal(marshal(arg), &in); err != nil {
				t.Fatal(err)
			}
			c := credential{Type: siteCN, Site: siteCN, UID: "uid-" + in.Index, Access: "token-" + in.Index}
			return marshal(map[string]any{"json": c}), nil
		}
		return old(method, arg)
	}
	res := s.exportPool([]byte(`{"confirm":true}`))
	if res.StatusCode != 200 {
		t.Fatalf("export all failed: %d %s", res.StatusCode, res.Body)
	}
	var out struct {
		Accounts []map[string]any `json:"accounts"`
	}
	if err := json.Unmarshal(res.Body, &out); err != nil || len(out.Accounts) != total {
		t.Fatalf("export all returned %d accounts: %v", len(out.Accounts), err)
	}
}

func TestResetStateRequiresConfirmationAndClearsHistory(t *testing.T) {
	s := fixture(t, siteCN, nil)
	s.statePath = ""
	state := emptyState()
	state.History = []event{{Kind: "checkin", Outcome: "done", Message: "old"}}
	state.Slots["checkin:x"] = 1
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	if res := s.resetState([]byte(`{}`)); res.StatusCode != 400 {
		t.Fatalf("reset without confirmation: %d", res.StatusCode)
	}
	res := s.resetState([]byte(`{"confirm":true}`))
	if res.StatusCode != 200 || strings.Contains(string(res.Body), "old") {
		t.Fatalf("reset did not clear history: %d %s", res.StatusCode, res.Body)
	}
	loaded, err := s.dataLocked()
	if err != nil || len(loaded.History) != 0 || len(loaded.Slots) != 0 {
		t.Fatalf("state was not cleared: %v %#v", err, loaded)
	}
}

func TestSettingsResetRouteIsWired(t *testing.T) {
	s := fixture(t, siteCN, nil)
	s.statePath = ""
	if res := s.handle(request{Method: "GET", Path: management + "/settings/reset"}); res.StatusCode != 404 {
		t.Fatalf("GET on the reset route must not be routed: %d", res.StatusCode)
	}
	res := s.handle(request{Method: "POST", Path: management + "/settings/reset", Body: []byte(`{"confirm":true}`)})
	if res.StatusCode != 200 || strings.Contains(string(res.Body), "error") {
		t.Fatalf("reset route failed: %d %s", res.StatusCode, res.Body)
	}
}
