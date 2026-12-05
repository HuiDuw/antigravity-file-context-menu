'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  EXECUTABLE_EXTENSIONS,
  TEXT_SCRIPT_EXTENSIONS,
  TEXT_COPY_EXTENSIONS,
  IMAGE_COPY_EXTENSIONS,
  MAX_COPY_TEXT_BYTES,
  MAX_COPY_IMAGE_BYTES,
  NON_LOCAL_PROTOCOLS,
} = require('../constants');

/**
 * 判断输入字符串是否属于非本地协议（网页、邮件、内部定制链接等）。
 *
 * @param {string} value 原始链接或文本
 * @returns {boolean}
 */
function isNonLocalProtocol(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return false;
  return NON_LOCAL_PROTOCOLS.some((proto) => trimmed.startsWith(proto));
}

/**
 * 剥离文件引用末尾的行号/列号锚点（如 #L10、#L10-L20、#L10C2-L20C5、:12、:12:4）。
 * 注意：仅剥离明确的行号/列号模式，避免误伤目录或文件名中的 `#`（如 `需求#1/总结.md`）。
 *
 * @param {string} rawTarget 原始路径或 URI 字符串
 * @returns {{ clean: string, hadLineAnchor: boolean, lineInfo: string|null }}
 */
function stripLineColAnchor(rawTarget) {
  const input = String(rawTarget || '').trim();
  if (!input) {
    return { clean: '', hadLineAnchor: false, lineInfo: null };
  }

  const hashLineMatch = input.match(/#(L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/i);
  if (hashLineMatch) {
    return {
      clean: input.slice(0, hashLineMatch.index),
      hadLineAnchor: true,
      lineInfo: hashLineMatch[1],
    };
  }

  const hashNumMatch = input.match(/#(\d+(?:-\d+)?)$/);
  if (hashNumMatch && /\.[A-Za-z0-9]{1,12}$/.test(input.slice(0, hashNumMatch.index))) {
    return {
      clean: input.slice(0, hashNumMatch.index),
      hadLineAnchor: true,
      lineInfo: hashNumMatch[1],
    };
  }

  const colonLineMatch = input.match(/:(\d+(?::\d+)?)$/);
  if (colonLineMatch && colonLineMatch.index > 2) {
    return {
      clean: input.slice(0, colonLineMatch.index),
      hadLineAnchor: true,
      lineInfo: colonLineMatch[1],
    };
  }

  return { clean: input, hadLineAnchor: false, lineInfo: null };
}

/**
 * 将 stripLineColAnchor 提取出的 lineInfo 解析为纯数字起止行号与列号。
 *
 * @param {string|null} lineInfo 例如 "L10"、"L10-L20"、"L10C3-L20C5"、"12"、"12:4"
 * @returns {{ line: number|null, column: number|null }}
 */
function parseLineColInfo(lineInfo) {
  if (!lineInfo || typeof lineInfo !== 'string') {
    return { line: null, column: null };
  }
  const s = lineInfo.trim();
  const lMatch = s.match(/^L?(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i);
  if (lMatch) {
    return {
      line: Number(lMatch[1]) > 0 ? Number(lMatch[1]) : null,
      column: lMatch[2] && Number(lMatch[2]) > 0 ? Number(lMatch[2]) : null,
    };
  }
  const colonMatch = s.match(/^(\d+)(?::(\d+))?$/);
  if (colonMatch) {
    return {
      line: Number(colonMatch[1]) > 0 ? Number(colonMatch[1]) : null,
      column: colonMatch[2] && Number(colonMatch[2]) > 0 ? Number(colonMatch[2]) : null,
    };
  }
  return { line: null, column: null };
}

/**
 * 从界面展示文本中兜底提取括号或冒号形式的行号/列号（例如 `installer.js (L123-L160)`、`app.ts (Line 42)`）。
 *
 * @param {string} displayText 展示文本
 * @returns {{ line: number|null, column: number|null }}
 */
function extractLineColFromDisplayText(displayText) {
  if (!displayText || typeof displayText !== 'string') {
    return { line: null, column: null };
  }
  const s = displayText.trim();
  const parenMatch = s.match(/[(（]\s*(?:L|Line\s*)(\d+)(?:C(\d+))?(?:\s*[-–~]\s*L?\d+(?:C\d+)?)?\s*[)）]/i);
  if (parenMatch && Number(parenMatch[1]) > 0) {
    return {
      line: Number(parenMatch[1]),
      column: parenMatch[2] && Number(parenMatch[2]) > 0 ? Number(parenMatch[2]) : null,
    };
  }
  const endColonMatch = s.match(/:(\d+)(?::(\d+))?$/);
  if (endColonMatch && Number(endColonMatch[1]) > 0) {
    return {
      line: Number(endColonMatch[1]),
      column: endColonMatch[2] && Number(endColonMatch[2]) > 0 ? Number(endColonMatch[2]) : null,
    };
  }
  return { line: null, column: null };
}

/**
 * 安全解码 URL 编码片段；若包含非法 % 序列则回退原样，避免抛出 URIError。
 *
 * @param {string} text 待解码字符串
 * @returns {string}
 */
function safeDecodeURIComponent(text) {
  try {
    return decodeURIComponent(text);
  } catch (_) {
    return text;
  }
}

/**
 * 将 file:// URI（含中文、空格、%23、盘符、UNC 路径）转换为 Windows 本地路径。
 *
 * @param {string} uriStr file:// 开头的字符串
 * @returns {string|null} 本地文件路径，非 file:// 协议返回 null
 */
function fileUriToLocalPath(uriStr) {
  if (typeof uriStr !== 'string') return null;
  const trimmed = uriStr.trim();
  if (!/^file:\/\//i.test(trimmed)) {
    return null;
  }

  let rest = trimmed.slice('file://'.length);
  if (/^localhost\//i.test(rest)) {
    rest = rest.slice('localhost'.length);
  }

  if (rest.startsWith('/')) {
    const decoded = safeDecodeURIComponent(rest);
    if (/^\/[A-Za-z]:[\\/]/.test(decoded) || /^\/[A-Za-z]:$/.test(decoded)) {
      return path.win32.normalize(decoded.slice(1).replace(/\//g, '\\'));
    }
    return decoded;
  }

  const decodedRest = safeDecodeURIComponent(rest);
  if (/^[A-Za-z]:[\\/]/.test(decodedRest)) {
    return path.win32.normalize(decodedRest.replace(/\//g, '\\'));
  }

  const slashIdx = decodedRest.indexOf('/');
  if (slashIdx > 0) {
    return path.win32.normalize(`\\\\${decodedRest.replace(/\//g, '\\')}`);
  }

  return null;
}

/**
 * 判断字符串是否像 Windows 绝对路径（盘符路径或 UNC 路径）。
 *
 * @param {string} value 待检测字符串
 * @returns {boolean}
 */
function isWindowsAbsolutePath(value) {
  if (typeof value !== 'string') return false;
  const s = value.trim();
  return /^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\]+\\[^\\]+/.test(s);
}

/**
 * 规范化本地路径，保留 Windows 盘符与 UNC 格式。
 *
 * @param {string} targetPath 路径字符串
 * @returns {string}
 */
function normalizeLocalPath(targetPath) {
  const s = String(targetPath || '').trim();
  if (!s) return '';
  if (isWindowsAbsolutePath(s)) {
    return path.win32.normalize(s.replace(/\//g, '\\'));
  }
  return path.normalize(s);
}

/**
 * 校验文件扩展名是否属于默认禁止直接打开的可执行/脚本/快捷方式类型。
 *
 * @param {string} filePath 文件路径
 * @param {string[]|Set<string>} [extraBlockedExts] 额外黑名单扩展名
 * @returns {boolean}
 */
function isExecutablePath(filePath, extraBlockedExts) {
  if (!filePath || typeof filePath !== 'string') return false;
  const ext = path.win32.extname(filePath.trim()).toLowerCase();
  if (!ext) return false;
  if (EXECUTABLE_EXTENSIONS.has(ext)) {
    return true;
  }
  if (extraBlockedExts) {
    for (const item of extraBlockedExts) {
      if (String(item).toLowerCase() === ext) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 判断文件是否为文本类脚本（禁止直接执行，但允许编辑器查看源码与复制内容）。
 *
 * @param {string} filePath 文件路径
 * @returns {boolean}
 */
function isTextScriptPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const ext = path.win32.extname(filePath.trim()).toLowerCase();
  return Boolean(ext && TEXT_SCRIPT_EXTENSIONS.has(ext));
}

/**
 * 判断文件支持哪种类型的「复制文件内容」操作。
 *
 * @param {string} filePath 本地文件路径
 * @param {number} fileSize 文件字节大小
 * @param {object} [fsOps] 可选文件系统适配器（含 openSync/readSync/closeSync）
 * @returns {'text'|'image'|'too_large'|'unsupported'}
 */
function detectCopyContentKind(filePath, fileSize, fsOps) {
  if (!filePath || typeof filePath !== 'string') return 'unsupported';
  const baseName = path.win32.basename(filePath.trim()).toLowerCase();
  const ext = path.win32.extname(baseName).toLowerCase();

  if (IMAGE_COPY_EXTENSIONS.has(ext)) {
    return fileSize <= MAX_COPY_IMAGE_BYTES ? 'image' : 'too_large';
  }

  if (TEXT_COPY_EXTENSIONS.has(ext) || TEXT_COPY_EXTENSIONS.has(baseName)) {
    return fileSize <= MAX_COPY_TEXT_BYTES ? 'text' : 'too_large';
  }

  // 对常见二进制文档明确排除，避免无效读取探测
  if (['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf', '.zip', '.7z', '.rar', '.gz', '.exe', '.dll', '.msi', '.bin', '.asar'].includes(ext)) {
    return 'unsupported';
  }

  // 未知扩展名尝试读取前 4 KiB 探测空字节
  if (fileSize <= MAX_COPY_TEXT_BYTES && fsOps && typeof fsOps.openSync === 'function') {
    let fd = null;
    try {
      fd = fsOps.openSync(filePath, 'r');
      const probeLen = Math.min(4096, Math.max(0, Number(fileSize || 0)));
      if (probeLen === 0) return 'text';
      const buf = Buffer.alloc(probeLen);
      const bytesRead = fsOps.readSync(fd, buf, 0, probeLen, 0);
      for (let i = 0; i < bytesRead; i++) {
        if (buf[i] === 0) return 'unsupported';
      }
      return 'text';
    } catch (_) {
      return 'unsupported';
    } finally {
      if (fd !== null && typeof fsOps.closeSync === 'function') {
        try { fsOps.closeSync(fd); } catch (_) {}
      }
    }
  }

  return 'unsupported';
}

/**
 * 将本地路径安全转换为 file:// URI 字符串。
 *
 * @param {string} localPath 本地绝对路径
 * @returns {string}
 */
function toSafeFileUri(localPath) {
  try {
    return pathToFileURL(localPath).href;
  } catch (_) {
    const normalized = String(localPath).replace(/\\/g, '/').replace(/#/g, '%23');
    return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
  }
}

/**
 * 生成供文件系统探针使用的默认 fsOps（支持测试时注入 stub）。
 *
 * @param {object} [customFs] 自定义 fs 实现
 * @returns {object}
 */
function createFsOps(customFs) {
  const base = customFs || fs;
  return {
    statSync: base.statSync.bind(base),
    accessSync: base.accessSync.bind(base),
    openSync: typeof base.openSync === 'function' ? base.openSync.bind(base) : null,
    readSync: typeof base.readSync === 'function' ? base.readSync.bind(base) : null,
    closeSync: typeof base.closeSync === 'function' ? base.closeSync.bind(base) : null,
    constants: base.constants || fs.constants,
  };
}

/**
 * 检查单个绝对路径在磁盘上的存在性、可读状态与体积。
 *
 * @param {string} candidatePath 候选绝对路径
 * @param {object} fsOps 文件系统适配器
 * @param {'zh'|'en'} [locale='zh'] 提示语言
 * @returns {{ state: 'ok'|'missing'|'no_access', isDirectory?: boolean, fileSize?: number, reason?: string, code?: string }}
 */
function inspectDiskPath(candidatePath, fsOps, locale = 'zh') {
  const isEn = locale === 'en';
  try {
    const st = fsOps.statSync(candidatePath);
    const isDir = typeof st.isDirectory === 'function' ? st.isDirectory() : false;
    const fileSize = Number(st.size || 0);
    try {
      fsOps.accessSync(candidatePath, fsOps.constants.R_OK);
    } catch (accessErr) {
      const code = accessErr && accessErr.code ? accessErr.code : 'EACCES';
      return {
        state: 'no_access',
        isDirectory: isDir,
        fileSize,
        code,
        reason: isEn ? `Permission denied (${code})` : `无权访问文件（${code}）`,
      };
    }
    return { state: 'ok', isDirectory: isDir, fileSize };
  } catch (err) {
    const code = err && err.code ? err.code : 'UNKNOWN';
    if (code === 'EACCES' || code === 'EPERM') {
      return {
        state: 'no_access',
        code,
        reason: isEn ? `Permission denied (${code})` : `无权访问文件（${code}）`,
      };
    }
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return {
        state: 'missing',
        code,
        reason: isEn ? 'File does not exist or has been moved/deleted' : '文件不存在或已被移动/删除',
      };
    }
    return {
      state: 'missing',
      code,
      reason: isEn ? `Cannot read file status (${code})` : `无法读取文件状态（${code}）`,
    };
  }
}

/**
 * 将单个原始引用串拆解为按优先级排列的本地路径候选及其携带的行号/列号信息。
 *
 * @param {string} rawValue 原始 URI 或路径
 * @returns {Array<{ path: string, line: number|null, column: number|null }>}
 */
function parseDirectLocalCandidates(rawValue) {
  if (typeof rawValue !== 'string' || !rawValue.trim()) return [];
  if (isNonLocalProtocol(rawValue)) return [];

  const stripped = stripLineColAnchor(rawValue);
  const parsedLineCol = parseLineColInfo(stripped.lineInfo);
  const candidates = [];

  const pushUnique = (val, line, column) => {
    if (val && !candidates.some((c) => c.path === val)) {
      candidates.push({ path: val, line, column });
    }
  };

  const tryConvert = (str) => {
    if (/^file:\/\//i.test(str)) {
      return fileUriToLocalPath(str);
    }
    if (isWindowsAbsolutePath(str)) {
      return normalizeLocalPath(str);
    }
    return null;
  };

  pushUnique(tryConvert(stripped.clean), parsedLineCol.line, parsedLineCol.column);
  if (stripped.hadLineAnchor) {
    // 若靠保留原串才匹配到文件（极少数路径自身末尾恰似锚点），则不传递误剥离的行号
    pushUnique(tryConvert(rawValue.trim()), null, null);
  }

  return candidates;
}

/**
 * 构造成功命中的文件描述信息。
 */
function buildResolvedFileEntry(candidate, check, input, fsOps, lineCol = {}, locale = 'zh') {
  const execFlag = !check.isDirectory && isExecutablePath(candidate, input.extraBlockedExts);
  const textScriptFlag = !check.isDirectory && isTextScriptPath(candidate);
  const fileSize = Number(check.fileSize || 0);
  const copyContentKind = check.isDirectory
    ? 'unsupported'
    : (execFlag && !textScriptFlag)
      ? 'unsupported'
      : detectCopyContentKind(candidate, fileSize, fsOps);

  return {
    filePath: candidate,
    fileUri: toSafeFileUri(candidate),
    displayName: path.win32.basename(candidate) || (locale === 'en' ? 'Unknown file' : '未知文件'),
    fileSize,
    line: lineCol.line || null,
    column: lineCol.column || null,
    isDirectory: check.isDirectory,
    isExecutable: execFlag,
    isTextScript: textScriptFlag,
    canPreview: !check.isDirectory && !(execFlag && !textScriptFlag),
    canOpen: !execFlag && !check.isDirectory,
    canReveal: true,
    copyContentKind,
  };
}

/**
 * 解析客户端右键/键盘触发时的文件目标，输出唯一命中、歧义提示或错误原因。
 *
 * @param {object} payload 来自渲染层的目标线索
 * @param {object} [customFs] 可选文件系统 mock（测试专用）
 * @returns {object} 解析结果
 */
function resolveTargetCandidate(payload, customFs) {
  const input = payload || {};
  const locale = input.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const fsOps = createFsOps(customFs);
  const displayNameHint =
    (typeof input.displayText === 'string' && input.displayText.trim()) ||
    (typeof input.rawPath === 'string' && path.win32.basename(stripLineColAnchor(input.rawPath).clean)) ||
    (typeof input.rawUri === 'string' && path.win32.basename(stripLineColAnchor(input.rawUri).clean)) ||
    (isEn ? 'Unknown file' : '未知文件');

  const primaryStrings = [input.rawUri, input.rawPath].filter((v) => typeof v === 'string' && v.trim());
  for (const s of primaryStrings) {
    if (isNonLocalProtocol(s)) {
      return { status: 'not_local', reason: isEn ? 'Non-local file protocol' : '非本地文件协议' };
    }
  }

  const directCandidates = [];
  for (const raw of [input.rawUri, input.rawPath, input.displayText]) {
    const parsedList = parseDirectLocalCandidates(raw);
    for (const item of parsedList) {
      const existing = directCandidates.find((c) => c.path === item.path);
      if (!existing) {
        directCandidates.push(item);
      } else if (!existing.line && item.line) {
        existing.line = item.line;
        existing.column = item.column;
      }
    }
  }

  const fallbackLineCol = {
    line: (Number(input.line) > 0 ? Number(input.line) : null) || extractLineColFromDisplayText(input.displayText).line,
    column: (Number(input.column) > 0 ? Number(input.column) : null) || extractLineColFromDisplayText(input.displayText).column,
  };

  if (directCandidates.length > 0) {
    let firstFailure = null;
    for (const cand of directCandidates) {
      const check = inspectDiskPath(cand.path, fsOps, locale);
      if (check.state === 'ok') {
        const mergedLineCol = {
          line: cand.line || fallbackLineCol.line,
          column: cand.line ? cand.column : fallbackLineCol.column,
        };
        return {
          status: 'ok',
          ...buildResolvedFileEntry(cand.path, check, input, fsOps, mergedLineCol, locale),
          sourceType: input.sourceType || 'link',
        };
      }
      if (!firstFailure) {
        firstFailure = { candidate: cand.path, check };
      }
    }

    const failed = firstFailure;
    return {
      status: failed.check.state,
      filePath: failed.candidate,
      displayName: path.win32.basename(failed.candidate) || displayNameHint,
      reason: failed.check.reason,
      code: failed.check.code,
    };
  }

  const relSource = [input.rawPath, input.rawUri, input.displayText].find(
    (v) => typeof v === 'string' && v.trim() && !isNonLocalProtocol(v)
  );
  if (!relSource) {
    return { status: 'not_local', reason: isEn ? 'No valid file path clues found' : '未检测到有效文件路径线索' };
  }

  const strippedObj = stripLineColAnchor(relSource);
  const relLineCol = parseLineColInfo(strippedObj.lineInfo);
  const strippedRel = strippedObj.clean.replace(/^file:\/\//i, '');
  const cleanRel = safeDecodeURIComponent(strippedRel).replace(/^\.[\\/]/, '');
  if (!cleanRel) {
    return { status: 'not_local', reason: isEn ? 'Empty path' : '空路径' };
  }

  const baseDirs = [];
  for (const dir of [...(input.workingDirs || []), ...(input.artifactDirs || [])]) {
    if (typeof dir === 'string' && dir.trim()) {
      const normDir = normalizeLocalPath(dir);
      if (normDir && !baseDirs.includes(normDir)) {
        baseDirs.push(normDir);
      }
    }
  }

  if (baseDirs.length === 0) {
    return {
      status: 'missing',
      filePath: cleanRel,
      displayName: path.win32.basename(cleanRel) || displayNameHint,
      reason: isEn ? 'Could not determine working directory for relative path' : '无法确定该相对路径所属的工作目录',
      code: 'NO_CWD',
    };
  }

  const candidatePaths = [];
  for (const dir of baseDirs) {
    const joined = isWindowsAbsolutePath(dir)
      ? path.win32.resolve(dir, cleanRel)
      : path.resolve(dir, cleanRel);
    if (!candidatePaths.includes(joined)) {
      candidatePaths.push(joined);
    }
  }

  const existingHits = [];
  let firstError = null;

  for (const candidate of candidatePaths) {
    const check = inspectDiskPath(candidate, fsOps, locale);
    if (check.state === 'ok') {
      const mergedRelLineCol = {
        line: relLineCol.line || fallbackLineCol.line,
        column: relLineCol.line ? relLineCol.column : fallbackLineCol.column,
      };
      existingHits.push(buildResolvedFileEntry(candidate, check, input, fsOps, mergedRelLineCol, locale));
    } else if (!firstError || check.state === 'no_access') {
      firstError = { candidate, check };
    }
  }

  if (existingHits.length === 1) {
    return {
      status: 'ok',
      ...existingHits[0],
      sourceType: input.sourceType || 'link',
    };
  }

  if (existingHits.length > 1) {
    return {
      status: 'ambiguous',
      displayName: path.win32.basename(cleanRel) || displayNameHint,
      candidates: existingHits,
    };
  }

  const failed = firstError || {
    candidate: candidatePaths[0],
    check: {
      state: 'missing',
      reason: isEn ? 'File does not exist or has been moved/deleted' : '文件不存在或已被移动/删除',
      code: 'ENOENT',
    },
  };
  return {
    status: failed.check.state,
    filePath: failed.candidate,
    displayName: path.win32.basename(failed.candidate) || displayNameHint,
    reason: failed.check.reason,
    code: failed.check.code,
  };
}

module.exports = {
  isNonLocalProtocol,
  stripLineColAnchor,
  parseLineColInfo,
  extractLineColFromDisplayText,
  fileUriToLocalPath,
  isWindowsAbsolutePath,
  normalizeLocalPath,
  isExecutablePath,
  isTextScriptPath,
  detectCopyContentKind,
  toSafeFileUri,
  inspectDiskPath,
  resolveTargetCandidate,
};
