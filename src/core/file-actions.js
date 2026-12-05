'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  isNonLocalProtocol,
  isExecutablePath,
  isTextScriptPath,
  detectCopyContentKind,
  inspectDiskPath,
} = require('./path-resolver');
const { launchWithApplication } = require('./open-with');

const SUPPORTED_ACTIONS = new Set([
  'open',
  'open-with',
  'open-as',
  'save-as',
  'copy-path',
  'copy-content',
  'reveal',
]);

// 允许查看文本脚本源码的已知编辑器可执行文件名（防止被诱导用浏览器或宿主程序执行脚本）
const SAFE_EDITOR_BASENAMES = new Set([
  'code.exe',
  'code - insiders.exe',
  'cursor.exe',
  'windsurf.exe',
  'trae.exe',
  'sublime_text.exe',
  'typora.exe',
  'notepad++.exe',
  'notepad.exe',
]);

/**
 * Windows 下当文件没有关联默认应用时，调用系统「打开方式」对话框（不使用 shell 拼接，避免特殊字符注入）。
 *
 * @param {string} filePath 本地文件绝对路径
 * @returns {Promise<{ launched: boolean, error?: string }>}
 */
function defaultSpawnOpenAs(filePath) {
  return new Promise((resolve) => {
    try {
      const child = spawn('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', filePath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        shell: false,
      });
      child.once('error', (err) => {
        resolve({ launched: false, error: err ? err.message : '启动系统选择应用对话框失败' });
      });
      child.once('spawn', () => {
        child.unref();
        resolve({ launched: true });
      });
    } catch (err) {
      resolve({ launched: false, error: err ? err.message : '无法调用 OpenAs_RunDLL' });
    }
  });
}

/**
 * 判断 Electron shell.openPath 返回的错误字符串是否表示缺少默认应用关联。
 *
 * @param {string} errMsg shell.openPath 返回的错误信息
 * @returns {boolean}
 */
function isNoAssociationError(errMsg) {
  if (!errMsg || typeof errMsg !== 'string') return false;
  return /no application|not associated|association|1155|no program|failed to open/i.test(errMsg);
}

/**
 * 判断文件是否位于 Antigravity 内部隐藏目录（如 .gemini/antigravity/brain）或系统临时目录中。
 *
 * @param {string} filePath 本地文件绝对路径
 * @returns {boolean}
 */
function isInternalArtifactPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const norm = path.win32.normalize(filePath.trim()).toLowerCase();
  if (/[\\/]\.gemini[\\/]antigravity[\\/](brain|scratch|tmp)[\\/]/.test(norm)) {
    return true;
  }
  const tmpDir = path.win32.normalize(os.tmpdir()).toLowerCase();
  if (tmpDir && norm.startsWith(tmpDir + '\\')) {
    return true;
  }
  return false;
}

/**
 * 解析「另存为」对话框的智能默认路径：
 * 1. 若存在有效且仍存在的上次保存目录，优先落入该目录；
 * 2. 否则若源文件位于内部产物目录，依次回落到下载目录、桌面目录；
 * 3. 普通工作区文件保持源文件所在目录。
 *
 * @param {string} sourcePath 源文件路径
 * @param {object} [options] { lastSaveDir?, downloadsDir?, desktopDir? }
 * @param {object} [customFs] 文件系统适配器
 * @returns {string}
 */
function resolveSaveAsDefaultPath(sourcePath, options = {}, customFs = fs) {
  const fileName = path.win32.basename(sourcePath);
  const isValidDir = (dirPath) => {
    if (!dirPath || typeof dirPath !== 'string') return false;
    try {
      const st = customFs.statSync(dirPath);
      return typeof st.isDirectory === 'function' ? st.isDirectory() : false;
    } catch (_) {
      return false;
    }
  };

  if (isValidDir(options.lastSaveDir)) {
    return path.win32.join(options.lastSaveDir, fileName);
  }
  if (isInternalArtifactPath(sourcePath)) {
    if (isValidDir(options.downloadsDir)) {
      return path.win32.join(options.downloadsDir, fileName);
    }
    if (isValidDir(options.desktopDir)) {
      return path.win32.join(options.desktopDir, fileName);
    }
  }
  return sourcePath;
}

