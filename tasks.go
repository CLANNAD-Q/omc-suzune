package main

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

var taskCode = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,80}$`)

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
	if json.Unmarshal(in, &req) != nil || !taskCode.MatchString(req.Code) || (req.Action != "accept" && req.Action != "claim" && req.Action != "run") {
		return failure(400, "需要合法的任务代码和操作")
	}
	end, ok := s.lockAction(identity(c))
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
			if req.Action == "run" {
				return s.runTask(cb, c, t)
			}
			return s.changeTask(cb, c, t, req.Action)
		}
	}
	return failure(404, "官方未返回此任务")
}

func (s *service) changeTask(cb string, c credential, t task, action string) response {
	if !taskCode.MatchString(t.Code) {
		return failure(400, "无效任务")
	}
	if action == "accept" {
		if !t.canAccept() {
			return outcome("skipped", "任务已接取、暂不可接取或不支持同步")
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
		return outcome("accepted", "已接取成长任务，请在 WorkBuddy 官方客户端完成后同步")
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

func (s *service) syncTasks(cb string, c credential, in []byte) response {
	selected, bad := parseTaskCodes(in)
	if bad != nil {
		return *bad
	}
	end, ok := s.lockAction(identity(c))
	if !ok {
		return failure(409, "该账号正在执行操作")
	}
	defer end()
	rows, err := s.tasks(cb, c)
	if err != nil {
		return upstreamFailure(err)
	}
	const maxTasks = 20
	processed, claimed, accepted, skipped := 0, 0, 0, 0
	unsupported := ""
	for _, t := range rows {
		if selected != nil && !selected[t.Code] {
			continue
		}
		if t.Code == "" {
			continue
		}
		if _, supported := t.spec(); !supported {
			if selected != nil {
				skipped++
				if unsupported == "" {
					unsupported = t.title()
				}
			}
			continue
		}
		if !t.canClaim() && !t.canAccept() {
			continue
		}
		if processed >= maxTasks {
			return outcome("partial", fmt.Sprintf("本次已处理 %d 项；仍有任务可继续同步", processed))
		}
		r := s.runTask(cb, c, t)
		if r.StatusCode != 200 {
			if processed == 0 {
				return r
			}
			return outcome("partial", fmt.Sprintf("本次已处理 %d 项；后续操作被官方拒绝，已停止", processed))
		}
		var out struct{ Outcome, Message string }
		_ = json.Unmarshal(r.Body, &out)
		switch out.Outcome {
		case "done", "claimed":
			claimed++
		case "accepted":
			accepted++
		case "skipped":
			skipped++
		}
		processed++
	}
	if processed == 0 {
		if unsupported != "" {
			return outcome("skipped", "选中的任务暂不支持同步："+unsupported)
		}
		return outcome("skipped", "当前没有可接取或可领奖的任务，请在 WorkBuddy 官方客户端完成后同步")
	}
	message := fmt.Sprintf("已处理 %d 项：领奖 %d、接取 %d、跳过 %d；任务进度以官方客户端实际操作为准", processed, claimed, accepted, skipped)
	return outcome("done", message)
}

func (s *service) adopt(cb string, c credential) response {
	end, ok := s.lockAction(identity(c))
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
