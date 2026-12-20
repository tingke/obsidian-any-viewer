import { getLanguage } from "obsidian";
import { AnyViewerSettings } from "./settings";

export type UiLanguage = "auto" | "zh" | "en";

type Dict = {
  // notices
  ribbonTitle: string;
  noticeNoActiveNote: string;
  noticeInserted: (n: number) => string;
  noticeSaveFailed: (name: string) => string;
  noticeInsertFailed: (msg: string) => string;
  noticePasteFailed: (msg: string) => string;
  noticeDropFailed: (msg: string) => string;
  noticeRenderFailed: (name: string) => string;
  noticeConflicts: (exts: string) => string;
  noticeOpenFailed: (msg: string) => string;
  noticeShellUnsupported: string;
  noticeRevealUnsupported: string;
  // embed ui
  loading: string;
  openInTab: string;
  openWithSystemApp: string;
  reload: string;
  clickToOpenInTab: string;
  renderFailed: (msg: string) => string;
  emptyWorkbook: string;
  emptySheet: string;
  truncated: (rows: number, cols: number) => string;
  truncatedTab: (rows: number, cols: number) => string;
  /** v0.8 G1: txt size-cap notes (embed/tab wording). */
  textTruncated: (chars: number) => string;
  textTruncatedTab: (chars: number) => string;
  cardTooltip: (path: string) => string;
  cardClickHint: string;
  cardOpenLabel: string;
  unavailableTitle: string;
  // iWork preview (Pages/Keynote/Numbers): typed errors + fidelity captions
  iworkLegacy: string;
  iworkEncrypted: string;
  iworkFormat: string;
  iworkPdfImage: string;
  iworkFloating: string;
  /** PPTX 惰性 chunk 不可用（移动端 / 缺失 chunk）时的兜底文案。 */
  pptxMobileUnsupported: string;
  noticeFormatOffReload: (exts: string) => string;
  noticeReloadNow: string;
  noticeReloadFailed: string;
  /** 视频网站式续读提示条（v0.8 实测反馈）。 */
  resumeJump: (percent: number | null) => string;
  // fragment (display syntax) badges in the embed header
  fragmentPageBadge: (n: number) => string;
  fragmentPageRangeBadge: (a: number, b: number) => string;
  fragmentPageOpenBadge: (n: number) => string;
  fragmentSheetBadge: (name: string) => string;
  fragmentRangeBadge: (text: string) => string;
  fragmentRowsBadge: (a: number, b: number) => string;
  fragmentElementBadge: (id: string) => string;
  fragmentHeadingBadge: (text: string) => string;
  /** v0.8 G2: txt line-range badge ("行 5:20"). */
  fragmentLinesBadge: (a: number, b: number) => string;
  // v0.8 D: docx → Markdown conversion
  copyAsMarkdown: string;
  noticeMdUnsupportedPlatform: string;
  mdWorking: (name: string) => string;
  mdCopied: (name: string) => string;
  mdExported: (name: string) => string;
  mdFailed: (msg: string) => string;
  // v0.9 viewer navigation bar (thumbnails / page jump / zoom / fullscreen)
  navThumbnails: string;
  navCloseThumbnails: string;
  navPrevPage: string;
  navNextPage: string;
  navPageInput: string;
  navPageOf: (n: number, total: number) => string;
  navZoomIn: string;
  navZoomOut: string;
  navFitWidth: string;
  navFitHeight: string;
  navActualSize: string;
  navFullscreen: string;
  navExitFullscreen: string;
  navCopyPageLink: string;
  navSideMenu: string;
  navZoomMenu: string;
  navOutline: string;
  navFollowCurrent: string;
  navResizeSidebar: string;
  sizeNoteSlow: string;
  sizeNoteOpenTab: string;
  // tab view outline (v0.6 M1) and in-document search (v0.6 M2)
  searchPlaceholder: string;
  searchToggle: string;
  searchPrev: string;
  searchNext: string;
  searchClose: string;
  /** Highlight-cap note (v0.6.1 T10), shown while the cap is hit. */
  searchOverflow: (max: number) => string;
  // html source/reading toggle (v0.6 T3.1)
  viewSource: string;
  viewReading: string;
  // settings
  settingsInsert: string;
  settingsAttachmentLocation: string;
  settingsAttachmentLocationDesc: string;
  settingsLocObsidian: string;
  settingsLocCurrent: string;
  settingsLocCustom: string;
  settingsCustomFolder: string;
  settingsCustomFolderDesc: string;
  settingsInterceptPaste: string;
  settingsInterceptPasteDesc: string;
  settingsInterceptDrop: string;
  settingsInterceptDropDesc: string;
  settingsInterceptImages: string;
  settingsInterceptImagesDesc: string;
  settingsLanguage: string;
  settingsLanguageDesc: string;
  settingsFormats: string;
  settingsFormatDesc: string;
  settingsEnableDocx: string;
  settingsEnableSheet: string;
  settingsEnablePptx: string;
  settingsEnableHtml: string;
  settingsHtmlDesc: string;
  settingsEnableText: string;
  settingsTextDesc: string;
  settingsEnableIwork: string;
  settingsIworkDesc: string;
  settingsFallbackCard: string;
  settingsFallbackCardDesc: string;
  settingsAppearance: string;
  settingsMaxHeight: string;
  settingsMaxHeightDesc: string;
  settingsShowHeader: string;
  settingsShowHeaderDesc: string;
  settingsStyleSettingsHint: string;
  settingsStyleSettingsHintDesc: string;
  settingsAllowScripts: string;
  settingsAllowScriptsDesc: string;
  settingsTableStripe: string;
  settingsTableStripeDesc: string;
};

