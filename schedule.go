package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type scheduleOptions struct {
	Checkin       bool   `json:"auto_checkin"`
	Travel        bool   `json:"auto_travel"`
	Tasks         bool   `json:"auto_tasks"`
	CheckinAt     string `json:"checkin_at"`
	TasksAt       string `json:"tasks_at"`
	TravelMinutes int    `json:"travel_minutes"`
}

func defaults() scheduleOptions {
	return scheduleOptions{CheckinAt: "09:05", TasksAt: "09:10", TravelMinutes: 30}
}

type persistenceStatus struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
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
	if s.statePath == "" {
		return persistenceStatus{OK: true}
	}
	dir := filepath.Dir(s.statePath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return persistenceStatus{Error: "状态目录不可用"}
	}
	if !writableDir(dir) {
		return persistenceStatus{Error: "状态目录不可写"}
	}
	return persistenceStatus{OK: true}
}

type event struct {
	At      time.Time `json:"at"`
	Index   string    `json:"auth_index"`
	Kind    string    `json:"kind"`
	Outcome string    `json:"outcome"`
	Message string    `json:"message"`
	Auto    bool      `json:"auto"`
}
type savedState struct {
	Settings scheduleOptions   `json:"settings"`
	History  []event           `json:"history"`
	Slots    map[string]int64  `json:"slots"`
	Checked  map[string]string `json:"checked"`
}

func emptyState() savedState {
	return savedState{Settings: defaults(), History: []event{}, Slots: map[string]int64{}, Checked: map[string]string{}}
}
func (s *service) dataLocked() (savedState, error) {
	if s.statePath == "" {
		if s.memory.Slots == nil {
			s.memory = emptyState()
		}
		return s.memory, nil
	}
	out := emptyState()
	f, err := os.Open(s.statePath)
	if os.IsNotExist(err) {
		if mkErr := os.MkdirAll(filepath.Dir(s.statePath), 0o700); mkErr != nil {
			return out, fmt.Errorf("state directory unavailable: %w", mkErr)
		}
		return out, nil
	}
	if err != nil {
		return out, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 1<<20))
	if err != nil {
		return out, err
	}
	if err = json.Unmarshal(raw, &out); err != nil {
		return out, err
	}
	if !validSchedule(out.Settings) || out.Slots == nil || out.Checked == nil || out.History == nil {
		return out, fmt.Errorf("invalid activity state")
	}
	return out, nil
}
func (s *service) saveLocked(state savedState) error {
	if s.statePath == "" {
		s.memory = state
		return nil
	}
	data := marshal(state)
	if err := os.MkdirAll(filepath.Dir(s.statePath), 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(s.statePath), "."+id+"-state-*")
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
	if err = replaceFile(f.Name(), s.statePath); err != nil {
		return err
	}
	return os.Chmod(s.statePath, 0600)
}
func validSchedule(o scheduleOptions) bool {
	if _, err := time.Parse("15:04", o.CheckinAt); err != nil || len(o.CheckinAt) != 5 {
		return false
	}
	if _, err := time.Parse("15:04", o.TasksAt); err != nil || len(o.TasksAt) != 5 {
		return false
	}
	return o.TravelMinutes >= 5 && o.TravelMinutes <= 1440
}
func (s *service) settings(r request) response {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	state, err := s.dataLocked()
	if err != nil {
		return failure(503, "活动配置或记录无法读取，自动任务已暂停")
	}
	if r.Method == "POST" {
		var in scheduleOptions
		if len(r.Body) > 2048 || json.Unmarshal(r.Body, &in) != nil || !validSchedule(in) {
			return failure(400, "请输入 HH:MM 时间与 5–1440 分钟的旅行间隔")
		}
		state.Settings = in
		if s.saveLocked(state) != nil {
			return failure(503, "活动配置无法保存")
		}
	}
	return reply(200, map[string]any{"settings": state.Settings, "history": state.History, "persistence": s.persistence()})
}
func stateIdentity(c credential) string {
	sum := sha256.Sum256([]byte(identity(c)))
	return fmt.Sprintf("%x", sum[:12])
}
func (s *service) checkedToday(c credential, day string) bool {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	st, err := s.dataLocked()
	return err == nil && st.Checked[stateIdentity(c)] == day
}

