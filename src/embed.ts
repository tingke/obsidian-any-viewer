import { MarkdownPostProcessorContext, MarkdownView, Notice, TFile, getIcon } from "obsidian";
import AnyViewerPlugin from "./main";
import { buildFileCard } from "./card";
import { addHeaderAction } from "./chrome";
import { OPEN_END, formatCellRange, parseCssSizeDecls, parseFragment } from "./fragment";
import type { CssSizeDecls } from "./fragment";
import type { ParsedFragment } from "./fragment";
import { EMPTY_DATA, getRenderer, kindForExt, type RenderContext, type RenderIntoOptions, type RenderKind } from "./renderers";
import { hasNativeExtension, isNativeExt, openFileExternally, openFileWithFragment, resolveByBasename } from "./util";
import { toggleHtmlView, currentColorScheme } from "./html";
import { t } from "./i18n";
import type { Dict } from "./i18n";

// The interface itself lives with the renderer classes it feeds.
export type { RenderIntoOptions } from "./renderers";

/** Hard cap for one renderer.run — a hung parse must not block the queue. */
const RENDER_TIMEOUT_MS = 20_000;

/**
 * Embed size pre-check threshold (v0.9.1 Z4): files above this size show an
 * explicit "this may be slow — open in a tab instead" hint BEFORE the render
 * starts, so a big attachment never reads as a frozen pane. The render itself
 * is NOT blocked. Tune here; one constant, one place (task doc Z4).
 */
const EMBED_LARGE_FILE_BYTES = 5_000_000;

/**
 * Grace window for queue cancellation (v0.7 R1): a queued embed whose host has
 * been disconnected for LONGER than this at dequeue time is dropped. Shorter
 * detachments must still render — reading mode detaches/reattaches sections
 * and postprocessor fragments build while detached (13afbd0 lesson).
 */
const QUEUE_GRACE_MS = 3_000;

/** Thrown when a queued render is dropped because its host is gone. */
export class RenderCancelledError extends Error {}

let renderChain: Promise<unknown> = Promise.resolve();

/**
 * Serialize heavy renders. exceljs / docx-preview hold module-level state and
 * can deadlock when many instances parse the same file type concurrently
 * (observed as never-resolving render promises with an empty stage). Embeds
 * queue through this chain; every task is timeout-capped so one stuck render
 * surfaces an error instead of blocking all the others.
 *
 * The timeout only releases the CALLER: the queue slot is held until the
 * underlying render settles. Releasing early on timeout would let two
 * same-type parses run concurrently — the exact deadlock this queue exists
 * to prevent.
 *
 * `alive` (v0.7 R1) is checked at DEQUEUE time: a task that waited longer
 * than QUEUE_GRACE_MS while its host stayed disconnected is cancelled instead
 * of burning CPU + queue time on a viewport nobody is looking at.
 */
