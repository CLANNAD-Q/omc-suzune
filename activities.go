package main

import (
	"encoding/json"
	"strconv"
	"strings"
	"time"
)

const buddyPath = chinaAPI + "/activity/growth/buddy/"

type taskProgress struct {
	Current json.RawMessage
	Target  json.RawMessage
}

type task struct {
	Code         string
	Status       string
	Locked       bool
	TaskType     string
	UnlockAt     string
	Title        string
	JumpURL      string
	RewardCredit float64
	RewardEnergy float64
	Progress     taskProgress
}

type travelState struct {
	State   string          `json:"state"`
	AtLimit bool            `json:"daily_limit_reached"`
	Record  json.RawMessage `json:"record_id,omitempty"`
}

func (s *service) petStatus(cb string, c credential) (travelState, *wbFailure) {
	res, err := s.call(cb, c, "GET", buddyPath+"info", nil)
	if err != nil {
		return travelState{}, err
	}
	var info struct{ Buddy map[string]json.RawMessage }
	if json.Unmarshal(res.Data, &info) != nil {
		return travelState{}, &wbFailure{Status: 502}
	}
	if len(info.Buddy) == 0 {
		return travelState{State: "no_pet"}, nil
	}
	res, err = s.call(cb, c, "GET", buddyPath+"travel/status", nil)
	if err != nil {
		return travelState{}, err
	}
	var state travelState
	if json.Unmarshal(res.Data, &state) != nil || state.State == "" {
		return travelState{}, &wbFailure{Status: 502}
	}
	return state, nil
}

func (s *service) growth(cb string, c credential) response {
	result := map[string]any{}
	tasks, err := s.tasks(cb, c)
	if err != nil {
		result["tasks_error"] = "无法读取成长任务"
	} else {
		// Project only numeric progress; never pass through arbitrary upstream fields.
		rows := make([]map[string]any, 0, len(tasks))
		for _, t := range tasks {
			if t.Code == "" {
				continue
			}
			current, target := t.progress()
			spec, supported := taskSpecFor(t.Code)
			reason := ""
			if !supported {
				if spec.Reason != "" {
					reason = spec.Reason
				} else {
					reason = "该任务暂不支持同步，请在官方客户端处理"
				}
			} else if spec.Reason != "" {
				reason = spec.Reason
			} else if !t.canAccept() && !t.canClaim() && t.Status != "claimed" {
				reason = "请在 WorkBuddy 官方客户端完成后同步"
			}
			rows = append(rows, map[string]any{
				"code": t.Code, "title": t.title(), "status": t.Status,
				"current": current, "target": target, "locked": t.Locked,
				"unlock_at": t.UnlockAt, "task_type": t.TaskType,
				"can_accept": t.canAccept(), "can_claim": t.canClaim(),
				"can_run": false, "supported": supported, "reason": reason,
			})
		}
		result["tasks"] = rows
	}
	if state, err := s.petStatus(cb, c); err == nil {
		result["travel"] = travelState{State: state.State, AtLimit: state.AtLimit}
	} else {
		result["travel_error"] = "无法读取猫猫旅行状态"
	}
	return reply(200, result)
}

func (s *service) lockAction(key string) (func(), bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy[key] {
		return nil, false
	}
	s.busy[key] = true
	return func() { s.mu.Lock(); delete(s.busy, key); s.mu.Unlock() }, true
}
func outcome(status, message string) response {
	return reply(200, map[string]string{"outcome": status, "message": message})
}

// outcomeRetry tells the scheduler that a repeat attempt is pointless for now.
// retry_after=day pins the account until the next Beijing day.
func outcomeRetry(status, message, retry string) response {
	return reply(200, map[string]string{"outcome": status, "message": message, "retry_after": retry})
}

// pendingText reports upstream answers that mean "still processing": they are
// neither success nor failure, and the day stays retryable.
var pendingMarkers = []string{"处理中", "请勿重复操作", "系统繁忙", "稍后再试", "processing"}

