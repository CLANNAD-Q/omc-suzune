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

func TestPoolImportIsIncrementalAndDisabledByDefault(t *testing.T) {
	s := fixture(t, siteCN, nil)
	old := s.host
	var writes []struct {
		Name string
		JSON credential
	}
	s.host = func(method string, input any) (json.RawMessage, error) {
		if method != "host.auth.save" {
			return old(method, input)
		}
		var x struct {
			Name string
			JSON credential
		}
		if json.Unmarshal(marshal(input), &x) != nil {
			t.Fatal("bad save")
		}
		writes = append(writes, x)
		return json.RawMessage(`{}`), nil
	}
	res := s.importPool([]byte(`{"data":{"workbuddy":{"uid":"fake-uid","access":"not-an-overwrite"},"codebuddy-ai#new":{"type":"oauth","uid":17,"access":"new-token","refresh":"rotation","refreshExpiresAt":1893456000000},"unrelated#account":{"type":"oauth","uid":"other","access":"synthetic"}}}`))
	if res.StatusCode != 200 || len(writes) != 1 || writes[0].JSON.Site != siteIntl || !writes[0].JSON.Disabled || writes[0].JSON.UID != "17" || !strings.HasPrefix(writes[0].Name, "workbuddy-import-") || strings.Contains(string(res.Body), "new-token") || !strings.Contains(string(res.Body), `"duplicate":1`) {
		t.Fatalf("invalid import: %s (writes %d)", res.Body, len(writes))
	}
	if c := writes[0].JSON; c.Type != siteCN || c.RefreshExpires != 1893456000000 {
		t.Fatalf("legacy OAuth metadata was not normalized: type=%s refresh_expires=%d", c.Type, c.RefreshExpires)
	}
	if r := s.exportPool([]byte(`{}`)); r.StatusCode != 400 {
		t.Fatal("export without confirmation")
	}
	if r := s.exportPool([]byte(`{"confirm":true,"auth_indexes":["not-selected"]}`)); r.StatusCode != 404 {
		t.Fatal("exported wrong account")
	}
	if r := s.exportPool([]byte(`{"confirm":true,"auth_indexes":["wb1"]}`)); r.StatusCode != 200 || !strings.Contains(string(r.Body), `"access_token":"never-return"`) || r.Headers.Get("Cache-Control") != "no-store" {
		t.Fatal("backup missing")
	}
}

func TestRecordsAcceptsAccountsEnvelope(t *testing.T) {
	rows, ok := records(json.RawMessage(`{"accounts":[{"uid":"new-uid","access":"new-token"}]}`))
	if !ok || len(rows) != 1 || string(rows[0]) != `{"uid":"new-uid","access":"new-token"}` {
		t.Fatalf("unexpected accounts envelope: ok=%v rows=%s", ok, rows)
	}
}

func TestPersistedScheduleIsOptInAndReservesDailySlot(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) { calls++; return 200, `{"code":0}` })
	fixtureHost := s.host
	s.host = func(method string, arg any) (json.RawMessage, error) {
		if method == "host.http.do" {
			req := arg.(map[string]any)
			if req["host_callback_id"] != "" {
				t.Fatal("not a scheduled checkin")
			}
			calls++
			switch req["request"].(upstreamRequest).URL {
			case checkinStatusURL:
				return marshal(upstreamResult{200, []byte(checkinAvailableReply)}), nil
			case checkinClaimURL:
				return marshal(upstreamResult{200, []byte(checkinReceiptReply)}), nil
			default:
				t.Fatal("unexpected scheduled checkin endpoint")
			}
		}
		return fixtureHost(method, arg)
	}
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	s.scheduleTick(context.Background())
	if calls != 0 {
		t.Fatal("ran without consent")
	}
	o := defaults()
	o.Checkin = true
	o.CheckinAt = "00:00"
	o.CheckinRandomMinutes = 0
	if r := s.settings(request{Method: "POST", Body: marshal(o)}); r.StatusCode != 200 {
		t.Fatal(string(r.Body))
	}
	ctx, cancel := context.WithCancel(context.Background())
	base := s.host
	s.host = func(method string, arg any) (json.RawMessage, error) {
		out, err := base(method, arg)
		if method == "host.http.do" && arg.(map[string]any)["request"].(upstreamRequest).URL == checkinClaimURL {
			cancel()
		}
		return out, err
	}
	s.scheduleTick(ctx)
	other := newService(s.host)
	other.now = s.now
	other.statePath = s.statePath
	other.scheduleTick(context.Background())
	if calls != 2 {
		t.Fatalf("duplicate attempt: %d", calls)
	}
	r := other.settings(request{Method: "GET"})
	if !strings.Contains(string(r.Body), `"auto":true`) || strings.Contains(string(r.Body), "never-return") {
		t.Fatal(string(r.Body))
	}
	if err := os.WriteFile(s.statePath, []byte(`invalid`), 0600); err != nil {
		t.Fatal(err)
	}
	other.scheduleTick(context.Background())
	if calls != 2 {
		t.Fatal("ran with invalid state")
	}
}

