package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func fixture(t *testing.T, site string, upstream func(upstreamRequest) (int, string)) *service {
	t.Helper()
	s := newService(func(method string, arg any) (json.RawMessage, error) {
		input := marshal(arg)
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[{"auth_index":"wb1","provider":"workbuddy","label":"示例","status":"active","access":"never-return"},{"auth_index":"other","provider":"codex"}]}`), nil
		case "host.auth.get_runtime":
			if strings.Contains(string(input), `"other"`) {
				return json.RawMessage(`{"auth":{"auth_index":"other","provider":"codex"}}`), nil
			}
			return json.RawMessage(`{"auth":{"auth_index":"wb1","provider":"workbuddy"}}`), nil
		case "host.auth.get":
			if !strings.Contains(string(input), `"wb1"`) {
				t.Fatalf("unexpected secret read for %s", input)
			}
			return marshal(map[string]any{"json": map[string]string{"type": "workbuddy", "site": site, "uid": "fake-uid", "access": "never-return", "refresh": "rotation-owner-is-cpa"}}), nil
		case "host.auth.models":
			return json.RawMessage(`{"credentials":[{"auth_index":"wb1","provider":"workbuddy","models":["test-b","test-a"]}]}`), nil
		case "host.http.do":
			var call struct {
				CB      string `json:"host_callback_id"`
				Request upstreamRequest
			}
			if err := json.Unmarshal(input, &call); err != nil || call.CB != "callback" {
				t.Fatalf("invalid upstream request: %v", err)
			}
			if call.Request.Headers.Get("Authorization") != "Bearer never-return" {
				t.Fatal("missing auth header")
			}
			if upstream == nil {
				t.Fatal("unexpected outbound request")
			}
			status, body := upstream(call.Request)
			return marshal(upstreamResult{status, []byte(body)}), nil
		default:
			return nil, errors.New("unexpected callback")
		}
	})
	s.now = func() time.Time { return time.Date(2026, 12, 1, 16, 1, 0, 0, time.UTC) }
	// Keep the upstream pacer from adding real delays to unit tests.
	s.sleep = func(time.Duration) {}
	return s
}

func invokeQuery(s *service, method, path, index, days, detail string) response {
	query := url.Values{"auth_index": {index}, "days": {days}}
	if detail != "" {
		query.Set("detail", detail)
	}
	return s.handle(request{Method: method, Path: management + path, Callback: "callback", Query: query, Body: marshal(map[string]string{"auth_index": index})})
}

func invoke(s *service, method, path, index, days string) response {
	return invokeQuery(s, method, path, index, days, "")
}

func TestRegistrationAndPublicAssets(t *testing.T) {
	s := fixture(t, siteCN, nil)
	if res := string(s.dispatch("management.register", nil)); !strings.Contains(res, `"Menu":"铃音"`) || !strings.Contains(res, `"Path":"`+resources+`workbuddy.svg"`) {
		t.Fatal(res)
	}
	if res := s.handle(request{Method: "GET", Path: resources + "ui"}); res.StatusCode != 200 || !strings.Contains(string(res.Body), "铃音") {
		t.Fatalf("invalid UI: %d", res.StatusCode)
	}
	reg := string(s.dispatch("plugin.register", nil))
	if !strings.Contains(reg, `"Author":"CLANNAD-Q"`) || !strings.Contains(reg, `"GitHubRepository":"https://github.com/CLANNAD-Q/omc-suzune"`) || !strings.Contains(reg, `data:image/svg+xml;base64,`) {
		t.Fatal("missing local project identity or logo")
	}
	for _, icon := range []string{"mark.svg", "workbuddy.svg"} {
		res := s.handle(request{Method: "GET", Path: resources + icon})
		if res.StatusCode != 200 || !strings.HasPrefix(res.Headers.Get("Content-Type"), "image/svg+xml") || !strings.HasPrefix(string(res.Body), "<svg") {
			t.Fatalf("invalid %s response: %d", icon, res.StatusCode)
		}
	}
	for _, path := range []string{resources + "accounts", resources + "../accounts", management + "/checkin"} {
		if res := s.handle(request{Method: "GET", Path: path}); res.StatusCode != 404 {
			t.Fatalf("unregistered route accepted: %s", path)
		}
	}
}

func TestListsOnlyWorkBuddyAndNeverReturnsSecrets(t *testing.T) {
	s := fixture(t, siteIntl, nil)
	res := invoke(s, "GET", "/accounts", "", "")
	body := string(res.Body)
	if res.StatusCode != 200 || !strings.Contains(body, siteIntl) || strings.Contains(body, "codex") || strings.Contains(body, "never-return") || strings.Contains(body, "fake-uid") {
		t.Fatal(body)
	}
	if res := invoke(s, "GET", "/models", "wb1", ""); string(res.Body) != `{"models":["test-a","test-b"]}` {
		t.Fatal(string(res.Body))
	}
	if res := invoke(s, "POST", "/checkin", "other", ""); res.StatusCode != 404 {
		t.Fatal(res.StatusCode)
	}
	if res := invoke(s, "POST", "/task-sync", "wb1", ""); res.StatusCode != 409 {
		t.Fatal(res.StatusCode)
	}
}

func TestInternationalManualCheckin(t *testing.T) {
	status, claims := 0, 0
	s := fixture(t, siteIntl, func(r upstreamRequest) (int, string) {
		if r.Method != "POST" || r.Headers.Get("X-Domain") != "www.workbuddy.ai" || string(r.Body) != "{}" {
			t.Fatal("invalid international check-in request")
		}
		switch r.URL {
		case intlCheckinStatusURL:
			status++
			return 200, `{"code":0,"data":{"active":true,"todayCheckedIn":false}}`
		case intlCheckinClaimURL:
			claims++
			return 200, checkinReceiptReply
		default:
			t.Fatalf("unexpected request to %s", r.URL)
			return 500, ""
		}
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	if res := invoke(s, "GET", "/checkin-status", "wb1", ""); res.StatusCode != 200 || !strings.Contains(string(res.Body), `"available"`) {
		t.Fatalf("status: %d %s", res.StatusCode, res.Body)
	}
	if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 200 || !strings.Contains(string(res.Body), `"claimed"`) {
		t.Fatalf("manual check-in: %d %s", res.StatusCode, res.Body)
	}
	if res := invoke(s, "POST", "/checkin", "wb1", ""); !strings.Contains(string(res.Body), `"done"`) || status != 2 || claims != 1 {
		t.Fatalf("manual retry: %s, status=%d claims=%d", res.Body, status, claims)
	}
}

func TestCreditsPreciseExpiryAndMissingFields(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if r.URL != chinaAPI+"/v2/billing/meter/get-user-resource" {
			t.Fatal(r.URL)
		}
		return 200, `{"code":0,"data":{"Response":{"Data":{"Accounts":[
		{"PackageName":"Plan","CycleCapacitySize":10,"CycleCapacityRemainPrecise":"0","CapacityRemain":9,"DeductionEndTime":2011752000000},
		{"PackageName":"Plan","CycleCapacitySize":20,"CycleCapacityUsed":3,"DeductionEndTime":1796241600000},
		{"PackageName":"Plan","CapacityRemain":100,"DeductionEndTime":"2026-12-31 12:00:00"},
		{"PackageName":"Expired","CapacityRemain":99,"CycleEndTime":"2026-12-01 23:59:59"},
		{"PackageName":"Unknown","CapacitySize":99}
		]}}}}`
	})
	res := invoke(s, "GET", "/credits", "wb1", "")
	var out struct {
		Balance  float64
		Packages []creditPack
	}
	if res.StatusCode != 200 || json.Unmarshal(res.Body, &out) != nil || out.Balance != 117 || len(out.Packages) != 3 {
		t.Fatalf("bad packages: %s", res.Body)
	}
	early, late, empty := out.Packages[0], out.Packages[1], out.Packages[2]
	if early.Left != 17 || early.Total != 20 || early.Expires == nil || early.Expires.UnixMilli() != 1796241600000 ||
		late.Left != 100 || late.Expires == nil || late.Expires.In(beijing).Day() != 31 || empty.Left != 0 || empty.Total != 10 || empty.Expires != nil {
		t.Fatalf("expiry amounts were merged or lost: %s", res.Body)
	}
}

func TestExpiredCredentialIsVisibleAndBlockedBeforeUpstream(t *testing.T) {
	s := fixture(t, siteCN, nil)
	base := s.host
	s.host = func(method string, arg any) (json.RawMessage, error) {
		if method == "host.auth.get" {
			return marshal(map[string]any{"json": credential{
				Type: siteCN, Site: siteCN, UID: "fixture-uid", Access: "never-return", Expires: s.now().Add(-time.Hour).UnixMilli(),
			}}), nil
		}
		return base(method, arg)
	}
	res := invoke(s, "GET", "/accounts", "", "")
	var result struct{ Accounts []account }
	if res.StatusCode != 200 || json.Unmarshal(res.Body, &result) != nil || len(result.Accounts) != 1 ||
		!result.Accounts[0].Expired || result.Accounts[0].LoginExpiresAt == nil || strings.Contains(string(res.Body), "fixture-uid") {
		t.Fatalf("account summary did not project expiry safely: %d %s", res.StatusCode, res.Body)
	}
	for _, path := range []string{"/credits", "/usage", "/catalog", "/probe", "/growth"} {
		if res := invoke(s, "GET", path, "wb1", ""); res.StatusCode != 409 || !strings.Contains(string(res.Body), "到期") {
			t.Fatalf("expired credential was not rejected at %s: %d %s", path, res.StatusCode, res.Body)
		}
	}
	if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 409 || !strings.Contains(string(res.Body), "到期") {
		t.Fatalf("expired credential was not rejected for check-in: %d %s", res.StatusCode, res.Body)
	}
}

func TestCreditPaginationUsesStatedCount(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		var in struct{ PageNumber int }
		if json.Unmarshal(r.Body, &in) != nil || in.PageNumber != calls || calls > 2 {
			t.Fatalf("unexpected pagination request %s", r.Body)
		}
		return 200, `{"code":0,"data":{"TotalCount":2,"Accounts":[{"PackageName":"Plan","CapacityRemain":5}]}}`
	})
	res := invoke(s, "GET", "/credits", "wb1", "")
	if res.StatusCode != 200 || calls != 2 || !strings.Contains(string(res.Body), `"balance":10`) || !strings.Contains(string(res.Body), `"truncated":false`) {
		t.Fatalf("calls=%d body=%s", calls, res.Body)
	}
}

func TestUsageUsesBeijingDayAndRedactsDetails(t *testing.T) {
	s := fixture(t, siteIntl, func(r upstreamRequest) (int, string) {
		if r.URL != intlAPI+"/billing/meter/get-user-request-usage" || !strings.Contains(string(r.Body), `"startTime":"2026-12-02 00:00:00"`) {
			t.Fatalf("bad usage request: %s %s", r.URL, r.Body)
		}
		return 200, `{"code":"0","data":{"total":2,"data":[
		{"requestId":"sample-id","model":"test","credit":"1.2","requestTime":"2026-12-02 00:00:00","input":"secret prompt"},
		{"requestId":"sample-id","model":"test","credit":"1.2","requestTime":"2026-12-02 00:00:00","input":"secret prompt"},
		{"requestId":2,"model":"test","credit":"0.8","requestTime":"2026-12-02 00:01:00"}
		]}}`
	})
	res := invoke(s, "GET", "/usage", "wb1", "1")
	var out usageSummary
	if res.StatusCode != 200 || json.Unmarshal(res.Body, &out) != nil || out.Requests != 2 || out.Credits != 2 || out.Truncated || strings.Contains(string(res.Body), "secret prompt") || strings.Contains(string(res.Body), "sample-id") {
		t.Fatal(string(res.Body))
	}
	if res := invoke(s, "GET", "/usage", "wb1", "31"); res.StatusCode != 400 {
		t.Fatal(res.StatusCode)
	}
	detailRes := invokeQuery(s, "GET", "/usage", "wb1", "1", "10")
	var detailOut usageSummary
	if detailRes.StatusCode != 200 || json.Unmarshal(detailRes.Body, &detailOut) != nil || len(detailOut.Details) != 2 {
		t.Fatalf("bad usage details: %s", detailRes.Body)
	}
	if detailOut.Details[0].Model != "test" || detailOut.Details[0].Credits != 0.8 || detailOut.Details[1].Credits != 1.2 {
		t.Fatalf("unexpected usage details: %s", detailRes.Body)
	}
	if strings.Contains(string(detailRes.Body), "secret prompt") || strings.Contains(string(detailRes.Body), "sample-id") {
		t.Fatalf("usage details leaked protected fields: %s", detailRes.Body)
	}
}

func TestUsageCanAnchorTheSameBeijingDayAcrossAccounts(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		if !strings.Contains(string(r.Body), `"startTime":"2026-11-25 00:00:00"`) ||
			!strings.Contains(string(r.Body), `"endTime":"2026-12-01 23:59:59"`) {
			t.Fatalf("wrong window after Beijing midnight: %s", r.Body)
		}
		return 200, `{"code":0,"data":{"total":0,"data":[]}}`
	})
	req := request{Method: "GET", Path: management + "/usage", Callback: "callback", Query: url.Values{
		"auth_index": {"wb1"}, "days": {"7"}, "end_day": {"2026-12-01"},
	}}
	if res := s.handle(req); res.StatusCode != 200 || calls != 1 {
		t.Fatalf("anchored usage rejected: %d %s", res.StatusCode, res.Body)
	}
	for _, invalid := range []string{"2026-11-30", "2026-12-03", "2026-02-31"} {
		req.Query.Set("end_day", invalid)
		if res := s.handle(req); res.StatusCode != 400 || calls != 1 {
			t.Fatalf("invalid end day %q reached upstream: %d %s", invalid, res.StatusCode, res.Body)
		}
	}
}

func TestExportRequiresConsentWhenSelectedAccountsAreMissing(t *testing.T) {
	s := fixture(t, siteCN, nil)
	req := map[string]any{"confirm": true, "auth_indexes": []string{"wb1", "missing"}}
	res := s.exportPool(marshal(req))
	if res.StatusCode != 409 || !strings.Contains(string(res.Body), `"missing":1`) || strings.Contains(string(res.Body), "never-return") {
		t.Fatalf("partial backup was not blocked: %d %s", res.StatusCode, res.Body)
	}
	req["allow_partial"] = true
	res = s.exportPool(marshal(req))
	if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"missing":1`) || !strings.Contains(string(res.Body), `"access_token":"never-return"`) {
		t.Fatalf("partial backup was not returned after consent: %d %s", res.StatusCode, res.Body)
	}
}

