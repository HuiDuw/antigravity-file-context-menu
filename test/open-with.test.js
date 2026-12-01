'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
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

  // 3. 普通文档提供编辑器列表与系统选择
  const docx = getOpenWithAppsForFile('E:\\report.docx', {}, installed);
  assert.deepEqual(docx.apps.map((a) => a.id), ['vscode', 'notepad']);
  assert.equal(docx.allowSystemChooser, true);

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
