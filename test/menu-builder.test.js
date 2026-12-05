'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFileContextMenuItems, resolveMenuLocale } = require('../src/core/menu-builder');

const SAMPLE_APPS = {
  apps: [
    { id: 'vscode', label: 'VS Code', exePath: 'C:\\Code.exe', kind: 'editor' },
    { id: 'edge', label: 'Microsoft Edge', exePath: 'C:\\msedge.exe', kind: 'browser' },
  ],
  allowSystemChooser: true,
};

test('Codex 对齐模式：普通可复制文本文件（如 .svg/.md）包含完整 7 项菜单结构', () => {
  const spec = buildFileContextMenuItems({
    status: 'ok',
    filePath: 'E:\\docs\\图表.svg',
    displayName: '图表.svg',
    canPreview: true,
    canOpen: true,
    canReveal: true,
    isExecutable: false,
    isTextScript: false,
    copyContentKind: 'text',
    openWith: SAMPLE_APPS,
  });

  assert.equal(spec.mode, 'menu');
  assert.deepEqual(
    spec.items.map((item) => (item.type === 'separator' ? '---' : item.label)),
    [
      '打开文件',
      '在默认应用中打开',
      '打开方式',
      '---',
      '另存为...',
      '复制路径',
      '复制文件内容',
      '在资源管理器中打开',
    ]
  );

  // 打开方式子菜单结构
  const openWithItem = spec.items[2];
  assert.equal(openWithItem.type, 'submenu');
  assert.deepEqual(
    openWithItem.submenu.map((s) => (s.type === 'separator' ? '---' : s.label)),
    ['VS Code', 'Microsoft Edge', '---', '选择其他应用...']
  );
  assert.equal(spec.actionMap.preview.action, 'preview');
  assert.equal(spec.actionMap['open-with:0'].appPath, 'C:\\Code.exe');
  assert.equal(spec.actionMap['open-as'].action, 'open-as');
  assert.equal(spec.actionMap['save-as'].action, 'save-as');
  assert.equal(spec.actionMap['copy-content'].action, 'copy-content');
  assert.equal(spec.actionMap.reveal.action, 'reveal');
});

test('Codex 对齐模式：非文本/非图片的二进制文档（.docx/.pdf）置灰「复制文件内容」', () => {
  const spec = buildFileContextMenuItems({
    status: 'ok',
    filePath: 'E:\\docs\\交付报告.docx',
    displayName: '交付报告.docx',
    canPreview: true,
    canOpen: true,
    canReveal: true,
    copyContentKind: 'unsupported',
    openWith: SAMPLE_APPS,
  });

  const copyContentItem = spec.items.find((i) => i.id === 'copy-content');
  assert.ok(copyContentItem);
  assert.equal(copyContentItem.disabled, true);
  assert.match(copyContentItem.label, /仅支持文本和图片/);
  assert.equal(spec.actionMap['copy-content'], undefined);
});

test('用例 08（Codex 模式）：文本脚本允许编辑器查看但禁止默认应用运行，二进制可执行仅允许另存/复制路径/定位', () => {
  const cmdSpec = buildFileContextMenuItems({
    status: 'ok',
    filePath: 'E:\\scripts\\deploy.cmd',
    displayName: 'deploy.cmd',
    canPreview: true,
    canOpen: false,
    canReveal: true,
    isExecutable: true,
    isTextScript: true,
    copyContentKind: 'text',
    openWith: {
      apps: [{ id: 'vscode', label: 'VS Code', exePath: 'C:\\Code.exe', kind: 'editor' }],
      allowSystemChooser: false,
    },
  });

  assert.equal(cmdSpec.actionMap.open, undefined);
  assert.equal(cmdSpec.actionMap['open-as'], undefined);
  assert.equal(cmdSpec.actionMap['open-with:0'].appPath, 'C:\\Code.exe');
  assert.equal(cmdSpec.actionMap['copy-content'].action, 'copy-content');

  const exeSpec = buildFileContextMenuItems({
    status: 'ok',
    filePath: 'E:\\bin\\setup.exe',
    displayName: 'setup.exe',
    canPreview: false,
    canOpen: false,
    canReveal: true,
    isExecutable: true,
    isTextScript: false,
    copyContentKind: 'unsupported',
    openWith: { apps: [], allowSystemChooser: false },
  });

  assert.deepEqual(
    exeSpec.items.map((i) => i.label),
    ['另存为...', '复制路径', '在资源管理器中打开']
  );
});

test('精简模式（--minimal）：保留首版两项菜单与可选复制路径', () => {
  const spec = buildFileContextMenuItems(
    {
      status: 'ok',
      filePath: 'E:\\docs\\交付报告.docx',
      displayName: '交付报告.docx',
      canOpen: true,
      canReveal: true,
    },
    { preset: 'minimal' }
  );

  assert.deepEqual(
    spec.items.map((item) => item.label),
    ['打开文件', '打开文件位置']
  );

  const withCopy = buildFileContextMenuItems(
    {
      status: 'ok',
      filePath: 'E:\\docs\\交付报告.docx',
      displayName: '交付报告.docx',
      canOpen: true,
      canReveal: true,
    },
    { preset: 'minimal', enableCopyPath: true }
  );
  assert.equal(withCopy.items.some((i) => i.id === 'copy-path'), true);
});

