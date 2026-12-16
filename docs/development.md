# 构建、测试与发布

适配 CLIProxyAPI `v8.1.17`（C ABI v1）和 Oh My CPA `v0.4.22`。后端使用 `go.yaml.in/yaml/v3` 解析注册和热更新时收到的 `config_yaml`。前端构建需要 Node.js 20+，发布时嵌入静态文件，运行时不需要 Node。

## 构建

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
CGO_ENABLED=1 go build -trimpath -tags cshared -buildmode=c-shared -ldflags="-s -w" -o omc-suzune-v0.1.10.so .
```

在 Linux amd64 上用 Go 和 C 编译器构建 `.so`；macOS 产出 `.dylib`，Windows 产出 `.dll`。

模块只有根包，所以用 `go test .` / `go vet .`：`./...` 会进入 `web/node_modules` 里第三方 npm 包自带的 Go 文件。

## 前端检查

- `npm run check` — TypeScript 类型检查（含 React 面板）。
- `npm run check:js` — 用已安装的 TypeScript 对无 DOM 依赖的 JS 模块做 `--checkJs` 严格检查。
- `npm run lint` — ESLint（TypeScript/React 规则，配置见 [web/eslint.config.mjs](../web/eslint.config.mjs)，跳过 `src/omc/` 里的上游组件快照与构建产物）。
- `npm run test:unit` — `node --test` 验证纯逻辑（时间／数字校验、标签切换、历史投影、批量目标筛选、计划归一化），不需要浏览器。
- `npm run test:browser` — 浏览器测试，需要本机安装 Chrome 或 Edge；macOS 若未自动发现，请设置 `CHROME_PATH`。
- `npm run build` — 从 `web/src/` 生成 `web/app.js` 与 `web/style.css`（提交入库，CI 会校验与源码一致）。

## 预览与冒烟

- `node test/preview.mjs` 启动宿主主题预览（合成账号），可切换深浅色。
- 在 Linux Docker 主机以管理员权限运行 `sh test/smoke.sh ./omc-suzune-v0.1.10.so`，用断网的临时 CPA 容器验证插件加载、鉴权、脱敏、导入导出和后台计划。脚本总会把产物以 `omc-suzune.so` 复制进插件目录，因为 CPA 从文件名推导插件 id；smoke 默认使用 CPA `v8.1.17` 镜像，可通过第二个参数覆盖。

## CI

发布工作流会校验提交的前端产物，运行类型检查、`check:js`、ESLint、单元测试、浏览器测试与原生 smoke；`golangci-lint`（`govet`、`ineffassign`、`misspell`、`unused`，配置见 [.golangci.yml](../.golangci.yml)）是发布门槛；发布必须等待构建和 lint 全部成功。

## 发布

推送 `v*` 标签（例如 `git tag v0.1.10 && git push origin v0.1.10`）会触发 [.github/workflows/release.yml](../.github/workflows/release.yml)，自动构建并发布 Linux `amd64` 产物（`.zip` 与 `.tar.gz`）和 `checksums.txt`，按 CPA 商店要求的 `<id>_<version>_linux_amd64.zip` 格式发布 GitHub Release；其他平台（Linux `arm64`、Windows、macOS）可按需本地构建。

版本号需要与标签一致：`plugin.go` 的 `version` 常量、[registry.json](../registry.json) 的 `version` 字段由测试保证一致。
