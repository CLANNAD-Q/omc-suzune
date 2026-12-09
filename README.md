# 铃音 · Suzune

> 今天的值日做完了，猫猫还没回来。

铃音（`omc-suzune`）是 Oh My CPA / CLIProxyAPI 的 WorkBuddy 账号、积分与活动管理插件。与 `omc-workbuddy-oauth` 配合使用，不注册新供应商、不替换 OAuth，也不改模型路由。

- 汇总现有 WorkBuddy 账号、国内／国际筛选、卡片／紧凑视图、个人积分包和到期时间。
- 账号池支持选择性导出、探活，以及从 wb-switch、旧 Magpie 或 CPA JSON 批量导入。按地区、UID 和组织去重，默认导入为停用，不覆盖已有账号。导出的 JSON 含登录令牌，请按密码保管；勾选导出一次最多 100 个账号，未勾选时导出全部 WorkBuddy 账号（不受 100 上限限制）。
- 查看 CPA 路由模型与官方模型／套餐目录；官方 1／7／30 天用量按日和模型汇总，可展开最近 100 条已读取的请求明细，不返回提示词或原文。单次最多扫描 3,000 条，未读完会标注；接口允许一次取 0–250 条明细，界面固定取 100 条。
- 国内个人账号支持单账号／批量签到、成长任务接取和达标领奖、主动同意领养协议并尝试领养、派猫旅行和到达领奖。验证码和活动限制交给 WorkBuddy 官方客户端，不生成对话或虚构活跃。
- 支持按北京时间定时签到、同步成长、周期性推进已领养猫猫的旅行；默认全部关闭。同一账号同一时段最多执行一次，最近 150 条结果持久化。自动旅行不会替用户同意领养协议。企业积分参见 OAuth 凭证页。

账号凭据仍由 CPA 管理；导入只写 CPA 凭证存储，不复制到插件状态，续签由原 OAuth 插件负责。活动配置和记录默认保存在操作系统用户配置目录下的 `omc-suzune/state.json`，也可用 `OMC_SUZUNE_STATE_PATH` 指定绝对路径；旧版 `plugins/omc-suzune-state.json` 会自动沿用。状态不包含令牌。若状态文件损坏，插件会把它改名保留为 `state.json.corrupt-<时间戳>` 并重建默认配置，界面会提示保留的文件名；「自动活动」页的「清空记录」可主动丢弃计划、历史和时段占位。设置 `OMC_SUZUNE_DEBUG=1` 可在 CPA 日志中看到插件的诊断输出。浏览器使用已登录的 OMC 会话，CPA 的公开资源路由只提供静态文件。

## 构建与验证

适配 CLIProxyAPI `v8.1.17`（C ABI v1）和 Oh My CPA `v0.4.22`。后端无第三方 Go 依赖；前端构建需要 Node.js 20+，依赖只用于构建，发布时嵌入静态文件，运行时不需要 Node。

```sh
cd web
npm ci
npm run check
npm run check:js
npm run lint
npm run test:unit
npm run build
npm run test:browser
cd ..

test -z "$(gofmt -l $(git ls-files '*.go'))"
go test .
go vet .
CGO_ENABLED=1 go build -trimpath -tags cshared -buildmode=c-shared -ldflags="-s -w" -o omc-suzune-v0.1.3.so .
```

模块只有根包，所以用 `go test .` / `go vet .`：`./...` 会进入 `web/node_modules` 里第三方 npm 包自带的 Go 文件。`npm run test:unit` 直接以 `node --test` 验证 `web/src/ui/state.js`、`web/src/pool/model.js` 与 `web/src/settings/model.js` 里的纯逻辑（时间／数字校验、标签切换、历史投影、批量目标筛选、计划归一化），不需要浏览器。`npm run check:js` 用已安装的 TypeScript 对这些无 DOM 依赖的 JS 模块做 `--checkJs` 严格检查；`npm run lint` 运行 ESLint（TypeScript/React 规则，配置见 [web/eslint.config.mjs](web/eslint.config.mjs)，跳过 `src/omc/` 里的上游组件快照与构建产物）。React 面板由 `npm run check` 覆盖。`npm run build` 会从 `web/src/` 生成 `web/app.js` 和 `web/style.css`。CI 另跑一个 `golangci-lint` 任务（`govet`、`ineffassign`、`misspell`、`unused`），配置见 [.golangci.yml](.golangci.yml)；该任务目前是建议性的，变绿后再加入发布依赖。`node test/preview.mjs` 启动宿主主题预览（合成账号），可切换深浅色。浏览器测试需要本机安装 Chrome 或 Edge；macOS 若未自动发现，请设置 `CHROME_PATH`。在 Linux Docker 主机以管理员权限运行 `sh test/smoke.sh ./omc-suzune-v0.1.3.so`，用断网的临时 CPA 容器验证插件加载、鉴权、脱敏、导入导出和后台计划（CPA 从文件名推导插件 id：`<id>[-v<版本>].so`，所以脚本总会以 `omc-suzune.so` 复制进插件目录）；smoke 默认使用 CPA `v8.1.17` 镜像，可通过第二个参数覆盖。发布工作流会校验提交的前端产物，并运行单元测试、浏览器测试与原生 smoke；Windows 任务单独跑 `go test`，因为 `MoveFileExW` 的状态替换路径只在 Windows 上生效。

在 Linux amd64 上用 Go 和 C 编译器构建 `.so`。将产物放入 CPA 的 `plugins/linux/amd64/`，在现有配置的 `plugins.configs` 下启用 `omc-suzune`，不要替换整个 `plugins` 段：

```yaml
plugins:
  enabled: true
  configs:
    omc-suzune:
      enabled: true
```

加载后从 OMC 侧栏打开「铃音」。直接访问 CPA 的静态页面不提供独立的管理密钥输入。

## 插件商店关联与发布

- 仓库地址：`https://github.com/CLANNAD-Q/omc-suzune`
- 推送 `v*` 标签（例如 `git tag v0.1.3 && git push origin v0.1.3`）会触发 [.github/workflows/release.yml](.github/workflows/release.yml)，自动构建 Linux（`amd64`/`arm64`）、macOS（`amd64`/`arm64`）和 Windows（`amd64`）产物，并按 CPA 商店要求的 `<id>_<version>_<os>_<arch>.zip` 格式发布 GitHub Release 与 `checksums.txt`。
- **自建源订阅**：可在 CPA 的 `plugins.store-sources` 中添加 `https://raw.githubusercontent.com/CLANNAD-Q/omc-suzune/main/registry.json` 直接检索本插件。
- **提交到社区商店**：将 [registry.json](registry.json) 中 `plugins` 数组的条目合入 [omc-community/omc-plugins](https://github.com/omc-community/omc-plugins) 的 `community.json` 并发起 PR，合并后所有开启默认社区源的 OMC 用户均可直接搜索安装。

## 依赖与致谢

- [omc-workbuddy-oauth](https://github.com/omc-community/omc-workbuddy-oauth)：现有 OAuth 与凭证格式。
- [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)：插件 ABI 及管理宿主回调。

功能设计来源、第三方致谢、许可与商标说明见 [NOTICE.md](NOTICE.md)。