/**
 * 为系统「另存为」对话框构造按源文件扩展名优先的文件类型过滤器列表。
 *
 * @param {string} sourcePath 源文件路径
 * @param {'zh'|'en'} [locale='zh'] 语言
 * @returns {Array<{ name: string, extensions: string[] }>}
 */
function buildSaveAsFilters(sourcePath, locale = 'zh') {
  const isEn = locale === 'en';
  const extRaw = path.win32.extname(String(sourcePath || '').trim()).replace(/^\./, '').toLowerCase();
  const filters = [];
  if (extRaw && /^[a-z0-9]+$/i.test(extRaw)) {
    filters.push({
      name: isEn ? `${extRaw.toUpperCase()} File` : `${extRaw.toUpperCase()} 文件`,
      extensions: [extRaw],
    });
  }
  filters.push({
    name: isEn ? 'All Files' : '所有文件',
    extensions: ['*'],
  });
  return filters;
}

/**
 * 在主进程执行各类文件操作（对齐 Codex 菜单功能集合）。
 * 执行前强制进行存在性、权限与可执行文件二次安全校验，防止前端参数伪造。
 *
 * @param {object} request 操作请求 { action, filePath, locale?, appPath?, appKind?, appLabel?, extraBlockedExts? }
 * @param {object} deps 依赖注入 { fs?, shell, clipboard?, dialog?, nativeImage?, browserWindow?, spawnOpenAs?, spawnApp?, platform? }
 * @returns {Promise<object>}
 */