function enqueueRender(task: () => Promise<void>, timeoutMs: number, label: string, alive?: () => boolean): Promise<void> {
  const enqueuedAt = Date.now();
  const gate = renderChain.then(() => {}, () => {});
  const spawned = gate.then(() => {
    if (alive && !alive() && Date.now() - enqueuedAt > QUEUE_GRACE_MS) {
      throw new RenderCancelledError(`host disconnected while queued: ${label}`);
    }
    return task();
  });
  // The chain advances only when the UNDERLYING task settles, timeout or not.
  renderChain = spawned.then(() => undefined, () => undefined);
  return withTimeout(spawned, timeoutMs, label);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`render timed out after ${Math.round(ms / 1000)}s: ${label}`)), ms);
    promise.then(
      (v) => {
        window.clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        window.clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Render `file` (of the given kind) into `host`. Shared by embeds and the tab view. */
export async function renderFileInto(plugin: AnyViewerPlugin, host: HTMLElement, file: TFile, kind: RenderKind, opts: RenderIntoOptions = {}): Promise<void> {
  const app = plugin.app;
  const T = t(plugin.settings);
  const frag = opts.frag;
  const renderer = getRenderer(kind);
  host.empty();
  host.addClass("any-viewer-frame");

  if (opts.showHeader !== false) {
    const header = host.createDiv({ cls: "any-viewer-header" });
    const icon = getIcon("file");
    if (icon) {
      const iconWrap = header.createDiv({ cls: "any-viewer-header-icon" });
      iconWrap.appendChild(icon as unknown as HTMLElement);
    }
    const title = header.createDiv({ cls: "any-viewer-header-title", text: file.name });
    const badge = fragmentBadgeText(frag, T);
    if (badge) title.createSpan({ cls: "any-viewer-header-badge", text: badge });
    title.addClass("is-clickable");
    title.setAttribute("role", "button");
    title.setAttribute("tabindex", "0");
    title.setAttribute("aria-label", T.clickToOpenInTab);
    // Opening the tab LOCATES: the tab renders the full file and jumps to the
    // fragment position (page N / sheet / range start / element anchor),
    // while the inline embed itself stays clipped to the fragment.
    const openInTab = () => void openFileWithFragment(app, file, frag);
    // stopPropagation: the title is embed chrome too — without it Obsidian's
    // span-level embed handler fires on top of ours (same-file duplicate tab).
    title.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openInTab();
    });
    title.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      ev.stopPropagation();
      openInTab();
    });

    addHeaderAction(header, {
      icon: "file-output",
      label: T.openInTab,
      onClick: () => void openFileWithFragment(app, file, frag),
    });

    addHeaderAction(header, {
      icon: "external-link",
      label: T.openWithSystemApp,
      onClick: () => openFileExternally(plugin, file),
    });
  }

  const stage = host.createDiv({ cls: "any-viewer-stage" });
  stage.setAttribute("aria-live", "polite");
  // v0.9.1 Z3: CSS declaration sizes go onto the stage container (verbatim
  // values; explicit height wins over auto-fit by feeding the height path
  // below). Tab views never receive cssSizes — the syntax is embed-only.
  for (const d of opts.cssSizes?.decls ?? []) {
    stage.setCssProps({ [d.prop]: d.value });
  }
  // HTML embeds get the source/reading toggle in the header (v0.6 T3.1); the
  // tab view carries the same toggle in its pane toolbar (view.ts).
  if (kind === "html" && opts.showHeader !== false) {
    const headerEl = host.querySelector<HTMLElement>(".any-viewer-header");
    const btn = headerEl?.querySelector<HTMLButtonElement>(".any-viewer-html-toggle");
    if (headerEl && !btn) {
      const toggle = addHeaderAction(headerEl, {
        icon: "code",
        label: T.viewSource,
        onClick: () => {
          if (toggle.dataset.busy === "1") return;
          toggle.dataset.busy = "1";
          void toggleHtmlView(plugin, stage, file, toggle, T, {
            allowScripts: opts.allowScripts,
            heightHint: opts.heightHint,
            maxHeight: opts.maxHeight,
            // preserve the embed's `#元素id` extraction across the toggle
            extractElement: opts.frag?.type === "element" ? opts.frag.id : undefined,
            colorScheme: currentColorScheme(app),
          }).finally(() => {
            delete toggle.dataset.busy;
          });
        },
      });
      toggle.addClass("any-viewer-html-toggle");
    }
  }
  // The card width is applied to the outer embed span (has-width); content keeps
  // its natural size and scrolls inside. pptx & html manage their own scrolling.
  const effectiveHeight = opts.heightHint ?? opts.maxHeight;
  const selfScrolling = kind === "pptx" || kind === "html";
  if (!selfScrolling && (effectiveHeight || opts.widthHint)) {
    if (effectiveHeight) stage.style.maxHeight = `${effectiveHeight}px`;
    stage.addClass("is-scrollable");
  }

  const ctx: RenderContext = { plugin, host, stage, file, data: EMPTY_DATA, frag, opts };
  if (!renderer.needsBinary) {
    // Card kinds draw straight from the file metadata — no bytes to read.
    await renderer.render(ctx);
    return;
  }

  const loading = stage.createDiv({ cls: "any-viewer-loading", text: T.loading });
  stage.setAttribute("aria-busy", "true");
  // Z4: explicit degradation hint for large embeds — appears BEFORE the heavy
  // parse (no kind dispatch; size is a generic property), disappears when the
  // render settles. Render proceeds regardless; tabs/deep links never show it.
  let sizeNote: HTMLElement | null = null;
  if (file.stat.size > EMBED_LARGE_FILE_BYTES) {
    sizeNote = host.createDiv({ cls: "any-viewer-size-note" });
    sizeNote.createSpan({ cls: "any-viewer-size-note-text", text: T.sizeNoteSlow });
    const openBtn = sizeNote.createEl("button", {
      cls: "any-viewer-size-note-open",
      text: T.sizeNoteOpenTab,
      attr: { type: "button" },
    });
    openBtn.addEventListener("click", () => void openFileWithFragment(app, file, frag));
    host.insertBefore(sizeNote, stage);
  }
  // Flicker fix (v0.8 user feedback): re-takeover after Obsidian rebuilds a
  // note's sections (tab switch back, scrolling in windowed reading mode)
  // re-runs every embed — the `empty()` + spinner phase flashes white on an
  // otherwise finished note. A quiet skeleton (no text) reads as layout, not
  // as a reload; the spinner stays for the FIRST render only.
  const reTakeover = host.dataset.avRendered === "1";
  if (reTakeover) loading.addClass("any-viewer-loading-quiet");
  // Double-click anywhere on the embed content opens the file in a tab (locate
  // mode) — except while an HTML embed is in source mode: there double-click is
  // word selection for copying, and used to spawn a stray tab (v0.6.1).
  // Text kinds (txt) declare the same exemption up front (v0.8 G1).
  if (renderer.dblclickOpensTab) {
    stage.addEventListener("dblclick", () => {
      if (stage.dataset.htmlSource === "1") return;
      void openFileWithFragment(app, file, frag);
    });
  }

  try {
    const data = await app.vault.readBinary(file);
    // Tab views are user-initiated singletons and jump ahead of the shared
    // queue; inline embeds serialize so same-type parses never deadlock.
    const run = () => renderer.render({ ...ctx, data });
    if (ctx.opts.direct) await withTimeout(run(), RENDER_TIMEOUT_MS, `${file.name} (${kind})`);
    else await enqueueRender(run, RENDER_TIMEOUT_MS, `${file.name} (${kind})`, () => host.isConnected);
    if (ctx.opts.locate) renderer.locate?.({ ...ctx, data });
  } catch (err) {
    // v0.7 R1: dropped while queued — the embed left the viewport/pane during
    // the whole wait. Leave the empty frame in place (removing it would re-trigger
    // the takeover guard and churn the queue); no error card. Recovery is a
    // note reload / pane re-render (test-note-v0.7.md TC-37).
    if (err instanceof RenderCancelledError) {
      loading.remove();
      sizeNote?.remove();
      return;
    }
    console.error("[Any Viewer] render failed:", err);
    loading.remove();
    // A timed-out (or late-failing) render still holds a reference to `stage`
    // and writes into it whenever the underlying parse eventually completes.
    // Swap in a fresh stage so the error card owns the visible surface and
    // stale writes land in a detached node instead.
    stage.remove();
    const errStage = host.createDiv({ cls: "any-viewer-stage" });
    errStage.setAttribute("aria-busy", "false");
    const errBox = errStage.createDiv({ cls: "any-viewer-error", text: T.renderFailed(String((err as Error)?.message ?? err)) });
    errBox.appendChild(buildFileCard(plugin, file, { headerShown: opts.showHeader !== false }));
    // Failure marker: the tab view suppresses the resume toast for files
    // that never rendered.
    host.dataset.avRenderFailed = "1";
    return;
  }
  // Keep the spinner through the queued wait and the parse itself.
  loading.remove();
  sizeNote?.remove();
  stage.setAttribute("aria-busy", "false");
  // Mark the host as rendered: a later rebuild of this note (tab switch back,
  // windowed reading re-entry) renders quietly instead of flashing a spinner.
  host.dataset.avRendered = "1";
}

