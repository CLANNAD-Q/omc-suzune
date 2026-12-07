package main

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

var taskCode = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)

func (t task) canAccept() bool { return !t.Locked && (t.Status == "not_accepted" || t.Status == "") }
func (t task) canClaim() bool {
	if t.Locked || t.Status == "claimed" || t.canAccept() {
		return false
	}
	if t.Status == "completed" {
		return true
	}
	current, c := value(t.Progress.Current)
	target, n := value(t.Progress.Target)
	return t.Status == "accepted" && c && n && target > 0 && current >= target
}

func (s *service) tasks(cb string, c credential) ([]task, *wbFailure) {
	res, err := s.call(cb, c, "GET", chinaAPI+"/v2/activity/growth/tasks", nil)
	if err != nil {
		return nil, err
	}
	var out struct{ Tasks []task }
	if json.Unmarshal(res.Data, &out) != nil || out.Tasks == nil {
		return nil, &wbFailure{Status: 502}
	}
	return out.Tasks, nil
}

func (s *service) taskAction(cb string, c credential, in []byte) response {
	var req struct{ Action, Code string }
	if json.Unmarshal(in, &req) != nil || !taskCode.MatchString(req.Code) || (req.Action != "accept" && req.Action != "claim") {
		return failure(400, "需要合法的任务代码和操作")
	}
	end, ok := s.lockAction(c.UID)
	if !ok {
		return failure(409, "该账号正在执行操作")
	}
	defer end()
	rows, err := s.tasks(cb, c)
	if err != nil {
		return upstreamFailure(err)
	}
	for _, t := range rows {
		if t.Code == req.Code {
			return s.changeTask(cb, c, t, req.Action)
		}
	}
	return failure(404, "官方未返回此任务")
}

func confirmed(r wbReply) bool { return string(r.Code) == "0" || string(r.Code) == `"0"` }

func (s *service) changeTask(cb string, c credential, t task, action string) response {
	if !taskCode.MatchString(t.Code) {
		return failure(400, "无效任务")
	}
	if action == "accept" {
		if !t.canAccept() {
			return outcome("skipped", "任务已接取或尚不可接取")
		}
		r, err := s.call(cb, c, "POST", chinaAPI+"/v2/activity/growth/tasks/accept", map[string][]string{"task_codes": {t.Code}})
		if err != nil {
			return upstreamFailure(err)
		}
		var data struct {
			Results []struct {
				Status string
				Code   string `json:"task_code"`
			}
		}
		if json.Unmarshal(r.Data, &data) != nil || len(data.Results) != 1 || data.Results[0].Status != "accepted" || (data.Results[0].Code != "" && data.Results[0].Code != t.Code) {
			return failure(502, "WorkBuddy 未确认接取")
		}
		return outcome("done", "已接取成长任务")
	}
	if !t.canClaim() {
		return outcome("skipped", "任务尚未达标或已领奖")
	}
	r, err := s.call(cb, c, "POST", chinaAPI+"/activity/growth/tasks/"+t.Code+"/claim", nil)
	if err != nil {
		return upstreamFailure(err)
	}
	if !confirmed(r) {
		return failure(502, "WorkBuddy 未确认领奖")
	}
	return outcome("done", "成长任务奖励已领取")
}

func (s *service) syncTasks(cb string, c credential) response {
	end, ok := s.lockAction(c.UID)
	if !ok {
		return failure(409, "该账号正在执行操作")
	}
	defer end()
	rows, err := s.tasks(cb, c)
	if err != nil {
		return upstreamFailure(err)
	}
	const maxWrites = 10
	applied := 0
	seen := map[string]bool{}
	for _, action := range []string{"claim", "accept"} {
		for _, t := range rows {
			if !taskCode.MatchString(t.Code) || seen[t.Code] || (action == "claim" && !t.canClaim()) || (action == "accept" && !t.canAccept()) {
				continue
			}
			if applied == maxWrites {
				return outcome("partial", fmt.Sprintf("已处理 %d 项；尚有任务可继续同步", applied))
			}
			seen[t.Code] = true
			r := s.changeTask(cb, c, t, action)
			if r.StatusCode != 200 {
				if applied == 0 {
					return r
				}
				return outcome("partial", fmt.Sprintf("已处理 %d 项；官方拒绝后续操作，本次已停止", applied))
			}
			applied++
		}
	}
	if applied == 0 {
		return outcome("skipped", "当前没有可接取或可领奖的任务")
	}
	return outcome("done", fmt.Sprintf("已处理 %d 项可接取或达标的任务", applied))
}

func (s *service) adopt(cb string, c credential) response {
	end, ok := s.lockAction(c.UID)
	if !ok {
		return failure(409, "该账号正在执行操作")
	}
	defer end()
	current, err := s.petStatus(cb, c)
	if err != nil {
		return upstreamFailure(err)
	}
	if current.State != "no_pet" {
		return outcome("skipped", "已有猫猫，无需领养")
	}
	r, err := s.call(cb, c, "POST", buddyPath+"agreement", map[string]bool{"agree": true})
	if err != nil {
		return upstreamFailure(err)
	}
	if !confirmed(r) {
		return failure(502, "WorkBuddy 未确认领养协议")
	}
	r, err = s.call(cb, c, "POST", buddyPath+"first", struct{}{})
	if err != nil {
		if strings.Contains(strings.ToLower(err.Message), "first_buddy task not completed") {
			return outcome("skipped", "尚未达到官方领养条件，请先在 WorkBuddy 完成任务")
		}
		return upstreamFailure(err)
	}
	if !confirmed(r) {
		return failure(502, "WorkBuddy 未确认领养")
	}
	return outcome("done", "已领养猫猫")
}
