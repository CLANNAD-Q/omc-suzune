package main

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// taskSpec describes known tasks we can accept and claim. Their progress is
// always read from WorkBuddy; no local event can advance it.
type taskSpec struct {
	Name      string
	Supported bool
	Auto      bool
	Reason    string
}

var taskSpecs = map[string]taskSpec{
	"create_canvas":                 {Name: "创建设计任务", Supported: true},
	"expert_5":                      {Name: "使用专家助手", Supported: true},
	"Expert_team_use_3":             {Name: "使用专家团队", Supported: true},
	"skill_1":                       {Name: "体验技能", Supported: true},
	"automation_1":                  {Name: "创建自动化任务", Supported: true},
	"playbook_prompt":               {Name: "使用灵感案例", Supported: true},
	"Expert_lighthouse":             {Name: "使用轻量云专家", Supported: true},
	"WorkBuddy_Valorant":            {Name: "体验无畏契约拼豆专家", Supported: true},
	"workstation_expert":            {Name: "使用工作台搭建师", Supported: true},
	"expert_use_maidehao":           {Name: "中国电商运营专家", Supported: true},
	"expert_use_douyinyin":          {Name: "抖音策略师", Supported: true},
	"expert_use_shangjia_xuanchuan": {Name: "商家宣传页与海报设计师", Supported: true},
	"expert_use_bowangwang":         {Name: "直播电商教练", Supported: true},
	"Sequential_Tasks_7":            {Name: "PC 灵感功能", Supported: true},
	"Hp_Appearance":                 {Name: "应用主题外观", Supported: true},
	"chat_5":                        {Name: "发起 5 次对话", Supported: true},
	"Model_chat_GLM5.2":             {Name: "体验 GLM-5.2", Supported: true},
	"black_cat":                     {Name: "夜猫子任务（23:00-08:00）", Supported: true},
	"RichMeow_Chat":                 {Name: "桌面对话任务", Supported: true},
	"first_buddy":                   {Name: "领取一只 Buddy", Supported: true, Auto: true},
	"template_5":                    {Name: "模板创建任务", Reason: "请在官方客户端接取和完成"},
	"Library_read":                  {Name: "浏览资料库", Reason: "请在官方客户端接取和完成"},
	"Buddy_App":                     {Name: "进入 Buddy 应用", Reason: "请在官方客户端接取和完成"},
	"Buddy_App_QQ":                  {Name: "企鹅教师助手", Reason: "请在官方客户端接取和完成"},
	"skill_share":                   {Name: "分享技能", Reason: "请在官方客户端接取和完成"},
	"Expert_philanthropy":           {Name: "公益专家任务", Reason: "需要真实公益行为，请在官方客户端处理"},
	"Expert_Philanthropy":           {Name: "公益专家任务", Reason: "需要真实公益行为，请在官方客户端处理"},
	"wb_wechat_oa_subscribe_task":   {Name: "关注公众号任务", Reason: "需要微信关注公众号，请在官方客户端处理"},
}

var expertIDPattern = regexp.MustCompile(`^ex_[A-Za-z0-9]{6,64}$`)

func hasDynamicExpert(t task) bool {
	if t.JumpURL != "" {
		if u, err := url.Parse(t.JumpURL); err == nil {
			id := u.Query().Get("expertId")
			if inner := u.Query().Get("deeplink"); inner != "" {
				if du, err := url.Parse(inner); err == nil {
					id = du.Query().Get("expertId")
				}
			}
			if expertIDPattern.MatchString(id) {
				return true
			}
		}
	}
	if slug, ok := strings.CutPrefix(t.Code, "expert_use_"); ok {
		return expertIDPattern.MatchString("ex_" + slug)
	}
	return false
}

