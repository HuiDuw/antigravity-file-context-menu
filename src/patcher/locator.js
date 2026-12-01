'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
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

module.exports = {
  getCandidateInstallDirs,
  locateAntigravity,
  checkAntigravityRunning,
};