async function executeFileAction(request, deps) {
  const req = request || {};
  const locale = req.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const action = req.action;
  const rawPath = typeof req.filePath === 'string' ? req.filePath.trim() : '';
  const fileName = rawPath ? path.win32.basename(rawPath) : (isEn ? 'Unknown file' : '未知文件');
  const platform = (deps && deps.platform) || process.platform;

  if (!rawPath || isNonLocalProtocol(rawPath)) {
    return {
      ok: false,
      action,
      fileName,
      filePath: rawPath,
      code: 'INVALID_PATH',
      message: isEn ? 'Target is not a valid local file path' : '目标不是有效的本地文件路径',
      suggestReveal: false,
    };
  }

  if (!SUPPORTED_ACTIONS.has(action)) {
    return {
      ok: false,
      action,
      fileName,
      filePath: rawPath,
      code: 'UNSUPPORTED_ACTION',
      message: isEn ? `Unsupported action: ${String(action)}` : `不支持的操作类型: ${String(action)}`,
      suggestReveal: false,
    };
  }

  const fsAdapter = (deps && deps.fs) || fs;
  const disk = inspectDiskPath(rawPath, {
    statSync: fsAdapter.statSync.bind(fsAdapter),
    accessSync: fsAdapter.accessSync.bind(fsAdapter),
    openSync: typeof fsAdapter.openSync === 'function' ? fsAdapter.openSync.bind(fsAdapter) : null,
    readSync: typeof fsAdapter.readSync === 'function' ? fsAdapter.readSync.bind(fsAdapter) : null,
    closeSync: typeof fsAdapter.closeSync === 'function' ? fsAdapter.closeSync.bind(fsAdapter) : null,
    constants: fsAdapter.constants || fs.constants,
  }, locale);

  if (disk.state !== 'ok') {
    return {
      ok: false,
      action,
      fileName,
      filePath: rawPath,
      code: disk.state === 'no_access' ? 'NO_ACCESS' : 'FILE_MISSING',
      message: isEn ? `${fileName}: ${disk.reason}` : `${fileName}：${disk.reason}`,
      suggestReveal: false,
    };
  }

  const isExec = !disk.isDirectory && isExecutablePath(rawPath, req.extraBlockedExts);
  const isTextScript = !disk.isDirectory && isTextScriptPath(rawPath);

  // 1. 复制路径
  if (action === 'copy-path') {
    if (!deps || !deps.clipboard || typeof deps.clipboard.writeText !== 'function') {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'CLIPBOARD_UNAVAILABLE',
        message: isEn ? 'Clipboard service unavailable' : '剪贴板服务不可用',
        suggestReveal: true,
      };
    }
    deps.clipboard.writeText(rawPath);
    return {
      ok: true,
      action,
      fileName,
      filePath: rawPath,
      message: isEn ? `Copied path: ${fileName}` : `已复制路径：${fileName}`,
    };
  }

  // 2. 复制文件内容（文本 <= 5 MiB 复制 UTF-8 文本，图片 <= 20 MiB 复制位图）
  if (action === 'copy-content') {
    if (disk.isDirectory || (isExec && !isTextScript)) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'UNSUPPORTED_CONTENT_TYPE',
        message: isEn ? `Cannot copy contents of ${fileName}` : `${fileName} 不支持复制文件内容`,
        suggestReveal: true,
      };
    }
    if (!deps || !deps.clipboard) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'CLIPBOARD_UNAVAILABLE',
        message: isEn ? 'Clipboard service unavailable' : '剪贴板服务不可用',
        suggestReveal: false,
      };
    }

    const kind = detectCopyContentKind(rawPath, disk.fileSize, fsAdapter);
    if (kind === 'too_large') {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'FILE_TOO_LARGE',
        message: isEn
          ? `${fileName} is too large to copy. Open the file or use "Save as..." instead.`
          : `${fileName} 体积过大，请直接打开文件或使用「另存为」`,
        suggestReveal: true,
      };
    }
    if (kind === 'unsupported') {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'UNSUPPORTED_CONTENT_TYPE',
        message: isEn
          ? `${fileName} is not a supported text or image file`
          : `${fileName} 不是可复制的纯文本或图片格式`,
        suggestReveal: true,
      };
    }

    if (kind === 'text') {
      if (typeof deps.clipboard.writeText !== 'function') {
        return {
          ok: false,
          action,
          fileName,
          filePath: rawPath,
          code: 'CLIPBOARD_UNAVAILABLE',
          message: isEn ? 'Clipboard text API unavailable' : '剪贴板文本写入接口不可用',
          suggestReveal: false,
        };
      }
      const text = fsAdapter.readFileSync(rawPath, 'utf8');
      deps.clipboard.writeText(text);
      return {
        ok: true,
        action,
        fileName,
        filePath: rawPath,
        message: isEn
          ? `Copied file contents: ${fileName} (${text.length} chars)`
          : `已复制文件内容：${fileName}（${text.length} 字符）`,
      };
    }

    // kind === 'image'
    if (
      !deps.nativeImage ||
      typeof deps.nativeImage.createFromPath !== 'function' ||
      typeof deps.clipboard.writeImage !== 'function'
    ) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'CLIPBOARD_UNAVAILABLE',
        message: isEn ? 'Image clipboard API unavailable' : '图片剪贴板接口不可用',
        suggestReveal: true,
      };
    }
    const img = deps.nativeImage.createFromPath(rawPath);
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'IMAGE_LOAD_FAILED',
        message: isEn ? `Failed to decode image ${fileName}` : `无法解析图片 ${fileName}`,
        suggestReveal: true,
      };
    }
    deps.clipboard.writeImage(img);
    return {
      ok: true,
      action,
      fileName,
      filePath: rawPath,
      message: isEn ? `Copied image to clipboard: ${fileName}` : `已复制图片到剪贴板：${fileName}`,
    };
  }

  // 3. 另存为...
  if (action === 'save-as') {
    if (disk.isDirectory) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'IS_DIRECTORY',
        message: isEn
          ? `${fileName} is a folder and cannot be saved directly`
          : `${fileName} 是文件夹，暂不支持直接另存为`,
        suggestReveal: true,
      };
    }
    if (!deps || !deps.dialog || typeof deps.dialog.showSaveDialog !== 'function') {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'DIALOG_UNAVAILABLE',
        message: isEn ? 'System Save dialog unavailable' : '系统保存对话框接口不可用',
        suggestReveal: true,
      };
    }

    const defaultSavePath = resolveSaveAsDefaultPath(
      rawPath,
      {
        lastSaveDir: deps.lastSaveDir,
        downloadsDir: deps.downloadsDir,
        desktopDir: deps.desktopDir,
      },
      fsAdapter
    );
    const dialogArgs = {
      title: isEn ? 'Save As' : '另存为',
      defaultPath: defaultSavePath,
      filters: buildSaveAsFilters(rawPath, locale),
    };
    const saveRes = deps.browserWindow
      ? await deps.dialog.showSaveDialog(deps.browserWindow, dialogArgs)
      : await deps.dialog.showSaveDialog(dialogArgs);

    if (!saveRes || saveRes.canceled || !saveRes.filePath) {
      return {
        ok: true,
        canceled: true,
        action,
        fileName,
        filePath: rawPath,
      };
    }

    const targetPath = saveRes.filePath;
    if (path.win32.normalize(targetPath).toLowerCase() !== path.win32.normalize(rawPath).toLowerCase()) {
      await fsAdapter.promises.copyFile(rawPath, targetPath);
    }
    if (typeof deps.onSaveDirUsed === 'function') {
      try {
        deps.onSaveDirUsed(path.win32.dirname(targetPath));
      } catch (_) {}
    }

    const savedName = path.win32.basename(targetPath);
    return {
      ok: true,
      canceled: false,
      action,
      fileName: savedName,
      filePath: targetPath,
      savedPath: targetPath,
      message: isEn ? `Saved as: ${savedName}` : `已另存为：${savedName}`,
      suggestReveal: true,
    };
  }

  // 4. 在资源管理器中打开
  if (action === 'reveal') {
    if (!deps || !deps.shell || typeof deps.shell.showItemInFolder !== 'function') {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'SHELL_UNAVAILABLE',
        message: isEn ? 'File Explorer interface unavailable' : '系统文件管理器接口不可用',
        suggestReveal: false,
      };
    }
    deps.shell.showItemInFolder(rawPath);
    return {
      ok: true,
      action,
      fileName,
      filePath: rawPath,
    };
  }

  // 5. 使用指定应用打开（打开方式子菜单）
  if (action === 'open-with') {
    if (disk.isDirectory || (isExec && !isTextScript)) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'EXECUTABLE_BLOCKED',
        message: isEn
          ? `For security, running ${fileName} directly is blocked. Use "Reveal in File Explorer" instead.`
          : `出于安全考虑，禁止直接运行 ${fileName}，请改用「在资源管理器中打开」`,
        suggestReveal: true,
      };
    }

    const appPath = typeof req.appPath === 'string' ? req.appPath.trim() : '';
    if (!appPath || !fsAdapter.existsSync(appPath)) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'APP_NOT_FOUND',
        message: isEn
          ? `Target application not found or invalid path: ${req.appLabel || appPath}`
          : `目标应用程序不存在或路径无效：${req.appLabel || appPath}`,
        suggestReveal: true,
      };
    }

    if (isTextScript) {
      const exeBase = path.win32.basename(appPath).toLowerCase();
      if (req.appKind !== 'editor' && !SAFE_EDITOR_BASENAMES.has(exeBase)) {
        return {
          ok: false,
          action,
          fileName,
          filePath: rawPath,
          code: 'SCRIPT_EDITOR_ONLY',
          message: isEn
            ? `To prevent accidental script execution, ${fileName} can only be opened in a text/code editor.`
            : `为防止误执行脚本 ${fileName}，仅允许使用文本/代码编辑器查看源码`,
          suggestReveal: true,
        };
      }
    }

    const launchRes = await launchWithApplication(appPath, rawPath, deps && deps.spawnApp, {
      line: req.line,
      column: req.column,
    });
    if (!launchRes.launched) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'OPEN_WITH_FAILED',
        message: isEn
          ? `Could not open ${fileName} with ${req.appLabel || path.win32.basename(appPath)}: ${launchRes.error || 'Unknown error'}`
          : `无法使用 ${req.appLabel || path.win32.basename(appPath)} 打开 ${fileName}：${launchRes.error || '未知错误'}`,
        suggestReveal: true,
      };
    }
    return {
      ok: true,
      action,
      fileName,
      filePath: rawPath,
    };
  }

  // 6. 选择其他应用...（系统 OpenAs）
  if (action === 'open-as') {
    if (disk.isDirectory || isExec) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'EXECUTABLE_BLOCKED',
        message: isEn
          ? `For security, system "Open with" is blocked for ${fileName}. Use "Reveal in File Explorer" instead.`
          : `出于安全考虑，禁止对 ${fileName} 调起系统打开方式，请使用「在资源管理器中打开」`,
        suggestReveal: true,
      };
    }
    if (platform !== 'win32') {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'PLATFORM_UNSUPPORTED',
        message: isEn
          ? 'System "Choose another app" dialog is only supported on Windows'
          : '仅 Windows 支持系统「选择其他应用」对话框',
        suggestReveal: true,
      };
    }
    const openAs = (deps && deps.spawnOpenAs) || defaultSpawnOpenAs;
    const res = await openAs(rawPath);
    if (!res || !res.launched) {
      return {
        ok: false,
        action,
        fileName,
        filePath: rawPath,
        code: 'OPEN_AS_FAILED',
        message: isEn
          ? `Failed to launch system app chooser: ${(res && res.error) || 'Unknown error'}`
          : `未能唤起系统选择应用对话框：${(res && res.error) || '未知错误'}`,
        suggestReveal: true,
      };
    }
    return {
      ok: true,
      action,
      fileName,
      filePath: rawPath,
    };
  }

  // 7. action === 'open'：在默认应用中打开（强制拦截所有可执行文件与脚本）
  if (disk.isDirectory) {
    return {
      ok: false,
      action,
      fileName,
      filePath: rawPath,
      code: 'IS_DIRECTORY',
      message: isEn
        ? `${fileName} is a folder. Use "Reveal in File Explorer" instead.`
        : `${fileName} 是文件夹，请使用「在资源管理器中打开」查看`,
      suggestReveal: true,
    };
  }

  if (isExec) {
    return {
      ok: false,
      action,
      fileName,
      filePath: rawPath,
      code: 'EXECUTABLE_BLOCKED',
      message: isEn
        ? `For security, running ${fileName} directly is blocked. Use "Reveal in File Explorer" instead.`
        : `出于安全考虑，禁止直接运行 ${fileName}，请改用「在资源管理器中打开」`,
      suggestReveal: true,
    };
  }

  if (!deps || !deps.shell || typeof deps.shell.openPath !== 'function') {
    return {
      ok: false,
      action,
      fileName,
      filePath: rawPath,
      code: 'SHELL_UNAVAILABLE',
      message: isEn ? 'System default app interface unavailable' : '系统默认应用打开接口不可用',
      suggestReveal: true,
    };
  }

  const openErr = await deps.shell.openPath(rawPath);
  if (!openErr) {
    return {
      ok: true,
      action,
      fileName,
      filePath: rawPath,
    };
  }

  if (platform === 'win32' && isNoAssociationError(openErr)) {
    const openAs = (deps && deps.spawnOpenAs) || defaultSpawnOpenAs;
    const fallbackRes = await openAs(rawPath);
    if (fallbackRes && fallbackRes.launched) {
      return {
        ok: true,
        action,
        fileName,
        filePath: rawPath,
        code: 'OPEN_AS_LAUNCHED',
        message: isEn
          ? `No default app is associated with ${fileName}; launched system app chooser.`
          : `${fileName} 未配置默认应用，已唤起系统选择应用窗口`,
      };
    }
  }

  return {
    ok: false,
    action,
    fileName,
    filePath: rawPath,
    code: isNoAssociationError(openErr) ? 'NO_DEFAULT_APP' : 'OPEN_FAILED',
    message: isEn
      ? `Unable to open ${fileName}: ${openErr}. Use "Reveal in File Explorer" to view manually.`
      : `无法打开 ${fileName}：${openErr}。您可使用「在资源管理器中打开」手动查看`,
    suggestReveal: true,
  };
}

module.exports = {
  defaultSpawnOpenAs,
  isNoAssociationError,
  isInternalArtifactPath,
  resolveSaveAsDefaultPath,
  buildSaveAsFilters,
  executeFileAction,
};