/** Short badge text for the embed header title ("第 3–10 页" / "Sheet2 · A1:D10"). */
function fragmentBadgeText(frag: ParsedFragment | undefined, T: Dict): string | null {
  if (!frag) return null;
  switch (frag.type) {
    case "pages":
      if (frag.end === OPEN_END) return T.fragmentPageOpenBadge(frag.start);
      return frag.end > frag.start ? T.fragmentPageRangeBadge(frag.start, frag.end) : T.fragmentPageBadge(frag.start);
    case "sheet":
      return T.fragmentSheetBadge(frag.name);
    case "sheetRange": {
      const prefix = frag.sheet ? `${frag.sheet} · ` : "";
      const rangeText = frag.isRowForm
        ? T.fragmentRowsBadge(frag.range.sr, frag.range.er)
        : formatCellRange(frag.range);
      return T.fragmentRangeBadge(`${prefix}${rangeText}`);
    }
    case "element":
      return T.fragmentElementBadge(frag.id);
    case "heading":
      return T.fragmentHeadingBadge(frag.text);
    case "lines":
      return T.fragmentLinesBadge(frag.start, frag.end);
  }
}

/** Not-yet-claimed embed chips — shared by the sweep and its mutation pre-filter. */
const UNCLAIMED_EMBED_SELECTOR = "[class*='internal-embed']:not(.any-viewer-done)";

