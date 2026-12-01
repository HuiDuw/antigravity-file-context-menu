'use strict';

const { isNonLocalProtocol, isWindowsAbsolutePath } = require('./path-resolver');

// 块级容器标签：向上遍历时跨过此类边界即停止提取具体文件 URI/路径，防止同段落下多个文件串台
const BLOCK_BOUNDARY_TAGS = new Set([
  'P',
  'LI',
  'UL',
  'OL',
  'BLOCKQUOTE',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'BODY',
  'HTML',
  'TD',
  'TH',
  'TR',
  'TABLE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'FOOTER',
  'NAV',
  'ASIDE',
  'PRE',
]);

// 显式文件路径键名（小写）
const FILE_URI_KEYS = new Set(['href', 'uri', 'fileuri', 'url', 'targeturi', 'sourceuri']);
const FILE_PATH_KEYS = new Set([
  'filepath',
  'absolutepath',
  'artifactpath',
  'localpath',
  'targetpath',
  'fullpath',
  'path',
  'src',
  'filename',
]);
// 允许递归向下扫描的 React/Markdown 常见包装对象键名（小写）
const NESTED_OBJECT_KEYS = new Set([
  'node',
  'properties',
  'file',
  'artifact',
  'link',
  'item',
  'data',
  'metadata',
  'reference',
  'citation',
  'payload',
  'target',
  'source',
  'resource',
  'document',
  'context',
]);
// 工作目录/产物目录字段名关键字
const WORKING_DIR_KEYS = new Set([
  'cwd',
  'workingdir',
  'workdir',
  'workspacepath',
  'workspacepaths',
  'workspacedir',
  'rootdir',
  'projectpath',
  'projectroot',
  'reporoot',
  'basepath',
]);
const ARTIFACT_DIR_KEYS = new Set([
  'artifactdir',
  'artifactdirectorypath',
  'artifactsdir',
]);

/**
 * 向上遍历 DOM 节点（支持真实 DOM 与单测轻量 Mock 节点）。
 *
 * @param {object} startEl 起始元素
 * @param {number} [maxDepth=16] 最大向上步数
 * @param {Function} visitor 访问回调，返回真值时提前终止并返回该节点
 * @returns {object|null}
 */
function findAncestor(startEl, maxDepth, visitor) {
  let cur = startEl;
  let depth = 0;
  const limit = typeof maxDepth === 'number' ? maxDepth : 16;
  while (cur && depth < limit) {
    if (cur.nodeType === 1 && visitor(cur, depth)) {
      return cur;
    }
    cur = cur.parentElement || cur.parentNode || null;
    depth++;
  }
  return null;
}

/**
 * 读取元素属性值。
 *
 * @param {object} el DOM 节点
 * @param {string} name 属性名
 * @returns {string}
 */
function readAttr(el, name) {
  if (!el) return '';
  if (typeof el.getAttribute === 'function') {
    const val = el.getAttribute(name);
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  if (el.attributes && typeof el.attributes[name] === 'string') {
    return el.attributes[name].trim();
  }
  return '';
}

/**
 * 检查元素是否拥有某个布尔/标记属性。
 *
 * @param {object} el DOM 节点
 * @param {string} name 属性名
 * @returns {boolean}
 */
function hasAttr(el, name) {
  if (!el) return false;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute(name)) {
    return true;
  }
  if (el.attributes && Object.prototype.hasOwnProperty.call(el.attributes, name)) {
    return true;
  }
  return false;
}

/**
 * 读取元素 className 字符串。
 *
 * @param {object} el DOM 节点
 * @returns {string}
 */
function readClassName(el) {
  if (!el) return '';
  if (typeof el.className === 'string') return el.className;
  if (el.className && typeof el.className.baseVal === 'string') return el.className.baseVal;
  return readAttr(el, 'class');
}

/**
 * 读取元素局部文本内容。
 *
 * @param {object} el DOM 节点
 * @returns {string}
 */
