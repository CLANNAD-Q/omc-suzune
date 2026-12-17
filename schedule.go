package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type scheduleOptions struct {
	Checkin              bool   `json:"auto_checkin"`
	CheckinIntl          bool   `json:"auto_checkin_intl"`
	CheckinByAccount     bool   `json:"checkin_by_account,omitempty"`
	Travel               bool   `json:"auto_travel"`
	Tasks                bool   `json:"auto_tasks"`
	CheckinAt            string `json:"checkin_at"`
	CheckinRandomMinutes int    `json:"checkin_random_minutes"`
	TasksAt              string `json:"tasks_at"`
	TravelMinutes        int    `json:"travel_minutes"`
}

type scheduleWire struct {
	scheduleOptions
	CheckinAccounts     map[string]bool `json:"checkin_accounts,omitempty"`
	ClaimAccounts       map[string]bool `json:"claim_accounts,omitempty"`
	IndependentAccounts map[string]bool `json:"independent_accounts,omitempty"`
}

func defaults() scheduleOptions {
	return scheduleOptions{CheckinAt: "09:05", CheckinRandomMinutes: 5, TasksAt: "09:10", TravelMinutes: 30}
}

func (st savedState) selectedForCheckin(index string) bool {
	return index != "" && (st.CheckinAccounts[index] || !st.Settings.CheckinByAccount && st.Independent[index])
}

func anySelected(accounts map[string]bool) bool {
	for _, on := range accounts {
		if on {
			return true
		}
	}
	return false
}

func (st savedState) anyCheckinEnabled() bool {
	return anySelected(st.CheckinAccounts) || !st.Settings.CheckinByAccount &&
		(st.Settings.Checkin || st.Settings.CheckinIntl || anySelected(st.Independent))
}

// Only an explicit selection for this activity may include a disabled account.
// Legacy global plans apply to enabled accounts until the next plan save.
func (st savedState) enabledFor(kind string, c credential, a account) bool {
	if a.Unavailable || !c.supportsActivity(kind) {
		return false
	}
	enabled := !a.Disabled && !c.Disabled
	switch kind {
	case "checkin":
		return st.selectedForCheckin(a.Index) || enabled && !st.Settings.CheckinByAccount && st.Settings.checkinEnabled(c.Site)
	case "task-sync":
		return st.ClaimAccounts[a.Index] || enabled && st.Settings.Tasks
	case "travel":
		return enabled && st.Settings.Travel
	default:
		return false
	}
}

func (o scheduleOptions) checkinEnabled(site string) bool {
	return site == siteCN && o.Checkin || site == siteIntl && o.CheckinIntl
}

type persistenceStatus struct {
	OK        bool   `json:"ok"`
	Error     string `json:"error,omitempty"`
	Recovered string `json:"recovered,omitempty"`
}

