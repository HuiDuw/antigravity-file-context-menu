'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  BROWSER_PREVIEW_EXTENSIONS,
  TEXT_COPY_EXTENSIONS,
  OFFICE_WORD_EXTENSIONS,
  OFFICE_EXCEL_EXTENSIONS,
  OFFICE_PPT_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  USER_CONFIG_FILENAME,
} = require('../constants');

/**
 * 读取用户级可选配置文件 `~/.agy-file-menu.json`。
 * 文件不存在或 JSON 格式错误时静默返回空配置，绝不阻断宿主或右键功能。
 *
 * @param {object} [customFs] 可选 fs 适配器
 * @param {string} [customHomeDir] 可选用户主目录
 * @returns {{ customApps: Array<object>, extraBlockedExts: string[] }}
 */
function loadUserConfig(customFs, customHomeDir) {
  const fsMod = customFs || fs;
  const home = customHomeDir || os.homedir();
  const empty = { customApps: [], extraBlockedExts: [] };
  if (!home) return empty;

  const configPath = path.join(home, USER_CONFIG_FILENAME);
  try {
    if (!fsMod.existsSync(configPath)) return empty;
    const parsed = JSON.parse(fsMod.readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return empty;

    const customApps = Array.isArray(parsed.customApps)
      ? parsed.customApps
          .filter((item) => item && typeof item.label === 'string' && typeof item.exePath === 'string')
          .map((item, idx) => ({
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `custom-${idx}`,
            label: item.label.trim(),
            exePath: item.exePath.trim(),
            kind: ['editor', 'office', 'viewer', 'browser'].includes(item.kind) ? item.kind : 'editor',
            extensions: Array.isArray(item.extensions)
              ? item.extensions.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
              : null,
          }))
      : [];

    const extraBlockedExts = Array.isArray(parsed.extraBlockedExts)
      ? parsed.extraBlockedExts.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
      : [];

    return { customApps, extraBlockedExts };
  } catch (_) {
    return empty;
  }
}

/**
 * 在 Windows 常见安装目录探测可用的本地应用，并合并用户自定义配置。
 *
 * @param {object} [customFs] 可选 fs 适配器（测试用）
 * @param {object} [customEnv] 可选环境变量对象（测试用）
 * @param {Array<object>} [customApps] 用户自定义应用列表
 * @returns {Array<{ id: string, label: string, exePath: string, kind: string, extensions?: string[]|null }>}
 */
function detectInstalledApps(customFs, customEnv, customApps = []) {
  const fsMod = customFs || fs;
  const env = customEnv || process.env;
  const localAppData = env.LOCALAPPDATA || '';
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const systemRoot = env.SystemRoot || 'C:\\Windows';

  const specs = [
    {
      id: 'vscode',
      label: 'VS Code',
      kind: 'editor',
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe') : '',
        path.win32.join(programFiles, 'Microsoft VS Code', 'Code.exe'),
      ],
    },
    {
      id: 'cursor',
      label: 'Cursor',
      kind: 'editor',
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Programs', 'cursor', 'Cursor.exe') : '',
        localAppData ? path.win32.join(localAppData, 'Programs', 'Cursor', 'Cursor.exe') : '',
      ],
    },
    {
      id: 'trae',
      label: 'Trae',
      kind: 'editor',
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Programs', 'Trae', 'Trae.exe') : '',
        path.win32.join(programFiles, 'Trae', 'Trae.exe'),
      ],
    },
    {
      id: 'sublime',
      label: 'Sublime Text',
      kind: 'editor',
      candidates: [
        path.win32.join(programFiles, 'Sublime Text', 'sublime_text.exe'),
        path.win32.join(programFiles, 'Sublime Text 3', 'sublime_text.exe'),
      ],
    },
    {
      id: 'typora',
      label: 'Typora',
      kind: 'editor',
      candidates: [
        path.win32.join(programFiles, 'Typora', 'Typora.exe'),
        localAppData ? path.win32.join(localAppData, 'Programs', 'Typora', 'Typora.exe') : '',
      ],
    },
    {
      id: 'notepadpp',
      label: 'Notepad++',
      kind: 'editor',
      candidates: [
        path.win32.join(programFiles, 'Notepad++', 'notepad++.exe'),
        path.win32.join(programFilesX86, 'Notepad++', 'notepad++.exe'),
      ],
    },
    {
      id: 'notepad',
      label: '记事本',
      kind: 'editor',
      candidates: [
        path.win32.join(systemRoot, 'System32', 'notepad.exe'),
      ],
    },
    {
      id: 'word',
      label: 'Microsoft Word',
      kind: 'office',
      candidates: [
        path.win32.join(programFiles, 'Microsoft Office', 'root', 'Office16', 'WINWORD.EXE'),
        path.win32.join(programFilesX86, 'Microsoft Office', 'root', 'Office16', 'WINWORD.EXE'),
      ],
    },
    {
      id: 'excel',
      label: 'Microsoft Excel',
      kind: 'office',
      candidates: [
        path.win32.join(programFiles, 'Microsoft Office', 'root', 'Office16', 'EXCEL.EXE'),
        path.win32.join(programFilesX86, 'Microsoft Office', 'root', 'Office16', 'EXCEL.EXE'),
      ],
    },
    {
      id: 'powerpoint',
      label: 'Microsoft PowerPoint',
      kind: 'office',
      candidates: [
        path.win32.join(programFiles, 'Microsoft Office', 'root', 'Office16', 'POWERPNT.EXE'),
        path.win32.join(programFilesX86, 'Microsoft Office', 'root', 'Office16', 'POWERPNT.EXE'),
      ],
    },
    {
      id: 'wps',
      label: 'WPS Office',
      kind: 'office',
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Kingsoft', 'WPS Office', 'ksolaunch.exe') : '',
        path.win32.join(programFilesX86, 'Kingsoft', 'WPS Office', 'ksolaunch.exe'),
      ],
    },
    {
      id: 'acrobat',
      label: 'Adobe Acrobat',
      kind: 'viewer',
      candidates: [
        path.win32.join(programFiles, 'Adobe', 'Acrobat DC', 'Acrobat', 'Acrobat.exe'),
        path.win32.join(programFilesX86, 'Adobe', 'Acrobat Reader DC', 'Reader', 'AcroRd32.exe'),
      ],
    },
    {
      id: 'edge',
      label: 'Microsoft Edge',
      kind: 'browser',
      candidates: [
        path.win32.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.win32.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
    },
    {
      id: 'chrome',
      label: 'Google Chrome',
      kind: 'browser',
      candidates: [
        path.win32.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.win32.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        localAppData ? path.win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      ],
    },
  ];

  const found = [];
  const seenIds = new Set();

  for (const spec of specs) {
    for (const candidate of spec.candidates) {
      if (!candidate) continue;
      try {
        if (fsMod.existsSync(candidate)) {
          found.push({
            id: spec.id,
            label: spec.label,
            exePath: candidate,
            kind: spec.kind,
          });
          seenIds.add(spec.id);
          break;
        }
      } catch (_) {
        // 忽略无权或无效路径
      }
    }
  }

  // 合并用户自定义应用（存在才收录）
  for (const custom of Array.isArray(customApps) ? customApps : []) {
    if (!custom || !custom.exePath || seenIds.has(custom.id)) continue;
    try {
      if (fsMod.existsSync(custom.exePath)) {
        found.push(custom);
        seenIds.add(custom.id);
      }
    } catch (_) {}
  }

  return found;
}

