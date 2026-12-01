'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { locateAntigravity } = require('../src/patcher/locator');
const { inspectAsarCompatibility } = require('../src/patcher/anchors');
const { installPatch, uninstallPatch } = require('../src/patcher/installer');
const { readAsarFile, verifyAsarIntegrity } = require('../src/asar/asar-codec');
const {
  TARGET_IPC_HANDLERS_PATH,
  TARGET_PRELOAD_PATH,
  MAIN_MARKER_START,
  PRELOAD_MARKER_START,
} = require('../src/constants');

/**
 * 只读复制本机真实 Antigravity app.asar 到隔离临时目录执行全链路端到端验证。
 * 兼容真实包处于「纯净未安装」或「已安装旧版（验证幂等升级）」两种状态。
 * 绝不修改真实安装目录下的任何文件。
 */
test('真实 Antigravity app.asar 隔离副本集成测试（安装/升级 → 语法与哈希校验 → 精准卸载还原）', (t) => {
  const loc = locateAntigravity();
  if (!loc.found || !loc.asarPath) {
    t.skip('当前环境未检测到本机 Antigravity 安装包，跳过真实副本测试');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-realcopy-'));
  const copyAsar = path.join(tmpDir, 'app.asar');

  try {
    fs.copyFileSync(loc.asarPath, copyAsar);

    // 1. 兼容检查
    const compat = inspectAsarCompatibility(copyAsar);
    assert.equal(compat.compatible, true, `真实包锚点应兼容，错误: ${compat.errors.join('; ')}`);

    // 先制备一份不含本补丁的基线副本，以便无论原包是否已装旧版都能验证精确还原
    const cleanBaseAsar = path.join(tmpDir, 'clean-base.asar');
    fs.copyFileSync(copyAsar, cleanBaseAsar);
    if (compat.patchState.fullyInstalled) {
      uninstallPatch({ asarPath: cleanBaseAsar });
    }
    const baseIpc = readAsarFile(cleanBaseAsar, TARGET_IPC_HANDLERS_PATH, 'utf8');
    const basePreload = readAsarFile(cleanBaseAsar, TARGET_PRELOAD_PATH, 'utf8');

    // 2. 对副本执行安装/幂等升级（开启复制路径测试完整分支）
    const installRes = installPatch({ asarPath: copyAsar, enableCopyPath: true });
    assert.equal(installRes.ok, true);
    assert.equal(installRes.backupCreated, true);

    // 3. 校验写入后副本内目标文件与抽取随机未改文件的完整性与 JS 语法合法性
    const integrity = verifyAsarIntegrity(copyAsar, [
      'package.json',
      'dist/main.js',
      TARGET_IPC_HANDLERS_PATH,
      TARGET_PRELOAD_PATH,
    ]);
    assert.equal(integrity.valid, true, `完整性校验失败: ${JSON.stringify(integrity.mismatches)}`);

    const patchedIpc = readAsarFile(copyAsar, TARGET_IPC_HANDLERS_PATH, 'utf8');
    const patchedPreload = readAsarFile(copyAsar, TARGET_PRELOAD_PATH, 'utf8');
    assert.doesNotThrow(() => new vm.Script(patchedIpc, { filename: 'patched-ipcHandlers.js' }));
    assert.doesNotThrow(() => new vm.Script(patchedPreload, { filename: 'patched-preload.js' }));

    // 确认仅存在一份当前版本注入区块，不重复追加
    assert.equal(patchedIpc.split(MAIN_MARKER_START).length - 1, 1);
    assert.equal(patchedPreload.split(PRELOAD_MARKER_START).length - 1, 1);

    // 确认本机汉化区块（若原副本有）完好保留
    if (compat.coexistence.chineseLocalizationDetected) {
      assert.ok(patchedPreload.includes('Antigravity Chinese Localization Injection Start'));
    }

    // 4. 在副本上执行精准卸载并验证完全恢复到无补丁基线
    const uninstallRes = uninstallPatch({ asarPath: copyAsar });
    assert.equal(uninstallRes.ok, true);
    assert.equal(uninstallRes.removedMain, true);
    assert.equal(uninstallRes.removedPreload, true);

    const restoredIpc = readAsarFile(copyAsar, TARGET_IPC_HANDLERS_PATH, 'utf8');
    const restoredPreload = readAsarFile(copyAsar, TARGET_PRELOAD_PATH, 'utf8');
    assert.equal(restoredIpc.trim(), baseIpc.trim());
    assert.equal(restoredPreload.trim(), basePreload.trim());

    const postIntegrity = verifyAsarIntegrity(copyAsar, [
      TARGET_IPC_HANDLERS_PATH,
      TARGET_PRELOAD_PATH,
    ]);
    assert.equal(postIntegrity.valid, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
