package main

import (
	"encoding/json"
	"slices"
	"strings"
	"time"
)

func endpoint(c credential) string {
	if c.Site == siteIntl {
		return intlAPI
	}
	return chinaAPI
}

func (s *service) probe(cb string, c credential) response {
	res, err := s.call(cb, c, "POST", endpoint(c)+"/billing/meter/get-user-resource-summary", struct{}{})
	if err != nil {
		return upstreamFailure(err)
	}
	if p, ok := plan(res); ok {
		return reply(200, map[string]any{"state": "active", "site": c.Site, "plan": p})
	}
	return failure(502, "官方未返回可识别的账号套餐")
}

type accountPlan struct {
	Name string `json:"name"`
	Paid *bool  `json:"paid,omitempty"`
}

func plan(res wbReply) (accountPlan, bool) {
	type detail struct {
		Name string `json:"SubscriptionPackageName"`
		Code string `json:"SubscriptionPackageCode"`
		Paid *bool  `json:"IsPaidUser"`
	}
	var info struct {
		detail
		Response struct{ Data detail }
	}
	_ = json.Unmarshal(res.Data, &info)
	d := info.detail
	if d.Name == "" && d.Code == "" && d.Paid == nil {
		d = info.Response.Data
	}
	if d.Name == "" && d.Code == "" && d.Paid == nil {
		var root struct{ Data detail }
		_ = json.Unmarshal(res.Response, &root)
		d = root.Data
	}
	if d.Name == "" && d.Code == "" && d.Paid == nil {
		return accountPlan{}, false
	}
	paid := d.Paid != nil && *d.Paid
	name := d.Name
	if name == "" {
		name = d.Code
	}
	if name == "" {
		name = "Free"
		if paid {
			name = "Pro"
		}
	}
	return accountPlan{Name: name, Paid: d.Paid}, true
}

type modelInfo struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Context   float64         `json:"context"`
	Rate      *float64        `json:"rate"`
	Tier      string          `json:"tier,omitempty"`
	Promo     string          `json:"promo,omitempty"`
	Offers    []modelOffer    `json:"offers,omitempty"`
	Reasoning *modelReasoning `json:"reasoning,omitempty"`
	PaidOnly  bool            `json:"paid_only,omitempty"`
}

type modelOffer struct {
	Label   string   `json:"label"`
	Windows []string `json:"windows,omitempty"`
	Rate    *float64 `json:"rate,omitempty"`
}

type modelReasoning struct {
	SupportedEfforts []string `json:"supportedEfforts,omitempty"`
	DefaultEffort    string   `json:"defaultEffort,omitempty"`
	Effort           string   `json:"effort,omitempty"`
}
type badge struct{ Label, LabelEn string }

func (b badge) label() string {
	if b.Label != "" {
		return b.Label
	}
	return b.LabelEn
}
func creditsRate(raw json.RawMessage) *float64 {
	input := text(raw)
	if input == "" {
		input = string(raw)
	}
	input = strings.ToLower(strings.TrimSpace(input))
	input = strings.TrimSuffix(strings.TrimSuffix(input, " credits"), " credit")
	input = strings.TrimPrefix(strings.TrimSuffix(input, "x"), "x")
	if v, ok := value(json.RawMessage(input)); ok && v >= 0 {
		return &v
	}
	return nil
}
func padHHMM(s string) string {
	s = strings.TrimSpace(s)
	if len(s) == 4 && s[1] == ':' {
		return "0" + s
	}
	return s
}