/**
 * 按扩展名从已安装应用中过滤并智能排序安全可用的「打开方式」候选列表。
 *
 * @param {string} filePath 本地文件路径
 * @param {object} [fileMeta] 文件元信息 { isDirectory, isExecutable, isTextScript }
 * @param {Array<object>} [installedApps] 已探测应用列表
 * @returns {{ apps: Array<object>, allowSystemChooser: boolean }}
 */
function getOpenWithAppsForFile(filePath, fileMeta = {}, installedApps = []) {
  const apps = Array.isArray(installedApps) ? installedApps : [];
  const isDirectory = Boolean(fileMeta.isDirectory);
  const isExecutable = Boolean(fileMeta.isExecutable);
  const isTextScript = Boolean(fileMeta.isTextScript);

  // 目录与二进制可执行文件完全禁止通过「打开方式」执行
  if (isDirectory || (isExecutable && !isTextScript)) {
    return { apps: [], allowSystemChooser: false };
  }

  // 文本脚本仅允许通过编辑器查看源码，禁止使用非编辑器或系统「选择其他应用」运行
  if (isTextScript) {
    return {
      apps: apps.filter((a) => a.kind === 'editor'),
      allowSystemChooser: false,
    };
  }

  const ext = path.win32.extname(String(filePath || '')).toLowerCase();
  const deduped = [];
  const pushApp = (app) => {
    if (app && !deduped.some((x) => x.id === app.id)) {
      deduped.push(app);
    }
  };

  // 1. 若有显式声明匹配该扩展名的自定义应用，最优先推荐
  for (const app of apps) {
    if (Array.isArray(app.extensions) && app.extensions.includes(ext)) {
      pushApp(app);
    }
  }

  const byId = (ids) => {
    for (const id of ids) {
      const hit = apps.find((a) => a.id === id);
      if (hit) pushApp(hit);
    }
  };

  // 2. Office / Markdown / PDF / 网页 / 普通文本分流排序
  if (OFFICE_WORD_EXTENSIONS.has(ext)) {
    byId(['word', 'wps']);
  } else if (OFFICE_EXCEL_EXTENSIONS.has(ext)) {
    byId(['excel', 'wps']);
    if (ext === '.csv') {
      apps.filter((a) => a.kind === 'editor').forEach(pushApp);
    }
  } else if (OFFICE_PPT_EXTENSIONS.has(ext)) {
    byId(['powerpoint', 'wps']);
  } else if (MARKDOWN_EXTENSIONS.has(ext)) {
    byId(['typora']);
    apps.filter((a) => a.kind === 'editor').forEach(pushApp);
    byId(['wps']);
  } else if (ext === '.pdf') {
    byId(['acrobat', 'wps']);
    apps.filter((a) => a.kind === 'browser').forEach(pushApp);
  } else if (BROWSER_PREVIEW_EXTENSIONS.has(ext)) {
    if (TEXT_COPY_EXTENSIONS.has(ext)) {
      apps.filter((a) => a.kind === 'editor').forEach(pushApp);
    }
    apps.filter((a) => a.kind === 'browser').forEach(pushApp);
  } else {
    apps.filter((a) => a.kind === 'editor').forEach(pushApp);
  }

  return {
    apps: deduped,
    allowSystemChooser: true,
  };
}

