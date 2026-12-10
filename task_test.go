package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestTaskSchemaAliasesAndUnknownSafety(t *testing.T) {
	var rows struct{ Tasks []task }
	raw := `{"tasks":[{"code":"chat_5","acceptStatus":"not_accepted","task_type":"auto","progress":{"current":0,"target":5}},{"code":"unrecognized_task","accept_status":"not_accepted","progress":{"current":0,"target":1}},{"code":"Model_chat_GLM5.2","acceptStatus":"accepted","progress":{"current":1,"target":1}}]}`
	if err := json.Unmarshal([]byte(raw), &rows); err != nil {
		t.Fatal(err)
	}
	if len(rows.Tasks) != 3 {
		t.Fatalf("decoded %d tasks", len(rows.Tasks))
	}
	auto := rows.Tasks[0]
	if auto.Code != "chat_5" || auto.Status != "not_accepted" || !auto.isAuto() || auto.canAccept() || !auto.canRun() {
		t.Fatalf("camelCase/auto normalization failed: %#v", auto)
	}
	unknown := rows.Tasks[1]
	if unknown.canAccept() || unknown.canRun() || unknown.canClaim() {
		t.Fatalf("unknown task became automatable: %#v", unknown)
	}
	dotted := rows.Tasks[2]
	if !taskCode.MatchString(dotted.Code) || dotted.title() != "体验 GLM-5.2" {
		t.Fatalf("dotted task code or title failed: %#v", dotted)
	}
}

func TestAutoTaskReportsWithoutAccept(t *testing.T) {
	reported := false
	writes := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		switch r.URL {
		case chinaAPI + "/v2/activity/growth/tasks":
			if !reported {
				return 200, `{"code":0,"data":{"tasks":[{"task_code":"first_buddy","accept_status":"not_accepted","task_type":"auto","progress":{"current":0,"target":1}}]}}`
			}
			return 200, `{"code":0,"data":{"tasks":[{"task_code":"first_buddy","accept_status":"accepted","task_type":"auto","progress":{"current":1,"target":1}}]}}`
		case chinaAPI + "/v2/report":
			writes++
			reported = true
			if !strings.Contains(string(r.Body), `"chat_request_send"`) {
				t.Fatalf("unexpected report body: %s", r.Body)
			}
			return 200, `{"code":0}`
		case chinaAPI + "/activity/growth/tasks/first_buddy/claim":
			writes++
			return 200, `{"code":0}`
		default:
			if strings.Contains(r.URL, "/tasks/accept") {
				t.Fatalf("auto task was accepted: %s", r.URL)
			}
			t.Fatalf("unexpected request: %s", r.URL)
			return 500, ""
		}
	})
	res := invoke(s, "POST", "/task-sync", "wb1", "")
	if res.StatusCode != 200 || writes != 2 || !strings.Contains(string(res.Body), `"done"`) {
		t.Fatalf("auto task pipeline failed: %d %s writes=%d", res.StatusCode, res.Body, writes)
	}
}

func TestNightTaskSkipsDaytime(t *testing.T) {
	s := fixture(t, siteCN, nil)
	c := credential{Type: siteCN, Site: siteCN, UID: "u", Access: "a"}
	task := task{Code: "black_cat", Status: "accepted", Progress: taskProgress{Current: json.RawMessage("0"), Target: json.RawMessage("3")}}
	events, reason := s.taskEvents(task, c, time.Date(2026, 12, 10, 1, 0, 0, 0, time.UTC))
	if len(events) != 0 || !strings.Contains(reason, "23:00-08:00") {
		t.Fatalf("daytime night task should skip: %d %s", len(events), reason)
	}
	events, reason = s.taskEvents(task, c, time.Date(2026, 12, 10, 15, 30, 0, 0, time.UTC))
	if len(events) != 1 || reason != "" {
		t.Fatalf("night task should emit one event: %d %s", len(events), reason)
	}
}

func TestRichMeowBuildsADesktopChain(t *testing.T) {
	s := fixture(t, siteCN, nil)
	c := credential{Type: siteCN, Site: siteCN, UID: "u", Access: "a"}
	task := task{Code: "RichMeow_Chat", Status: "accepted", Progress: taskProgress{Current: json.RawMessage("0"), Target: json.RawMessage("1")}}
	events, reason := s.taskEvents(task, c, time.Date(2026, 12, 10, 15, 30, 0, 0, time.UTC))
	if reason != "" || len(events) != 6 {
		t.Fatalf("richmeow chain: %d %s", len(events), reason)
	}
	if events[0]["eventCode"] != "agent_task_created" || events[5]["eventCode"] != "agent_task_completed" {
		t.Fatalf("unexpected chain: %#v", events)
	}
	if events[0]["machineId"] == "" || events[5]["timestamp"].(int64) <= events[0]["timestamp"].(int64) {
		t.Fatalf("desktop fingerprint or timestamps missing: %#v", events)
	}
}
