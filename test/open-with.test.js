'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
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
} = require('../src/core/open-with');

test('探测 Windows 常见编辑器与浏览器安装路径', () => {
  const existingSet = new Set([
    'C:\\Users\\Test\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    'C:\\Windows\\System32\\notepad.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ]);
  const apps = detectInstalledApps(
    { existsSync: (p) => existingSet.has(p) },
    {
      LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      SystemRoot: 'C:\\Windows',
    }
  );

  assert.deepEqual(
    apps.map((a) => a.id),
    ['vscode', 'notepad', 'edge']
  );
});

test('按文件类型过滤「打开方式」候选应用并严守脚本与二进制安全边界', () => {
  const installed = [
    { id: 'vscode', label: 'VS Code', exePath: 'C:\\Code.exe', kind: 'editor' },
    { id: 'notepad', label: '记事本', exePath: 'C:\\notepad.exe', kind: 'editor' },
    { id: 'edge', label: 'Microsoft Edge', exePath: 'C:\\msedge.exe', kind: 'browser' },
  ];

  // 1. PDF 优先推荐浏览器，允许系统选择其他应用
  const pdf = getOpenWithAppsForFile('E:\\report.pdf', {}, installed);
  assert.deepEqual(pdf.apps.map((a) => a.id), ['edge']);
  assert.equal(pdf.allowSystemChooser, true);

  // 2. SVG 既是文本又是图像，编辑器与浏览器均提供
  const svg = getOpenWithAppsForFile('E:\\icon.svg', {}, installed);
  assert.deepEqual(svg.apps.map((a) => a.id), ['vscode', 'notepad', 'edge']);
  assert.equal(svg.allowSystemChooser, true);

  // 3. 普通文本/代码文件提供编辑器列表与系统选择
  const txt = getOpenWithAppsForFile('E:\\notes.txt', {}, installed);
  assert.deepEqual(txt.apps.map((a) => a.id), ['vscode', 'notepad']);
  assert.equal(txt.allowSystemChooser, true);

  // 4. 文本脚本（.cmd / .ps1）：仅限编辑器查看源码，禁止选择其他应用
  const cmd = getOpenWithAppsForFile('E:\\build.cmd', { isExecutable: true, isTextScript: true }, installed);
  assert.deepEqual(cmd.apps.map((a) => a.id), ['vscode', 'notepad']);
  assert.equal(cmd.allowSystemChooser, false);

  // 5. 二进制可执行文件（.exe）：完全不提供任何打开方式
  const exe = getOpenWithAppsForFile('E:\\setup.exe', { isExecutable: true, isTextScript: false }, installed);
  assert.deepEqual(exe.apps, []);
  assert.equal(exe.allowSystemChooser, false);
});

test('VS Code / Cursor 支持 --goto 精准跳行，普通编辑器保持原路径参数', async () => {
  assert.equal(supportsGotoJump('C:\\Programs\\Microsoft VS Code\\Code.exe'), true);
  assert.equal(supportsGotoJump('C:\\Programs\\cursor\\Cursor.exe'), true);
  assert.equal(supportsGotoJump('C:\\Windows\\System32\\notepad.exe'), false);

  const calls = [];
  const mockSpawn = (exe, args, opts) => {
    calls.push({ exe, args, shell: opts.shell });
    return {
      once(ev, cb) { if (ev === 'spawn') setImmediate(cb); },
      unref() {},
    };
  };

  await launchWithApplication('C:\\Code.exe', 'E:\\src\\app.js', mockSpawn, { line: 42, column: 7 });
  assert.deepEqual(calls[0], {
    exe: 'C:\\Code.exe',
    args: ['--goto', 'E:\\src\\app.js:42:7'],
    shell: false,
  });

  await launchWithApplication('C:\\Cursor.exe', 'E:\\src\\app.js', mockSpawn, { line: 15, column: null });
  assert.deepEqual(calls[1].args, ['--goto', 'E:\\src\\app.js:15']);

  await launchWithApplication('C:\\notepad.exe', 'E:\\src\\app.js', mockSpawn, { line: 15, column: 2 });
  assert.deepEqual(calls[2].args, ['E:\\src\\app.js']);
});

