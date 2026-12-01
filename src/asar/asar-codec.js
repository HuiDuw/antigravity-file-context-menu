'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_BLOCK_SIZE = 4 * 1024 * 1024;

/**
 * 读取并解析 Electron ASAR 文件头。
 * ASAR 前 16 字节由外层 Chromium Pickle 与内层字符串长度构成：
 * - [0..3]: 外层 UInt32 数据区长度（固定为 4）
 * - [4..7]: Header Pickle 总字节数
 * - [8..11]: String Pickle 负载长度
 * - [12..15]: Header JSON 字符串 UTF-8 字节长度
 *
 * @param {string} asarPath ASAR 文件路径
 * @returns {{ header: object, dataOffset: number, headerPickleSize: number, headerJsonLength: number }}
 */
function readAsarHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size < 16) {
      throw new Error(`无效的 ASAR 文件（体积过小）: ${asarPath}`);
    }

    const sizeBuf = Buffer.alloc(16);
    fs.readSync(fd, sizeBuf, 0, 16, 0);

    const outerSize = sizeBuf.readUInt32LE(0);
    const headerPickleSize = sizeBuf.readUInt32LE(4);
    const headerJsonLength = sizeBuf.readUInt32LE(12);

    if (outerSize !== 4 || headerJsonLength <= 0 || 16 + headerJsonLength > stat.size) {
      throw new Error(`ASAR 文件头格式异常: ${asarPath}`);
    }

    const headerBuf = Buffer.alloc(headerJsonLength);
    fs.readSync(fd, headerBuf, 0, headerJsonLength, 16);
    const header = JSON.parse(headerBuf.toString('utf8'));
    const dataOffset = 8 + headerPickleSize;

    if (dataOffset > stat.size) {
      throw new Error(`ASAR 数据区偏移越界: ${asarPath}`);
    }

    return {
      header,
      dataOffset,
      headerPickleSize,
      headerJsonLength,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 在 ASAR header 树中查找指定 POSIX 相对路径对应的节点。
 *
 * @param {object} header 解析后的 ASAR header 对象
 * @param {string} relPath POSIX 风格相对路径（如 dist/preload.js）
 * @returns {object|null}
 */
function findHeaderEntry(header, relPath) {
  const parts = String(relPath).replace(/^\/+/, '').split('/').filter(Boolean);
  let current = header;
  for (const part of parts) {
    if (!current || !current.files || !Object.prototype.hasOwnProperty.call(current.files, part)) {
      return null;
    }
    current = current.files[part];
  }
  return current;
}

/**
 * 遍历 ASAR header 中所有普通文件条目。
 *
 * @param {string} asarPath ASAR 文件路径
 * @returns {Array<{ path: string, size: number, offset: number, unpacked: boolean, integrity?: object }>}
 */
function listAsarFiles(asarPath) {
  const { header } = readAsarHeader(asarPath);
  const result = [];

  function walk(node, prefix) {
    if (!node || !node.files) {
      return;
    }
    for (const [name, child] of Object.entries(node.files)) {
      const fullPath = prefix ? `${prefix}/${name}` : name;
      if (child.files) {
        walk(child, fullPath);
      } else if (!child.link) {
        result.push({
          path: fullPath,
          size: Number(child.size || 0),
          offset: child.unpacked ? 0 : Number(child.offset || 0),
          unpacked: Boolean(child.unpacked),
          integrity: child.integrity || undefined,
        });
      }
    }
  }

  walk(header, '');
  return result;
}

/**
 * 从 ASAR 包内读取单个文件内容。
 *
 * @param {string} asarPath ASAR 文件路径
 * @param {string} relPath 包内 POSIX 相对路径
 * @param {BufferEncoding|null} [encoding='utf8'] 编码；传 null 返回原始 Buffer
 * @returns {string|Buffer}
 */
function readAsarFile(asarPath, relPath, encoding = 'utf8') {
  const { header, dataOffset } = readAsarHeader(asarPath);
  const entry = findHeaderEntry(header, relPath);
  if (!entry || entry.files) {
    throw new Error(`ASAR 中不存在文件: ${relPath}`);
  }
  if (entry.unpacked) {
    const unpackedPath = path.join(`${asarPath}.unpacked`, ...relPath.split('/'));
    const buf = fs.readFileSync(unpackedPath);
    return encoding ? buf.toString(encoding) : buf;
  }

  const size = Number(entry.size || 0);
  const offset = Number(entry.offset || 0);
  const buf = Buffer.alloc(size);

  if (size > 0) {
    const fd = fs.openSync(asarPath, 'r');
    try {
      fs.readSync(fd, buf, 0, size, dataOffset + offset);
    } finally {
      fs.closeSync(fd);
    }
  }

  return encoding ? buf.toString(encoding) : buf;
}

/**
 * 计算与 Electron ASAR 规范一致的 SHA256 分块完整性对象。
 *
 * @param {Buffer} buffer 文件内容缓冲区
 * @param {number} [blockSize=4194304] 分块大小，默认 4 MiB
 * @returns {{ algorithm: string, hash: string, blockSize: number, blocks: string[] }}
 */
function computeIntegrity(buffer, blockSize = DEFAULT_BLOCK_SIZE) {
  const fullHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const blocks = [];

  if (buffer.length === 0) {
    blocks.push(crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex'));
  } else {
    for (let pos = 0; pos < buffer.length; pos += blockSize) {
      const end = Math.min(pos + blockSize, buffer.length);
      blocks.push(crypto.createHash('sha256').update(buffer.subarray(pos, end)).digest('hex'));
    }
  }

  return {
    algorithm: 'SHA256',
    hash: fullHash,
    blockSize,
    blocks,
  };
}

/**
 * 将 header JSON 编码为符合 Chromium Pickle 4 字节对齐规则的 16 字节前缀与对齐后 header Buffer。
 *
 * @param {object} header ASAR header 对象
 * @returns {Buffer} 完整的 ASAR 头部 Buffer（可直接写入文件开头）
 */
function serializeAsarHeader(header) {
  const jsonBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const jsonLen = jsonBuf.length;
  // Chromium Pickle 要求字符串末尾按 4 字节对齐
  const alignedJsonLen = (jsonLen + 3) & ~3;
  const paddingLen = alignedJsonLen - jsonLen;

  const stringPicklePayloadSize = 4 + alignedJsonLen;
  const headerPickleTotalSize = 4 + stringPicklePayloadSize;

  const out = Buffer.alloc(8 + headerPickleTotalSize);
  out.writeUInt32LE(4, 0);
  out.writeUInt32LE(headerPickleTotalSize, 4);
  out.writeUInt32LE(stringPicklePayloadSize, 8);
  out.writeUInt32LE(jsonLen, 12);
  jsonBuf.copy(out, 16);

  if (paddingLen > 0) {
    out.fill(0, 16 + jsonLen, 16 + alignedJsonLen);
  }

  return out;
}

/**
 * 检查 header 树中是否存在任意文件带有 integrity 字段。
 *
 * @param {object} node header 节点
 * @returns {boolean}
 */
function hasAnyIntegrity(node) {
  if (!node || !node.files) {
    return false;
  }
  for (const child of Object.values(node.files)) {
    if (child.files) {
      if (hasAnyIntegrity(child)) return true;
    } else if (child.integrity) {
      return true;
    }
  }
  return false;
}

/**
 * 在不损坏其他文件及 unpacked 目录结构的前提下，原子替换 ASAR 中的指定文件。
 * 支持写入到新路径或就地原子覆盖（先写临时文件再 rename）。
 *
 * @param {string} asarPath 源 ASAR 文件路径
 * @param {Map<string, Buffer|string>|Record<string, Buffer|string>} replacements 替换映射（key 为 POSIX 相对路径）
 * @param {string} [outputPath=asarPath] 目标输出路径，默认覆盖源 ASAR
 * @returns {{ replaced: string[], totalFiles: number, headerSize: number }}
 */
function rewriteAsarFiles(asarPath, replacements, outputPath = asarPath) {
  const replaceMap = replacements instanceof Map
    ? new Map(replacements)
    : new Map(Object.entries(replacements || {}));

  const normalizedMap = new Map();
  for (const [k, v] of replaceMap.entries()) {
    const posixKey = String(k).replace(/\\/g, '/').replace(/^\/+/, '');
    normalizedMap.set(posixKey, Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8'));
  }

  const { header, dataOffset } = readAsarHeader(asarPath);
  const newHeader = JSON.parse(JSON.stringify(header));
  const shouldKeepIntegrity = hasAnyIntegrity(newHeader);

  // 验证所有待替换目标均存在于原 ASAR 且非目录/非 unpacked
  for (const relPath of normalizedMap.keys()) {
    const entry = findHeaderEntry(newHeader, relPath);
    if (!entry || entry.files) {
      throw new Error(`无法替换不存在的文件或目录: ${relPath}`);
    }
    if (entry.unpacked) {
      throw new Error(`暂不支持通过 ASAR 重打包直接替换 unpacked 文件: ${relPath}`);
    }
  }

  // 第一遍遍历：确定每个打包文件的原始读取区段或替换 Buffer，并计算新 offset
  const orderedDataChunks = [];
  let nextOffset = 0;

  function rebuildEntries(node, prefix) {
    if (!node || !node.files) {
      return;
    }
    for (const [name, child] of Object.entries(node.files)) {
      const fullPath = prefix ? `${prefix}/${name}` : name;
      if (child.files) {
        rebuildEntries(child, fullPath);
        continue;
      }
      if (child.link || child.unpacked) {
        continue;
      }

      if (normalizedMap.has(fullPath)) {
        const newBuf = normalizedMap.get(fullPath);
        const blockSize = (child.integrity && child.integrity.blockSize) || DEFAULT_BLOCK_SIZE;
        child.size = newBuf.length;
        child.offset = String(nextOffset);
        if (child.integrity || shouldKeepIntegrity) {
          child.integrity = computeIntegrity(newBuf, blockSize);
        }
        orderedDataChunks.push({ type: 'buffer', buffer: newBuf });
        nextOffset += newBuf.length;
      } else {
        const oldSize = Number(child.size || 0);
        const oldOffset = Number(child.offset || 0);
        child.offset = String(nextOffset);
        orderedDataChunks.push({ type: 'slice', oldOffset, size: oldSize });
        nextOffset += oldSize;
      }
    }
  }

  rebuildEntries(newHeader, '');

  const serializedHeader = serializeAsarHeader(newHeader);
  const targetDir = path.dirname(outputPath);
  fs.mkdirSync(targetDir, { recursive: true });
  const tempPath = path.join(
    targetDir,
    `${path.basename(outputPath)}.tmp-${process.pid}-${Date.now()}`
  );

  const srcFd = fs.openSync(asarPath, 'r');
  const dstFd = fs.openSync(tempPath, 'w');
  try {
    fs.writeSync(dstFd, serializedHeader, 0, serializedHeader.length);

    // 流式按块拷贝未改动文件，避免将整个数百 MB ASAR 全部读入内存
    const COPY_CHUNK_SIZE = 1024 * 1024;
    const copyBuf = Buffer.allocUnsafe(COPY_CHUNK_SIZE);

    for (const chunk of orderedDataChunks) {
      if (chunk.type === 'buffer') {
        if (chunk.buffer.length > 0) {
          fs.writeSync(dstFd, chunk.buffer, 0, chunk.buffer.length);
        }
      } else if (chunk.size > 0) {
        let remaining = chunk.size;
        let readPos = dataOffset + chunk.oldOffset;
        while (remaining > 0) {
          const toRead = Math.min(remaining, COPY_CHUNK_SIZE);
          const bytesRead = fs.readSync(srcFd, copyBuf, 0, toRead, readPos);
          if (bytesRead <= 0) {
            throw new Error(`读取原 ASAR 数据区失败（offset=${readPos}）`);
          }
          fs.writeSync(dstFd, copyBuf, 0, bytesRead);
          readPos += bytesRead;
          remaining -= bytesRead;
        }
      }
    }
  } catch (err) {
    try { fs.closeSync(dstFd); } catch (_) { /* ignore */ }
    try { fs.closeSync(srcFd); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(tempPath); } catch (_) { /* ignore */ }
    throw err;
  }

  fs.closeSync(srcFd);
  fs.closeSync(dstFd);

  // 原子替换目标文件（Windows 上若目标已存在需保证原子替换或先替换）
  fs.renameSync(tempPath, outputPath);

  return {
    replaced: Array.from(normalizedMap.keys()),
    totalFiles: orderedDataChunks.length,
    headerSize: serializedHeader.length,
  };
}

/**
 * 校验 ASAR 包中指定文件（或全部打包文件）的 SHA256 integrity 与文件尺寸。
 *
 * @param {string} asarPath ASAR 文件路径
 * @param {string[]} [onlyPaths] 可选，只校验指定路径列表
 * @returns {{ valid: boolean, checked: number, mismatches: Array<{ path: string, reason: string }> }}
 */
function verifyAsarIntegrity(asarPath, onlyPaths) {
  const files = listAsarFiles(asarPath);
  const filterSet = Array.isArray(onlyPaths) ? new Set(onlyPaths) : null;
  const mismatches = [];
  let checked = 0;

  for (const item of files) {
    if (item.unpacked) continue;
    if (filterSet && !filterSet.has(item.path)) continue;
    checked++;
    const buf = readAsarFile(asarPath, item.path, null);
    if (buf.length !== item.size) {
      mismatches.push({
        path: item.path,
        reason: `体积不匹配: expected=${item.size}, actual=${buf.length}`,
      });
      continue;
    }
    if (item.integrity && item.integrity.algorithm === 'SHA256') {
      const actual = computeIntegrity(buf, item.integrity.blockSize || DEFAULT_BLOCK_SIZE);
      if (actual.hash !== item.integrity.hash) {
        mismatches.push({
          path: item.path,
          reason: `SHA256 哈希不匹配: expected=${item.integrity.hash}, actual=${actual.hash}`,
        });
      } else if (JSON.stringify(actual.blocks) !== JSON.stringify(item.integrity.blocks)) {
        mismatches.push({
          path: item.path,
          reason: '分块哈希 blocks 不匹配',
        });
      }
    }
  }

  return {
    valid: mismatches.length === 0,
    checked,
    mismatches,
  };
}

module.exports = {
  DEFAULT_BLOCK_SIZE,
  readAsarHeader,
  findHeaderEntry,
  listAsarFiles,
  readAsarFile,
  computeIntegrity,
  serializeAsarHeader,
  rewriteAsarFiles,
  verifyAsarIntegrity,
};
