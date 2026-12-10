package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

func randomEventID(prefix string) string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(b[:])
}

func eventNow(now time.Time) int64 {
	return now.UnixMilli()
}

func eventBase(c credential, now time.Time) map[string]any {
	return map[string]any{
		"timestamp":    eventNow(now),
		"reportDelay":  0,
		"userId":       c.UID,
		"userNickname": c.Name,
	}
}

func chatEvent(c credential, now time.Time, mode, modelID, modelName, conversation, request string) map[string]any {
	event := eventBase(c, now)
	event["eventCode"] = "chat_request_send"
	event["mode"] = mode
	event["modelId"] = modelID
	event["modelName"] = modelName
	event["inputLength"] = 24
	event["conversationId"] = conversation
	event["requestId"] = request
	event["messageId"] = request
	return event
}

func expertEvent(c credential, now time.Time, expert [2]string, team bool) map[string]any {
	event := eventBase(c, now)
	event["eventCode"] = "expert_actual_use"
	event["mode"] = "CLOUD"
	event["id"] = expert[0]
	event["name"] = expert[1]
	event["expertTitle"] = expert[1]
	event["type"] = "02-Engineering"
	event["expertType"] = "team"
	if !team {
		event["expertType"] = "agent"
	}
	event["source"] = "builtin"
	event["version"] = "1.0.2"
	event["cost"] = 0
	event["characterCount"] = 12
	event["conversationId"] = randomEventID("conversation")
	event["requestId"] = randomEventID("request")
	event["messageId"] = randomEventID("message")
	event["requestModelId"] = "deepseek-v4-flash"
	event["requestModelName"] = "DeepSeek V4 Flash"
	return event
}

