package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

const (
	siteCN   = "workbuddy"
	siteIntl = "workbuddy-ai"
	chinaAPI = "https://copilot.tencent.com"
	intlAPI  = "https://www.workbuddy.ai"
)

var beijing = time.FixedZone("UTC+8", 8*60*60)

type account struct {
	Index               string              `json:"auth_index"`
	Label               string              `json:"label"`
	Provider            string              `json:"provider,omitempty"`
	Status              string              `json:"status"`
	Disabled            bool                `json:"disabled"`
	IndependentActivity bool                `json:"independent_activity,omitempty"`
	CheckinTarget       string              `json:"checkin_target,omitempty"`
	Unavailable         bool                `json:"unavailable"`
	Site                string              `json:"site,omitempty"`
	Team                bool                `json:"team"`
	Frozen              bool                `json:"frozen,omitempty"`
	FrozenReason        string              `json:"frozen_reason,omitempty"`
	LoginExpiresAt      *time.Time          `json:"login_expires_at,omitempty"`
	Expired             bool                `json:"expired,omitempty"`
	UsageKey            string              `json:"usage_key,omitempty"`
	Balance             *balanceSnapshot    `json:"balance_snapshot,omitempty"`
	TodayUsage          *todayUsageSnapshot `json:"today_usage,omitempty"`
}

// usable reports whether a stored credential can drive upstream calls.
func (c credential) usable() bool {
	return c.Type == siteCN && (c.Site == siteCN || c.Site == siteIntl) && c.UID != "" && c.Access != ""
}

func (c credential) supportsActivity(kind string) bool {
	return c.Enterprise == "" && (c.Site == siteCN || c.Site == siteIntl && kind == "checkin")
}

// poolRow carries the account summary together with its credential so callers
// do not have to pay a second host round trip per account.
type poolRow struct {
	account
	credential credential
}

func (s *service) poolRows() ([]poolRow, error) {
	result, err := readHost[struct{ Files []account }](s, "host.auth.list", struct{}{})
	if err != nil {
		return nil, err
	}
	out := make([]poolRow, 0)
	frozen := s.frozenAccounts()
	usageGroups := map[string]string{}
	for _, row := range result.Files {
		if row.Index == "" || row.Provider != siteCN {
			continue
		}
		if row.Label == "" {
			row.Label = "WorkBuddy · " + row.Index[:min(6, len(row.Index))]
		}
		entry := poolRow{account: row}
		if c, code, _ := s.credential(row.Index); code == 0 {
			entry.credential = c
			entry.Site, entry.Team = c.Site, c.Enterprise != ""
			key := stateIdentity(c)
			if usageGroups[key] == "" {
				usageGroups[key] = row.Index
			}
			entry.UsageKey = usageGroups[key]
			if c.Expires > 0 {
				at := time.UnixMilli(c.Expires).UTC()
				entry.LoginExpiresAt, entry.Expired = &at, expired(c, s.now())
			}
			if state, ok := frozen[key]; ok {
				entry.Frozen = true
				entry.FrozenReason = state.Message
			}
		} else {
			entry.Unavailable = true
		}
		out = append(out, entry)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Label != out[j].Label {
			return out[i].Label < out[j].Label
		}
		return out[i].Index < out[j].Index
	})
	return out, nil
}

