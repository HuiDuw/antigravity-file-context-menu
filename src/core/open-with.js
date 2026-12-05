'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const {
  BROWSER_PREVIEW_EXTENSIONS,
  TEXT_COPY_EXTENSIONS,
  OFFICE_WORD_EXTENSIONS,
  OFFICE_EXCEL_EXTENSIONS,
  OFFICE_PPT_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  USER_CONFIG_FILENAME,
} = require('../constants');

// 注册表 App Paths 探测缓存，避免每次右键重复调用 reg.exe
const registryAppCache = new Map();
// 应用列表 TTL 探测缓存（默认 60 秒）
let appDetectionCache = null;

/**
 * 检查并解析用户级可选配置文件 `~/.agy-file-menu.json`，返回完整诊断信息。
 *
 * @param {object} [customFs] 可选 fs 适配器
 * @param {string} [customHomeDir] 可选用户主目录
 * @returns {{ configPath: string, exists: boolean, valid: boolean, error: string|null, customApps: Array<object>, extraBlockedExts: string[] }}
 */
function inspectUserConfig(customFs, customHomeDir) {
  const fsMod = customFs || fs;
  const home = customHomeDir || os.homedir();
  const configPath = home ? path.join(home, USER_CONFIG_FILENAME) : '';
  const empty = {
    configPath,
    exists: false,
    valid: true,
    error: null,
    customApps: [],
    extraBlockedExts: [],
  };
  if (!configPath) return empty;

  try {
    if (!fsMod.existsSync(configPath)) return empty;
    const rawText = fsMod.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ...empty,
        exists: true,
        valid: false,
        error: '配置根节点必须是 JSON 对象',
      };
    }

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

    return {
      configPath,
      exists: true,
      valid: true,
      error: null,
      customApps,
      extraBlockedExts,
    };
  } catch (err) {
    return {
      ...empty,
      exists: true,
      valid: false,
      error: err && err.message ? err.message : 'JSON 解析失败',
    };
  }
}

/**
 * 读取用户级可选配置文件 `~/.agy-file-menu.json`。
 * 文件不存在或 JSON 格式错误时静默返回空配置，绝不阻断宿主或右键功能。
 *
 * @param {object} [customFs] 可选 fs 适配器
 * @param {string} [customHomeDir] 可选用户主目录
 * @returns {{ customApps: Array<object>, extraBlockedExts: string[] }}
 */
function loadUserConfig(customFs, customHomeDir) {
  const info = inspectUserConfig(customFs, customHomeDir);
  return {
    customApps: info.customApps,
    extraBlockedExts: info.extraBlockedExts,
  };
}

/**
 * 从环境变量 PATH 中探测可执行文件路径。
 * 针对加入 PATH 的 `...\Microsoft VS Code\bin` 目录，自动向上一两级回查 GUI 主程序（如 `Code.exe`）。
 *
 * @param {string[]} exeNames 可执行文件名列表（如 ['Code.exe']）
 * @param {object} [env] 环境变量对象
 * @param {object} [fsMod] 文件系统适配器
 * @returns {string|null}
 */
function findExeInPathEnv(exeNames, env = process.env, fsMod = fs) {
  if (!Array.isArray(exeNames) || exeNames.length === 0) return null;
  const rawPath = (env && (env.PATH || env.Path || env.path)) || '';
  if (!rawPath || typeof rawPath !== 'string') return null;

  const dirs = rawPath.split(';').map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean);
  for (const dir of dirs) {
    const searchBases = [
      dir,
      path.win32.dirname(dir),
      path.win32.dirname(path.win32.dirname(dir)),
    ];
    for (const exe of exeNames) {
      for (const base of searchBases) {
        if (!base || base.length < 3) continue;
        const candidate = path.win32.join(base, exe);
        try {
          if (fsMod.existsSync(candidate)) {
            return candidate;
          }
        } catch (_) {}
      }
    }
  }
  return null;
}

/**
 * 从 Windows 注册表 `App Paths` 探测任意盘符安装的应用程序。
 *
 * @param {string[]} exeNames 可执行文件名列表
 * @param {object} [fsMod] 文件系统适配器
 * @param {Function} [regQueryFn] 可选自定义注册表查询函数（测试用）
 * @returns {string|null}
 */
