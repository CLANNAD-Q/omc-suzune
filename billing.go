package main

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

const dateTime = "2006-01-02 15:04:05"

func value(raw json.RawMessage) (float64, bool) {
	if len(raw) == 0 {
		return 0, false
	}
	var text string
	if json.Unmarshal(raw, &text) != nil {
		text = string(raw)
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
	return n, err == nil && !math.IsNaN(n) && !math.IsInf(n, 0) && math.Abs(n) <= 1e14
}
func readNum(row map[string]json.RawMessage, keys ...string) (float64, bool) {
	for _, k := range keys {
		if n, ok := value(row[k]); ok {
			return n, true
		}
	}
	return 0, false
}
func text(raw json.RawMessage) (out string) {
	_ = json.Unmarshal(raw, &out)
	return strings.TrimSpace(out)
}
func humanTime(raw json.RawMessage) time.Time {
	if n, ok := value(raw); ok && n > 0 {
		if n < 1e11 {
			return time.Unix(int64(n), 0)
		}
		return time.UnixMilli(int64(n))
	}
	s := text(raw)
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t
	}
	t, _ := time.ParseInLocation(dateTime, s, beijing)
	return t
}

type creditPack struct {
	Name    string     `json:"name"`
	Left    float64    `json:"left"`
	Total   float64    `json:"total"`
	Expires *time.Time `json:"expires,omitempty"`
}

func packages(rows []map[string]json.RawMessage, now time.Time) ([]creditPack, float64, bool) {
	type packageKey struct {
		name    string
		expires time.Time
	}
	groups := map[packageKey]creditPack{}
	unknown := false
	for _, row := range rows {
		cycle := humanTime(row["CycleEndTime"])
		if !cycle.IsZero() && !cycle.After(now) {
			continue
		}
		name := text(row["PackageName"])
		if name == "" {
			name = text(row["ProductName"])
		}
		if name == "" {
			name = "积分包"
		}
		cycleSize, hasCycleSize := readNum(row, "CycleCapacitySizePrecise", "CycleCapacitySize", "CycleTotalCapacity")
		cycleRemain, hasCycleRemain := readNum(row, "CycleCapacityRemainPrecise", "CycleCapacityRemain", "CycleRemainCapacity")
		cycleUsed, hasCycleUsed := readNum(row, "CycleCapacityUsedPrecise", "CycleCapacityUsed", "CycleUsedCapacity")
		grantSize, hasGrantSize := readNum(row, "CapacitySizePrecise", "CapacitySize")
		grantRemain, hasGrantRemain := readNum(row, "CapacityRemainPrecise", "CapacityRemain")
		grantUsed, hasGrantUsed := readNum(row, "CapacityUsedPrecise", "CapacityUsed")
		if end := humanTime(row["DeductionEndTime"]); !end.IsZero() && !end.After(now) {
			continue
		}
		if end := humanTime(row["ExpiredTime"]); !end.IsZero() && !end.After(now) {
			continue
		}
		var left, total float64
		var hasLeft, hasTotal bool
		switch {
		case hasCycleRemain:
			left, hasLeft = max(0, cycleRemain), true
		case hasCycleSize && hasCycleUsed:
			left, hasLeft = max(0, cycleSize-cycleUsed), true
		case hasGrantRemain:
			left, hasLeft = max(0, grantRemain), true
		case hasGrantSize && hasGrantUsed:
			left, hasLeft = max(0, grantSize-grantUsed), true
		}
		if !hasLeft {
			unknown = true
			continue
		} // unknown is not zero
		switch {
		case hasCycleSize:
			total, hasTotal = max(0, cycleSize), true
		case hasCycleRemain && hasCycleUsed:
			total, hasTotal = max(0, left+cycleUsed), true
		case hasGrantSize:
			total, hasTotal = max(0, grantSize), true
		case hasGrantRemain && hasGrantUsed:
			total, hasTotal = max(0, left+grantUsed), true
		}
		if !hasTotal {
			total = left
		}
		var due time.Time
		if left > 0 {
			for _, k := range []string{"CycleEndTime", "DeductionEndTime", "ExpiredTime"} {
				t := humanTime(row[k])
				if t.After(now) && !t.After(now.AddDate(2, 0, 0)) && (due.IsZero() || t.Before(due)) {
					due = t.UTC()
				}
			}
		}
		key := packageKey{name, due}
		p := groups[key]
		p.Name, p.Left, p.Total = name, p.Left+max(0, left), p.Total+max(0, total)
		if !due.IsZero() {
			p.Expires = &due
		}
		groups[key] = p
	}
	out := make([]creditPack, 0, len(groups))
	var balance float64
	for _, p := range groups {
		out = append(out, p)
		balance += p.Left
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if (a.Expires == nil) != (b.Expires == nil) {
			return a.Expires != nil
		}
		if a.Expires != nil && !a.Expires.Equal(*b.Expires) {
			return a.Expires.Before(*b.Expires)
		}
		return a.Name < b.Name
	})
	return out, balance, unknown
}

