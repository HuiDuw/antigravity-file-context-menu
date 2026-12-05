'use strict';

/**
 * 中英文双语菜单与提示文案词典。
 */
const MENU_I18N = {
  zh: {
    preview: '打开文件',
    open: '在默认应用中打开',
    openWith: '打开方式',
    chooseAnotherApp: '选择其他应用...',
    saveAs: '另存为...',
    copyPath: '复制路径',
    copyContent: '复制文件内容',
    copyContentUnsupported: '复制文件内容（仅支持文本和图片）',
    copyContentTooLarge: '复制文件内容（文件过大）',
    reveal: '在资源管理器中打开',
    minimalOpen: '打开文件',
    minimalReveal: '打开文件位置',
    minimalCopyPath: '复制文件路径',
    ambiguousHeader: (count, name) => `发现 ${count} 个同名文件（${name}），请选择：`,
    toastCannotOperate: (name) => `无法操作「${name}」`,
    toastMissingFallback: '文件不存在或无权访问',
    toastPromptTitle: '文件操作提示',
    toastOpFailed: '操作失败',
    toastOpFailedDetail: '未能完成请求的操作',
    toastFileSaved: '文件已保存',
    toastDone: '已完成',
    toastRevealBtn: '在资源管理器中打开',
    lineSuffix: (line) => `（第 ${line} 行）`,
  },
  en: {
    preview: 'Open file',
    open: 'Open in default app',
    openWith: 'Open with',
    chooseAnotherApp: 'Choose another app...',
    saveAs: 'Save as...',
    copyPath: 'Copy path',
    copyContent: 'Copy file contents',
    copyContentUnsupported: 'Copy file contents (text & images only)',
    copyContentTooLarge: 'Copy file contents (file too large)',
    reveal: 'Reveal in File Explorer',
    minimalOpen: 'Open file',
    minimalReveal: 'Reveal in File Explorer',
    minimalCopyPath: 'Copy file path',
    ambiguousHeader: (count, name) => `Found ${count} matching files (${name}), select one:`,
    toastCannotOperate: (name) => `Cannot access "${name}"`,
    toastMissingFallback: 'File does not exist or permission denied',
    toastPromptTitle: 'File Action',
    toastOpFailed: 'Operation failed',
    toastOpFailedDetail: 'Could not complete the requested operation',
    toastFileSaved: 'File saved',
    toastDone: 'Done',
    toastRevealBtn: 'Reveal in File Explorer',
    lineSuffix: (line) => ` (Line ${line})`,
  },
};

/**
 * 根据用户偏好（auto/zh/en）与运行时环境线索解析最终界面语言。
 *
 * @param {'auto'|'zh'|'en'} [langPref='auto'] 用户设置
 * @param {object} [envHints] 运行时语言线索 { chineseInstalled?, docLang?, navigatorLang? }
 * @returns {'zh'|'en'}
 */
function resolveMenuLocale(langPref = 'auto', envHints = {}) {
  const pref = String(langPref || 'auto').trim().toLowerCase();
  if (pref === 'zh' || pref === 'zh-cn') return 'zh';
  if (pref === 'en' || pref === 'en-us') return 'en';

  const hints = envHints || {};
  if (hints.chineseInstalled) return 'zh';
  const docLang = String(hints.docLang || '').trim().toLowerCase();
  if (docLang.startsWith('zh')) return 'zh';
  const navLang = String(hints.navigatorLang || '').trim().toLowerCase();
  if (navLang.startsWith('zh')) return 'zh';
  return 'en';
}

/**
 * 获取指定语言对应的文案词典。
 *
 * @param {'zh'|'en'} [locale='zh'] 语言代码
 * @returns {object}
 */
function getMenuDict(locale) {
  return locale === 'en' ? MENU_I18N.en : MENU_I18N.zh;
}