/** True when any mutation added a node that contains (or is) an unclaimed chip. */
function hasAddedEmbedSpan(mutations: MutationRecord[]): boolean {
  for (const mutation of mutations) {
    for (const node of Array.from(mutation.addedNodes)) {
      // Text nodes can't carry chips; only elements matter.
      if (!(node.instanceOf(HTMLElement))) continue;
      if (node.matches(UNCLAIMED_EMBED_SELECTOR) || node.querySelector(UNCLAIMED_EMBED_SELECTOR)) return true;
    }
  }
  return false;
}

/**
 * Turns `![[file.docx]]`-style internal embeds of non-native file types into previews.
 *
 * Obsidian resolves internal embeds asynchronously AFTER markdown post processors
 * run, and rewrites the span content with its default chip. So instead of
 * replacing content immediately, we wait until Obsidian has finished (span gets
 * `is-loaded` / child elements), take over the span, and keep a guard observer
 * that re-renders if Obsidian ever rewrites our content again.
 */
export class EmbedRenderer {
  private static readonly TAKEOVER_TIMEOUT_MS = 800;

  /** Live embeds: span -> re-render closure. Lets refreshAll() re-render
   * every connected embed (e.g. right after the UI language changes). */
  private readonly live = new Map<HTMLElement, () => void>();

  constructor(private plugin: AnyViewerPlugin) {}

  /**
   * Re-render every still-connected embed so render-time strings (header
   * buttons, tooltips, sheet messages) follow a language switch instantly.
   * Detached spans are pruned; heavy re-reads are acceptable here because a
   * language switch is a rare, explicit user action.
   */
  refreshAll(): void {
    for (const [span, render] of this.live) {
      if (!span.isConnected) {
        this.live.delete(span);
        continue;
      }
      try {
        render();
      } catch (err) {
        console.error("[Any Viewer] embed refresh failed:", err);
      }
    }
  }

  register(): void {
    this.plugin.registerMarkdownPostProcessor((el, ctx) => this.process(el, ctx));
    // Reading mode renders/unmounts sections progressively as the user scrolls.
    // Postprocessors fire on initial render, but re-created embed chips (scroll
    // far away and back, async embed resolution) can appear WITHOUT another
    // postprocessor run — they'd sit as raw chips for up to forever. A debounced
    // document-wide sweep catches every late chip no matter when it appears.
    // Live preview NEVER runs postprocessors for embeds — this sweep is its
    // only claim path, so it must not depend on mutations alone.
    this.domObserver = new MutationObserver((mutations) => this.scheduleSweep(mutations));
    this.domObserver.observe(document.body, { childList: true, subtree: true });
    // Claim chips ALREADY in the document: after a plugin reload/restart, open
    // notes keep their DOM and no mutation will ever re-add those spans — with
    // only the mutation pre-filter below they'd stay raw chips forever
    // (2026-11-29 regression: "everything stopped rendering after reload").
    // One immediate sweep + one deferred past workspace restore timing.
    this.sweepDocument();
    const deferredSweep = window.setTimeout(() => this.sweepDocument(), 1200);
    this.plugin.register(() => {
      this.domObserver?.disconnect();
      window.clearTimeout(this.sweepTimer);
      window.clearTimeout(deferredSweep);
    });
  }

