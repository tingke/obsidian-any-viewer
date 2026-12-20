/**
 * Shared viewer navigation chrome (v0.9) — the PDF-toolbar affordances every
 * paged or large preview deserves, wired through one format-neutral layer:
 *
 *   · sidebar          — thumbnails AND outline in ONE rail (mode switch via
 *                        the toolbar dropdown, drag-resizable, optional
 *                        follow-current highlighting), like the native PDF
 *                        reader's combined thumbnail/outline drawer
 *   · page jump        — "N / M" field + prev/next + scroll tracking
 *   · zoom             — in / out / actual size; fit width/height live in the
 *                        zoom dropdown with checkmarks (the check promises the
 *                        fit stays locked across pane resizes)
 *   · fullscreen       — zoom dropdown + `F`
 *
 * Kind specifics live in the adapters below — a page is whatever that format
 * calls a page (docx section, pptx slide wrapper, keynote .av-slide, Pages
 * .av-page). Zoom applies the CSS `zoom` property to each PAGE — layout zoom,
 * so text re-rasterises crisply and scroll metrics stay honest; the wrappers
 * around the pages are flex-centred, which keeps a zoomed page centred and
 * lets it overflow the pane exactly like the native PDF viewer.
 *
 * The toolbar mounts in the TAB channel only (view.ts). Inline embeds stay
 * chrome-free — they honour the size syntax and never own the pane.
 */
import { Menu } from "obsidian";
import { getIcon } from "obsidian";
import type { Dict } from "./i18n";
import { getRenderer, type OutlineEntry, type RenderKind } from "./renderers";

/** Zoom ladder — familiar PDF-viewer stops; 1 = 100%. */
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

/** Thumbnails are DOM clones: cap the count and the node budget so a huge
 *  deck cannot turn the rail into a memory problem. Over either cap the rail
 *  falls back to a numbered list (still clickable). */
const THUMB_MAX = 60;
const THUMB_NODE_BUDGET = 6000;

/** Sidebar width clamp (px) for the drag grip. */
const SIDE_MIN_WIDTH = 140;
const SIDE_MAX_WIDTH = 480;
const SIDE_DEFAULT_WIDTH = 224;

/** Page-count retry window (~3s at 60fps) — pptx builds slides incrementally. */
const REFRESH_FRAMES = 180;

export type SideMode = "thumbnails" | "outline";
/** A locked fit mode: re-applied on pane resize until the user zooms freely. */
export type FitMode = "width" | "height";

interface PageAdapter {
  /** Page elements in document order (empty → the kind has no paging). */
  pages: (stage: HTMLElement) => HTMLElement[];
  /**
   * Elements that receive the CSS zoom. Zoom goes on the PAGE (or the sheet
   * block), never on the stage: scaling the stage would scale the scroll
   * viewport itself instead of the content inside it.
   */
  zoomTargets: (stage: HTMLElement) => HTMLElement[];
}

function all(stage: HTMLElement, selector: string): HTMLElement[] {
  return Array.from(stage.querySelectorAll<HTMLElement>(selector));
}

const ADAPTERS: Partial<Record<RenderKind, PageAdapter>> = {
  docx: {
    pages: (stage) => all(stage, ".docx-wrapper > section.docx"),
    zoomTargets: (stage) => all(stage, ".docx-wrapper > section.docx"),
  },
  pptx: {
    // pptx-preview stacks one wrapper per slide inside its own scroller.
    pages: (stage) => all(stage, ".pptx-preview-slide-wrapper"),
    // Zoom the slides, never the scroller: its inline height is the viewport,
    // so scaling it would shrink the visible area instead of the page.
    zoomTargets: (stage) => all(stage, ".pptx-preview-slide-wrapper"),
  },
  keynote: {
    pages: (stage) => all(stage, ".any-viewer-keynote .av-slide"),
    zoomTargets: (stage) => all(stage, ".any-viewer-keynote .av-slide"),
  },
  pages: {
    pages: (stage) => all(stage, ".any-viewer-pages .av-page"),
    zoomTargets: (stage) => all(stage, ".any-viewer-pages .av-page"),
  },
  sheet: {
    pages: () => [],
    zoomTargets: (stage) => all(stage, ".any-viewer-sheet-content"),
  },
  numbers: {
    pages: () => [],
    zoomTargets: (stage) => all(stage, ".any-viewer-numbers"),
  },
  text: {
    pages: () => [],
    zoomTargets: (stage) => all(stage, ".any-viewer-text"),
  },
  html: {
    // The iframe document is a separate realm — CSS zoom on the element does
    // not scale it. Zoom crosses the sandbox as a postMessage instead.
    pages: () => [],
    zoomTargets: () => [],
  },
};

/** Live navigation state (not persisted: the page follows the scroll). */
export interface ViewerNavState {
  zoom: number;
  /** 1-based page; 0 when the kind has no paging. */
  page: number;
}