function findExeInWindowsRegistry(exeNames, fsMod = fs, regQueryFn) {
  if (!Array.isArray(exeNames) || exeNames.length === 0) return null;
  if (process.platform !== 'win32' && !regQueryFn) return null;

  const queryKey = (regKey) => {
    if (regQueryFn) {
      return regQueryFn(regKey);
    }
    return execFileSync('reg.exe', ['query', regKey, '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  };

  for (const exe of exeNames) {
    const cacheKey = exe.toLowerCase();
    if (!regQueryFn && registryAppCache.has(cacheKey)) {
      const cached = registryAppCache.get(cacheKey);
      if (cached && fsMod.existsSync(cached)) return cached;
      if (cached === null) continue;
    }

    const keys = [
      `HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`,
      `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`,
    ];
    let resolved = null;
    for (const k of keys) {
      try {
        const out = queryKey(k);
        if (!out || typeof out !== 'string') continue;
        const match = out.match(/REG_(?:EXPAND_)?SZ\s+(.+)/i);
        if (!match) continue;
        let exePath = match[1].trim().replace(/^"|"$/g, '');
        // 展开常见的 %ProgramFiles% / %LOCALAPPDATA% 等环境变量
        exePath = exePath.replace(/%([^%]+)%/g, (_, varName) => process.env[varName] || _);
        if (exePath && fsMod.existsSync(exePath)) {
          resolved = exePath;
          break;
        }
      } catch (_) {}
    }

    if (!regQueryFn) {
      registryAppCache.set(cacheKey, resolved);
    }
    if (resolved) return resolved;
  }
  return null;
}

/**
 * 在 Windows 常见安装目录、PATH 与 App Paths 注册表中探测可用本地应用，并合并用户自定义配置。
 *
 * @param {object} [customFs] 可选 fs 适配器（测试用）
 * @param {object} [customEnv] 可选环境变量对象（测试用）
 * @param {Array<object>} [customApps] 用户自定义应用列表
 * @param {object} [options] 可选项 { skipRegistry?: boolean, regQueryFn?: Function }
 * @returns {Array<{ id: string, label: string, exePath: string, kind: string, extensions?: string[]|null }>}
 */
function detectInstalledApps(customFs, customEnv, customApps = [], options = {}) {
  const fsMod = customFs || fs;
  const env = customEnv || process.env;
  const localAppData = env.LOCALAPPDATA || '';
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const systemRoot = env.SystemRoot || 'C:\\Windows';
  const allowRegistry = !options.skipRegistry && (!customFs || Boolean(options.regQueryFn));

  const specs = [
    {
      id: 'vscode',
      label: 'VS Code',
      kind: 'editor',
      exeNames: ['Code.exe'],
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe') : '',
        path.win32.join(programFiles, 'Microsoft VS Code', 'Code.exe'),
      ],
    },
    {
      id: 'vscode-insiders',
      label: 'VS Code Insiders',
      kind: 'editor',
      exeNames: ['Code - Insiders.exe'],
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe') : '',
        path.win32.join(programFiles, 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
      ],
    },
    {
      id: 'cursor',
      label: 'Cursor',
      kind: 'editor',
      exeNames: ['Cursor.exe'],
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Programs', 'cursor', 'Cursor.exe') : '',
        localAppData ? path.win32.join(localAppData, 'Programs', 'Cursor', 'Cursor.exe') : '',
      ],
    },
    {
      id: 'windsurf',
      label: 'Windsurf',
      kind: 'editor',
      exeNames: ['Windsurf.exe'],
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Programs', 'Windsurf', 'Windsurf.exe') : '',
        path.win32.join(programFiles, 'Windsurf', 'Windsurf.exe'),
      ],
    },
    {
      id: 'trae',
      label: 'Trae',
      kind: 'editor',
      exeNames: ['Trae.exe'],
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Programs', 'Trae', 'Trae.exe') : '',
        path.win32.join(programFiles, 'Trae', 'Trae.exe'),
      ],
    },
    {
      id: 'sublime',
      label: 'Sublime Text',
      kind: 'editor',
      exeNames: ['sublime_text.exe'],
      candidates: [
        path.win32.join(programFiles, 'Sublime Text', 'sublime_text.exe'),
        path.win32.join(programFiles, 'Sublime Text 3', 'sublime_text.exe'),
      ],
    },
    {
      id: 'typora',
      label: 'Typora',
      kind: 'editor',
      exeNames: ['Typora.exe'],
      candidates: [
        path.win32.join(programFiles, 'Typora', 'Typora.exe'),
        localAppData ? path.win32.join(localAppData, 'Programs', 'Typora', 'Typora.exe') : '',
      ],
    },
    {
      id: 'notepadpp',
      label: 'Notepad++',
      kind: 'editor',
      exeNames: ['notepad++.exe'],
      candidates: [
        path.win32.join(programFiles, 'Notepad++', 'notepad++.exe'),
        path.win32.join(programFilesX86, 'Notepad++', 'notepad++.exe'),
      ],
    },
    {
      id: 'notepad',
      label: '记事本',
      kind: 'editor',
      exeNames: ['notepad.exe'],
      candidates: [
        path.win32.join(systemRoot, 'System32', 'notepad.exe'),
      ],
    },
    {
      id: 'word',
      label: 'Microsoft Word',
      kind: 'office',
      exeNames: ['WINWORD.EXE'],
      candidates: [
        path.win32.join(programFiles, 'Microsoft Office', 'root', 'Office16', 'WINWORD.EXE'),
        path.win32.join(programFilesX86, 'Microsoft Office', 'root', 'Office16', 'WINWORD.EXE'),
      ],
    },
    {
      id: 'excel',
      label: 'Microsoft Excel',
      kind: 'office',
      exeNames: ['EXCEL.EXE'],
      candidates: [
        path.win32.join(programFiles, 'Microsoft Office', 'root', 'Office16', 'EXCEL.EXE'),
        path.win32.join(programFilesX86, 'Microsoft Office', 'root', 'Office16', 'EXCEL.EXE'),
      ],
    },
    {
      id: 'powerpoint',
      label: 'Microsoft PowerPoint',
      kind: 'office',
      exeNames: ['POWERPNT.EXE'],
      candidates: [
        path.win32.join(programFiles, 'Microsoft Office', 'root', 'Office16', 'POWERPNT.EXE'),
        path.win32.join(programFilesX86, 'Microsoft Office', 'root', 'Office16', 'POWERPNT.EXE'),
      ],
    },
    {
      id: 'wps',
      label: 'WPS Office',
      kind: 'office',
      exeNames: ['wps.exe', 'ksolaunch.exe'],
      candidates: [
        localAppData ? path.win32.join(localAppData, 'Kingsoft', 'WPS Office', 'ksolaunch.exe') : '',
        path.win32.join(programFilesX86, 'Kingsoft', 'WPS Office', 'ksolaunch.exe'),
      ],
    },
    {
      id: 'acrobat',
      label: 'Adobe Acrobat',
      kind: 'viewer',
      exeNames: ['Acrobat.exe', 'AcroRd32.exe'],
      candidates: [
        path.win32.join(programFiles, 'Adobe', 'Acrobat DC', 'Acrobat', 'Acrobat.exe'),
        path.win32.join(programFilesX86, 'Adobe', 'Acrobat Reader DC', 'Reader', 'AcroRd32.exe'),
      ],
    },
    {
      id: 'edge',
      label: 'Microsoft Edge',
      kind: 'browser',
      exeNames: ['msedge.exe'],
      candidates: [
        path.win32.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.win32.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
    },
    {
      id: 'chrome',
      label: 'Google Chrome',
      kind: 'browser',
      exeNames: ['chrome.exe'],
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
    let matchedPath = null;
    for (const candidate of spec.candidates) {
      if (!candidate) continue;
      try {
        if (fsMod.existsSync(candidate)) {
          matchedPath = candidate;
          break;
        }
      } catch (_) {}
    }

    if (!matchedPath && spec.exeNames) {
      matchedPath = findExeInPathEnv(spec.exeNames, env, fsMod);
    }
    if (!matchedPath && allowRegistry && spec.exeNames) {
      matchedPath = findExeInWindowsRegistry(spec.exeNames, fsMod, options.regQueryFn);
    }

    if (matchedPath) {
      found.push({
        id: spec.id,
        label: spec.label,
        exePath: matchedPath,
        kind: spec.kind,
        supportsLineJump: supportsGotoJump(matchedPath),
      });
      seenIds.add(spec.id);
    }
  }

  // 合并用户自定义应用（存在才收录）
  for (const custom of Array.isArray(customApps) ? customApps : []) {
    if (!custom || !custom.exePath || seenIds.has(custom.id)) continue;
    try {
      if (fsMod.existsSync(custom.exePath)) {
        found.push({
          ...custom,
          supportsLineJump: supportsGotoJump(custom.exePath),
        });
        seenIds.add(custom.id);
      }
    } catch (_) {}
  }

  return found;
}

/**
 * 带 TTL 缓存的应用探测包装器，缩短日常右键菜单弹出耗时；当 customApps 变化或超时后自动刷新。
 *
 * @param {Array<object>} [customApps=[]] 用户自定义应用列表
 * @param {number} [ttlMs=60000] 缓存有效期（毫秒）
 * @param {object} [deps] 可选注入 { customFs?, customEnv?, options?, nowFn? }
 * @returns {Array<object>}
 */
function detectInstalledAppsCached(customApps = [], ttlMs = 60000, deps = {}) {
  const now = typeof deps.nowFn === 'function' ? deps.nowFn() : Date.now();
  const key = JSON.stringify(Array.isArray(customApps) ? customApps : []);
  if (
    appDetectionCache &&
    appDetectionCache.key === key &&
    now - appDetectionCache.timestamp < ttlMs
  ) {
    return appDetectionCache.apps;
  }
  const apps = detectInstalledApps(deps.customFs, deps.customEnv, customApps, deps.options);
  appDetectionCache = { key, timestamp: now, apps };
  return apps;
}

/**
 * 清除应用列表 TTL 缓存（供配置变更或测试场景使用）。
 */
function clearAppDetectionCache() {
  appDetectionCache = null;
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
 * 判断应用程序是否支持打开文件时精准跳转到指定行/列。
 * 涵盖 VS Code、VS Code Insiders、Cursor、Windsurf、Trae、Sublime Text 与 Notepad++。
 *
 * @param {string} exePath 应用程序路径
 * @returns {boolean}
 */
function supportsGotoJump(exePath) {
  if (!exePath || typeof exePath !== 'string') return false;
  const base = path.win32.basename(exePath.trim()).toLowerCase();
  return (
    base === 'code.exe' ||
    base === 'code - insiders.exe' ||
    base === 'cursor.exe' ||
    base === 'windsurf.exe' ||
    base === 'trae.exe' ||
    base === 'sublime_text.exe' ||
    base === 'notepad++.exe'
  );
}

/**
 * 根据目标编辑器类型与行列号构造命令行参数数组。
 *
 * @param {string} exePath 应用程序可执行文件路径
 * @param {string} filePath 目标文件路径
 * @param {object} [options] 可选跳行信息 { line?: number|null, column?: number|null }
 * @returns {string[]}
 */
function buildEditorLaunchArgs(exePath, filePath, options = {}) {
  const base = exePath && typeof exePath === 'string'
    ? path.win32.basename(exePath.trim()).toLowerCase()
    : '';
  const line = Number(options && options.line);
  const column = Number(options && options.column);

  if (!Number.isInteger(line) || line <= 0) {
    return [filePath];
  }

  const hasCol = Number.isInteger(column) && column > 0;
  if (
    base === 'code.exe' ||
    base === 'code - insiders.exe' ||
    base === 'cursor.exe' ||
    base === 'windsurf.exe' ||
    base === 'trae.exe'
  ) {
    return ['--goto', hasCol ? `${filePath}:${line}:${column}` : `${filePath}:${line}`];
  }
  if (base === 'sublime_text.exe') {
    return [hasCol ? `${filePath}:${line}:${column}` : `${filePath}:${line}`];
  }
  if (base === 'notepad++.exe') {
    return hasCol ? [`-n${line}`, `-c${column}`, filePath] : [`-n${line}`, filePath];
  }

  return [filePath];
}

/**
 * 以零 Shell 拼接的方式安全启动指定应用程序打开目标文件。
 * 若应用支持行号定位且存在行号线索，则自动定位到对应行（及列）。
 *
 * @param {string} exePath 应用程序可执行文件路径
 * @param {string} filePath 目标文件路径
 * @param {Function} [spawnFn] 可选 spawn 实现（测试用）
 * @param {object} [options] 可选跳行信息 { line?: number|null, column?: number|null }
 * @returns {Promise<{ launched: boolean, error?: string, args?: string[] }>}
 */
function launchWithApplication(exePath, filePath, spawnFn, options = {}) {
  const spawner = spawnFn || spawn;
  const args = buildEditorLaunchArgs(exePath, filePath, options);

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
  inspectUserConfig,
  loadUserConfig,
  findExeInPathEnv,
  findExeInWindowsRegistry,
  detectInstalledApps,
  detectInstalledAppsCached,
  clearAppDetectionCache,
  getOpenWithAppsForFile,
  supportsGotoJump,
  buildEditorLaunchArgs,
  launchWithApplication,
};
