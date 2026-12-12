package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode"
)

const poolLimit = 100

func records(raw json.RawMessage) ([]json.RawMessage, bool) {
	var list []json.RawMessage
	if json.Unmarshal(raw, &list) == nil && list != nil {
		return list, true
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return nil, false
	}
	if v := obj["accounts"]; len(v) > 0 {
		if json.Unmarshal(v, &list) != nil || list == nil {
			return nil, false
		}
		return list, true
	}
	// Older auth maps use provider keys. Only recognize WorkBuddy providers.
	for k, v := range obj {
		prefix, _, _ := strings.Cut(k, "#")
		if prefix != siteCN && prefix != siteIntl && prefix != "codebuddy" && prefix != "codebuddy-ai" {
			continue
		}
		var row map[string]json.RawMessage
		if json.Unmarshal(v, &row) != nil || row == nil {
			continue
		}
		// Normalize old records that specify the auth method under a provider key.
		if text(row["type"]) == "oauth" {
			row["type"] = marshal(prefix)
		}
		if len(row["site"]) == 0 && (prefix == siteIntl || prefix == "codebuddy-ai") {
			row["site"] = marshal(siteIntl)
		}
		list = append(list, marshal(row))
	}
	if len(list) > 0 {
		return list, true
	}
	return []json.RawMessage{raw}, true
}

func tokenRecord(raw json.RawMessage) (credential, bool) {
	var row map[string]json.RawMessage
	if json.Unmarshal(raw, &row) != nil || row == nil {
		return credential{}, false
	}
	var nested struct{ Auth map[string]json.RawMessage }
	_ = json.Unmarshal(row["auth_raw"], &nested)
	var profile map[string]json.RawMessage
	_ = json.Unmarshal(row["profile_raw"], &profile)
	fields := []map[string]json.RawMessage{row, nested.Auth, profile}
	pick := func(keys ...string) string {
		for _, m := range fields {
			for _, k := range keys {
				if v := text(m[k]); v != "" {
					return v
				}
			}
		}
		return ""
	}
	stamp := func(keys ...string) int64 {
		for _, m := range fields {
			for _, k := range keys {
				if t := humanTime(m[k]); !t.IsZero() {
					return t.UnixMilli()
				}
			}
		}
		return 0
	}
	pickID := func(keys ...string) string {
		if v := pick(keys...); v != "" {
			return v
		}
		for _, m := range fields {
			for _, k := range keys {
				var n json.Number
				if json.Unmarshal(m[k], &n) == nil && n != "" {
					return n.String()
				}
			}
		}
		return ""
	}
	uid := pickID("uid", "userId", "user_id")
	if typ := pick("type"); typ != "" && typ != siteCN && typ != siteIntl && typ != "codebuddy" && typ != "codebuddy-ai" {
		return credential{}, false
	}
	domain := strings.ToLower(pick("domain"))
	siteHint := strings.ToLower(pick("site", "oauth_provider", "variant", "realm", "type"))
	site := siteCN
	switch siteHint {
	case siteIntl, "codebuddy-ai", "ai", "intl", "international":
		site = siteIntl
	case "", siteCN, "codebuddy", "cn", "china":
		if domain == "www.workbuddy.ai" || domain == "workbuddy.ai" || domain == "www.codebuddy.ai" {
			site = siteIntl
		}
	default:
		return credential{}, false
	}
	if site == siteIntl {
		domain = "www.workbuddy.ai"
	} else {
		domain = "www.codebuddy.cn"
	}
	c := credential{Type: siteCN, Site: site, DomainSite: site, UID: uid, Domain: domain,
		Access: pick("access", "access_token", "accessToken"), Refresh: pick("refresh", "refresh_token", "refreshToken"),
		Expires: stamp("expires", "expiresAt", "expires_at"), RefreshExpires: stamp("refresh_expires", "refreshExpiresAt", "refreshExpires"),
		Name: pick("name", "nickname", "accountId"), Enterprise: pickID("enterprise_id", "enterpriseId"), TokenType: "Bearer"}
	c.Name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, c.Name)
	if len([]rune(c.Name)) > 100 {
		c.Name = string([]rune(c.Name)[:100])
	}
	clean := func(s string, n int) bool {
		return len(s) <= n && strings.IndexFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) < 0
	}
	return c, c.UID != "" && c.Access != "" && clean(c.UID, 128) && clean(c.Enterprise, 128) && clean(c.Access, 16384) && clean(c.Refresh, 16384)
}

func identity(c credential) string { return c.Site + "\x00" + c.UID + "\x00" + c.Enterprise }

