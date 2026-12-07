package main

import (
	"encoding/json"
	"strings"
	"time"
)

const buddyPath = chinaAPI + "/activity/growth/buddy/"

type task struct {
	Code     string                                    `json:"task_code"`
	Status   string                                    `json:"accept_status"`
	Locked   bool                                      `json:"locked"`
	Progress struct{ Current, Target json.RawMessage } `json:"progress"`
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
			current, _ := value(t.Progress.Current)
			target, _ := value(t.Progress.Target)
			rows = append(rows, map[string]any{"code": t.Code, "status": t.Status, "current": current, "target": target, "locked": t.Locked, "can_accept": t.canAccept(), "can_claim": t.canClaim()})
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

func (s *service) checkin(cb string, c credential) response {
	key, day := c.UID, s.now().In(beijing).Format("2006-01-02")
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
		msg := strings.ToLower(err.Message)
		switch {
		case err.Status == 401 || err.Status == 429:
			return upstreamFailure(err)
		case strings.Contains(msg, "captcha") || strings.Contains(msg, "验证码"):
			return failure(409, "WorkBuddy 要求验证码，请在官方客户端完成")
		case strings.Contains(msg, "已签到") || strings.Contains(msg, "已领取") || strings.Contains(msg, "already checked") || strings.Contains(msg, "already claimed"):
			s.mu.Lock()
			s.checked[key] = day
			s.mu.Unlock()
			return outcome("done", "今天已签到（WorkBuddy 确认）")
		default:
			return upstreamFailure(err)
		}
	}
	if string(res.Code) != "0" && string(res.Code) != `"0"` {
		return failure(502, "WorkBuddy 未确认签到成功")
	}
	s.mu.Lock()
	s.checked[key] = day
	s.mu.Unlock()
	return outcome("claimed", "签到成功")
}

func (s *service) travel(cb string, c credential) response {
	key := c.UID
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
			return outcome("skipped", "今日旅行次数已达上限")
		}
		path, success, body = "depart", "猫猫已出发", map[string]any{"location_id": 4}
	case "arrived":
		var record int64
		if json.Unmarshal(state.Record, &record) != nil || record <= 0 {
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
	if string(res.Code) != "0" && string(res.Code) != `"0"` {
		return failure(502, "WorkBuddy 未确认操作成功")
	}
	return outcome("done", success)
}