type resourcePage struct {
	Accounts   []map[string]json.RawMessage
	TotalCount json.RawMessage
}

func readResourcePage(out wbReply) resourcePage {
	var data struct {
		resourcePage
		Response struct{ Data resourcePage }
	}
	var fallback struct{ Data resourcePage }
	_ = json.Unmarshal(out.Data, &data)
	if data.Response.Data.Accounts != nil || len(data.Response.Data.TotalCount) > 0 {
		return data.Response.Data
	}
	if data.Accounts != nil || len(data.TotalCount) > 0 {
		return data.resourcePage
	}
	_ = json.Unmarshal(out.Response, &fallback)
	return fallback.Data
}

func (s *service) credits(cb string, c credential) response {
	if c.Enterprise != "" {
		return failure(409, "企业账号请在 OAuth 凭证页查看组织配额")
	}
	base, path := chinaAPI, "/v2/billing/meter/get-user-resource"
	if c.Site == siteIntl {
		base, path = intlAPI, "/billing/meter/get-user-resource"
	}
	now := s.now()
	const pageSize, maxPages = 200, 5
	var rows []map[string]json.RawMessage
	complete := false
	for page := 1; page <= maxPages; page++ {
		body := map[string]any{
			"PageNumber": page, "PageSize": pageSize, "ProductCode": "p_tcaca", "Status": []int{0, 3},
			"PackageEndTimeRangeBegin": now.In(beijing).Format(dateTime),
			"PackageEndTimeRangeEnd":   now.In(beijing).AddDate(10, 0, 0).Format(dateTime),
		}
		out, err := s.call(cb, c, "POST", base+path, body)
		if err != nil && err.Status == 404 && page == 1 && c.Site == siteCN {
			path = "/billing/meter/get-user-resource"
			out, err = s.call(cb, c, "POST", base+path, body)
		}
		if err != nil {
			if page == 1 {
				return upstreamFailure(err)
			}
			break
		}
		p := readResourcePage(out)
		total, known := value(p.TotalCount)
		if p.Accounts == nil {
			if known && total == 0 {
				complete = true
				break
			}
			if page == 1 {
				return failure(502, "WorkBuddy 未返回积分包明细")
			}
			break
		}
		rows = append(rows, p.Accounts...)
		if (known && float64(len(rows)) >= total) || (!known && len(p.Accounts) < pageSize) {
			complete = true
			break
		}
		if len(p.Accounts) == 0 {
			break
		}
	}
	packs, balance, unknown := packages(rows, now)
	return reply(200, map[string]any{
		"site": c.Site, "balance": balance, "packages": packs,
		"truncated": !complete || unknown, "unknown": unknown,
	})
}

type usageBucket struct {
	Name     string  `json:"name"`
	Requests int     `json:"requests"`
	Credits  float64 `json:"credits"`
}
type usageSummary struct {
	Requests  int              `json:"requests"`
	Credits   float64          `json:"credits"`
	Days      []usageBucket    `json:"days"`
	Models    []usageBucket    `json:"models"`
	Truncated bool             `json:"truncated"`
	Details   []usageDetailRow `json:"details,omitempty"`
}
type usageDetailRow struct {
	Model   string  `json:"model"`
	Time    string  `json:"time"`
	Credits float64 `json:"credits"`
	Client  string  `json:"client,omitempty"`
}
type usageRow struct {
	ID     json.RawMessage `json:"requestId"`
	Model  string
	Credit json.RawMessage
	Time   string `json:"requestTime"`
	Client string
}