test('扩展软件排序（Word/Excel/Markdown/PDF）与用户自定义配置 ~/.agy-file-menu.json', () => {
  const apps = [
    { id: 'vscode', label: 'VS Code', exePath: 'C:\\Code.exe', kind: 'editor' },
    { id: 'typora', label: 'Typora', exePath: 'C:\\Typora.exe', kind: 'editor' },
    { id: 'word', label: 'Microsoft Word', exePath: 'C:\\WINWORD.EXE', kind: 'office' },
    { id: 'excel', label: 'Microsoft Excel', exePath: 'C:\\EXCEL.EXE', kind: 'office' },
    { id: 'wps', label: 'WPS Office', exePath: 'C:\\ksolaunch.exe', kind: 'office' },
    { id: 'acrobat', label: 'Adobe Acrobat', exePath: 'C:\\Acrobat.exe', kind: 'viewer' },
    { id: 'edge', label: 'Microsoft Edge', exePath: 'C:\\msedge.exe', kind: 'browser' },
    { id: 'custom-draw', label: 'Draw.io', exePath: 'C:\\drawio.exe', kind: 'viewer', extensions: ['.drawio'] },
  ];

  assert.deepEqual(
    getOpenWithAppsForFile('E:\\report.docx', {}, apps).apps.map((a) => a.id),
    ['word', 'wps']
  );
  assert.deepEqual(
    getOpenWithAppsForFile('E:\\data.xlsx', {}, apps).apps.map((a) => a.id),
    ['excel', 'wps']
  );
  assert.deepEqual(
    getOpenWithAppsForFile('E:\\doc.pdf', {}, apps).apps.map((a) => a.id),
    ['acrobat', 'wps', 'edge']
  );
  assert.deepEqual(
    getOpenWithAppsForFile('E:\\notes.md', {}, apps).apps.map((a) => a.id),
    ['typora', 'vscode', 'wps']
  );
  assert.equal(
    getOpenWithAppsForFile('E:\\arch.drawio', {}, apps).apps[0].id,
    'custom-draw'
  );

  // 测试 loadUserConfig 读取 ~/.agy-file-menu.json（有效配置与缺失配置）
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-cfg-'));
  try {
    assert.deepEqual(loadUserConfig(fs, tmpHome), { customApps: [], extraBlockedExts: [] });

    const fakeApp = path.join(tmpHome, 'MyTool.exe');
    fs.writeFileSync(fakeApp, 'exe');
    fs.writeFileSync(
      path.join(tmpHome, '.agy-file-menu.json'),
      JSON.stringify({
        customApps: [{ id: 'mytool', label: 'My Tool', exePath: fakeApp, kind: 'editor', extensions: ['.log'] }],
        extraBlockedExts: ['.jar', '.PY'],
      })
    );

    const cfg = loadUserConfig(fs, tmpHome);
    assert.equal(cfg.customApps.length, 1);
    assert.deepEqual(cfg.extraBlockedExts, ['.jar', '.py']);

    const merged = detectInstalledApps(fs, {}, cfg.customApps);
    assert.equal(merged.some((a) => a.id === 'mytool'), true);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('支持通过 PATH 环境变量与 Windows 注册表 App Paths 探测非 C 盘编辑器', () => {
  const customDiskFiles = new Set([
    'D:\\Program Files\\Microsoft VS Code\\Code.exe',
    'E:\\Apps\\Cursor\\Cursor.exe',
  ]);
  const mockFs = { existsSync: (p) => customDiskFiles.has(p) };

  // 1. PATH 反查上级目录 GUI 主程序
  assert.equal(
    findExeInPathEnv(['Code.exe'], { PATH: 'C:\\Windows\\System32;D:\\Program Files\\Microsoft VS Code\\bin' }, mockFs),
    'D:\\Program Files\\Microsoft VS Code\\Code.exe'
  );

  // 2. 注册表 App Paths 查询
  const regHit = findExeInWindowsRegistry(['Cursor.exe'], mockFs, (key) => {
    if (key.includes('HKCU') && key.endsWith('Cursor.exe')) {
      return '    (Default)    REG_SZ    "E:\\Apps\\Cursor\\Cursor.exe"\r\n';
    }
    throw new Error('not found');
  });
  assert.equal(regHit, 'E:\\Apps\\Cursor\\Cursor.exe');

  // 3. 联合探测同时命中 D 盘 PATH 与 E 盘注册表
  const detected = detectInstalledApps(
    mockFs,
    { PATH: 'D:\\Program Files\\Microsoft VS Code\\bin' },
    [],
    {
      regQueryFn: (key) => {
        if (key.endsWith('Cursor.exe')) {
          return '    (Default)    REG_SZ    E:\\Apps\\Cursor\\Cursor.exe\r\n';
        }
        throw new Error('not found');
      },
    }
  );
  assert.equal(detected.find((a) => a.id === 'vscode').exePath, 'D:\\Program Files\\Microsoft VS Code\\Code.exe');
  assert.equal(detected.find((a) => a.id === 'cursor').exePath, 'E:\\Apps\\Cursor\\Cursor.exe');

  // 4. 在当前 Windows 环境只读实测：不假设宿主机必装 VS Code（兼容无 VS Code 的 CI 环境）
  if (process.platform === 'win32') {
    const realApps = detectInstalledApps();
    assert.equal(Array.isArray(realApps), true);
    for (const app of realApps) {
      assert.equal(typeof app.id, 'string');
      assert.equal(fs.existsSync(app.exePath), true, `探测到的应用路径应真实存在: ${app.exePath}`);
    }
  }
});

test('多编辑器行号精准跳行探测、参数构造、TTL 缓存与配置健康检查', async () => {
  // 1. 探测 VS Code Insiders 与 Windsurf，且带 supportsLineJump 标记
  const customFiles = new Set([
    'C:\\Users\\Test\\AppData\\Local\\Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe',
    'C:\\Users\\Test\\AppData\\Local\\Programs\\Windsurf\\Windsurf.exe',
    'C:\\Program Files\\Sublime Text\\sublime_text.exe',
    'C:\\Program Files\\Notepad++\\notepad++.exe',
  ]);
  const mockEnv = {
    LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    SystemRoot: 'C:\\Windows',
  };
  const mockFs = { existsSync: (p) => customFiles.has(p) };
  const detected = detectInstalledApps(mockFs, mockEnv, [], { skipRegistry: true });
  assert.deepEqual(
    detected.map((a) => a.id),
    ['vscode-insiders', 'windsurf', 'sublime', 'notepadpp']
  );
  assert.equal(detected.every((a) => a.supportsLineJump === true), true);

  // 2. 各编辑器跳行参数构造
  assert.equal(supportsGotoJump('D:\\Windsurf\\Windsurf.exe'), true);
  assert.equal(supportsGotoJump('D:\\Trae\\Trae.exe'), true);
  assert.equal(supportsGotoJump('C:\\Program Files\\Sublime Text\\sublime_text.exe'), true);
  assert.equal(supportsGotoJump('C:\\Program Files\\Notepad++\\notepad++.exe'), true);

  assert.deepEqual(
    buildEditorLaunchArgs('C:\\Windsurf\\Windsurf.exe', 'E:\\a.ts', { line: 12, column: 5 }),
    ['--goto', 'E:\\a.ts:12:5']
  );
  assert.deepEqual(
    buildEditorLaunchArgs('C:\\Program Files\\Sublime Text\\sublime_text.exe', 'E:\\a.ts', { line: 12, column: 5 }),
    ['E:\\a.ts:12:5']
  );
  assert.deepEqual(
    buildEditorLaunchArgs('C:\\Program Files\\Notepad++\\notepad++.exe', 'E:\\a.ts', { line: 12, column: 5 }),
    ['-n12', '-c5', 'E:\\a.ts']
  );
  assert.deepEqual(
    buildEditorLaunchArgs('C:\\Program Files\\Notepad++\\notepad++.exe', 'E:\\a.ts', { line: 12, column: null }),
    ['-n12', 'E:\\a.ts']
  );

  // 3. TTL 探测缓存命中、过期与配置变更自动刷新
  clearAppDetectionCache();
  let statCalls = 0;
  let clock = 1000;
  const countingFs = {
    existsSync: (p) => {
      statCalls++;
      return customFiles.has(p);
    },
  };
  const firstApps = detectInstalledAppsCached([], 60000, {
    customFs: countingFs,
    customEnv: mockEnv,
    options: { skipRegistry: true },
    nowFn: () => clock,
  });
  const afterFirstCalls = statCalls;
  assert.equal(firstApps.length, 4);

  clock = 30000;
  const cachedApps = detectInstalledAppsCached([], 60000, {
    customFs: countingFs,
    customEnv: mockEnv,
    options: { skipRegistry: true },
    nowFn: () => clock,
  });
  assert.equal(statCalls, afterFirstCalls);
  assert.equal(cachedApps.length, 4);

  // 超过 TTL 后应重新探测
  clock = 70000;
  detectInstalledAppsCached([], 60000, {
    customFs: countingFs,
    customEnv: mockEnv,
    options: { skipRegistry: true },
    nowFn: () => clock,
  });
  assert.equal(statCalls > afterFirstCalls, true);

  // 4. inspectUserConfig 配置诊断（缺失 / 合法 / 语法错误 / 根节点类型错误）
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-ins-'));
  try {
    const missingDiag = inspectUserConfig(fs, tmpHome);
    assert.equal(missingDiag.exists, false);
    assert.equal(missingDiag.valid, true);

    const cfgFile = path.join(tmpHome, '.agy-file-menu.json');
    fs.writeFileSync(cfgFile, '{ bad json', 'utf8');
    const badJsonDiag = inspectUserConfig(fs, tmpHome);
    assert.equal(badJsonDiag.exists, true);
    assert.equal(badJsonDiag.valid, false);
    assert.ok(badJsonDiag.error);

    fs.writeFileSync(cfgFile, '[]', 'utf8');
    const arrayRootDiag = inspectUserConfig(fs, tmpHome);
    assert.equal(arrayRootDiag.valid, false);
    assert.match(arrayRootDiag.error, /JSON 对象/);

    const customExe = path.join(tmpHome, 'Zed.exe');
    fs.writeFileSync(customExe, 'exe');
    fs.writeFileSync(cfgFile, JSON.stringify({
      customApps: [{ id: 'zed', label: 'Zed', exePath: customExe, kind: 'editor' }],
      extraBlockedExts: ['.vbs'],
    }));
    const okDiag = inspectUserConfig(fs, tmpHome);
    assert.equal(okDiag.exists, true);
    assert.equal(okDiag.valid, true);
    assert.equal(okDiag.customApps.length, 1);
    assert.deepEqual(okDiag.extraBlockedExts, ['.vbs']);
  } finally {
    clearAppDetectionCache();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
