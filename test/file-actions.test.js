'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  executeFileAction,
  isInternalArtifactPath,
  resolveSaveAsDefaultPath,
  buildSaveAsFilters,
} = require('../src/core/file-actions');

test('用例 01/02：打开默认应用与资源管理器定位选中', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-act-'));
  try {
    const docxPath = path.join(tmpDir, '交付报告.docx');
    const pdfPath = path.join(tmpDir, '说明.pdf');
    fs.writeFileSync(docxPath, 'docx');
    fs.writeFileSync(pdfPath, 'pdf');

    const calls = [];
    const mockShell = {
      async openPath(p) {
        calls.push(['openPath', p]);
        return '';
      },
      showItemInFolder(p) {
        calls.push(['showItemInFolder', p]);
      },
    };

    const openRes = await executeFileAction({ action: 'open', filePath: docxPath }, { shell: mockShell });
    assert.equal(openRes.ok, true);
    assert.deepEqual(calls[0], ['openPath', docxPath]);

    const revealRes = await executeFileAction({ action: 'reveal', filePath: pdfPath }, { shell: mockShell });
    assert.equal(revealRes.ok, true);
    assert.deepEqual(calls[1], ['showItemInFolder', pdfPath]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Codex 动作：另存为、复制路径、复制文本内容、复制图片内容与取消分支', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-cdx-'));
  try {
    const mdPath = path.join(tmpDir, '说明.md');
    const pngPath = path.join(tmpDir, '图表.png');
    const docxPath = path.join(tmpDir, '报告.docx');
    const savedPath = path.join(tmpDir, '副本说明.md');
    fs.writeFileSync(mdPath, '# Hello Antigravity', 'utf8');
    fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(docxPath, Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    let copiedText = null;
    let copiedImg = null;
    const mockClipboard = {
      writeText(t) { copiedText = t; },
      writeImage(i) { copiedImg = i; },
    };

    // 1. 复制路径
    const cpPathRes = await executeFileAction({ action: 'copy-path', filePath: mdPath }, { clipboard: mockClipboard });
    assert.equal(cpPathRes.ok, true);
    assert.equal(copiedText, mdPath);

    // 2. 复制文本文件内容
    const cpTextRes = await executeFileAction({ action: 'copy-content', filePath: mdPath }, { clipboard: mockClipboard });
    assert.equal(cpTextRes.ok, true);
    assert.equal(copiedText, '# Hello Antigravity');

    // 3. 复制图片内容
    const cpImgRes = await executeFileAction(
      { action: 'copy-content', filePath: pngPath },
      {
        clipboard: mockClipboard,
        nativeImage: { createFromPath: (p) => ({ path: p, isEmpty: () => false }) },
      }
    );
    assert.equal(cpImgRes.ok, true);
    assert.equal(copiedImg.path, pngPath);

    // 4. 非文本非图片格式拒绝复制内容
    const cpDocxRes = await executeFileAction({ action: 'copy-content', filePath: docxPath }, { clipboard: mockClipboard });
    assert.equal(cpDocxRes.ok, false);
    assert.equal(cpDocxRes.code, 'UNSUPPORTED_CONTENT_TYPE');

    // 5. 另存为确认与取消
    const saveOk = await executeFileAction(
      { action: 'save-as', filePath: mdPath },
      { dialog: { async showSaveDialog() { return { canceled: false, filePath: savedPath }; } } }
    );
    assert.equal(saveOk.ok, true);
    assert.equal(saveOk.canceled, false);
    assert.equal(fs.readFileSync(savedPath, 'utf8'), '# Hello Antigravity');

    const saveCancel = await executeFileAction(
      { action: 'save-as', filePath: mdPath },
      { dialog: { async showSaveDialog() { return { canceled: true, filePath: '' }; } } }
    );
    assert.equal(saveCancel.ok, true);
    assert.equal(saveCancel.canceled, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Codex 动作：open-with 安全校验（编辑器查看脚本、拦截浏览器打开脚本、拦截二进制）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-owact-'));
  try {
    const cmdPath = path.join(tmpDir, 'build.cmd');
    const exePath = path.join(tmpDir, 'setup.exe');
    const fakeCodeExe = path.join(tmpDir, 'Code.exe');
    const fakeEdgeExe = path.join(tmpDir, 'msedge.exe');
    fs.writeFileSync(cmdPath, '@echo off');
    fs.writeFileSync(exePath, 'MZ');
    fs.writeFileSync(fakeCodeExe, 'editor');
    fs.writeFileSync(fakeEdgeExe, 'browser');

    const launched = [];
    const mockSpawn = (exe, args) => {
      launched.push({ exe, args });
      return {
        once(ev, cb) { if (ev === 'spawn') setImmediate(cb); },
        unref() {},
      };
    };

    // 1. 合法：用 VS Code 查看 .cmd 源码并透传 --goto 行号
    const okCmd = await executeFileAction(
      { action: 'open-with', filePath: cmdPath, appPath: fakeCodeExe, appKind: 'editor', line: 12, column: 5 },
      { spawnApp: mockSpawn }
    );
    assert.equal(okCmd.ok, true);
    assert.deepEqual(launched[0], { exe: fakeCodeExe, args: ['--goto', `${cmdPath}:12:5`] });

    // 2. 拦截：用浏览器打开脚本
    const badCmd = await executeFileAction(
      { action: 'open-with', filePath: cmdPath, appPath: fakeEdgeExe, appKind: 'browser' },
      { spawnApp: mockSpawn }
    );
    assert.equal(badCmd.ok, false);
    assert.equal(badCmd.code, 'SCRIPT_EDITOR_ONLY');

    // 3. 拦截：对二进制 .exe 调起 open-with 或 open-as
    const badExe = await executeFileAction(
      { action: 'open-with', filePath: exePath, appPath: fakeCodeExe, appKind: 'editor' },
      { spawnApp: mockSpawn }
    );
    assert.equal(badExe.ok, false);
    assert.equal(badExe.code, 'EXECUTABLE_BLOCKED');

    const badOpenAs = await executeFileAction(
      { action: 'open-as', filePath: cmdPath },
      { platform: 'win32', async spawnOpenAs() { return { launched: true }; } }
    );
    assert.equal(badOpenAs.ok, false);
    assert.equal(badOpenAs.code, 'EXECUTABLE_BLOCKED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('用例 05：缺少默认应用时调起 OpenAs 选择流程或提示用资源管理器打开', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-noapp-'));
  try {
    const weirdFile = path.join(tmpDir, 'archive.customfmt');
    fs.writeFileSync(weirdFile, 'data');

    let openAsTarget = null;
    const resFallback = await executeFileAction(
      { action: 'open', filePath: weirdFile },
      {
        platform: 'win32',
        shell: {
          async openPath() {
            return 'No application is associated with the specified file for this operation.';
          },
        },
        async spawnOpenAs(p) {
          openAsTarget = p;
          return { launched: true };
        },
      }
    );
    assert.equal(resFallback.ok, true);
    assert.equal(resFallback.code, 'OPEN_AS_LAUNCHED');
    assert.equal(openAsTarget, weirdFile);

    const resSuggest = await executeFileAction(
      { action: 'open', filePath: weirdFile },
      {
        platform: 'win32',
        shell: {
          async openPath() {
            return 'No application is associated';
          },
        },
        async spawnOpenAs() {
          return { launched: false, error: 'spawn error' };
        },
      }
    );
    assert.equal(resSuggest.ok, false);
    assert.equal(resSuggest.suggestReveal, true);
    assert.match(resSuggest.message, /在资源管理器中打开/);

    fs.unlinkSync(weirdFile);
    const missingRes = await executeFileAction(
      { action: 'reveal', filePath: weirdFile },
      { shell: { showItemInFolder() {} } }
    );
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.code, 'FILE_MISSING');
    assert.match(missingRes.message, /archive\.customfmt/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('用例 08：主进程执行层强制拦截可执行文件直接启动，仅允许定位位置', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-sec-'));
  try {
    const exePath = path.join(tmpDir, 'installer.exe');
    const cmdPath = path.join(tmpDir, 'run.cmd');
    fs.writeFileSync(exePath, 'MZ');
    fs.writeFileSync(cmdPath, '@echo hi');

    let openCalled = false;
    let revealed = null;
    const mockShell = {
      async openPath() {
        openCalled = true;
        return '';
      },
      showItemInFolder(p) {
        revealed = p;
      },
    };

    const blockedExe = await executeFileAction({ action: 'open', filePath: exePath }, { shell: mockShell });
    assert.equal(blockedExe.ok, false);
    assert.equal(blockedExe.code, 'EXECUTABLE_BLOCKED');
    assert.equal(openCalled, false);

    const blockedCmd = await executeFileAction({ action: 'open', filePath: cmdPath }, { shell: mockShell });
    assert.equal(blockedCmd.ok, false);
    assert.equal(blockedCmd.code, 'EXECUTABLE_BLOCKED');
    assert.equal(openCalled, false);

    const revealCmd = await executeFileAction({ action: 'reveal', filePath: cmdPath }, { shell: mockShell });
    assert.equal(revealCmd.ok, true);
    assert.equal(revealed, cmdPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('智能另存为目录：内部 brain 产物落到下载/桌面目录并记住上次保存目录', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-saveas-'));
  try {
    const downloadsDir = path.join(tmpDir, 'Downloads');
    const desktopDir = path.join(tmpDir, 'Desktop');
    const customSavedDir = path.join(tmpDir, 'MyReports');
    const brainDir = path.join(tmpDir, '.gemini', 'antigravity', 'brain', 'conv-123');
    fs.mkdirSync(downloadsDir, { recursive: true });
    fs.mkdirSync(desktopDir, { recursive: true });
    fs.mkdirSync(customSavedDir, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });

    const brainFile = path.join(brainDir, '交付报告.docx');
    const workspaceFile = 'E:\\user-workspace\\docs\\普通报告.docx';
    fs.writeFileSync(brainFile, 'brain');

    assert.equal(isInternalArtifactPath(brainFile), true);
    assert.equal(isInternalArtifactPath(workspaceFile), false);

    // 1. 内部 brain 产物优先落入下载目录
    assert.equal(
      resolveSaveAsDefaultPath(brainFile, { downloadsDir, desktopDir }),
      path.join(downloadsDir, '交付报告.docx')
    );

    // 2. 普通工作区文件且无上次目录时，保持原所在目录
    assert.equal(
      resolveSaveAsDefaultPath(workspaceFile, { downloadsDir, desktopDir }),
      workspaceFile
    );

    // 3. 通过 executeFileAction 保存后记住上次保存目录，下次另存为自动延续该目录
    let rememberedDir = null;
    let capturedDefaultPath = null;
    const savedTarget = path.join(customSavedDir, '交付报告.docx');
    await executeFileAction(
      { action: 'save-as', filePath: brainFile },
      {
        downloadsDir,
        desktopDir,
        onSaveDirUsed: (d) => { rememberedDir = d; },
        dialog: {
          async showSaveDialog(args) {
            capturedDefaultPath = args.defaultPath;
            return { canceled: false, filePath: savedTarget };
          },
        },
      }
    );
    assert.equal(capturedDefaultPath, path.join(downloadsDir, '交付报告.docx'));
    assert.equal(rememberedDir, customSavedDir);

    assert.equal(
      resolveSaveAsDefaultPath(workspaceFile, { lastSaveDir: rememberedDir, downloadsDir, desktopDir }),
      path.join(customSavedDir, '普通报告.docx')
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('全链路英文双语、另存为过滤器及 Windsurf/Insiders 脚本安全查看', async () => {
  assert.deepEqual(buildSaveAsFilters('E:\\docs\\report.md', 'zh'), [
    { name: 'MD 文件', extensions: ['md'] },
    { name: '所有文件', extensions: ['*'] },
  ]);
  assert.deepEqual(buildSaveAsFilters('E:\\docs\\Makefile', 'en'), [
    { name: 'All Files', extensions: ['*'] },
  ]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-i18n-'));
  try {
    const notePath = path.join(tmpDir, 'notes.md');
    const cmdPath = path.join(tmpDir, 'deploy.cmd');
    const windsurfExe = path.join(tmpDir, 'Windsurf.exe');
    const insidersExe = path.join(tmpDir, 'Code - Insiders.exe');
    fs.writeFileSync(notePath, 'hello', 'utf8');
    fs.writeFileSync(cmdPath, '@echo off', 'utf8');
    fs.writeFileSync(windsurfExe, 'editor');
    fs.writeFileSync(insidersExe, 'editor');

    const mockClipboard = { writeText() {} };
    const cpPathEn = await executeFileAction(
      { action: 'copy-path', filePath: notePath, locale: 'en' },
      { clipboard: mockClipboard }
    );
    assert.equal(cpPathEn.ok, true);
    assert.equal(cpPathEn.message, 'Copied path: notes.md');

    const cpTextEn = await executeFileAction(
      { action: 'copy-content', filePath: notePath, locale: 'en' },
      { clipboard: mockClipboard }
    );
    assert.equal(cpTextEn.ok, true);
    assert.equal(cpTextEn.message, 'Copied file contents: notes.md (5 chars)');

    let capturedDialogArgs = null;
    const savedCopy = path.join(tmpDir, 'notes-copy.md');
    const saveEn = await executeFileAction(
      { action: 'save-as', filePath: notePath, locale: 'en' },
      {
        dialog: {
          async showSaveDialog(args) {
            capturedDialogArgs = args;
            return { canceled: false, filePath: savedCopy };
          },
        },
      }
    );
    assert.equal(saveEn.ok, true);
    assert.equal(saveEn.message, 'Saved as: notes-copy.md');
    assert.equal(capturedDialogArgs.title, 'Save As');
    assert.deepEqual(capturedDialogArgs.filters, [
      { name: 'MD File', extensions: ['md'] },
      { name: 'All Files', extensions: ['*'] },
    ]);

    const missingEn = await executeFileAction(
      { action: 'copy-path', filePath: path.join(tmpDir, 'gone.md'), locale: 'en' },
      { clipboard: mockClipboard }
    );
    assert.equal(missingEn.ok, false);
    assert.match(missingEn.message, /does not exist/i);

    const mockSpawn = () => ({
      once(ev, cb) { if (ev === 'spawn') setImmediate(cb); },
      unref() {},
    });
    const openCmdWindsurf = await executeFileAction(
      { action: 'open-with', filePath: cmdPath, appPath: windsurfExe, appLabel: 'Windsurf', line: 10 },
      { spawnApp: mockSpawn }
    );
    assert.equal(openCmdWindsurf.ok, true);

    const openCmdInsiders = await executeFileAction(
      { action: 'open-with', filePath: cmdPath, appPath: insidersExe, appLabel: 'VS Code Insiders' },
      { spawnApp: mockSpawn }
    );
    assert.equal(openCmdInsiders.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
