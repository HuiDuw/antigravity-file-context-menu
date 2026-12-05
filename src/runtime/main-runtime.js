'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  PACKAGE_VERSION,
  MAIN_MARKER_START,
  MAIN_MARKER_END,
  IPC_INSPECT_TARGET,
  IPC_EXECUTE_ACTION,
  IPC_SHOW_ICON_MENU,
  USER_CONFIG_FILENAME,
  EXECUTABLE_EXTENSIONS,
  TEXT_SCRIPT_EXTENSIONS,
  TEXT_COPY_EXTENSIONS,
  IMAGE_COPY_EXTENSIONS,
  BROWSER_PREVIEW_EXTENSIONS,
  OFFICE_WORD_EXTENSIONS,
  OFFICE_EXCEL_EXTENSIONS,
  OFFICE_PPT_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  MAX_COPY_TEXT_BYTES,
  MAX_COPY_IMAGE_BYTES,
  NON_LOCAL_PROTOCOLS,
} = require('../constants');

/**
 * 读取核心模块源码并剥离顶部 'use strict' 与 require/module.exports，
 * 以单一来源（Single Source of Truth）方式内联到主进程注入 IIFE 中，避免逻辑重复维护。
 *
 * @param {string} relFile 相对 src 目录路径
 * @returns {string} 可直接内联的函数体源码
 */
function loadCoreModuleBody(relFile) {
  const fullPath = path.join(__dirname, '..', relFile);
  const src = fs.readFileSync(fullPath, 'utf8');
  return src
    .replace(/^'use strict';\s*/m, '')
    .replace(/^const\s+\{[^}]+\}\s*=\s*require\([^)]+\);\s*$/gm, '')
    .replace(/^const\s+\w+\s*=\s*require\([^)]+\);\s*$/gm, '')
    .replace(/module\.exports\s*=\s*\{[\s\S]*?\};\s*$/m, '')
    .trim();
}

/**
 * 生成注入到 `dist/ipcHandlers.js` 中 `registerIpcHandlers` 末尾的完整代码区块。
 * 宿主作用域内已具备 `electron_1` 与 `localOnly` 函数。
 *
 * @param {object} [options] 配置项
 * @param {string[]} [options.extraBlockedExts=[]] 额外禁止直接打开的扩展名
 * @returns {string} 包含起止标记的自包含 JavaScript 源码
 */
