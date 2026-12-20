import { FileView, TFile, getIcon, WorkspaceLeaf } from "obsidian";
import AnyViewerPlugin from "./main";
import { renderFileInto } from "./embed";
import { t } from "./i18n";
import type { ParsedFragment } from "./fragment";
import type { ReadingPosition } from "./positions";
import { getRenderer, kindForExt, RenderKind } from "./renderers";
import { createSearchBar, type SearchBarController } from "./search";
import { createViewerNav, type ViewerNavController } from "./navigator";
import { copyDocxAsMarkdown } from "./docx-md-actions";
import { ANY_VIEW_TYPE, linktextFor, openFileExternally, takePendingFragment } from "./util";

// View type id lives in util.ts (shared with openFileWithFragment there);
// re-exported for the existing import sites.
/** Below this scroll offset a saved position counts as "at the top" — no
 *  resume prompt (opening at the top IS the remembered position). */
const RESUME_BAR_MIN_SCROLL = 150;

/** Kinds whose fragment grammar accepts `#page=N` (deep links carry it). */
const PAGE_FRAGMENT_KINDS = new Set<RenderKind>(["docx", "pptx", "keynote"]);
export { ANY_VIEW_TYPE };

/** Full-pane view for office/html files opened from the file explorer. */
export class AnyViewerFileView extends FileView {
  private plugin: AnyViewerPlugin;
  private currentRender = 0;
  /** Locate hint from an embed's "open in tab": full render, then jump here. */
  private pendingLocate?: ParsedFragment;
  /** In-document search (v0.6 M2) — recreated on every render. */
  private search?: SearchBarController;
  /** File the current search bar belongs to; carries state across same-file
   *  re-renders only. */
  private searchPath?: string;
  /** HTML tab view mode (v0.6 T3.1) — session-scoped, embeds always start reading. */
  private htmlSourceMode = false;
  /** Pane action-bar toggle for the html view mode (added lazily, icon synced per render). */
  private htmlAction?: HTMLElement;
  /** Pane action-bar buttons whose tooltips follow the selected UI language. */
  private actSystemApp?: HTMLElement;
  private actReload?: HTMLElement;
  /** Pane action-bar copy-as-Markdown toggle (docx only, v0.8 D). */
  private actCopyMd?: HTMLElement;
  /** Pane action-bar search toggle (visible entry point — the command has no default hotkey). */
  private searchAction?: HTMLElement;
  /** Tears down listeners bound to the previous render's stage — the stage is
   *  recreated on every render, so register()-lifetime cleanups would let the
   *  old listeners linger on detached elements until the pane closes. */
  private detachStageListeners?: () => void;
  /** Floating resume prompt (v0.8 视频-网站式续读) + its auto-hide timer. */
  private resumeBar: HTMLElement | null = null;
  private resumeBarTimer?: number;
  /** Viewer navigation bar (v0.9): sidebar / page jump / zoom / fullscreen. */
  private nav?: ViewerNavController;
  /** Sidebar width from the drag grip — session-scoped, shared across renders
   *  and files in this view (v0.9.1 参考原生 PDF 阅读器的记忆行为). */
  private sideWidth = 224;

  constructor(leaf: WorkspaceLeaf, plugin: AnyViewerPlugin) {
    super(leaf);
    this.plugin = plugin;

    // addAction titles are set once per pane; localized strings are re-synced
    // in render() so a UI language switch updates them instantly.
    this.actSystemApp = this.addAction("external-link", t(this.plugin.settings).openWithSystemApp, () => {
      if (this.file) openFileExternally(this.plugin, this.file);
    });
    this.actReload = this.addAction("refresh-cw", t(this.plugin.settings).reload, () => {
      if (this.file) void this.render(this.file);
    });
    // v0.8 D: docx tabs get a copy-as-Markdown action (clipboard, inline
    // images). Hidden for every other kind — re-synced in render().
    this.actCopyMd = this.addAction("copy", t(this.plugin.settings).copyAsMarkdown, () => {
      if (this.file && this.file.extension.toLowerCase() === "docx") void copyDocxAsMarkdown(this.plugin, this.file);
    });

    // Mod/Cmd+F opens, Esc closes the in-document search bar. Mod+F lives on
    // a window listener rather than a default command hotkey (the official
    // review forbids shipping default hotkeys); the command registered in
    // main.ts stays rebindable and opens the same bar. Both paths are
    // idempotent. All handled on window so it works wherever focus sits.
    this.registerDomEvent(window, "keydown", (ev: KeyboardEvent) => {
      if (this.app.workspace.getActiveViewOfType(AnyViewerFileView) !== this) return;
      if (ev.key === "Escape" && this.search?.isOpen()) {
        // the input's own Esc handler already closed it when focus was inside;
        // this branch covers Esc from anywhere else in the view
        ev.preventDefault();
        this.search.close();
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "f" && this.search) {
        ev.preventDefault();
        this.search.open();
      }
      if (this.handleNavKey(ev)) ev.preventDefault();
    });
  }

