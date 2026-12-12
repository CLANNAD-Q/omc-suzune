package main

import (
	"context"
	"encoding/json"
	"strings"
)

// runTask only accepts tasks and claims progress confirmed by WorkBuddy. It
// never reports activity on behalf of actions performed in the official client.
// Keep the legacy "run" action as a safe alias for this synchronization.
func (s *service) runTask(ctx context.Context, cb string, c credential, t task) response {
	if !taskCode.MatchString(t.Code) {
		return failure(400, "无效任务")
	}
	if t.canClaim() {
		return s.changeTask(ctx, cb, c, t, "claim")
	}
	if t.canAccept() {
		return s.changeTask(ctx, cb, c, t, "accept")
	}
	return outcome("skipped", "任务尚未达标、已领奖或暂不可操作；请在 WorkBuddy 官方客户端完成后同步")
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
