# 来源与致谢

本文件记录「铃音」（`omc-suzune`）的功能来源、致谢与许可事项。它是源码文档，不参与插件品牌、界面文案和发布元数据；侧栏名称、页面标题、插件 ID 与发布信息均使用本项目自有命名（铃音 / Suzune / `omc-suzune`）。

## Oh My CPA UI

The account overview incorporates selected components and styles from Oh My CPA `v0.4.22`. The exact revision, retained files, and local adaptations are listed in the [component snapshot](web/src/omc/README.md). The original [MIT notice](web/src/omc/LICENSE) is carried in the source tree and embedded assets.

## 功能设计来源

功能设计、积分与用量口径、活动协议参考自 [wbkit](https://github.com/zseeu1/wbkit)，致谢其作者。该仓库**不是**本插件的项目地址，也不代表本插件为其发行版；本插件的发布仓库为 `https://github.com/CLANNAD-Q/omc-suzune`。

参考范围仅限于：

- 账号汇总、地区筛选与视图形态的产品思路；
- 个人积分包与到期时间的展示口径；
- 官方 1／7／30 天用量的统计与分页扫描方式；
- 签到、成长任务、领养与派猫旅行的活动协议理解。

现有业务代码的逐模块来源核查仍待完成；功能致谢不代替来源核查。

## 第三方依赖

- [omc-workbuddy-oauth](https://github.com/omc-community/omc-workbuddy-oauth)：OAuth 与凭证格式的既有实现，本插件只读写其凭证存储，不修改其流程。
- [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)：插件 ABI 与宿主管理回调。

以上均通过运行时接口交互，本仓库不包含其代码。

## 许可

See [LICENSE](LICENSE) for this project. Bundled third-party code keeps its respective license notices. The `wbkit` license is MIT at the two checked commits (`0324a3a001a15404a6b6bd39573a35f1b5228d89`, `5aace0837e9a47c3d4c1633c17858619b58fa2ef`); those checks do not establish which revision was originally referenced.

## 商标与命名

- **铃音**、**Suzune**、**`omc-suzune`** 为本项目自有命名，可用于侧栏、页面标题、插件 ID 与发布信息。
- **WorkBuddy**、**CodeBuddy** 等名称为其各自权利人所有，本插件仅在功能说明中用于描述所管理的账号与活动（例如"管理 WorkBuddy 的账号、积分与活动"），不用于品牌、标识或发布渠道，也不暗示任何隶属、授权或背书关系。
- **Oh My CPA**、**CLIProxyAPI** 为宿主项目名称，本插件以其插件形态运行，同样不暗示隶属关系。