func writableDir(dir string) bool {
	f, err := os.CreateTemp(dir, "."+id+"-probe-*")
	if err != nil {
		return false
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true
}

// resolveStatePath keeps the legacy plugins/ location when it already exists,
// otherwise uses the platform user config directory. OMC_SUZUNE_STATE_PATH
// provides an explicit absolute path for containers and managed deployments.
func resolveStatePath() string {
	if path := strings.TrimSpace(os.Getenv("OMC_SUZUNE_STATE_PATH")); path != "" {
		if abs, err := filepath.Abs(path); err == nil {
			_ = os.MkdirAll(filepath.Dir(abs), 0o700)
			return abs
		}
		_ = os.MkdirAll(filepath.Dir(path), 0o700)
		return path
	}
	legacy := filepath.Join("plugins", id+"-state.json")
	if abs, err := filepath.Abs(legacy); err == nil {
		if _, err := os.Stat(abs); err == nil {
			return abs
		}
	}
	if dir, err := os.UserConfigDir(); err == nil {
		candidate := filepath.Join(dir, id, "state.json")
		if err := os.MkdirAll(filepath.Dir(candidate), 0o700); err == nil && writableDir(filepath.Dir(candidate)) {
			return candidate
		}
	}
	if abs, err := filepath.Abs(legacy); err == nil {
		_ = os.MkdirAll(filepath.Dir(abs), 0o700)
		return abs
	}
	return legacy
}

func (s *service) persistence() persistenceStatus {
	status := persistenceStatus{OK: true, Recovered: s.recovered}
	if s.statePath == "" {
		return status
	}
	dir := filepath.Dir(s.statePath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		status.OK, status.Error = false, "状态目录不可用"
		return status
	}
	if !writableDir(dir) {
		status.OK, status.Error = false, "状态目录不可写"
	}
	return status
}

// frozenAccounts returns the restricted accounts keyed by stateIdentity.
func (s *service) frozenAccounts() map[string]frozenEntry {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	if err != nil {
		return nil
	}
	return state.Frozen
}

// freezeAccount persists an upstream restriction. Only unfreeze clears it.
func (s *service) freezeAccount(c credential, code, message string) {
	if code == "" {
		code = "http-403"
	}
	key := stateIdentity(c)
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	if err != nil {
		s.logf("cannot persist account restriction: %v", err)
		return
	}
	if _, exists := state.Frozen[key]; exists {
		return
	}
	if state.Frozen == nil {
		state.Frozen = map[string]frozenEntry{}
	}
	state.Frozen[key] = frozenEntry{At: s.now().UTC(), Code: code, Message: strings.TrimSpace(message)}
	if err := s.saveLocked(state); err != nil {
		s.logf("cannot save the frozen state: %v", err)
		return
	}
	s.logf("account %s frozen by upstream", key)
}

type event struct {
	At      time.Time `json:"at"`
	Index   string    `json:"auth_index"`
	Kind    string    `json:"kind"`
	Outcome string    `json:"outcome"`
	Message string    `json:"message"`
	Auto    bool      `json:"auto"`
}

// frozenEntry records an account that upstream risk control has restricted.
// Only an explicit unfreeze clears it.
type frozenEntry struct {
	At      time.Time `json:"at"`
	Code    string    `json:"code,omitempty"`
	Message string    `json:"message,omitempty"`
}

type savedState struct {
	Settings        scheduleOptions        `json:"settings"`
	CheckinAccounts map[string]bool        `json:"checkin_accounts,omitempty"`
	ClaimAccounts   map[string]bool        `json:"claim_accounts,omitempty"`
	Independent     map[string]bool        `json:"independent_accounts,omitempty"`
	RandomSeed      string                 `json:"random_seed,omitempty"`
	History         []event                `json:"history"`
	Slots           map[string]int64       `json:"slots"`
	Checked         map[string]string      `json:"checked"`
	Checkin         dailyCheckin           `json:"checkin"`
	Frozen          map[string]frozenEntry `json:"frozen,omitempty"`
}

type dailyCheckin struct {
	Day       int64           `json:"day"`
	Attempted map[string]bool `json:"attempted,omitempty"`
	Paused    bool            `json:"paused,omitempty"`
}

func emptyState() savedState {
	return savedState{Settings: defaults(), History: []event{}, Slots: map[string]int64{}, Checked: map[string]string{}, Frozen: map[string]frozenEntry{}}
}

// cloneState keeps the in-memory cache isolated from callers that mutate a
// loaded state before saving it again.
func cloneState(in savedState) savedState {
	out := in
	out.CheckinAccounts = maps.Clone(in.CheckinAccounts)
	out.ClaimAccounts = maps.Clone(in.ClaimAccounts)
	out.Independent = maps.Clone(in.Independent)
	out.Checkin.Attempted = maps.Clone(in.Checkin.Attempted)
	if in.History == nil {
		out.History = nil
	} else {
		out.History = append(make([]event, 0, len(in.History)), in.History...)
	}
	if in.Slots == nil {
		out.Slots = nil
	} else {
		out.Slots = make(map[string]int64, len(in.Slots))
		for k, v := range in.Slots {
			out.Slots[k] = v
		}
	}
	if in.Checked == nil {
		out.Checked = nil
	} else {
		out.Checked = make(map[string]string, len(in.Checked))
		for k, v := range in.Checked {
			out.Checked[k] = v
		}
	}
	if in.Frozen == nil {
		out.Frozen = nil
	} else {
		out.Frozen = make(map[string]frozenEntry, len(in.Frozen))
		for k, v := range in.Frozen {
			out.Frozen[k] = v
		}
	}
	return out
}

func stampOf(info os.FileInfo) string {
	return fmt.Sprintf("%d-%d", info.ModTime().UnixNano(), info.Size())
}

// recoverStateLocked moves an unreadable state file aside and rebuilds a fresh
// one, so a corrupted or truncated write cannot disable the plugin forever.
func (s *service) recoverStateLocked(reason error) (savedState, error) {
	state := emptyState()
	state.Checkin = dailyCheckin{Day: beijingDay(s.now()), Paused: true}
	if s.cache != nil {
		state.Frozen = cloneState(*s.cache).Frozen
	}
	state, err := s.withFrozenLocked(state)
	if err != nil {
		return state, err
	}
	backup := s.statePath + ".corrupt-" + s.now().UTC().Format("20060102-150405")
	if err := replaceFile(s.statePath, backup); err != nil {
		s.logf("state unreadable and cannot be moved aside: %v", reason)
		return emptyState(), reason
	}
	s.recovered = filepath.Base(backup)
	s.logf("state reset; previous file kept as %s: %v", s.recovered, reason)
	if err := s.saveLocked(state); err != nil {
		return state, err
	}
	return state, nil
}

func (s *service) dataLocked() (savedState, error) {
	if s.statePath == "" {
		if s.cache == nil {
			state := emptyState()
			s.cache = &state
		}
		return cloneState(*s.cache), nil
	}
	info, err := os.Stat(s.statePath)
	if os.IsNotExist(err) {
		if mkErr := os.MkdirAll(filepath.Dir(s.statePath), 0o700); mkErr != nil {
			return emptyState(), fmt.Errorf("state directory unavailable: %w", mkErr)
		}
		return s.withFrozenLocked(emptyState())
	}
	if err != nil {
		return emptyState(), err
	}
	if stamp := stampOf(info); s.cache != nil && s.stamp == stamp {
		return s.withFrozenLocked(cloneState(*s.cache))
	}
	out := emptyState()
	f, err := os.Open(s.statePath)
	if err != nil {
		return out, err
	}
	const maxStateBytes = 16 << 20
	raw, err := io.ReadAll(io.LimitReader(f, maxStateBytes+1))
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return out, err
	}
	if len(raw) > maxStateBytes {
		return out, fmt.Errorf("state file exceeds %d bytes", maxStateBytes)
	}
	// The handle must be closed before recovery: Windows cannot rename an open file.
	if err = json.Unmarshal(raw, &out); err != nil {
		return s.recoverStateLocked(err)
	}
	// History, slots and the schedule are repaired in place; only an
	// unparsable file is treated as unrecoverable.
	if out.History == nil {
		out.History = []event{}
	}
	if out.Slots == nil {
		out.Slots = map[string]int64{}
	}
	if out.Checked == nil {
		out.Checked = map[string]string{}
	}
	if out.Frozen == nil {
		out.Frozen = map[string]frozenEntry{}
	}
	if !validSchedule(out.Settings) || !validSelectedAccounts(out.CheckinAccounts) || !validSelectedAccounts(out.ClaimAccounts) || !validSelectedAccounts(out.Independent) {
		s.logf("stored schedule is invalid; using defaults")
		out.Settings = defaults()
		out.CheckinAccounts, out.ClaimAccounts, out.Independent = nil, nil, nil
	}
	out, err = s.withFrozenLocked(out)
	if err != nil {
		return out, err
	}
	s.cache, s.stamp = &out, stampOf(info)
	return cloneState(out), nil
}
func (s *service) saveLocked(state savedState) error {
	if s.statePath == "" {
		saved := cloneState(state)
		s.cache = &saved
		return nil
	}
	// Persist restrictions first. The independent file is authoritative even if
	// the following activity-state write fails or the process stops between them.
	if state.Frozen == nil {
		state.Frozen = map[string]frozenEntry{}
	}
	if err := writeStateFile(s.statePath+".frozen", marshal(state.Frozen)); err != nil {
		return err
	}
	if err := writeStateFile(s.statePath, marshal(state)); err != nil {
		return err
	}
	saved := cloneState(state)
	s.cache, s.stamp = &saved, ""
	if info, statErr := os.Stat(s.statePath); statErr == nil {
		s.stamp = stampOf(info)
	} else {
		s.cache = nil
	}
	return nil
}

