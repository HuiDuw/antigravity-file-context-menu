'use strict';

/**
 * 项目核心常量、注入标记与安全策略定义。
 */

const PACKAGE_VERSION = '0.5.0';

// 独立注入起止标记（与社区汉化等补丁互不干扰）
const MAIN_MARKER_START = '// --- Antigravity File ContextMenu Main Injection Start ---';
const MAIN_MARKER_END = '// --- Antigravity File ContextMenu Main Injection End ---';
const PRELOAD_MARKER_START = '// --- Antigravity File ContextMenu Preload Injection Start ---';
const PRELOAD_MARKER_END = '// --- Antigravity File ContextMenu Preload Injection End ---';

// IPC 通道名（仅本地窗口可用，远程 SSH 窗口在主进程拦截）
const IPC_INSPECT_TARGET = 'agy-file-menu:inspect-target';
const IPC_EXECUTE_ACTION = 'agy-file-menu:execute-action';
const IPC_SHOW_ICON_MENU = 'agy-file-menu:show-menu';

// 独立元数据、用户自定义配置与独立备份后缀
const META_FILENAME = '.agy_file_menu_meta.json';
const USER_CONFIG_FILENAME = '.agy-file-menu.json';
const BACKUP_SUFFIX = '.agy-fcm.bak';

// ASAR 内目标文件路径（统一使用 POSIX 风格相对路径）
const TARGET_IPC_HANDLERS_PATH = 'dist/ipcHandlers.js';
const TARGET_PRELOAD_PATH = 'dist/preload.js';

// 默认禁止通过「在默认应用中打开」直接启动的 Windows 可执行文件、脚本及快捷方式扩展名
const EXECUTABLE_EXTENSIONS = new Set([
  '.exe',
  '.com',
  '.bat',
  '.cmd',
  '.ps1',
  '.psm1',
  '.psd1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.msi',
  '.msp',
  '.mst',
  '.scr',
  '.pif',
  '.hta',
  '.lnk',
  '.url',
  '.reg',
  '.inf',
  '.cpl',
  '.msc',
  '.jar',
  '.pyw',
  '.sh',
  '.appref-ms',
]);

// 文本类脚本：禁止直接启动或调起任意打开方式，但允许通过代码/文本编辑器查看源码及复制内容
const TEXT_SCRIPT_EXTENSIONS = new Set([
  '.bat',
  '.cmd',
  '.ps1',
  '.psm1',
  '.psd1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.reg',
  '.inf',
  '.sh',
  '.pyw',
]);

// 可直接复制为纯文本内容的文件扩展名
const TEXT_COPY_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.xml',
  '.svg',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.less',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.java',
  '.go',
  '.rs',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.php',
  '.rb',
  '.sql',
  '.csv',
  '.tsv',
  '.log',
  '.ini',
  '.conf',
  '.env',
  '.toml',
  '.vue',
  '.svelte',
  '.astro',
  '.graphql',
  '.gql',
  '.proto',
  '.prisma',
  '.kt',
  '.kts',
  '.swift',
  '.dart',
  '.lua',
  '.r',
  '.tex',
  '.dockerfile',
  '.sh',
  '.bat',
  '.cmd',
  '.ps1',
  '.psm1',
  '.psd1',
  '.vbs',
  '.vbe',
  '.jse',
  '.wsf',
  '.wsh',
  '.reg',
  '.inf',
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  'dockerfile',
  'makefile',
  'license',
  'readme',
]);

// 可通过 nativeImage 复制到系统剪贴板的图片扩展名
const IMAGE_COPY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.bmp',
  '.gif',
  '.webp',
]);

// 适合在浏览器中预览/打开的扩展名（用于排列「打开方式」应用列表）
const BROWSER_PREVIEW_EXTENSIONS = new Set([
  '.pdf',
  '.svg',
  '.html',
  '.htm',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
]);

// Office 与 Markdown 文档扩展名分组（用于「打开方式」智能排序）
const OFFICE_WORD_EXTENSIONS = new Set(['.doc', '.docx', '.rtf', '.odt']);
const OFFICE_EXCEL_EXTENSIONS = new Set(['.xls', '.xlsx', '.xlsm', '.csv']);
const OFFICE_PPT_EXTENSIONS = new Set(['.ppt', '.pptx']);
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdx']);

// 复制文件内容体积安全上限
const MAX_COPY_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_COPY_IMAGE_BYTES = 20 * 1024 * 1024;

// 默认允许从常见网页/宿主内部协议排除的协议头
const NON_LOCAL_PROTOCOLS = [
  'http:',
  'https:',
  'mailto:',
  'tel:',
  'customization:',
  'conversation:',
  'plugin:',
  'plugins:',
  'data:',
  'blob:',
  'javascript:',
  'about:',
];

module.exports = {
  PACKAGE_VERSION,
  MAIN_MARKER_START,
  MAIN_MARKER_END,
  PRELOAD_MARKER_START,
  PRELOAD_MARKER_END,
  IPC_INSPECT_TARGET,
  IPC_EXECUTE_ACTION,
  IPC_SHOW_ICON_MENU,
  META_FILENAME,
  USER_CONFIG_FILENAME,
  BACKUP_SUFFIX,
  TARGET_IPC_HANDLERS_PATH,
  TARGET_PRELOAD_PATH,
  EXECUTABLE_EXTENSIONS,
  TEXT_SCRIPT_EXTENSIONS,
  TEXT_COPY_EXTENSIONS,
  IMAGE_COPY_EXTENSIONS,
  BROWSER_PREVIEW_EXTENSIONS,
  OFFICE_WORD_EXTENSIONS,
  OFFICE_EXCEL_EXTENSIONS,
  OFFICE_PPT_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  MAX_COPY_TEXT_BYTES,
  MAX_COPY_IMAGE_BYTES,
  NON_LOCAL_PROTOCOLS,
};
