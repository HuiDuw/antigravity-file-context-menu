'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isExcludedTarget,
  extractFromReactFiber,
  extractSyncTargetWithFiber,
  extractTargetDescriptor,
} = require('../src/core/dom-matcher');

function makeNode(tagName, attrs = {}, parent = null, textContent = '', extraProps = {}) {
  return {
    nodeType: 1,
    tagName,
    attributes: attrs,
    className: attrs.class || '',
    textContent,
    parentElement: parent,
    parentNode: parent,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name)
        ? this.attributes[name]
        : null;
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name);
    },
    ...extraProps,
  };
}

test('用例 06：识别聊天正文内的本地文件链接与带本地文件的产物卡片', () => {
  const chatMsg = makeNode('div', { 'data-testid': 'chat-message-markdown' });
  const link = makeNode(
    'a',
    { href: 'file:///E:/project/交付报告.docx' },
    chatMsg,
    '交付报告.docx'
  );
  const spanInside = makeNode('span', {}, link, '交付报告.docx');

  const desc = extractTargetDescriptor(spanInside);
  assert.ok(desc);
  assert.equal(desc.sourceType, 'link');
  assert.equal(desc.rawUri, 'file:///E:/project/交付报告.docx');

  const artifactCard = makeNode(
    'div',
    { 'data-testid': 'artifact-card', 'data-file-path': 'E:\\project\\图表.png' },
    chatMsg,
    '图表.png'
  );
  const cardChild = makeNode('span', {}, artifactCard, '图表.png');
  const cardDesc = extractTargetDescriptor(cardChild);
  assert.ok(cardDesc);
  assert.equal(cardDesc.sourceType, 'artifact_card');
  assert.equal(cardDesc.rawPath, 'E:\\project\\图表.png');
});

test('用例 06：网页链接、代码块普通文本、输入框、无本地副本审阅视图必须放行宿主默认菜单', () => {
  const chatMsg = makeNode('div', { class: 'prose chat-response' });

  // 1. 网页链接
  const webLink = makeNode('a', { href: 'https://github.com/example/repo' }, chatMsg, 'GitHub');
  assert.equal(isExcludedTarget(webLink), true);
  assert.equal(extractSyncTargetWithFiber(webLink), null);

  // 2. 代码块内普通文本
  const pre = makeNode('pre', {}, chatMsg);
  const code = makeNode('code', {}, pre, 'const report = "test.docx";');
  assert.equal(isExcludedTarget(code), true);
  assert.equal(extractSyncTargetWithFiber(code), null);

  // 3. 行内普通 code 标签（如 `.exe` / `.cmd`）无文件 URI 时必须放行
  const inlineCode = makeNode('code', {}, chatMsg, '.exe');
  assert.equal(extractSyncTargetWithFiber(inlineCode), null);

  // 4. 输入框、lexical 编辑器与 contenteditable
  const textarea = makeNode('textarea', {}, null, '报告.docx');
  assert.equal(isExcludedTarget(textarea), true);
  assert.equal(extractSyncTargetWithFiber(textarea), null);

  const editable = makeNode('div', { contenteditable: 'true' }, null);
  const editableChild = makeNode('span', {}, editable, 'test.md');
  assert.equal(isExcludedTarget(editableChild), true);

  const lexical = makeNode('div', { 'data-lexical-editor': 'true' }, null);
  const lexicalChild = makeNode('span', {}, lexical, 'test.md');
  assert.equal(isExcludedTarget(lexicalChild), true);

  // 5. 无本地副本的 diff 审阅产物卡片与 data-diff-type 容器
  const reviewOnlyCard = makeNode(
    'div',
    { 'data-testid': 'artifact-card', 'data-has-local-file': 'false' },
    chatMsg,
    'Implementation Diff'
  );
  assert.equal(extractTargetDescriptor(reviewOnlyCard), null);

  const diffNode = makeNode('div', { 'data-diff-type': 'unified' }, chatMsg, 'diff');
  assert.equal(isExcludedTarget(diffNode), true);
});

test('无显式属性但处于聊天区的相对文件名链接，应允许旧接口标记 needsMainWorldProbe', () => {
  const chatMsg = makeNode('div', { class: 'markdown-body' });
  const link = makeNode('a', { role: 'link' }, chatMsg, '总结.md');
  const desc = extractTargetDescriptor(link);
  assert.ok(desc);
  assert.equal(desc.sourceType, 'link');
  assert.equal(desc.displayText, '总结.md');
  assert.equal(desc.needsMainWorldProbe, true);
});