// withFrozenLocked migrates legacy restrictions once and keeps them separate
// from disposable schedules/history. An unreadable restriction file is an error,
// never permission to silently unfreeze accounts.
func (s *service) withFrozenLocked(state savedState) (savedState, error) {
	path := s.statePath + ".frozen"
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		if state.Frozen == nil {
			state.Frozen = map[string]frozenEntry{}
		}
		return state, writeStateFile(path, marshal(state.Frozen))
	}
	if err != nil {
		return state, err
	}
	var frozen map[string]frozenEntry
	if err := json.Unmarshal(raw, &frozen); err != nil {
		return state, fmt.Errorf("frozen state unreadable: %w", err)
	}
	if frozen == nil {
		return state, fmt.Errorf("frozen state must be an object")
	}
	state.Frozen = frozen
	return state, nil
}

func writeStateFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), "."+id+"-state-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(0600); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = replaceFile(f.Name(), path); err != nil {
		return err
	}
	return os.Chmod(path, 0600)
}
func cleanSelectedAccounts(in map[string]bool) map[string]bool {
	var cleaned map[string]bool
	for k, on := range in {
		if !on {
			continue
		}
		if cleaned == nil {
			cleaned = map[string]bool{}
		}
		cleaned[k] = true
	}
	return cleaned
}

