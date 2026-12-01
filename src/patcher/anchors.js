'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readAsarFile } = require('../asar/asar-codec');
const {
  MAIN_MARKER_START,
  MAIN_MARKER_END,
  PRELOAD_MARKER_START,
  PRELOAD_MARKER_END,
  TARGET_IPC_HANDLERS_PATH,
  TARGET_PRELOAD_PATH,
  META_FILENAME,
} = require('../constants');

// 主进程注入锚点：registerIpcHandlers 函数结尾返回控制对象的位置
const MAIN_ANCHOR_RE = /\n([ \t]*return\s*\{\s*\r?\n[ \t]*closeContextMenu\s*:)/;

// 社区汉化补丁标记（只读识别，确保与其和平共存）
const CHINESE_MARKER_START = '// --- Antigravity Chinese Localization Injection Start ---';

/**
 * 检查单个字符串内起止标记区块的状态。
 *
 * @param {string} content 文件内容
 * @param {string} startMarker 起始标记
 * @param {string} endMarker 结束标记
 * @returns {{ installed: boolean, malformed: boolean, startIdx: number, endIdx: number }}
 */
function inspectMarkerBlock(content, startMarker, endMarker) {
  const startIdx = content.indexOf(startMarker);
  const endIdx = content.indexOf(endMarker);
  if (startIdx === -1 && endIdx === -1) {
    return { installed: false, malformed: false, startIdx: -1, endIdx: -1 };
  }
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return { installed: false, malformed: true, startIdx, endIdx };
  }
  return { installed: true, malformed: false, startIdx, endIdx };
}

/**
 * 只读检查指定 ASAR 包与本补丁的兼容性、注入锚点及共存状态。
 * 绝不修改目标 ASAR 文件。
 *
 * @param {string} asarPath app.asar 路径
 * @returns {object} 兼容性检查报告
 */
function inspectAsarCompatibility(asarPath) {
  let pkgJson = null;
  try {
    pkgJson = JSON.parse(readAsarFile(asarPath, 'package.json', 'utf8'));
  } catch (_) {
    pkgJson = null;
  }

  let ipcContent = '';
  let preloadContent = '';
  const errors = [];

  try {
    ipcContent = readAsarFile(asarPath, TARGET_IPC_HANDLERS_PATH, 'utf8');
  } catch (err) {
    errors.push(`缺少 ${TARGET_IPC_HANDLERS_PATH}: ${err.message}`);
  }

  try {
    preloadContent = readAsarFile(asarPath, TARGET_PRELOAD_PATH, 'utf8');
  } catch (err) {
    errors.push(`缺少 ${TARGET_PRELOAD_PATH}: ${err.message}`);
  }

  const mainAnchorMatched = Boolean(ipcContent && MAIN_ANCHOR_RE.test(ipcContent));
  const hasShowContextMenu = Boolean(ipcContent && ipcContent.includes("'window:show-context-menu'"));
  const hasRevealHandler = Boolean(ipcContent && ipcContent.includes("'shell:reveal-in-file-picker'"));
  const hasLocalOnly = Boolean(ipcContent && /function\s+localOnly\s*\(/.test(ipcContent));

  const hasIpcRenderer = Boolean(preloadContent && preloadContent.includes('ipcRenderer'));
  const hasWebFrame = Boolean(preloadContent && preloadContent.includes('webFrame'));

  if (ipcContent && !mainAnchorMatched) {
    errors.push('dist/ipcHandlers.js 未找到 registerIpcHandlers 返回锚点（return { closeContextMenu: ... }）');
  }
  if (ipcContent && !hasShowContextMenu) {
    errors.push('dist/ipcHandlers.js 未找到 window:show-context-menu 通道');
  }
  if (ipcContent && !hasLocalOnly) {
    errors.push('dist/ipcHandlers.js 未找到 localOnly 注册助手');
  }
  if (preloadContent && !hasIpcRenderer) {
    errors.push('dist/preload.js 未找到 electron_1.ipcRenderer');
  }

  const mainBlock = inspectMarkerBlock(ipcContent, MAIN_MARKER_START, MAIN_MARKER_END);
  const preloadBlock = inspectMarkerBlock(preloadContent, PRELOAD_MARKER_START, PRELOAD_MARKER_END);

  if (mainBlock.malformed) {
    errors.push('dist/ipcHandlers.js 存在损坏的注入标记区块');
  }
  if (preloadBlock.malformed) {
    errors.push('dist/preload.js 存在损坏的注入标记区块');
  }

  const chineseDetected = Boolean(preloadContent && preloadContent.includes(CHINESE_MARKER_START));
  const metaPath = path.join(path.dirname(asarPath), META_FILENAME);
  let meta = null;
  if (fs.existsSync(metaPath)) {
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch (_) {
      meta = null;
    }
  }

  return {
    compatible: errors.length === 0,
    errors,
    productName: (pkgJson && pkgJson.productName) || null,
    packageVersion: (pkgJson && pkgJson.version) || null,
    anchors: {
      mainReturnAnchor: mainAnchorMatched,
      showContextMenuChannel: hasShowContextMenu,
      revealInFilePickerChannel: hasRevealHandler,
      localOnlyHelper: hasLocalOnly,
      preloadIpcRenderer: hasIpcRenderer,
      preloadWebFrame: hasWebFrame,
    },
    patchState: {
      mainInstalled: mainBlock.installed,
      preloadInstalled: preloadBlock.installed,
      fullyInstalled: mainBlock.installed && preloadBlock.installed,
      meta,
    },
    coexistence: {
      chineseLocalizationDetected: chineseDetected,
    },
  };
}

module.exports = {
  MAIN_ANCHOR_RE,
  inspectMarkerBlock,
  inspectAsarCompatibility,
};
