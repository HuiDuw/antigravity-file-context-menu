#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const {
  locateAntigravity,
  checkAntigravityRunning,
  getAntigravityExePath,
  stopAntigravityProcesses,
  launchAntigravity,
} = require('../src/patcher/locator');
const { inspectUserConfig, detectInstalledApps } = require('../src/core/open-with');
const { inspectAsarCompatibility } = require('../src/patcher/anchors');
const { installPatch, uninstallPatch } = require('../src/patcher/installer');
const { verifyAsarIntegrity } = require('../src/asar/asar-codec');
const { PACKAGE_VERSION, TARGET_IPC_HANDLERS_PATH, TARGET_PRELOAD_PATH } = require('../src/constants');

/**
 * 解析命令行参数。
 *
 * @param {string[]} argv process.argv.slice(2)
 * @returns {{ command: string, flags: object }}
 */
function parseArgs(argv) {
  const flags = {
    asar: null,
    appDir: null,
    dryRun: false,
    minimal: false,
    lang: 'auto',
    withCopyPath: false,
    fromBackup: false,
    force: false,
    restart: false,
    json: false,
    help: false,
    explicitMinimal: false,
    explicitLang: false,
    explicitWithCopyPath: false,
  };
  let command = '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg === '--minimal') {
      flags.minimal = true;
      flags.explicitMinimal = true;
    } else if (arg === '--with-copy-path') {
      flags.withCopyPath = true;
      flags.explicitWithCopyPath = true;
    } else if (arg === '--from-backup') {
      flags.fromBackup = true;
    } else if (arg === '--force') {
      flags.force = true;
    } else if (arg === '--restart') {
      flags.restart = true;
    } else if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--lang' && argv[i + 1]) {
      const l = String(argv[++i]).toLowerCase();
      flags.lang = ['auto', 'zh', 'en'].includes(l) ? l : 'auto';
      flags.explicitLang = true;
    } else if (arg === '--asar' && argv[i + 1]) {
      flags.asar = argv[++i];
    } else if (arg === '--app-dir' && argv[i + 1]) {
      flags.appDir = argv[++i];
    } else if (!arg.startsWith('-') && !command) {
      command = arg;
    }
  }

  return { command: command || (flags.help ? 'help' : 'status'), flags };
}

function printHelp() {
  console.log(`
antigravity-file-context-menu v${PACKAGE_VERSION}
为 Windows 版 Google Antigravity 聊天消息与产物卡片添加对齐 Codex 风格的文件右键菜单

用法:
  agy-file-menu <command> [options]

命令:
  status      查看本机 Antigravity 客户端、补丁状态及与汉化补丁共存情况（只读）
  inspect     检查目标 app.asar 的注入锚点与版本兼容性（只读）
  install     安装或更新右键菜单补丁（默认 Codex 完整菜单；首次自动生成 app.asar.agy-fcm.bak）
  reapply     一键重装补丁（自动延续上次菜单设置、安全退出运行中的客户端并在重装后自动重启）
  uninstall   精准卸载本补丁并保留其他补丁；加 --from-backup 可整包还原
  doctor      对核心模块、用户配置、可用软件与目标 app.asar 执行完整性及只读健康诊断

选项:
  --asar <path>       显式指定 app.asar 路径（适合在副本上测试）
  --app-dir <path>    显式指定 Antigravity 安装目录
  --lang <auto|zh|en> 菜单语言（默认 auto：检测到中文环境用简体中文，否则用英文）
  --minimal           安装精简两项菜单模式（仅打开文件 / 打开文件位置）
  --with-copy-path    仅配合 --minimal 使用，额外启用「复制文件路径」菜单项
  --restart           配合 install 使用：若客户端运行中则安全退出并在安装完成后自动重启
  --from-backup       卸载时从 app.asar.agy-fcm.bak 整包还原
  --dry-run           仅执行预检和语法校验，不写入任何磁盘文件
  --force             即使检测到 Antigravity.exe 正在运行仍强制写入（不建议对真实安装目录使用）
  --json              以 JSON 格式输出诊断结果
  -h, --help          显示帮助信息
`.trim());
}