func validSchedule(o scheduleOptions) bool {
	if _, err := time.Parse("15:04", o.CheckinAt); err != nil || len(o.CheckinAt) != 5 {
		return false
	}
	if _, err := time.Parse("15:04", o.TasksAt); err != nil || len(o.TasksAt) != 5 {
		return false
	}
	if o.CheckinRandomMinutes < 0 || o.CheckinRandomMinutes > 180 {
		return false
	}
	return o.TravelMinutes >= 5 && o.TravelMinutes <= 1440
}

func validSelectedAccounts(in map[string]bool) bool {
	if len(in) > 500 {
		return false
	}
	for k := range in {
		if k == "" || len(k) > 128 {
			return false
		}
	}
	return true
}

func (s *service) selectedForCheckin(index string) bool {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	return err == nil && state.selectedForCheckin(index)
}

func newRandomSeed() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return ""
	}
	return fmt.Sprintf("%x", buf[:])
}

func (s *service) settings(r request) response {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	if err != nil {
		return failure(503, "活动配置或记录无法读取，自动任务已暂停")
	}
	if r.Method == "POST" {
		var in scheduleWire
		if len(r.Body) > 65536 || json.Unmarshal(r.Body, &in) != nil || !validSchedule(in.scheduleOptions) {
			return failure(400, "请输入 HH:MM 时间与合法的间隔配置")
		}
		if !validSelectedAccounts(in.CheckinAccounts) || !validSelectedAccounts(in.ClaimAccounts) || !validSelectedAccounts(in.IndependentAccounts) {
			return failure(400, "账号选择无效，每项活动最多可选 500 个账号")
		}
		state.Settings = in.scheduleOptions
		state.CheckinAccounts = cleanSelectedAccounts(in.CheckinAccounts)
		state.ClaimAccounts = cleanSelectedAccounts(in.ClaimAccounts)
		if in.ClaimAccounts != nil || in.CheckinByAccount {
			state.Settings.Tasks = false
		}
		state.Independent = nil
		if in.CheckinByAccount {
			state.Settings.Checkin = false
			state.Settings.CheckinIntl = false
		} else {
			state.Independent = cleanSelectedAccounts(in.IndependentAccounts)
		}
		if state.Settings.CheckinRandomMinutes > 0 && state.RandomSeed == "" {
			state.RandomSeed = newRandomSeed()
		}
		if s.saveLocked(state) != nil {
			return failure(503, "活动配置无法保存")
		}
	}
	return s.settingsReply(state)
}

