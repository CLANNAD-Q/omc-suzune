package main

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func lifecycle(t *testing.T, s *service, method, yaml string) json.RawMessage {
	t.Helper()
	raw := marshal(map[string]any{"schema_version": 9, "config_yaml": []byte(yaml)})
	var result envelope
	if err := json.Unmarshal(s.dispatch(method, raw), &result); err != nil || !result.OK {
		t.Fatalf("%s: %v, %+v", method, err, result.Error)
	}
	return result.Result
}

func TestPluginConfigRegistrationAndReload(t *testing.T) {
	t.Setenv("OMC_SUZUNE_DEBUG", "")
	s := fixture(t, siteCN, nil)
	defaults := pluginOptions{AutoCredits: true, AutoTodayUsage: true, UsageRefreshMinutes: 5,
		CreditCacheSeconds: 60, UpstreamGapSeconds: 1, HistoryDays: 180}
	if *s.options.Load() != defaults || s.debugEnabled() {
		t.Fatal("unexpected defaults")
	}
	raw := lifecycle(t, s, "plugin.register", `
enabled: true
priority: 1
store: {version: "1", extra: never-echo}
自动读取积分: false
自动读取今日用量: false
用量刷新间隔: 15
积分缓存时间: 0
上游请求间隔: 3
历史账本保留天数: 30
调试日志: true
`)
	var registration struct {
		Metadata struct{ ConfigFields []configField }
	}
	if json.Unmarshal(raw, &registration) != nil || len(registration.Metadata.ConfigFields) != 7 {
		t.Fatal("missing configuration metadata")
	}
	want := map[string]any{"自动读取积分": true, "自动读取今日用量": true, "用量刷新间隔": float64(5),
		"积分缓存时间": float64(60), "上游请求间隔": float64(1), "历史账本保留天数": float64(180), "调试日志": false}
	for _, f := range registration.Metadata.ConfigFields {
		kind := "integer"
		if _, ok := f.Default.(bool); ok {
			kind = "boolean"
		}
		if f.Description == "" || f.Type != kind || f.Default == nil || want[f.Name] != f.Default {
			t.Fatalf("incorrect field: %#v", f)
		}
		delete(want, f.Name)
	}
	if len(want) != 0 || !s.debugEnabled() || strings.Contains(string(raw), "never-echo") {
		t.Fatal("wrong config fields, debug flag or leaked host config")
	}
	response := invoke(s, "GET", "/accounts", "", "")
	var page struct{ Options pluginOptions }
	if err := json.Unmarshal(response.Body, &page); err != nil || page.Options != (pluginOptions{
		UsageRefreshMinutes: 15, UpstreamGapSeconds: 3, HistoryDays: 30,
	}) || strings.Contains(string(response.Body), "never-echo") || strings.Contains(string(response.Body), "debug") {
		t.Fatalf("bad dashboard options: %s", response.Body)
	}
	for _, path := range []string{"/credits", "/today-usage", "/usage"} {
		r := s.handle(request{Method: "GET", Path: management + path, Query: url.Values{"auth_index": {"wb1"}, "auto": {"1"}}})
		if r.StatusCode != 409 || !strings.Contains(string(r.Body), `"auto_disabled":true`) {
			t.Fatalf("automatic %s was not stopped", path)
		}
	}
	var waited time.Duration
	s.sleep = func(d time.Duration) { waited = d }
	s.lastUpstream = s.now()
	s.waitUpstreamLocked()
	if waited != 3*time.Second {
		t.Fatalf("wrong configured request gap: %s", waited)
	}
	lifecycle(t, s, "plugin.reconfigure", "enabled: true\n")
	if *s.options.Load() != defaults || s.debugEnabled() {
		t.Fatal("clearing options did not restore defaults")
	}
	t.Setenv("OMC_SUZUNE_DEBUG", "1")
	if !s.debugEnabled() {
		t.Fatal("debug environment switch ignored")
	}
}

