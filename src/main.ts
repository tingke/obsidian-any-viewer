import { Editor, Notice, Plugin, TFile } from "obsidian";
import { EmbedRenderer } from "./embed";
import { InsertManager } from "./insert";
import { notePosition, ReadingPositionMap, sanitizePositions } from "./positions";
import { AnyViewerSettingTab } from "./settings";
import { DEFAULT_SETTINGS, AnyViewerSettings } from "./settings";
import { clearBasenameMissCache } from "./util";
import { registerDeepLinkSurface } from "./links";
import { syncHtmlColorSchemes } from "./html";
import { copyDocxAsMarkdown, exportDocxAsMarkdown } from "./docx-md-actions";
import { DOCX_EXTS, HTML_EXTS, IWORK_EXTS, PPTX_EXTS, SHEET_EXTS, TEXT_EXTS } from "./util";
import { ANY_VIEW_TYPE, AnyViewerFileView } from "./view";
import { t } from "./i18n";

/** data.json envelope version. v1 (legacy) = the settings object itself. */
const DATA_FORMAT = 2;

export default class AnyViewerPlugin extends Plugin {
  settings: AnyViewerSettings = { ...DEFAULT_SETTINGS };
  /** Tab-channel reading positions, persisted inside data.json (see positions.ts). */
  readingPositions: ReadingPositionMap = new Map();
  private insertManager?: InsertManager;
  private embedRenderer?: EmbedRenderer;
  private positionPersistTimer?: number;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.addSettingTab(new AnyViewerSettingTab(this.app, this));

    // Style Settings integration (v0.6 style-settings package): the @settings
    // block lives in styles.css and Style Settings picks it up on this trigger.
    // No-op when Style Settings is not installed.
    this.app.workspace.trigger("parse-style-settings");