func (s *service) usageDetail(cb string, c credential, period, detail, endDay string) response {
	limit := 0
	if detail != "" {
		var err error
		limit, err = strconv.Atoi(detail)
		if err != nil || limit < 0 || limit > 250 {
			return failure(400, "用量明细仅支持 0–250 条")
		}
	}
	if period == "" {
		period = "7"
	}
	if period != "1" && period != "7" && period != "30" {
		return failure(400, "范围仅支持 1、7 或 30 天")
	}
	n, _ := strconv.Atoi(period)
	now := s.now().In(beijing)
	if endDay != "" {
		parsed, err := time.ParseInLocation("2006-01-02", endDay, beijing)
		if err != nil || endDay > now.Format("2006-01-02") || endDay < now.AddDate(0, 0, -1).Format("2006-01-02") {
			return failure(400, "用量查询结束日期须为北京时间今天或昨天")
		}
		now = parsed
	}
	start, end := now.AddDate(0, 0, 1-n).Format("2006-01-02")+" 00:00:00", now.Format("2006-01-02")+" 23:59:59"
	base := "https://www.workbuddy.cn"
	if c.Site == siteIntl {
		base = intlAPI
	}
	out := usageSummary{Days: []usageBucket{}, Models: []usageBucket{}}
	seen := map[string]bool{}
	days, models := map[string]usageBucket{}, map[string]usageBucket{}
	const pageSize, maxPages = 250, 12
	add := func(m map[string]usageBucket, key string, credit float64) {
		b := m[key]
		b.Name = key
		b.Requests++
		b.Credits += credit
		m[key] = b
	}
	fetched := 0
	for page := 1; page <= maxPages; page++ {
		res, err := s.call(cb, c, "POST", base+"/billing/meter/get-user-request-usage", map[string]any{"startTime": start, "endTime": end, "pageNum": page, "pageSize": pageSize})
		if err != nil {
			if page == 1 {
				return upstreamFailure(err)
			}
			out.Truncated = true
			break
		}
		var data struct {
			Total json.RawMessage
			Data  []usageRow
		}
		if json.Unmarshal(res.Data, &data) != nil || data.Data == nil {
			if page == 1 {
				return failure(502, "WorkBuddy 未返回用量数据")
			}
			out.Truncated = true
			break
		}
		fetched += len(data.Data)
		for _, row := range data.Data {
			if len(row.ID) == 0 || string(row.ID) == "null" || string(row.ID) == `""` || len(row.Time) < 10 {
				continue
			}
			day := row.Time[:10]
			if _, err := time.Parse("2006-01-02", day); err != nil {
				continue
			}
			key := string(row.ID) + "@" + row.Time
			if seen[key] {
				continue
			}
			seen[key] = true
			credit, valid := value(row.Credit)
			if !valid {
				credit = 0
				out.Truncated = true
			}
			model := strings.TrimSpace(row.Model)
			if model == "" {
				model = "未标记模型"
			}
			out.Requests++
			out.Credits += credit
			add(days, day, credit)
			add(models, model, credit)
			if limit > 0 {
				out.Details = append(out.Details, usageDetailRow{model, row.Time, credit, row.Client})
			}
		}
		total, known := value(data.Total)
		if known && float64(fetched) >= total {
			break
		}
		if len(data.Data) == 0 || (!known && len(data.Data) < pageSize) || page == maxPages {
			out.Truncated = (known && float64(fetched) < total) || (!known && len(data.Data) >= pageSize)
			break
		}
	}
	for _, b := range days {
		out.Days = append(out.Days, b)
	}
	for _, b := range models {
		out.Models = append(out.Models, b)
	}
	sort.Slice(out.Days, func(i, j int) bool { return out.Days[i].Name < out.Days[j].Name })
	sort.Slice(out.Models, func(i, j int) bool {
		a, b := out.Models[i], out.Models[j]
		if a.Credits != b.Credits {
			return a.Credits > b.Credits
		}
		return a.Name < b.Name
	})
	if limit > 0 {
		sort.SliceStable(out.Details, func(i, j int) bool { return out.Details[i].Time > out.Details[j].Time })
		out.Details = out.Details[:min(limit, len(out.Details))]
	}
	return reply(200, out)
}
