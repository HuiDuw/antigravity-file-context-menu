'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  stripLineColAnchor,
  parseLineColInfo,
  extractLineColFromDisplayText,
  fileUriToLocalPath,
  isExecutablePath,
  resolveTargetCandidate,
} = require('../src/core/path-resolver');

test('用例 01/02：优先解析宿主 file:// URI 为本地普通文档路径', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-pr-'));
  try {
    const reportPath = path.join(tmpDir, '交付报告.docx');
    const pdfPath = path.join(tmpDir, '架构说明.pdf');
    fs.writeFileSync(reportPath, 'docx');
    fs.writeFileSync(pdfPath, 'pdf');

    const res1 = resolveTargetCandidate({
      rawUri: `file:///${reportPath.replace(/\\/g, '/')}`,
      displayText: '交付报告.docx',
      sourceType: 'link',
    });
    assert.equal(res1.status, 'ok');
    assert.equal(res1.filePath, reportPath);
    assert.equal(res1.canOpen, true);
    assert.equal(res1.canReveal, true);
    assert.equal(res1.isExecutable, false);

    const res2 = resolveTargetCandidate({
      rawUri: `file:///${encodeURI(pdfPath.replace(/\\/g, '/'))}`,
      displayText: '架构说明.pdf',
      sourceType: 'artifact_card',
    });
    assert.equal(res2.status, 'ok');
    assert.equal(res2.filePath, pdfPath);
    assert.equal(res2.sourceType, 'artifact_card');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('用例 03：A/B 两目录均有同名「总结.md」时，按生成时目录唯一命中；同时命中多候选时返回 ambiguous', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-dup-'));
  try {
    const dirA = path.join(tmpDir, 'projectA');
    const dirB = path.join(tmpDir, 'projectB');
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
    const fileA = path.join(dirA, '总结.md');
    const fileB = path.join(dirB, '总结.md');
    fs.writeFileSync(fileA, 'A');
    fs.writeFileSync(fileB, 'B');

    // 即使当前切换了项目，只要该消息记录的 URI 或所属工作目录唯一，也能精准命中各自文件
    const hitA = resolveTargetCandidate({
      rawPath: '总结.md',
      displayText: '总结.md',
      workingDirs: [dirA],
    });
    assert.equal(hitA.status, 'ok');
    assert.equal(hitA.filePath, fileA);

    const hitB = resolveTargetCandidate({
      rawPath: '总结.md',
      displayText: '总结.md',
      workingDirs: [dirB],
    });
    assert.equal(hitB.status, 'ok');
    assert.equal(hitB.filePath, fileB);

    // 若仅剩相对路径且同时关联多个目录且均存在该文件，返回 ambiguous 绝不误开
    const ambiguous = resolveTargetCandidate({
      rawPath: '总结.md',
      displayText: '总结.md',
      workingDirs: [dirA, dirB],
    });
    assert.equal(ambiguous.status, 'ambiguous');
    assert.equal(ambiguous.candidates.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('用例 04：特殊路径（中文、空格、#、%23）与带行号锚点（#L10-L20、:12:4）正确定位磁盘文件', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-sp-'));
  try {
    const specialDir = path.join(tmpDir, '中文 目录 #1');
    fs.mkdirSync(specialDir);
    const specialFile = path.join(specialDir, '需求 #2 报告.md');
    fs.writeFileSync(specialFile, '# title');

    // 情况 1：编码后的 %23 + 行号锚点 #L10-L20
    const encodedUri = `file:///${specialDir.replace(/\\/g, '/').replace(/#/g, '%23').replace(/ /g, '%20')}/%E9%9C%80%E6%B1%82%20%232%20%E6%8A%A5%E5%91%8A.md#L10-L20`;
    const res1 = resolveTargetCandidate({ rawUri: encodedUri });
    assert.equal(res1.status, 'ok');
    assert.equal(res1.filePath, specialFile);
    assert.equal(res1.line, 10);
    assert.equal(res1.column, null);

    // 情况 2：未编码的 # 路径 + :25:8 行列号
    const res2 = resolveTargetCandidate({ rawPath: `${specialFile}:25:8` });
    assert.equal(res2.status, 'ok');
    assert.equal(res2.filePath, specialFile);
    assert.equal(res2.line, 25);
    assert.equal(res2.column, 8);
    assert.deepEqual(parseLineColInfo('L18C4-L20'), { line: 18, column: 4 });

    // 情况 3：URI 不带锚点，但展示文本含 (L123-L160) 或传入 React line 属性时，仍能兜底提取行号
    assert.deepEqual(extractLineColFromDisplayText('installer.js (L123-L160)'), { line: 123, column: null });
    const resFromDisplay = resolveTargetCandidate({
      rawUri: `file:///${specialFile.replace(/\\/g, '/').replace(/#/g, '%23')}`,
      displayText: '需求 #2 报告.md (L123-L160)',
    });
    assert.equal(resFromDisplay.status, 'ok');
    assert.equal(resFromDisplay.line, 123);

    const resFromProps = resolveTargetCandidate({
      rawPath: specialFile,
      line: 77,
      column: 9,
    });
    assert.equal(resFromProps.line, 77);
    assert.equal(resFromProps.column, 9);

    // 剥离函数单测：路径本身含 # 时不应被截断
    assert.deepEqual(stripLineColAnchor('E:\\需求#1\\报告.md#L12-L30'), {
      clean: 'E:\\需求#1\\报告.md',
      hadLineAnchor: true,
      lineInfo: 'L12-L30',
    });
    assert.equal(
      fileUriToLocalPath('file:///E:/a%20b/%E4%B8%AD%E6%96%87%231/test.txt'),
      'E:\\a b\\中文#1\\test.txt'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('用例 05：文件缺失与无权访问返回明确状态与文件名', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-err-'));
  try {
    const deletedPath = path.join(tmpDir, '已删除报告.docx');
    const missingRes = resolveTargetCandidate({ rawPath: deletedPath });
    assert.equal(missingRes.status, 'missing');
    assert.equal(missingRes.displayName, '已删除报告.docx');

    // 使用 mock fs 验证 EACCES 无权访问分支
    const lockedPath = 'E:\\restricted\\机密.pdf';
    const noAccessRes = resolveTargetCandidate(
      { rawPath: lockedPath },
      {
        statSync: () => ({ isDirectory: () => false }),
        accessSync: () => {
          const err = new Error('permission denied');
          err.code = 'EACCES';
          throw err;
        },
        constants: fs.constants,
      }
    );
    assert.equal(noAccessRes.status, 'no_access');
    assert.equal(noAccessRes.displayName, '机密.pdf');
    assert.match(noAccessRes.reason, /EACCES/);

    // 英文模式下返回英文缺失/无权访问原因
    const missingEn = resolveTargetCandidate({ rawPath: deletedPath, locale: 'en' });
    assert.equal(missingEn.status, 'missing');
    assert.match(missingEn.reason, /does not exist/i);

    const noAccessEn = resolveTargetCandidate(
      { rawPath: lockedPath, locale: 'en' },
      {
        statSync: () => ({ isDirectory: () => false }),
        accessSync: () => {
          const err = new Error('permission denied');
          err.code = 'EACCES';
          throw err;
        },
        constants: fs.constants,
      }
    );
    assert.equal(noAccessEn.status, 'no_access');
    assert.match(noAccessEn.reason, /Permission denied/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('用例 06/08：非本地协议过滤与脚本/可执行文件标记禁止直接打开', () => {
  const webRes = resolveTargetCandidate({ rawUri: 'https://antigravity.google/docs' });
  assert.equal(webRes.status, 'not_local');

  const internalRes = resolveTargetCandidate({ rawUri: 'customization://chinese-toolkit' });
  assert.equal(internalRes.status, 'not_local');

  assert.equal(isExecutablePath('C:\\temp\\run.CMD'), true);
  assert.equal(isExecutablePath('C:\\temp\\setup.exe'), true);
  assert.equal(isExecutablePath('C:\\temp\\deploy.ps1'), true);
  assert.equal(isExecutablePath('C:\\temp\\report.docx'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fcm-exe-'));
  try {
    const cmdPath = path.join(tmpDir, 'build.cmd');
    fs.writeFileSync(cmdPath, '@echo off');
    const res = resolveTargetCandidate({ rawPath: cmdPath });
    assert.equal(res.status, 'ok');
    assert.equal(res.isExecutable, true);
    assert.equal(res.canOpen, false);
    assert.equal(res.canReveal, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
