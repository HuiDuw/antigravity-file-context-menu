# antigravity-file-context-menu

[![CI](https://github.com/HuiDuw/antigravity-file-context-menu/actions/workflows/ci.yml/badge.svg)](https://github.com/HuiDuw/antigravity-file-context-menu/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org/)

为 **Windows** 桌面版 **Google Antigravity**（v2.36.0+）的聊天消息文件芯片与本地产物卡片添加向 **Codex** 对齐的原生右键菜单。

> [!NOTE]
> 本项目采用零运行时依赖的纯 Node.js 工程实现，只开源补丁规则、ASAR 编解码器与安全注入/还原 CLI 工具，**绝不分发**任何官方客户端二进制或打包资源文件。

---

## 核心特性

### 向 Codex 对齐的完整右键菜单（v0.3.0 默认）
在聊天回复的蓝色文件链接或本地产物卡片上右键（或聚焦后按 `Shift+F10`）：
- **打开文件**：触发应用内原生右侧预览，并保持左键单击原有预览习惯。
- **在默认应用中打开**：直接交给 Windows 默认关联程序（如 `.docx` 由 Word 打开、`.pdf` 由 PDF 阅读器打开），未配置默认应用时自动唤起系统「打开方式」。
- **打开方式 ▸**：自动探测本机已安装应用（VS Code、Cursor、Notepad++、记事本、Microsoft Edge、Google Chrome），并在底部提供「选择其他应用...」。
- **另存为...**：调用 Windows 原生保存对话框将生成文件快速导出到指定位置，完成后提示并支持直接定位保存目标。
- **复制路径**：一键复制完整的 Windows 本地路径到系统剪贴板。
- **复制文件内容**：纯文本/代码/SVG 文件（≤ 5 MiB）直接复制 UTF-8 文本；图片文件（≤ 20 MiB）直接复制位图到剪贴板；不支持的二进制文档明确置灰提示。
- **在资源管理器中打开**：打开 Windows 文件资源管理器父目录并自动选中该文件，方便直接拖拽或发送。

> 如偏好极简两项菜单（仅「打开文件」「打开文件位置」），安装时添加 `--minimal` 即可切换。

### 安全边界与工程护栏
- **可执行文件防误触**：对 `.exe`、`.msi`、`.lnk` 等二进制程序彻底隐藏直接打开/打开方式/复制内容项；对 `.cmd`、`.bat`、`.ps1` 等文本脚本禁止直接运行或调起任意打开方式，仅允许通过代码/文本编辑器查看源码及复制内容。
- **精准同步拦截不误伤**：在 Main World 捕获阶段同步识别 Antigravity 2.0 React 文件芯片与 `data-cos-artifact` 卡片，普通文字/代码块/网页外链/输入框 100% 放行宿主默认菜单（如 `Copy`）。
- **同名与历史消息防歧义**：优先使用宿主绑定的 `file://` URI；纯相对路径结合消息关联工作区按序解析，同时命中多个候选文件时以子菜单展示完整路径供挑选。
- **特殊路径与行号锚点**：支持中文、空格、`#` / `%23` 路径，以及 `#L10-L20`、`:12:4` 等代码行号引用精准落盘定位。
- **与社区汉化工具共存**：使用独立标记区块、独立元数据文件（`.agy_file_menu_meta.json`）与独立备份文件（`app.asar.agy-fcm.bak`），绝不覆盖 `app.asar.bak`，卸载时默认精准剥离自身注入区块，不破坏现有 `antigravity-chinese` 汉化补丁。

---

## 快速上手

### 1. 只读检查兼容性
```bash
node bin/cli.js status
node bin/cli.js inspect
node bin/cli.js doctor
```

### 2. 安装或更新（需先完全退出 Antigravity 桌面端）
```bash
# 默认安装 Codex 对齐完整菜单（支持从旧版直接幂等升级）
node bin/cli.js install

# 可选：切换为极简两项菜单
node bin/cli.js install --minimal

# 极简模式下额外启用「复制文件路径」
node bin/cli.js install --minimal --with-copy-path
```

### 3. 卸载与还原
```bash
# 精准卸载：仅移除本补丁注入代码，完整保留汉化等其他补丁
node bin/cli.js uninstall

# 或从独立备份整包还原
node bin/cli.js uninstall --from-backup
```

---

## 调试与测试

- **运行全量自动化测试**：
  ```bash
  npm test
  ```
- **开启桌面端渲染层调试日志**：在 Antigravity DevTools Console 执行：
  ```js
  localStorage.setItem('agyFileMenuDebug', '1')
  ```
  之后右键聊天区域即可看到 `[AGY-FileMenu:MainWorld]` 与 `[AGY-FileMenu:Preload]` 输出的节点及路径解析详情。

---

---

## 相关文档

- [更新日志 (CHANGELOG.md)](./CHANGELOG.md)
- [贡献指南 (CONTRIBUTING.md)](./CONTRIBUTING.md)

## 免责与合规声明

- 本项目为非官方社区开源工具，与 Google 或 Google Antigravity 官方无关联或背书关系。
- 本仓库仅包含补丁逻辑、ASAR 编解码器与命令行工具，不包含或分发任何 Antigravity 官方二进制与资源文件。
- 修改本地客户端资源前请确认已完全关闭 Antigravity；虽然工具内置独立备份与校验机制，但因客户端升级或第三方修改导致的兼容性变化请以 `node bin/cli.js inspect` 校验结果为准。

## 开源许可

[MIT](./LICENSE)
