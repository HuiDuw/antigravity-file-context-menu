'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {
  computeIntegrity,
  serializeAsarHeader,
  readAsarFile,
  verifyAsarIntegrity,
} = require('../src/asar/asar-codec');
const { inspectAsarCompatibility } = require('../src/patcher/anchors');
const { installPatch, uninstallPatch } = require('../src/patcher/installer');
const { buildMainWorldBridgeTemplate } = require('../src/runtime/preload-runtime');

/**
 * 在临时目录中构建包含模拟宿主代码、SHA256 integrity 与模拟汉化补丁的测试 ASAR。
 */
function buildMockAsar(asarPath, options = {}) {
  const version = options.version || '2.36.0';
  const pkgBuf = Buffer.from(
    JSON.stringify({ name: 'antigravity', productName: 'Antigravity', version }),
    'utf8'
  );

  const ipcSource = options.brokenAnchor
    ? `'use strict'; function registerIpcHandlers() { return {}; }`
    : [
        `'use strict';`,
        `const electron_1 = require('electron');`,
        `function localOnly(ch, fn) { electron_1.ipcMain.handle(ch, fn); }`,
        `function registerIpcHandlers() {`,
        `  electron_1.ipcMain.handle('window:show-context-menu', async () => null);`,
        `  localOnly('shell:reveal-in-file-picker', () => {});`,
        `  return {`,
        `        closeContextMenu: () => {},`,
        `  };`,
        `}`,
      ].join('\n');

  const chineseTail = options.withChinese
    ? [
        ``,
        `// --- Antigravity Chinese Localization Injection Start ---`,
        `globalThis.__AGY_CHINESE_TEST__ = true;`,
        `// --- Antigravity Chinese Localization Injection End ---`,
      ].join('\n')
    : '';

  const preloadSource = [
    `'use strict';`,
    `const electron_1 = require('electron');`,
    `const { ipcRenderer, webFrame } = electron_1;`,
    chineseTail,
  ].join('\n');

  const ipcBuf = Buffer.from(ipcSource, 'utf8');
  const preloadBuf = Buffer.from(preloadSource, 'utf8');
  const extraBuf = Buffer.from('unchanged-binary-payload', 'utf8');

  let offset = 0;
  const header = {
    files: {
      'package.json': {
        size: pkgBuf.length,
        offset: String(offset),
        integrity: computeIntegrity(pkgBuf),
      },
      dist: {
        files: {
          'ipcHandlers.js': {
            size: ipcBuf.length,
            offset: String((offset += pkgBuf.length)),
            integrity: computeIntegrity(ipcBuf),
          },
          'preload.js': {
            size: preloadBuf.length,
            offset: String((offset += ipcBuf.length)),
            integrity: computeIntegrity(preloadBuf),
          },
          'native.node': {
            size: 128,
            unpacked: true,
          },
          'extra.dat': {
            size: extraBuf.length,
            offset: String((offset += preloadBuf.length)),
            integrity: computeIntegrity(extraBuf),
          },
        },
      },
    },
  };

  const headerBuf = serializeAsarHeader(header);
  const fullBuf = Buffer.concat([headerBuf, pkgBuf, ipcBuf, preloadBuf, extraBuf]);
  fs.writeFileSync(asarPath, fullBuf);

  return { ipcSource, preloadSource };
}