function resolveTargetOrExit(flags) {
  const loc = locateAntigravity({ asar: flags.asar, appDir: flags.appDir });
  if (!loc.found || !loc.asarPath) {
    console.error('[错误] 未找到 Antigravity 的 app.asar。请确认已安装，或使用 --asar / --app-dir 指定路径。');
    process.exit(1);
  }
  return loc;
}

function runStatus(flags) {
  const loc = resolveTargetOrExit(flags);
  const compat = inspectAsarCompatibility(loc.asarPath);
  const proc = checkAntigravityRunning();
  const payload = {
    toolVersion: PACKAGE_VERSION,
    appDir: loc.appDir,
    appVersion: loc.appVersion || compat.packageVersion,
    asarPath: loc.asarPath,
    backupExists: fs.existsSync(loc.backupPath),
    antigravityRunning: proc.running,
    runningPids: proc.pids,
    ...compat,
  };

  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const installedMeta = compat.patchState.meta;
  const presetDesc = installedMeta
    ? `${installedMeta.preset || 'codex'} / lang:${installedMeta.lang || 'auto'} (v${installedMeta.version || '未知'})`
    : '未记录';

  console.log(`=== Antigravity 文件右键菜单状态 (v${PACKAGE_VERSION}) ===`);
  console.log(`安装目录   : ${loc.appDir}`);
  console.log(`客户端版本 : ${payload.appVersion || '未知'}`);
  console.log(`目标 ASAR  : ${loc.asarPath}`);
  console.log(`独立备份   : ${payload.backupExists ? `已存在 (${loc.backupPath})` : '尚未创建'}`);
  console.log(`补丁状态   : ${compat.patchState.fullyInstalled ? `已安装 (${presetDesc})` : '未安装'}`);
  console.log(`社区汉化   : ${compat.coexistence.chineseLocalizationDetected ? '已检测到 antigravity-chinese（支持共存）' : '未检测到'}`);
  console.log(`兼容锚点   : ${compat.compatible ? '全部通过' : `存在异常 (${compat.errors.join('; ')})`}`);
  console.log(`客户端进程 : ${proc.running ? `运行中 (PID: ${proc.pids.join(', ')})` : '未运行'}`);
}

function runInspect(flags) {
  const loc = resolveTargetOrExit(flags);
  const compat = inspectAsarCompatibility(loc.asarPath);
  if (flags.json) {
    console.log(JSON.stringify({ asarPath: loc.asarPath, ...compat }, null, 2));
  } else {
    console.log(`=== ASAR 锚点兼容性检查 ===`);
    console.log(`目标文件   : ${loc.asarPath}`);
    console.log(`产品版本   : ${compat.productName || 'Antigravity'} ${compat.packageVersion || ''}`);
    console.log(`检查结果   : ${compat.compatible ? 'PASS（兼容）' : 'FAIL（不兼容）'}`);
    for (const [k, v] of Object.entries(compat.anchors)) {
      console.log(`  - ${k}: ${v ? 'OK' : 'MISSING'}`);
    }
    if (compat.errors.length > 0) {
      console.error('异常明细:');
      for (const e of compat.errors) console.error(`  * ${e}`);
    }
  }
  if (!compat.compatible) {
    process.exit(1);
  }
}

