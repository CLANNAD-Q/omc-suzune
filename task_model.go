package main

import (
	"encoding/json"
	"strings"
)

// taskSpec describes the tasks we can actually progress. Unknown tasks stay
// visible in the panel but are never accepted or reported automatically.
type taskSpec struct {
	Kind       string
	Target     float64
	Reward     float64
	Name       string
	ExpertID   string
	ExpertName string
	Team       bool
	Auto       bool
	Reason     string
}

var taskSpecs = map[string]taskSpec{
	"create_canvas":       {Kind: "canvas", Target: 1, Reward: 300, Name: "创建设计任务"},
	"expert_5":            {Kind: "expert", Target: 5, Reward: 200, Name: "使用专家助手"},
	"Expert_team_use_3":   {Kind: "expert", Target: 3, Reward: 150, Name: "使用专家团队", Team: true},
	"skill_1":             {Kind: "skill", Target: 1, Reward: 100, Name: "体验技能"},
	"automation_1":        {Kind: "automation", Target: 1, Reward: 100, Name: "创建自动化任务"},
	"playbook_prompt":     {Kind: "playbook", Target: 1, Reward: 100, Name: "使用灵感案例"},
	"Expert_lighthouse":   {Kind: "expert", Target: 1, Reward: 100, Name: "使用轻量云专家", ExpertID: "ex_2cvvUZQhDyeJ", ExpertName: "腾讯轻量云专家"},
	"WorkBuddy_Valorant":  {Kind: "expert", Target: 1, Reward: 100, Name: "体验无畏契约拼豆专家", ExpertID: "ex_xQHHD1u5Jkua", ExpertName: "无畏契约拼豆专家"},
	"workstation_expert":  {Kind: "expert", Target: 1, Reward: 100, Name: "使用工作台搭建师", ExpertID: "WorkspaceBuilder", ExpertName: "工作台搭建师"},
	"Sequential_Tasks_7":  {Kind: "playbook", Target: 1, Reward: 100, Name: "PC 灵感功能"},
	"Hp_Appearance":       {Kind: "skin", Target: 1, Reward: 100, Name: "应用主题外观"},
	"chat_5":              {Kind: "chat", Target: 5, Reward: 100, Name: "发起 5 次对话"},
	"Model_chat_GLM5.2":   {Kind: "glmchat", Target: 1, Reward: 100, Name: "体验 GLM-5.2"},
	"black_cat":           {Kind: "cat", Target: 3, Reward: 100, Name: "夜猫子任务（23:00-08:00）"},
	"RichMeow_Chat":       {Kind: "richmeow", Target: 1, Reward: 100, Name: "桌面对话事件链"},
	"first_buddy":         {Kind: "chat", Target: 1, Reward: 300, Name: "领取一只 Buddy", Auto: true},
	"template_5":          {Kind: "", Target: 5, Reward: 200, Name: "模板创建任务", Reason: "模板任务暂未接入自动完成"},
	"Library_read":        {Kind: "", Target: 1, Reward: 100, Name: "浏览资料库", Reason: "资料库任务需要网页端点，暂未自动完成"},
	"Buddy_App":           {Kind: "", Target: 1, Reward: 100, Name: "进入 Buddy 应用", Reason: "Buddy 桌面链暂未自动完成"},
	"Buddy_App_QQ":        {Kind: "", Target: 1, Reward: 100, Name: "企鹅教师助手", Reason: "仅在桌面客户端完成"},
	"skill_share":         {Kind: "", Target: 1, Reward: 100, Name: "分享技能", Reason: "分享流程暂未自动完成"},
	"Expert_philanthropy": {Kind: "", Target: 1, Reward: 200, Name: "公益专家任务", Reason: "需要真实公益行为，不自动完成"},
}

var expertPool = [][2]string{
	{"ex_PZw8Gu81HfN4", "运维工程师"},
	{"ex_ROsDtJbzADFV", "产品经理"},
	{"ex_SMUnl0nJbPix", "UI 设计师"},
	{"ex_ZTR062oVBOCW", "数据分析师"},
	{"ex_a3sSSFBy8qaC", "后端架构师"},
}

var teamPool = [][2]string{
	{"CloudOpsTeam", "运维专家团队"},
	{"CloudContentTeam", "内容专家团队"},
	{"CloudDevTeam", "研发专家团队"},
}

func taskSpecFor(code string) (taskSpec, bool) {
	spec, ok := taskSpecs[code]
	return spec, ok && spec.Kind != ""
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
		TaskCode        string `json:"task_code"`
		Code            string `json:"code"`
		AcceptStatus    string `json:"accept_status"`
		AcceptStatusAlt string `json:"acceptStatus"`
		Status          string `json:"status"`
		Locked          bool   `json:"locked"`
		TaskType        string `json:"task_type"`
		TaskTypeAlt     string `json:"taskType"`
		UnlockAt        string `json:"unlock_at"`
		UnlockAtAlt     string `json:"unlockAt"`
		Title           string `json:"title"`
		Name            string `json:"name"`
		JumpURL         string `json:"jump_url"`
		JumpURLAlt      string `json:"jumpUrl"`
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
	return taskSpecFor(t.Code)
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
	if target <= 0 {
		if spec, ok := t.spec(); ok {
			target = spec.Target
		}
	}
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

func (t task) canRun() bool {
	_, supported := t.spec()
	if !supported || t.Locked || t.Status == "claimed" {
		return false
	}
	if t.isAuto() {
		return t.Status == "" || t.Status == "not_accepted" || t.Status == "accepted" || t.Status == "completed"
	}
	return t.Status == "accepted" || t.Status == "completed"
}

func (t task) canClaim() bool {
	if t.Locked || t.Status == "claimed" || !t.canRun() {
		return false
	}
	if t.Status == "completed" {
		return true
	}
	current, target := t.progress()
	return target > 0 && current >= target
}

func (t task) needEvents() int {
	current, target := t.progress()
	if target <= 0 {
		target = 1
	}
	need := int(target - current)
	if need <= 0 {
		return 0
	}
	if need > 10 {
		return 10
	}
	return need
}

func (t task) expertAt(index int) [2]string {
	if spec, ok := t.spec(); ok && spec.ExpertID != "" {
		return [2]string{spec.ExpertID, spec.ExpertName}
	}
	pool := expertPool
	if spec, ok := t.spec(); ok && spec.Team {
		pool = teamPool
	}
	return pool[index%len(pool)]
}
