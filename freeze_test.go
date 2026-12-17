package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestUpstreamCallsArePacedGlobally(t *testing.T) {
	s := newService(nil)
	var waits []time.Duration
	s.sleep = func(d time.Duration) { waits = append(waits, d) }

	s.waitUpstreamLocked()
	if len(waits) != 0 {
		t.Fatalf("the first call must not wait: %v", waits)
	}
	s.waitUpstreamLocked()
	if len(waits) != 1 || waits[0] <= 0 || waits[0] > upstreamGap {
		t.Fatalf("the second call waited %v", waits)
	}
	// A full gap of real time already elapsed means no further wait.
	s.lastUpstream = time.Now().Add(-upstreamGap)
	s.waitUpstreamLocked()
	if len(waits) != 1 {
		t.Fatalf("waited although the gap had elapsed: %v", waits)
	}
}

func TestCallGoesThroughThePacer(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) { return 200, `{"code":0}` })
	waits := 0
	s.sleep = func(time.Duration) { waits++ }
	invoke(s, "GET", "/probe", "wb1", "")
	invoke(s, "GET", "/probe", "wb1", "")
	if waits != 1 {
		t.Fatalf("pacer waits: %d", waits)
	}
}

func TestRiskControlFreezesTheAccount(t *testing.T) {
	calls := 0
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 403, `{"code":403,"msg":"设备异常"}`
	})
	res := invoke(s, "GET", "/probe", "wb1", "")
	if res.StatusCode != 409 || !strings.Contains(string(res.Body), "限制") {
		t.Fatalf("a plain 403 was not classified as restricted: %d %s", res.StatusCode, res.Body)
	}
	state, err := s.dataLocked()
	if err != nil || len(state.Frozen) != 1 {
		t.Fatalf("the account was not frozen: %v %#v", err, state.Frozen)
	}

	// State-changing actions stop locally instead of hammering upstream.
	before := calls
	if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 409 {
		t.Fatalf("a frozen account still ran: %d %s", res.StatusCode, res.Body)
	}
	if calls != before {
		t.Fatal("a blocked action still reached upstream")
	}

	res = s.handle(request{Method: "POST", Path: management + "/unfreeze", Body: []byte(`{"auth_index":"wb1"}`)})
	if res.StatusCode != 200 || !strings.Contains(string(res.Body), `"unfrozen":1`) {
		t.Fatalf("unfreeze failed: %d %s", res.StatusCode, res.Body)
	}
	state, err = s.dataLocked()
	if err != nil || len(state.Frozen) != 0 {
		t.Fatalf("unfreeze did not clear the entry: %v %#v", err, state.Frozen)
	}
}

func TestRiskControlCode11140FreezesToo(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 200, `{"code":11140,"msg":"账号异常"}`
	})
	if res := invoke(s, "GET", "/probe", "wb1", ""); res.StatusCode != 409 {
		t.Fatalf("11140 was not restricted: %d %s", res.StatusCode, res.Body)
	}
	state, _ := s.dataLocked()
	if len(state.Frozen) != 1 {
		t.Fatalf("11140 did not freeze: %#v", state.Frozen)
	}
}

func TestCaptchaAndBenignForbiddenDoNotFreeze(t *testing.T) {
	captcha := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 403, `{"code":403,"msg":"需要验证码"}`
	})
	if res := invoke(captcha, "POST", "/checkin", "wb1", ""); res.StatusCode != 200 || !strings.Contains(string(res.Body), "验证码") {
		t.Fatalf("captcha answer mishandled: %d %s", res.StatusCode, res.Body)
	}
	if state, _ := captcha.dataLocked(); len(state.Frozen) != 0 {
		t.Fatalf("captcha froze the account: %#v", state.Frozen)
	}

	benign := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		return 403, `{"code":403,"msg":"no active buddy"}`
	})
	if res := invoke(benign, "GET", "/probe", "wb1", ""); res.StatusCode != 409 || !strings.Contains(string(res.Body), "猫猫") {
		t.Fatalf("benign 403 mishandled: %d %s", res.StatusCode, res.Body)
	}
	if state, _ := benign.dataLocked(); len(state.Frozen) != 0 {
		t.Fatalf("benign 403 froze the account: %#v", state.Frozen)
	}
}

func TestRestrictionCodeWinsOverBusinessAndCaptchaMessages(t *testing.T) {
	for _, message := range []string{"no active buddy", "需要验证码"} {
		t.Run(message, func(t *testing.T) {
			calls := 0
			s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
				calls++
				return 403, string(marshal(map[string]any{"code": 11140, "msg": message}))
			})
			if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 409 || !strings.Contains(string(res.Body), "限制") {
				t.Fatalf("restriction was masked: %d %s", res.StatusCode, res.Body)
			}
			if res := invoke(s, "POST", "/checkin", "wb1", ""); res.StatusCode != 409 || calls != 1 {
				t.Fatalf("restricted account sent a second upstream request: status=%d calls=%d", res.StatusCode, calls)
			}
		})
	}
}

