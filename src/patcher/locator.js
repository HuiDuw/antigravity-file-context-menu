'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, execFile, spawn } = require('node:child_process');
const { BACKUP_SUFFIX, META_FILENAME } = require('../constants');

/**
 * 获取 Windows 平台上默认可能安装 Google Antigravity 的根目录候选列表。
 *
 * @returns {string[]}
 */
function getCandidateInstallDirs() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const raw = [
    localAppData ? path.join(localAppData, 'Programs', 'Antigravity') : '',
    localAppData ? path.join(localAppData, 'Antigravity') : '',
    path.join(programFiles, 'Antigravity'),
    path.join(programFilesX86, 'Antigravity'),
  ].filter(Boolean);

  return Array.from(new Set(raw));
}

/**
 * 定位目标 Antigravity 客户端与 app.asar 路径。
 * 支持通过 `--asar` 或 `--app-dir` 显式指定（推荐用于副本集成测试与便携版安装）。
 *
 * @param {object} [options] 定位参数
 * @param {string} [options.asar] 直接指定的 app.asar 路径
 * @param {string} [options.appDir] 指定的 Antigravity 安装目录
 * @returns {{ found: boolean, appDir: string|null, resourcesDir: string|null, asarPath: string|null, backupPath: string|null, metaPath: string|null, appVersion: string|null, isCustomTarget: boolean }}
 */
function locateAntigravity(options = {}) {
  if (options.asar) {
    const asarPath = path.resolve(options.asar);
    const resourcesDir = path.dirname(asarPath);
    const appDir = path.dirname(resourcesDir);
    const versionFile = path.join(appDir, 'version');
    const appVersion = fs.existsSync(versionFile) ? fs.readFileSync(versionFile, 'utf8').trim() : null;
    return {
      found: fs.existsSync(asarPath),
      appDir,
      resourcesDir,
      asarPath,
      backupPath: `${asarPath}${BACKUP_SUFFIX}`,
      metaPath: path.join(resourcesDir, META_FILENAME),
      appVersion,
      isCustomTarget: true,
    };
  }

  const dirs = options.appDir ? [path.resolve(options.appDir)] : getCandidateInstallDirs();
  for (const dir of dirs) {
    const resourcesDir = path.join(dir, 'resources');
    const asarPath = path.join(resourcesDir, 'app.asar');
    if (fs.existsSync(asarPath)) {
      const versionFile = path.join(dir, 'version');
      const appVersion = fs.existsSync(versionFile) ? fs.readFileSync(versionFile, 'utf8').trim() : null;
      return {
        found: true,
        appDir: dir,
        resourcesDir,
        asarPath,
        backupPath: `${asarPath}${BACKUP_SUFFIX}`,
        metaPath: path.join(resourcesDir, META_FILENAME),
        appVersion,
        isCustomTarget: Boolean(options.appDir),
      };
    }
  }

  return {
    found: false,
    appDir: null,
    resourcesDir: null,
    asarPath: null,
    backupPath: null,
    metaPath: null,
    appVersion: null,
    isCustomTarget: Boolean(options.appDir),
  };
}

/**
 * 只读检查当前系统是否有运行中的 Antigravity.exe 进程。
 * 在 Windows 上覆盖真实安装目录下的 app.asar 前应先关闭客户端，否则可能遇到文件锁或未生效。
 *
 * @returns {{ running: boolean, pids: number[] }}
 */
function checkAntigravityRunning() {
  if (process.platform !== 'win32') {
    return { running: false, pids: [] };
  }
  try {
    const output = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const pids = [];
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/"Antigravity\.exe","(\d+)"/i);
      if (match) {
        pids.push(Number(match[1]));
      }
    }
    return { running: pids.length > 0, pids };
  } catch (_) {
    return { running: false, pids: [] };
  }
}

/**
 * 获取 Antigravity 主程序可执行文件路径。
 *
 * @param {string|null} appDir 客户端安装目录
 * @returns {string|null}
 */
function getAntigravityExePath(appDir) {
  if (!appDir || typeof appDir !== 'string') return null;
  return path.join(appDir, 'Antigravity.exe');
}