func modelsFrom(res wbReply, now time.Time) ([]modelInfo, bool) {
	var cfg struct {
		Agents []struct {
			Name   string
			Models []string
		}
		Models []struct {
			ID, Name                string
			Credits, MaxInputTokens json.RawMessage
			Reasoning               *modelReasoning
		}
		ModelTiers []struct {
			Enabled  *bool
			ModelIDs []string
			Badge    badge
		}
		ModelPromotions []struct {
			Enabled  *bool
			Kind     string
			ModelIDs []string
			Badge    badge
			Discount struct{ DiscountedCredits, Factor json.RawMessage }
			Schedule struct {
				ValidFrom, ValidUntil json.RawMessage
				Daily                 []struct{ Start, End string }
			}
		}
	}
	if json.Unmarshal(res.Data, &cfg) != nil || cfg.Models == nil {
		return nil, false
	}
	byID := map[string]modelInfo{}
	keys := []string{}
	for _, m := range cfg.Models {
		if m.ID == "" {
			continue
		}
		if _, ok := byID[m.ID]; ok {
			continue
		}
		name := m.Name
		if name == "" {
			name = m.ID
		}
		n, ok := value(m.MaxInputTokens)
		if !ok {
			n = 0
		}
		byID[m.ID] = modelInfo{ID: m.ID, Name: name, Context: n, Rate: creditsRate(m.Credits), Reasoning: m.Reasoning}
		keys = append(keys, m.ID)
	}
	for _, agent := range cfg.Agents {
		if agent.Name == "cli" && len(agent.Models) > 0 {
			keys = agent.Models
			break
		}
	}
	seen := map[string]bool{}
	out := make([]modelInfo, 0, len(keys))
	for _, key := range keys {
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		m, ok := byID[key]
		if !ok {
			m = modelInfo{ID: key, Name: key}
		}
		for _, t := range cfg.ModelTiers {
			if t.Enabled != nil && !*t.Enabled {
				continue
			}
			for _, id := range t.ModelIDs {
				if id == key && m.Tier == "" {
					m.Tier = t.Badge.label()
					labels := strings.ToLower(t.Badge.Label + " " + t.Badge.LabelEn)
					m.PaidOnly = strings.Contains(labels, "pro only") || strings.Contains(labels, "订阅专属") || strings.Contains(labels, "仅限订阅")
				}
			}
		}
		var promotions []string
		for _, p := range cfg.ModelPromotions {
			until := humanTime(p.Schedule.ValidUntil)
			if p.Kind != "discount" || p.Enabled != nil && !*p.Enabled || humanTime(p.Schedule.ValidFrom).After(now) || !until.IsZero() && !until.After(now) {
				continue
			}
			if !slices.Contains(p.ModelIDs, key) {
				continue
			}
			label := p.Badge.label()
			var windows []string
			for _, d := range p.Schedule.Daily {
				start, end := padHHMM(d.Start), padHHMM(d.End)
				if start == "" || end == "" {
					continue
				}
				window := start + "–" + end
				if !slices.Contains(windows, window) {
					windows = append(windows, window)
				}
			}
			rate := creditsRate(p.Discount.DiscountedCredits)
			if rate == nil && m.Rate != nil {
				if factor, ok := value(p.Discount.Factor); ok && factor >= 0 && factor <= 1 {
					adjusted := *m.Rate * factor
					rate = &adjusted
				}
			}
			if label == "" && (len(windows) > 0 || rate != nil) {
				label = "优惠"
				if len(windows) > 0 {
					label = "时段优惠"
				}
			}
			if label != "" {
				duplicate := slices.ContainsFunc(m.Offers, func(other modelOffer) bool {
					sameRate := other.Rate == nil && rate == nil || other.Rate != nil && rate != nil && *other.Rate == *rate
					return other.Label == label && sameRate && slices.Equal(other.Windows, windows)
				})
				if !duplicate {
					m.Offers = append(m.Offers, modelOffer{Label: label, Windows: windows, Rate: rate})
				}
				if len(windows) > 0 {
					label += "（" + strings.Join(windows, "、") + "）"
				}
				if !slices.Contains(promotions, label) {
					promotions = append(promotions, label)
				}
			}
		}
		m.Promo = strings.Join(promotions, " · ")
		out = append(out, m)
	}
	return out, true
}
func (s *service) catalog(cb string, c credential) response {
	res, err := s.call(cb, c, "GET", endpoint(c)+"/v3/config", nil)
	if err != nil {
		return upstreamFailure(err)
	}
	models, ok := modelsFrom(res, s.now())
	if !ok {
		return failure(502, "官方未返回模型目录")
	}
	out := map[string]any{"models": models, "site": c.Site}
	probe := s.probe(cb, c)
	if probe.StatusCode == 200 {
		var p struct{ Plan accountPlan }
		_ = json.Unmarshal(probe.Body, &p)
		out["plan"] = p.Plan
	} else {
		out["plan_error"] = "暂无套餐信息"
	}
	return reply(200, out)
}