async function runInstall(flags, isReapply = false) {
  const loc = resolveTargetOrExit(flags);
  const shouldAutoRestart = Boolean(flags.restart || isReapply);

  // reapply 模式下若用户未显式覆盖参数，优先延续上次元数据中的 preset / lang / enableCopyPath
  let preset = flags.minimal ? 'minimal' : 'codex';
  let lang = flags.lang;
  let enableCopyPath = flags.withCopyPath;
  if (isReapply && loc.metaPath && fs.existsSync(loc.metaPath)) {
    try {
      const prevMeta = JSON.parse(fs.readFileSync(loc.metaPath, 'utf8'));
      if (!flags.explicitMinimal && (prevMeta.preset === 'minimal' || prevMeta.preset === 'codex')) {
        preset = prevMeta.preset;
      }
      if (!flags.explicitLang && ['auto', 'zh', 'en'].includes(prevMeta.lang)) {
        lang = prevMeta.lang;
      }
      if (!flags.explicitWithCopyPath && typeof prevMeta.enableCopyPath === 'boolean') {
        enableCopyPath = prevMeta.enableCopyPath;
      }
    } catch (_) {}
  }

  let stoppedForRestart = false;
  if (!flags.dryRun && !loc.isCustomTarget) {
    const proc = checkAntigravityRunning();
    if (proc.running) {
      if (shouldAutoRestart) {
        if (!flags.json) {
          console.log(`检测到 Antigravity.exe 正在运行 (PID: ${proc.pids.join(', ')})，正在安全关闭...`);
        }
        const stopRes = await stopAntigravityProcesses();
        if (!stopRes.stopped) {
          console.error(`[错误] 未能完全关闭 Antigravity.exe（残留 PID: ${stopRes.remainingPids.join(', ')}），已中止写入以避免文件锁冲突。`);
          process.exit(1);
        }
        stoppedForRestart = true;
      } else if (!flags.force) {
        console.error(`[拦截] 检测到 Antigravity.exe 正在运行 (PID: ${proc.pids.join(', ')})。`);
        console.error('请先完全退出桌面端后再执行 install，或改用 `node bin/cli.js reapply` 一键关闭并重装。');
        process.exit(1);
      }
    }
  }

  const res = installPatch({
    asarPath: loc.asarPath,
    dryRun: flags.dryRun,
    preset,
    lang,
    enableCopyPath,
  });

  let relaunched = false;
  let relaunchError = null;
  if (!res.dryRun && !loc.isCustomTarget && (shouldAutoRestart || stoppedForRestart)) {
    const exePath = getAntigravityExePath(loc.appDir);
    if (exePath && fs.existsSync(exePath)) {
      const launchRes = await launchAntigravity(exePath);
      relaunched = Boolean(launchRes.launched);
      relaunchError = launchRes.error || null;
    } else {
      relaunchError = '未找到 Antigravity.exe';
    }
  }

  const output = {
    ...res,
    stoppedForRestart,
    relaunched,
    relaunchError,
  };

  if (flags.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(res.dryRun ? '=== Dry-Run 预检通过（未修改文件） ===' : (isReapply ? '=== 一键重装完成 ===' : '=== 安装完成 ==='));
  console.log(`目标 ASAR  : ${res.asarPath}`);
  console.log(`产品版本   : ${res.targetPackageVersion || '未知'}`);
  console.log(`菜单风格   : ${res.preset === 'minimal' ? '精简两项模式 (minimal)' : 'Codex 对齐完整菜单 (codex)'}`);
  console.log(`菜单语言   : ${res.lang}`);
  console.log(`汉化共存   : ${res.coexistedWithChinese ? '已保留现有汉化补丁' : '纯净目标'}`);
  if (!res.dryRun) {
    const backupText =
      res.backupAction === 'created'
        ? `已新建 ${res.backupPath}`
        : res.backupAction === 'refreshed'
          ? `已随新版本 (${res.backupProductVersion || '未知'}) 刷新 ${res.backupPath}`
          : `保留已有 ${res.backupPath}`;
    console.log(`独立备份   : ${backupText}`);
    if (relaunched) {
      console.log('客户端重启 : 已自动重新启动 Antigravity 桌面端');
    } else if (relaunchError) {
      console.warn(`客户端重启 : 自动启动失败（${relaunchError}），请手动打开客户端`);
    } else {
      console.log('提示：重启 Antigravity 桌面端即可生效。');
    }
  }
}

function runUninstall(flags) {
  const loc = resolveTargetOrExit(flags);
  if (!flags.dryRun && !loc.isCustomTarget && !flags.force) {
    const proc = checkAntigravityRunning();
    if (proc.running) {
      console.error(`[拦截] 检测到 Antigravity.exe 正在运行 (PID: ${proc.pids.join(', ')})。请先关闭客户端后再卸载。`);
      process.exit(1);
    }
  }

  const res = uninstallPatch({
    asarPath: loc.asarPath,
    fromBackup: flags.fromBackup,
    dryRun: flags.dryRun,
    force: flags.force,
  });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log(res.dryRun ? '=== Dry-Run 卸载预检通过 ===' : '=== 卸载完成 ===');
  console.log(`模式       : ${res.mode === 'from-backup' ? '从独立备份整包还原' : '精准剥离自身注入区块（保留其他补丁）'}`);
  console.log(`目标 ASAR  : ${res.asarPath}`);
}

function runDoctor(flags) {
  const loc = resolveTargetOrExit(flags);
  const compat = inspectAsarCompatibility(loc.asarPath);
  const integrity = verifyAsarIntegrity(loc.asarPath, [
    TARGET_IPC_HANDLERS_PATH,
    TARGET_PRELOAD_PATH,
  ]);
  const preset = flags.minimal ? 'minimal' : 'codex';
  const dryInstall = compat.compatible
    ? installPatch({ asarPath: loc.asarPath, dryRun: true, preset, lang: flags.lang, enableCopyPath: flags.withCopyPath })
    : { ok: false };
  const userConfig = inspectUserConfig();
  const detectedApps = detectInstalledApps(fs, process.env, userConfig.customApps);

  const report = {
    ok: compat.compatible && integrity.valid && dryInstall.ok,
    asarPath: loc.asarPath,
    appVersion: loc.appVersion || compat.packageVersion,
    compat,
    integrity,
    dryRunSyntaxCheck: dryInstall.ok,
    userConfig: {
      configPath: userConfig.configPath,
      exists: userConfig.exists,
      valid: userConfig.valid,
      error: userConfig.error,
      customAppsCount: userConfig.customApps.length,
      extraBlockedExtsCount: userConfig.extraBlockedExts.length,
    },
    detectedApps,
  };

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`=== Antigravity 文件右键菜单健康诊断 (v${PACKAGE_VERSION}) ===`);
    console.log(`目标 ASAR  : ${loc.asarPath}`);
    console.log(`锚点兼容   : ${compat.compatible ? 'PASS' : 'FAIL'}`);
    console.log(`SHA256校验 : ${integrity.valid ? `PASS (已校验 ${integrity.checked} 项)` : 'FAIL'}`);
    console.log(`语法预校验 : ${dryInstall.ok ? 'PASS' : 'FAIL'}`);
    if (!userConfig.exists) {
      console.log(`用户配置   : 未创建 (${userConfig.configPath})`);
    } else if (!userConfig.valid) {
      console.log(`用户配置   : FAIL (${userConfig.configPath}: ${userConfig.error})`);
    } else {
      console.log(`用户配置   : PASS (${userConfig.customApps.length} 个自定义应用, ${userConfig.extraBlockedExts.length} 个黑名单扩展名)`);
    }
    const appSummary = detectedApps.length > 0
      ? detectedApps.map((a) => `${a.label}${a.supportsLineJump ? '[行号跳行]' : ''}`).join(', ')
      : '未探测到可用外部应用';
    console.log(`可用应用   : ${detectedApps.length} 个 (${appSummary})`);
    if (!integrity.valid) {
      console.error('完整性偏差:', integrity.mismatches);
    }
  }

  if (!report.ok) {
    process.exit(1);
  }
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  try {
    if (flags.help || command === 'help') {
      printHelp();
      return;
    }
    if (command === 'status') {
      runStatus(flags);
    } else if (command === 'inspect') {
      runInspect(flags);
    } else if (command === 'install') {
      await runInstall(flags, false);
    } else if (command === 'reapply') {
      await runInstall(flags, true);
    } else if (command === 'uninstall') {
      runUninstall(flags);
    } else if (command === 'doctor') {
      runDoctor(flags);
    } else {
      console.error(`[错误] 未知命令: ${command}`);
      printHelp();
      process.exit(1);
    }
  } catch (err) {
    console.error(`[错误] ${err.message}`);
    process.exit(1);
  }
}

main();