func TestConfigRecoveryOnStartupAndEffectiveOptions(t *testing.T) {
	t.Setenv("OMC_SUZUNE_DEBUG", "1")
	s := fixture(t, siteCN, nil)
	lifecycle(t, s, "plugin.register", "自动读取今日用量: false\n积分缓存时间: 999999\n上游请求间隔: 3\n调试日志: never-echo")
	read := func() (pluginOptions, string) {
		r := invoke(s, "GET", "/options", "", "")
		var status struct {
			Options pluginOptions
			Warning string
			Debug   bool
		}
		if r.StatusCode != 200 || json.Unmarshal(r.Body, &status) != nil || !status.Debug || strings.Contains(string(r.Body), "never-echo") {
			t.Fatalf("invalid configuration status: %s", r.Body)
		}
		return status.Options, status.Warning
	}
	o, warning := read()
	if o.AutoTodayUsage || o.CreditCacheSeconds != 60 || o.UpstreamGapSeconds != 3 || !strings.Contains(warning, "积分缓存时间") || !strings.Contains(warning, "调试日志") {
		t.Fatalf("bad startup fallback: %+v %s", o, warning)
	}
	s.dispatch("plugin.reconfigure", marshal(map[string]any{"config_yaml": []byte("历史账本保留天数: 0")}))
	if current, warning := read(); current != o || !strings.Contains(warning, "沿用") {
		t.Fatalf("bad reload warning: %+v %s", current, warning)
	}
	lifecycle(t, s, "plugin.reconfigure", "历史账本保留天数: 12")
	if current, warning := read(); current.HistoryDays != 12 || warning != "" {
		t.Fatalf("did not recover: %+v %s", current, warning)
	}
	lifecycle(t, s, "plugin.register", "bad: [")
	if current, warning := read(); current.AutoCredits || current.AutoTodayUsage || current.HistoryDays != 365 || warning == "" {
		t.Fatalf("bad malformed YAML fallback: %+v %s", current, warning)
	}
}

func TestInvalidPluginConfigPreservesLastGoodSnapshot(t *testing.T) {
	s := newService(nil)
	lifecycle(t, s, "plugin.register", "自动读取今日用量: false\n上游请求间隔: 2\n")
	previous := s.options.Load()
	for _, bad := range []string{
		"上游请求间隔: 0", "上游请求间隔: 11", "用量刷新间隔: 1.5", "用量刷新间隔: 1441",
		"自动读取积分: 'false'", "积分缓存时间: -1", "积分缓存时间: 86401", "历史账本保留天数: 0",
		"历史账本保留天数: 366", "调试日志: []", "bad: [", "调试日志: true\n调试日志: false",
	} {
		payload := marshal(map[string]any{"config_yaml": []byte(bad)})
		reply := s.dispatch("plugin.reconfigure", payload)
		if !strings.Contains(string(reply), "invalid_config") || previous != s.options.Load() {
			t.Fatalf("invalid config changed active options: %s", bad)
		}
	}
	if _, err := parsePluginOptions([]byte(`{"config_yaml":"invalid!"}`)); err == nil {
		t.Fatal("invalid base64 accepted")
	}
}

