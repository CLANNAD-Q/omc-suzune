package main

import (
	"context"
	"embed"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	id          = "omc-suzune"
	version     = "0.1.17"
	displayName = "铃音"
	management  = "/v0/management/plugins/" + id
	resources   = "/v0/resource/plugins/" + id + "/"
)

//go:embed web/index.html web/app.js web/style.css web/mark.svg web/workbuddy.svg
var web embed.FS

type hostCall func(string, any) (json.RawMessage, error)

type service struct {
	host              hostCall
	now               func() time.Time
	mu                sync.Mutex
	busy              map[string]bool
	checkinMu         sync.Mutex
	lastTravel        map[string]time.Time
	dataMu            sync.Mutex
	balanceMu         sync.Mutex
	readsMu           sync.Mutex
	reads             map[billingReadKey]*billingRead
	usageReports      map[billingReadKey]cachedReport
	balances          map[string]balanceSnapshot
	todayUsageFetchMu sync.Mutex
	todayUsageCache   map[string]todayUsageSnapshot
	ledgerMu          sync.Mutex
	lastLedgerCutoff  string
	poolMu            sync.Mutex
	lifeMu            sync.Mutex
	stopLoop          func()
	statePath         string
	cache             *savedState
	stamp             string
	recovered         string
	options           atomic.Pointer[pluginOptions]
	configMu          sync.Mutex
	configWarning     string
	ledgerWarning     atomic.Bool
	sleep             func(time.Duration)
	upstreamMu        sync.Mutex
	lastUpstream      time.Time
}

// upstreamGap is the minimum start-to-start spacing between two upstream calls.
// WorkBuddy risk control reacts to bursts, so every account shares one pacer.
const upstreamGap = time.Second

func newService(host hostCall) *service {
	s := &service{
		host: host, now: time.Now, busy: map[string]bool{}, lastTravel: map[string]time.Time{},
	}
	defaults, _ := parsePluginOptions(nil)
	s.options.Store(defaults)
	return s
}

func (s *service) currentTime() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// waitUpstreamLocked enforces the start-to-start gap. Callers hold upstreamMu,
// which also keeps a single upstream request in flight.
func (s *service) waitUpstreamLocked() {
	_ = s.waitUpstreamCtxLocked(context.Background())
}

func (s *service) waitUpstreamCtxLocked(ctx context.Context) bool {
	if ctx.Err() != nil {
		return false
	}
	now := s.currentTime()
	gap := max(upstreamGap, time.Duration(s.options.Load().UpstreamGapSeconds)*time.Second)
	if !s.lastUpstream.IsZero() {
		if wait := gap - now.Sub(s.lastUpstream); wait > 0 {
			if s.sleep != nil {
				s.sleep(wait)
				if ctx.Err() != nil {
					return false
				}
			} else {
				timer := time.NewTimer(wait)
				select {
				case <-ctx.Done():
					timer.Stop()
					return false
				case <-timer.C:
				}
			}
			now = s.currentTime()
		}
	}
	s.lastUpstream = now
	return true
}

type envelope struct {
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *rpcError       `json:"error,omitempty"`
}
type rpcError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Status  int    `json:"http_status"`
}
type request struct {
	Method   string
	Path     string
	Query    url.Values
	Body     []byte
	Callback string `json:"host_callback_id"`
}
type response struct {
	StatusCode int
	Headers    http.Header
	Body       []byte
}

type route struct{ Method, Path, Description string }

