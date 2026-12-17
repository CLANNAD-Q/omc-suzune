package main

import (
	"context"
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
	ValidEnd     json.RawMessage
	RewardCredit float64
	RewardEnergy float64
	Progress     taskProgress
}

type travelState struct {
	State   string          `json:"state"`
	AtLimit bool            `json:"daily_limit_reached"`
	Record  json.RawMessage `json:"record_id,omitempty"`
}

func (s *service) petStatus(ctx context.Context, cb string, c credential) (travelState, *wbFailure) {
	res, err := s.callCtx(ctx, cb, c, "GET", buddyPath+"info", nil)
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
	res, err = s.callCtx(ctx, cb, c, "GET", buddyPath+"travel/status", nil)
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
	tasks, err := s.tasks(context.Background(), cb, c)
	if err != nil {
		result["tasks_error"] = "无法读取成长任务"
	} else {
		// Project only numeric progress; never pass through arbitrary upstream fields.
		now := s.currentTime()
		rows := make([]map[string]any, 0, len(tasks))
		for _, t := range tasks {
			if t.Code == "" || (t.isExpired(now) && t.Status != "claimed") {
				continue
			}
			current, target := t.progress()
			spec, supported := t.spec()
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
	if state, err := s.petStatus(context.Background(), cb, c); err == nil {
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

// numericID accepts both the numeric and the string form of an upstream id.
func numericID(raw json.RawMessage, minimum int64) (int64, bool) {
	var n *int64
	if json.Unmarshal(raw, &n) == nil && n != nil && *n >= minimum {
		return *n, true
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		if v, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64); err == nil && v >= minimum {
			return v, true
		}
	}
	return 0, false
}

const checkinStatusURL = chinaAPI + "/v2/billing/meter/checkin-activity-status"
const checkinClaimURL = chinaAPI + "/v2/billing/meter/daily-checkin"
const intlCheckinStatusURL = intlAPI + "/v2/billing/meter/checkin-activity-status"
const intlCheckinClaimURL = intlAPI + "/v2/billing/meter/daily-checkin"

func checkinURLs(site string) (status, claim string) {
	if site == siteIntl {
		return intlCheckinStatusURL, intlCheckinClaimURL
	}
	return checkinStatusURL, checkinClaimURL
}

type checkinActivity struct {
	Active       *bool           `json:"active"`
	Checked      *bool           `json:"today_checked_in"`
	CheckedCamel *bool           `json:"todayCheckedIn"`
	Credit       json.RawMessage `json:"today_credit"`
	Streak       json.RawMessage `json:"streak_days"`
}

func (a checkinActivity) checkedToday() *bool {
	if a.Checked == nil {
		return a.CheckedCamel
	}
	if a.CheckedCamel != nil && *a.Checked != *a.CheckedCamel {
		return nil
	}
	return a.Checked
}

func (s *service) checkinStatus(cb string, c credential) response {
	if c.Enterprise != "" {
		return failure(409, "组织账号没有个人签到状态")
	}
	target, _ := checkinURLs(c.Site)
	res, err := s.call(cb, c, "POST", target, struct{}{})
	out := map[string]any{"at": s.now().UTC()}
	if err != nil {
		if err.Closed {
			out["status"] = "closed"
			return reply(200, out)
		}
		return upstreamFailure(err)
	}
	var activity checkinActivity
	if stopped := checkinInterruption(replyText(res)); stopped != nil {
		return failure(502, "官方暂未确认签到状态")
	}
	if json.Unmarshal(res.Data, &activity) != nil {
		return failure(502, "无法读取官方签到状态")
	}
	checked := activity.checkedToday()
	switch {
	case checked != nil && *checked:
		out["status"] = "checked"
	case activity.Active != nil && !*activity.Active:
		out["status"] = "closed"
	case activity.Active != nil && *activity.Active && checked != nil:
		out["status"] = "available"
	default:
		out["status"] = "unknown"
	}
	if amount, ok := value(activity.Credit); ok && amount >= 0 {
		out["credit"] = amount
	}
	if streak, ok := value(activity.Streak); ok && streak >= 0 {
		out["streak"] = streak
	}
	return reply(200, out)
}

func checkinInterruption(text string) *response {
	parts := normalizedReplyParts(text)
	var r response
	switch {
	case containsMarker(parts, "验证码", "captcha"):
		r = outcomeRetry("skipped", "WorkBuddy 要求验证码，请在官方客户端完成", "day")
	case containsMarker(parts, "处理中", "请勿重复操作", "系统繁忙", "稍后再试", "processing"):
		r = outcomeRetry("pending", "WorkBuddy 暂未确认签到结果，请在官方客户端确认", "day")
	default:
		return nil
	}
	return &r
}

func checkinFailure(err *wbFailure, claim bool) response {
	if err.Canceled {
		return outcome("skipped", "自动任务已停止")
	}
	if err.throttled() {
		return failure(429, "WorkBuddy 请求过于频繁，今天的签到已暂停")
	}
	if err.Restricted || err.Benign || err.unauthorized() {
		return upstreamFailure(err)
	}
	if stop := checkinInterruption(err.Message); stop != nil {
		return *stop
	}
	if claim && err.Code == "10001" && (err.Status == 200 || err.Status == 400) {
		text := strings.ToLower(strings.TrimSpace(err.Message))
		for _, prefix := range []string{"今天已签到", "今日已签到", "已签到", "already checked in"} {
			if strings.HasPrefix(text, prefix) {
				return outcome("done", "今天已签到（WorkBuddy 确认）")
			}
		}
	}
	return upstreamFailure(err)
}

func (s *service) checkin(ctx context.Context, cb, index string, c credential, now time.Time, auto bool) response {
	if ctx.Err() != nil {
		return outcome("skipped", "自动任务已停止")
	}
	if stop := s.beginCheckin(c, now); stop != nil {
		return *stop
	}
	statusURL, claimURL := checkinURLs(c.Site)
	status, err := s.callCtx(ctx, cb, c, "POST", statusURL, struct{}{})
	if err != nil {
		return checkinFailure(err, false)
	}
	if ctx.Err() != nil {
		return outcome("skipped", "自动任务已停止")
	}
	if stop := checkinInterruption(replyText(status)); stop != nil {
		return *stop
	}
	if beijingDay(s.currentTime()) != beijingDay(now) {
		return outcome("skipped", "签到状态已跨日，请重新查看今天的签到状态")
	}
	var activity checkinActivity
	if json.Unmarshal(status.Data, &activity) != nil {
		return failure(502, "无法确认 WorkBuddy 签到状态，请在官方客户端确认")
	}
	checked := activity.checkedToday()
	switch {
	case checked != nil && *checked:
		return outcome("done", "今天已签到（WorkBuddy 确认）")
	case activity.Active != nil && !*activity.Active:
		return outcome("skipped", "当前没有进行中的 WorkBuddy 签到活动")
	case activity.Active == nil || checked == nil:
		return failure(502, "无法确认 WorkBuddy 签到状态，请在官方客户端确认")
	}
	var blocked *response
	res, err := s.callGuarded(ctx, cb, c, "POST", claimURL, struct{}{}, func() bool {
		blocked = s.dailyClaimRestriction("checkin", index, c, now, auto)
		return blocked == nil
	})
	if blocked != nil {
		return *blocked
	}
	if err != nil {
		return checkinFailure(err, true)
	}
	if stop := checkinInterruption(replyText(res)); stop != nil {
		return *stop
	}
	var receipt struct {
		Credit json.Number `json:"credit"`
	}
	decodeErr := json.Unmarshal(res.Data, &receipt)
	credit, creditErr := receipt.Credit.Float64()
	if decodeErr != nil || creditErr != nil || credit <= 0 || strings.Contains(replyText(res), "失败") {
		return failure(502, "WorkBuddy 未确认签到成功，请在官方客户端确认")
	}
	return outcome("claimed", "签到成功")
}

// Re-read both the login and the plan after waiting for the upstream pacer.
// The account may have changed while the status or growth list was in flight.
func (s *service) dailyClaimRestriction(kind, index string, c credential, started time.Time, auto bool) *response {
	action := "签到"
	if kind == "task-sync" {
		action = "领奖"
	}
	current, code, message := s.credential(index)
	if code != 0 {
		r := failure(code, message)
		return &r
	}
	if identity(current) != identity(c) || current.Access != c.Access || expired(current, s.currentTime()) {
		r := failure(409, "登录状态已变更，未提交"+action)
		return &r
	}
	a, code, message := s.account(index)
	if code != 0 {
		r := failure(code, message)
		return &r
	}
	if a.Unavailable {
		r := failure(409, "登录不可用，未提交"+action)
		return &r
	}
	s.dataMu.Lock()
	state, err := s.dataLocked()
	s.dataMu.Unlock()
	if err != nil {
		r := failure(503, "无法读取活动计划，未提交"+action)
		return &r
	}
	if _, frozen := state.Frozen[stateIdentity(current)]; frozen {
		r := failure(409, "账号已被 WorkBuddy 限制，未提交"+action)
		return &r
	}
	if auto && !state.enabledFor(kind, current, a) {
		r := outcome("skipped", "该账号未开启自动"+action+"，已跳过")
		return &r
	}
	if !auto && (a.Disabled || current.Disabled) && !state.selectedForCheckin(index) {
		r := failure(409, "账号已停用，未提交签到")
		return &r
	}
	if beijingDay(s.currentTime()) != beijingDay(started) {
		r := outcome("skipped", "已跨日，未提交"+action)
		return &r
	}
	return nil
}

func (s *service) travel(ctx context.Context, cb string, c credential) response {
	if ctx.Err() != nil {
		return outcome("skipped", "自动任务已停止")
	}
	key := identity(c)
	s.mu.Lock()
	last := s.lastTravel[key]
	s.mu.Unlock()
	if s.currentTime().Sub(last) < time.Minute {
		return outcome("skipped", "请稍后再推进旅行")
	}
	state, err := s.petStatus(ctx, cb, c)
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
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
		locationID, ok, err := s.travelLocation(ctx, cb, c)
		if err != nil {
			if err.Canceled {
				return outcome("skipped", "自动任务已停止")
			}
			return upstreamFailure(err)
		}
		if !ok {
			return failure(502, "WorkBuddy 未返回可用旅行目的地")
		}
		path, success, body = "depart", "猫猫已出发", map[string]any{"location_id": locationID}
	case "arrived":
		record, ok := numericID(state.Record, 1)
		if !ok {
			return failure(502, "WorkBuddy 未返回有效旅行记录")
		}
		path, success, body = "claim", "旅行奖励已领取", map[string]any{"record_id": record}
	default:
		return outcome("skipped", "目前没有可执行的旅行操作")
	}
	if ctx.Err() != nil {
		return outcome("skipped", "自动任务已停止")
	}
	s.mu.Lock()
	s.lastTravel[key] = s.currentTime()
	s.mu.Unlock()
	res, err := s.callCtx(ctx, cb, c, "POST", buddyPath+"travel/"+path, body)
	if err != nil {
		if err.Canceled {
			return outcome("skipped", "自动任务已停止")
		}
		return upstreamFailure(err)
	}
	if !confirmed(res) {
		return failure(502, "WorkBuddy 未确认操作成功")
	}
	return outcome("done", success)
}

func (s *service) travelLocation(ctx context.Context, cb string, c credential) (int64, bool, *wbFailure) {
	res, err := s.callCtx(ctx, cb, c, "GET", buddyPath+"travel/config", nil)
	if err != nil {
		return 0, false, err
	}
	var cfg struct {
		Locations []struct {
			ID json.RawMessage `json:"id"`
		} `json:"locations"`
	}
	if json.Unmarshal(res.Data, &cfg) != nil {
		return 0, false, nil
	}
	for _, location := range cfg.Locations {
		if id, ok := numericID(location.ID, 0); ok {
			return id, true, nil
		}
	}
	return 0, false, nil
}