func TestConfiguredTodayUsageCache(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0,"data":{"total":0,"data":[]}}`
	})
	start := s.now()
	lifecycle(t, s, "plugin.register", "用量刷新间隔: 10\n自动读取今日用量: false")
	for _, minutes := range []int{0, 6, 10} {
		s.now = func() time.Time { return start.Add(time.Duration(minutes) * time.Minute) }
		r := invoke(s, "GET", "/today-usage", "wb1", "")
		if r.StatusCode != 200 || (minutes < 10 && calls != 1) || (minutes == 10 && calls != 2) {
			t.Fatalf("manual read at minute %d: %d calls, %s", minutes, calls, r.Body)
		}
	}
	lifecycle(t, s, "plugin.reconfigure", "用量刷新间隔: 1")
	s.now = func() time.Time { return start.Add(11 * time.Minute) }
	if r := invoke(s, "GET", "/today-usage", "wb1", ""); r.StatusCode != 200 || calls != 3 {
		t.Fatalf("new interval not applied: %d calls, %s", calls, r.Body)
	}
}

func TestConfiguredLedgerWindowAndCleanup(t *testing.T) {
	s := fixture(t, siteCN, nil)
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	c := credential{UID: "unused", Site: siteCN}
	path := filepath.Join(s.statePath+".usage", stateIdentity(c)+".json")
	s.archiveUsage(c, []usageBucket{{Name: "2026-11-29", Requests: 1}, {Name: "2026-11-30", Requests: 2}, {Name: "2026-12-02", Requests: 3}})
	other := filepath.Join(s.statePath+".usage", "notes.json")
	if err := os.WriteFile(other, []byte(`{"other":{}}`), 0600); err != nil {
		t.Fatal(err)
	}
	lifecycle(t, s, "plugin.reconfigure", "历史账本保留天数: 2")
	t.Cleanup(s.stopSchedule)
	if r := s.archivedUsage(c); string(r.Body) != `{"days":[{"name":"2026-11-30","requests":2,"credits":0}]}` {
		t.Fatalf("unexpected two-day window: %s", r.Body)
	}
	s.scheduleTickSafely(context.Background())
	if days, err := readUsageLedger(path); err != nil || len(days) != 1 || days["2026-11-30"].Requests != 2 {
		t.Fatalf("inactive ledger was not pruned: %v %v", days, err)
	}
	if raw, err := os.ReadFile(other); err != nil || string(raw) != `{"other":{}}` {
		t.Fatal("unrelated file changed")
	}
	s.archiveUsage(c, []usageBucket{{Name: "2026-11-29", Requests: 4}, {Name: "2026-12-01", Requests: 5}})
	if days, err := readUsageLedger(path); err != nil || len(days) != 2 || days["2026-12-01"].Requests != 5 {
		t.Fatalf("unexpected saved days: %v %v", days, err)
	}
}

func TestLedgerRecoveryGraceAndWriteFailure(t *testing.T) {
	s := fixture(t, siteCN, nil)
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	c := credential{UID: "test", Site: siteCN}
	path := filepath.Join(s.statePath+".usage", stateIdentity(c)+".json")
	s.archiveUsage(c, []usageBucket{{Name: "2026-11-26", Requests: 2}, {Name: "2026-11-27", Requests: 3}})
	setDays := func(n int) {
		next := *s.options.Load()
		next.HistoryDays = n
		s.options.Store(&next)
	}
	setDays(1)
	backup := recoveryPath(path)
	if err := os.MkdirAll(backup, 0700); err != nil {
		t.Fatal(err)
	}
	s.pruneLedgers(context.Background())
	if days, err := readUsageLedger(path); err != nil || len(days) != 2 || !s.ledgerWarning.Load() {
		t.Fatalf("backup failure removed data: %v %v", days, err)
	}
	if err := os.Remove(backup); err != nil {
		t.Fatal(err)
	}
	s.pruneLedgers(context.Background())
	if days, err := readUsageLedger(path); err != nil || len(days) != 0 || s.ledgerWarning.Load() {
		t.Fatalf("retry failed: %v %v", days, err)
	}
	reopened := fixture(t, siteCN, nil)
	reopened.statePath = s.statePath
	if !strings.Contains(string(reopened.archivedUsage(c).Body), "2026-11-26") {
		t.Fatal("recovery requires waiting for a schedule tick")
	}
	reopened.archiveUsage(c, []usageBucket{{Name: "2026-11-27", Requests: 5}})
	if days, err := readUsageLedger(path); err != nil || len(days) != 2 || days["2026-11-27"].Requests != 5 {
		t.Fatalf("restore overwrote fresh reports: %v %v", days, err)
	}
	s.archiveUsage(c, []usageBucket{{Name: "2026-12-01", Requests: 1}})
	start := s.now()
	s.now = func() time.Time { return start.Add(7 * 24 * time.Hour) }
	setDays(180)
	s.pruneLedgers(context.Background())
	if days, err := readUsageLedger(path); err != nil || len(days) != 1 || days["2026-12-01"].Requests != 1 {
		t.Fatalf("recovered expired reports: %v %v", days, err)
	}
	if _, err := os.Stat(backup); !os.IsNotExist(err) {
		t.Fatal("expired recovery file remains")
	}
}