export interface ViewerNavOptions {
  kind: RenderKind;
  /** Content stage (`.any-viewer-stage`). */
  stage: HTMLElement;
  /** Pane root that hosts the toolbar (`.any-viewer-view`). */
  host: HTMLElement;
  /** Sibling the toolbar is inserted BEFORE (the view body). */
  anchor: HTMLElement;
  T: Dict;
  /** Outline entries for the 目录 mode (lazy; empty → the mode stays hidden). */
  outline?: () => OutlineEntry[];
  /**
   * Right-side action buttons (v0.9.2: the pane-header functions moved into
   * the navbar — search / reload / open external / copy-as-markdown).
   */
  actions?: Array<{ id: string; icon: string; label: string; onClick: () => void }>;
  /** Session-persisted sidebar width (drag grip). */
  initialSideWidth?: number;
  onChange?: (state: ViewerNavState) => void;
  /** Session-persist the dragged sidebar width. */
  onSideWidthChange?: (width: number) => void;
  /** Build a deep link to a page (null when the kind has no page syntax). */
  linkToPage?: (page: number) => string | null;
}

export interface ViewerNavController {
  el: HTMLElement;
  /** Apply remembered state to freshly rendered content (zoom is persisted;
   *  a page hint is honoured only when the caller has nothing better).
   *  `anchorTop`: deep-link opens anchor the zoom at the viewport top. */
  restore(state: Partial<ViewerNavState> | undefined, anchorTop?: boolean): void;
  /** Re-read page counts (pptx slides settling, sheet switches) + refresh rail. */
  refresh(): void;
  destroy(): void;
  getState(): ViewerNavState;
  /** Whether the kind exposes paging (thumbnail mode / page field). */
  hasPages(): boolean;
  /** Whether the kind supplies outline entries (目录 mode). */
  hasOutline(): boolean;
  /** Toggle the sidebar (last used mode; command entry point). */
  toggleSide(): void;
  /** Open the sidebar in a specific mode (menu item entry point). */
  showSide(mode: SideMode): void;
  /** Step the page index; returns false when the kind has no pages. */
  stepPage(dir: 1 | -1, smooth?: boolean): boolean;
  /** Jump to an absolute 1-based page (clamped). */
  goToPage(page: number): void;
  /** Set an absolute zoom factor (clamped to the ladder's range). */
  setZoom(z: number): void;
  /** Step the zoom ladder. */
  zoomStep(dir: 1 | -1): void;
  /** Lock a fit mode (menu item); re-applied on pane resize. */
  setFit(mode: FitMode): void;
  /** Enter/leave fullscreen (keyboard parity with the menu item). */
  toggleFullscreen(): void;
}

function iconButton(cls: string, label: string, icon: string): HTMLButtonElement {
  const btn = createEl("button", { cls: `clickable-icon ${cls}`, attr: { "aria-label": label, type: "button" } });
  const node = getIcon(icon);
  if (node) btn.appendChild(node);
  return btn;
}

function menuButton(cls: string, label: string, icon: string): HTMLButtonElement {
  // Chevron that only opens a Menu — distinguishable from an action button.
  const btn = createEl("button", { cls: `clickable-icon ${cls}`, attr: { "aria-label": label, type: "button" } });
  const node = getIcon(icon);
  if (node) btn.appendChild(node);
  return btn;
}

/** Push a zoom factor into the sandboxed html frame (opaque origin → message). */
function postHtmlZoom(frame: HTMLIFrameElement, zoom: number): void {
  frame.dataset.avHtmlZoom = String(zoom);
  frame.contentWindow?.postMessage({ type: "any-viewer-html-zoom", zoom }, "*");
}

/** Fixed mini-page width (px) — the wrapping grid reflows columns around it. */
const THUMB_BOX_WIDTH = 104;

function clampZoom(z: number): number {
  if (!Number.isFinite(z) || z <= 0) return 1;
  return Math.min(Math.max(z, 0.25), 5);
}

/** Would cloning every page stay inside the node budget? */
function cloneBudget(pages: HTMLElement[]): boolean {
  let nodes = 0;
  for (const page of pages) {
    nodes += 1 + page.querySelectorAll("*").length;
    if (nodes > THUMB_NODE_BUDGET) return false;
  }
  return true;
}

/**
 * Mount the navigation toolbar (+ combined sidebar) for one render. Returns
 * null when the kind offers neither paging nor zoom (card fallback, empty deck).
 */