  private domObserver?: MutationObserver;
  private sweepTimer?: number;
  /** Spans already warned about (missing file / format off) — the sweep
   *  re-queries unclaimed chips on every mutation burst; warn once per span. */
  private readonly warnedSpans = new WeakSet<HTMLElement>();

  /**
   * Debounce: bursts of DOM mutations only trigger one sweep — and only
   * bursts that actually added an embed-ish element. The editor mutates the
   * document on every keystroke; scheduling a document-wide scan for those
   * would be pure waste. Newly RENDERED notes insert their embed spans as
   * DOM mutations, so they still trigger a sweep; chips that predate the
   * plugin load are claimed by the register-time sweeps above.
   */
  private scheduleSweep(mutations: MutationRecord[]): void {
    if (this.sweepTimer !== undefined) return;
    if (!hasAddedEmbedSpan(mutations)) return;
    this.sweepTimer = window.setTimeout(() => {
      this.sweepTimer = undefined;
      this.sweepDocument();
    }, 120);
  }

  /** Take over every not-yet-claimed embed chip currently in the document. */
  private sweepDocument(): void {
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const sourcePath = view?.file?.path ?? "";
    const spans = document.querySelectorAll<HTMLElement>(UNCLAIMED_EMBED_SELECTOR);
    for (const span of Array.from(spans)) {
      try {
        this.scheduleTakeover(span, { sourcePath } as MarkdownPostProcessorContext);
      } catch (err) {
        console.error("[Any Viewer] embed sweep failed:", err);
      }
    }
  }

  private process(el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
    // Class-substring match (not just `span.internal-embed`): Obsidian has
    // been seen rendering file embed chips as divs in some contexts.
    const spans = el.querySelectorAll<HTMLElement>("[class*='internal-embed']");
    for (const span of Array.from(spans)) {
      try {
        this.scheduleTakeover(span, ctx);
      } catch (err) {
        console.error("[Any Viewer] embed processing failed:", err);
      }
    }
  }

