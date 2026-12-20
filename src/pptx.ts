import { TFile } from "obsidian";
import type AnyViewerPlugin from "./main";
import type { PageRange } from "./fragment";
import { loadPptxPreview, type PptxPreviewModule } from "./pptx-lazy";
import { pluginAbsolutePath } from "./util";
import { t } from "./i18n";

interface PptxRenderOpts {
  /** Embed mode: hide slides outside the range. */
  pageRange?: PageRange;
  /** Locate mode (tab view): full deck, then scroll this slide to the top. */
  locatePage?: number;
}

/** Slides must stop growing for this long before the range/locate is applied. */
const SLIDE_STABLE_MS = 250;
/** Frame cap for the stability watch (~4s at 60fps) before applying anyway. */
const SLIDE_WATCH_FRAMES = 240;

/**
 * Render a .pptx into `container`. The pptx-preview library (+ its echarts/
 * lodash chart deps) loads from the lazy sibling chunk on first use —
 * desktop only. Mobile (or a missing chunk) renders a graceful fallback
 * box instead of slides (recorded tradeoff, v0.8 体积优化).
 */
export async function renderPptx(
  plugin: AnyViewerPlugin,
  container: HTMLElement,
  file: TFile,
  data: ArrayBuffer,
  width: number,
  height: number,
  opts?: PptxRenderOpts
): Promise<void> {
  const absDir = pluginAbsolutePath(plugin.app, plugin.manifest.dir ?? "") ?? undefined;
  const lib: PptxPreviewModule | null = await loadPptxPreview(absDir);
  if (!lib) {
    renderPptxFallback(container, plugin, file);
    return;
  }

  const wrap = container.createDiv({ cls: "any-viewer-pptx" });
  const w = Math.max(320, Math.min(1600, Math.round(width) || 960));
  const h = Math.max(180, Math.round(height) || Math.round((w * 9) / 16));
  const viewer = lib.init(wrap, { width: w, height: h });
  // v0.9.1 实测回归: preview() returns a Promise that resolves once ALL slides
  // exist. Not awaiting let renderPptx return before the first slide was in
  // the DOM, so createViewerNav measured 0 zoom targets → the whole navbar
  // (zoom / page / sidebar) never mounted for pptx tabs.
  await viewer.preview(data);

  const range = opts?.pageRange;
  const locatePage = opts?.locatePage;
  if (!range && !locatePage) return;
  // pptx-preview builds its slides INCREMENTALLY — the first frame may only
  // contain slide 1 (or none). Applying the range / locating too early would
  // leak every slide rendered afterwards, so wait until the slide count has
  // stopped growing. The stability window is measured in TIME, not frames: a
  // throttled or busy frame rate would otherwise pass a frame-count check
  // while pptx-preview is still inserting batches. Capped at ~4s.
  let last = -1;
  let stableSince = 0;
  let tries = 0;
  const tick = () => {
    const slides = Array.from(wrap.querySelectorAll<HTMLElement>(".pptx-preview-slide-wrapper"));
    const count = slides.length;
    const now = window.performance.now();
    if (count > 0 && count === last) {
      if (now - stableSince >= SLIDE_STABLE_MS) {
        if (range) applyPptxPageRange(wrap, slides, range);
        if (locatePage) locatePptxSlide(slides, locatePage);
        return;
      }
    } else {
      last = count;
      stableSince = now;
    }
    if (++tries <= SLIDE_WATCH_FRAMES) window.requestAnimationFrame(tick);
    else if (count > 0) {
      if (range) applyPptxPageRange(wrap, slides, range);
      if (locatePage) locatePptxSlide(slides, locatePage);
    } else console.warn("[Any Viewer] pptx slides never appeared — page range not applied");
  };
  window.requestAnimationFrame(tick);
}

/**
 * Graceful fallback when the lazy chunk is unavailable (mobile: no Node
 * runtime; desktop: chunk missing from an old install). Honest copy per
 * channel is impossible here — one generic message covers both.
 */
function renderPptxFallback(container: HTMLElement, plugin: AnyViewerPlugin, file: TFile): void {
  const box = container.createDiv({ cls: "any-viewer-pptx-fallback" });
  box.createDiv({ cls: "any-viewer-pptx-fallback-title", text: file.name });
  box.createDiv({ cls: "any-viewer-pptx-fallback-text", text: t(plugin.settings).pptxMobileUnsupported });
}

/**
 * Hide slides outside `range` (pptx-preview 1.0.7: one
 * `.pptx-preview-slide-wrapper` per slide, stacked vertically with position
 * relative inside `.pptx-preview-wrapper`, which carries an INLINE height =
 * our viewport estimate). A single-page range collapses both wrappers to the
 * rendered slide height so the embed shows exactly one slide with no internal
 * scrollbars; multi-page ranges keep the fixed viewport height and the slides
 * scroll inside — exactly like a full-deck embed.
 */
function applyPptxPageRange(wrap: HTMLElement, slides: HTMLElement[], range: PageRange): void {
  if (range.start > slides.length) {
    console.warn(`[Any Viewer] page range starts at ${range.start} but the deck has ${slides.length} slide(s) — rendering the whole deck`);
    return;
  }
  const end = range.end === Number.POSITIVE_INFINITY ? slides.length : Math.min(range.end, slides.length);
  slides.forEach((slide, i) => {
    const n = i + 1;
    if (n < range.start || n > end) slide.addClass("any-viewer-hidden");
  });
  const visible = slides.filter((slide) => !slide.hasClass("any-viewer-hidden"));
  if (visible.length === 1) {
    wrap.querySelectorAll<HTMLElement>(".pptx-preview-wrapper").forEach((el) => el.setCssProps({ height: "auto", overflow: "visible" }));
    wrap.setCssProps({ height: "auto" });
    // +10px = the slide's own bottom margin, so nothing gets clipped.
    const h = visible[0].getBoundingClientRect().height;
    if (h > 0) wrap.setCssProps({ height: `${Math.ceil(h) + 10}px`, overflow: "hidden" });
  }
}

/** Locate mode (tab view): scroll the requested slide to the top of the deck. */
function locatePptxSlide(slides: HTMLElement[], page: number): void {
  if (page < 1 || page > slides.length) return;
  slides[page - 1]?.scrollIntoView({ block: "start" });
}
