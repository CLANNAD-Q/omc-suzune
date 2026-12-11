# Oh My CPA 组件快照

- 原仓库：[WizisCool/oh-my-cpa](https://github.com/WizisCool/oh-my-cpa)
- 版本：`v0.4.22`，提交 `f3d8d39e80b5c57fb1cfedf4d1c7985cb46edff2`
- 来源目录：`apps/web/src/`。`shared/` 中保留原目录结构；原项目 [MIT 许可](./LICENSE) 随源码和构建产物保留。

复用的组件包括页头、面板、状态标签、筛选磁贴、标签栏、按钮、复选框、开关、分段选择、输入框、数字输入、下拉选择、表格、设置行、工具栏、空状态、折叠面板和确认弹窗。组件及其辅助样式随插件构建。

本地适配：

- `StatTiles.tsx` 保留上游布局、手机分段和选中逻辑，去掉本插件不需要的提示和滚动数字依赖；数字用 `Intl.NumberFormat`。
- `EntityCard` 保留卡片各区域和样式，用标准 `article` 渲染。`FileDropzone` 和 `SelectionBar` 保留宿主布局，并用插件已有的图标和按钮接入文件选择、焦点恢复与账号操作。
- `omc.css` 和 `patterns.css` 从上游 `index.css` 选取主题、共享布局和动效。`overview.css` 负责铃音自己的内容布局和响应式尺寸。
- 宿主主题桥在上一级目录，读取同源父页面的颜色变量与字体角色；不可访问时使用系统配色。不会访问宿主存储或凭据。
