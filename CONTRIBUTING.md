# 贡献指南 (Contributing)

欢迎为 `antigravity-file-context-menu` 提交 Issue 或 Pull Request！在开始修改代码前，请先了解本项目的工程原则。

## 核心工程原则

1. **零第三方运行时依赖**：核心源码（`bin/`、`src/`）与测试（`test/`）只使用 Node.js 内置模块（支持 Node.js `>= 18`），保证工具轻量、离线可用且免依赖安装。
2. **绝不修改本机真实客户端作为测试前提**：自动化测试禁止改动真实 Antigravity 安装目录；端到端检验必须通过复制 `app.asar` 到隔离临时目录执行（参见 `test/real-asar-copy.test.js`）。
3. **单一事实来源（Single Source of Truth）**：`src/core/` 中的路径解析、DOM 匹配、菜单构建与安全操作逻辑会被直接内联到运行时注入脚本中，不要在 `src/runtime/` 中重复维护两套实现。
4. **安全边界不可突破**：任何新增交互都不得允许直接执行 `.exe`、`.cmd`、`.bat`、`.ps1` 等可执行文件或脚本；所有文件操作需在主进程侧二次校验路径与权限。
5. **简体中文注释与文档**：函数 JSDoc、核心行内注释、CLI 提示与测试描述均使用清晰准确的简体中文（保留品牌名、关键字、技术缩写与按键名称）。

## 本地开发与测试

```bash
# 运行全部单元测试与隔离副本集成测试
npm test

# 只读检查本机客户端状态与锚点兼容性
npm run status
npm run inspect
npm run doctor
```

## 上游版本适配排查流程

当 Google Antigravity 更新后如遇到异常，请按以下顺序排查：

1. 运行 `node bin/cli.js inspect` 确认 `dist/ipcHandlers.js` 与 `dist/preload.js` 锚点是否变化。
2. 若注入正常但某个新的聊天文件芯片/产物卡片无法触发菜单：
   - 在客户端开发者工具 Console 执行 `localStorage.setItem('agyFileMenuDebug', '1')`；
   - 右键目标元素并查看 `[AGY-FileMenu:MainWorld]` 输出的 DOM 属性与 React Fiber 线索；
   - 在 `src/core/dom-matcher.js` 中补全规则，并在 `test/dom-matcher.test.js` 补充防串台回归用例。

## 提交规范 (Conventional Commits)

请使用清晰的提交前缀：
- `feat:` 新功能
- `fix:` Bug 修复或上游兼容修复
- `docs:` 文档与模板更新
- `test:` 补充或完善测试
- `chore:` 构建、CI 或维护性调整