var routes = []route{
	{"GET", management + "/options", "Read effective plugin settings"},
	{"GET", management + "/accounts", "List WorkBuddy accounts"},
	{"GET", management + "/models", "List models registered for a WorkBuddy account"},
	{"GET", management + "/credits", "Read WorkBuddy credit packages"},
	{"GET", management + "/grants", "Read recent WorkBuddy credit grants"},
	{"GET", management + "/usage", "Read aggregated WorkBuddy usage"},
	{"GET", management + "/today-usage", "Read today's WorkBuddy credit consumption"},
	{"GET", management + "/usage-history", "Read saved daily usage totals"},
	{"GET", management + "/organization", "Read WorkBuddy organization allowance and team usage"},
	{"GET", management + "/checkin-status", "Read today's WorkBuddy check-in status"},
	{"GET", management + "/growth", "Read WorkBuddy growth tasks and travel status"},
	{"POST", management + "/checkin", "Check in one WorkBuddy account"},
	{"POST", management + "/travel", "Advance one existing WorkBuddy pet journey"},
	{"POST", management + "/adopt", "Adopt a WorkBuddy pet"},
	{"POST", management + "/tasks", "Accept or claim a WorkBuddy task"},
	{"POST", management + "/task-sync", "Accept or claim eligible WorkBuddy tasks"},
	{"GET", management + "/catalog", "Read official WorkBuddy catalog and plan"},
	{"GET", management + "/probe", "Check a WorkBuddy login without calling a model"},
	{"POST", management + "/import", "Import authorized WorkBuddy credentials"},
	{"POST", management + "/export", "Export WorkBuddy credentials"},
	{"GET", management + "/settings", "Read activity settings and history"},
	{"POST", management + "/settings", "Save activity settings"},
	{"POST", management + "/settings/reset", "Reset activity settings and history"},
	{"POST", management + "/unfreeze", "Clear a restricted WorkBuddy account"},
}