func TestSchedulerSkipsFrozenAccounts(t *testing.T) {
	calls := 0
	s := scheduleFixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 200, `{"code":0}`
	})
	s.statePath = ""
	state := emptyState()
	state.Settings.Checkin = true
	state.Settings.CheckinAt = "00:00"
	state.Settings.CheckinRandomMinutes = 0
	c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}
	state.Frozen[stateIdentity(c)] = frozenEntry{Code: "11140", Message: "账号异常"}
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	s.scheduleTick(context.Background())
	if calls != 0 {
		t.Fatalf("the scheduler used a frozen account: %d", calls)
	}
}

func TestCheckinPendingIsNotSuccess(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if r.URL == checkinStatusURL {
			return 200, checkinAvailableReply
		}
		return 200, `{"code":0,"msg":"请求处理中，请勿重复操作"}`
	})
	res := invoke(s, "POST", "/checkin", "wb1", "")
	if !strings.Contains(string(res.Body), `"pending"`) {
		t.Fatalf("processing answer was taken as success: %s", res.Body)
	}
	state, _ := s.dataLocked()
	if len(state.Checked) != 0 {
		t.Fatalf("pending marked the day as checked: %#v", state.Checked)
	}
}

func TestPendingCheckinDoesNotRetryAfterRestartAndReset(t *testing.T) {
	calls := 0
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := scheduleFixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if r.URL == checkinStatusURL {
			return 200, checkinAvailableReply
		}
		calls++
		cancel()
		return 200, `{"code":0,"msg":"系统繁忙，请稍后再试"}`
	})
	s.statePath = filepath.Join(t.TempDir(), "state.json")
	state := emptyState()
	state.Settings.Checkin = true
	state.Settings.CheckinAt = "00:00"
	state.Settings.CheckinRandomMinutes = 0
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}
	s.scheduleTick(ctx)
	if calls != 1 {
		t.Fatalf("calls: %d", calls)
	}
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if !loaded.checkinAttempted(stateIdentity(c), beijingDay(s.now())) || len(loaded.Checked) != 0 {
		t.Fatalf("pending attempt was not retained: %#v", loaded)
	}
	reloaded := newService(s.host)
	reloaded.statePath = s.statePath
	later := s.now().Add(6 * time.Minute)
	reloaded.now = func() time.Time { return later }
	reloaded.scheduleTick(context.Background())
	if res := reloaded.resetState([]byte(`{"confirm":true}`)); res.StatusCode != 200 {
		t.Fatal(string(res.Body))
	}
	if res := invoke(reloaded, "POST", "/checkin", "wb1", ""); !strings.Contains(string(res.Body), `"skipped"`) || calls != 1 {
		t.Fatalf("retried pending signin: %s, claims=%d", res.Body, calls)
	}
}

func TestCheckinRecognizesAlreadyCheckedCode(t *testing.T) {
	s := fixture(t, siteCN, func(r upstreamRequest) (int, string) {
		if r.URL == checkinStatusURL {
			return 200, checkinAvailableReply
		}
		return 400, `{"code":10001,"msg":"今天已签到，请明天再来"}`
	})
	res := invoke(s, "POST", "/checkin", "wb1", "")
	if !strings.Contains(string(res.Body), `"done"`) {
		t.Fatalf("code 10001 not recognized: %d %s", res.StatusCode, res.Body)
	}
	state, _ := s.dataLocked()
	if len(state.Checked) != 1 {
		t.Fatalf("the day was not marked as checked: %#v", state.Checked)
	}
}

func TestScheduledCaptchaDoesNotRetrySameDay(t *testing.T) {
	calls := 0
	s := scheduleFixture(t, siteCN, func(r upstreamRequest) (int, string) {
		calls++
		return 403, `{"code":403,"msg":"captcha required"}`
	})
	s.statePath = ""
	state := emptyState()
	state.Settings.Checkin = true
	state.Settings.CheckinAt = "00:00"
	state.Settings.CheckinRandomMinutes = 0
	if err := s.saveLocked(state); err != nil {
		t.Fatal(err)
	}
	s.scheduleTick(context.Background())
	s.scheduleTick(context.Background())
	if calls != 1 {
		t.Fatalf("captcha was retried by the scheduler: %d", calls)
	}
	c := credential{Type: siteCN, Site: siteCN, UID: "fake-uid", Access: "never-return"}
	loaded, err := s.dataLocked()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := loaded.Slots["checkin:"+stateIdentity(c)]; !ok {
		t.Fatalf("captcha did not keep the daily reservation: %#v", loaded.Slots)
	}
}