/**
 * 异步安全关闭运行中的 Antigravity.exe 进程：
 * 1. 先发送温和终止信号 `taskkill /IM Antigravity.exe /T` 并等待进程自行清理退出；
 * 2. 若超时仍有残留进程，再执行 `/F` 强制关闭并等待文件锁彻底释放。
 *
 * @param {object} [options] 可选项（支持测试注入 mock）
 * @returns {Promise<{ stopped: boolean, alreadyStopped: boolean, forced: boolean, initialPids: number[], remainingPids: number[] }>}
 */
async function stopAntigravityProcesses(options = {}) {
  const platform = options.platform || process.platform;
  const checkRunningFn = options.checkRunningFn || checkAntigravityRunning;
  const execFileFn = options.execFileFn || ((file, args, opts) => new Promise((resolve) => {
    execFile(file, args, opts, (err, stdout, stderr) => resolve({ err, stdout, stderr }));
  }));
  const sleepFn = options.sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const gracefulTimeoutMs = Number.isFinite(options.gracefulTimeoutMs) ? options.gracefulTimeoutMs : 5000;
  const forceTimeoutMs = Number.isFinite(options.forceTimeoutMs) ? options.forceTimeoutMs : 3000;
  const pollIntervalMs = Number.isFinite(options.pollIntervalMs) ? options.pollIntervalMs : 250;

  if (platform !== 'win32') {
    return { stopped: true, alreadyStopped: true, forced: false, initialPids: [], remainingPids: [] };
  }

  const initial = checkRunningFn();
  if (!initial.running) {
    return { stopped: true, alreadyStopped: true, forced: false, initialPids: [], remainingPids: [] };
  }

  // 第一阶段：温和结束进程树
  await execFileFn('taskkill', ['/IM', 'Antigravity.exe', '/T'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });

  let elapsed = 0;
  let cur = checkRunningFn();
  while (cur.running && elapsed < gracefulTimeoutMs) {
    await sleepFn(pollIntervalMs);
    elapsed += pollIntervalMs;
    cur = checkRunningFn();
  }

  if (!cur.running) {
    // 额外短暂停顿，确保 Windows 完全释放文件句柄锁
    await sleepFn(300);
    return {
      stopped: true,
      alreadyStopped: false,
      forced: false,
      initialPids: initial.pids,
      remainingPids: [],
    };
  }

  // 第二阶段：超时后强制结束残留进程
  await execFileFn('taskkill', ['/IM', 'Antigravity.exe', '/T', '/F'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });

  elapsed = 0;
  cur = checkRunningFn();
  while (cur.running && elapsed < forceTimeoutMs) {
    await sleepFn(pollIntervalMs);
    elapsed += pollIntervalMs;
    cur = checkRunningFn();
  }

  if (!cur.running) {
    await sleepFn(300);
  }

  return {
    stopped: !cur.running,
    alreadyStopped: false,
    forced: true,
    initialPids: initial.pids,
    remainingPids: cur.pids,
  };
}

/**
 * 以后台分离进程启动 Google Antigravity 桌面端（零 Shell 拼接）。
 *
 * @param {string} exePath Antigravity.exe 路径
 * @param {Function} [spawnFn] 可选 spawn 函数（测试用）
 * @returns {Promise<{ launched: boolean, error?: string }>}
 */
function launchAntigravity(exePath, spawnFn) {
  const spawner = spawnFn || spawn;
  if (!exePath || typeof exePath !== 'string') {
    return Promise.resolve({ launched: false, error: '未提供有效的客户端可执行文件路径' });
  }
  return new Promise((resolve) => {
    try {
      const child = spawner(exePath, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        shell: false,
      });
      child.once('error', (err) => {
        resolve({ launched: false, error: err ? err.message : '启动客户端失败' });
      });
      child.once('spawn', () => {
        if (typeof child.unref === 'function') {
          child.unref();
        }
        resolve({ launched: true });
      });
    } catch (err) {
      resolve({ launched: false, error: err ? err.message : '无法启动客户端' });
    }
  });
}

module.exports = {
  getCandidateInstallDirs,
  locateAntigravity,
  checkAntigravityRunning,
  getAntigravityExePath,
  stopAntigravityProcesses,
  launchAntigravity,
};