function readText(el) {
  if (!el) return '';
  const text = typeof el.textContent === 'string' ? el.textContent : '';
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 判断字符串是否为本地文件路径或 file:// URI 格式的线索。
 *
 * @param {string} val 属性值
 * @returns {boolean}
 */
function looksLikeLocalFileRef(val) {
  if (!val || typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || isNonLocalProtocol(trimmed)) return false;
  if (/^file:\/\//i.test(trimmed)) return true;
  if (isWindowsAbsolutePath(trimmed)) return true;
  return false;
}

/**
 * 判断节点是否为明确带有本地文件标识的产物卡片节点。
 *
 * @param {object} node DOM 节点
 * @returns {boolean}
 */
function isArtifactCardNode(node) {
  if (!node || node.nodeType !== 1) return false;
  if (
    hasAttr(node, 'data-cos-artifact') ||
    Boolean(readAttr(node, 'data-artifact-path'))
  ) {
    return true;
  }
  const testId = readAttr(node, 'data-testid').toLowerCase();
  const cls = readClassName(node).toLowerCase();
  return (
    testId.includes('artifact') ||
    cls.includes('artifact-card') ||
    cls.includes('file-card')
  );
}

/**
 * 判断节点是否属于块级边界（用于阻止 React Fiber 扫描跨出当前文件芯片去误抓同行其他文件）。
 *
 * @param {object} node DOM 节点
 * @returns {boolean}
 */
function isBlockBoundaryNode(node) {
  if (!node || node.nodeType !== 1) return false;
  const tag = String(node.tagName || '').toUpperCase();
  if (BLOCK_BOUNDARY_TAGS.has(tag)) return true;
  if (
    hasAttr(node, 'data-markdown-root') ||
    hasAttr(node, 'data-markdown-virtualized') ||
    hasAttr(node, 'data-markdown-block-index') ||
    hasAttr(node, 'data-message-id')
  ) {
    return true;
  }
  const role = readAttr(node, 'role').toLowerCase();
  if (role === 'article' || role === 'log') return true;
  return false;
}

/**
 * 判断元素是否处于明确排除右键拦截的区域：
 * 输入框、网页外链、非文件内部链接、多行代码块、无本地副本的仅审阅 diff 视图。
 * 注意：允许点击在文件芯片内部的 `<svg>` / `<path>` 图标上，不要因 SVG 标签误排除。
 *
 * @param {object} element 目标元素
 * @returns {boolean} true 表示必须放行宿主原有右键菜单
 */
function isExcludedTarget(element) {
  if (!element || element.nodeType !== 1) return true;

  // 1. 排除所有可输入控件（含 Antigravity 的 lexical 富文本输入框）
  const inputAncestor = findAncestor(element, 12, (node) => {
    const tag = String(node.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (
      readAttr(node, 'contenteditable') === 'true' ||
      readAttr(node, 'role') === 'textbox' ||
      readAttr(node, 'data-lexical-editor') === 'true'
    ) {
      return true;
    }
    return false;
  });
  if (inputAncestor) return true;

  // 2. 如果命中 <a> 链接，检查协议是否为网页或宿主内部非文件链接
  const anchor = findAncestor(element, 6, (node) => String(node.tagName || '').toUpperCase() === 'A');
  if (anchor) {
    const href = readAttr(anchor, 'href');
    if (href && isNonLocalProtocol(href)) {
      return true;
    }
  }

  // 3. 多行代码块 <pre> 内的普通代码文本直接排除（除非本身就是显式本地文件 <a> 或带显式属性）
  const preAncestor = findAncestor(element, 10, (node) => {
    const tag = String(node.tagName || '').toUpperCase();
    return tag === 'PRE' || readAttr(node, 'role') === 'code' || hasAttr(node, 'data-code');
  });
  if (preAncestor) {
    const hasExplicitLocalLink = Boolean(
      anchor && looksLikeLocalFileRef(readAttr(anchor, 'href'))
    );
    const hasExplicitDataAttr = Boolean(
      findAncestor(element, 4, (node) =>
        looksLikeLocalFileRef(readAttr(node, 'data-file-uri')) ||
        looksLikeLocalFileRef(readAttr(node, 'data-file-path'))
      )
    );
    if (!hasExplicitLocalLink && !hasExplicitDataAttr) {
      return true;
    }
  }

  // 4. 仅审阅的 diff 视图 / 无本地副本标识的审阅视图
  const reviewOnlyAncestor = findAncestor(element, 10, (node) => {
    const reviewOnly = readAttr(node, 'data-review-only') || readAttr(node, 'data-no-local-file');
    if (reviewOnly === 'true' || reviewOnly === '1') return true;
    const hasDiffType = hasAttr(node, 'data-diff-type');
    const testId = readAttr(node, 'data-testid').toLowerCase();
    const cls = readClassName(node).toLowerCase();
    if (
      (hasDiffType || testId.includes('diff-viewer') || cls.includes('diff-review-only')) &&
      !looksLikeLocalFileRef(readAttr(node, 'data-file-uri')) &&
      !looksLikeLocalFileRef(readAttr(node, 'data-file-path')) &&
      !looksLikeLocalFileRef(readAttr(node, 'data-artifact-path'))
    ) {
      return true;
    }
    return false;
  });
  if (reviewOnlyAncestor) return true;

  return false;
}

/**
 * 判断某节点是否位于 Antigravity 聊天消息正文或产物卡片容器中。
 *
 * @param {object} element 目标元素
 * @returns {boolean}
 */
function isInChatOrArtifactSurface(element) {
  const container = findAncestor(element, 32, (node) => {
    if (
      hasAttr(node, 'data-markdown-root') ||
      hasAttr(node, 'data-markdown-virtualized') ||
      hasAttr(node, 'data-markdown-block-index') ||
      hasAttr(node, 'data-quotable') ||
      hasAttr(node, 'data-quotable-inline') ||
      hasAttr(node, 'data-cos-artifact') ||
      hasAttr(node, 'data-message-id')
    ) {
      return true;
    }
    const testId = readAttr(node, 'data-testid').toLowerCase();
    const cls = readClassName(node).toLowerCase();
    const role = readAttr(node, 'role').toLowerCase();
    if (
      testId.includes('chat') ||
      testId.includes('message') ||
      testId.includes('markdown') ||
      testId.includes('artifact') ||
      testId.includes('conversation') ||
      testId.includes('assistant') ||
      testId.includes('response')
    ) {
      return true;
    }
    if (
      cls.includes('markdown') ||
      cls.includes('prose') ||
      cls.includes('message') ||
      cls.includes('chat') ||
      cls.includes('artifact')
    ) {
      return true;
    }
    if (role === 'article' || role === 'log') {
      return true;
    }
    return false;
  });
  return Boolean(container);
}

/**
 * 从元素及其有限祖先中提取显式本地文件属性（href / data-* / title）。
 * 注意不会跨越块级边界，防止同一段落中误读父容器属性。
 *
 * @param {object} el 候选目标元素
 * @returns {{ rawUri: string, rawPath: string }}
 */
function extractExplicitFileAttributes(el) {
  let rawUri = '';
  let rawPath = '';

  const attrUriKeys = ['href', 'data-file-uri', 'data-uri', 'data-href'];
  const attrPathKeys = ['data-file-path', 'data-path', 'data-artifact-path', 'data-local-path'];

  let cur = el;
  let depth = 0;
  while (cur && depth < 5) {
    if (cur.nodeType === 1) {
      if (depth > 0 && isBlockBoundaryNode(cur) && !isArtifactCardNode(cur)) {
        break;
      }
      for (const k of attrUriKeys) {
        const v = readAttr(cur, k);
        if (v && !isNonLocalProtocol(v) && !rawUri) {
          if (/^file:\/\//i.test(v)) {
            rawUri = v;
          } else if (isWindowsAbsolutePath(v) && !rawPath) {
            rawPath = v;
          }
        }
      }
      for (const k of attrPathKeys) {
        const v = readAttr(cur, k);
        if (v && !isNonLocalProtocol(v) && !rawPath) {
          rawPath = v;
        }
      }
      const title = readAttr(cur, 'title');
      if (title && !rawUri && !rawPath && looksLikeLocalFileRef(title)) {
        if (/^file:\/\//i.test(title)) rawUri = title;
        else rawPath = title;
      }
      if (rawUri || rawPath) break;
    }
    cur = cur.parentElement || cur.parentNode || null;
    depth++;
  }

  return { rawUri, rawPath };
}

/**
 * 局部边界同步扫描 React `__reactProps$` / `__reactEventHandlers$` / `__reactFiber$`。
 * 严格遵守防串台原则：一旦遇到块级 DOM 边界即停止采集文件目标，仅继续收集工作目录线索。
 *
 * @param {object} startEl 被右键点击或聚焦的初始 DOM 节点
 * @returns {{ uris: string[], paths: string[], relPaths: string[], workingDirs: string[], artifactDirs: string[], matchedFiberKeys: string[], hitNode: object|null }}
 */
function extractFromReactFiber(startEl) {
  const result = {
    uris: [],
    paths: [],
    relPaths: [],
    workingDirs: [],
    artifactDirs: [],
    matchedFiberKeys: [],
    line: null,
    column: null,
    hitNode: null,
  };
  if (!startEl || startEl.nodeType !== 1) {
    return result;
  }

  const seen = new Set();
  function pushUnique(bucketKey, arr, val) {
    if (typeof val !== 'string') return;
    const s = val.trim();
    if (!s || s.length > 512 || /[\r\n]/.test(s)) return;
    const dedupeKey = `${bucketKey}:${s}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    arr.push(s);
  }

  function scanPropsObject(obj, depth, collectFiles, domOwnerNode) {
    if (!obj || typeof obj !== 'object' || depth > 4) return;
    let keys;
    try {
      keys = Object.keys(obj);
    } catch (_) {
      return;
    }

    for (let i = 0; i < keys.length && i < 48; i++) {
      const k = keys[i];
      if (
        k === 'children' ||
        k === 'ownerDocument' ||
        k === 'stateNode' ||
        k === '_owner' ||
        k === 'ref' ||
        k === 'key'
      ) {
        continue;
      }
      let v;
      try {
        v = obj[k];
      } catch (_) {
        continue;
      }

      const kl = k.toLowerCase();
      if (typeof v === 'number' && collectFiles && Number.isInteger(v) && v > 0) {
        if ((kl === 'line' || kl === 'startline' || kl === 'linenumber') && !result.line) {
          result.line = v;
        } else if ((kl === 'column' || kl === 'startcolumn' || kl === 'col') && !result.column) {
          result.column = v;
        }
        continue;
      }
      if (typeof v === 'string') {
        const s = v.trim();
        if (!s || s.length > 512 || /[\r\n]/.test(s)) continue;

        if (WORKING_DIR_KEYS.has(kl)) {
          pushUnique('work', result.workingDirs, s);
          continue;
        }
        if (ARTIFACT_DIR_KEYS.has(kl)) {
          pushUnique('artdir', result.artifactDirs, s);
          continue;
        }

        if (!collectFiles) continue;
        if (isNonLocalProtocol(s)) continue;

        if (/^file:\/\//i.test(s)) {
          pushUnique('uri', result.uris, s);
          if (!result.hitNode && domOwnerNode) result.hitNode = domOwnerNode;
          continue;
        }
        if (FILE_URI_KEYS.has(kl) && isWindowsAbsolutePath(s)) {
          pushUnique('path', result.paths, s);
          if (!result.hitNode && domOwnerNode) result.hitNode = domOwnerNode;
          continue;
        }
        if (FILE_PATH_KEYS.has(kl)) {
          if (isWindowsAbsolutePath(s)) {
            pushUnique('path', result.paths, s);
            if (!result.hitNode && domOwnerNode) result.hitNode = domOwnerNode;
          } else if (/\.[A-Za-z0-9]{1,12}(?:#L?\d+.*|:\d+.*)?$/.test(s)) {
            pushUnique('rel', result.relPaths, s);
            if (!result.hitNode && domOwnerNode) result.hitNode = domOwnerNode;
          }
          continue;
        }
        // 对于非正文字段且显式就是 Windows 盘符绝对路径的值也予识别（需像文件路径）
        if (
          isWindowsAbsolutePath(s) &&
          (kl.includes('file') || kl.includes('path') || kl.includes('artifact'))
        ) {
          pushUnique('path', result.paths, s);
          if (!result.hitNode && domOwnerNode) result.hitNode = domOwnerNode;
        }
      } else if (Array.isArray(v) && depth < 2 && (WORKING_DIR_KEYS.has(kl) || kl.includes('workspace'))) {
        for (let j = 0; j < v.length && j < 10; j++) {
          if (typeof v[j] === 'string') {
            pushUnique('work', result.workingDirs, v[j]);
          }
        }
      } else if (v && typeof v === 'object' && depth < 3) {
        if (
          NESTED_OBJECT_KEYS.has(kl) ||
          kl.includes('file') ||
          kl.includes('artifact') ||
          kl.includes('workspace')
        ) {
          scanPropsObject(v, depth + 1, collectFiles, domOwnerNode);
        }
      }
    }
  }

  let cur = startEl;
  let domStep = 0;
  let crossedFileBoundary = false;

  while (cur && domStep < 18) {
    if (cur.nodeType === 1) {
      const isArtifact = isArtifactCardNode(cur);
      if (domStep > 0 && isBlockBoundaryNode(cur) && !isArtifact) {
        crossedFileBoundary = true;
      }

      const collectFilesHere = !crossedFileBoundary && domStep < 6;
      let ownKeys = [];
      try {
        ownKeys = Object.keys(cur);
      } catch (_) {
        ownKeys = [];
      }

      for (let i = 0; i < ownKeys.length; i++) {
        const ok = ownKeys[i];
        if (ok.startsWith('__reactProps$') || ok.startsWith('__reactEventHandlers$')) {
          if (result.matchedFiberKeys.length < 6) result.matchedFiberKeys.push(ok);
          scanPropsObject(cur[ok], 0, collectFilesHere, cur);
        } else if (ok.startsWith('__reactFiber$') || ok.startsWith('__reactInternalInstance$')) {
          if (result.matchedFiberKeys.length < 6) result.matchedFiberKeys.push(ok);
          let fiber = cur[ok];
          let fStep = 0;
          let fiberCollectFiles = collectFilesHere;
          while (fiber && fStep < 8) {
            // 若向上遍历 Fiber 跨到了块级 DOM 宿主节点，立刻停止收集文件字段
            if (
              fStep > 0 &&
              fiber.stateNode &&
              fiber.stateNode !== cur &&
              fiber.stateNode.nodeType === 1 &&
              isBlockBoundaryNode(fiber.stateNode) &&
              !isArtifactCardNode(fiber.stateNode)
            ) {
              fiberCollectFiles = false;
            }
            if (fiber.memoizedProps) {
              scanPropsObject(fiber.memoizedProps, 0, fiberCollectFiles, cur);
            }
            fiber = fiber.return;
            fStep++;
          }
        }
      }

      // 产物卡片扫描完自身后，外层只继续收集工作区目录，避免串台
      if (isArtifact) {
        crossedFileBoundary = true;
      }
    }
    cur = cur.parentElement || cur.parentNode || null;
    domStep++;
  }

  return result;
}

/**
 * 检查元素或其局部父节点（未跨越块边界）是否像一个文件芯片 / 文件链接 / 产物卡片。
 *
 * @param {object} startEl 起始节点
 * @returns {{ sourceType: 'link'|'artifact_card', node: object }|null}
 */
function findLocalTargetContainer(startEl) {
  let cur = startEl;
  let depth = 0;
  while (cur && depth < 6) {
    if (cur.nodeType === 1) {
      if (isArtifactCardNode(cur)) {
        return { sourceType: 'artifact_card', node: cur };
      }
      if (depth > 0 && isBlockBoundaryNode(cur)) {
        break;
      }
      const tag = String(cur.tagName || '').toUpperCase();
      const role = readAttr(cur, 'role').toLowerCase();
      const cls = readClassName(cur).toLowerCase();
      const testId = readAttr(cur, 'data-testid').toLowerCase();
      if (
        tag === 'A' ||
        role === 'link' ||
        cls.includes('file-link') ||
        testId.includes('file-link') ||
        hasAttr(cur, 'data-file-uri') ||
        hasAttr(cur, 'data-file-path')
      ) {
        return { sourceType: 'link', node: cur };
      }
    }
    cur = cur.parentElement || cur.parentNode || null;
    depth++;
  }
  return null;
}

/**
 * 统一的同步目标识别入口（Main World 与单测共用）：
 * 在浏览器事件回调中同步调用，确保能抢在宿主默认 `Copy` 菜单前决定「拦截」或「放行」。
 *
 * @param {object} element 被右键点击或快捷键聚焦的 DOM 元素
 * @returns {object|null} 命中返回描述符与线索，普通正文或排除区域返回 null（放行官方菜单）
 */
function extractSyncTargetWithFiber(element) {
  if (!element || isExcludedTarget(element)) {
    return null;
  }

  // 若在普通 <code> 内（非 <pre>），仅当它确实带有显式文件属性或局部 React 文件 URI/路径才放行进入菜单，
  // 从而既放行普通代码行内字面量（如 `.exe` / `.cmd`），也能识别包在 `<code>` 里的文件链接。
  const inlineCodeAncestor = findAncestor(element, 4, (node) => {
    const tag = String(node.tagName || '').toUpperCase();
    return tag === 'CODE';
  });

  const explicit = extractExplicitFileAttributes(element);
  const fiberInfo = extractFromReactFiber(element);
  const container = findLocalTargetContainer(element);

  // 显式排除明确标注无本地副本的产物卡片
  if (container && container.sourceType === 'artifact_card') {
    if (readAttr(container.node, 'data-has-local-file') === 'false') {
      return null;
    }
  }

  const rawUri = explicit.rawUri || fiberInfo.uris[0] || '';
  const rawPath = explicit.rawPath || fiberInfo.paths[0] || fiberInfo.relPaths[0] || '';
  const targetElement = (container && container.node) || fiberInfo.hitNode || element;
  const sourceType = (container && container.sourceType) || 'link';
  const displayText = readText(targetElement);

  const hasConcreteLocalRef = Boolean(
    (rawUri && /^file:\/\//i.test(rawUri)) ||
    (rawPath && isWindowsAbsolutePath(rawPath))
  );

  // 如果是普通行内 <code> 标签且没有明确本地文件 URI/绝对路径，则放行原生菜单
  if (inlineCodeAncestor && !hasConcreteLocalRef) {
    return null;
  }

  const hasRelativeWithDirs = Boolean(
    container &&
    isInChatOrArtifactSurface(targetElement) &&
    (rawUri || rawPath || /\.[A-Za-z0-9]{1,12}(?:#L?\d+.*|:\d+.*)?$/.test(displayText)) &&
    (fiberInfo.workingDirs.length > 0 || fiberInfo.artifactDirs.length > 0)
  );

  // 未提取到具体文件线索（普通文本段落），必须放行宿主 Copy 菜单
  if (!hasConcreteLocalRef && !hasRelativeWithDirs) {
    return null;
  }

  return {
    sourceType,
    targetElement,
    rawUri,
    rawPath,
    displayText,
    line: fiberInfo.line || null,
    column: fiberInfo.column || null,
    workingDirs: fiberInfo.workingDirs,
    artifactDirs: fiberInfo.artifactDirs,
    needsMainWorldProbe: false,
    debugInfo: {
      tagName: String(element.tagName || ''),
      matchedBy: hasConcreteLocalRef ? (explicit.rawUri || explicit.rawPath ? 'dom-attr' : 'react-fiber') : 'relative-with-cwd',
      rawUri,
      rawPath,
      line: fiberInfo.line || null,
      column: fiberInfo.column || null,
      workingDirs: fiberInfo.workingDirs,
      matchedFiberKeys: fiberInfo.matchedFiberKeys,
    },
  };
}

/**
 * 兼容旧接口：同步提取基础描述符（供既有单测及无 Main World 环境兜底使用）。
 *
 * @param {object} element 目标 DOM 元素
 * @returns {object|null}
 */
function extractTargetDescriptor(element) {
  if (!element || isExcludedTarget(element)) {
    return null;
  }

  const syncHit = extractSyncTargetWithFiber(element);
  if (syncHit) {
    return syncHit;
  }

  const inlineCodeAncestor = findAncestor(element, 4, (node) => String(node.tagName || '').toUpperCase() === 'CODE');
  if (inlineCodeAncestor) {
    return null;
  }

  const container = findLocalTargetContainer(element);
  if (!container) {
    return null;
  }

  if (container.sourceType === 'artifact_card' && readAttr(container.node, 'data-has-local-file') === 'false') {
    return null;
  }

  const { rawUri, rawPath } = extractExplicitFileAttributes(container.node);
  const href = readAttr(container.node, 'href');
  if (href && isNonLocalProtocol(href)) {
    return null;
  }

  const inSurface = isInChatOrArtifactSurface(container.node);
  const hasDirectRef = Boolean(rawUri || rawPath);
  if (!hasDirectRef && !inSurface) {
    return null;
  }

  const displayText = readText(container.node);
  const looksLikeFileName = /\.[A-Za-z0-9]{1,12}(?:#L?\d+.*|:\d+.*)?$/.test(displayText);
  if (container.sourceType === 'link' && !hasDirectRef && !href && !looksLikeFileName) {
    return null;
  }

  return {
    sourceType: container.sourceType,
    targetElement: container.node,
    rawUri: rawUri || (href && !isNonLocalProtocol(href) ? href : ''),
    rawPath,
    displayText,
    needsMainWorldProbe: !rawUri && !isWindowsAbsolutePath(rawPath),
  };
}

module.exports = {
  findAncestor,
  isArtifactCardNode,
  isBlockBoundaryNode,
  isExcludedTarget,
  isInChatOrArtifactSurface,
  extractFromReactFiber,
  extractSyncTargetWithFiber,
  extractTargetDescriptor,
};
