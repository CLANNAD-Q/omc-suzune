# 使用与运维

铃音（`omc-suzune`）与 `omc-workbuddy-oauth` 配合使用：不注册新供应商、不替换 OAuth、不改模型路由。账号凭据仍由 CPA 管理，导入只写 CPA 的凭证存储，续签由原 OAuth 插件负责。

## 账号与账号池

- 账号页汇总 CPA 里已有 WorkBuddy 账号，支持国内／国际筛选与卡片／紧凑视图。
- 批量探活、批量签到、批量同步成长只对「已勾选且未停用」的账号生效；签到/成长仅限国内个人账号，探活覆盖国际账号。
- 导入支持 wb-switch、旧 Magpie、CPA JSON；按地区、UID 与组织去重，不覆盖已有账号，默认导入为停用状态。单次 1–100 个。
- 导出包含登录令牌，请按密码保管：勾选导出一次最多 100 个账号，未勾选时导出全部 WorkBuddy 账号（不受 100 上限限制）。

## 用量与目录

- 官方用量按北京时间自然日聚合 1／7／30 天，按日与按模型两个视角汇总。
- 详情可展开最近 100 条已读取的请求（时间、模型、积分、客户端），不返回提示词或原文；接口允许一次取 0–250 条。
- 单次最多扫描 3,000 条记录，未读完会在结果里标注。

## 活动

- 支持单账号／批量签到、成长任务接取与达标领奖、主动同意领养协议并尝试领养、派猫旅行与到达领奖。
- 验证码和活动限制交给 WorkBuddy 官方客户端处理；插件不生成对话、不虚构活跃。
- 自动旅行不会替用户同意领养协议；企业积分请到 OAuth 凭证页查看。

## 定时任务

- 「自动活动」页可开启每日签到、每日成长、猫猫旅行，时间均为北京时间，默认全部关闭。
- 同一账号同一时段最多执行一次；最近 150 条结果持久化，可在页面查看与刷新。
- 支持清空记录：删除已保存的计划、执行历史与时段占位。

## 状态与恢复

- 活动配置和记录默认保存在操作系统用户配置目录下的 `omc-suzune/state.json`。
- 可用 `OMC_SUZUNE_STATE_PATH` 指定绝对路径；旧版 `plugins/omc-suzune-state.json` 会自动沿用。
- 状态不包含令牌。文件损坏时会改名保留为 `state.json.corrupt-<时间戳>` 并重建默认配置，界面会提示保留的文件名；计划字段非法会就地修复并保留历史。
- 状态文件权限为 `600`。
- 设置 `OMC_SUZUNE_DEBUG=1` 可在 CPA 日志中看到插件的诊断输出（默认静默）。

## 入口与权限

浏览器使用已登录的 OMC 会话；CPA 的公开资源路由只提供静态文件。直接访问 CPA 的静态页面不提供独立的管理密钥输入。

## 插件商店

- 仓库地址：`https://github.com/CLANNAD-Q/omc-suzune`
- 自建源订阅：在 CPA 的 `plugins.store-sources` 中加入 `https://raw.githubusercontent.com/CLANNAD-Q/omc-suzune/main/registry.json`，即可直接检索本插件。
- 提交社区商店：把 [registry.json](../registry.json) 中 `plugins` 数组的条目合入 [omc-community/omc-plugins](https://github.com/omc-community/omc-plugins) 的 `community.json` 并发起 PR。

## 升级

- 商店更新：OMC 面板内更新，CPA 会异步 reload 配置，通常无需手动重启。
- 手动替换：解压对应平台的发布包，把库文件放到 `plugins/<os>/<arch>/`。文件名必须是 `<id>[-v<版本>].so` 形式（如 `omc-suzune.so`、`omc-suzune-v0.1.3.so`），否则 CPA 推导出的插件 id 不会匹配 `plugins.configs` 里的 `omc-suzune`。CPA 不监听插件目录，替换后需要重启。
- 旧状态文件可直接沿用，无需迁移。
