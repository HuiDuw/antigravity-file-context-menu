'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { BROWSER_PREVIEW_EXTENSIONS, TEXT_COPY_EXTENSIONS } = require('../constants');

/**
 * 在 Windows 常见安装目录探测可用的本地应用（编辑器与浏览器）。
 *
 * @param {object} [customFs] 可选 fs 适配器（测试用）
 * @param {object} [customEnv] 可选环境变量对象（测试用）
 * @returns {Array<{ id: string, label: string, exePath: string, kind: 'editor'|'browser' }>}
 */
function detectInstalledApps(customFs, customEnv) {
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
          break;
        }
      } catch (_) {
        // 忽略无权或无效路径
      }
    }
  }
  return found;
}

/**
 * 根据目标文件属性筛选安全的「打开方式」候选应用列表与是否允许系统「选择其他应用」。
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

  // 文本脚本仅允许通过编辑器查看源码，禁止使用浏览器或系统「选择其他应用」运行
  if (isTextScript) {
    return {
      apps: apps.filter((a) => a.kind === 'editor'),
      allowSystemChooser: false,
    };
  }

  const ext = path.win32.extname(String(filePath || '')).toLowerCase();
  const isBrowserPreviewable = BROWSER_PREVIEW_EXTENSIONS.has(ext);
  const isTextLike = TEXT_COPY_EXTENSIONS.has(ext);

  if (isBrowserPreviewable) {
    const browsers = apps.filter((a) => a.kind === 'browser');
    if (isTextLike) {
      const editors = apps.filter((a) => a.kind === 'editor');
      return {
        apps: [...editors, ...browsers],
        allowSystemChooser: true,
      };
    }
    return {
      apps: browsers,
      allowSystemChooser: true,
    };
  }

  return {
    apps: apps.filter((a) => a.kind === 'editor'),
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
  detectInstalledApps,
  getOpenWithAppsForFile,
  supportsGotoJump,
  launchWithApplication,
};