func TestTasksRespectOfficialProgress(t *testing.T) {
	posts := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case chinaAPI + "/v2/activity/growth/tasks":
			return 200, `{"code":0,"data":{"tasks":[{"task_code":"create_canvas","accept_status":"accepted","progress":{"current":1,"target":1}},{"code":"chat_5","acceptStatus":"not_accepted","progress":{"current":0,"target":5}}]}}`
		case chinaAPI + "/activity/growth/tasks/create_canvas/claim":
			posts++
			return 200, `{"code":0}`
		case chinaAPI + "/v2/activity/growth/tasks/accept":
			posts++
			if !strings.Contains(string(r.Body), `"chat_5"`) {
				t.Fatal(string(r.Body))
			}
			return 200, `{"code":0,"data":{"results":[{"status":"accepted","task_code":"chat_5"}]}}`
		default:
			t.Fatalf("unexpected outbound request: %s", r.URL)
			return 500, ""
		}
	})
	r := s.handle(request{Method: "POST", Path: management + "/tasks", Callback: "callback", Body: []byte(`{"auth_index":"wb1","action":"claim","code":"chat_5"}`)})
	if posts != 0 || !strings.Contains(string(r.Body), "skipped") {
		t.Fatal(string(r.Body))
	}
	r = invoke(s, "POST", "/task-sync", "wb1", "")
	if posts != 2 || !strings.Contains(string(r.Body), "领奖 1、接取 1") {
		t.Fatal(string(r.Body), posts)
	}
}