func (s *service) recordActivity(cb string, a account, c credential, kind string, in []byte, auto bool) response {
	var r response
	switch kind {
	case "checkin":
		r = s.checkin(cb, c)
	case "travel":
		r = s.travel(cb, c)
	case "adopt":
		r = s.adopt(cb, c)
	case "tasks":
		r = s.taskAction(cb, c, in)
	case "task-sync":
		r = s.syncTasks(cb, c)
	default:
		return failure(404, "没有这个操作")
	}
	var out struct{ Outcome, Message, Error string }
	_ = json.Unmarshal(r.Body, &out)
	if out.Outcome == "" {
		out.Outcome = "failed"
		out.Message = out.Error
	}
	if out.Message == "" {
		out.Message = "操作未返回结果"
	}
	e := event{s.now().UTC(), a.Index, kind, out.Outcome, out.Message, auto}
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	if state, err := s.dataLocked(); err == nil {
		state.History = append([]event{e}, state.History...)
		state.History = state.History[:min(150, len(state.History))]
		if kind == "checkin" && (out.Outcome == "done" || out.Outcome == "claimed") {
			state.Checked[stateIdentity(c)] = s.now().In(beijing).Format("2006-01-02")
		}
		if s.saveLocked(state) == nil {
			return r
		}
	}
	r.Headers.Set("X-Suzune-History", "not-saved")
	return r
}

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
	s.stopLoop = func() { cancel(); <-done }
	go func() {
		defer close(done)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.scheduleTick(ctx)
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
func dueSlot(now time.Time, kind string, o scheduleOptions) int64 {
	now = now.In(beijing)
	if kind == "travel" {
		if !o.Travel {
			return 0
		}
		return now.Unix() / int64(o.TravelMinutes*60)
	}
	at := o.CheckinAt
	if kind == "checkin" && !o.Checkin || kind == "task-sync" && !o.Tasks {
		return 0
	}
	if kind == "task-sync" {
		at = o.TasksAt
	}
	if now.Format("15:04") < at {
		return 0
	}
	y, m, d := now.Date()
	return int64(y*10000 + int(m)*100 + d)
}
func (s *service) reserve(kind string, c credential) bool {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	st, err := s.dataLocked()
	if err != nil {
		return false
	}
	// Bound the state by expiring keys for credentials no longer used.
	key := kind + ":" + stateIdentity(c)
	slot := dueSlot(s.now(), kind, st.Settings)
	if slot == 0 || st.Slots[key] == slot {
		return false
	}
	// A single slot reservation survives restarts. Do not retry a failed write automatically.
	if len(st.Slots) >= 4096 {
		for k := range st.Slots {
			if k != key {
				delete(st.Slots, k)
				break
			}
		}
	}
	st.Slots[key] = slot
	return s.saveLocked(st) == nil
}
func (s *service) scheduleTick(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	s.dataMu.Lock()
	st, err := s.dataLocked()
	s.dataMu.Unlock()
	if err != nil || (!st.Settings.Checkin && !st.Settings.Travel && !st.Settings.Tasks) {
		return
	}
	rows, err := s.accounts()
	if err != nil {
		return
	}
	for _, a := range rows {
		if ctx.Err() != nil {
			return
		}
		if a.Disabled || a.Team || a.Site != siteCN {
			continue
		}
		c, code, _ := s.credential(a.Index)
		if code != 0 || c.Site != siteCN || c.Enterprise != "" || expired(c, s.now()) {
			continue
		}
		for _, kind := range []string{"checkin", "task-sync", "travel"} {
			if ctx.Err() != nil {
				return
			}
			if !s.reserve(kind, c) {
				continue
			}
			s.recordActivity("", a, c, kind, nil, true)
			select {
			case <-ctx.Done():
				return
			case <-time.After(3 * time.Second):
			}
		}
	}
}