func (s *service) settingsReply(state savedState) response {
	today := beijingDay(s.now())
	paused := state.Checkin.Day > today || state.Checkin.Day == today && state.Checkin.Paused
	return reply(200, map[string]any{
		"settings":       scheduleWire{scheduleOptions: state.Settings, CheckinAccounts: state.CheckinAccounts, ClaimAccounts: state.ClaimAccounts, IndependentAccounts: state.Independent},
		"history":        state.History,
		"persistence":    s.persistence(),
		"checkin_paused": paused,
	})
}

// resetState clears the schedule and activity history while retaining safeguards.
func (s *service) resetState(body []byte) response {
	var req struct{ Confirm bool }
	if len(body) > 256 || json.Unmarshal(body, &req) != nil || !req.Confirm {
		return failure(400, "需要明确确认清空记录")
	}
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	previous, err := s.dataLocked()
	if err != nil {
		return failure(503, "活动记录无法读取，未清空记录")
	}
	state := emptyState()
	state.Frozen = previous.Frozen
	state.Checkin = previous.Checkin
	state.Checked = previous.Checked
	today := beijingDay(s.now())
	for k, v := range previous.Slots {
		if strings.HasPrefix(k, "hold:checkin:") && v != 0 && beijingDay(time.Unix(v, 0).Add(-5*time.Minute)) == today {
			state.Slots[k] = v
		}
	}
	if err := s.saveLocked(state); err != nil {
		return failure(503, "活动记录无法保存")
	}
	s.recovered = ""
	s.mu.Lock()
	s.lastTravel = map[string]time.Time{}
	s.mu.Unlock()
	return s.settingsReply(state)
}
func stateIdentity(c credential) string {
	sum := sha256.Sum256([]byte(identity(c)))
	return fmt.Sprintf("%x", sum[:12])
}

// beginCheckin persists the attempt before any upstream request. A restart or
// clearing activity history cannot turn an uncertain result into another try.
func (s *service) beginCheckin(c credential, now time.Time) *response {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	st, err := s.dataLocked()
	if err != nil {
		r := failure(503, "无法读取签到记录，签到已暂停")
		return &r
	}
	key, day := stateIdentity(c), beijingDay(now)
	if st.Checked[key] == now.In(beijing).Format("2006-01-02") {
		r := outcome("done", "今天已签到（北京时间）")
		return &r
	}
	if st.Checkin.Day > day || st.Checkin.Day == day && st.Checkin.Paused {
		r := outcome("skipped", "签到已暂停，请在 WorkBuddy 官方客户端确认")
		return &r
	}
	if st.checkinAttempted(key, day) {
		r := outcome("skipped", "今天已尝试签到，请在 WorkBuddy 官方客户端确认结果")
		return &r
	}
	if st.Checkin.Day != day {
		st.Checkin = dailyCheckin{Day: day}
	}
	if st.Checkin.Attempted == nil {
		st.Checkin.Attempted = map[string]bool{}
	}
	st.Checkin.Attempted[key] = true
	if s.saveLocked(st) != nil {
		r := failure(503, "无法保存签到记录，签到已暂停")
		return &r
	}
	return nil
}

func (st savedState) checkinAttempted(key string, day int64) bool {
	// Older versions replaced a pending reservation with a five-minute hold.
	// Honor today's hold even if it expired before this upgrade.
	until := st.Slots["hold:checkin:"+key]
	return st.Checkin.Day == day && st.Checkin.Attempted[key] ||
		until != 0 && beijingDay(time.Unix(until, 0).Add(-5*time.Minute)) == day
}