func (s *service) accounts() ([]account, error) {
	rows, err := s.poolRows()
	if err != nil {
		return nil, err
	}
	s.dataMu.Lock()
	state, stateErr := s.dataLocked()
	s.dataMu.Unlock()
	now := s.now()
	out := make([]account, 0, len(rows))
	for _, row := range rows {
		if stateErr == nil && state.enabledFor("checkin", row.credential, row.account) {
			// The legacy field grants disabled accounts check-in access only.
			row.IndependentActivity = state.selectedForCheckin(row.Index)
			if !row.Expired && !row.Frozen {
				if target, ok := accountTargetTime(now, "checkin", state, row.credential); ok {
					row.CheckinTarget = target.Format("15:04")
				}
			}
		}
		if !row.Team && !row.Disabled && !row.Expired && row.credential.usable() {
			row.account.Balance = s.balanceSnapshot(row.credential)
		}
		if !row.Disabled && !row.Expired && row.credential.usable() {
			row.account.TodayUsage = s.cachedTodayUsage(row.credential, s.now().In(beijing))
		}
		out = append(out, row.account)
	}
	return out, nil
}
func (s *service) account(index string) (account, int, string) {
	result, err := readHost[struct{ Auth account }](s, "host.auth.get_runtime", map[string]string{"auth_index": index})
	if err != nil || result.Auth.Index != index || result.Auth.Provider != siteCN {
		return account{}, 404, "没有这个 WorkBuddy 账号"
	}
	return result.Auth, 0, ""
}

type credential struct {
	Type           string `json:"type"`
	Site           string `json:"site"`
	UID            string `json:"uid"`
	Access         string `json:"access"`
	Domain         string `json:"domain"`
	Enterprise     string `json:"enterprise_id,omitempty"`
	Refresh        string `json:"refresh,omitempty"`
	Expires        int64  `json:"expires,omitempty"`
	RefreshExpires int64  `json:"refresh_expires,omitempty"`
	Name           string `json:"name,omitempty"`
	DomainSite     string `json:"oauth_provider,omitempty"`
	TokenType      string `json:"token_type,omitempty"`
	Disabled       bool   `json:"disabled,omitempty"`
}

func (s *service) credential(index string) (credential, int, string) {
	result, err := readHost[struct{ JSON credential }](s, "host.auth.get", map[string]string{"auth_index": index})
	c := result.JSON
	if err != nil || !c.usable() {
		return credential{}, 409, "没有可用的 WorkBuddy 登录，请从 OAuth 页面重新登录"
	}
	return c, 0, ""
}

func (s *service) models(index string) response {
	result, err := readHost[struct {
		Credentials []struct {
			Index    string `json:"auth_index"`
			Provider string
			Models   []string
		}
	}](s, "host.auth.models", map[string]string{"auth_index": index})
	if err != nil {
		return failure(502, "无法读取 CPA 的模型目录")
	}
	models := []string{}
	for _, row := range result.Credentials {
		if row.Index == index && row.Provider == siteCN {
			models = append(models, row.Models...)
		}
	}
	sort.Strings(models)
	return reply(200, map[string]any{"models": models})
}

type upstreamRequest struct {
	Method  string      `json:"method"`
	URL     string      `json:"url"`
	Headers http.Header `json:"headers"`
	Body    []byte      `json:"body,omitempty"`
}
type upstreamResult struct {
	StatusCode int
	Body       []byte
}
type wbReply struct {
	Code     json.RawMessage
	Success  json.RawMessage
	Msg      string
	Message  string
	ErrorMsg string `json:"error_msg"`
	Data     json.RawMessage
	Response json.RawMessage
}
type wbFailure struct {
	Status     int
	Code       string // Upstream api code from the body, when the envelope carried one.
	Message    string // Used only to classify known outcomes; not sent to the client.
	Restricted bool   // 403/11140/11-128: the account is frozen by upstream risk control.
	Benign     bool   // 403 that is a business rejection, not risk control.
	Closed     bool   // 410 / 12331: the activity is closed or inactive.
	Canceled   bool   // The scheduler stopped before sending the upstream request.
}

// benign403 is the exact-match whitelist for 403 answers that must not freeze an
// account. Substring matching is deliberately avoided: it would swallow real
// risk-control rejections.
var benign403 = map[string]string{
	"no active buddy":                "还没有可用的猫猫，请先在官方客户端选择或领养",
	"no unclaimed travel":            "没有可领取的旅行奖励",
	"first_buddy task not completed": "尚未达到官方领养条件，请先在 WorkBuddy 完成任务",
	"连续登录天数不足":                       "连登天数不足，暂时无法兑换",
}