/**
 * 判断应用程序是否支持 `--goto <file>:<line>[:<col>]` 行号精准跳转（VS Code / Cursor）。
 *
 * @param {string} exePath 应用程序路径
 * @returns {boolean}
 */
function supportsGotoJump(exePath) {
  if (!exePath || typeof exePath !== 'string') return false;
  const base = path.win32.basename(exePath.trim()).toLowerCase();
  return base === 'code.exe' || base === 'cursor.exe';
}

/**
 * 以零 Shell 拼接的方式安全启动指定应用程序打开目标文件。
 * 若应用支持 `--goto` 且存在行号线索，则自动定位到对应行（及列）。
 *
 * @param {string} exePath 应用程序可执行文件路径
 * @param {string} filePath 目标文件路径
 * @param {Function} [spawnFn] 可选 spawn 实现（测试用）
 * @param {object} [options] 可选跳行信息 { line?: number|null, column?: number|null }
 * @returns {Promise<{ launched: boolean, error?: string, args?: string[] }>}
 */
function launchWithApplication(exePath, filePath, spawnFn, options = {}) {
  const spawner = spawnFn || spawn;
  const line = Number(options && options.line);
  const column = Number(options && options.column);
  let args = [filePath];
  if (supportsGotoJump(exePath) && Number.isInteger(line) && line > 0) {
    const gotoTarget = Number.isInteger(column) && column > 0
      ? `${filePath}:${line}:${column}`
      : `${filePath}:${line}`;
    args = ['--goto', gotoTarget];
  }

  return new Promise((resolve) => {
    try {
      const child = spawner(exePath, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        shell: false,
      });
      child.once('error', (err) => {
        resolve({ launched: false, error: err ? err.message : '启动应用程序失败', args });
      });
      child.once('spawn', () => {
        if (typeof child.unref === 'function') {
          child.unref();
        }
        resolve({ launched: true, args });
      });
    } catch (err) {
      resolve({ launched: false, error: err ? err.message : '无法启动应用程序', args });
    }
  });
}

module.exports = {
  loadUserConfig,
  detectInstalledApps,
  getOpenWithAppsForFile,
  supportsGotoJump,
  launchWithApplication,
};