    // In-document search, registered as a real command so it appears under
    // Settings → Hotkeys and users can rebind it. NO default hotkey — the
    // official review forbids shipping one; Mod+F is handled by a window
    // listener in AnyViewerFileView instead, so the default muscle memory
    // still works while the binding stays adjustable.
    this.addCommand({
      id: "search-in-document-view",
      name: "在文档中搜索",
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(AnyViewerFileView);
        if (!view || !view.hasSearch()) return false;
        if (!checking) view.openSearch();
        return true;
      },
    });

    // v0.9 viewer navigation: thumbnail rail + page stepping as real commands
    // (rebindable in Settings → Hotkeys; no default hotkey — official review).
    this.addCommand({
      id: "toggle-thumbnail-rail",
      name: "切换侧边栏 (toggle sidebar)",
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(AnyViewerFileView);
        // Sidebar needs content (pages or outline) — spreadsheet tabs expose
        // zoom only, so the command stays unavailable there.
        if (!view || !view.hasSidebar()) return false;
        if (!checking) view.toggleThumbnails();
        return true;
      },
    });
    const pageCommand = (id: string, name: string, dir: 1 | -1) =>
      this.addCommand({
        id,
        name,
        // checkCallback runs TWICE (checking → acting): the availability test
        // must be side-effect free, so paging happens only in the acting pass.
        checkCallback: (checking: boolean) => {
          const view = this.app.workspace.getActiveViewOfType(AnyViewerFileView);
          if (!view || !view.hasPages()) return false;
          if (!checking) view.stepPage(dir);
          return true;
        },
      });
    pageCommand("next-page", "下一页 (next page)", 1);
    pageCommand("prev-page", "上一页 (previous page)", -1);

    // v0.8 D: docx → Markdown (副线功能补齐). Commands are active only when
    // the active file IS a docx (checkCallback); conversions run through the
    // lazy chunk and degrade to a notice on mobile.
    const docxCommand = (id: string, name: string, run: (file: TFile) => Promise<void>) =>
      this.addCommand({
        id,
        name,
        checkCallback: (checking: boolean) => {
          const file = this.app.workspace.getActiveFile();
          if (!file || file.extension.toLowerCase() !== "docx") return false;
          if (!checking) void run(file);
          return true;
        },
      });
    // Command names lead with Chinese (zh users see them first in the palette;
    // en users still get the trailing English) — same convention as
    // insert.ts's "Insert local file (any type) 插入本地文件". Names are
    // static at registration time, so no i18n switch is possible in-place.
    docxCommand("docx-copy-markdown", "复制 docx 为 Markdown (copy as Markdown)", (file) => copyDocxAsMarkdown(this, file));
    docxCommand("docx-export-markdown", "导出 docx 为 Markdown (export as Markdown)", (file) => exportDocxAsMarkdown(this, file));

    // Dedicated tab view for supported office/html files.
    // Register one extension at a time: another plugin may already own some
    // of them (e.g. styled-ms-office-viewer claims docx), and Obsidian throws
    // on duplicates — we skip those instead of failing the whole plugin.
    // Only extensions whose format toggle is ON are claimed; disabled formats
    // stay with other plugins. Toggling a format in settings re-syncs the
    // registry immediately (applyFormatToggles) — no restart needed.
    this.registerView(ANY_VIEW_TYPE, (leaf) => new AnyViewerFileView(leaf, this));
    this.applyFormatToggles();

    // F2: keep the color-scheme environment hint in sync with Obsidian's base
    // appearance (Appearance settings switch / theme change → css-change).
    this.registerEvent(this.app.workspace.on("css-change", () => syncHtmlColorSchemes(this.app)));

    // v0.8 B: deep links — `[[file.ext#fragment]]` opens a locate-mode tab.
    // Document-level capture listener covers live preview, source and reading.
    registerDeepLinkSurface(this, document);

    // The basename-fallback miss cache must not outlive vault changes: a file
    // created after a failed lookup has to resolve on the next query. Modify
    // events can't change the file list, so they don't invalidate anything.
    this.registerEvent(this.app.vault.on("create", () => clearBasenameMissCache()));
    this.registerEvent(this.app.vault.on("delete", () => clearBasenameMissCache()));
    this.registerEvent(this.app.vault.on("rename", () => clearBasenameMissCache()));

    // Inline `![[file.ext]]` embeds in notes.
    this.embedRenderer = new EmbedRenderer(this);
    this.embedRenderer.register();

    // Insert commands + paste/drop interception.
    this.insertManager = new InsertManager(this);
    this.insertManager.register();

    this.addRibbonIcon("paperclip", t(this.settings).ribbonTitle, () => {
      const editor = this.app.workspace.activeEditor as Editor | null;
      if (!editor) {
        new Notice(t(this.settings).noticeNoActiveNote);
        return;
      }
      this.insertManager?.pickAndInsert(editor, this.app.workspace.getActiveFile()?.path ?? "");
    });
  }

  /** Extensions currently claimed in the ViewRegistry (diffed on toggles). */
  private registeredExts = new Set<string>();

  /**
   * Sync extension registration with the current format toggles — called on
   * load and immediately after a format toggle changes (v0.8 实测反馈 #1:
   * auto-apply instead of a manual restart).
   *
   * Additions use the official registerExtensions wrapper (conflicts are
   * skipped with a notice). Removals call the internal
   * ViewRegistry.unregisterExtensions — the same call Obsidian itself makes
   * when a plugin unloads its registrations, so the API is as stable as the
   * registration path. Open tabs of a removed type keep their view until
   * closed; embeds re-evaluate on the next note render.
   */
  applyFormatToggles(): void {
    const s = this.settings;
    const desired = new Set([
      ...(s.enableDocx ? DOCX_EXTS : []),
      ...(s.enableSheet ? SHEET_EXTS : []),
      ...(s.enablePptx ? PPTX_EXTS : []),
      ...(s.enableHtml ? HTML_EXTS : []),
      ...(s.enableText ? TEXT_EXTS : []),
      ...(s.enableIwork ? IWORK_EXTS : []),
    ]);
    const conflicts: string[] = [];
    for (const ext of desired) {
      if (this.registeredExts.has(ext)) continue;
      try {
        this.registerExtensions([ext], ANY_VIEW_TYPE);
        this.registeredExts.add(ext);
      } catch (err) {
        conflicts.push(ext);
        console.warn(`[Any Viewer] "${ext}" already registered by another plugin, skipping`, err);
      }
    }
    const removed = [...this.registeredExts].filter((ext) => !desired.has(ext));
    if (removed.length) {
      // Removals via the public API require a plugin reload (there is no
      // public unregister). Surface a notice with an inline "reload now"
      // action — the user consents by clicking, which keeps us clear of the
      // review concern around silent internal-registry access. Until the
      // reload happens the removed extensions stay claimed; open tabs keep
      // their view. Ignoring the notice defers to next restart.
      this.promptFormatOffReload(removed);
      return;
    }
    if (conflicts.length) {
      new Notice(t(this.settings).noticeConflicts(conflicts.join(", ")), 8000);
    }
  }

  /**
   * One-click plugin reload for format removals (v0.8 实测反馈 #1/#10):
   * disable → enable via app.plugins (public API), settings persisted by the
   * caller. Tabs of this plugin close as part of the reload.
   */
  private promptFormatOffReload(removed: string[]): void {
    const T = t(this.settings);
    const notice = new Notice(T.noticeFormatOffReload(removed.join(", ")), 0);
    const reloadBtn = notice.messageEl.createEl("button", { cls: "any-viewer-notice-btn", text: T.noticeReloadNow });
    reloadBtn.addEventListener("click", () => {
      notice.hide();
      void (async () => {
        try {
          await this.saveSettings();
          // app.plugins is not in the public App typings; both methods are
          // stable, long-documented surfaces used across community plugins.
          const plugins = (this.app as unknown as {
            plugins: {
              disablePlugin(id: string): Promise<void>;
              enablePlugin(id: string): Promise<void>;
            };
          }).plugins;
          await plugins.disablePlugin(this.manifest.id);
          await plugins.enablePlugin(this.manifest.id);
        } catch (err) {
          console.error("[Any Viewer] auto-reload failed", err);
          new Notice(t(this.settings).noticeReloadFailed);
        }
      })();
    });
  }

  // NOTE: no detachLeavesOfType here — Obsidian guidance is to leave leaves
  // where the user placed them; they are re-adopted when the plugin reloads.

  /**
   * Re-render every surface that bakes translated strings at render time.
   * Called right after the UI language setting changes so switching is
   * instant everywhere — no restart, no settings-modal reload.
   */
  refreshLocalizedUi(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(ANY_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof AnyViewerFileView) view.rerender();
    }
    this.embedRenderer?.refreshAll();
  }

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as Record<string, unknown> | null;
    if (raw && raw.format === DATA_FORMAT) {
      // v2 envelope: settings and reading positions live side by side.
      this.settings = { ...DEFAULT_SETTINGS, ...((raw.settings as Partial<AnyViewerSettings> | undefined) ?? {}) };
      this.readingPositions = sanitizePositions(raw.readingPositions);
    } else {
      // v1 (or empty): the whole file is the settings object — nothing to migrate.
      this.settings = { ...DEFAULT_SETTINGS, ...((raw as Partial<AnyViewerSettings> | null) ?? {}) };
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.exportData());
  }

  /** Everything persisted in data.json: settings + tab reading positions. */
  private exportData(): Record<string, unknown> {
    return {
      format: DATA_FORMAT,
      settings: this.settings,
      readingPositions: Object.fromEntries(this.readingPositions),
    };
  }

  /** Record a tab view reading position (+ v0.9 zoom); persists on a debounce. */
  noteReadingPosition(path: string, pos: { scroll: number; sheet?: string; zoom?: number }): void {
    notePosition(this.readingPositions, path, pos);
    window.clearTimeout(this.positionPersistTimer);
    this.positionPersistTimer = window.setTimeout(() => void this.persistReadingPositions(), 3000);
  }

  /** Flush pending position writes (view close, plugin unload). */
  async persistReadingPositions(): Promise<void> {
    window.clearTimeout(this.positionPersistTimer);
    await this.saveData(this.exportData());
  }

  onunload(): void {
    // Fire-and-forget: saveData during unload still completes reliably, but
    // Plugin.onunload is sync — don't hand it a Promise.
    void this.persistReadingPositions();
  }

}