export function createViewerNav(opts: ViewerNavOptions): ViewerNavController | null {
  const { kind, stage, T } = opts;
  const adapter = ADAPTERS[kind];
  if (!adapter) return null;

  // Destructured up front: TS cannot narrow `adapter` through the closures below.
  const { pages: pagesOf, zoomTargets: zoomTargetsOf } = adapter;
  const htmlFrame = kind === "html" ? stage.querySelector<HTMLIFrameElement>("iframe.any-viewer-html-frame") : null;
  const supportsPages = pagesOf(stage).length > 0;
  const supportsZoom = zoomTargetsOf(stage).length > 0 || !!htmlFrame;
  if (!supportsPages && !supportsZoom) return null;

  const outlineEntries = opts.outline ?? ((): OutlineEntry[] => []);
  const renderer = getRenderer(kind);
  const scroller = (): HTMLElement => (renderer.scrollSurface ? renderer.scrollSurface(stage) : stage) ?? stage;

  // Always mount at 100% / page 1; `restore()` pushes the remembered state
  // through the same code path the buttons use (a pre-seeded zoom would be
  // skipped by applyZoom's no-op guard and never reach the DOM).
  let zoom = 1;
  let page = 1;
  let pageTotal = pagesOf(stage).length;
  let sideOpen = false;
  let sideMode: SideMode = "thumbnails";
  let fitMode: FitMode | null = null;
  let followCurrent = true;
  let sideWidth = Math.min(Math.max(opts.initialSideWidth ?? SIDE_DEFAULT_WIDTH, SIDE_MIN_WIDTH), SIDE_MAX_WIDTH);

  // ---------------------------------------------------------------- toolbar
  const el = createDiv({ cls: "any-viewer-navbar" });

  // Sidebar cluster: the toggle flips the rail in its LAST mode; the chevron
  // opens the native-style menu (缩略图 / 目录 + follow-current toggle).
  const sideToggle = iconButton("any-viewer-nav-side-toggle", T.navThumbnails, "layout-grid");
  const sideMenuBtn = menuButton("any-viewer-nav-side-menu", T.navSideMenu, "chevron-down");
  el.append(sideToggle, sideMenuBtn);

  // Zoom cluster: flat −/%/+ plus a chevron menu holding the fit modes with
  // checkmarks (适应宽度 ✓ …), actual size and fullscreen — 图3 layout.
  const zoomGroup = el.createDiv({ cls: "any-viewer-nav-group any-viewer-nav-zoom" });
  const zoomOutBtn = iconButton("any-viewer-nav-zoom-out", T.navZoomOut, "zoom-out");
  const zoomLabelEl = zoomGroup.createSpan({ cls: "any-viewer-nav-zoom-label", text: "100%" });
  const zoomInBtn = iconButton("any-viewer-nav-zoom-in", T.navZoomIn, "zoom-in");
  const zoomMenuBtn = menuButton("any-viewer-nav-zoom-menu", T.navZoomMenu, "chevron-down");
  zoomGroup.append(zoomOutBtn, zoomLabelEl, zoomInBtn, zoomMenuBtn);

  // Page cluster: ◀ N/M ▶ (hidden for unpaged kinds).
  const navGroup = el.createDiv({ cls: "any-viewer-nav-group any-viewer-nav-pages" });
  const prevBtn = iconButton("any-viewer-nav-prev", T.navPrevPage, "chevron-left");
  navGroup.appendChild(prevBtn);
  const field = navGroup.createDiv({ cls: "any-viewer-nav-field" });
  const pageInput = field.createEl("input", {
    cls: "any-viewer-nav-input",
    attr: { type: "text", inputmode: "numeric", spellcheck: "false", "aria-label": T.navPageInput },
  });
  const pageTotalEl = field.createSpan({ cls: "any-viewer-nav-total", text: "/ 0" });
  const nextBtn = iconButton("any-viewer-nav-next", T.navNextPage, "chevron-right");
  navGroup.appendChild(nextBtn);

  const actions = el.createDiv({ cls: "any-viewer-nav-group any-viewer-nav-actions" });
  // Pane-header functions moved here (v0.9.2, 图3): search / reload / open
  // external / copy-as-markdown — supplied by the view as plain callbacks.
  for (const action of opts.actions ?? []) {
    const btn = iconButton(`any-viewer-nav-act-${action.id}`, action.label, action.icon);
    btn.addEventListener("click", action.onClick);
    actions.appendChild(btn);
  }
  // Deep link to the page on screen — reuses the `#page=N` fragment grammar,
  // so what gets copied is exactly what the embed syntax accepts.
  const linkBtn = iconButton("any-viewer-nav-link", T.navCopyPageLink, "link-2");
  actions.appendChild(linkBtn);
  linkBtn.toggleClass("any-viewer-hidden", !opts.linkToPage);

  opts.host.insertBefore(el, opts.anchor);

  // -------------------------------------------------------------- sidebar
  // ONE rail for thumbnails AND outline (native-PDF-style drawer). The body
  // swaps content per mode; the grip on the right edge drag-resizes it.
  const side = createDiv({ cls: "any-viewer-side any-viewer-hidden" });
  const sideHead = side.createDiv({ cls: "any-viewer-side-head" });
  const sideTitle = sideHead.createSpan({ cls: "any-viewer-side-title" });
  const sideClose = iconButton("any-viewer-side-close", T.navCloseThumbnails, "x");
  sideHead.appendChild(sideClose);
  const sideBody = side.createDiv({ cls: "any-viewer-side-body" });
  const thumbList = sideBody.createDiv({ cls: "any-viewer-thumb-list" });
  const outlineList = sideBody.createDiv({ cls: "any-viewer-outline-list any-viewer-hidden" });
  const grip = side.createDiv({ cls: "any-viewer-side-grip" });
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-label", T.navResizeSidebar);
  grip.setAttribute("aria-orientation", "vertical");
  // The view body lays its children in a row while the rail is open — same
  // mechanism as the old outline sidebar (v0.6 M1).
  opts.anchor.insertBefore(side, opts.anchor.firstChild);
  applySideWidth();

  let lastZoom = 1;

  // ------------------------------------------------------------------ zoom
  function applyZoomLabel(): void {
    zoomLabelEl.setText(`${Math.round(zoom * 100)}%`);
    zoomInBtn.toggleClass("is-disabled", zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]);
    zoomOutBtn.toggleClass("is-disabled", zoom <= ZOOM_STEPS[0]);
  }

  /**
   * Write the scale onto every page. Nothing else needs compensating: the
   * wrappers are flex-centred and overflow naturally, so pages stay centred
   * and a zoomed page scrolls inside the pane like the native PDF viewer.
   */
  function layoutCompensation(): void {
    if (htmlFrame) return;
    for (const node of zoomTargetsOf(stage)) node.setCssProps({ zoom: String(zoom) });
  }

  /**
   * Scale every zoom target and keep the anchor point still, so stepping zoom
   * does not throw the reader to another part of the page. `anchor` is a
   * viewport-relative point (default: the viewport centre — the keyboard /
   * button path); the wheel path passes the cursor position.
   */
  function applyZoom(next: number, anchor?: { vx: number; vy: number }): void {
    const target = clampZoom(next);
    if (Math.abs(target - zoom) < 1e-4) {
      applyZoomLabel();
      return;
    }
    const surface = scroller();
    const vx = anchor?.vx ?? surface.clientWidth / 2;
    const vy = anchor?.vy ?? surface.clientHeight / 2;
    // Anchor in UNSCALED content coordinates: the scroller's offsets live in
    // the scaled space, so divide the viewport point back out by the previous
    // zoom, then re-multiply by the new one.
    const anchorX = (surface.scrollLeft + vx) / lastZoom;
    const anchorY = (surface.scrollTop + vy) / lastZoom;
    zoom = target;

    if (htmlFrame) {
      // Cross the sandbox: no same-origin access, so the frame zooms itself.
      postHtmlZoom(htmlFrame, zoom);
    } else {
      layoutCompensation();
      surface.scrollLeft = anchorX * zoom - vx;
      surface.scrollTop = anchorY * zoom - vy;
    }
    lastZoom = zoom;
    applyZoomLabel();
    emit();
  }

  /** Public absolute zoom (keyboard/commands) — same path as the buttons. */
  function setZoom(z: number): void {
    fitMode = null; // an explicit factor un-locks the fit checkmark
    applyZoom(z);
  }

  function zoomStep(dir: 1 | -1): void {
    fitMode = null;
    const next =
      dir > 0
        ? (ZOOM_STEPS.find((z) => z > zoom + 1e-6) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1])
        : ([...ZOOM_STEPS].reverse().find((z) => z < zoom - 1e-6) ?? ZOOM_STEPS[0]);
    applyZoom(next);
  }

  /** Compute and apply the factor for one fit mode (menu + resize re-apply). */
  function applyFit(mode: FitMode): void {
    const surface = scroller();
    const probe = pagesOf(stage)[0] ?? zoomTargetsOf(stage)[0] ?? null;
    if (!probe) return;
    // offsetWidth/Height ignore CSS zoom, so these are the page's NATURAL size
    // at 100% — exactly the basis a fit factor needs.
    const naturalW = probe.offsetWidth || 1;
    const naturalH = probe.offsetHeight || 1;
    // -4 guards against border rounding into a permanent scrollbar.
    applyZoom(mode === "width" ? (surface.clientWidth - 4) / naturalW : (surface.clientHeight - 4) / naturalH);
  }

  /** Lock a fit mode (menu): apply now and keep it across pane resizes. */
  function setFit(mode: FitMode): void {
    fitMode = mode;
    applyFit(mode);
  }

  // ------------------------------------------------------------------ pages
  function emit(): void {
    opts.onChange?.({ zoom, page });
  }

  function syncPageUi(): void {
    pageTotal = pagesOf(stage).length;
    const showPages = pageTotal > 0;
    navGroup.toggleClass("any-viewer-hidden", !showPages);
    // The sidebar serves pages AND outline — hide the toggle only when the
    // kind offers neither (sheet tabs: names already live in the tab bar).
    const hasSideContent = showPages || outlineEntries().length > 0;
    sideToggle.toggleClass("any-viewer-hidden", !hasSideContent);
    sideMenuBtn.toggleClass("any-viewer-hidden", !hasSideContent);
    pageTotalEl.setText(`/ ${pageTotal}`);
    // the field grows with the page count — "8" needs less room than "1200"
    pageInput.style.width = `${Math.max(2, String(Math.max(pageTotal, 1)).length)}ch`;
    if (document.activeElement !== pageInput) pageInput.value = page > 0 ? String(page) : "";
    prevBtn.toggleClass("is-disabled", page <= 1);
    nextBtn.toggleClass("is-disabled", page >= pageTotal);
    syncSideActive();
  }

  function syncSideActive(): void {
    if (sideMode !== "thumbnails") {
      // Outline highlighting happens in updateCurrentOutline (scroll-derived).
      return;
    }
    const items = Array.from(thumbList.children) as HTMLElement[];
    items.forEach((item, i) => item.toggleClass("is-active", i + 1 === page));
    scrollSideTo(items[page - 1]);
  }

  /** Centre `item` in the sidebar's own scroller — NEVER scrollIntoView, which
   *  would also scroll the pane (and the note around it). */
  function scrollSideTo(item: HTMLElement | undefined): void {
    if (!item || !sideOpen) return;
    const top = item.offsetTop - sideBody.clientHeight / 2 + item.offsetHeight / 2;
    sideBody.scrollTop = Math.max(0, top);
  }

  function jumpTo(index: number, smooth = false): void {
    const pages = pagesOf(stage);
    if (!pages.length) return;
    const clamped = Math.min(Math.max(index, 0), pages.length - 1);
    page = clamped + 1;
    // Zoomed-in pages are wider than the pane — keep the horizontal position
    // and force only the vertical axis.
    pages[clamped].scrollIntoView({ block: "start", inline: "nearest", behavior: smooth ? "smooth" : "auto" });
    syncPageUi();
    emit();
  }

  /** The page crossing the upper third of the viewport is the current one. */
  function updateCurrentPage(): void {
    const pages = pagesOf(stage);
    if (!pages.length) return;
    const surface = scroller();
    const threshold = surface.getBoundingClientRect().top + surface.clientHeight * 0.35;
    let current = 1;
    for (const [index, node] of pages.entries()) {
      if (node.getBoundingClientRect().top <= threshold) current = index + 1;
      else break;
    }
    if (current !== page) {
      page = current;
      syncPageUi();
      emit();
    }
    updateCurrentOutline(threshold);
  }

  /** Outline follow-current: the last heading above the viewport threshold.
   *  `force` bypasses the follow-current toggle (search jumps must always
   *  re-highlight). */
  function updateCurrentOutline(threshold: number, force = false): void {
    if (!force && (!followCurrent || sideMode !== "outline" || !outlineVisible())) return;
    // NOTE: outlineEntries() builds FRESH objects on every call — compare by
    // INDEX, never by object identity (identity never matches → no highlight).
    const entries = outlineEntries().map((entry, index) => ({ entry, index }));
    if (!entries.length) return;
    let currentIndex = -1;
    for (const { entry, index } of entries) {
      if (entry.target.getBoundingClientRect().top <= threshold) currentIndex = index;
      else break;
    }
    const items = Array.from(outlineList.children) as HTMLElement[];
    items.forEach((item, i) => item.toggleClass("is-active", i === currentIndex));
    if (currentIndex >= 0) scrollSideTo(items[currentIndex]);
  }

  // -------------------------------------------------------------- thumbnails
  function buildThumbs(): void {
    if (thumbList.childElementCount) return;
    const pages = pagesOf(stage);
    if (!pages.length) return;
    const mode = pages.length > THUMB_MAX || !cloneBudget(pages) ? "numbered" : "clones";
    const railWidth = THUMB_BOX_WIDTH;
    for (const [index, node] of pages.entries()) {
      const item = createDiv({ cls: "any-viewer-thumb-item" });
      const box = item.createDiv({ cls: "any-viewer-thumb-box" });
      item.createDiv({ cls: "any-viewer-thumb-label", text: T.navPageOf(index + 1, pages.length) });
      if (mode === "clones") {
        const naturalW = node.offsetWidth || railWidth;
        const naturalH = node.offsetHeight || naturalW * 1.4;
        const scale = Math.min(railWidth / naturalW, 1);
        const clone = node.cloneNode(true) as HTMLElement;
        // The source page carries real ids (chart <defs>, anchors). A duplicate
        // id in the document could shadow the original, so the proxy is stripped.
        clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
        clone.removeAttribute("id");
        clone.addClass("any-viewer-thumb-clone");
        clone.setCssProps({ width: `${naturalW}px`, height: `${naturalH}px`, transform: `scale(${scale})` });
        box.setCssProps({ height: `${Math.max(20, Math.round(naturalH * scale))}px` });
        box.appendChild(clone);
      } else {
        box.addClass("is-numbered");
        box.setText(String(index + 1));
      }
      item.setAttribute("role", "button");
      item.setAttribute("tabindex", "0");
      const go = (): void => jumpTo(index);
      item.addEventListener("click", go);
      item.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        go();
      });
      thumbList.appendChild(item);
    }
  }

  // ---------------------------------------------------------------- outline
  function buildOutlineList(): void {
    if (outlineList.childElementCount) return;
    for (const entry of outlineEntries()) {
      // indent by heading level via classes (levels clamp to 1–9)
      const item = createDiv({ cls: `any-viewer-outline-item is-lvl-${Math.min(Math.max(entry.level, 1), 9)}` });
      item.createSpan({ cls: "any-viewer-outline-text", text: entry.text });
      if (entry.page) item.createSpan({ cls: "any-viewer-outline-page", text: String(entry.page) });
      item.setAttribute("role", "button");
      item.setAttribute("tabindex", "0");
      const go = (): void => {
        entry.target.scrollIntoView({ block: "start", inline: "nearest" });
        outlineList.querySelectorAll(".is-active").forEach((el) => el.removeClass("is-active"));
        item.addClass("is-active");
      };
      item.addEventListener("click", go);
      item.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        go();
      });
      outlineList.appendChild(item);
    }
  }

  function outlineVisible(): boolean {
    return !outlineList.hasClass("any-viewer-hidden");
  }

  // ------------------------------------------------------------- sidebar
  function applySideWidth(): void {
    side.setCssProps({ width: `${sideWidth}px` });
  }

  function setSideMode(mode: SideMode): void {
    sideMode = mode;
    const isThumbs = mode === "thumbnails";
    thumbList.toggleClass("any-viewer-hidden", !isThumbs);
    outlineList.toggleClass("any-viewer-hidden", isThumbs);
    sideTitle.setText(isThumbs ? T.navThumbnails : T.navOutline);
    if (isThumbs) buildThumbs();
    else buildOutlineList();
  }

  function setSideOpen(open: boolean): void {
    sideOpen = open;
    side.toggleClass("any-viewer-hidden", !open);
    // Only flip the body to its row layout while the rail is actually shown.
    opts.anchor.toggleClass("has-side", open);
    sideToggle.toggleClass("is-active", open);
    if (open) {
      setSideMode(sideMode);
      syncSideActive();
      if (sideMode === "outline") {
        const surface = scroller();
        const threshold = surface.getBoundingClientRect().top + surface.clientHeight * 0.35;
        updateCurrentOutline(threshold);
      }
    }
  }

  /** Sidebar menu (图1): mode radios + follow-current toggle. */
  function openSideMenu(ev: MouseEvent): void {
    const hasOutline = outlineEntries().length > 0;
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(T.navThumbnails)
        .setChecked(sideOpen && sideMode === "thumbnails")
        .onClick(() => {
          if (sideOpen && sideMode === "thumbnails") setSideOpen(false);
          else {
            sideMode = "thumbnails";
            setSideOpen(true);
          }
        })
    );
    if (hasOutline) {
      menu.addItem((item) =>
        item
          .setTitle(T.navOutline)
          .setChecked(sideOpen && sideMode === "outline")
          .onClick(() => {
            if (sideOpen && sideMode === "outline") setSideOpen(false);
            else {
              sideMode = "outline";
              setSideOpen(true);
            }
          })
      );
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle(T.navFollowCurrent)
          .setChecked(followCurrent)
          .onClick(() => {
            followCurrent = !followCurrent;
            if (followCurrent && sideOpen && sideMode === "outline") {
              const surface = scroller();
              const threshold = surface.getBoundingClientRect().top + surface.clientHeight * 0.35;
              updateCurrentOutline(threshold);
            }
          })
      );
    }
    menu.showAtMouseEvent(ev);
  }

  /** Zoom menu (图3): fit modes with checkmarks, actual size, fullscreen. */
  function openZoomMenu(ev: MouseEvent): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(T.navFitWidth)
        .setChecked(fitMode === "width")
        .onClick(() => setFit("width"))
    );
    menu.addItem((item) =>
      item
        .setTitle(T.navFitHeight)
        .setChecked(fitMode === "height")
        .onClick(() => setFit("height"))
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(T.navActualSize)
        .setChecked(fitMode === null && Math.abs(zoom - 1) < 1e-4)
        .onClick(() => setZoom(1))
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(document.fullscreenElement ? T.navExitFullscreen : T.navFullscreen)
        .onClick(() => onFullscreenClick())
    );
    menu.showAtMouseEvent(ev);
  }

  // ------------------------------------------------------------- fullscreen
  const fullscreenTarget = opts.host.closest<HTMLElement>(".workspace-leaf-content") ?? opts.host;
  const onFullscreenClick = (): void => {
    // Fullscreen can be refused (no user gesture, Electron window flags) —
    // swallow the rejection so the pane never logs an unhandled promise.
    const fail = (err: unknown): void => console.warn("[Any Viewer] fullscreen unavailable", err);
    try {
      if (document.fullscreenElement) void document.exitFullscreen().catch(fail);
      else void fullscreenTarget.requestFullscreen?.().catch(fail);
    } catch (err) {
      fail(err);
    }
  };

  // ------------------------------------------------------------ drag resize
  let dragPointerId = -1;
  const onGripPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    dragPointerId = ev.pointerId;
    // Standard pointer capture keeps the drag alive outside the grip (fast
    // swipes, leaving the window) — the same mechanism Obsidian's own
    // resize handles use.
    grip.setPointerCapture(ev.pointerId);
    opts.anchor.addClass("is-resizing-side");
  };
  const onGripPointerMove = (ev: PointerEvent): void => {
    if (ev.pointerId !== dragPointerId) return;
    const frameRect = opts.anchor.getBoundingClientRect();
    // Grip sits at the rail's right edge: pointer x minus frame x = new width.
    const next = Math.min(Math.max(Math.round(ev.clientX - frameRect.x), SIDE_MIN_WIDTH), SIDE_MAX_WIDTH);
    if (next !== sideWidth) {
      sideWidth = next;
      applySideWidth();
    }
  };
  const onGripPointerUp = (ev: PointerEvent): void => {
    if (ev.pointerId !== dragPointerId) return;
    dragPointerId = -1;
    try {
      grip.releasePointerCapture(ev.pointerId);
    } catch {
      /* already released (pointercancel) */
    }
    opts.anchor.removeClass("is-resizing-side");
    opts.onSideWidthChange?.(sideWidth);
  };
  grip.addEventListener("pointerdown", onGripPointerDown);
  grip.addEventListener("pointermove", onGripPointerMove);
  grip.addEventListener("pointerup", onGripPointerUp);
  grip.addEventListener("pointercancel", onGripPointerUp);

  // -------------------------------------------------------------- listeners
  let scrollRaf = 0;
  const onScroll = (): void => {
    if (scrollRaf) return;
    scrollRaf = window.requestAnimationFrame(() => {
      scrollRaf = 0;
      updateCurrentPage();
    });
  };
  const surface = scroller();
  surface.addEventListener("scroll", onScroll, { passive: true });

  // 搜索 → 大纲 (FR 122246): a search jump announces itself from the mark;
  // re-highlight the outline for the new position regardless of the
  // follow-current toggle.
  const onSearchJump = (): void => {
    const rect = surface.getBoundingClientRect();
    updateCurrentOutline(rect.top + surface.clientHeight * 0.35, true);
  };
  stage.addEventListener("any-viewer-search-jump", onSearchJump);

  // ------------------------------------------------------- wheel / pinch zoom
  // Desktop convention (FR 122729): Ctrl/Cmd + wheel zooms; plain wheel keeps
  // its scroll semantics. Trackpad pinch arrives as ctrlKey wheel events in
  // Chromium, so one channel covers both. Cursor-anchored, continuous while
  // gesturing, snapped to the nearest ladder stop when the gesture settles.
  let wheelSnapTimer = 0;
  /** Shared gesture core — fed by the stage wheel listener AND by the
   *  postMessage forwarder for sandboxed HTML frames (wheel does not bubble
   *  out of an opaque-origin iframe, so the iframe forwards it). */
  const zoomByWheel = (deltaY: number, deltaMode: number, clientX: number, clientY: number): void => {
    // Normalise line/page scroll units to roughly pixel scale.
    const dy = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 100 : deltaY;
    // Per-event clamp keeps a single coarse wheel notch from jumping tiers.
    const factor = Math.min(Math.max(Math.exp(-dy * 0.0022), 0.75), 1.33);
    const rect = scroller().getBoundingClientRect();
    fitMode = null; // a free gesture un-locks the fit checkmark
    window.clearTimeout(wheelSnapTimer);
    wheelSnapTimer = window.setTimeout(() => {
      // Light snap: settle onto the nearest ladder stop after the gesture.
      const nearest = ZOOM_STEPS.reduce((a, b) => (Math.abs(b - zoom) < Math.abs(a - zoom) ? b : a));
      if (Math.abs(nearest - zoom) / zoom <= 0.06) applyZoom(nearest, { vx: 0, vy: 0 });
    }, 300);
    applyZoom(zoom * factor, { vx: clientX - rect.left, vy: clientY - rect.top });
  };
  const onWheelZoom = (ev: WheelEvent): void => {
    // Zoom only on the modified gesture; plain wheel keeps scrolling.
    if (!(ev.ctrlKey || ev.metaKey)) return;
    // Never hijack while an editable surface has focus (same waiver list as
    // the keyboard shortcuts).
    const target = ev.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    ev.preventDefault();
    zoomByWheel(ev.deltaY, ev.deltaMode, ev.clientX, ev.clientY);
  };
  surface.addEventListener("wheel", onWheelZoom, { passive: false });
  // HTML sandbox: the iframe can't bubble its wheel here; html.ts re-emits
  // the forwarded gesture as a CustomEvent on the frame element.
  const onHtmlWheel = (ev: Event): void => {
    const d = (ev as CustomEvent<{ deltaY?: number; deltaMode?: number }>).detail;
    if (!d || !Number.isFinite(d.deltaY)) return;
    const rect = scroller().getBoundingClientRect();
    zoomByWheel(d.deltaY ?? 0, d.deltaMode ?? 0, rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  htmlFrame?.addEventListener("any-viewer-html-wheel", onHtmlWheel);

  // A restored zoom must reach the frame's document, which only exists after
  // its srcdoc parses — re-send on every load (source/reading toggles reload it).
  const onFrameLoad = (): void => {
    if (htmlFrame) postHtmlZoom(htmlFrame, zoom);
  };
  if (htmlFrame) {
    htmlFrame.addEventListener("load", onFrameLoad);
    onFrameLoad();
  }

  // Re-apply the LOCKED fit (menu checkmark promise) when the pane resizes;
  // a freely-chosen zoom just re-writes the scale.
  const ro = new ResizeObserver(() => {
    if (fitMode) applyFit(fitMode);
    else layoutCompensation();
  });
  ro.observe(stage);

  sideToggle.addEventListener("click", () => setSideOpen(!sideOpen));
  sideMenuBtn.addEventListener("click", openSideMenu);
  sideClose.addEventListener("click", () => setSideOpen(false));
  zoomMenuBtn.addEventListener("click", openZoomMenu);
  prevBtn.addEventListener("click", () => jumpTo(page - 2));
  nextBtn.addEventListener("click", () => jumpTo(page));
  zoomInBtn.addEventListener("click", () => zoomStep(1));
  zoomOutBtn.addEventListener("click", () => zoomStep(-1));
  zoomLabelEl.addEventListener("click", () => setZoom(1));

  const commitPageInput = (): void => {
    const n = parseInt(pageInput.value, 10);
    if (Number.isFinite(n) && n >= 1) jumpTo(n - 1);
    else syncPageUi();
  };
  pageInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      commitPageInput();
      pageInput.blur();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      syncPageUi();
      pageInput.blur();
    }
  });
  pageInput.addEventListener("blur", commitPageInput);

  const onCopyLink = (): void => {
    const link = opts.linkToPage?.(page) ?? null;
    if (!link) return;
    // Clipboard is permission-gated and absent in some environments; treat it
    // as best-effort so a refusal only logs.
    const done = (): void => {
      linkBtn.addClass("is-confirmed");
      window.setTimeout(() => linkBtn.removeClass("is-confirmed"), 1200);
    };
    try {
      void navigator.clipboard
        ?.writeText(link)
        .then(done, (err) => console.warn("[Any Viewer] clipboard write failed", err));
    } catch (err) {
      console.warn("[Any Viewer] clipboard unavailable", err);
    }
  };
  linkBtn.addEventListener("click", onCopyLink);

  // ------------------------------------------------------------------ mount
  applyZoomLabel();
  syncPageUi();

  function refresh(): void {
    if (sideOpen) {
      if (sideMode === "thumbnails") {
        thumbList.empty();
        buildThumbs();
        syncSideActive();
      } else {
        outlineList.empty();
        buildOutlineList();
      }
    }
    syncPageUi();
    updateCurrentPage();
  }

  // pptx slides appear over several frames; poll briefly, then settle.
  let tries = 0;
  const settle = (): void => {
    const total = pagesOf(stage).length;
    if (total !== pageTotal) syncPageUi();
    if (total > 0 || ++tries > REFRESH_FRAMES) {
      updateCurrentPage();
      return;
    }
    window.requestAnimationFrame(settle);
  };
  settle();

  return {
    el,
    restore(state, anchorTop = false) {
      if (state?.zoom && Number.isFinite(state.zoom) && state.zoom !== zoom) {
        // A remembered zoom is an explicit factor: it clears any fit lock.
        fitMode = null;
        // Deep-link opens (locate) anchor at the viewport TOP: locate put the
        // target at the top, and a centre anchor would drag it away (Z2.4
        // 精度核查 — 非首页缩放状态的定位偏移).
        applyZoom(state.zoom, anchorTop ? { vx: 0, vy: 0 } : undefined);
      }
      if (state?.page && pagesOf(stage).length) jumpTo(state.page - 1);
      syncPageUi();
    },
    refresh,
    destroy() {
      window.cancelAnimationFrame(scrollRaf);
      window.clearTimeout(wheelSnapTimer);
      ro.disconnect();
      surface.removeEventListener("scroll", onScroll);
      surface.removeEventListener("wheel", onWheelZoom);
      stage.removeEventListener("any-viewer-search-jump", onSearchJump);
      grip.removeEventListener("pointerdown", onGripPointerDown);
      grip.removeEventListener("pointermove", onGripPointerMove);
      grip.removeEventListener("pointerup", onGripPointerUp);
      grip.removeEventListener("pointercancel", onGripPointerUp);
      htmlFrame?.removeEventListener("load", onFrameLoad);
      htmlFrame?.removeEventListener("any-viewer-html-wheel", onHtmlWheel);
      side.remove();
      el.remove();
      opts.anchor.removeClass("has-side");
      opts.anchor.removeClass("is-resizing-side");
    },
    getState: () => ({ zoom, page }),
    hasPages: () => pagesOf(stage).length > 0,
    hasOutline: () => outlineEntries().length > 0,
    toggleSide: () => setSideOpen(!sideOpen),
    showSide: (mode) => {
      sideMode = mode;
      setSideOpen(true);
    },
    stepPage(dir, smooth = false) {
      if (!pagesOf(stage).length) return false;
      jumpTo(page - 1 + dir, smooth);
      return true;
    },
    goToPage(target) {
      if (!pagesOf(stage).length) return;
      jumpTo(target - 1, true);
    },
    setZoom,
    zoomStep,
    setFit,
    toggleFullscreen: onFullscreenClick,
  };
}