test('Antigravity 2.0 真实 React 文件芯片（点击文字或 SVG 图标）同步命中本地 URI', () => {
  const mdRoot = makeNode('div', { 'data-markdown-root': '' }, null, '', {
    __reactProps$root: { workspacePath: 'e:\\project' },
  });
  const p = makeNode('p', {}, mdRoot);
  const chip = makeNode(
    'span',
    { class: 'inline-flex items-center cursor-pointer text-blue-400' },
    p,
    'JS asar-patcher.test.js',
    {
      __reactProps$chip1: {
        href: 'file:///e:/project/test/asar-patcher.test.js',
      },
    }
  );
  const svg = makeNode('svg', {}, chip);
  const pathEl = makeNode('path', {}, svg);
  const textSpan = makeNode('span', {}, chip, 'asar-patcher.test.js');

  const hitFromText = extractSyncTargetWithFiber(textSpan);
  assert.ok(hitFromText);
  assert.equal(hitFromText.rawUri, 'file:///e:/project/test/asar-patcher.test.js');
  assert.deepEqual(hitFromText.workingDirs, ['e:\\project']);
  assert.equal(hitFromText.debugInfo.matchedBy, 'react-fiber');

  // 点击芯片内 SVG 图标同样命中
  const hitFromSvg = extractSyncTargetWithFiber(pathEl);
  assert.ok(hitFromSvg);
  assert.equal(hitFromSvg.rawUri, 'file:///e:/project/test/asar-patcher.test.js');
});

test('react-markdown 的 __reactFiber$.memoizedProps.node.properties.href 结构同步识别', () => {
  const mdRoot = makeNode('div', { 'data-markdown-virtualized': '' });
  const p = makeNode('p', {}, mdRoot);
  const linkBtn = makeNode('button', {}, p, '交付报告.docx', {
    __reactFiber$rm1: {
      stateNode: null,
      memoizedProps: {
        node: {
          tagName: 'a',
          properties: {
            href: 'file:///E:/docs/%E4%BA%A4%E4%BB%98%E6%8A%A5%E5%91%8A.docx',
          },
        },
      },
      return: null,
    },
  });

  const hit = extractSyncTargetWithFiber(linkBtn);
  assert.ok(hit);
  assert.equal(hit.rawUri, 'file:///E:/docs/%E4%BA%A4%E4%BB%98%E6%8A%A5%E5%91%8A.docx');
});

test('防串台测试：同段落内多文件芯片互不串台，且普通中文正文放行宿主 Copy 菜单', () => {
  const mdRoot = makeNode('div', { 'data-markdown-root': '' });
  const p = makeNode('p', {}, mdRoot, '', {
    __reactProps$p: {
      // 模拟父段落携带某个无关列表或引用上下文，确保跨越 p 时不再被当作目标文件
      children: '请查看',
    },
  });

  const chip1 = makeNode('span', {}, p, 'file-actions.test.js', {
    __reactProps$c1: { fileUri: 'file:///e:/project/test/file-actions.test.js' },
  });
  const normalText = makeNode('span', {}, p, '：覆盖默认应用打开与锚点漂移拒写。');
  const chip2 = makeNode('span', {}, p, 'real-asar-copy.test.js', {
    __reactProps$c2: { fileUri: 'file:///e:/project/test/real-asar-copy.test.js' },
  });

  // 右键第 2 个文件芯片：只命中第 2 个，不会串到第 1 个
  const hit2 = extractSyncTargetWithFiber(chip2);
  assert.ok(hit2);
  assert.equal(hit2.rawUri, 'file:///e:/project/test/real-asar-copy.test.js');

  // 右键第 1 个文件芯片：只命中第 1 个
  const hit1 = extractSyncTargetWithFiber(chip1);
  assert.ok(hit1);
  assert.equal(hit1.rawUri, 'file:///e:/project/test/file-actions.test.js');

  // 右键同段落里的普通中文正文：必须返回 null，放行宿主原生 Copy 菜单
  const hitPlain = extractSyncTargetWithFiber(normalText);
  assert.equal(hitPlain, null);
});

test('data-cos-artifact 产物卡片通过 React Props 提供 artifactPath 时精准识别', () => {
  const msgRoot = makeNode('div', { 'data-message-id': 'msg-1' }, null, '', {
    __reactProps$m: { cwd: 'e:\\project' },
  });
  const card = makeNode('div', { 'data-cos-artifact': 'true' }, msgRoot, '交付报告.docx', {
    __reactProps$art: {
      artifact: {
        artifactPath: 'e:\\project\\交付报告.docx',
      },
    },
  });
  const cardLabel = makeNode('span', {}, card, '交付报告.docx');

  const fiberData = extractFromReactFiber(cardLabel);
  assert.deepEqual(fiberData.paths, ['e:\\project\\交付报告.docx']);
  assert.deepEqual(fiberData.workingDirs, ['e:\\project']);

  const hit = extractSyncTargetWithFiber(cardLabel);
  assert.ok(hit);
  assert.equal(hit.sourceType, 'artifact_card');
  assert.equal(hit.rawPath, 'e:\\project\\交付报告.docx');
});
