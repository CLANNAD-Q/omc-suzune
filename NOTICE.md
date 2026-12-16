# 来源与致谢

本文件记录「铃音」（`omc-suzune`）的功能来源、致谢与许可事项。它是源码文档，不参与插件品牌、界面文案和发布元数据；侧栏名称、页面标题、插件 ID 与发布信息均使用本项目自有命名（铃音 / Suzune / `omc-suzune`）。

## Oh My CPA UI

The account overview incorporates selected components and styles from Oh My CPA `v0.4.22`. The exact revision, retained files, and local adaptations are listed in the [component snapshot](web/src/omc/README.md). The original [MIT notice](web/src/omc/LICENSE) is carried in the source tree and embedded assets.

## YAML 配置解析

后端使用 `go.yaml.in/yaml/v3` 解析 CPA 提供的插件配置。[许可与版权声明](third_party/go-yaml.txt)随前端资源嵌入插件动态库。

## 功能设计来源

功能设计、积分与用量口径、活动协议参考自 [wbkit](https://github.com/zseeu1/wbkit)，致谢其作者。该仓库**不是**本插件的项目地址，也不代表本插件为其发行版；本插件的发布仓库为 `https://github.com/CLANNAD-Q/omc-suzune`。

参考范围仅限于：

- 账号汇总、地区筛选与视图形态的产品思路；
- 个人积分包与到期时间的展示口径；
- 官方 1／7／30 天用量的统计与分页扫描方式；
- 签到、成长任务、领养与派猫旅行的活动协议理解。

已按模块核对当前业务代码与 wbkit 的两个可见提交（`0324a3a001a15404a6b6bd39573a35f1b5228d89`、`5aace0837e9a47c3d4c1633c17858619b58fa2ef`）：

| 模块 | 核对内容 | 结论 |
|---|---|---|
| `workbuddy.go` | WorkBuddy 域名、认证头、billing/activity 端点 | 协议口径一致；Go 版为独立实现，请求封装、UA 和错误映射与 wbkit 不同 |
| `billing.go` | 积分包、用量分页、字段名与脱敏 | 统计口径参考 wbkit；Go 版按 CPA 回调和本插件 API 重写 |
| `activities.go`、`tasks.go` | 签到、旅行、领养、成长任务状态机 | 端点与活动协议参考 wbkit；Go 版为单账号管理接口的独立实现 |
| `catalog.go` | 套餐摘要与模型目录 | 使用与 wbkit 相同的资源摘要端点，展示结构为本地实现 |
| `pool.go` | 导入/导出、地区/UID/组织去重 | 导入格式和去重口径参考 wbkit；Go 版独立实现 |
| `schedule.go` | 自动活动、槽位、状态持久化 | 参考 wbkit 的 schedule/travel 思路；Go 版使用本地 JSON 状态和 CPA 凭证 |

核查未发现逐行复制的 JavaScript 代码。由于无法回溯最初参考的具体版本，以上结论以当前可见的两个提交为基准；功能致谢不代替上述来源核查。

## 第三方依赖

- [omc-workbuddy-oauth](https://github.com/omc-community/omc-workbuddy-oauth)：OAuth 与凭证格式的既有实现，本插件只读写其凭证存储，不修改其流程。
- [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)：插件 ABI 与宿主管理回调。

以上均通过运行时接口交互，本仓库不包含其代码。

## 项目图标

项目图标使用 Pixiv 作品《Lain》（作者：Deimiler，作品 ID：`151538024`）的像素画截图/衍生版本，来源：[pixiv.net/artworks/151538024](https://www.pixiv.net/artworks/151538024)。

该角色和图像版权归原作者及相关权利人所有。本项目仅在插件侧栏、页面图标和商店元数据中作为标识使用，不代表获得授权、隶属关系或背书。若公开分发或商业使用，请先取得原作者许可，或替换为有明确授权的图标。

## 许可

See [LICENSE](LICENSE) for this project. Bundled third-party code keeps its respective license notices.

### wbkit MIT license

wbkit is MIT licensed at both checked commits (`0324a3a001a15404a6b6bd39573a35f1b5228d89`, `5aace0837e9a47c3d4c1633c17858619b58fa2ef`). The copyright and permission notice is reproduced below:

```text
MIT License

Copyright (c) 2026 zseeu1

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 商标与命名

- **铃音**、**Suzune**、**`omc-suzune`** 为本项目自有命名，可用于侧栏、页面标题、插件 ID 与发布信息。
- **WorkBuddy**、**CodeBuddy** 等名称为其各自权利人所有。账号卡片中的 WorkBuddy 图标用于识别账号所属服务，素材取自 [WorkBuddy 官网](https://www.workbuddy.cn/) 的站点图标，图标权利归其权利人所有。
- **Oh My CPA**、**CLIProxyAPI** 为宿主项目名称，本插件以其插件形态运行，同样不暗示隶属关系。
