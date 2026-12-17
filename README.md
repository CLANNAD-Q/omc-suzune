<p align="center"><img src="docs/mark.png" width="200" alt="铃音"></p>

<h1 align="center">铃音 · Suzune</h1>

<p align="center">Oh My CPA / CLIProxyAPI 的 WorkBuddy 账号、积分与活动管理插件</p>

## 功能介绍

- **账号总览** — 按地区和登录状态筛选，查看积分余额、读取时间及 7 天内到期金额，支持导出积分报表。
- **账号池** — 批量探活、选择性导出和增量导入账号备份，支持密码加密。按地区、UID 与组织去重，新账号默认停用。
- **用量与目录** — 按账号、日期和模型汇总 1／7／30 天官方用量；单账号可展开最近 100 条已读明细，并查看路由模型和官方套餐。
- **每日活动** — 国内版和国际版个人账号均支持签到；成长任务接取／官方进度同步／达标领奖、领养和旅行仅支持国内版。
- **定时执行** — 按账号选择每日签到和成长领奖，另可设置猫猫旅行间隔。默认全部关闭，使用北京时间。
- **可恢复** — 状态文件损坏会自动备份重建，界面提供「清空记录」重置计划与历史。

## 安装

把对应平台的库文件放进 CPA 的 `plugins/<os>/<arch>/`（文件名保持 `omc-suzune.so`、`omc-suzune.dll` 或 `omc-suzune.dylib`），然后在现有配置里启用：

```yaml
plugins:
  enabled: true
  configs:
    omc-suzune:
      enabled: true
```

加载后从 OMC 侧栏打开「铃音」。需要与 `omc-workbuddy-oauth` 一起使用。

在「自动活动」的「参与账号」中，分别勾选每个账号的「签到」和「领奖」，设置时间后点「保存计划」。国内版和国际版个人账号均可签到。领奖仅适用于国内版个人账号，只领取已达标的成长奖励，不自动接任务。

已停用账号需单独勾选。登录有效且未受限时可执行所选活动，期间和完成后均保持停用，不参与模型请求分发，不改变路由和优先级。

在 Oh My CPA 的插件管理中打开「配置铃音」，可调整积分和今日用量的自动读取、刷新间隔、缓存时间、请求间隔、账本保留天数及调试日志。所有选项均可留空使用默认值。打开铃音顶部的「生效配置」可核对当前参数。[查看配置与账本恢复说明](docs/usage.md#插件配置)

## 更多

- 使用与运维（状态路径、恢复、调试开关、商店订阅）：[docs/usage.md](docs/usage.md)
- 构建、测试与发布：[docs/development.md](docs/development.md)
- 变更记录：[CHANGELOG.md](CHANGELOG.md)
- 致谢、许可与商标：[NOTICE.md](NOTICE.md)

## 贡献者

<a href="https://github.com/CLANNAD-Q/omc-suzune/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=CLANNAD-Q/omc-suzune" alt="Contributors" />
</a>

感谢提出功能建议与问题反馈的朋友：[@MagnetOscar](https://github.com/MagnetOscar)（[#2](https://github.com/CLANNAD-Q/omc-suzune/issues/2)）。