function generateMainInjectionBlock(options = {}) {
  const extraBlockedExts = Array.isArray(options.extraBlockedExts) ? options.extraBlockedExts : [];
  const pathResolverBody = loadCoreModuleBody('core/path-resolver.js');
  const openWithBody = loadCoreModuleBody('core/open-with.js');
  const fileActionsBody = loadCoreModuleBody('core/file-actions.js');

  return [
    MAIN_MARKER_START,
    `  try {`,
    `    (function initAgyFileContextMenuMain() {`,
    `      const fs = require('node:fs');`,
    `      const os = require('node:os');`,
    `      const path = require('node:path');`,
    `      const { pathToFileURL } = require('node:url');`,
    `      const { spawn, execFileSync } = require('node:child_process');`,
    `      const PACKAGE_VERSION = ${JSON.stringify(PACKAGE_VERSION)};`,
    `      const USER_CONFIG_FILENAME = ${JSON.stringify(USER_CONFIG_FILENAME)};`,
    `      const EXECUTABLE_EXTENSIONS = new Set(${JSON.stringify(Array.from(EXECUTABLE_EXTENSIONS))});`,
    `      const TEXT_SCRIPT_EXTENSIONS = new Set(${JSON.stringify(Array.from(TEXT_SCRIPT_EXTENSIONS))});`,
    `      const TEXT_COPY_EXTENSIONS = new Set(${JSON.stringify(Array.from(TEXT_COPY_EXTENSIONS))});`,
    `      const IMAGE_COPY_EXTENSIONS = new Set(${JSON.stringify(Array.from(IMAGE_COPY_EXTENSIONS))});`,
    `      const BROWSER_PREVIEW_EXTENSIONS = new Set(${JSON.stringify(Array.from(BROWSER_PREVIEW_EXTENSIONS))});`,
    `      const OFFICE_WORD_EXTENSIONS = new Set(${JSON.stringify(Array.from(OFFICE_WORD_EXTENSIONS))});`,
    `      const OFFICE_EXCEL_EXTENSIONS = new Set(${JSON.stringify(Array.from(OFFICE_EXCEL_EXTENSIONS))});`,
    `      const OFFICE_PPT_EXTENSIONS = new Set(${JSON.stringify(Array.from(OFFICE_PPT_EXTENSIONS))});`,
    `      const MARKDOWN_EXTENSIONS = new Set(${JSON.stringify(Array.from(MARKDOWN_EXTENSIONS))});`,
    `      const MAX_COPY_TEXT_BYTES = ${JSON.stringify(MAX_COPY_TEXT_BYTES)};`,
    `      const MAX_COPY_IMAGE_BYTES = ${JSON.stringify(MAX_COPY_IMAGE_BYTES)};`,
    `      const NON_LOCAL_PROTOCOLS = ${JSON.stringify(NON_LOCAL_PROTOCOLS)};`,
    `      const DEFAULT_EXTRA_BLOCKED_EXTS = ${JSON.stringify(extraBlockedExts)};`,
    ``,
    pathResolverBody
      .split('\n')
      .map((line) => `      ${line}`)
      .join('\n'),
    ``,
    openWithBody
      .split('\n')
      .map((line) => `      ${line}`)
      .join('\n'),
    ``,
    fileActionsBody
      .split('\n')
      .map((line) => `      ${line}`)
      .join('\n'),
    ``,
    `      const iconCache = new Map();`,
    `      async function resolveSmallIcon(iconPath) {`,
    `        if (!iconPath || typeof iconPath !== 'string') return undefined;`,
    `        if (!electron_1.app || typeof electron_1.app.getFileIcon !== 'function') return undefined;`,
    `        const key = iconPath.toLowerCase();`,
    `        if (iconCache.has(key)) return iconCache.get(key) || undefined;`,
    `        try {`,
    `          const img = await electron_1.app.getFileIcon(iconPath, { size: 'small' });`,
    `          const valid = img && typeof img.isEmpty === 'function' && !img.isEmpty() ? img : null;`,
    `          if (iconCache.size > 200) iconCache.clear();`,
    `          iconCache.set(key, valid);`,
    `          return valid || undefined;`,
    `        } catch (_) {`,
    `          return undefined;`,
    `        }`,
    `      }`,
    ``,
    `      async function buildIconMenuTemplate(items, onSelect) {`,
    `        return Promise.all((items || []).map(async (item) => {`,
    `          if (item.type === 'separator') {`,
    `            return { type: 'separator' };`,
    `          }`,
    `          if (item.type === 'submenu' || (item.submenu && item.submenu.length > 0)) {`,
    `            const [icon, submenu] = await Promise.all([`,
    `              resolveSmallIcon(item.iconPath),`,
    `              buildIconMenuTemplate(item.submenu || [], onSelect),`,
    `            ]);`,
    `            return {`,
    `              id: item.id,`,
    `              label: item.label || '',`,
    `              type: 'submenu',`,
    `              enabled: !item.disabled,`,
    `              icon,`,
    `              submenu,`,
    `            };`,
    `          }`,
    `          const icon = await resolveSmallIcon(item.iconPath);`,
    `          return {`,
    `            id: item.id,`,
    `            label: item.label || '',`,
    `            type: item.type || 'normal',`,
    `            checked: item.checked,`,
    `            enabled: !item.disabled,`,
    `            accelerator: item.accelerator,`,
    `            icon,`,
    `            click: () => onSelect(item.id),`,
    `          };`,
    `        }));`,
    `      }`,
    ``,
    `      localOnly(${JSON.stringify(IPC_SHOW_ICON_MENU)}, async (event, items) => {`,
    `        const win = (event && event.sender && electron_1.BrowserWindow &&`,
    `          typeof electron_1.BrowserWindow.fromWebContents === 'function' &&`,
    `          electron_1.BrowserWindow.fromWebContents(event.sender)) ||`,
    `          (electron_1.BrowserWindow && typeof electron_1.BrowserWindow.getFocusedWindow === 'function' &&`,
    `            electron_1.BrowserWindow.getFocusedWindow());`,
    `        if (!win || !Array.isArray(items) || items.length === 0 || !electron_1.Menu) {`,
    `          return null;`,
    `        }`,
    `        return new Promise((resolve) => {`,
    `          let settled = false;`,
    `          void buildIconMenuTemplate(items, (id) => {`,
    `            if (!settled) {`,
    `              settled = true;`,
    `              resolve(id);`,
    `            }`,
    `          }).then((template) => {`,
    `            const menu = electron_1.Menu.buildFromTemplate(template);`,
    `            menu.popup({`,
    `              window: win,`,
    `              callback: () => {`,
    `                setImmediate(() => {`,
    `                  if (!settled) {`,
    `                    settled = true;`,
    `                    resolve(null);`,
    `                  }`,
    `                });`,
    `              },`,
    `            });`,
    `          }).catch(() => {`,
    `            if (!settled) {`,
    `              settled = true;`,
    `              resolve(null);`,
    `            }`,
    `          });`,
    `        });`,
    `      });`,
    ``,
    `      localOnly(${JSON.stringify(IPC_INSPECT_TARGET)}, async (_event, payload) => {`,
    `        const userCfg = loadUserConfig();`,
    `        const mergedExtraBlocked = Array.from(new Set([`,
    `          ...(DEFAULT_EXTRA_BLOCKED_EXTS || []),`,
    `          ...((payload && payload.extraBlockedExts) || []),`,
    `          ...(userCfg.extraBlockedExts || []),`,
    `        ]));`,
    `        const mergedPayload = Object.assign({}, payload || {}, {`,
    `          extraBlockedExts: mergedExtraBlocked,`,
    `        });`,
    `        const res = resolveTargetCandidate(mergedPayload);`,
    `        if (res && res.status === 'ok') {`,
    `          const apps = detectInstalledAppsCached(userCfg.customApps);`,
    `          res.openWith = getOpenWithAppsForFile(res.filePath, res, apps);`,
    `        } else if (res && res.status === 'ambiguous' && Array.isArray(res.candidates)) {`,
    `          const apps = detectInstalledAppsCached(userCfg.customApps);`,
    `          res.candidates = res.candidates.map((cand) => Object.assign({}, cand, {`,
    `            openWith: getOpenWithAppsForFile(cand.filePath, cand, apps),`,
    `          }));`,
    `        }`,
    `        return res;`,
    `      });`,
    ``,
    `      let lastSaveDir = null;`,
    `      const getElectronPath = (name) => {`,
    `        try {`,
    `          return electron_1.app && typeof electron_1.app.getPath === 'function' ? electron_1.app.getPath(name) : '';`,
    `        } catch (_) {`,
    `          return '';`,
    `        }`,
    `      };`,
    ``,
    `      localOnly(${JSON.stringify(IPC_EXECUTE_ACTION)}, async (event, request) => {`,
    `        const userCfg = loadUserConfig();`,
    `        const mergedExtraBlocked = Array.from(new Set([`,
    `          ...(DEFAULT_EXTRA_BLOCKED_EXTS || []),`,
    `          ...((request && request.extraBlockedExts) || []),`,
    `          ...(userCfg.extraBlockedExts || []),`,
    `        ]));`,
    `        const mergedReq = Object.assign({}, request || {}, {`,
    `          extraBlockedExts: mergedExtraBlocked,`,
    `        });`,
    `        const senderWin = event && event.sender && electron_1.BrowserWindow &&`,
    `          typeof electron_1.BrowserWindow.fromWebContents === 'function'`,
    `          ? electron_1.BrowserWindow.fromWebContents(event.sender)`,
    `          : undefined;`,
    `        return executeFileAction(mergedReq, {`,
    `          fs,`,
    `          shell: electron_1.shell,`,
    `          clipboard: electron_1.clipboard,`,
    `          dialog: electron_1.dialog,`,
    `          nativeImage: electron_1.nativeImage,`,
    `          browserWindow: senderWin,`,
    `          downloadsDir: getElectronPath('downloads'),`,
    `          desktopDir: getElectronPath('desktop'),`,
    `          lastSaveDir,`,
    `          onSaveDirUsed: (dir) => { lastSaveDir = dir; },`,
    `          platform: process.platform,`,
    `        });`,
    `      });`,
    ``,
    `      if (typeof globalThis !== 'undefined') {`,
    `        globalThis.__AGY_FILE_MENU_MAIN_VERSION__ = PACKAGE_VERSION;`,
    `      }`,
    `    })();`,
    `  } catch (agyFileMenuMainErr) {`,
    `    if (typeof console !== 'undefined' && console.warn) {`,
    `      console.warn('[AGY-FileMenu] 主进程初始化失败:', agyFileMenuMainErr);`,
    `    }`,
    `  }`,
    MAIN_MARKER_END,
  ].join('\n');
}

module.exports = {
  generateMainInjectionBlock,
};