const zh: Dict = {
  ribbonTitle: "Any Viewer — 插入任意文件",
  noticeNoActiveNote: "请先打开一篇笔记，再插入文件",
  noticeInserted: (n) => `Any Viewer：已插入 ${n} 个文件`,
  noticeSaveFailed: (name) => `Any Viewer：保存文件失败 - ${name}`,
  noticeInsertFailed: (msg) => `Any Viewer：插入失败 - ${msg}`,
  noticePasteFailed: (msg) => `Any Viewer：粘贴插入失败 - ${msg}`,
  noticeDropFailed: (msg) => `Any Viewer：拖放插入失败 - ${msg}`,
  noticeRenderFailed: (name) => `Any Viewer：${name} 渲染失败`,
  noticeConflicts: (exts) => `Any Viewer：${exts} 已由其他插件接管，这类文件将按对方插件的方式打开；笔记内的嵌入预览与插入功能不受影响。如需改回，请在设置中关闭对应格式或停用对方插件。`,
  noticeOpenFailed: (msg) => `Any Viewer：打开失败 - ${msg}`,
  noticeShellUnsupported: "Any Viewer：当前平台不支持调用系统应用打开文件",
  noticeRevealUnsupported: "Any Viewer：当前平台不支持在文件管理器中显示",
  loading: "正在加载…",
  openInTab: "在标签页中打开",
  openWithSystemApp: "用系统应用打开",
  reload: "重新加载",
  clickToOpenInTab: "点击在标签页中打开",
  renderFailed: (msg) => `渲染失败：${msg}`,
  emptyWorkbook: "（空工作簿）",
  emptySheet: "（该工作表为空）",
  truncated: (rows, cols) => `表格过大，已截断显示前 ${rows} 行 × ${cols} 列（在标签页中打开可查看完整数据）`,
  truncatedTab: (rows, cols) => `表格过大，仅渲染前 ${rows} 行 × ${cols} 列`,
  textTruncated: (chars) => `文本过大，已截断显示前 ${chars} 字符（点击标题在标签页中打开可查看完整内容）`,
  textTruncatedTab: (chars) => `文本过大，仅渲染前 ${chars} 字符`,
  cardTooltip: (path) => `${path}\n单击：用系统应用打开 · Shift+单击：在文件管理器中显示`,
  cardClickHint: "用系统应用打开",
  cardOpenLabel: "用系统应用打开",
  unavailableTitle: "无法在 Obsidian 内打开",
  iworkLegacy: "旧版 iWork 格式（Pages / Keynote / Numbers '08、'09 及更早）暂不支持预览",
  iworkEncrypted: "已加密的 iWork 文档暂不支持预览，请先在对应 App 中移除密码",
  iworkFormat: "无法解析此 iWork 文档（文件可能已损坏，或来自不受支持的版本）",
  iworkPdfImage: "PDF 矢量图（暂不支持显示）",
  iworkFloating: "以下浮动图片 / 文本框在原稿中为绝对定位，此处按出现顺序列出",
  pptxMobileUnsupported: "PPTX 幻灯片渲染暂不支持当前环境（移动端暂不支持；桌面端请重新安装插件以修复）",
  noticeFormatOffReload: (exts) => `已停用 ${exts}，重载插件后完全生效（已打开的标签页会关闭）`,
  noticeReloadNow: "立即重载",
  noticeReloadFailed: "Any Viewer：自动重载失败，请手动停用并重新启用插件",
  resumeJump: (percent) => (percent !== null ? `上次阅读至 ${percent}%，点击跳转` : "继续上次阅读"),
  fragmentPageBadge: (n) => `第 ${n} 页`,
  fragmentPageRangeBadge: (a, b) => `第 ${a}–${b} 页`,
  fragmentPageOpenBadge: (n) => `第 ${n} 页起`,
  fragmentSheetBadge: (name) => `工作表 ${name}`,
  fragmentRangeBadge: (text) => `区域 ${text}`,
  fragmentRowsBadge: (a, b) => `第 ${a}–${b} 行`,
  fragmentElementBadge: (id) => `定位 #${id}`,
  fragmentHeadingBadge: (text) => `标题 ${text}`,
  fragmentLinesBadge: (a, b) => (a === b ? `行 ${a}` : `行 ${a}–${b}`),
  copyAsMarkdown: "复制为 Markdown",
  noticeMdUnsupportedPlatform: "Any Viewer：docx 转 Markdown 需要桌面端（转换库走独立惰性模块，移动端暂不支持）",
  mdWorking: (name) => `Any Viewer：正在转换 ${name}…`,
  mdCopied: (name) => `Any Viewer：${name} 已复制为 Markdown`,
  mdExported: (name) => `Any Viewer：已导出 ${name}`,
  mdFailed: (msg) => `Any Viewer：转换失败 - ${msg}`,
  navThumbnails: "缩略图",
  navCloseThumbnails: "关闭缩略图",
  navPrevPage: "上一页",
  navNextPage: "下一页",
  navPageInput: "跳转到页",
  navPageOf: (n, total) => `第 ${n} / ${total} 页`,
  navZoomIn: "放大",
  navZoomOut: "缩小",
  navFitWidth: "适应宽度",
  navFitHeight: "适应高度",
  navActualSize: "实际大小",
  navFullscreen: "全屏",
  navExitFullscreen: "退出全屏",
  navCopyPageLink: "复制本页链接",
  navSideMenu: "侧栏选项",
  navZoomMenu: "缩放选项",
  navOutline: "目录",
  navFollowCurrent: "显示当前所在目录",
  navResizeSidebar: "拖动调整侧栏宽度",
  sizeNoteSlow: "文件较大，嵌入渲染可能较慢",
  sizeNoteOpenTab: "在标签页中打开",
  searchPlaceholder: "查找…",
  searchToggle: "搜索",
  searchPrev: "上一处 (Shift+Enter)",
  searchNext: "下一处 (Enter)",
  searchClose: "关闭搜索 (Esc)",
  searchOverflow: (max) => `结果过多，仅高亮前 ${max} 处`,
  viewSource: "查看源码",
  viewReading: "返回阅读模式",
  settingsInsert: "插入",
  settingsAttachmentLocation: "附件保存位置",
  settingsAttachmentLocationDesc: "通过命令、粘贴或拖拽插入的文件保存到哪里。",
  settingsLocObsidian: "跟随 Obsidian 附件设置",
  settingsLocCurrent: "当前笔记所在文件夹",
  settingsLocCustom: "指定文件夹",
  settingsCustomFolder: "指定附件文件夹",
  settingsCustomFolderDesc: "相对库根目录的路径，不存在时会自动创建。",
  settingsInterceptPaste: "接管粘贴",
  settingsInterceptPasteDesc: "粘贴非图片文件（Word、Excel、HTML 等）时，自动存入库中并在光标处插入嵌入。",
  settingsInterceptDrop: "接管拖放",
  settingsInterceptDropDesc: "从系统拖入非图片文件时，自动存入库中并插入嵌入（而非普通链接）。",
  settingsInterceptImages: "同时接管图片",
  settingsInterceptImagesDesc: "默认图片粘贴/拖放仍交给 Obsidian 原生处理，开启后一并接管。",
  settingsLanguage: "界面语言 / Language",
  settingsLanguageDesc: "设置页与提示信息的显示语言。Auto 跟随 Obsidian 界面语言。",
  settingsFormats: "预览格式",
  settingsFormatDesc: "关闭后本插件完全不接管该类型（不注册文件视图、不渲染嵌入），交由 Obsidian 或其他插件处理。修改后立即生效：新打开的文件按新设置接管，已打开的标签页保持现状。",
  settingsEnableDocx: "Word 文档（.docx）",
  settingsEnableSheet: "电子表格（.xlsx / .xls / .csv / .tsv）",
  settingsEnablePptx: "演示文稿（.pptx）",
  settingsEnableHtml: "网页文件（.html / .htm）",
  settingsHtmlDesc: "以沙箱 iframe 方式在笔记内渲染。",
  settingsEnableText: "纯文本（.txt）",
  settingsTextDesc: "等宽字体渲染，GBK 编码自动兜底，支持 #5:20 行区间片段。",
  settingsEnableIwork: "Apple iWork（.pages / .key / .keynote / .numbers）",
  settingsIworkDesc: "纯前端解析渲染：Pages 正文 / Keynote 幻灯片（支持 #page=N~M）/ Numbers 表格。默认关闭，避免与其他 iWork 插件抢占扩展名。",
  settingsFallbackCard: "未知类型文件卡片",
  settingsFallbackCardDesc: "无法预览的格式显示带图标、大小的文件卡片，点击用系统默认应用打开，Shift+点击在文件管理器中显示。",
  settingsAppearance: "嵌入外观",
  settingsMaxHeight: "嵌入最大高度",
  settingsMaxHeightDesc: "笔记内嵌入内容超过此高度（像素）后出现滚动条。",
  settingsShowHeader: "显示嵌入标题栏",
  settingsShowHeaderDesc: "在嵌入内容上方显示文件名与快捷操作按钮。",
  settingsStyleSettingsHint: "外观微调（Style Settings）",
  settingsStyleSettingsHintDesc: "安装 Style Settings 插件后，可在其面板调整 Any Viewer 的密度尺寸、文件图标颜色与形态。",
  settingsAllowScripts: "允许 HTML 运行脚本",
  settingsAllowScriptsDesc: "关闭后嵌入的 HTML 文件中的 JavaScript 不会执行（更安全，但交互页面会失效）。",
  settingsTableStripe: "表格斑马纹（xlsx / Numbers）",
  settingsTableStripeDesc: "为电子表格类预览显示隔行底色。默认关闭——Numbers/Xlsx 原稿自带底色时无需开启。",
};

