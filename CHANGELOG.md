# 更新日志 (Changelog)

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范与语义化版本号（[Semantic Versioning](https://semver.org/lang/zh-CN/)）。

## [0.3.0] - 2026-12-01

### 新增
- 右键菜单默认升级为对齐 **Codex** 风格：
  - **打开文件**（触发应用内右侧预览）
  - **在默认应用中打开**（调用 Windows 默认关联应用，缺关联时唤起系统「打开方式」）
  - **打开方式 ▸**（自动探测本机 VS Code、Cursor、Notepad++、记事本、Microsoft Edge、Google Chrome，并支持「选择其他应用...」）
  - **另存为...**（原生保存对话框快速导出，完成后支持直接定位保存目标）
  - **复制路径** / **复制文件内容**（支持 ≤ 5 MiB 文本与 ≤ 20 MiB 图片位图）
  - **在资源管理器中打开**
- CLI `install` 命令新增 `--minimal` 标志，保留首版两项精简菜单兼容模式。
- 新增 `src/core/open-with.js` 与 `test/open-with.test.js`，强化脚本（仅限编辑器查看源码）与二进制可执行文件安全防护。

## [0.2.0] - 2026-12-01

### 修复与升级
- 升级为 **Main World 同步拦截 + Nonce 安全桥接** 架构，解决 Antigravity 2.0 React 文件芯片无 `href` 时同步拦截慢半拍导致弹出官方 `Copy` 气泡的问题。
- 适配 `data-markdown-root`、`data-markdown-virtualized`、`data-cos-artifact`、`data-diff-type` 等真实容器特征，支持点击芯片内 `<svg>` 图标与 `react-markdown` Fiber 结构，并加入块级防串台边界控制。

## [0.1.0] - 2026-12-01

### 新增
- 初版发布：纯 Node.js 零外部依赖 ASAR 编解码与流式 SHA256 完整性重打包器。
- 支持普通文件右键「打开文件」「打开文件位置」、特殊路径（中文/空格/`#`/`%23`）与行号锚点解析、多工作区同名文件防歧义子菜单、可执行文件安全拦截、`Shift+F10` 键盘无障碍及滚屏/焦点还原。
- 支持与社区中文汉化补丁 `antigravity-chinese` 和平共存（独立标记与独立备份 `app.asar.agy-fcm.bak`）。