func TestCatalogProjectsModelsAndFiltersPromotions(t *testing.T) {
	config := json.RawMessage(`{"agents":[{"name":"cli","models":["m"]}],"models":[{"id":"m","credits":"x0.25 credits","maxInputTokens":16384}],"modelTiers":[{"modelIds":["m"],"badge":{"label":"Pro"}}],"modelPromotions":[{"kind":"discount","modelIds":["m"],"badge":{"label":"expired"},"schedule":{"validUntil":"2026-11-01T00:00:00Z"}},{"kind":"discount","modelIds":["m"],"badge":{"label":"active"}}]}`)
	out, ok := modelsFrom(wbReply{Data: config}, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
	if !ok || len(out) != 1 || out[0].Rate == nil || *out[0].Rate != 0.25 || out[0].Promo != "active" || out[0].Tier != "Pro" || out[0].Context != 16384 {
		t.Fatalf("unexpected catalog: %#v", out)
	}
}

func TestCatalogFormatsDailyPromotionWindows(t *testing.T) {
	config := json.RawMessage(`{
		"agents":[{"name":"cli","models":["m1","m2"]}],
		"models":[{"id":"m1","credits":"1.0"},{"id":"m2","credits":"0.5"}],
		"modelPromotions":[
			{"kind":"discount","modelIds":["m1"],"badge":{"label":"半价"},"schedule":{"daily":[{"start":"23:00","end":"8:00"}]}},
			{"kind":"discount","modelIds":["m1"],"badge":{"label":"八折"},"schedule":{"daily":[{"start":"9:00","end":"12:00"}]}},
			{"kind":"discount","modelIds":["m2"],"schedule":{"daily":[{"start":"9:00","end":"12:00"}]}}
		]
	}`)
	out, ok := modelsFrom(wbReply{Data: config}, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
	if !ok || len(out) != 2 {
		t.Fatalf("unexpected catalog: %v %#v", ok, out)
	}
	if out[0].Promo != "半价（23:00–08:00） · 八折（09:00–12:00）" {
		t.Fatalf("unexpected m1 promo: %q", out[0].Promo)
	}
	if out[1].Promo != "时段优惠（09:00–12:00）" {
		t.Fatalf("unexpected m2 promo: %q", out[1].Promo)
	}
}

func TestIndependentAccountAllowsDisabledActivitiesSafely(t *testing.T) {
	var upstream []string
	creds := map[string]credential{
		"wb-intl-off": {Type: siteCN, Site: siteIntl, UID: "u-intl-off", Access: "tok-intl-off", Disabled: true},
		"wb-cn-off":   {Type: siteCN, Site: siteCN, UID: "u-cn-off", Access: "tok-cn-off", Disabled: true},
		"wb-skip":     {Type: siteCN, Site: siteIntl, UID: "u-skip", Access: "tok-skip", Disabled: true},
		"wb-expired":  {Type: siteCN, Site: siteIntl, UID: "u-exp", Access: "tok-exp", Disabled: true, Expires: time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC).UnixMilli()},
	}
	s := newService(func(method string, arg any) (json.RawMessage, error) {
		input := marshal(arg)
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[
				{"auth_index":"wb-intl-off","provider":"workbuddy","label":"IntlOff","status":"disabled","disabled":true},
				{"auth_index":"wb-cn-off","provider":"workbuddy","label":"CNOff","status":"disabled","disabled":true},
				{"auth_index":"wb-skip","provider":"workbuddy","label":"SkipOff","status":"disabled","disabled":true},
				{"auth_index":"wb-expired","provider":"workbuddy","label":"ExpOff","status":"disabled","disabled":true}
			]}`), nil
		case "host.auth.get_runtime":
			var in struct {
				Index string `json:"auth_index"`
			}
			_ = json.Unmarshal(input, &in)
			return marshal(map[string]any{"auth": map[string]any{"auth_index": in.Index, "provider": siteCN, "disabled": true}}), nil
		case "host.auth.get":
			var in struct {
				Index string `json:"auth_index"`
			}
			_ = json.Unmarshal(input, &in)
			c, ok := creds[in.Index]
			if !ok {
				return nil, fmt.Errorf("missing %s", in.Index)
			}
			return marshal(map[string]any{"json": c}), nil
		case "host.http.do":
			var call struct {
				Request upstreamRequest
			}
			_ = json.Unmarshal(input, &call)
			uid := call.Request.Headers.Get("X-User-Id")
			upstream = append(upstream, uid+":"+call.Request.URL)
			switch call.Request.URL {
			case checkinStatusURL, intlCheckinStatusURL:
				return marshal(upstreamResult{200, []byte(checkinAvailableReply)}), nil
			case checkinClaimURL, intlCheckinClaimURL:
				return marshal(upstreamResult{200, []byte(checkinReceiptReply)}), nil
			case chinaAPI + "/v2/activity/growth/tasks":
				return marshal(upstreamResult{200, []byte(`{"code":0,"data":{"tasks":[]}}`)}), nil
			default:
				return marshal(upstreamResult{200, []byte(`{"code":0,"data":{}}`)}), nil
			}
		default:
			t.Fatalf("unexpected method: %s", method)
			return nil, nil
		}
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	s.now = func() time.Time { return time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC) }
	s.sleep = func(time.Duration) {}

	payload := marshal(map[string]any{
		"auto_checkin":           false,
		"auto_checkin_intl":      false,
		"checkin_by_account":     true,
		"auto_tasks":             false,
		"claim_accounts":         map[string]bool{"wb-cn-off": true},
		"auto_travel":            false,
		"checkin_at":             "09:05",
		"checkin_random_minutes": 0,
		"tasks_at":               "09:10",
		"travel_minutes":         30,
		"checkin_accounts": map[string]bool{
			"wb-intl-off": true,
			"wb-cn-off":   true,
			"wb-expired":  true,
		},
	})
	if res := s.settings(request{Method: "POST", Body: payload}); res.StatusCode != 200 {
		t.Fatalf("save settings failed: %d %s", res.StatusCode, res.Body)
	}

	s.scheduleTick(context.Background())

	joined := strings.Join(upstream, "\n")
	if !strings.Contains(joined, "u-intl-off:"+intlCheckinClaimURL) {
		t.Fatalf("expected disabled independent intl account to check in, got:\n%s", joined)
	}
	if !strings.Contains(joined, "u-cn-off:"+checkinClaimURL) || !strings.Contains(joined, "u-cn-off:"+chinaAPI+"/v2/activity/growth/tasks") {
		t.Fatalf("expected disabled independent cn account to run checkin and tasks, got:\n%s", joined)
	}
	if strings.Contains(joined, "u-skip:") || strings.Contains(joined, "u-exp:") {
		t.Fatalf("non-opted-in or expired disabled account must not run, got:\n%s", joined)
	}

	// Non-activity routes stay blocked for disabled accounts even with independent flag.
	if res := s.handle(request{Method: "GET", Path: management + "/credits", Query: map[string][]string{"auth_index": {"wb-intl-off"}}}); res.StatusCode != 409 {
		t.Fatalf("credits must stay blocked for disabled account: %d %s", res.StatusCode, res.Body)
	}
	if res := s.handle(request{Method: "GET", Path: management + "/checkin-status", Callback: "cb", Query: map[string][]string{"auth_index": {"wb-intl-off"}}}); res.StatusCode != 200 {
		t.Fatalf("checkin-status should work for disabled independent account: %d %s", res.StatusCode, res.Body)
	}
	if res := s.handle(request{Method: "GET", Path: management + "/checkin-status", Callback: "cb", Query: map[string][]string{"auth_index": {"wb-skip"}}}); res.StatusCode != 409 {
		t.Fatalf("non-independent disabled account must remain blocked: %d %s", res.StatusCode, res.Body)
	}
	if res := s.handle(request{Method: "GET", Path: management + "/accounts"}); res.StatusCode != 200 || !strings.Contains(string(res.Body), `"independent_activity":true`) {
		t.Fatalf("accounts response missing independent_activity: %d %s", res.StatusCode, res.Body)
	}

	// Resetting clears independent account toggles and blocks disabled manual actions again.
	if res := s.handle(request{Method: "POST", Path: management + "/settings/reset", Body: []byte(`{"confirm":true}`)}); res.StatusCode != 200 {
		t.Fatalf("reset failed: %d %s", res.StatusCode, res.Body)
	}
	if res := s.handle(request{Method: "POST", Path: management + "/checkin", Callback: "cb", Body: []byte(`{"auth_index":"wb-intl-off"}`)}); res.StatusCode != 409 {
		t.Fatalf("expected disabled account to be blocked after reset: %d %s", res.StatusCode, res.Body)
	}
}

func TestCheckinRandomWindowSpreadsAccountsAndClampsBeforeMidnight(t *testing.T) {
	s := newService(func(method string, arg any) (json.RawMessage, error) {
		input := marshal(arg)
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[
				{"auth_index":"wb-a","provider":"workbuddy","label":"A","status":"active"},
				{"auth_index":"wb-b","provider":"workbuddy","label":"B","status":"active"}
			]}`), nil
		case "host.auth.get":
			var in struct {
				Index string `json:"auth_index"`
			}
			_ = json.Unmarshal(input, &in)
			return marshal(map[string]any{"json": credential{Type: siteCN, Site: siteCN, UID: "uid-" + in.Index, Access: "tok-" + in.Index}}), nil
		default:
			t.Fatalf("unexpected method: %s", method)
			return nil, nil
		}
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	dayNow := time.Date(2026, 12, 17, 1, 0, 0, 0, time.UTC) // 09:00 BJT
	s.now = func() time.Time { return dayNow }

	payload := marshal(map[string]any{
		"auto_checkin":           true,
		"checkin_at":             "09:00",
		"checkin_random_minutes": 60,
		"tasks_at":               "09:10",
		"travel_minutes":         30,
	})
	if res := s.settings(request{Method: "POST", Body: payload}); res.StatusCode != 200 {
		t.Fatalf("save settings failed: %d %s", res.StatusCode, res.Body)
	}
	st, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if st.RandomSeed == "" {
		t.Fatal("expected random seed to be generated when checkin_random_minutes > 0")
	}

	credA := credential{Type: siteCN, Site: siteCN, UID: "uid-wb-a", Access: "tok-wb-a"}
	credB := credential{Type: siteCN, Site: siteCN, UID: "uid-wb-b", Access: "tok-wb-b"}
	targetA, okA := accountTargetTime(dayNow, "checkin", st, credA)
	targetB, okB := accountTargetTime(dayNow, "checkin", st, credB)
	if !okA || !okB {
		t.Fatalf("expected valid target times, got %v %v", okA, okB)
	}
	if targetA.Equal(targetB) {
		t.Fatalf("expected per-account jitter to differ, both got %v", targetA)
	}
	base := time.Date(2026, 12, 17, 9, 0, 0, 0, beijing)
	if targetA.Before(base) || targetA.After(base.Add(60*time.Minute)) {
		t.Fatalf("targetA out of [09:00, 10:00]: %v", targetA)
	}
	if targetB.Before(base) || targetB.After(base.Add(60*time.Minute)) {
		t.Fatalf("targetB out of [09:00, 10:00]: %v", targetB)
	}

	s.now = func() time.Time { return targetA.Add(-time.Second) }
	if s.reserveFor("checkin", credA, "wb-a") {
		t.Fatalf("should not reserve before randomized target %v", targetA)
	}
	s.now = func() time.Time { return targetA }
	if !s.reserveFor("checkin", credA, "wb-a") {
		t.Fatalf("should reserve at randomized target %v", targetA)
	}

	// Accounts API exposes today's randomized HH:MM target.
	s.now = func() time.Time { return dayNow }
	res := s.handle(request{Method: "GET", Path: management + "/accounts"})
	if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"checkin_target":"`+targetA.Format("15:04")+`"`) {
		t.Fatalf("expected checkin_target in accounts response: %d %s", res.StatusCode, res.Body)
	}

	// Late base time clamps within the same Beijing day before midnight.
	st.Settings.CheckinAt = "23:50"
	st.Settings.CheckinRandomMinutes = 60
	lateTarget, ok := accountTargetTime(dayNow, "checkin", st, credA)
	if !ok || beijingDay(lateTarget) != beijingDay(dayNow) || lateTarget.After(time.Date(2026, 12, 17, 23, 58, 59, 0, beijing)) {
		t.Fatalf("late randomized target must clamp within same Beijing day: %v", lateTarget)
	}
}

func TestPerAccountPlanClearsLegacyTasksAndHidesBlockedTargets(t *testing.T) {
	dayNow := time.Date(2026, 12, 17, 1, 0, 0, 0, time.UTC)
	credOK := credential{Type: siteCN, Site: siteCN, UID: "uid-ok", Access: "tok-ok"}
	credFrozen := credential{Type: siteCN, Site: siteCN, UID: "uid-frozen", Access: "tok-frozen"}
	credExpired := credential{Type: siteCN, Site: siteCN, UID: "uid-expired", Access: "tok-expired", Expires: dayNow.Add(-time.Minute).UnixMilli()}
	s := newService(func(method string, arg any) (json.RawMessage, error) {
		input := marshal(arg)
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[
				{"auth_index":"wb-ok","provider":"workbuddy","label":"OK","status":"active"},
				{"auth_index":"wb-frozen","provider":"workbuddy","label":"Frozen","status":"active"},
				{"auth_index":"wb-expired","provider":"workbuddy","label":"Expired","status":"active"}
			]}`), nil
		case "host.auth.get":
			var in struct {
				Index string `json:"auth_index"`
			}
			_ = json.Unmarshal(input, &in)
			switch in.Index {
			case "wb-frozen":
				return marshal(map[string]any{"json": credFrozen}), nil
			case "wb-expired":
				return marshal(map[string]any{"json": credExpired}), nil
			default:
				return marshal(map[string]any{"json": credOK}), nil
			}
		default:
			t.Fatalf("unexpected method: %s", method)
			return nil, nil
		}
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	s.now = func() time.Time { return dayNow }
	s.freezeAccount(credFrozen, "11140", "restricted")

	payload := marshal(map[string]any{
		"checkin_by_account":     true,
		"auto_tasks":             true,
		"checkin_accounts":       map[string]bool{"wb-ok": true, "wb-frozen": true, "wb-expired": true},
		"checkin_at":             "09:05",
		"checkin_random_minutes": 5,
		"tasks_at":               "09:10",
		"travel_minutes":         30,
	})
	if res := s.settings(request{Method: "POST", Body: payload}); res.StatusCode != 200 {
		t.Fatalf("save settings failed: %d %s", res.StatusCode, res.Body)
	}
	st, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if st.Settings.Tasks {
		t.Fatalf("expected checkin_by_account save with omitted claim_accounts to clear legacy auto_tasks")
	}

	res := s.handle(request{Method: "GET", Path: management + "/accounts"})
	if res.StatusCode != 200 {
		t.Fatalf("accounts request failed: %d %s", res.StatusCode, res.Body)
	}
	var out struct {
		Accounts []account `json:"accounts"`
	}
	if err := json.Unmarshal(res.Body, &out); err != nil {
		t.Fatal(err)
	}
	byID := map[string]account{}
	for _, a := range out.Accounts {
		byID[a.Index] = a
	}
	if byID["wb-ok"].CheckinTarget == "" {
		t.Fatalf("expected active account to expose checkin_target, got %+v", byID["wb-ok"])
	}
	if !byID["wb-frozen"].Frozen || byID["wb-frozen"].CheckinTarget != "" {
		t.Fatalf("expected frozen account to omit checkin_target, got %+v", byID["wb-frozen"])
	}
	if !byID["wb-expired"].Expired || byID["wb-expired"].CheckinTarget != "" {
		t.Fatalf("expected expired account to omit checkin_target, got %+v", byID["wb-expired"])
	}
}