func (s *service) recordActivity(ctx context.Context, cb string, a account, c credential, kind string, in []byte, auto bool) response {
	if !c.supportsActivity(kind) {
		return failure(409, "该账号不支持此活动")
	}
	if ctx.Err() != nil {
		if auto {
			s.releaseSlot(kind, c)
		}
		return outcome("skipped", "自动任务已停止")
	}
	unlock, ok := s.lockAction(identity(c))
	if !ok {
		if auto {
			s.releaseSlot(kind, c)
			s.logf("scheduled %s skipped: account is busy", kind)
		}
		return failure(409, "该账号正在执行操作")
	}
	defer unlock()
	if kind == "checkin" {
		s.checkinMu.Lock()
		defer s.checkinMu.Unlock()
	}

	if blocked := s.activityRestriction(c); blocked != nil {
		if auto {
			s.releaseSlot(kind, c)
		}
		return *blocked
	}
	var r response
	started := s.now()
	switch kind {
	case "checkin":
		r = s.checkin(ctx, cb, a.Index, c, started, auto)
	case "travel":
		r = s.travel(ctx, cb, c)
	case "adopt":
		r = s.adopt(ctx, cb, c)
	case "tasks":
		r = s.taskAction(ctx, cb, c, in)
	case "task-sync":
		if auto {
			r = s.claimRewards(ctx, cb, a.Index, c, started)
		} else {
			r = s.syncTasks(ctx, cb, c, in)
		}
	default:
		return failure(404, "没有这个操作")
	}
	var out struct {
		Outcome    string
		Message    string
		Error      string
		RetryAfter string `json:"retry_after"`
	}
	_ = json.Unmarshal(r.Body, &out)
	if ctx.Err() != nil && out.Outcome == "skipped" {
		if auto && kind != "checkin" {
			s.releaseSlot(kind, c)
		}
		return r
	}
	if out.Outcome == "" {
		out.Outcome = "failed"
		out.Message = out.Error
	}
	if out.Message == "" {
		out.Message = "操作未返回结果"
	}
	// Travel may skip repeatedly. Keep the outcome of each daily run visible.
	quiet := auto && out.Outcome == "skipped" && kind == "travel"
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	if err != nil {
		s.logf("activity state unavailable for %s: %v", kind, err)
		r.Headers.Set("X-Suzune-History", "not-saved")
		return r
	}
	changed := false
	if kind == "checkin" && r.StatusCode == 429 {
		state.Checkin.Paused = true
		changed = true
	}
	if kind == "travel" && out.RetryAfter == "day" {
		state.Slots["travel-limit:"+stateIdentity(c)] = beijingDay(s.now())
		changed = true
	}
	if !quiet {
		e := event{s.now().UTC(), a.Index, kind, out.Outcome, out.Message, auto}
		if auto && kind == "task-sync" {
			e.Kind = "task-claim"
		}
		state.History = append([]event{e}, state.History...)
		state.History = state.History[:min(150, len(state.History))]
		changed = true
	}
	if kind == "checkin" && (out.Outcome == "done" || out.Outcome == "claimed") {
		state.Checked[stateIdentity(c)] = started.In(beijing).Format("2006-01-02")
		changed = true
	}
	if !changed {
		return r
	}
	if s.saveLocked(state) == nil {
		return r
	}
	s.logf("activity history not saved for %s", kind)
	r.Headers.Set("X-Suzune-History", "not-saved")
	return r
}

// shutdownGrace bounds how long a tick may finish before the host is allowed to
// unload the library.
const shutdownGrace = 10 * time.Second

func (s *service) startSchedule() {
	if s.statePath == "" {
		return
	}
	s.lifeMu.Lock()
	defer s.lifeMu.Unlock()
	if s.stopLoop != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	s.stopLoop = func() {
		cancel()
		select {
		case <-done:
		case <-time.After(shutdownGrace):
			s.logf("schedule loop still running after %s", shutdownGrace)
		}
	}
	go func() {
		defer close(done)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.scheduleTickSafely(ctx)
			}
		}
	}()
}
func (s *service) stopSchedule() {
	s.lifeMu.Lock()
	defer s.lifeMu.Unlock()
	if s.stopLoop != nil {
		s.stopLoop()
		s.stopLoop = nil
	}
}

// beijingDay is the calendar day used for daily reservations and retry markers.
func beijingDay(t time.Time) int64 {
	y, m, d := t.In(beijing).Date()
	return int64(y*10000 + int(m)*100 + d)
}