func TestExportRejectsMoreThanPoolLimitWithSpecificMessage(t *testing.T) {
	s := fixture(t, siteCN, nil)
	indexes := make([]string, poolLimit+1)
	for i := range indexes {
		indexes[i] = fmt.Sprintf("id-%d", i)
	}
	res := s.exportPool(marshal(map[string]any{"confirm": true, "auth_indexes": indexes}))
	if res.StatusCode != 400 || !strings.Contains(string(res.Body), fmt.Sprintf("%d", poolLimit)) {
		t.Fatalf("unexpected export response: %d %s", res.StatusCode, res.Body)
	}
}

func TestStatePathAndDirectoryCreation(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "nested", "state.json")
	t.Setenv("OMC_SUZUNE_STATE_PATH", statePath)
	if got := resolveStatePath(); got != statePath {
		t.Fatalf("resolveStatePath() = %q, want %q", got, statePath)
	}
	s := newService(nil)
	s.statePath = statePath
	if err := s.saveLocked(emptyState()); err != nil {
		t.Fatalf("saveLocked: %v", err)
	}
	state := emptyState()
	state.Settings.Checkin = true
	if err := s.saveLocked(state); err != nil {
		t.Fatalf("saveLocked replacement: %v", err)
	}
	loaded, err := s.dataLocked()
	if err != nil || !loaded.Settings.Checkin {
		t.Fatalf("saved state was not replaced: err=%v state=%#v", err, loaded)
	}
	if _, err := os.Stat(statePath); err != nil {
		t.Fatalf("state file not created: %v", err)
	}
}