func (s *service) importPool(body []byte) response {
	var req struct {
		Accounts json.RawMessage `json:"data"`
		Enable   bool            `json:"enable"`
	}
	if len(body) > 512<<10 || json.Unmarshal(body, &req) != nil {
		return failure(400, "导入文件不能超过 512 KiB")
	}
	rows, ok := records(req.Accounts)
	if !ok || len(rows) == 0 || len(rows) > poolLimit {
		return failure(400, "每批请提交 1–100 个账号的备份 JSON")
	}
	if !s.poolMu.TryLock() {
		return failure(409, "已有导入任务进行中")
	}
	defer s.poolMu.Unlock()
	files, err := readHost[struct {
		Files []struct {
			account
			Filename string `json:"name"`
		}
	}](s, "host.auth.list", struct{}{})
	if err != nil {
		return failure(502, "无法安全检查已有账号，未导入")
	}
	seen, names := map[string]bool{}, map[string]bool{}
	for _, f := range files.Files {
		names[f.Filename] = true
		if f.Provider != siteCN || f.Index == "" {
			continue
		}
		c, code, _ := s.credential(f.Index)
		if code != 0 {
			return failure(409, "已有 WorkBuddy 凭证无法读取，未导入以免重复")
		}
		seen[identity(c)] = true
	}
	summary := map[string]int{"added": 0, "duplicate": 0, "invalid": 0, "failed": 0, "disabled": 0}
	for _, raw := range rows {
		c, ok := tokenRecord(raw)
		if !ok {
			summary["invalid"]++
			continue
		}
		k := identity(c)
		if seen[k] {
			summary["duplicate"]++
			continue
		}
		c.Disabled = !req.Enable || (c.Expires > 0 && c.Expires <= s.now().UnixMilli())
		hash := sha256.Sum256([]byte(k))
		name := fmt.Sprintf("workbuddy-import-%x.json", hash[:12])
		if names[name] {
			summary["duplicate"]++
			continue
		}
		if _, err := s.host("host.auth.save", map[string]any{"name": name, "json": c}); err != nil {
			summary["failed"]++
			continue
		}
		names[name], seen[k] = true, true
		summary["added"]++
		if c.Disabled {
			summary["disabled"]++
		}
	}
	return reply(200, summary)
}

func (s *service) exportPool(body []byte) response {
	var req struct {
		Confirm      bool
		Index        string   `json:"auth_index"`
		Indexes      []string `json:"auth_indexes"`
		AllowPartial bool     `json:"allow_partial"`
	}
	if len(body) > 16384 || json.Unmarshal(body, &req) != nil || !req.Confirm {
		return failure(400, "需要明确确认导出（包含登录令牌）")
	}
	indexes := map[string]bool{}
	for _, i := range req.Indexes {
		if i == "" || len(i) > 128 {
			return failure(400, "账号索引无效")
		}
		indexes[i] = true
	}
	if req.Index != "" {
		if len(req.Index) > 128 {
			return failure(400, "账号索引无效")
		}
		indexes[req.Index] = true
	}
	if req.AllowPartial && len(indexes) == 0 {
		return failure(400, "部分备份需要指定账号")
	}
	if len(indexes) > poolLimit {
		return failure(400, fmt.Sprintf("单次最多导出 %d 个账号", poolLimit))
	}
	rows, err := s.poolRows()
	if err != nil {
		return failure(502, "无法读取账号列表")
	}
	out := make([]map[string]any, 0)
	matched := map[string]bool{}
	for _, row := range rows {
		if len(indexes) > 0 && !indexes[row.Index] {
			continue
		}
		// Without an explicit selection every WorkBuddy account is exported, so
		// this path is intentionally not bounded by poolLimit.
		c := row.credential
		if !c.usable() {
			if len(indexes) == 0 {
				return failure(409, "某个凭证不可读，未生成不完整的备份")
			}
			continue
		}
		matched[row.Index] = true
		variant := "cn"
		if c.Site == siteIntl {
			variant = "ai"
		}
		out = append(out, map[string]any{"uid": c.UID, "nickname": row.Label, "variant": variant, "site": c.Site, "domain": c.Domain,
			"access_token": c.Access, "refresh_token": c.Refresh, "token_type": "Bearer", "expiresAt": c.Expires, "refreshExpiresAt": c.RefreshExpires, "enterpriseId": c.Enterprise})
	}
	if len(out) == 0 {
		return failure(404, "没有可导出的 WorkBuddy 账号")
	}
	missing := len(indexes) - len(matched)
	if missing > 0 && !req.AllowPartial {
		return reply(409, map[string]any{"error": "部分选中账号已不存在或凭证不可读", "missing": missing, "available": len(out)})
	}
	payload := map[string]any{"accounts": out}
	if missing > 0 {
		payload["missing"] = missing
	}
	output := reply(200, payload)
	output.Headers.Set("Content-Disposition", `attachment; filename="workbuddy-`+s.now().UTC().Format("20060102-150405")+`.json"`)
	return output
}

func expired(c credential, now time.Time) bool { return c.Expires > 0 && c.Expires <= now.UnixMilli() }
