# antigravity-file-context-menu

[![CI](https://github.com/HuiDuw/antigravity-file-context-menu/actions/workflows/ci.yml/badge.svg)](https://github.com/HuiDuw/antigravity-file-context-menu/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org/)

为 **Windows** 桌面版 **Google Antigravity**（v2.36.0 – v2.38.0+）的聊天消息文件芯片与本地产物卡片添加向 **Codex** 对齐的原生右键菜单。

> [!NOTE]
> 本项目采用零运行时依赖的纯 Node.js 工程实现，只开源补丁规则、ASAR 编解码器与安全注入/还原 CLI 工具，**绝不分发**任何官方客户端二进制或打包资源文件。

---

## 效果预览

### 1. 完整右键菜单 + 真实系统图标 + 「打开方式」子菜单
![完整右键菜单与真实系统图标](./docs/assets/menu-overview.png)

### 2. 源码行号精准跳行（`--goto`）+ `.js` / `.cmd` / `.ps1` 脚本安全防护
> 自动探测非 C 盘安装的 VS Code / Cursor 并显示行号提示；脚本文件仅允许编辑器查看源码，屏蔽直接运行与「选择其他应用」。

![源码行号跳行与脚本安全防护菜单](./docs/assets/menu-script-safe.png)

### 3. 复制路径 / 复制内容 / 另存为即时操作反馈 Toast
![轻量操作反馈 Toast](./docs/assets/toast-feedback.png)

---

## 核心特性

### 向 Codex 对齐的完整右键菜单（v0.5.0）
在聊天回复的蓝色文件链接或本地产物卡片上右键（或聚焦后按 `Shift+F10`）：
- **打开文件**：触发应用内原生右侧预览（保持左键单击原有预览习惯）。
- **在默认应用中打开**：附带真实系统文件图标，直接交给 Windows 默认关联程序打开；未配置默认应用时自动唤起系统「打开方式」。
- **打开方式 ▸**：附带真实应用图标，自动探测本机软件（VS Code、VS Code Insiders、Cursor、Windsurf、Trae、Sublime Text、Typora、Notepad++、记事本、Microsoft Word/Excel/PowerPoint、WPS Office、Adobe Acrobat、Edge、Chrome），按文件扩展名智能排序；源码带 `#L10` / `:12:4` 行号时，选择 VS Code / VS Code Insiders / Cursor / Windsurf / Trae / Sublime Text / Notepad++ 均支持精准跳行！
- **另存为...**：调用原生保存对话框快速导出（按源文件扩展名智能生成类型过滤器）；对内部 `.gemini/antigravity/brain` 产物智能默认落到「下载 / 桌面」目录，并记住上次保存目录。
- **复制路径**：一键复制完整的 Windows 本地路径到系统剪贴板。
- **复制文件内容**：纯文本/代码/SVG 文件（≤ 5 MiB，涵盖常见前后端与 `.vue`/`.svelte`/`.proto`/`.kt`/`Dockerfile` 等文本文件）直接复制 UTF-8 文本；图片文件（≤ 20 MiB）直接复制位图到剪贴板；不支持的二进制文档明确置灰提示。
- **在资源管理器中打开**：打开 Windows 文件资源管理器父目录并自动选中该文件，方便直接拖拽或发送。

### 安全与国际化的工程护栏
- **可执行文件防误触**：对 `.exe`、`.msi`、`.lnk` 等二进制程序彻底隐藏预览/打开/打开方式/复制内容；对 `.cmd`、`.bat`、`.ps1` 等文本脚本禁止直接运行或调起任意打开方式，仅允许通过代码/文本编辑器查看源码及复制内容。
- **全链路中英文双语自动切换**：默认 `--lang auto` 自动匹配当前界面与系统语言，亦可显式指定 `--lang zh` 或 `--lang en`，覆盖菜单项、子菜单、Toast 提示、另存为对话框及主进程反馈文案。
- **防过时备份陷阱**：客户端上游更新后重装补丁自动刷新纯净备份，跨版本误执行 `uninstall --from-backup` 默认拦截以保护客户端安全。
- **无损安装、精准卸载与多补丁共存**：采用独立标记区块、独立元数据（`.agy_file_menu_meta.json`）与独立备份（`app.asar.agy-fcm.bak`），写入前强制通过语法与 SHA256 完整性校验；卸载时默认仅剥离自身注入区块，不覆盖已有备份，可与其他第三方客户端补丁和平共存。

---

## 快速上手

### 1. 只读检查兼容性
```bash
node bin/cli.js status
node bin/cli.js inspect
node bin/cli.js doctor
```

### 2. 安装或更新
```bash
# 手动退出桌面端后安装 Codex 对齐完整菜单（自动识别中英文语言）
node bin/cli.js install

# 客户端自动更新后推荐：一行自动安全关闭客户端 -> 沿用上次设置重装 -> 自动重启客户端
node bin/cli.js reapply
# 或配合 install 使用
node bin/cli.js install --restart

# 可选：强制英文或中文菜单
node bin/cli.js install --lang en
node bin/cli.js install --lang zh

# 可选：切换为极简两项菜单
node bin/cli.js install --minimal
```

### 3. 卸载与还原
```bash
# 精准卸载：仅移除本补丁注入代码，不影响客户端原有文件或其他第三方补丁
node bin/cli.js uninstall

# 或从同版本独立备份整包还原
node bin/cli.js uninstall --from-backup
```

---

## 自定义配置（可选）

支持在用户主目录放置 `~/.agy-file-menu.json` 添加私有打开方式应用或额外禁止运行的文件扩展名：

```json
{
  "customApps": [
    {
      "id": "drawio",
      "label": "Draw.io",
      "exePath": "C:\\Program Files\\draw.io\\draw.io.exe",
      "kind": "viewer",
      "extensions": [".drawio"]
    }
  ],
  "extraBlockedExts": [".ahk", ".au3"]
}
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
