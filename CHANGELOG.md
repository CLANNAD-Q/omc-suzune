# 变更记录

本文件记录铃音（`omc-suzune`）的用户可见变化，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## 0.1.3 — 2026-12-09

### 修复

- 官方返回 200 且成功但省略 `code` 字段时，签到、旅行与领养不再误报「未确认成功」。
- 状态文件损坏或计划字段非法时不再让自动任务永久 503：损坏文件会保留为 `state.json.corrupt-<时间戳>` 并重建默认配置，非法的计划值会就地修复，保留历史与时段占位。
- 原生 smoke 任务修正插件文件名：CPA 由文件名推导插件 id（`<id>[-v<版本>].so`），此前 CI 构建的 `omc-suzune-smoke.so` 从未被加载。
- 同一 UID 出现在国内／国际／企业凭证上时，签到去重、并发锁和旅行冷却不再互相串扰。
- 账号池导出改用一次账号列表读取，避免逐账号重复读取凭证。
- 时段占位写满时改为清理已失效的占位，不再随机丢弃当前占位。

### 新增

- 「自动活动」页的「清空记录」按钮（`POST /v0/management/plugins/omc-suzune/settings/reset`），可丢弃计划、历史与时段占位。
- 状态恢复提示：界面显示被保留的损坏文件名称。
- `OMC_SUZUNE_DEBUG=1` 时输出插件诊断日志，panic 不再静默。
- 纯逻辑单元测试（`npm run test:unit`）、`--checkJs` 严格检查（`npm run check:js`）、ESLint（`npm run lint`，跳过上游组件快照）、商店清单版本一致性测试与 Windows 原生测试任务。
- `.golangci.yml` 与 golangci-lint 任务（`govet`、`ineffassign`、`misspell`、`unused`），发布依赖该任务通过。

### 变更

- 「账号池」与「自动活动」面板迁入 React，纯逻辑拆到 `web/src/ui/state.js`、`web/src/pool/model.js` 与 `web/src/settings/model.js`；界面、DOM id 与可访问性契约保持不变。
- 状态读写改为按文件签名缓存，避免每次操作都重新解析整份 JSON。
- 插件卸载与重载会先停止调度协程，并给正在执行的 tick 最多 10 秒收尾。
- 发布资产在所有平台同时提供 `.zip` 与 `.tar.gz`。

## 0.1.2

- 初始公开版本：WorkBuddy 账号总览、积分包、官方用量、账号池导入导出与探活。
- 国内个人账号签到、成长任务接取／领奖、领养与猫猫旅行，支持按北京时间定时执行。
- 活动配置与最近 150 条执行记录持久化，默认全部关闭。
