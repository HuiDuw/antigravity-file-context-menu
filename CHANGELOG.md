# 更新日志 (Changelog)

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范与语义化版本号（[Semantic Versioning](https://semver.org/lang/zh-CN/)）。

## [0.5.0] - 2026-12-06

### 新增
- **一键自动重启重装（`reapply` / `install --restart`）**：上游客户端自动更新后只需一行 `node bin/cli.js reapply`（或 `npm run reapply`），自动继承上次菜单预设与语言偏好、安全退出运行中的客户端进程、刷新独立备份并重装补丁，最后自动重启客户端。
- **更多编辑器与全系行号精准跳行**：新增自动探测 **VS Code Insiders** 与 **Windsurf**；行号跳转全面覆盖 VS Code、VS Code Insiders、Cursor、Windsurf、Trae（`--goto file:line[:col]`）、Sublime Text（`file:line[:col]`）与 Notepad++（`-n<line> -c<col>`）。
- **全链路主进程双语化与「另存为」过滤器**：「另存为」对话框按源文件扩展名自动生成优先文件类型过滤器；主进程操作反馈、错误提示、磁盘权限错误与保存对话框在英文界面下全面输出自然英文文案。
- **`doctor` 诊断增强**：新增 `~/.agy-file-menu.json` 配置文件结构校验（定位 JSON 语法错误）与已探测应用及行号跳行能力清单输出。
- **更多现代文本文件支持**：「复制文件内容」新增 `.vue`、`.svelte`、`.astro`、`.graphql`、`.proto`、`.prisma`、`.kt`、`.swift`、`.dart`、`.lua`、`.r`、`.tex`、`Dockerfile`、`Makefile` 等文本扩展名直接支持。

### 性能优化
- **菜单弹出加速**：主进程新增 60 秒 TTL 应用探测缓存（`detectInstalledAppsCached`），并将文件/应用图标解析（`app.getFileIcon`）改为 `Promise.all` 并行执行，显著降低首次右键弹出延迟。

## [0.4.0] - 2026-12-01

### 新增
- **原生应用与文件图标菜单**：新增 `agy-file-menu:show-menu` 通道，使用 `app.getFileIcon` 为「在默认应用中打开」及「打开方式」子菜单展示真实 Windows 系统图标。
- **更多 Windows 常用软件与全盘探测**：扩展支持 Microsoft Word / Excel / PowerPoint、WPS Office、Adobe Acrobat、Typora、Trae、Sublime Text，并支持通过 `PATH` 环境变量与 Windows `App Paths` 注册表全盘探测非 C 盘安装的编辑器与常用软件，按文件扩展名智能排序。
- **用户自定义配置**：支持 `~/.agy-file-menu.json`，可自定义 `customApps` 打开方式与 `extraBlockedExts` 安全黑名单。
- **源码行号精准跳行**：支持从 `file://` 锚点、React Props 行号字段与展示文本括号形式三重兜底提取行号；带 `#L10` / `:12:4` 的源码在「打开方式」选择 VS Code 或 Cursor 时自动显示行号并以 `--goto` 精准定位。
- **智能「另存为」目录**：内部 `.gemini/antigravity/brain` 产物自动默认落入「下载 / 桌面」目录，并记忆同一会话中上次保存的目标目录。
- **中英文双语自动切换**：新增 `--lang auto|zh|en`（默认 `auto` 自动检测客户端汉化或系统语言）。

### 修复
- **防过时备份陷阱**：客户端上游自动更新后重装补丁时自动刷新独立备份；执行 `uninstall --from-backup` 时校验备份版本一致性，默认拦截跨版本误还原。

## [0.3.0] - 2026-12-01

### 新增
- 右键菜单默认升级为对齐 **Codex** 风格（打开文件 / 在默认应用中打开 / 打开方式 / 另存为 / 复制路径 / 复制文件内容 / 在资源管理器中打开）。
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