  private scheduleTakeover(span: HTMLElement, ctx: MarkdownPostProcessorContext): void {
    if (span.classList.contains("any-viewer-done")) return;

    let src = (span.getAttribute("src") ?? span.getAttribute("data-src") ?? span.textContent ?? "").trim();
    if (!src) return;
    // Split off the display-syntax fragment BEFORE decoding: "%" of percent
    // escapes must never be confused with a "#" boundary.
    let fragmentRaw = "";
    const hash = src.indexOf("#");
    if (hash >= 0) {
      fragmentRaw = src.slice(hash + 1).trim();
      src = src.slice(0, hash).trim();
    }
    if (!src) return;
    try {
      src = decodeURIComponent(src);
    } catch {
      /* keep raw */
    }
    if (fragmentRaw) {
      try {
        fragmentRaw = decodeURIComponent(fragmentRaw);
      } catch {
        /* keep raw */
      }
    }

    // Native-type srcs (images/media/pdf) can never be ours — skip before
    // link resolution; the sweep re-runs on every DOM-mutation burst.
    if (hasNativeExtension(src)) return;

    const app = this.plugin.app;
    // Primary: Obsidian's link index. Fallback: basename match across the
    // vault — covers extensions metadataCache doesn't index when "Detect all
    // file extensions" is off (zip, office files, …).
    const file = app.metadataCache.getFirstLinkpathDest(src, ctx.sourcePath) ?? resolveByBasename(app, src, ctx.sourcePath);
    if (!file || !(file instanceof TFile)) {
      if (!this.warnedSpans.has(span)) {
        this.warnedSpans.add(span);
        console.warn(`[Any Viewer] embed "${src}" not found in vault — leaving Obsidian's own chip`);
      }
      return;
    }

    const ext = (file.extension ?? "").toLowerCase();
    if (!ext || isNativeExt(ext)) return;

    const s = this.plugin.settings;
    const kind = kindForExt(ext, {
      docx: s.enableDocx,
      sheet: s.enableSheet,
      pptx: s.enablePptx,
      html: s.enableHtml,
      text: s.enableText,
      iwork: s.enableIwork,
      card: s.enableFallbackCard,
    });
    if (!kind) {
      if (!this.warnedSpans.has(span)) {
        this.warnedSpans.add(span);
        console.warn(`[Any Viewer] ".${ext}" not claimed (format toggle off or fallback card off) — skipping this embed`);
      }
      return;
    }

    const frag = fragmentRaw ? (parseFragment(fragmentRaw, kind) ?? undefined) : undefined;
    if (fragmentRaw && !frag) {
      console.warn(`[Any Viewer] unparsed fragment "${fragmentRaw}" on ${file.name} — rendering the whole file`);
    }

    span.classList.add("any-viewer-done");
    // Style scope: styles.css defines all --av-* tokens on .any-viewer-embed /
    // .any-viewer-view. Without this class the token layer (and the embed card
    // chrome) never applies to in-note embeds.
    span.classList.add("any-viewer-embed");

    // Size hints, mimicking Obsidian's image embeds:
    // - Obsidian parses `![[file|300]]` / `![[file|300x200]]` into width/height attributes
    // - for unknown-type embeds the alias may also land in `alt`
    // - extra syntax: `|x200` sets the height only
    let widthHint: number | undefined;
    let heightHint: number | undefined;
    const wAttr = parseInt(span.getAttribute("width") ?? "", 10);
    const hAttr = parseInt(span.getAttribute("height") ?? "", 10);
    if (Number.isFinite(wAttr) && wAttr > 0) widthHint = wAttr;
    if (Number.isFinite(hAttr) && hAttr > 0) heightHint = hAttr;
    const alias = (span.getAttribute("alt") ?? "").trim();
    let cssSizes: CssSizeDecls | undefined;
    const onlyHeight = /^x(\d+)$/.exec(alias);
    const std = /^(\d+)(?:x(\d+))?$/.exec(alias);
    // numeric head + declaration tail ("300|width:50%") — numeric wins, the
    // declarations are dropped (v0.8 已钉的优先级裁决)
    const mixed = /^(\d+)(?:x(\d+))?\|(.+)$/.exec(alias);
    if (onlyHeight) {
      heightHint ??= parseInt(onlyHeight[1], 10);
    } else if (std) {
      widthHint ??= parseInt(std[1], 10);
      if (std[2]) heightHint ??= parseInt(std[2], 10);
    } else if (mixed) {
      widthHint ??= parseInt(mixed[1], 10);
      if (mixed[2]) heightHint ??= parseInt(mixed[2], 10);
    } else {
      // no numeric alias → the CSS declaration form owns the slot
      cssSizes = parseCssSizeDecls(alias) ?? undefined;
      if (alias && !cssSizes && alias.includes(":")) {
        console.warn(`[Any Viewer] unparsable size alias "${alias}" — ignoring`);
      }
      // 显式 height 恒赢 auto-fit（0.7 R2 先例）：px 高度声明喂给 heightHint
      const hPx = /^height:\s*(\d+(?:\.\d+)?)px$/i.exec(alias.replace(/\s+/g, ""));
      if (hPx) heightHint ??= parseFloat(hPx[1]);
    }

    this.takeoverWhenReady(span, file, kind, widthHint, heightHint, frag, cssSizes);
  }

