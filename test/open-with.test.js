'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  loadUserConfig,
  detectInstalledApps,
  getOpenWithAppsForFile,
  supportsGotoJump,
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