func marshal(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

func (s *service) dispatch(method string, raw []byte) (out []byte) {
	defer func() {
		if panicValue := recover(); panicValue != nil {
			s.logf("panic in %s: %T", method, panicValue)
			out = marshal(envelope{Error: &rpcError{"internal_error", "插件内部错误", 500}})
		}
	}()
	ok := func(v any) []byte { return marshal(envelope{OK: true, Result: marshal(v)}) }
	switch method {
	case "plugin.register", "plugin.reconfigure":
		opts, err := parsePluginOptions(raw)
		s.configMu.Lock()
		if err != nil && method == "plugin.reconfigure" {
			s.configWarning = "配置更新失败，继续沿用上次配置。" + err.Error()
			s.configMu.Unlock()
			return marshal(envelope{Error: &rpcError{"invalid_config", err.Error(), 400}})
		}
		s.configWarning = ""
		if err != nil {
			s.configWarning = "启动时已对无效配置使用安全值，请在 Oh My CPA 中修正。" + err.Error()
		}
		s.options.Store(opts)
		s.configMu.Unlock()
		s.logf("%s: applied configuration, upstream interval %ds, history %d days", method, opts.UpstreamGapSeconds, opts.HistoryDays)
		s.startSchedule()
		return ok(map[string]any{
			"schema_version": 6,
			"metadata": map[string]any{
				"Name": displayName, "Version": version, "Author": "CLANNAD-Q",
				"GitHubRepository": "https://github.com/CLANNAD-Q/" + id,
				"Logo":             logoDataURL(),
				"ConfigFields":     opts.fields(),
			},
			"capabilities": map[string]bool{"management_api": true},
		})
	case "management.register":
		return ok(map[string]any{"routes": routes, "resources": []map[string]string{
			{"Path": resources + "ui", "Menu": displayName, "Description": "WorkBuddy 的账号、积分与活动管理"},
			{"Path": resources + "app.js"}, {"Path": resources + "style.css"},
			{"Path": resources + "mark.svg"}, {"Path": resources + "workbuddy.svg"},
		}})
	case "management.handle":
		var req request
		if json.Unmarshal(raw, &req) != nil {
			return marshal(envelope{Error: &rpcError{"invalid_request", "无效请求", 400}})
		}
		return ok(s.handle(req))
	case "plugin.quiesce":
		s.stopSchedule()
		return ok(struct{}{})
	default:
		return marshal(envelope{Error: &rpcError{"unknown_method", "不支持的方法", 404}})
	}
}

func logoDataURL() string {
	mark, _ := web.ReadFile("web/mark.svg")
	return "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString(mark)
}

func send(code int, content string, body []byte) response {
	return response{code, http.Header{"Content-Type": {content}, "Cache-Control": {"no-store"}, "X-Content-Type-Options": {"nosniff"}}, body}
}
func reply(code int, v any) response {
	return send(code, "application/json; charset=utf-8", marshal(v))
}
func failure(code int, message string) response {
	return reply(code, map[string]string{"error": message})
}

func (s *service) handle(r request) response {
	if r.Method == http.MethodGet {
		switch r.Path {
		case resources + "ui", resources + "app.js", resources + "style.css", resources + "mark.svg", resources + "workbuddy.svg":
			file := strings.TrimPrefix(r.Path, resources)
			if file == "ui" {
				file = "index.html"
			}
			mime := map[string]string{"index.html": "text/html", "app.js": "text/javascript", "style.css": "text/css", "mark.svg": "image/svg+xml", "workbuddy.svg": "image/svg+xml"}[file]
			body, err := web.ReadFile("web/" + file)
			if err != nil {
				return failure(500, "页面资源不存在")
			}
			out := send(200, mime+"; charset=utf-8", body)
			if file == "index.html" {
				out.Headers.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
			}
			return out
		}
	}
	for _, route := range routes {
		if r.Method != route.Method || r.Path != route.Path {
			continue
		}
		return s.manage(r)
	}
	return failure(404, "没有这个接口")
}

func readHost[T any](s *service, method string, args any) (v T, err error) {
	raw, err := s.host(method, args)
	if err == nil {
		err = json.Unmarshal(raw, &v)
	}
	return v, err
}

func (s *service) manage(r request) response {
	switch r.Path {
	case management + "/options":
		s.configMu.Lock()
		defer s.configMu.Unlock()
		return reply(200, map[string]any{
			"options": s.options.Load(), "debug": s.debugEnabled(), "warning": s.configWarning,
			"ledger_warning": s.ledgerWarning.Load(),
		})
	case management + "/import":
		return s.importPool(r.Body)
	case management + "/export":
		return s.exportPool(r.Body)
	case management + "/settings":
		return s.settings(r)
	case management + "/settings/reset":
		return s.resetState(r.Body)
	case management + "/unfreeze":
		return s.unfreeze(r)
	}
	if r.Path == management+"/accounts" {
		rows, err := s.accounts()
		if err != nil {
			return failure(502, "无法读取 CPA 账号列表")
		}
		return reply(200, map[string]any{"accounts": rows, "options": s.options.Load()})
	}
	// A page opened before a hot reload may still have automatic reads queued.
	if r.Query.Get("auto") == "1" {
		opts := s.options.Load()
		if (r.Path == management+"/credits" && !opts.AutoCredits) ||
			((r.Path == management+"/today-usage" || r.Path == management+"/usage") && !opts.AutoTodayUsage) {
			return reply(409, map[string]any{"error": "自动读取已关闭", "auto_disabled": true})
		}
	}
	var index string
	if r.Method == http.MethodPost {
		var input struct {
			Index string `json:"auth_index"`
		}
		if len(r.Body) > 16384 || json.Unmarshal(r.Body, &input) != nil {
			return failure(400, "请选择一个账号")
		}
		index = input.Index
	} else {
		index = r.Query.Get("auth_index")
	}
	if index == "" || len(index) > 128 {
		return failure(400, "请选择一个账号")
	}
	a, code, message := s.account(index)
	if code != 0 {
		return failure(code, message)
	}
	if r.Path == management+"/models" {
		return s.models(index)
	}
	if a.Disabled && !(isActivityPath(r.Path) && s.independentAccount(index)) {
		return failure(409, "账号已停用")
	}
	c, code, message := s.credential(index)
	if code != 0 {
		return failure(code, message)
	}
	if r.Path == management+"/usage-history" {
		return s.archivedUsage(c)
	}
	if expired(c, s.now()) {
		return failure(409, "本地登录已到期，请通过 CPA OAuth 检查续期状态")
	}
	switch r.Path {
	case management + "/credits":
		return s.credits(r.Callback, c, r.Query.Get("auto") == "1")
	case management + "/grants":
		return s.grants(r.Callback, c)
	case management + "/usage":
		return s.usageDetail(r.Callback, c, r.Query.Get("days"), r.Query.Get("detail"), r.Query.Get("end_day"), r.Query.Get("auto") == "1")
	case management + "/today-usage":
		return s.todayUsage(r.Callback, c)
	case management + "/organization":
		return s.organizationUsage(r.Callback, c)
	case management + "/checkin-status":
		return s.checkinStatus(r.Callback, c)
	case management + "/catalog":
		return s.catalog(r.Callback, c)
	case management + "/probe":
		return s.probe(r.Callback, c)
	}
	if r.Path == management+"/checkin" {
		if !c.supportsActivity("checkin") || a.Unavailable {
			return failure(409, "签到仅支持登录可用的个人账号")
		}
		return s.recordActivity(context.Background(), r.Callback, a, c, "checkin", r.Body, false)
	}
	if c.Site != siteCN || c.Enterprise != "" {
		return failure(409, "活动仅支持国内个人账号")
	}
	switch r.Path {
	case management + "/growth":
		return s.growth(r.Callback, c)
	case management + "/travel", management + "/adopt", management + "/tasks", management + "/task-sync":
		return s.recordActivity(context.Background(), r.Callback, a, c, r.Path[len(management)+1:], r.Body, false)
	}
	return failure(404, "没有这个接口")
}

func isActivityPath(path string) bool {
	switch path {
	case management + "/checkin-status", management + "/checkin",
		management + "/growth", management + "/travel",
		management + "/adopt", management + "/tasks", management + "/task-sync":
		return true
	default:
		return false
	}
}

// activityRestriction stops writes when restrictions cannot be verified too.
func (s *service) activityRestriction(c credential) *response {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	if err != nil {
		s.logf("cannot verify account restrictions: %v", err)
		r := failure(503, "账号限制记录无法读取，活动已暂停；请恢复状态文件后重试")
		return &r
	}
	if _, ok := state.Frozen[stateIdentity(c)]; ok {
		r := failure(409, "账号已被 WorkBuddy 限制，自动任务已停止；请在官方客户端确认后点「恢复」")
		return &r
	}
	return nil
}

// unfreeze clears restrictions: one account, a list, or everything.
func (s *service) unfreeze(r request) response {
	var in struct {
		Index   string   `json:"auth_index"`
		Indexes []string `json:"auth_indexes"`
		All     bool     `json:"all"`
	}
	if len(r.Body) > 16384 || json.Unmarshal(r.Body, &in) != nil {
		return failure(400, "请选择一个账号")
	}
	if in.Index != "" {
		in.Indexes = append(in.Indexes, in.Index)
	}
	if !in.All && len(in.Indexes) == 0 {
		return failure(400, "请选择一个账号")
	}
	if len(in.Indexes) > 100 {
		return failure(400, "单次最多恢复 100 个账号")
	}
	keys := map[string]bool{}
	for _, index := range in.Indexes {
		if index == "" || len(index) > 128 {
			return failure(400, "账号索引无效")
		}
		if _, code, message := s.account(index); code != 0 {
			return failure(code, message)
		}
		c, code, message := s.credential(index)
		if code != 0 {
			return failure(code, message)
		}
		keys[stateIdentity(c)] = true
	}
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	if err != nil {
		return failure(503, "活动记录无法读写")
	}
	removed := 0
	for key := range state.Frozen {
		if in.All || keys[key] {
			delete(state.Frozen, key)
			removed++
		}
	}
	if removed > 0 && s.saveLocked(state) != nil {
		return failure(503, "活动记录无法保存")
	}
	return reply(200, map[string]any{"unfrozen": removed})
}