func firstText(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func (t *task) UnmarshalJSON(data []byte) error {
	var raw struct {
		TaskCode        string          `json:"task_code"`
		Code            string          `json:"code"`
		AcceptStatus    string          `json:"accept_status"`
		AcceptStatusAlt string          `json:"acceptStatus"`
		Status          string          `json:"status"`
		Locked          bool            `json:"locked"`
		TaskType        string          `json:"task_type"`
		TaskTypeAlt     string          `json:"taskType"`
		UnlockAt        string          `json:"unlock_at"`
		UnlockAtAlt     string          `json:"unlockAt"`
		Title           string          `json:"title"`
		Name            string          `json:"name"`
		JumpURL         string          `json:"jump_url"`
		JumpURLAlt      string          `json:"jumpUrl"`
		ValidEnd        json.RawMessage `json:"valid_end"`
		ValidEndAlt     json.RawMessage `json:"validEnd"`
		Progress        *struct {
			Current json.RawMessage `json:"current"`
			Target  json.RawMessage `json:"target"`
		} `json:"progress"`
		Current         json.RawMessage `json:"current"`
		Target          json.RawMessage `json:"target"`
		RewardCredit    json.RawMessage `json:"reward_credit"`
		RewardCreditAlt json.RawMessage `json:"rewardCredit"`
		RewardEnergy    json.RawMessage `json:"reward_energy"`
		RewardEnergyAlt json.RawMessage `json:"rewardEnergy"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	t.Code = firstText(strings.TrimSpace(raw.TaskCode), strings.TrimSpace(raw.Code))
	t.Status = firstText(strings.TrimSpace(raw.AcceptStatus), strings.TrimSpace(raw.AcceptStatusAlt), strings.TrimSpace(raw.Status))
	t.Locked = raw.Locked
	t.TaskType = firstText(strings.TrimSpace(raw.TaskType), strings.TrimSpace(raw.TaskTypeAlt))
	t.UnlockAt = firstText(strings.TrimSpace(raw.UnlockAt), strings.TrimSpace(raw.UnlockAtAlt))
	t.Title = firstText(strings.TrimSpace(raw.Title), strings.TrimSpace(raw.Name))
	t.JumpURL = firstText(strings.TrimSpace(raw.JumpURL), strings.TrimSpace(raw.JumpURLAlt))
	t.ValidEnd = firstNonEmptyRaw(raw.ValidEnd, raw.ValidEndAlt)
	if raw.Progress != nil {
		t.Progress.Current = raw.Progress.Current
		t.Progress.Target = raw.Progress.Target
	}
	if len(t.Progress.Current) == 0 {
		t.Progress.Current = raw.Current
	}
	if len(t.Progress.Target) == 0 {
		t.Progress.Target = raw.Target
	}
	if reward, ok := value(firstNonEmptyRaw(raw.RewardCredit, raw.RewardCreditAlt)); ok {
		t.RewardCredit = reward
	}
	if energy, ok := value(firstNonEmptyRaw(raw.RewardEnergy, raw.RewardEnergyAlt)); ok {
		t.RewardEnergy = energy
	}
	return nil
}

func firstNonEmptyRaw(values ...json.RawMessage) json.RawMessage {
	for _, value := range values {
		if len(value) > 0 && string(value) != "null" {
			return value
		}
	}
	return nil
}

func (t task) spec() (taskSpec, bool) {
	if spec, ok := taskSpecs[t.Code]; ok {
		return spec, spec.Supported
	}
	if hasDynamicExpert(t) {
		return taskSpec{Name: t.title(), Supported: true}, true
	}
	return taskSpec{}, false
}

func (t task) isExpired(now time.Time) bool {
	if len(t.ValidEnd) == 0 {
		return false
	}
	end := humanTime(t.ValidEnd)
	return !end.IsZero() && !end.After(now)
}

func (t task) title() string {
	if t.Title != "" {
		return t.Title
	}
	if spec, ok := taskSpecs[t.Code]; ok && spec.Name != "" {
		return spec.Name
	}
	return t.Code
}

func (t task) isAuto() bool {
	spec, ok := t.spec()
	return t.TaskType == "auto" || ok && spec.Auto
}

func (t task) progress() (float64, float64) {
	current, _ := value(t.Progress.Current)
	target, _ := value(t.Progress.Target)
	return current, target
}

func (t task) canAccept() bool {
	_, supported := t.spec()
	if !supported || t.Locked || t.isAuto() {
		return false
	}
	if t.Status == "not_accepted" {
		return true
	}
	if t.Status == "" {
		current, _ := t.progress()
		return current <= 0
	}
	return false
}

func (t task) canClaim() bool {
	_, supported := t.spec()
	if !supported || t.Locked || t.Status == "claimed" {
		return false
	}
	if t.Status == "completed" || t.Status == "claimable" {
		return true
	}
	if t.Status != "accepted" && !(t.isAuto() && (t.Status == "" || t.Status == "not_accepted")) {
		return false
	}
	current, target := t.progress()
	return target > 0 && current >= target
}
