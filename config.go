package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"go.yaml.in/yaml/v3"
)

// CPA uses the field name as both the form label and the YAML key. Only the
// dashboard options are sent to the management UI, never the host's raw YAML.
type pluginOptions struct {
	AutoCredits         bool `json:"auto_credits"`
	AutoTodayUsage      bool `json:"auto_today_usage"`
	UsageRefreshMinutes int  `json:"usage_refresh_minutes"`
	CreditCacheSeconds  int  `json:"credit_cache_seconds"`
	UpstreamGapSeconds  int  `json:"upstream_gap_seconds"`
	HistoryDays         int  `json:"history_days"`
	Debug               bool `json:"-"`
}

type configField struct {
	Name, Type  string
	Default     any
	Description string
	target      any
	min, max    int
}

func (o *pluginOptions) fields() []configField {
	flag := func(name string, target *bool, initial bool, help string) configField {
		return configField{Name: name, Type: "boolean", Default: initial, Description: help, target: target}
	}
	number := func(name string, target *int, initial, low, high int, help string) configField {
		return configField{Name: name, Type: "integer", Default: initial, target: target, min: low, max: high,
			Description: fmt.Sprintf("%s（%d–%d）", help, low, high)}
	}
	return []configField{
		flag("自动读取积分", &o.AutoCredits, true, "打开或重新加载账号列表时读取积分。关闭后仍可手动刷新总览。"),
		flag("自动读取今日用量", &o.AutoTodayUsage, true, "自动更新账号卡片的今日消耗和用量页。关闭后可手动刷新用量。"),
		number("用量刷新间隔", &o.UsageRefreshMinutes, 5, 1, 1440, "今日用量自动刷新的间隔，单位为分钟"),
		number("积分缓存时间", &o.CreditCacheSeconds, 60, 0, 86400, "自动读取时复用余额快照的秒数，0 表示每次重新读取"),
		number("上游请求间隔", &o.UpstreamGapSeconds, 1, 1, 10, "所有账号与自动活动共用的最小请求间隔，单位为秒"),
		number("历史账本保留天数", &o.HistoryDays, 180, 1, 365, "保留最近已结束的自然日，超期日报在 7 天内调长保留期可自动恢复"),
		flag("调试日志", &o.Debug, false, "将诊断信息写入 CPA 日志。环境变量 OMC_SUZUNE_DEBUG=1 也可开启。"),
	}
}

// The lifecycle RPC carries a complete, base64-encoded plugin config. Build a
// fresh snapshot on every call so clearing a form field restores its default.
func parsePluginOptions(raw []byte) (*pluginOptions, error) {
	var request struct {
		YAML []byte `json:"config_yaml"`
	}
	var values map[string]any
	var issues []string
	if len(raw) != 0 && json.Unmarshal(raw, &request) != nil {
		issues = append(issues, "无法解析插件配置请求")
	} else if err := yaml.Unmarshal(request.YAML, &values); err != nil {
		issues = append(issues, "插件配置必须是有效的 YAML 对象")
	}
	// A malformed document may contain only partially decoded values.
	if len(issues) != 0 {
		values = map[string]any{"自动读取积分": false, "自动读取今日用量": false, "历史账本保留天数": 365}
	}
	var opts pluginOptions
	for _, field := range opts.fields() {
		value := values[field.Name]
		if value == nil {
			value = field.Default
		}
		switch dest := field.target.(type) {
		case *bool:
			b, ok := value.(bool)
			if !ok {
				issues = append(issues, fmt.Sprintf("「%s」必须为布尔值", field.Name))
			}
			*dest = b
		case *int:
			n, ok := value.(int)
			if !ok || n < field.min || n > field.max {
				issues = append(issues, fmt.Sprintf("「%s」必须为 %d–%d 的整数", field.Name, field.min, field.max))
				n = field.Default.(int)
				if dest == &opts.HistoryDays {
					n = field.max
				}
			}
			*dest = n
		}
	}
	if len(issues) > 0 {
		return &opts, errors.New(strings.Join(issues, "、"))
	}
	return &opts, nil
}
