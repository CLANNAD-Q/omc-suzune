package main

import (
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
	Index       string `json:"auth_index"`
	Label       string `json:"label"`
	Provider    string `json:"provider,omitempty"`
	Status      string `json:"status"`
	Disabled    bool   `json:"disabled"`
	Unavailable bool   `json:"unavailable"`
	Site        string `json:"site,omitempty"`
	Team        bool   `json:"team"`
}

// usable reports whether a stored credential can drive upstream calls.
func (c credential) usable() bool {
	return c.Type == siteCN && (c.Site == siteCN || c.Site == siteIntl) && c.UID != "" && c.Access != ""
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
	out := make([]account, 0, len(rows))
	for _, row := range rows {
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
	Msg      string
	Message  string
	ErrorMsg string `json:"error_msg"`
	Data     json.RawMessage
	Response json.RawMessage
}
type wbFailure struct {
	Status  int
	Code    string // Upstream api code from the body, when the envelope carried one.
	Message string // Used only to classify known outcomes; not sent to the client.
}

// unauthorized reports whether the upstream rejected the login, either through
// the HTTP status or through a body-level api code (WorkBuddy answers 200 often).
func (e *wbFailure) unauthorized() bool {
	return e.Status == 401 || e.Status == 403 || e.Code == "401" || e.Code == "403"
}

func (e *wbFailure) throttled() bool { return e.Status == 429 || e.Code == "429" }

// confirmed reports whether an accepted reply carries an explicit success code.
// call() already rejects non-zero codes, so an absent code counts as success.
func confirmed(r wbReply) bool {
	code := string(r.Code)
	return code == "" || code == "null" || code == "0" || code == `"0"`
}

func (s *service) call(callback string, c credential, method, target string, body any) (wbReply, *wbFailure) {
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
		"X-Product": "SaaS", "X-IDE-Type": "WorkBuddy", "X-IDE-Name": "WorkBuddy", "X-Requested-With": "XMLHttpRequest",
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
	out, err := readHost[upstreamResult](s, "host.http.do", map[string]any{"host_callback_id": callback, "request": req})
	if err != nil {
		return wbReply{}, &wbFailure{Status: 502}
	}
	var value wbReply
	decode := json.Unmarshal(out.Body, &value)
	var apiCode string
	if len(value.Code) > 0 && json.Unmarshal(value.Code, &apiCode) != nil {
		apiCode = string(value.Code)
	}
	if out.StatusCode < 200 || out.StatusCode >= 300 || decode != nil || (apiCode != "" && apiCode != "0") {
		msg := value.Msg + " " + value.Message + " " + value.ErrorMsg
		return wbReply{}, &wbFailure{Status: out.StatusCode, Code: apiCode, Message: msg}
	}
	if len(value.Data) == 0 && len(value.Code) == 0 && len(value.Response) == 0 {
		value.Data = out.Body
	}
	return value, nil
}

func upstreamFailure(err *wbFailure) response {
	switch {
	case err.unauthorized():
		return failure(502, "WorkBuddy 拒绝了此登录或操作，请检查权限和登录状态")
	case err.throttled():
		return failure(429, "WorkBuddy 请求过于频繁，请稍后再试")
	default:
		if err.Status >= 400 {
			return failure(502, fmt.Sprintf("WorkBuddy 请求未成功（HTTP %d）", err.Status))
		}
		return failure(502, "WorkBuddy 返回了无法读取的数据")
	}
}
