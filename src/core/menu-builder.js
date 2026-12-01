'use strict';

/**
 * 为单个已确认磁盘目标构造 Codex 对齐版或精简版菜单项与动作映射表。
 *
 * @param {object} target 目标文件解析信息
 * @param {string} idPrefix 菜单项 id 前缀（单文件为空，歧义子菜单为 `${idx}:`）
 * @param {object} options 构建选项 { preset, enableCopyPath, openWith }
 * @param {Record<string, object>} actionMap 动作输出映射表
 * @returns {Array<object>}
 */
function buildTargetMenuItems(target, idPrefix, options, actionMap) {
  const preset = options.preset === 'minimal' ? 'minimal' : 'codex';
  const filePath = target.filePath;
  const isDir = Boolean(target.isDirectory);
  const isExec = Boolean(target.isExecutable);
  const isTextScript = Boolean(target.isTextScript);

  // 兼容旧版极简两项模式（`--minimal`）
  if (preset === 'minimal') {
    const items = [];
    if (target.canOpen) {
      const id = `${idPrefix}open`;
      items.push({ id, label: '打开文件' });
      actionMap[id] = { action: 'open', filePath };
    }
    const revealId = `${idPrefix}reveal`;
    items.push({ id: revealId, label: '打开文件位置' });
    actionMap[revealId] = { action: 'reveal', filePath };

    if (options.enableCopyPath) {
      const copyId = `${idPrefix}copy-path`;
      items.push({ type: 'separator' });
      items.push({ id: copyId, label: '复制文件路径' });
      actionMap[copyId] = { action: 'copy-path', filePath };
    }
    return items;
  }

  // 默认：向 Codex 对齐的完整文件右键菜单
  const items = [];
  let hasPrimaryGroup = false;

  // 1. 应用内预览（「打开文件」——派发原链接左键预览；纯二进制可执行文件不预览）
  if (target.canPreview) {
    const id = `${idPrefix}preview`;
    items.push({ id, label: '打开文件' });
    actionMap[id] = { action: 'preview', filePath };
    hasPrimaryGroup = true;
  }

  // 2. 交由系统默认应用打开（所有可执行文件与脚本均禁止）
  if (target.canOpen) {
    const id = `${idPrefix}open`;
    items.push({ id, label: '在默认应用中打开' });
    actionMap[id] = { action: 'open', filePath };
    hasPrimaryGroup = true;
  }

  // 3. 打开方式子菜单（文本脚本仅允许编辑器查看源码；二进制可执行文件不显示）
  const openWithInfo = target.openWith || options.openWith || { apps: [], allowSystemChooser: false };
  const candidateApps = Array.isArray(openWithInfo.apps) ? openWithInfo.apps : [];
  const allowChooser = Boolean(openWithInfo.allowSystemChooser);
  if (candidateApps.length > 0 || allowChooser) {
    const subItems = [];
    candidateApps.forEach((app, appIdx) => {
      const appId = `${idPrefix}open-with:${appIdx}`;
      subItems.push({ id: appId, label: app.label });
      actionMap[appId] = {
        action: 'open-with',
        filePath,
        appPath: app.exePath,
        appKind: app.kind,
        appLabel: app.label,
      };
    });
    if (allowChooser) {
      if (subItems.length > 0) {
        subItems.push({ type: 'separator' });
      }
      const openAsId = `${idPrefix}open-as`;
      subItems.push({ id: openAsId, label: '选择其他应用...' });
      actionMap[openAsId] = { action: 'open-as', filePath };
    }
    items.push({
      id: `${idPrefix}open-with`,
      label: '打开方式',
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
    items.push({ id: saveId, label: '另存为...' });
    actionMap[saveId] = { action: 'save-as', filePath };
  }

  // 5. 复制路径
  const copyPathId = `${idPrefix}copy-path`;
  items.push({ id: copyPathId, label: '复制路径' });
  actionMap[copyPathId] = { action: 'copy-path', filePath };

  // 6. 复制文件内容（非二进制可执行文件且非目录时展示；若格式不支持则置灰说明）
  if (!isDir && !(isExec && !isTextScript)) {
    const copyContentId = `${idPrefix}copy-content`;
    const copyKind = target.copyContentKind;
    if (copyKind === 'text' || copyKind === 'image') {
      items.push({ id: copyContentId, label: '复制文件内容' });
      actionMap[copyContentId] = { action: 'copy-content', filePath };
    } else {
      items.push({
        id: copyContentId,
        label: copyKind === 'too_large' ? '复制文件内容（文件过大）' : '复制文件内容（仅支持文本和图片）',
        disabled: true,
      });
    }
  }

  // 7. 在资源管理器中打开
  const revealId = `${idPrefix}reveal`;
  items.push({ id: revealId, label: '在资源管理器中打开' });
  actionMap[revealId] = { action: 'reveal', filePath };

  return items;
}

/**
 * 根据主进程解析结果构建适用于 Electron `window:show-context-menu` 的原生菜单模板。
 *
 * @param {object} inspectResult `resolveTargetCandidate` 的返回结果
 * @param {object} [options] 可选项 { preset?: 'codex'|'minimal', enableCopyPath?: boolean, openWith?: object }
 * @returns {{ mode: 'menu'|'toast'|'passthrough', items?: Array<object>, actionMap?: Record<string, object>, toast?: object }}
 */
function buildFileContextMenuItems(inspectResult, options = {}) {
  const res = inspectResult || { status: 'not_local' };

  if (res.status === 'not_local') {
    return { mode: 'passthrough' };
  }

  if (res.status === 'missing' || res.status === 'no_access') {
    return {
      mode: 'toast',
      toast: {
        type: 'error',
        title: `无法操作「${res.displayName || '目标文件'}」`,
        detail: res.reason || '文件不存在或无权访问',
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
        label: `发现 ${candidates.length} 个同名文件（${res.displayName}），请选择：`,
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
  buildFileContextMenuItems,
};