test('ASAR 补丁安装、幂等重装、与社区汉化共存、精准卸载及备份还原全链路', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-asar-'));
  try {
    const asarPath = path.join(tmpDir, 'app.asar');
    const { ipcSource, preloadSource } = buildMockAsar(asarPath, { withChinese: true });

    // 1. 首次兼容检查
    const compatBefore = inspectAsarCompatibility(asarPath);
    assert.equal(compatBefore.compatible, true);
    assert.equal(compatBefore.coexistence.chineseLocalizationDetected, true);
    assert.equal(compatBefore.patchState.fullyInstalled, false);

    // 2. Dry-Run 不改磁盘
    const dryRes = installPatch({ asarPath, dryRun: true });
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.dryRun, true);
    assert.equal(fs.existsSync(`${asarPath}.agy-fcm.bak`), false);

    // 3. 正式安装
    const installRes = installPatch({ asarPath, enableCopyPath: true });
    assert.equal(installRes.ok, true);
    assert.equal(installRes.backupCreated, true);
    assert.equal(fs.existsSync(`${asarPath}.agy-fcm.bak`), true);

    const compatAfter = inspectAsarCompatibility(asarPath);
    assert.equal(compatAfter.patchState.fullyInstalled, true);
    assert.equal(compatAfter.coexistence.chineseLocalizationDetected, true);

    // 验证新 ASAR 中未修改文件与 SHA256 integrity 全部有效，且 JS 语法无错
    const integrity = verifyAsarIntegrity(asarPath);
    assert.equal(integrity.valid, true);
    assert.equal(readAsarFile(asarPath, 'dist/extra.dat', 'utf8'), 'unchanged-binary-payload');

    const patchedIpc = readAsarFile(asarPath, 'dist/ipcHandlers.js', 'utf8');
    const patchedPreload = readAsarFile(asarPath, 'dist/preload.js', 'utf8');
    assert.doesNotThrow(() => new vm.Script(patchedIpc));
    assert.doesNotThrow(() => new vm.Script(patchedPreload));
    assert.doesNotThrow(() => new vm.Script(`${buildMainWorldBridgeTemplate()}("test-token")`));
    assert.match(patchedPreload, /__AGY_CHINESE_TEST__/);

    // 4. 幂等二次安装不重复追加区块，也不覆盖已有备份
    const secondInstall = installPatch({ asarPath, enableCopyPath: false });
    assert.equal(secondInstall.backupCreated, false);
    const twicePreload = readAsarFile(asarPath, 'dist/preload.js', 'utf8');
    const startCount = twicePreload.split('Antigravity File ContextMenu Preload Injection Start').length - 1;
    assert.equal(startCount, 1);

    // 5. 精准卸载：剥离自身区块同时保留汉化区块
    const stripRes = uninstallPatch({ asarPath });
    assert.equal(stripRes.ok, true);
    assert.equal(stripRes.removedMain, true);
    assert.equal(stripRes.removedPreload, true);

    const afterStripIpc = readAsarFile(asarPath, 'dist/ipcHandlers.js', 'utf8');
    const afterStripPreload = readAsarFile(asarPath, 'dist/preload.js', 'utf8');
    assert.equal(afterStripIpc.trim(), ipcSource.trim());
    assert.equal(afterStripPreload.trim(), preloadSource.trim());
    assert.match(afterStripPreload, /__AGY_CHINESE_TEST__/);

    // 6. 重装后通过 --from-backup 整包还原
    installPatch({ asarPath });
    const restoreRes = uninstallPatch({ asarPath, fromBackup: true });
    assert.equal(restoreRes.mode, 'from-backup');
    assert.equal(readAsarFile(asarPath, 'dist/preload.js', 'utf8'), preloadSource);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('锚点漂移检测：缺少 registerIpcHandlers 返回锚点时拒绝写入', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-drift-'));
  try {
    const asarPath = path.join(tmpDir, 'app.asar');
    buildMockAsar(asarPath, { brokenAnchor: true });
    const compat = inspectAsarCompatibility(asarPath);
    assert.equal(compat.compatible, false);
    assert.throws(() => installPatch({ asarPath }), /兼容性检查未通过/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('防过时备份陷阱：上游自动更新到新版本后重装补丁自动刷新备份；跨版本 --from-backup 还原默认拦截', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-stale-'));
  try {
    const asarPath = path.join(tmpDir, 'app.asar');
    const backupPath = `${asarPath}.agy-fcm.bak`;

    // 1. 先在 2.36.0 安装补丁，生成 2.36.0 备份
    buildMockAsar(asarPath, { version: '2.36.0' });
    const first = installPatch({ asarPath });
    assert.equal(first.backupAction, 'created');
    assert.equal(first.backupProductVersion, '2.36.0');

    // 2. 模拟上游自动升级：app.asar 被替换为全新未打补丁的 2.38.0
    buildMockAsar(asarPath, { version: '2.38.0' });

    // 2a. 在刷新之前若直接误操作 --from-backup，应拦截跨版本还原
    assert.throws(() => uninstallPatch({ asarPath, fromBackup: true }), /不一致/);

    // 2b. 对 2.38.0 重新安装补丁时，检测到当前包纯净且版本变更，自动刷新备份为 2.38.0
    const upgraded = installPatch({ asarPath });
    assert.equal(upgraded.backupAction, 'refreshed');
    assert.equal(upgraded.backupRefreshed, true);
    assert.equal(upgraded.backupProductVersion, '2.38.0');
    const backupPkg = JSON.parse(readAsarFile(backupPath, 'package.json', 'utf8'));
    assert.equal(backupPkg.version, '2.38.0');

    // 3. 若备份强行被替换成旧版，传 force: true 才允许强制还原
    buildMockAsar(backupPath, { version: '2.36.0' });
    assert.throws(() => uninstallPatch({ asarPath, fromBackup: true }), /不一致/);
    const forced = uninstallPatch({ asarPath, fromBackup: true, force: true });
    assert.equal(forced.ok, true);
    assert.equal(JSON.parse(readAsarFile(asarPath, 'package.json', 'utf8')).version, '2.36.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