  /**
   * Reader keyboard shortcuts (v0.9): plain arrows page / zoom the way a PDF
   * reader does, `0` resets, `F` toggles fullscreen. Guarded hard so typing —
   * in the search field, the page box, or any control — is never hijacked.
   */
  private handleNavKey(ev: KeyboardEvent): boolean {
    if (!this.nav) return false;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return false;
    const target = ev.target as HTMLElement | null;
    // Never steal keys from editable surfaces (search input, page field, …).
    if (target && target.closest("input, textarea, select, [contenteditable='true']")) return false;
    if (this.search?.isOpen()) return false;
    // Only when the keystroke belongs to THIS pane: the active-view check in
    // the window listener is still true while the user is typing in a sidebar
    // or the file explorer, and a bare letter key must not react there.
    const focused = target && target !== document.body ? target : document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body && !this.contentEl.contains(focused)) return false;
    // Paging keys only where paging exists: on a long txt / sheet, arrows,
    // Home and End must keep their native scrolling behaviour.
    const paged = this.nav.hasPages();
    if (paged && (ev.key === "ArrowLeft" || ev.key === "PageUp")) {
      this.stepPage(-1);
      return true;
    }
    if (paged && (ev.key === "ArrowRight" || ev.key === "PageDown")) {
      this.stepPage(1);
      return true;
    }
    if (paged && ev.key === "Home") {
      this.nav.goToPage(1);
      return true;
    }
    if (paged && ev.key === "End") {
      this.nav.goToPage(Number.MAX_SAFE_INTEGER);
      return true;
    }
    if (ev.key === "0") {
      this.nav.setZoom(1);
      return true;
    }
    if (ev.key === "+" || ev.key === "=") {
      this.nav.zoomStep(1);
      return true;
    }
    if (ev.key === "-") {
      this.nav.zoomStep(-1);
      return true;
    }
    // Letter keys need a second confirmation: any content-free focus (pane
    // chrome, tab header) must not turn typing into commands.
    if (ev.key.toLowerCase() === "f" && this.contentEl.contains(document.activeElement)) {
      this.nav.toggleFullscreen();
      return true;
    }
    return false;
  }

  /** Whether this file rendered a navigation bar — drives the toggle command. */
  hasNav(): boolean {
    return !!this.nav;
  }

  /** Whether the current file exposes paged navigation (thumbnail rail). */
  hasPages(): boolean {
    return this.nav?.hasPages() ?? false;
  }

  /** Whether the sidebar has anything to show (pages or outline entries).
   *  Sheet-like kinds (xlsx / Numbers) expose zoom only — no rail. */
  hasSidebar(): boolean {
    return !!this.nav && (this.nav.hasPages() || this.nav.hasOutline());
  }

  /**
   * Show/hide the thumbnail rail without reaching for the toolbar (command
   * entry point, rebindable in Settings → Hotkeys).
   */
  toggleThumbnails(): void {
    this.nav?.toggleSide();
  }

  /** Step one page (no-op when the kind has no pages). */
  stepPage(dir: 1 | -1): void {
    this.nav?.stepPage(dir, true);
  }

  /** Whether the in-document search bar exists for the current file. */
  hasSearch(): boolean {
    return !!this.search;
  }

  /** Open the in-document search bar (command entry point). */
  openSearch(): void {
    this.search?.open();
  }

  getViewType(): string {
    return ANY_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file ? this.file.basename : "Any Viewer";
  }

  getIcon(): string {
    return "paperclip";
  }

  async onLoadFile(file: TFile): Promise<void> {
    // Consume a pending deep-link fragment (set by openFileWithFragment
    // BEFORE openFile) — single render, straight to the fragment: no
    // progress-position flash, no double parse. Absent → normal open.
    this.pendingLocate = takePendingFragment(file.path) ?? undefined;
    await this.render(file);
  }

  /** Re-render the current file (e.g. right after the UI language changes). */
  rerender(): void {
    if (this.file) void this.render(this.file);
  }

  /**
   * Re-render with a locate hint (see openFileWithFragment): full file, then
   * scroll/activate the fragment position. Resets when a different file opens
   * (onLoadFile), so language switches and reloads keep the same position.
   */
  applyFragment(frag?: ParsedFragment): void {
    if (!frag) return;
    this.pendingLocate = frag;
    if (this.file) void this.render(this.file);
  }

  private async render(file: TFile): Promise<void> {
    const token = ++this.currentRender;
    const s = this.plugin.settings;

    // pane actions persist across re-renders — re-sync their tooltips so a UI
    // language switch updates them instantly (htmlAction already does this)
    const paneT = t(s);
    this.actSystemApp?.setAttribute("aria-label", paneT.openWithSystemApp);
    this.actReload?.setAttribute("aria-label", paneT.reload);

    const ext = (file.extension ?? "").toLowerCase();
    const kind: RenderKind =
      kindForExt(ext, {
        docx: s.enableDocx,
        sheet: s.enableSheet,
        pptx: s.enablePptx,
        html: s.enableHtml,
        text: s.enableText,
        iwork: s.enableIwork,
        card: s.enableFallbackCard,
      }) ?? "card";
    // copy-as-Markdown action exists once per pane; visible for docx only
    this.actCopyMd?.setAttribute("aria-label", paneT.copyAsMarkdown);
    this.actCopyMd?.toggleClass("any-viewer-hidden", ext !== "docx");
    // v0.9.2 反馈 ④: these functions moved INTO the navbar — the pane action
    // bar copies stay for the card kind only (no navbar there).
    const navbarOwnsActions = kind !== "card";
    this.actSystemApp?.toggleClass("any-viewer-hidden", navbarOwnsActions);
    this.actReload?.toggleClass("any-viewer-hidden", navbarOwnsActions);
    this.actCopyMd?.toggleClass("any-viewer-hidden", navbarOwnsActions || ext !== "docx");

    // Close before emptying: a pending debounce would re-highlight the fresh
    // stage with a stale query. Same-file re-renders carry query/open state.
    const prevSearch = this.search;
    const prevQuery = prevSearch?.getQuery() ?? "";
    const prevOpen = prevSearch?.isOpen() ?? false;
    const prevSearchPath = this.searchPath;
    this.searchPath = file.path;
    prevSearch?.close();
    this.search = undefined;

    // The previous render's stage is about to be emptied away — drop its
    // listeners here instead of letting them ride until the pane closes.
    this.detachStageListeners?.();
    this.detachStageListeners = undefined;

    // The navbar lives inside contentEl, which is about to be emptied.
    this.nav?.destroy();
    this.nav = undefined;

    this.contentEl.empty();
    this.contentEl.addClass("any-viewer-view");

    // In-document search (v0.6 M2): tabs of docx/sheet/pptx/txt/iwork — html
    // text lives inside its iframe and card kinds have nothing to search.
    const searchSupported =
      kind === "docx" || kind === "sheet" || kind === "pptx" || kind === "text" ||
      kind === "pages" || kind === "keynote" || kind === "numbers";
    this.search = searchSupported
      ? createSearchBar(() => this.contentEl.querySelector<HTMLElement>(".any-viewer-stage"), t(this.plugin.settings))
      : undefined;
    if (this.search) this.contentEl.appendChild(this.search.el);
    // Pane action-bar search toggle: visible entry point for every kind that
    // supports search — the registered command ships WITHOUT a default hotkey
    // (official review forbids those), so this icon is the discoverable path.
    if (searchSupported) {
      const T = t(s);
      this.searchAction ??= this.addAction("search", T.searchToggle, () => {
        if (!this.search) return;
        if (this.search.isOpen()) this.search.close();
        else this.search.open();
      });
    }
    // search toggle lives in the navbar now — never show the pane-bar copy
    this.searchAction?.toggleClass("any-viewer-hidden", true);

    // HTML tab: source/reading toggle lives in the pane action bar (top-right,
    // next to "open with system app" — no header since M4). Added lazily once
    // per pane; the icon/label re-sync on every render (2026-11-19 revision).
    if (kind === "html") {
      const T = t(s);
      this.htmlAction ??= this.addAction("code", T.viewSource, () => {
        this.htmlSourceMode = !this.htmlSourceMode;
        if (this.file) void this.render(this.file);
      });
      const icon = getIcon(this.htmlSourceMode ? "book-open" : "code");
      if (icon) this.htmlAction.replaceChildren(icon);
      this.htmlAction.setAttribute("aria-label", this.htmlSourceMode ? T.viewReading : T.viewSource);
    }
    // the action persists on the pane — hide it while a non-html file shows
    this.htmlAction?.toggleClass("any-viewer-hidden", true);

    const body = this.contentEl.createDiv({ cls: "any-viewer-view-body" });
    const frame = body.createDiv({ cls: "any-viewer-view-frame" });

    // pptx & html need a laid-out pane height; wait one frame before measuring
    if (kind === "pptx" || kind === "html") {
      await new Promise((r) => window.requestAnimationFrame(() => r(null)));
      if (token !== this.currentRender) return;
    }

    // Memory adjudication (promo/v0.6-tasks.md M0): the remembered worksheet
    // only applies when no explicit fragment hint exists — locate wins.
    const mem = this.pendingLocate ? undefined : this.plugin.readingPositions.get(file.path);

    await renderFileInto(this.plugin, frame, file, kind, {
      locate: this.pendingLocate,
      direct: true,
      memorySheet: kind === "sheet" || kind === "numbers" ? mem?.sheet : undefined,
      htmlSource: kind === "html" ? this.htmlSourceMode : undefined,
      pptxWidth: Math.max(480, Math.min(1080, this.contentEl.clientWidth || 900)),
      pptxHeight: Math.max(300, this.contentEl.clientHeight - 40 || 500),
      heightHint: kind === "html" ? Math.max(300, this.contentEl.clientHeight - 40 || 500) : undefined,
      maxHeight: undefined,
      // Tab views render content only (v0.6 M4 revision): no header bar —
      // the pane action bar already carries "open with system app" / reload.
      showHeader: false,
      allowScripts: s.htmlAllowScripts,
    });
    // pptx keeps its own internal scrolling — "fills" would stack a second
    // scrollbar on top of the viewer's own one in the tab view.
    const stage = frame.querySelector<HTMLElement>(".any-viewer-stage");
    if (stage && !stage.classList.contains("no-scroll")) stage.classList.add("fills");
    if (!stage) return;
    // Card-in-tab (format off / unknown type): center the card in the pane —
    // top-aligned looked broken in tall panes (v0.8 实测反馈 #4).
    if (kind === "card") {
      stage.addClass("any-viewer-stage-card");
      return;
    }

    // Restore carried search state once content exists (same file only).
    if (this.search && prevOpen && prevQuery && prevSearchPath === file.path) {
      this.search.setQuery(prevQuery);
      this.search.open();
    }

    // v0.9 navigation bar: thumbnails / page jump / zoom / fullscreen. Mounted
    // AFTER content exists (page counts come from the rendered DOM) and BEFORE
    // the reading-position restore, so zoom is re-applied first and the saved
    // scrollTop (recorded at that zoom) still lands on the same spot.
    // Deep links pass `mem === undefined` — locate wins over remembered state.
    let navArmed = false;
    this.nav = createViewerNav({
      kind,
      stage,
      host: this.contentEl,
      anchor: body,
      T: t(s),
      // 目录 mode entries (docx headings / Pages h1-h6) — built from the SAME
      // rendered stage the thumbnails come from, so both rail modes share
      // data. Sheet-like kinds (xlsx / Numbers) opt out entirely: sheet names
      // already live in the tab bar, so neither rail mode applies there.
      outline: () => getRenderer(kind).buildOutline?.(stage) ?? [],
      initialSideWidth: this.sideWidth,
      onSideWidthChange: (width) => {
        this.sideWidth = width;
      },
      // Pane-header functions moved into the navbar (v0.9.2 反馈 ④, 图3):
      // search / reload / open-with-system-app / copy-as-markdown.
      actions: [
        ...(searchSupported
          ? [{
              id: "search",
              icon: "search",
              label: t(s).searchToggle,
              onClick: () => {
                if (!this.search) return;
                if (this.search.isOpen()) this.search.close();
                else this.search.open();
              },
            }]
          : []),
        // html reading/source toggle joins the navbar too (v0.9 反馈 ④) — the
        // toggle re-renders the view, so the icon/label here is fresh per render
        ...(kind === "html"
          ? [{
              id: "view-source",
              icon: this.htmlSourceMode ? "book-open" : "code",
              label: this.htmlSourceMode ? t(s).viewReading : t(s).viewSource,
              onClick: () => {
                this.htmlSourceMode = !this.htmlSourceMode;
                if (this.file) void this.render(this.file);
              },
            }]
          : []),
        { id: "reload", icon: "refresh-cw", label: paneT.reload, onClick: () => void this.render(file) },
        { id: "external", icon: "external-link", label: paneT.openWithSystemApp, onClick: () => openFileExternally(this.plugin, file) },
        ...(ext === "docx"
          ? [{ id: "copy-md", icon: "copy", label: paneT.copyAsMarkdown, onClick: () => void copyDocxAsMarkdown(this.plugin, file) }]
          : []),
      ],
      // Deep-link builder: only paged kinds with a page grammar get the action
      // (docx/pptx/keynote share `#page=N`; Pages flow docs and sheets do not).
      linkToPage: PAGE_FRAGMENT_KINDS.has(kind)
        ? (page: number) => `[[${linktextFor(this.app, file, file.path)}#page=${page}]]`
        : undefined,
      onChange: (state) => {
        if (!navArmed) return; // initial restore must not overwrite the memory
        const surface = getRenderer(kind).scrollSurface?.(stage) ?? stage;
        this.plugin.noteReadingPosition(file.path, { scroll: surface.scrollTop, zoom: state.zoom });
      },
    }) ?? undefined;
    // Zoom only: the page follows the restored scroll, so nothing jumps.
    // Deep-link opens anchor at the top so locate + zoom don't drift (Z2.4).
    this.nav?.restore({ zoom: mem?.zoom }, !!this.pendingLocate);
    navArmed = true;

    // Re-run an open search when a sheet switch rebuilds the stage content,
    // and record reading positions while scrolling — both via explicit
    // per-render teardown (register() would hold the cleanup until view
    // close while the stage dies on the next render).
    const teardown: Array<() => void> = [];
    if (kind === "sheet" || kind === "numbers") {
      const onContentReplaced = () => {
        if (this.search?.isOpen()) this.search.rerun();
        // A sheet switch rebuilds the stage content — re-read the page count
        // and re-sync the toolbar against the new table.
        this.nav?.refresh();
      };
      stage.addEventListener("any-viewer-content-replaced", onContentReplaced);
      teardown.push(() => stage.removeEventListener("any-viewer-content-replaced", onContentReplaced));
    }

    // Reading-position memory — TAB channel only (embeds never participate).
    // Reading-position memory — TAB channel only (embeds never participate).
    // Normal open with a saved position: DON'T silently jump (v0.8 实测反馈
    // 视频-网站式续读) — open at the top and float a resume bar; the user
    // decides whether to jump back. Deep-link opens locate instead (locate
    // wins) and never touch memory. memorySheet still restores the active
    // worksheet at render time — that's "which sheet", not "where you were".
    if (!this.pendingLocate && !frame.dataset.avRenderFailed) {
      if (mem && mem.scroll >= RESUME_BAR_MIN_SCROLL) {
        // sheet 记忆已由 renderFileInto 的 memorySheet 恢复；滚动位置改为提示条
        this.showResumeBar(kind, stage, file, mem);
      } else {
        this.restoreReadingPosition(kind, stage, mem);
      }
    }
    teardown.push(this.trackReadingPosition(kind, stage, file, this.pendingLocate ? Date.now() + 1500 : 0));
    teardown.push(() => {
      this.nav?.destroy();
      this.nav = undefined;
    });
    this.detachStageListeners = () => {
      for (const fn of teardown) fn();
    };
  }

  /**
   * Video-site style resume prompt (v0.8 实测反馈): a floating pill at the
   * bottom of the pane — "上次阅读至 N%，点击跳转" + close. Jumping calls
   * restoreReadingPosition (renderer-specific override honored); scrolling
   * the document dismisses the bar (the user has taken control).
   */
  private showResumeBar(kind: RenderKind, stage: HTMLElement, file: TFile, mem: ReadingPosition): void {
    this.dismissResumeBar();
    const renderer = getRenderer(kind);
    const surface = renderer.scrollSurface ? renderer.scrollSurface(stage) : stage;
    const T = t(this.plugin.settings);
    const bar = this.contentEl.createDiv({ cls: "any-viewer-resume-bar" });
    this.resumeBar = bar;

    const max = surface ? surface.scrollHeight - surface.clientHeight : 0;
    const percent = surface && max > 0 ? Math.min(100, Math.max(0, Math.round((mem.scroll / max) * 100))) : null;
    // 读到 100% 的文档无需续读提示（已读完）；无法测量时仍展示纯文字版
    if (percent === 100) return;

    const dismiss = (): void => {
      bar.remove();
      if (this.resumeBar === bar) this.resumeBar = null;
      window.clearTimeout(this.resumeBarTimer);
    };
    this.resumeBarTimer = window.setTimeout(dismiss, 15000);

    const jump = bar.createSpan({ cls: "any-viewer-resume-jump", text: T.resumeJump(percent) });
    jump.setAttribute("role", "button");
    jump.setAttribute("tabindex", "0");
    jump.addEventListener("click", () => {
      dismiss();
      this.restoreReadingPosition(kind, stage, mem);
    });
    jump.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      dismiss();
      this.restoreReadingPosition(kind, stage, mem);
    });
    const close = bar.createSpan({ cls: "any-viewer-resume-close clickable-icon" });
    close.appendChild(getIcon("x") as unknown as HTMLElement);
    close.addEventListener("click", dismiss);

    // taking control of the scroll position dismisses the bar
    if (surface) surface.addEventListener("scroll", dismiss, { passive: true });
  }

  private dismissResumeBar(): void {
    this.resumeBar?.remove();
    this.resumeBar = null;
    window.clearTimeout(this.resumeBarTimer);
  }

  /** Apply a remembered reading position (fragment-free tab open only). */
  private restoreReadingPosition(kind: RenderKind, stage: HTMLElement, mem: ReadingPosition | undefined): void {
    if (!mem || mem.scroll <= 0) return;
    const renderer = getRenderer(kind);
    if (renderer.restorePosition) {
      renderer.restorePosition(stage, mem);
      return;
    }
    const surface = renderer.scrollSurface ? renderer.scrollSurface(stage) : stage;
    if (surface) surface.scrollTop = mem.scroll;
  }

  /** Record the scroll position (debounced) + active worksheet while reading.
   *  Returns the teardown for the per-render listener cleanup. */
  /**
   * Record the scroll position (debounced) + active worksheet while reading.
   * `guardUntil`: deep-link opens pass a timestamp — scroll events fired by
   * the locate jump itself are ignored while the guard is active, so the
   * fragment position does not overwrite the remembered reading position;
   * genuine scrolling after the jump records normally.
   */
  private trackReadingPosition(kind: RenderKind, stage: HTMLElement, file: TFile, guardUntil = 0): () => void {
    const renderer = getRenderer(kind);
    const surface = renderer.scrollSurface ? renderer.scrollSurface(stage) : stage;
    // null = the kind scrolls somewhere memory cannot reach (html iframe).
    if (!surface) return () => {};
    let timer: number | undefined;
    const onScroll = () => {
      if (Date.now() < guardUntil) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        this.plugin.noteReadingPosition(file.path, {
          scroll: surface.scrollTop,
          sheet: renderer.positionHint?.(stage)?.sheet,
        });
      }, 500);
    };
    surface.addEventListener("scroll", onScroll, { passive: true });
    return () => surface.removeEventListener("scroll", onScroll);
  }
}