test('用例 03：多候选同名文件提供歧义选择子菜单', () => {
  const spec = buildFileContextMenuItems({
    status: 'ambiguous',
    displayName: '总结.md',
    candidates: [
      { filePath: 'E:\\A\\总结.md', canPreview: true, canOpen: true, canReveal: true, copyContentKind: 'text' },
      { filePath: 'E:\\B\\总结.md', canPreview: true, canOpen: true, canReveal: true, copyContentKind: 'text' },
    ],
  });

  assert.equal(spec.mode, 'menu');
  assert.equal(spec.items[0].disabled, true);
  assert.equal(spec.items[2].type, 'submenu');
  assert.equal(spec.items[2].label, 'E:\\A\\总结.md');
  assert.equal(spec.items[3].label, 'E:\\B\\总结.md');
  assert.equal(spec.actionMap['1:open'].filePath, 'E:\\B\\总结.md');
  assert.equal(spec.actionMap['1:reveal'].filePath, 'E:\\B\\总结.md');
});

test('用例 05：文件缺失或无权访问返回包含文件名的 Toast 提示', () => {
  const spec = buildFileContextMenuItems({
    status: 'missing',
    displayName: '丢失文件.pdf',
    filePath: 'E:\\丢失文件.pdf',
    reason: '文件不存在或已被移动/删除',
  });

  assert.equal(spec.mode, 'toast');
  assert.equal(spec.toast.type, 'error');
  assert.match(spec.toast.title, /丢失文件\.pdf/);
  assert.match(spec.toast.detail, /不存在/);
});

test('双语自动切换：resolveMenuLocale 与英文菜单渲染', () => {
  assert.equal(resolveMenuLocale('zh', { navigatorLang: 'en-US' }), 'zh');
  assert.equal(resolveMenuLocale('en', { chineseInstalled: true }), 'en');
  assert.equal(resolveMenuLocale('auto', { chineseInstalled: true, navigatorLang: 'en-US' }), 'zh');
  assert.equal(resolveMenuLocale('auto', { docLang: 'zh-CN', navigatorLang: 'en-US' }), 'zh');
  assert.equal(resolveMenuLocale('auto', { chineseInstalled: false, docLang: 'en', navigatorLang: 'en-US' }), 'en');

  const enSpec = buildFileContextMenuItems(
    {
      status: 'ok',
      filePath: 'E:\\docs\\report.pdf',
      displayName: 'report.pdf',
      canPreview: true,
      canOpen: true,
      canReveal: true,
      copyContentKind: 'unsupported',
      openWith: SAMPLE_APPS,
    },
    { locale: 'en' }
  );

  assert.deepEqual(
    enSpec.items.map((item) => (item.type === 'separator' ? '---' : item.label)),
    [
      'Open file',
      'Open in default app',
      'Open with',
      '---',
      'Save as...',
      'Copy path',
      'Copy file contents (text & images only)',
      'Reveal in File Explorer',
    ]
  );
  assert.equal(enSpec.items[2].submenu[3].label, 'Choose another app...');
});

test('源码带行号时，打开方式中所有支持跳行的编辑器显示行号提示并透传 line/column', () => {
  const appsWithEditors = {
    apps: [
      { id: 'vscode', label: 'VS Code', exePath: 'C:\\Code.exe', kind: 'editor' },
      { id: 'vscode-insiders', label: 'VS Code Insiders', exePath: 'C:\\Code - Insiders.exe', kind: 'editor' },
      { id: 'cursor', label: 'Cursor', exePath: 'C:\\Cursor.exe', kind: 'editor' },
      { id: 'windsurf', label: 'Windsurf', exePath: 'C:\\Windsurf.exe', kind: 'editor' },
      { id: 'trae', label: 'Trae', exePath: 'C:\\Trae.exe', kind: 'editor' },
      { id: 'sublime', label: 'Sublime Text', exePath: 'C:\\sublime_text.exe', kind: 'editor' },
      { id: 'notepadpp', label: 'Notepad++', exePath: 'C:\\notepad++.exe', kind: 'editor' },
      { id: 'notepad', label: '记事本', exePath: 'C:\\notepad.exe', kind: 'editor' },
    ],
    allowSystemChooser: true,
  };
  const specZh = buildFileContextMenuItems({
    status: 'ok',
    filePath: 'E:\\src\\main.js',
    displayName: 'main.js',
    line: 88,
    column: 3,
    canPreview: true,
    canOpen: true,
    canReveal: true,
    copyContentKind: 'text',
    openWith: appsWithEditors,
  });
  const sub = specZh.items[2].submenu;
  assert.equal(sub[0].label, 'VS Code（第 88 行）');
  assert.equal(sub[0].iconPath, 'C:\\Code.exe');
  assert.equal(specZh.items[1].iconPath, 'E:\\src\\main.js');
  assert.equal(sub[1].label, 'VS Code Insiders（第 88 行）');
  assert.equal(sub[2].label, 'Cursor（第 88 行）');
  assert.equal(sub[3].label, 'Windsurf（第 88 行）');
  assert.equal(sub[4].label, 'Trae（第 88 行）');
  assert.equal(sub[5].label, 'Sublime Text（第 88 行）');
  assert.equal(sub[6].label, 'Notepad++（第 88 行）');
  assert.equal(sub[7].label, '记事本');
  assert.equal(specZh.actionMap['open-with:0'].line, 88);
  assert.equal(specZh.actionMap['open-with:0'].column, 3);
});