func dueSlot(now time.Time, kind string, o scheduleOptions) int64 {
	now = now.In(beijing)
	var at string
	switch kind {
	case "travel":
		if !o.Travel {
			return 0
		}
		return now.Unix() / int64(o.TravelMinutes*60)
	case "checkin":
		if !o.Checkin && !o.CheckinIntl {
			return 0
		}
		at = o.CheckinAt
	case "task-sync":
		if !o.Tasks {
			return 0
		}
		at = o.TasksAt
	default:
		return 0
	}
	if now.Format("15:04") < at {
		return 0
	}
	return beijingDay(now)
}

func parseHHMMMinutes(hhmm string) (int, bool) {
	parsed, err := time.Parse("15:04", hhmm)
	if err != nil || len(hhmm) != 5 {
		return 0, false
	}
	return parsed.Hour()*60 + parsed.Minute(), true
}

func accountTargetTime(now time.Time, kind string, st savedState, c credential) (time.Time, bool) {
	nowBJT := now.In(beijing)
	var base string
	var jitterMinutes int
	switch kind {
	case "checkin":
		base = st.Settings.CheckinAt
		jitterMinutes = st.Settings.CheckinRandomMinutes
	case "task-sync":
		base = st.Settings.TasksAt
	default:
		return time.Time{}, false
	}
	baseMin, ok := parseHHMMMinutes(base)
	if !ok {
		return time.Time{}, false
	}
	y, m, d := nowBJT.Date()
	dayStart := time.Date(y, m, d, 0, 0, 0, 0, beijing)
	baseSec := baseMin * 60
	offsetSec := 0
	if jitterMinutes > 0 {
		// Clamp within the same Beijing day (by 23:58:59) so random jitter never spills past midnight.
		const latestSec = 23*3600 + 58*60 + 59
		spanSec := min(jitterMinutes*60, latestSec-baseSec)
		if spanSec > 0 {
			seed := st.RandomSeed
			if seed == "" {
				seed = "default"
			}
			sum := sha256.Sum256([]byte(fmt.Sprintf("%s:%d:%s:%s", seed, beijingDay(nowBJT), kind, stateIdentity(c))))
			offsetSec = int(binary.BigEndian.Uint64(sum[:8]) % uint64(spanSec+1))
		}
	}
	return dayStart.Add(time.Duration(baseSec+offsetSec) * time.Second), true
}

func accountDueSlot(now time.Time, kind string, st savedState, c credential) int64 {
	if kind == "travel" {
		return dueSlot(now, kind, st.Settings)
	}
	target, ok := accountTargetTime(now, kind, st, c)
	if !ok || now.In(beijing).Before(target) {
		return 0
	}
	return beijingDay(now)
}

func activeSlot(key string, value int64, now time.Time, st savedState) bool {
	if strings.HasPrefix(key, "travel-limit:") {
		return value == beijingDay(now)
	}
	if strings.HasPrefix(key, "hold:checkin:") {
		return value != 0 && beijingDay(time.Unix(value, 0).Add(-5*time.Minute)) == beijingDay(now)
	}
	slotKind, _, _ := strings.Cut(key, ":")
	if slotKind == "checkin" || slotKind == "task-sync" {
		// A time or selection change must not allow a second run today.
		return value == beijingDay(now)
	}
	slot := dueSlot(now, slotKind, st.Settings)
	return slot != 0 && value == slot
}

func (s *service) reserve(kind string, c credential) bool {
	return s.reserveFor(kind, c, "")
}

func (s *service) reserveFor(kind string, c credential, index string) bool {
	return s.reserveAccount(kind, c, account{Index: index})
}