// freezeCode is the upstream code that always means "account restricted".
const freezeCode = "11140"

func isExplicitRestriction(apiCode string, parts []string) bool {
	if apiCode == freezeCode || apiCode == "11-128" {
		return true
	}
	return containsMarker(parts,
		"11-128", "unapproved channel",
		"account is restricted", "account restricted",
		"account is blocked", "account blocked",
		"account is suspended", "account suspended",
		"account is banned", "account banned",
		"account has been restricted", "account has been blocked",
		"account has been suspended", "account has been banned",
		"账号存在异常行为", "账号受限", "账号已被限制", "账号已被封禁",
	)
}

func normalizedReplyParts(parts ...string) []string {
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.ToLower(strings.TrimSpace(part)); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func replyText(r wbReply) string {
	return strings.Join([]string{r.Msg, r.Message, r.ErrorMsg}, " ")
}

// unauthorized reports whether the upstream rejected the login. HTTP 403 is
// intentionally not included here: WorkBuddy uses 403 for both risk control and
// ordinary business refusals, so it must be classified separately.
func (e *wbFailure) unauthorized() bool {
	return e.Status == 401 || e.Code == "401"
}

func (e *wbFailure) throttled() bool { return e.Status == 429 || e.Code == "429" }

// confirmed reports whether an accepted reply carries an explicit success code.
// call() already rejects non-zero codes, so an absent code counts as success.
func confirmed(r wbReply) bool {
	code := string(r.Code)
	return code == "" || code == "null" || code == "0" || code == `"0"`
}

func (s *service) call(callback string, c credential, method, target string, body any) (wbReply, *wbFailure) {
	return s.callGuarded(context.Background(), callback, c, method, target, body, nil)
}

func (s *service) callCtx(ctx context.Context, callback string, c credential, method, target string, body any) (wbReply, *wbFailure) {
	return s.callGuarded(ctx, callback, c, method, target, body, nil)
}

func (s *service) callGuarded(ctx context.Context, callback string, c credential, method, target string, body any, beforeSend func() bool) (wbReply, *wbFailure) {
	if ctx.Err() != nil {
		return wbReply{}, &wbFailure{Canceled: true}
	}
	// One upstream call at a time, at least one second apart: bursts trip
	// WorkBuddy risk control and can freeze sibling accounts on the same device.
	s.upstreamMu.Lock()
	defer s.upstreamMu.Unlock()
	if !s.waitUpstreamCtxLocked(ctx) {
		return wbReply{}, &wbFailure{Canceled: true}
	}
	if ctx.Err() != nil {
		return wbReply{}, &wbFailure{Canceled: true}
	}
	if beforeSend != nil && !beforeSend() {
		return wbReply{}, &wbFailure{Canceled: true}
	}
	if ctx.Err() != nil {
		return wbReply{}, &wbFailure{Canceled: true}
	}
	// Scheduled operations have no management-request scope; CPA binds these
	// calls to this native plugin instance instead.
	if c.Domain == "" {
		c.Domain = "www.codebuddy.cn"
		if c.Site == siteIntl {
			c.Domain = "www.workbuddy.ai"
		}
	}
	headers := http.Header{}
	for k, v := range map[string]string{
		"Authorization": "Bearer " + c.Access, "Content-Type": "application/json", "Accept": "application/json",
		"User-Agent": "WorkBuddy/5.9.3", "X-User-Id": c.UID, "X-Domain": c.Domain,
		"X-Product": "SaaS", "X-IDE-Type": "WorkBuddy", "X-IDE-Name": "WorkBuddy", "X-IDE-Version": "5.9.3", "X-Requested-With": "XMLHttpRequest",
	} {
		headers.Set(k, v)
	}
	if c.Enterprise != "" {
		headers.Set("X-Enterprise-Id", c.Enterprise)
		headers.Set("X-Tenant-Id", c.Enterprise)
	}
	if c.Site == siteIntl {
		headers.Set("User-Agent", "WorkBuddy/5.9.3 workbuddy-ai/5.9.3 CLI/2.165.0")
	}
	if strings.Contains(target, "/activity/growth/") {
		headers.Set("User-Agent", "CLI/2.63.2 CodeBuddy/2.63.2")
		headers.Set("Origin", "https://www.codebuddy.cn")
		headers.Set("Referer", "https://www.codebuddy.cn/")
	}
	req := upstreamRequest{Method: method, URL: target, Headers: headers}
	if body != nil {
		req.Body = marshal(body)
	}
	// A guard may call the host. Measure spacing from the actual send.
	s.lastUpstream = s.currentTime()
	out, err := readHost[upstreamResult](s, "host.http.do", map[string]any{"host_callback_id": callback, "request": req})
	if err != nil {
		return wbReply{}, &wbFailure{Status: 502}
	}
	if out.StatusCode >= 200 && out.StatusCode < 300 && len(bytes.TrimSpace(out.Body)) == 0 {
		return wbReply{}, nil
	}
	var value wbReply
	decode := json.Unmarshal(out.Body, &value)
	var apiCode string
	if len(value.Code) > 0 && json.Unmarshal(value.Code, &apiCode) != nil {
		apiCode = string(value.Code)
	}
	if out.StatusCode < 200 || out.StatusCode >= 300 || decode != nil ||
		(apiCode != "" && apiCode != "0") || string(value.Success) == "false" {
		msg := value.Msg + " " + value.Message + " " + value.ErrorMsg
		failure := &wbFailure{Status: out.StatusCode, Code: apiCode, Message: msg}
		if failure.throttled() {
			return wbReply{}, failure
		}
		parts := normalizedReplyParts(value.Msg, value.Message, value.ErrorMsg)
		if isExplicitRestriction(apiCode, parts) {
			failure.Restricted = true
		} else if text, ok := benignReason(parts); ok {
			failure.Benign = true
			failure.Message = text
		} else if out.StatusCode == http.StatusGone || apiCode == "12331" {
			failure.Closed = true
		} else {
			failure.Restricted = (out.StatusCode == http.StatusForbidden || apiCode == "403") && !containsMarker(parts, "验证码", "captcha")
		}
		if failure.Restricted {
			s.freezeAccount(c, apiCode, msg)
		}
		return wbReply{}, failure
	}
	if len(value.Data) == 0 && len(value.Code) == 0 && len(value.Response) == 0 {
		value.Data = out.Body
	}
	return value, nil
}

func upstreamFailure(err *wbFailure) response {
	switch {
	case err.throttled():
		return failure(429, "WorkBuddy 请求过于频繁，请稍后再试")
	case err.Restricted:
		return failure(409, "WorkBuddy 已限制此账号，自动任务已停止；请在官方客户端确认后点「恢复」")
	case err.Benign:
		return failure(409, err.Message)
	case err.Closed:
		return failure(409, "当前活动已结束或未开放")
	case err.unauthorized():
		return failure(502, "WorkBuddy 拒绝了此登录或操作，请检查权限和登录状态")
	default:
		if err.Status >= 400 {
			return failure(502, fmt.Sprintf("WorkBuddy 请求未成功（HTTP %d）", err.Status))
		}
		if err.Code != "" && err.Code != "0" {
			return failure(502, fmt.Sprintf("WorkBuddy 拒绝了请求（错误码 %s）", err.Code))
		}
		return failure(502, "WorkBuddy 返回了无法读取的数据")
	}
}

func containsMarker(parts []string, markers ...string) bool {
	for _, part := range parts {
		for _, marker := range markers {
			if strings.Contains(part, marker) {
				return true
			}
		}
	}
	return false
}

func benignReason(parts []string) (string, bool) {
	for _, part := range parts {
		if text, ok := benign403[part]; ok {
			return text, true
		}
	}
	return "", false
}
