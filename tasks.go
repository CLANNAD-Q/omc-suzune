package main

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
)

var taskCode = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,80}$`)

func (s *service) tasks(ctx context.Context, cb string, c credential) ([]task, *wbFailure) {
	res, err := s.callCtx(ctx, cb, c, "GET", chinaAPI+"/v2/activity/growth/tasks", nil)
	if err != nil {
		return nil, err
	}
	var out struct{ Tasks []task }
	if json.Unmarshal(res.Data, &out) != nil || out.Tasks == nil {
		return nil, &wbFailure{Status: 502}
	}
	return out.Tasks, nil
}

func (s *service) taskAction(ctx context.Context, cb string, c credential, in []byte) response {
	var req struct{ Action, Code string }
	if json.Unmarshal(in, &req) != nil || !taskCode.MatchString(req.Code) || (req.Action != "accept" && req.Action != "claim" && req.Action != "run") {
		return failure(400, "需要合法的任务代码和操作")
	}
	rows, err := s.tasks(ctx, cb, c)
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
		return upstreamFailure(err)
	}
	for _, t := range rows {
		if t.Code == req.Code {
			if req.Action == "run" {
				return s.runTask(ctx, cb, c, t)
			}
			return s.changeTask(ctx, cb, c, t, req.Action)
		}
	}
	return failure(404, "官方未返回此任务")
}

func (s *service) changeTask(ctx context.Context, cb string, c credential, t task, action string) response {
	if !taskCode.MatchString(t.Code) {
		return failure(400, "无效任务")
	}
	if ctx.Err() != nil {
		return outcome("skipped", "自动任务已停止")
	}
	if t.isExpired(s.currentTime()) {
		return outcome("skipped", "任务已过期")
	}
	if action == "accept" {
		if !t.canAccept() {
			return outcome("skipped", "任务已接取、暂不可接取或不支持同步")
		}
		r, err := s.callCtx(ctx, cb, c, "POST", chinaAPI+"/v2/activity/growth/tasks/accept", map[string][]string{"task_codes": {t.Code}})
		if err != nil {
			if err.Canceled {
				return outcome("skipped", "自动任务已停止")
			}
			return upstreamFailure(err)
		}
		var data struct {
			Results []struct {
				Status string
				Code   string `json:"task_code"`
			}
		}
		if json.Unmarshal(r.Data, &data) != nil || len(data.Results) != 1 ||
			(data.Results[0].Status != "accepted" && data.Results[0].Status != "already_accepted") ||
			(data.Results[0].Code != "" && data.Results[0].Code != t.Code) {
			return failure(502, "WorkBuddy 未确认接取")
		}
		return outcome("accepted", "已接取成长任务，请在 WorkBuddy 官方客户端完成后同步")
	}
	return s.claimTask(ctx, cb, c, t, nil)
}

func (s *service) claimTask(ctx context.Context, cb string, c credential, t task, guard func() *response) response {
	if !taskCode.MatchString(t.Code) || !t.canClaim() {
		return outcome("skipped", "任务尚未达标或已领奖")
	}
	var blocked *response
	r, err := s.callGuarded(ctx, cb, c, "POST", chinaAPI+"/activity/growth/tasks/"+t.Code+"/claim", struct{}{}, func() bool {
		if guard != nil {
			blocked = guard()
		}
		if blocked == nil && t.isExpired(s.currentTime()) {
			expired := outcome("skipped", "任务已过期")
			blocked = &expired
		}
		return blocked == nil
	})
	if blocked != nil {
		return *blocked
	}
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
		return upstreamFailure(err)
	}
	if !confirmed(r) {
		return failure(502, "WorkBuddy 未确认领奖")
	}
	return outcome("done", "成长任务奖励已领取")
}

const maxTasks = 20

// Scheduled rewards never go through runTask, which can also accept tasks.
func (s *service) claimRewards(ctx context.Context, cb, index string, c credential, started time.Time) response {
	rows, err := s.tasks(ctx, cb, c)
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
		return upstreamFailure(err)
	}
	guard := func() *response {
		return s.dailyClaimRestriction("task-sync", index, c, started, true)
	}
	claimed := 0
	seen := make(map[string]bool)
	for _, t := range rows {
		if seen[t.Code] || !t.canClaim() || t.isExpired(s.currentTime()) || !taskCode.MatchString(t.Code) {
			continue
		}
		if claimed >= maxTasks {
			return outcome("partial", fmt.Sprintf("已领取 %d 项成长奖励，达到单次上限", claimed))
		}
		seen[t.Code] = true
		r := s.claimTask(ctx, cb, c, t, guard)
		var out struct{ Outcome string }
		if r.StatusCode != 200 || json.Unmarshal(r.Body, &out) != nil || out.Outcome != "done" {
			if claimed == 0 {
				return r
			}
			return outcome("partial", fmt.Sprintf("已领取 %d 项成长奖励，后续领奖已停止", claimed))
		}
		claimed++
	}
	if claimed == 0 {
		return outcome("skipped", "当前没有可领取的成长奖励")
	}
	return outcome("done", fmt.Sprintf("已领取 %d 项成长奖励", claimed))
}

func (s *service) syncTasks(ctx context.Context, cb string, c credential, in []byte) response {
	if ctx.Err() != nil {
		return outcome("skipped", "自动任务已停止")
	}
	selected, bad := parseTaskCodes(in)
	if bad != nil {
		return *bad
	}
	rows, err := s.tasks(ctx, cb, c)
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
		return upstreamFailure(err)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		return rows[i].Code == "first_buddy" && rows[j].Code != "first_buddy"
	})
	now := s.currentTime()
	processed, claimed, accepted, skipped := 0, 0, 0, 0
	unsupported := ""
	for _, t := range rows {
		if ctx.Err() != nil {
			if processed > 0 {
				return outcome("partial", fmt.Sprintf("本次已处理 %d 项；自动任务已停止", processed))
			}
			return outcome("skipped", "自动任务已停止")
		}
		if selected != nil && !selected[t.Code] {
			continue
		}
		if t.Code == "" || t.isExpired(now) {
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
		r := s.runTask(ctx, cb, c, t)
		if ctx.Err() != nil && r.StatusCode == 200 {
			var canceledOut struct{ Outcome string }
			if json.Unmarshal(r.Body, &canceledOut) == nil && canceledOut.Outcome == "skipped" {
				if processed > 0 {
					return outcome("partial", fmt.Sprintf("本次已处理 %d 项；自动任务已停止", processed))
				}
				return r
			}
		}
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

func (s *service) adopt(ctx context.Context, cb string, c credential) response {
	current, err := s.petStatus(ctx, cb, c)
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
		return upstreamFailure(err)
	}
	if current.State != "no_pet" {
		return outcome("skipped", "已有猫猫，无需领养")
	}
	r, err := s.callCtx(ctx, cb, c, "POST", buddyPath+"agreement", map[string]bool{"agree": true})
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
		return upstreamFailure(err)
	}
	if !confirmed(r) {
		return failure(502, "WorkBuddy 未确认领养协议")
	}
	r, err = s.callCtx(ctx, cb, c, "POST", buddyPath+"first", struct{}{})
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
		if err.Restricted {
			return upstreamFailure(err)
		}
		if (err.Benign && err.Message == benign403["first_buddy task not completed"]) ||
			strings.Contains(strings.ToLower(err.Message), "first_buddy task not completed") {
			return outcome("skipped", "尚未达到官方领养条件，请先在 WorkBuddy 完成任务")
		}
		return upstreamFailure(err)
	}
	if !confirmed(r) {
		return failure(502, "WorkBuddy 未确认领养")
	}
	return outcome("done", "已领养猫猫")
}
