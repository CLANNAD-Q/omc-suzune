package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestTaskSchemaAliasesAndUnknownSafety(t *testing.T) {
	var rows struct{ Tasks []task }
	raw := `{"tasks":[{"code":"chat_5","acceptStatus":"not_accepted","task_type":"auto","progress":{"current":0,"target":5}},{"code":"unrecognized_task","accept_status":"completed","progress":{"current":1,"target":1}},{"code":"Model_chat_GLM5.2","acceptStatus":"accepted","progress":{"current":1,"target":1}}]}`
	if err := json.Unmarshal([]byte(raw), &rows); err != nil {
		t.Fatal(err)
	}
	if len(rows.Tasks) != 3 {
		t.Fatalf("decoded %d tasks", len(rows.Tasks))
	}
	auto := rows.Tasks[0]
	if auto.Code != "chat_5" || auto.Status != "not_accepted" || !auto.isAuto() || auto.canAccept() || auto.canClaim() {
		t.Fatalf("camelCase/auto normalization failed: %#v", auto)
	}
	unknown := rows.Tasks[1]
	if unknown.canAccept() || unknown.canClaim() {
		t.Fatalf("unknown task became automatable: %#v", unknown)
	}
	dotted := rows.Tasks[2]
	if !taskCode.MatchString(dotted.Code) || dotted.title() != "体验 GLM-5.2" || !dotted.canClaim() {
		t.Fatalf("dotted task code or title failed: %#v", dotted)
	}
}

func TestIncompleteTasksNeverReportActivity(t *testing.T) {
	for code := range taskSpecs {
		t.Run(code, func(t *testing.T) {
			s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
				if r.Method != "GET" || r.URL != chinaAPI+"/v2/activity/growth/tasks" {
					t.Fatalf("incomplete task triggered an upstream write: %s %s", r.Method, r.URL)
				}
				return 200, fmt.Sprintf(`{"code":0,"data":{"tasks":[{"code":%q,"status":"accepted","progress":{"current":0,"target":1}}]}}`, code)
			})
			for _, action := range []string{"run", "claim"} {
				res := s.handle(request{Method: "POST", Path: management + "/tasks", Callback: "callback", Body: marshal(map[string]string{"auth_index": "wb1", "code": code, "action": action})})
				if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"skipped"`) {
					t.Fatalf("incomplete task was not skipped: %d %s", res.StatusCode, res.Body)
				}
			}
			if res := invoke(s, "POST", "/task-sync", "wb1", ""); res.StatusCode != 200 || !strings.Contains(string(res.Body), `"skipped"`) {
				t.Fatalf("sync did not skip incomplete task: %d %s", res.StatusCode, res.Body)
			}
		})
	}
}

func TestAutoTaskOnlyClaimsOfficialProgress(t *testing.T) {
	complete, claims := false, 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case chinaAPI + "/v2/activity/growth/tasks":
			current := 0
			if complete {
				current = 1
			}
			return 200, fmt.Sprintf(`{"code":0,"data":{"tasks":[{"task_code":"first_buddy","accept_status":"not_accepted","task_type":"auto","progress":{"current":%d,"target":1}}]}}`, current)
		case chinaAPI + "/activity/growth/tasks/first_buddy/claim":
			claims++
			return 200, `{"code":0}`
		default:
			t.Fatalf("unexpected request: %s", r.URL)
			return 500, ""
		}
	})
	res := invoke(s, "POST", "/task-sync", "wb1", "")
	if res.StatusCode != 200 || claims != 0 || !strings.Contains(string(res.Body), `"skipped"`) {
		t.Fatalf("incomplete auto task changed: %d %s claims=%d", res.StatusCode, res.Body, claims)
	}
	complete = true // WorkBuddy confirms progress from actual client activity.
	res = invoke(s, "POST", "/task-sync", "wb1", "")
	if res.StatusCode != 200 || claims != 1 || !strings.Contains(string(res.Body), "领奖 1、接取 0") {
		t.Fatalf("completed auto task not claimed: %d %s claims=%d", res.StatusCode, res.Body, claims)
	}
}

func TestTaskClaimRequiresOfficialTargetOrCompletion(t *testing.T) {
	for _, tc := range []struct {
		name, status, current, target string
		locked, want                  bool
	}{
		{"missing target", "accepted", "5", "", false, false},
		{"zero target", "accepted", "5", "0", false, false},
		{"missing progress", "accepted", "", "5", false, false},
		{"incomplete", "accepted", "4", "5", false, false},
		{"complete progress", "accepted", "5", "5", false, true},
		{"complete status", "completed", "", "", false, true},
		{"locked", "completed", "5", "5", true, false},
		{"claimed", "claimed", "5", "5", false, false},
		{"unknown status", "unexpected", "5", "5", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row := task{Code: "chat_5", Status: tc.status, Locked: tc.locked, Progress: taskProgress{Current: json.RawMessage(tc.current), Target: json.RawMessage(tc.target)}}
			if got := row.canClaim(); got != tc.want {
				t.Fatalf("canClaim=%v, want %v", got, tc.want)
			}
		})
	}
}

func TestGrowthOffersClientGuidanceInsteadOfExecution(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if r.URL == buddyPath+"info" {
			return 200, `{"code":0,"data":{}}`
		}
		if r.URL != chinaAPI+"/v2/activity/growth/tasks" || r.Method != "GET" {
			t.Fatalf("unexpected request: %s %s", r.Method, r.URL)
		}
		return 200, `{"code":0,"data":{"tasks":[{"code":"chat_5","status":"accepted","progress":{"current":1,"target":5}}]}}`
	})
	res := invoke(s, "GET", "/growth", "wb1", "")
	if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"can_run":false`) || !strings.Contains(string(res.Body), "官方客户端") {
		t.Fatalf("growth guidance missing: %d %s", res.StatusCode, res.Body)
	}
}
