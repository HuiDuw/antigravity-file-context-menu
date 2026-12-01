'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAsarFile, rewriteAsarFiles, verifyAsarIntegrity } = require('../asar/asar-codec');
const { generateMainInjectionBlock } = require('../runtime/main-runtime');
const { generatePreloadInjectionBlock } = require('../runtime/preload-runtime');
const { inspectAsarCompatibility, inspectMarkerBlock, MAIN_ANCHOR_RE } = require('./anchors');
const {
  PACKAGE_VERSION,
  MAIN_MARKER_START,
  MAIN_MARKER_END,
  PRELOAD_MARKER_START,
  PRELOAD_MARKER_END,
  TARGET_IPC_HANDLERS_PATH,
  TARGET_PRELOAD_PATH,
  BACKUP_SUFFIX,
  META_FILENAME,
} = require('../constants');

/**
 * 安全读取指定 ASAR 包内 package.json 的产品版本号，读取失败返回 null。
 *
 * @param {string} asarPath ASAR 文件路径
 * @returns {string|null}
 */
function readAsarProductVersion(asarPath) {
  try {
    const pkg = JSON.parse(readAsarFile(asarPath, 'package.json', 'utf8'));
    return (pkg && typeof pkg.version === 'string' && pkg.version.trim()) ? pkg.version.trim() : null;
  } catch (_) {
    return null;
  }
}

/**
 * 使用 Node vm.Script 校验 JavaScript 源码语法（不执行代码），确保零语法错误后再写入 ASAR。
 *
 * @param {string} code JS 源码
 * @param {string} filename 虚拟文件名（用于报错定位）
 */
function assertValidJsSyntax(code, filename) {
  try {
    // eslint-disable-next-line no-new
    new vm.Script(code, { filename });
  } catch (err) {
    throw new Error(`${filename} 语法校验失败: ${err.message}`);
  }
}

/**
 * 向 dist/ipcHandlers.js 幂等插入或替换主进程注入区块。
 *
 * @param {string} source 原始 dist/ipcHandlers.js 内容
 * @param {string} block 注入区块
 * @returns {string} 更新后的源码
 */
function applyMainInjection(source, block) {
  const existing = inspectMarkerBlock(source, MAIN_MARKER_START, MAIN_MARKER_END);
  if (existing.malformed) {
    throw new Error('dist/ipcHandlers.js 存在损坏的注入标记，请先从备份还原');
  }
  if (existing.installed) {
    const before = source.slice(0, existing.startIdx).replace(/[ \t]+$/, '');
    const after = source.slice(existing.endIdx + MAIN_MARKER_END.length);
    return `${before}${block}${after}`;
  }
  if (!MAIN_ANCHOR_RE.test(source)) {
    throw new Error('未找到 dist/ipcHandlers.js 的 registerIpcHandlers 返回锚点');
  }
  return source.replace(MAIN_ANCHOR_RE, `\n${block}\n$1`);
}

/**
 * 向 dist/preload.js 幂等插入或替换 Preload 注入区块。
 * 若已存在其他补丁（如 antigravity-chinese），本区块追加在其后并独立起止，互不覆盖。
 *
 * @param {string} source 原始 dist/preload.js 内容
 * @param {string} block 注入区块
 * @returns {string} 更新后的源码
 */
function applyPreloadInjection(source, block) {
  const existing = inspectMarkerBlock(source, PRELOAD_MARKER_START, PRELOAD_MARKER_END);
  if (existing.malformed) {
    throw new Error('dist/preload.js 存在损坏的注入标记，请先从备份还原');
  }
  if (existing.installed) {
    const before = source.slice(0, existing.startIdx).replace(/\s+$/, '');
    const after = source.slice(existing.endIdx + PRELOAD_MARKER_END.length);
    const sep = before ? '\n\n' : '';
    return `${before}${sep}${block}${after || '\n'}`;
  }
  const trimmed = source.replace(/\s+$/, '');
  return `${trimmed}\n\n${block}\n`;
}

/**
 * 精准剥离文件中由本工具注入的标记区块，保留宿主原有代码及其他社区补丁。
 *
 * @param {string} source 文件内容
 * @param {string} startMarker 起始标记
 * @param {string} endMarker 结束标记
 * @returns {{ content: string, removed: boolean }}
 */