const checkinAvailableReply = `{"code":0,"data":{"active":true,"today_checked_in":false}}`
const checkinReceiptReply = `{"code":0,"data":{"credit":100,"streak_days":4}}`

func TestCheckinIdempotentAndCaptchaStops(t *testing.T) {
	attempts := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if r.Method != "POST" || string(r.Body) != "{}" {
			t.Fatalf("unexpected signin request: %s %s", r.Method, r.URL)
		}
		if r.URL == checkinStatusURL {
			return 200, checkinAvailableReply
		}
		if r.URL != checkinClaimURL {
			t.Fatal(r.URL)
		}
		attempts++
		if attempts == 1 {
			return 403, `{"code":403,"msg":"需要验证码 never-return"}`
		}
		return 200, checkinReceiptReply
	})
	if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 200 || !strings.Contains(string(res.Body), "skipped") || strings.Contains(string(res.Body), "never-return") {
		t.Fatal(string(res.Body))
	}
	if res := invoke(s, "POST", "/checkin", "wb1", ""); !strings.Contains(string(res.Body), `"skipped"`) || attempts != 1 {
		t.Fatalf("retried after captcha: %s, attempts=%d", res.Body, attempts)
	}
	nextDay := s.now().Add(24 * time.Hour)
	s.now = func() time.Time { return nextDay }
	if res := invoke(s, "POST", "/checkin", "wb1", ""); !strings.Contains(string(res.Body), `"claimed"`) {
		t.Fatal(string(res.Body))
	}
	if res := invoke(s, "POST", "/checkin", "wb1", ""); !strings.Contains(string(res.Body), `"done"`) || attempts != 2 {
		t.Fatal(string(res.Body), attempts)
	}
}

