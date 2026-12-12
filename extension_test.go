package main

import (
	"context"
	"encoding/json"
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