const en: Dict = {
  ribbonTitle: "Any Viewer — insert any file",
  noticeNoActiveNote: "Open a note first, then insert files",
  noticeInserted: (n) => `Any Viewer: inserted ${n} file${n === 1 ? "" : "s"}`,
  noticeSaveFailed: (name) => `Any Viewer: failed to save ${name}`,
  noticeInsertFailed: (msg) => `Any Viewer: insert failed - ${msg}`,
  noticePasteFailed: (msg) => `Any Viewer: paste insert failed - ${msg}`,
  noticeDropFailed: (msg) => `Any Viewer: drop insert failed - ${msg}`,
  noticeRenderFailed: (name) => `Any Viewer: failed to render ${name}`,
  noticeConflicts: (exts) => `Any Viewer: ${exts} is handled by another plugin — those files open with that plugin. Inline embeds and insertion are unaffected. To change this, disable the matching format here or disable the other plugin.`,
  noticeOpenFailed: (msg) => `Any Viewer: failed to open - ${msg}`,
  noticeShellUnsupported: "Any Viewer: opening with the system app is not supported on this platform",
  noticeRevealUnsupported: "Any Viewer: revealing in the file manager is not supported on this platform",
  loading: "Loading…",
  openInTab: "Open in tab",
  openWithSystemApp: "Open with system app",
  reload: "Reload",
  clickToOpenInTab: "Click to open in a tab",
  renderFailed: (msg) => `Render failed: ${msg}`,
  emptyWorkbook: "(empty workbook)",
  emptySheet: "(empty sheet)",
  truncated: (rows, cols) => `Sheet too large — showing first ${rows} rows × ${cols} columns (open in a tab to see everything)`,
  truncatedTab: (rows, cols) => `Sheet too large — rendering first ${rows} rows × ${cols} columns`,
  textTruncated: (chars) => `Text too large — showing the first ${chars} characters (click the title to open in a tab)`,
  textTruncatedTab: (chars) => `Text too large — rendering the first ${chars} characters`,
  cardTooltip: (path) => `${path}\nClick: open with the system app · Shift+Click: reveal in file manager`,
  cardClickHint: "Open with system app",
  cardOpenLabel: "Open with system app",
  unavailableTitle: "Cannot open inside Obsidian",
  iworkLegacy: "Legacy iWork formats (Pages / Keynote / Numbers '08, '09 and older) are not supported yet",
  iworkEncrypted: "Password-protected iWork documents are not supported yet — remove the password in the app first",
  iworkFormat: "This iWork document could not be parsed (the file may be damaged, or from an unsupported version)",
  iworkPdfImage: "PDF vector image (not rendered yet)",
  iworkFloating: "Floating images / text boxes below are absolutely positioned in the original — listed in order of appearance",
  pptxMobileUnsupported: "PPTX rendering is not available in this environment (not supported on mobile; on desktop reinstall the plugin to fix)",
  noticeFormatOffReload: (exts) => `Disabled ${exts}. Reload the plugin for the change to fully apply (open tabs of that type will close)`,
  noticeReloadNow: "Reload now",
  noticeReloadFailed: "Any Viewer: auto-reload failed — please disable and re-enable the plugin manually",
  resumeJump: (percent) => (percent !== null ? `Resume from ${percent}%` : "Resume reading"),
  fragmentPageBadge: (n) => `Page ${n}`,
  fragmentPageRangeBadge: (a, b) => `Pages ${a}–${b}`,
  fragmentPageOpenBadge: (n) => `From page ${n}`,
  fragmentSheetBadge: (name) => `Sheet ${name}`,
  fragmentRangeBadge: (text) => `Range ${text}`,
  fragmentRowsBadge: (a, b) => `Rows ${a}–${b}`,
  fragmentElementBadge: (id) => `Anchor #${id}`,
  fragmentHeadingBadge: (text) => `Heading ${text}`,
  fragmentLinesBadge: (a, b) => (a === b ? `Line ${a}` : `Lines ${a}–${b}`),
  copyAsMarkdown: "Copy as Markdown",
  noticeMdUnsupportedPlatform: "Any Viewer: docx → Markdown needs the desktop app (the conversion libs ship as a lazy chunk; mobile is not supported yet)",
  mdWorking: (name) => `Any Viewer: converting ${name}…`,
  mdCopied: (name) => `Any Viewer: ${name} copied as Markdown`,
  mdExported: (name) => `Any Viewer: exported ${name}`,
  mdFailed: (msg) => `Any Viewer: conversion failed - ${msg}`,
  navThumbnails: "Thumbnails",
  navCloseThumbnails: "Close thumbnails",
  navPrevPage: "Previous page",
  navNextPage: "Next page",
  navPageInput: "Go to page",
  navPageOf: (n, total) => `Page ${n} of ${total}`,
  navZoomIn: "Zoom in",
  navZoomOut: "Zoom out",
  navFitWidth: "Fit width",
  navFitHeight: "Fit height",
  navActualSize: "Actual size",
  navFullscreen: "Fullscreen",
  navExitFullscreen: "Exit fullscreen",
  navCopyPageLink: "Copy link to this page",
  navSideMenu: "Sidebar options",
  navZoomMenu: "Zoom options",
  navOutline: "Outline",
  navFollowCurrent: "Show current outline position",
  navResizeSidebar: "Drag to resize sidebar",
  sizeNoteSlow: "Large file — embedding may be slow",
  sizeNoteOpenTab: "Open in a tab",
  searchPlaceholder: "Find…",
  searchToggle: "Search",
  searchPrev: "Previous match (Shift+Enter)",
  searchNext: "Next match (Enter)",
  searchClose: "Close search (Esc)",
  searchOverflow: (max) => `Too many results — only the first ${max} are highlighted`,
  viewSource: "View source",
  viewReading: "Back to reading mode",
  settingsInsert: "Insertion",
  settingsAttachmentLocation: "Attachment location",
  settingsAttachmentLocationDesc: "Where files inserted via command, paste or drag & drop are saved.",
  settingsLocObsidian: "Follow Obsidian's attachment setting",
  settingsLocCurrent: "Same folder as current note",
  settingsLocCustom: "Custom folder",
  settingsCustomFolder: "Custom attachment folder",
  settingsCustomFolderDesc: "Path relative to the vault root; missing folders are created automatically.",
  settingsInterceptPaste: "Intercept paste",
  settingsInterceptPasteDesc: "Non-image files (Word, Excel, HTML, …) pasted into the editor are saved into the vault and embedded at the cursor.",
  settingsInterceptDrop: "Intercept drop",
  settingsInterceptDropDesc: "Non-image files dragged from the system are saved into the vault and embedded (instead of a plain link).",
  settingsInterceptImages: "Include images",
  settingsInterceptImagesDesc: "By default images are left to Obsidian's native handling; enable to intercept them too.",
  settingsLanguage: "Language / 界面语言",
  settingsLanguageDesc: "UI language for the settings tab and notices. Auto follows Obsidian's interface language.",
  settingsFormats: "Preview formats",
  settingsFormatDesc: "When off, this plugin takes no part in that format at all (no file view, no embeds) — Obsidian or other plugins handle it. Changes apply immediately: newly opened files follow the new setting; already-open tabs keep their view.",
  settingsEnableDocx: "Word documents (.docx)",
  settingsEnableSheet: "Spreadsheets (.xlsx / .xls / .csv / .tsv)",
  settingsEnablePptx: "Presentations (.pptx)",
  settingsEnableHtml: "Web pages (.html / .htm / .shtml / .xht / .xhtml)",
  settingsHtmlDesc: "Rendered inline in a sandboxed iframe.",
  settingsEnableText: "Plain text (.txt)",
  settingsTextDesc: "Monospace rendering with GBK fallback and #5:20 line-range fragments.",
  settingsEnableIwork: "Apple iWork (.pages / .key / .keynote / .numbers)",
  settingsIworkDesc: "Pure-frontend parsing: Pages body text / Keynote slides (#page=N~M) / Numbers tables. Off by default to avoid claiming extensions from other iWork plugins.",
  settingsFallbackCard: "File card for unknown types",
  settingsFallbackCardDesc: "Formats that can't be previewed show a card with icon and size; click opens the system app, Shift+click reveals in the file manager.",
  settingsAppearance: "Embed appearance",
  settingsMaxHeight: "Embed max height",
  settingsMaxHeightDesc: "Inline embeds scroll once taller than this (pixels).",
  settingsShowHeader: "Show embed header bar",
  settingsShowHeaderDesc: "Show the filename and quick actions above embed content.",
  settingsStyleSettingsHint: "Appearance tweaks (Style Settings)",
  settingsStyleSettingsHintDesc: "Install the Style Settings plugin to tweak Any Viewer density, file icon colors and shapes in its panel.",
  settingsAllowScripts: "Allow scripts in HTML",
  settingsAllowScriptsDesc: "When off, JavaScript inside embedded HTML files won't run (safer, but interactive pages break).",
  settingsTableStripe: "Table zebra stripes (xlsx / Numbers)",
  settingsTableStripeDesc: "Show alternating row shading in spreadsheet-style previews. Off by default.",
};

const DICTS: Record<"zh" | "en", Dict> = { zh, en };

export function resolveLang(setting: UiLanguage): "zh" | "en" {
  if (setting === "zh" || setting === "en") return setting;
  try {
    return getLanguage().toLowerCase().startsWith("zh") ? "zh" : "en";
  } catch (err) {
    console.warn("[Any Viewer] failed to detect language", err);
    return "en";
  }
}

/** Get the translated dictionary for current settings. */
export function t(settings: AnyViewerSettings): Dict {
  return DICTS[resolveLang(settings.language)];
}

export type { Dict };