func TestCheckinOnlyClaimsAfterAnExplicitActiveAndUncheckedStatus(t *testing.T) {
	for _, tc := range []struct {
		name, body, result string
		status, want       int
	}{
		{"already signed", `{"code":0,"data":{"active":true,"today_checked_in":true}}`, `"done"`, 200, 200},
		{"inactive", `{"code":0,"data":{"active":false}}`, `"skipped"`, 200, 200},
		{"unknown status", `{"code":0,"data":{"active":true}}`, "无法确认", 200, 502},
		{"conflicting status", `{"code":0,"data":{"active":true,"today_checked_in":false,"todayCheckedIn":true}}`, "无法确认", 200, 502},
		{"unauthorized", `{"code":401}`, "登录", 401, 502},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
				calls++
				if r.URL != checkinStatusURL {
					t.Fatalf("unexpected claim: %s", r.URL)
				}
				return tc.status, tc.body
			})
			if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != tc.want || !strings.Contains(string(res.Body), tc.result) {
				t.Fatalf("unexpected checkin result: %d %s", res.StatusCode, res.Body)
			}
			invoke(s, "POST", "/checkin", "wb1", "")
			if calls != 1 {
				t.Fatalf("status queried again: %d calls", calls)
			}
		})
	}
}

func TestCheckinDoesNotInferSuccessFromUnconfirmedReplies(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"empty success", "", 200},
		{"missing receipt", `{"code":0,"data":{}}`, 200},
		{"general business error", `{"code":10001,"msg":"企业账号不支持该操作"}`, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
				if r.URL == checkinStatusURL {
					return 200, checkinAvailableReply
				}
				return tc.status, tc.body
			})
			if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 502 {
				t.Fatalf("unconfirmed response treated as success: %d %s", res.StatusCode, res.Body)
			}
			st, err := s.dataLocked()
			if err != nil || len(st.Checked) != 0 {
				t.Fatalf("unconfirmed response marked day as signed: %v %v", st.Checked, err)
			}
		})
	}
}

