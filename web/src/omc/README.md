# Oh My CPA 组件快照

- 原仓库：[WizisCool/oh-my-cpa](https://github.com/WizisCool/oh-my-cpa)
- 版本：`v0.4.22`，提交 `f3d8d39e80b5c57fb1cfedf4d1c7985cb46edff2`
- 来源目录：`apps/web/src/`。`shared/` 中保留原目录结构；原项目 [MIT 许可](./LICENSE) 随源码和构建产物保留。

未改动的组件及辅助文件：`PageHeader`、`Panel`、`StatusLabel`、`StatTiles.module.css`、`button`、`checkbox`、`segmented`、`selection-thumb`、`useIsPhoneViewport`、`utils`。

本地适配：

- `StatTiles.tsx` 保留上游布局、手机分段和选中逻辑，去掉本插件不需要的提示和滚动数字依赖；数字用 `Intl.NumberFormat`。
- `omc.css` 从上游 `index.css` 提取 Tailwind 主题、基础变量、选中滑块、页面标题和状态标签样式。不引入宿主布局的固定滚动容器。
- 宿主主题桥在上一级目录，读取同源父页面的颜色变量与字体角色；不可访问时使用系统配色。不会访问宿主存储或凭据。

Candy Eval 的 OMC 版作为集成方式的参考，未复制其业务代码或组件快照。