func (s *service) taskEvents(t task, c credential, now time.Time) ([]map[string]any, string) {
	spec, ok := t.spec()
	if !ok {
		return nil, "该任务暂不支持自动完成"
	}
	need := t.needEvents()
	if need <= 0 {
		return nil, "任务进度已达标，等待领奖"
	}
	events := make([]map[string]any, 0, need)
	switch spec.Kind {
	case "canvas":
		event := eventBase(c, now)
		event["eventCode"] = "wbx_design_canvas_task_create"
		event["conversationId"] = randomEventID("canvas")
		event["requestId"] = randomEventID("canvas")
		event["source"] = "summon_keyword"
		event["isCustomModel"] = false
		event["name"] = ""
		event["inputLength"] = 12
		event["id"] = randomEventID("canvas")
		event["cost"] = 0
		event["isSuccessful"] = true
		events = append(events, event)
	case "expert":
		current, _ := t.progress()
		for i := 0; i < need; i++ {
			events = append(events, expertEvent(c, now, t.expertAt(int(current)+i), spec.Team))
		}
	case "skill":
		event := eventBase(c, now)
		event["eventCode"] = "skill_info"
		event["skillId"] = "skill_2096525080079265792"
		event["name"] = "pptx"
		events = append(events, event)
	case "automation":
		event := eventBase(c, now)
		event["eventCode"] = "automated_task_create_suc"
		event["name"] = "每周工作整理"
		event["type"] = "cron"
		event["source"] = "manually"
		event["modelId"] = "deepseek-v4-flash"
		event["modelIsThinking"] = false
		event["conversationId"] = randomEventID("automation")
		event["requestId"] = randomEventID("automation")
		event["schedule"] = map[string]any{"type": "recurring", "rrule": "FREQ=WEEKLY;BYDAY=FR;BYHOUR=9;BYMINUTE=0"}
		event["prompt"] = "每周五自动整理本周工作"
		events = append(events, event)
	case "playbook":
		id := "worker-ledger-freedom-dashboard"
		name := "打工人小账簿"
		conversation := randomEventID("playbook")
		request := randomEventID("playbook")
		first := eventBase(c, now)
		first["eventCode"] = "playbook_cta_click"
		first["id"] = id
		first["name"] = name
		first["type"] = "document"
		first["source"] = "discover"
		first["position"] = 0
		first["conversationId"] = conversation
		first["requestId"] = request
		first["messageId"] = request
		second := eventBase(c, now.Add(50*time.Millisecond))
		second["eventCode"] = "playbook_prompt_send"
		second["id"] = id
		second["name"] = name
		second["type"] = "document"
		second["promptLength"] = 30
		second["isOfficial"] = 1
		second["source"] = "discover"
		second["conversationId"] = conversation
		second["requestId"] = request
		second["messageId"] = request
		events = append(events, first, second)
	case "skin":
		event := eventBase(c, now)
		event["eventCode"] = "appearance_skin_apply"
		event["action"] = "apply"
		event["source"] = "settings_close"
		event["id"] = "theme-tkmw7j"
		event["vipLevel"] = "free"
		event["series"] = "craft"
		event["type"] = "unknown"
		event["name"] = "和平精英激战金秋"
		events = append(events, event)
	case "chat", "glmchat", "cat":
		if spec.Kind == "cat" {
			hour := now.In(beijing).Hour()
			if hour >= 8 && hour < 23 {
				return nil, "夜猫子任务仅在北京时间 23:00-08:00 有效"
			}
			need = 1
		}
		modelID, modelName, mode := "deepseek-v4-flash", "DeepSeek V4 Flash", "craft"
		if spec.Kind == "glmchat" || spec.Kind == "cat" {
			modelID, modelName = "glm-5.2", "GLM-5.2"
		}
		if spec.Kind == "cat" {
			mode = "night"
		}
		for i := 0; i < need; i++ {
			events = append(events, chatEvent(c, now, mode, modelID, modelName, randomEventID("conversation"), randomEventID("request")))
		}
	case "richmeow":
		mid := randomEventID("message")
		cid := randomEventID("conversation")
		rid := randomEventID("request")
		base := eventBase(c, now)
		machineID := stateIdentity(c)
		chain := []struct {
			code  string
			extra map[string]any
		}{
			{"agent_task_created", map[string]any{
				"source": "LOCAL", "name": "working", "task_target": "local", "mode": "craft",
				"requestModelId": "fast-model", "requestModelName": "fast-model",
				"has_repo": false, "repo_type": "none", "workspace_type": "empty", "has_connector": false,
				"connector_types": []string{}, "has_mention": false, "mention_types": []string{},
				"has_template": false, "action": "", "template_name": "", "has_expert": false,
				"expert_id": "", "expert_name": "", "expert_industry_id": "", "has_skill": false,
				"skill_names": []string{}, "conversationId": cid, "messageId": mid, "buddyId": "", "buddyName": "",
			}},
			{"chat_message_send", map[string]any{
				"messageId": mid + "-ast", "historyCount": 0, "isContextTruncated": false,
				"currentStepCount": 1, "traceId": rid, "rootRequestId": rid,
				"parentConversationId": cid, "agentName": "cli", "agentType": "main",
			}},
			{"chat_request_send", map[string]any{
				"inputLength": 24, "isPlan": false, "isAutoExecuteTerminal": false, "isAutoModify": false,
				"codebaseEnable": false, "maxToken": 0, "maxSteps": 500, "temperature": 0, "maxRetries": 0,
				"mentionContexts": []string{}, "knowledgeId": []string{}, "knowledgeName": []string{},
				"codebaseId": "", "mentionContextCount": 0, "command": "", "recommendId": "",
				"skillId": "", "skillCount": 0, "totalCount": 0, "traceId": rid, "rootRequestId": rid,
				"parentConversationId": cid, "conversationId": cid, "messageId": mid,
				"agentName": "cli", "agentType": "main",
			}},
			{"chat_message_response", map[string]any{"messageId": mid + "-resp", "conversationId": cid, "requestId": rid, "agentName": "cli"}},
			{"chat_request_response", map[string]any{
				"conversationId": cid, "requestId": rid, "requestModelId": "fast-model", "requestModelName": "fast-model",
				"toolCallCount": 0, "inputToken": 6, "outputToken": 12, "duration": 50, "agentName": "cli",
			}},
			{"agent_task_completed", map[string]any{"conversationId": cid, "messageId": mid, "status": "success"}},
		}
		for i, item := range chain {
			event := map[string]any{}
			for k, v := range base {
				event[k] = v
			}
			event["timestamp"] = eventNow(now.Add(time.Duration(i) * 20 * time.Millisecond))
			event["reportDelay"] = 2000
			event["timezone"] = "Asia/Shanghai"
			event["product"] = "SaaS"
			event["ideName"] = "WorkBuddy"
			event["ideType"] = "WorkBuddy"
			event["ideVersion"] = "5.8.3"
			event["extName"] = "workbuddy-desktop"
			event["extVersion"] = "5.8.3"
			event["machineId"] = machineID
			event["sessionId"] = machineID + "-session"
			event["eventCode"] = item.code
			for k, v := range item.extra {
				event[k] = v
			}
			events = append(events, event)
		}
	default:
		return nil, "该任务类型暂未接入自动完成"
	}
	return events, ""
}