function stripMarkerBlock(source, startMarker, endMarker) {
  const existing = inspectMarkerBlock(source, startMarker, endMarker);
  if (existing.malformed) {
    throw new Error(`发现不完整的注入标记: ${startMarker}`);
  }
  if (!existing.installed) {
    return { content: source, removed: false };
  }
  const before = source.slice(0, existing.startIdx);
  const after = source.slice(existing.endIdx + endMarker.length);

  // 若标记区块位于文件末尾（后面仅有空白/换行），收尾保留单个换行符
  if (!after.trim()) {
    return { content: `${before.replace(/\s+$/, '')}\n`, removed: true };
  }

  // 区块位于代码中间时，仅移除标记行末尾的换行符，完整保留下一行的前导缩进
  const cleanBefore = before.replace(/[ \t]+$/, '');
  const cleanAfter = after.replace(/^\r?\n/, '');
  return { content: `${cleanBefore}${cleanAfter}`, removed: true };
}

/**
 * 安装（或幂等更新）聊天文件右键菜单补丁到指定 app.asar。
 *
 * @param {object} options 安装参数
 * @param {string} options.asarPath 目标 app.asar 路径
 * @param {boolean} [options.dryRun=false] 仅预检与语法校验，不修改磁盘文件
 * @param {boolean} [options.enableCopyPath=false] 是否开启「复制文件路径」菜单项
 * @param {string[]} [options.extraBlockedExts=[]] 额外禁止直接打开的扩展名
 * @returns {object} 安装结果报告
 */
function installPatch(options = {}) {
  const asarPath = path.resolve(options.asarPath);
  const dryRun = Boolean(options.dryRun);
  const preset = options.preset === 'minimal' ? 'minimal' : 'codex';
  const lang = ['zh', 'en', 'auto'].includes(options.lang) ? options.lang : 'auto';
  const enableCopyPath = Boolean(options.enableCopyPath);
  const extraBlockedExts = Array.isArray(options.extraBlockedExts) ? options.extraBlockedExts : [];

  const compat = inspectAsarCompatibility(asarPath);
  if (!compat.compatible) {
    const err = new Error(`兼容性检查未通过:\n- ${compat.errors.join('\n- ')}`);
    err.compat = compat;
    throw err;
  }

  const origIpc = readAsarFile(asarPath, TARGET_IPC_HANDLERS_PATH, 'utf8');
  const origPreload = readAsarFile(asarPath, TARGET_PRELOAD_PATH, 'utf8');

  const mainBlock = generateMainInjectionBlock({ extraBlockedExts });
  const preloadBlock = generatePreloadInjectionBlock({ preset, lang, enableCopyPath });

  const nextIpc = applyMainInjection(origIpc, mainBlock);
  const nextPreload = applyPreloadInjection(origPreload, preloadBlock);

  // 写入前强制语法校验
  assertValidJsSyntax(nextIpc, TARGET_IPC_HANDLERS_PATH);
  assertValidJsSyntax(nextPreload, TARGET_PRELOAD_PATH);

  const backupPath = `${asarPath}${BACKUP_SUFFIX}`;
  const metaPath = path.join(path.dirname(asarPath), META_FILENAME);
  let backupCreated = false;
  let backupRefreshed = false;
  let backupAction = 'kept';
  let backupProductVersion = compat.packageVersion || null;

  if (!dryRun) {
    // 若独立备份不存在，直接创建；若已存在但当前包是上游更新后的未打补丁全新版本且版本不同，则刷新备份避免过时
    const targetIsClean = !compat.patchState.mainInstalled && !compat.patchState.preloadInstalled;
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(asarPath, backupPath);
      backupCreated = true;
      backupAction = 'created';
    } else {
      const oldBackupVersion = readAsarProductVersion(backupPath);
      if (targetIsClean && (!oldBackupVersion || (compat.packageVersion && oldBackupVersion !== compat.packageVersion))) {
        fs.copyFileSync(asarPath, backupPath);
        backupRefreshed = true;
        backupAction = 'refreshed';
      } else {
        backupProductVersion = oldBackupVersion || backupProductVersion;
      }
    }

    rewriteAsarFiles(
      asarPath,
      {
        [TARGET_IPC_HANDLERS_PATH]: Buffer.from(nextIpc, 'utf8'),
        [TARGET_PRELOAD_PATH]: Buffer.from(nextPreload, 'utf8'),
      },
      asarPath
    );

    const integrityCheck = verifyAsarIntegrity(asarPath, [
      TARGET_IPC_HANDLERS_PATH,
      TARGET_PRELOAD_PATH,
    ]);
    if (!integrityCheck.valid) {
      throw new Error(`写入后 SHA256 完整性校验失败: ${JSON.stringify(integrityCheck.mismatches)}`);
    }

    const meta = {
      name: 'antigravity-file-context-menu',
      version: PACKAGE_VERSION,
      installedAt: new Date().toISOString(),
      targetProductVersion: compat.packageVersion,
      backupProductVersion,
      preset,
      lang,
      enableCopyPath,
      extraBlockedExts,
      coexistedWithChinese: compat.coexistence.chineseLocalizationDetected,
      backupFile: path.basename(backupPath),
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  }

  return {
    ok: true,
    dryRun,
    asarPath,
    backupPath,
    backupCreated,
    backupRefreshed,
    backupAction,
    backupProductVersion,
    metaPath,
    preset,
    lang,
    enableCopyPath,
    targetPackageVersion: compat.packageVersion,
    coexistedWithChinese: compat.coexistence.chineseLocalizationDetected,
  };
}