/**
 * 为单个已确认磁盘目标构造 Codex 对齐版或精简版菜单项与动作映射表。
 *
 * @param {object} target 目标文件解析信息
 * @param {string} idPrefix 菜单项 id 前缀（单文件为空，歧义子菜单为 `${idx}:`）
 * @param {object} options 构建选项 { preset, enableCopyPath, openWith, locale }
 * @param {Record<string, object>} actionMap 动作输出映射表
 * @returns {Array<object>}
 */
function buildTargetMenuItems(target, idPrefix, options, actionMap) {
  const preset = options.preset === 'minimal' ? 'minimal' : 'codex';
  const dict = getMenuDict(options.locale === 'en' ? 'en' : 'zh');
  const filePath = target.filePath;
  const isDir = Boolean(target.isDirectory);
  const isExec = Boolean(target.isExecutable);
  const isTextScript = Boolean(target.isTextScript);

  // 兼容旧版极简两项模式（`--minimal`）
  if (preset === 'minimal') {
    const items = [];
    if (target.canOpen) {
      const id = `${idPrefix}open`;
      items.push({ id, label: dict.minimalOpen });
      actionMap[id] = { action: 'open', filePath };
    }
    const revealId = `${idPrefix}reveal`;
    items.push({ id: revealId, label: dict.minimalReveal });
    actionMap[revealId] = { action: 'reveal', filePath };

    if (options.enableCopyPath) {
      const copyId = `${idPrefix}copy-path`;
      items.push({ type: 'separator' });
      items.push({ id: copyId, label: dict.minimalCopyPath });
      actionMap[copyId] = { action: 'copy-path', filePath };
    }
    return items;
  }

  // 默认：向 Codex 对齐的完整文件右键菜单
  const items = [];
  let hasPrimaryGroup = false;

  // 1. 应用内预览（「打开文件」）
  if (target.canPreview) {
    const id = `${idPrefix}preview`;
    items.push({ id, label: dict.preview });
    actionMap[id] = { action: 'preview', filePath };
    hasPrimaryGroup = true;
  }

  // 2. 交由系统默认应用打开
  if (target.canOpen) {
    const id = `${idPrefix}open`;
    items.push({ id, label: dict.open, iconPath: filePath });
    actionMap[id] = { action: 'open', filePath };
    hasPrimaryGroup = true;
  }

  // 3. 打开方式子菜单
  const openWithInfo = target.openWith || options.openWith || { apps: [], allowSystemChooser: false };
  const candidateApps = Array.isArray(openWithInfo.apps) ? openWithInfo.apps : [];
  const allowChooser = Boolean(openWithInfo.allowSystemChooser);
  if (candidateApps.length > 0 || allowChooser) {
    const subItems = [];
    const LINE_JUMP_APP_IDS = new Set([
      'vscode',
      'vscode-insiders',
      'cursor',
      'windsurf',
      'trae',
      'sublime',
      'notepadpp',
    ]);
    candidateApps.forEach((app, appIdx) => {
      const appId = `${idPrefix}open-with:${appIdx}`;
      const canJumpLine = app.supportsLineJump === true || LINE_JUMP_APP_IDS.has(app.id);
      const hasLine = Number(target.line) > 0 && canJumpLine;
      const appLabel = hasLine ? `${app.label}${dict.lineSuffix(target.line)}` : app.label;
      subItems.push({ id: appId, label: appLabel, iconPath: app.exePath });
      actionMap[appId] = {
        action: 'open-with',
        filePath,
        appPath: app.exePath,
        appKind: app.kind,
        appLabel: app.label,
        line: target.line || null,
        column: target.column || null,
      };
    });
    if (allowChooser) {
      if (subItems.length > 0) {
        subItems.push({ type: 'separator' });
      }
      const openAsId = `${idPrefix}open-as`;
      subItems.push({ id: openAsId, label: dict.chooseAnotherApp });
      actionMap[openAsId] = { action: 'open-as', filePath };
    }
    items.push({
      id: `${idPrefix}open-with`,
      label: dict.openWith,
      type: 'submenu',
      submenu: subItems,
    });
    hasPrimaryGroup = true;
  }

  if (hasPrimaryGroup) {
    items.push({ type: 'separator' });
  }

  // 4. 另存为...
  if (!isDir) {
    const saveId = `${idPrefix}save-as`;
    items.push({ id: saveId, label: dict.saveAs });
    actionMap[saveId] = { action: 'save-as', filePath };
  }

  // 5. 复制路径
  const copyPathId = `${idPrefix}copy-path`;
  items.push({ id: copyPathId, label: dict.copyPath });
  actionMap[copyPathId] = { action: 'copy-path', filePath };

  // 6. 复制文件内容
  if (!isDir && !(isExec && !isTextScript)) {
    const copyContentId = `${idPrefix}copy-content`;
    const copyKind = target.copyContentKind;
    if (copyKind === 'text' || copyKind === 'image') {
      items.push({ id: copyContentId, label: dict.copyContent });
      actionMap[copyContentId] = { action: 'copy-content', filePath };
    } else {
      items.push({
        id: copyContentId,
        label: copyKind === 'too_large' ? dict.copyContentTooLarge : dict.copyContentUnsupported,
        disabled: true,
      });
    }
  }

  // 7. 在资源管理器中打开
  const revealId = `${idPrefix}reveal`;
  items.push({ id: revealId, label: dict.reveal });
  actionMap[revealId] = { action: 'reveal', filePath };

  return items;
}