func TestCheckinRateLimitPausesOtherAccountsAfterRestart(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if r.URL != checkinStatusURL {
			t.Fatalf("unexpected claim after rate limit: %s", r.URL)
		}
		return 429, `{"code":429}`
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 429 {
		t.Fatalf("rate limit not reported: %d %s", res.StatusCode, res.Body)
	}
	reloaded := newService(func(method string, arg any) (json.RawMessage, error) {
		t.Fatalf("sent a request while checkin was paused: %s", method)
		return nil, nil
	})
	reloaded.statePath, reloaded.now = s.statePath, s.now
	c := credential{Site: siteCN, UID: "second-account"}
	if res := reloaded.recordActivity(context.Background(), "callback", account{Index: "wb2"}, c, "checkin", nil, false); !strings.Contains(string(res.Body), "签到已暂停") {
		t.Fatalf("second account was not paused: %s", res.Body)
	}
}

func TestTravelClaimsExactlyOneExistingTrip(t *testing.T) {
	posts := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case buddyPath + "info":
			return 200, `{"code":0,"data":{"buddy":{"id":17}}}`
		case buddyPath + "travel/status":
			return 200, `{"code":0,"data":{"state":"arrived","record_id":17}}`
		case buddyPath + "travel/claim":
			posts++
			if r.Method != "POST" || string(r.Body) != `{"record_id":17}` {
				t.Fatalf("bad claim: %s %s", r.Method, r.Body)
			}
			return 200, `{"code":0,"data":{}}`
		default:
			t.Fatalf("unexpected call: %s", r.URL)
			return 500, ""
		}
	})
	if res := invoke(s, "POST", "/travel", "wb1", ""); !strings.Contains(string(res.Body), `"done"`) {
		t.Fatal(string(res.Body))
	}
	if res := invoke(s, "POST", "/travel", "wb1", ""); !strings.Contains(string(res.Body), `"skipped"`) || posts != 1 {
		t.Fatal(string(res.Body), posts)
	}
}