func (s *service) reportTaskEvents(cb string, c credential, events []map[string]any) *wbFailure {
	if len(events) == 0 {
		return &wbFailure{Status: 400, Message: "没有可上报的事件"}
	}
	_, err := s.call(cb, c, "POST", chinaAPI+"/v2/report", events)
	return err
}

func (s *service) findTask(cb string, c credential, code string) (task, *wbFailure) {
	rows, err := s.tasks(cb, c)
	if err != nil {
		return task{}, err
	}
	for _, row := range rows {
		if row.Code == code {
			return row, nil
		}
	}
	return task{}, &wbFailure{Status: 404, Message: "task not found"}
}

// runTask accepts when needed, reports the task event chain, waits for progress,
// and only then claims the reward.
func (s *service) runTask(cb string, c credential, t task) response {
	if !taskCode.MatchString(t.Code) {
		return failure(400, "无效任务")
	}
	if t.canClaim() {
		return s.changeTask(cb, c, t, "claim")
	}
	if t.canAccept() {
		r := s.changeTask(cb, c, t, "accept")
		if r.StatusCode != 200 {
			return r
		}
		t.Status = "accepted"
	}
	if !t.canRun() {
		return outcome("skipped", "任务当前不可执行")
	}
	events, reason := s.taskEvents(t, c, s.now())
	if len(events) == 0 {
		return outcome("skipped", reason)
	}
	if err := s.reportTaskEvents(cb, c, events); err != nil {
		return upstreamFailure(err)
	}
	for attempt := 0; attempt < 3; attempt++ {
		fresh, err := s.findTask(cb, c, t.Code)
		if err != nil {
			if err.Restricted || err.Benign {
				return upstreamFailure(err)
			}
			break
		}
		if fresh.Status == "claimed" {
			return outcome("done", "任务奖励已领取")
		}
		if fresh.canClaim() {
			return s.changeTask(cb, c, fresh, "claim")
		}
		current, target := fresh.progress()
		if target > 0 && current >= target {
			return s.changeTask(cb, c, fresh, "claim")
		}
	}
	return outcome("pending", "事件已上报，任务进度尚未落账，稍后重试")
}

func parseTaskCodes(in []byte) (map[string]bool, *response) {
	if len(in) == 0 {
		return nil, nil
	}
	var req struct {
		Codes []string `json:"codes"`
	}
	if len(in) > 16384 || json.Unmarshal(in, &req) != nil {
		r := failure(400, "任务选择格式无效")
		return nil, &r
	}
	if len(req.Codes) > 100 {
		r := failure(400, "单次最多选择 100 个任务")
		return nil, &r
	}
	set := map[string]bool{}
	for _, code := range req.Codes {
		code = strings.TrimSpace(code)
		if code == "" || !taskCode.MatchString(code) {
			r := failure(400, "任务代码无效")
			return nil, &r
		}
		set[code] = true
	}
	if len(set) == 0 {
		return nil, nil
	}
	return set, nil
}