/**
 * 根据主进程解析结果构建适用于 Electron `window:show-context-menu` 的原生菜单模板。
 *
 * @param {object} inspectResult `resolveTargetCandidate` 的返回结果
 * @param {object} [options] 可选项 { preset?: 'codex'|'minimal', enableCopyPath?: boolean, openWith?: object, locale?: 'zh'|'en' }
 * @returns {{ mode: 'menu'|'toast'|'passthrough', items?: Array<object>, actionMap?: Record<string, object>, toast?: object }}
 */
function buildFileContextMenuItems(inspectResult, options = {}) {
  const res = inspectResult || { status: 'not_local' };
  const locale = options.locale === 'en' ? 'en' : 'zh';
  const dict = getMenuDict(locale);

  if (res.status === 'not_local') {
    return { mode: 'passthrough' };
  }

  if (res.status === 'missing' || res.status === 'no_access') {
    const fallbackName = res.displayName || (locale === 'en' ? 'target file' : '目标文件');
    return {
      mode: 'toast',
      toast: {
        type: 'error',
        title: dict.toastCannotOperate(fallbackName),
        detail: res.reason || dict.toastMissingFallback,
        filePath: res.filePath || '',
        suggestReveal: false,
      },
    };
  }

  if (res.status === 'ambiguous') {
    const candidates = Array.isArray(res.candidates) ? res.candidates : [];
    const actionMap = {};
    const items = [
      {
        id: 'ambiguous-header',
        label: dict.ambiguousHeader(candidates.length, res.displayName),
        disabled: true,
      },
      { type: 'separator' },
    ];

    candidates.forEach((cand, idx) => {
      const subItems = buildTargetMenuItems(cand, `${idx}:`, options, actionMap);
      items.push({
        id: `candidate:${idx}`,
        label: cand.filePath,
        type: 'submenu',
        submenu: subItems,
      });
    });

    return {
      mode: 'menu',
      items,
      actionMap,
    };
  }

  if (res.status === 'ok') {
    const actionMap = {};
    const items = buildTargetMenuItems(res, '', options, actionMap);
    return {
      mode: 'menu',
      items,
      actionMap,
    };
  }

  return { mode: 'passthrough' };
}

module.exports = {
  MENU_I18N,
  resolveMenuLocale,
  getMenuDict,
  buildFileContextMenuItems,
};