  /** Wait for Obsidian to finish resolving the embed, then take over. */
  private takeoverWhenReady(span: HTMLElement, file: TFile, kind: RenderKind, widthHint?: number, heightHint?: number, frag?: ParsedFragment, cssSizes?: CssSizeDecls): void {
    const resolved = () => span.classList.contains("is-loaded") || span.childElementCount > 0;
    if (resolved()) {
      // Pass cssSizes on the fast path too — a synchronous Obsidian resolve
      // took this branch and silently dropped |width:50% / |height:120px.
      this.takeover(span, file, kind, widthHint, heightHint, frag, cssSizes);
      return;
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      observer.disconnect();
      window.clearTimeout(timer);
      // Take over even when Obsidian has moved the span out of the document:
      // reading mode detaches/reattaches whole sections while scrolling, and
      // the span keeps its any-viewer-done flag — skipping here would leave
      // the chip permanent once the section comes back.
      this.takeover(span, file, kind, widthHint, heightHint, frag, cssSizes);
    };

    const observer = new MutationObserver(() => {
      if (resolved()) finish();
    });
    observer.observe(span, { childList: true, attributes: true, attributeFilter: ["class"] });

    const timer = window.setTimeout(finish, EmbedRenderer.TAKEOVER_TIMEOUT_MS);
  }

  /** Replace the span content with our rendering; re-apply if Obsidian rewrites it. */
  private takeover(span: HTMLElement, file: TFile, kind: RenderKind, widthHint?: number, heightHint?: number, frag?: ParsedFragment, cssSizes?: CssSizeDecls): void {
    const s = this.plugin.settings;

    const render = () => {
      span.empty();
      const frame = span.createDiv({ cls: "any-viewer-frame any-viewer-embed-frame" });
      if (widthHint) {
        // size the OUTER embed span so the card (border/background) shrinks too
        span.addClass("has-width");
        span.style.width = `${widthHint}px`;
      } else if (cssSizes?.decls.some((d) => d.prop === "width" || d.prop === "min-width")) {
        // CSS-declaration widths size the outer span too (same card-shrink
        // behaviour as the numeric form) — v0.9.1 Z3.
        span.addClass("has-width");
        for (const d of cssSizes.decls) {
          if (d.prop === "width" || d.prop === "min-width" || d.prop === "max-width") {
            span.setCssProps({ [d.prop]: d.value });
          }
        }
      }
      void renderFileInto(this.plugin, frame, file, kind, {
        widthHint,
        heightHint,
        cssSizes,
        maxHeight: s.embedMaxHeight,
        showHeader: s.showEmbedHeader,
        allowScripts: s.htmlAllowScripts,
        frag,
      }).catch((err) => {
        console.error("[Any Viewer] embed render failed:", err);
        new Notice(t(s).noticeRenderFailed(file.name));
      });
    };

    render();
    this.live.set(span, render);

    // Clicking the embed content should NOT navigate (Obsidian's own handler
    // on the embed opens the linked file). Intercept in the capture phase,
    // but leave links / buttons / inputs interactive.
    span.addEventListener(
      "click",
      (ev: MouseEvent) => {
        const target = ev.target as HTMLElement | null;
        if (target && target.closest("a, button, .clickable-icon, input, textarea, select, [contenteditable]")) return;
        ev.stopPropagation();
        ev.preventDefault();
      },
      true
    );
    // Controls: their own handlers already ran at the target phase — stop the
    // event HERE (bubble) so it never reaches Obsidian's embed handler. The
    // capture-phase exemption above lets the click through, and without this
    // stop a header button click ALSO opened the file in a tab (2026-11-19).
    span.addEventListener("click", (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && target.closest("button, .clickable-icon, input, textarea, select, [contenteditable]")) {
        ev.stopPropagation();
      }
    });

    // Obsidian may rewrite the embed span later (e.g. on re-render); re-apply then.
    const guard = new MutationObserver(() => {
      if (!span.isConnected) {
        guard.disconnect();
        this.live.delete(span);
        return;
      }
      if (!span.querySelector(":scope > .any-viewer-frame")) render();
    });
    guard.observe(span, { childList: true });
  }
}