func pendingText(text string) bool {
	for _, marker := range pendingMarkers {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

func (s *service) markChecked(key, day string) {
	s.mu.Lock()
	s.checked[key] = day
	s.mu.Unlock()
}

// numericID accepts both the numeric and the string form of an upstream id.
func numericID(raw json.RawMessage) (int64, bool) {
	var n int64
	if json.Unmarshal(raw, &n) == nil && n > 0 {
		return n, true
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		if v, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64); err == nil && v > 0 {
			return v, true
		}
	}
	return 0, false
}

func (s *service) checkin(cb string, c credential) response {
	key, day := identity(c), s.now().In(beijing).Format("2006-01-02")
	unlock, ok := s.lockAction(key)
	if !ok {
		return failure(409, "该账号正在执行操作")
	}
	defer unlock()
	s.mu.Lock()
	checked := s.checked[key] == day
	s.mu.Unlock()
	if checked || s.checkedToday(c, day) {
		return outcome("done", "今天已签到（北京时间）")
	}
	res, err := s.call(cb, c, "POST", chinaAPI+"/v2/billing/meter/daily-checkin", struct{}{})
	if err != nil {
		text := strings.ToLower(err.Message)
		switch {
		// WorkBuddy answers a captcha challenge with 403, so the message check
		// has to win over the generic authorization classification.
		case strings.Contains(text, "captcha") || strings.Contains(text, "验证码"):
			return outcomeRetry("skipped", "WorkBuddy 要求验证码，请在官方客户端完成", "day")
		case err.Restricted || err.Benign || err.unauthorized() || err.throttled():
			return upstreamFailure(err)
		case pendingText(text):
			return outcome("pending", "WorkBuddy 正在处理这次签到，稍后会重试")
		case err.Code == "10001" && strings.Contains(text, "已签到"):
			s.markChecked(key, day)
			return outcome("done", "今天已签到（WorkBuddy 确认）")
		case strings.Contains(text, "已签到") || strings.Contains(text, "已领取") || strings.Contains(text, "already checked") || strings.Contains(text, "already claimed"):
			s.markChecked(key, day)
			return outcome("done", "今天已签到（WorkBuddy 确认）")
		default:
			return upstreamFailure(err)
		}
	}
	text := strings.ToLower(replyText(res))
	if pendingText(text) {
		return outcome("pending", "WorkBuddy 正在处理这次签到，稍后会重试")
	}
	if !confirmed(res) || strings.Contains(text, "失败") {
		return failure(502, "WorkBuddy 未确认签到成功")
	}
	s.markChecked(key, day)
	return outcome("claimed", "签到成功")
}

func (s *service) travel(cb string, c credential) response {
	key := identity(c)
	unlock, ok := s.lockAction(key)
	if !ok {
		return failure(409, "该账号正在执行操作")
	}
	defer unlock()
	s.mu.Lock()
	last := s.lastTravel[key]
	s.mu.Unlock()
	if s.now().Sub(last) < time.Minute {
		return outcome("skipped", "请稍后再推进旅行")
	}
	state, err := s.petStatus(cb, c)
	if err != nil {
		return upstreamFailure(err)
	}
	var path, success string
	var body map[string]any
	switch state.State {
	case "no_pet":
		return outcome("skipped", "请先在 WorkBuddy 官方客户端领养猫猫")
	case "traveling":
		return outcome("skipped", "猫猫还在旅行中")
	case "idle":
		if state.AtLimit {
			return outcomeRetry("skipped", "今日旅行次数已达上限", "day")
		}
		path, success, body = "depart", "猫猫已出发", map[string]any{"location_id": 4}
	case "arrived":
		record, ok := numericID(state.Record)
		if !ok {
			return failure(502, "WorkBuddy 未返回有效旅行记录")
		}
		path, success, body = "claim", "旅行奖励已领取", map[string]any{"record_id": record}
	default:
		return outcome("skipped", "目前没有可执行的旅行操作")
	}
	s.mu.Lock()
	s.lastTravel[key] = s.now()
	s.mu.Unlock()
	res, err := s.call(cb, c, "POST", buddyPath+"travel/"+path, body)
	if err != nil {
		return upstreamFailure(err)
	}
	if !confirmed(res) {
		return failure(502, "WorkBuddy 未确认操作成功")
	}
	return outcome("done", success)
}