/**
 * 卸载补丁：默认精准剥离本工具注入区块（保留汉化等其他补丁）；
 * 若传入 `fromBackup: true`，则直接用 `app.asar.agy-fcm.bak` 整包还原。
 *
 * @param {object} options 卸载参数
 * @param {string} options.asarPath 目标 app.asar 路径
 * @param {boolean} [options.fromBackup=false] 是否从独立备份整包还原
 * @param {boolean} [options.dryRun=false] 仅试运行不写入磁盘
 * @returns {object} 卸载结果
 */
function uninstallPatch(options = {}) {
  const asarPath = path.resolve(options.asarPath);
  const fromBackup = Boolean(options.fromBackup);
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);
  const backupPath = `${asarPath}${BACKUP_SUFFIX}`;
  const metaPath = path.join(path.dirname(asarPath), META_FILENAME);

  if (fromBackup) {
    if (!fs.existsSync(backupPath)) {
      throw new Error(`未找到独立备份文件: ${backupPath}`);
    }
    const currentVersion = readAsarProductVersion(asarPath);
    const backupVersion = readAsarProductVersion(backupPath);
    if (currentVersion && backupVersion && currentVersion !== backupVersion && !force) {
      throw new Error(
        `备份版本 (${backupVersion}) 与当前客户端版本 (${currentVersion}) 不一致，已拦截整包还原以防客户端无法启动。请改用不带 --from-backup 的精准卸载，或加 --force 强制还原`
      );
    }
    if (!dryRun) {
      fs.copyFileSync(backupPath, asarPath);
      if (fs.existsSync(metaPath)) {
        fs.unlinkSync(metaPath);
      }
    }
    return {
      ok: true,
      mode: 'from-backup',
      dryRun,
      asarPath,
      backupPath,
      currentVersion,
      backupVersion,
    };
  }

  const origIpc = readAsarFile(asarPath, TARGET_IPC_HANDLERS_PATH, 'utf8');
  const origPreload = readAsarFile(asarPath, TARGET_PRELOAD_PATH, 'utf8');

  const ipcRes = stripMarkerBlock(origIpc, MAIN_MARKER_START, MAIN_MARKER_END);
  const preloadRes = stripMarkerBlock(origPreload, PRELOAD_MARKER_START, PRELOAD_MARKER_END);

  if (ipcRes.removed) {
    assertValidJsSyntax(ipcRes.content, TARGET_IPC_HANDLERS_PATH);
  }
  if (preloadRes.removed) {
    assertValidJsSyntax(preloadRes.content, TARGET_PRELOAD_PATH);
  }

  if (!dryRun && (ipcRes.removed || preloadRes.removed)) {
    const replacements = {};
    if (ipcRes.removed) replacements[TARGET_IPC_HANDLERS_PATH] = Buffer.from(ipcRes.content, 'utf8');
    if (preloadRes.removed) replacements[TARGET_PRELOAD_PATH] = Buffer.from(preloadRes.content, 'utf8');
    rewriteAsarFiles(asarPath, replacements, asarPath);
  }

  if (!dryRun && fs.existsSync(metaPath)) {
    fs.unlinkSync(metaPath);
  }

  return {
    ok: true,
    mode: 'strip-markers',
    dryRun,
    asarPath,
    removedMain: ipcRes.removed,
    removedPreload: preloadRes.removed,
  };
}

module.exports = {
  readAsarProductVersion,
  assertValidJsSyntax,
  applyMainInjection,
  applyPreloadInjection,
  stripMarkerBlock,
  installPatch,
  uninstallPatch,
};