func (s *service) reserveAccount(kind string, c credential, a account) bool {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	st, err := s.dataLocked()
	if err != nil {
		return false
	}
	if !st.enabledFor(kind, c, a) {
		return false
	}
	idKey := stateIdentity(c)
	if _, frozen := st.Frozen[idKey]; frozen {
		return false
	}
	key := kind + ":" + idKey
	slot := accountDueSlot(s.now(), kind, st, c)
	if slot == 0 || st.Slots[key] == slot {
		return false
	}
	if kind == "checkin" && (st.Checkin.Day > slot || st.Checkin.Day == slot && st.Checkin.Paused || st.checkinAttempted(idKey, slot)) {
		return false
	}
	// A single slot reservation survives restarts; a failed write is not retried.
	// Bound the state by dropping reservations that no longer suppress a run:
	// a stored slot that is not active for its kind is inert.
	if len(st.Slots) >= 4096 {
		now := s.now()
		for k, v := range st.Slots {
			if k == key {
				continue
			}
			if !activeSlot(k, v, now, st) {
				delete(st.Slots, k)
			}
		}
	}
	st.Slots[key] = slot
	return s.saveLocked(st) == nil
}

// scheduleTickSafely keeps a panic inside one tick from tearing down the host
// process: the ticker runs outside dispatch(), which is the only other recover.
func (s *service) scheduleTickSafely(ctx context.Context) {
	defer func() {
		if value := recover(); value != nil {
			s.logf("panic in scheduled tick: %T", value)
		}
	}()
	s.pruneLedgers(ctx)
	s.scheduleTick(ctx)
}

func (s *service) isBusy(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.busy[key]
}

// releaseSlot drops the reservation a scheduled run made for the current slot,
// so a run that never executed is retried in the same slot.
func (s *service) releaseSlot(kind string, c credential) {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	if err != nil {
		return
	}
	key := kind + ":" + stateIdentity(c)
	slot := accountDueSlot(s.now(), kind, state, c)
	if slot == 0 || state.Slots[key] != slot {
		return
	}
	delete(state.Slots, key)
	if s.saveLocked(state) != nil {
		s.logf("cannot release the %s slot", kind)
	}
}

func (s *service) liveScheduledAccount(index string) (account, credential, bool) {
	a, code, _ := s.account(index)
	if code != 0 || a.Unavailable {
		return account{}, credential{}, false
	}
	c, code, _ := s.credential(index)
	if code != 0 || !c.usable() || !c.supportsActivity("checkin") || expired(c, s.now()) {
		return account{}, credential{}, false
	}
	return a, c, true
}

func (s *service) scheduleTick(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	s.dataMu.Lock()
	st, err := s.dataLocked()
	s.dataMu.Unlock()
	if err != nil {
		s.logf("scheduled tick skipped: %v", err)
		return
	}
	if !st.anyCheckinEnabled() && !st.Settings.Travel && !st.Settings.Tasks && !anySelected(st.ClaimAccounts) {
		return
	}
	rows, err := s.poolRows()
	if err != nil {
		s.logf("scheduled tick cannot list accounts: %v", err)
		return
	}
	// Travel stops for the rest of the Beijing day once the upstream reports the
	// daily limit; the marker is written by recordActivity.
	day := beijingDay(s.now())
	limited := map[string]struct{}{}
	for key, slot := range st.Slots {
		if id, ok := strings.CutPrefix(key, "travel-limit:"); ok && slot == day {
			limited[id] = struct{}{}
		}
	}
	for _, row := range rows {
		if ctx.Err() != nil {
			return
		}
		for _, kind := range []string{"checkin", "task-sync", "travel"} {
			if ctx.Err() != nil {
				return
			}
			if !st.enabledFor(kind, row.credential, row.account) {
				continue
			}
			slot := accountDueSlot(s.now(), kind, st, row.credential)
			if slot == 0 || st.Slots[kind+":"+stateIdentity(row.credential)] == slot {
				continue
			}
			a, c, ok := s.liveScheduledAccount(row.Index)
			if !ok || identity(c) != identity(row.credential) {
				break
			}
			if s.isBusy(identity(c)) {
				s.logf("scheduled tick skips a busy account")
				break
			}
			if kind == "travel" {
				if _, skip := limited[stateIdentity(c)]; skip {
					continue
				}
			}
			if !s.reserveAccount(kind, c, a) {
				continue
			}
			s.recordActivity(ctx, "", a, c, kind, nil, true)
			if ctx.Err() != nil {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(3 * time.Second):
			}
		}
	}
}
