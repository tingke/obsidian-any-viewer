/**
 * iWork (.pages/.key/.numbers) preview: model → Obsidian DOM.
 *
 * Three entry points (one per app) share the model layer in src/iwork/ and the
 * emitters below. Pure-parse failures surface as friendly error boxes
 * (encrypted / legacy formats); anything else throws so embed.ts renders its
 * standard error card.
 *
 * Fidelity contract (same tradeoff as docx-preview): semantic HTML + inline
 * CSS, browser does the layout. No pagination, no floating positioning —
 * floating drawables are appended in order under a caption; unknown payloads
 * are skipped (forward compatibility by design).
 */
import { IworkError, openIwork, type IworkApp, type IworkPackage } from "./iwork/archive";
import {
  buildNumbersModel,
  buildPagesModel,
  buildSlidesModel,
  type CellModel,
  type CssDecl,
  type Drawable,
  type ParaModel,
  type SlideModel,
} from "./iwork/model";

/** Localized strings the renderer needs (kept out of src/iwork/ for purity). */
export interface IworkStrings {
  legacy: string;
  encrypted: string;
  format: string;
  pdfImage: string;
  floating: string;
}

export interface IworkRenderOpts {
  strings: IworkStrings;
  /** Embed clip: slide range (keynote only); pages/numbers render whole. */
  range?: { start: number; end: number };
  /** Numbers: activate the named sheet (frag `#SheetName` / memory). */
  activeSheetName?: string;
  /** Numbers: hide the sheet tab bar (fragment embeds scope to one sheet). */
  hideTabBar?: boolean;
  /** Numbers: clip every sheet table to this inclusive cell range. */
  cellRange?: { sc: number; sr: number; ec: number; er: number };
  /** Zebra banding opt-in (plugin setting tableStripe). */
  zebra?: boolean;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

export async function renderIworkPages(stage: HTMLElement, data: ArrayBuffer, opts: IworkRenderOpts): Promise<void> {
  const pkg = await openPackage(stage, data, "pages", opts.strings);
  if (!pkg) return;
  const model = buildPagesModel(pkg);
  const root = stage.createDiv({ cls: "any-viewer-pages" });
  const pageWidthPt = model.pageWidthPt && model.pageWidthPt > 0 ? model.pageWidthPt : 595;
  const pageHeightPt = model.pageHeightPt && model.pageHeightPt > 0 ? model.pageHeightPt : 842;
  const marginLeft = model.marginLeftPt ?? 56;
  const marginRight = model.marginRightPt ?? 56;
  const marginTop = model.marginTopPt ?? 56;
  const marginBottom = model.marginBottomPt ?? 56;
  root.style.maxWidth = `${Math.round(pageWidthPt)}pt`;

  // Word-like pagination, Keynote-style scaling: measure the flow once at the
  // fixed reference width, fill pages greedily, then emit every page at
  // width:100% + aspect-ratio with all inner sizes in cqw — the whole deck
  // scales proportionally with the display width and stays centered.
  const contentWidthPt = pageWidthPt - marginLeft - marginRight;
  const measurer = root.createDiv({ cls: "av-measure" });
  measurer.setCssProps({
    position: "absolute",
    visibility: "hidden",
    left: "-9999px",
    width: `${Math.round(contentWidthPt)}pt`,
  });

  type FlowItem = { el: HTMLElement; kind: "para" | "block"; drawable?: Drawable; sectionBreak?: boolean; headingBreak?: boolean };
  const items: FlowItem[] = [];
  const blocksByAfter = new Map<number, Drawable[]>();
  for (const b of model.blocks) {
    const list = blocksByAfter.get(b.afterPara) ?? [];
    list.push(b.drawable);
    blocksByAfter.set(b.afterPara, list);
  }
  let paraIdx = 0;
  for (const para of model.paras) {
    items.push({
      el: null as unknown as HTMLElement,
      kind: "para",
      sectionBreak: para.sectionHeading === true || para.pageBreakBefore === true,
      headingBreak: para.sectionHeading === true,
    });
    paraIdx++;
    const blocks = blocksByAfter.get(paraIdx - 1);
    if (blocks) {
      for (const d of blocks) items.push({ el: null as unknown as HTMLElement, kind: "block", drawable: d });
    }
  }
  let paraCursor = 0;
  for (const item of items) {
    if (item.kind === "para") {
      paraCursor++;
      await emitParas(measurer, [model.paras[paraCursor - 1]], pkg, opts.strings);
      item.el = measurer.children[measurer.children.length - 1] as HTMLElement;
    } else {
      const holder = measurer.createDiv();
      await emitDrawable(holder, item.drawable!, pkg, opts.strings, true);
      item.el = (holder.children[0] as HTMLElement) ?? holder;
    }
  }
  await settleImages(measurer);

  const canMeasure = items.length > 0 && typeof items[0].el.getBoundingClientRect === "function";
  if (!canMeasure) {
    // No layout engine (tests/shims): flowing fallback.
    console.warn("[Any Viewer] pages: no layout engine — flowing fallback");
    measurer.detach();
    for (const item of items) root.appendChild(item.el);
    if (model.floating.length) {
      const sec = root.createDiv({ cls: "av-floating" });
      sec.createDiv({ cls: "av-floating-caption", text: opts.strings.floating });
      for (const f of model.floating) {
        await emitDrawable(sec, f.drawable, pkg, opts.strings);
      }
    }
    return;
  }

  const px = (pt: number): number => (pt * 4) / 3;
  const contentHeightPx = px(pageHeightPt - marginTop - marginBottom);
  const contentH = (el: HTMLElement): number => el.getBoundingClientRect().height;
  const mTop = (el: HTMLElement): number => parseFloat(getComputedStyle(el).marginTop || "0");
  const mBot = (el: HTMLElement): number => parseFloat(getComputedStyle(el).marginBottom || "0");

  const pages: FlowItem[][] = [];
  let current: FlowItem[] = [];
  let used = 0;
  let prevMarginBottom = 0;
  let blankAfterCover = false;
  for (const item of items) {
    const h = contentH(item.el);
    const mt = mTop(item.el);
    const mb = mBot(item.el);
    // Adjacent siblings' vertical margins COLLAPSE in CSS (max wins) — the
    // filler must match, or page breaks land early.
    const gap = current.length ? Math.max(prevMarginBottom, mt) : mt;
    const forced = item.sectionBreak === true && current.length > 0;
    if (current.length && (forced || used + gap + h > contentHeightPx)) {
      pages.push(current);
      current = [];
      used = 0;
      prevMarginBottom = 0;
      // Pages shows a blank page between the cover and the first MAJOR section
      // (the brochure). An explicit page-break marker must not add a blank page.
      if (item.headingBreak && !blankAfterCover && pages.length === 1) {
        pages.push([]);
        blankAfterCover = true;
      }
    }
    current.push(item);
    used += gap + h;
    prevMarginBottom = mb;
    if (used > contentHeightPx && current.length === 1) {
      pages.push(current);
      current = [];
      used = 0;
      prevMarginBottom = 0;
    }
  }
  if (current.length) pages.push(current);
  measurer.detach();

  // Which page does each paragraph's anchor land on? Floating objects keep
  // their own page-local coordinates, so they must be drawn on the page that
  // holds the paragraph they were anchored after (Pages' page layout).
  const pageOfPara = new Map<number, number>();
  for (const [pageIdx, pageItems] of pages.entries()) {
    let cursor = 0;
    for (const item of pageItems) {
      if (item.kind === "para") {
        pageOfPara.set(cursor, pageIdx);
        cursor++;
      }
    }
  }
  const floatsByPage = new Map<number, typeof model.floating>();
  let lastPage = pages.length - 1;
  for (const f of model.floating) {
    let pageIdx: number;
    if (f.pageIndex !== undefined && f.pageIndex >= 0) {
      pageIdx = Math.min(f.pageIndex, lastPage);
    } else if (f.afterPara !== undefined) {
      pageIdx = pageOfPara.get(f.afterPara) ?? lastPage;
    } else {
      pageIdx = 0;
    }
    if (pageIdx < 0) pageIdx = 0;
    const list = floatsByPage.get(pageIdx) ?? [];
    list.push(f);
    floatsByPage.set(pageIdx, list);
  }

  const pageOriginX = marginLeft;
  const pageOriginY = marginTop;
  const contentWidthF = contentWidthPt;

  for (const [pageIdx, pageItems] of pages.entries()) {
    const page = root.createDiv({ cls: "av-page" });
    // Page geometry is document data (per-file margins), not a static style —
    // written through style.setProperty so it stays dynamic. Kebab-case only:
    // setCssProps feeds style.setProperty and silently drops camelCase.
    page.style.setProperty("padding-top", `${Math.round(marginTop)}pt`);
    page.style.setProperty("padding-right", `${Math.round(marginRight)}pt`);
    page.style.setProperty("padding-bottom", `${Math.round(marginBottom)}pt`);
    page.style.setProperty("padding-left", `${Math.round(marginLeft)}pt`);
    for (const item of pageItems) {
      page.appendChild(item.el);
    }
    // Rewrite the moved subtree's inline pt values into cqw against the page
    // width — the layout scales proportionally with the display width.
    rescaleTree(page, contentWidthPt);

    // Positioned (floating) objects — absolute boxes in page coordinates.
    const floats = floatsByPage.get(pageIdx);
    if (floats?.length) {
      for (const f of floats) {
        const g = f.drawable.k === "skip" ? undefined : f.drawable.geometry;
        if (!g) continue;
        const holder = page.createDiv({ cls: "av-float" });
        // Page-local coordinates: subtract the document margins, then express
        // as percentages of the content box so rescale-free cqw sizing holds.
        holder.setCssProps({
          left: `${round2(((g.x - pageOriginX) / contentWidthF) * 100)}%`,
          top: `${round2(((g.y - pageOriginY) / (pageHeightPt - marginTop - marginBottom)) * 100)}%`,
          width: `${round2((g.w / contentWidthF) * 100)}%`,
          height: g.h > 0 ? `${round2((g.h / (pageHeightPt - marginTop - marginBottom)) * 100)}%` : "auto",
        });
        await emitDrawable(holder, f.drawable, pkg, opts.strings, true);
      }
      rescaleTree(page, contentWidthPt);
    }

    // Section-master objects (Pages repeats them on every page).
    if (model.repeating?.length) {
      for (const d of model.repeating) {
        const g = d.k === "skip" ? undefined : d.geometry;
        if (!g) continue;
        const holder = page.createDiv({ cls: "av-float av-float-master" });
        holder.setCssProps({
          left: `${round2(((g.x - pageOriginX) / contentWidthF) * 100)}%`,
          top: `${round2(((g.y - pageOriginY) / (pageHeightPt - marginTop - marginBottom)) * 100)}%`,
          width: `${round2((g.w / contentWidthF) * 100)}%`,
          height: g.h > 0 ? `${round2((g.h / (pageHeightPt - marginTop - marginBottom)) * 100)}%` : "auto",
        });
        await emitDrawable(holder, d, pkg, opts.strings, true);
      }
      rescaleTree(page, contentWidthPt);
    }

    if (model.footerText) {
      const footer = page.createDiv({ cls: "av-page-footer", text: model.footerText });
      footer.setCssProps({ bottom: `${Math.max(12, Math.round(marginBottom / 2))}pt` });
    }
  }
}

/** Rewrite inline pt declarations to cqw across a subtree (pages scaling). */
function rescaleTree(root: HTMLElement, basisPt: number): void {
  const q = (root as unknown as { querySelectorAll?: (s: string) => HTMLElement[] }).querySelectorAll;
  // The root is the page frame itself: its padding/size are page geometry and
  // must stay in pt. Only the CONTENT subtree is rescaled.
  const els: HTMLElement[] = [];
  if (typeof q === "function") els.push(...q.call(root, "*"));
  for (const el of els) {
    const style = el.style;
    for (let i = 0; i < style.length; i++) {
      const prop = style.item(i);
      const v = style.getPropertyValue(prop).trim();
      const m = /^(-?\d+(?:\.\d+)?)pt$/.exec(v);
      if (m) style.setProperty(prop, `${((Number(m[1]) / basisPt) * 100).toFixed(2)}cqw`);
    }
  }
}

/** Wait for measurer images (blob URLs) to finish loading so heights are real. */
async function settleImages(scope: HTMLElement): Promise<void> {
  const q = (scope as unknown as { querySelectorAll?: (s: string) => HTMLImageElement[] }).querySelectorAll;
  if (typeof q !== "function") return;
  const imgs = Array.from(q.call(scope, "img"));
  await Promise.all(
    imgs.map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((res) => {
            img.onload = () => res();
            img.onerror = () => res();
          }),
    ),
  );
}

/** Renders slides; returns the count (for renderer logging/outline hints). */
export async function renderIworkKeynote(stage: HTMLElement, data: ArrayBuffer, opts: IworkRenderOpts): Promise<number> {
  const pkg = await openPackage(stage, data, "keynote", opts.strings);
  if (!pkg) return 0;
  const slides = buildSlidesModel(pkg);
  const root = stage.createDiv({ cls: "any-viewer-keynote" });
  const els: HTMLElement[] = [];
  let n = 1;
  for (const slide of slides) {
    els.push(await emitSlide(root, slide, n, pkg, opts.strings, slide.darkBg === true));
    n++;
  }
  if (opts.range) applySlideRange(els, opts.range);
  return slides.length;
}

export function locateIworkKeynote(stage: HTMLElement, slide?: number): void {
  if (!slide || slide < 1) return;
  const slides = stage.querySelectorAll<HTMLElement>(".any-viewer-keynote .av-slide");
  slides[slide - 1]?.scrollIntoView({ block: "start" });
}

export async function renderIworkNumbers(stage: HTMLElement, data: ArrayBuffer, opts: IworkRenderOpts): Promise<void> {
  const pkg = await openPackage(stage, data, "numbers", opts.strings);
  if (!pkg) return;
  const sheets = buildNumbersModel(pkg);
  const root = stage.createDiv({ cls: "any-viewer-numbers" });

  // xlsx-style sheet tabs: one active sheet at a time (Numbers IS Apple's
  // spreadsheet — same mental model as the .xlsx renderer).
  let active = 0;
  if (opts.activeSheetName) {
    const wanted = opts.activeSheetName.trim().toLowerCase();
    const found = sheets.findIndex((s) => s.name.trim().toLowerCase() === wanted);
    if (found >= 0) active = found;
  }
  // Clip tables when a cell range fragment scopes the embed.
  if (opts.cellRange) {
    for (const sheet of sheets) {
      for (const d of sheet.drawables) {
        if (d.k === "table") clipTableModel(d, opts.cellRange);
      }
    }
  }

  // Zebra banding is opt-in — .av-zebra gates the stripe CSS for this render.
  if (opts.zebra) root.addClass("av-zebra");
  const tabBar = opts.hideTabBar ? null : root.createDiv({ cls: "any-viewer-sheet-tabs", attr: { role: "tablist" } });
  const content = root.createDiv({ cls: "any-viewer-sheet-content" });

  const show = async (i: number): Promise<void> => {
    const sheet = sheets[i];
    content.empty();
    // No sheet-name heading: the active tab already names the sheet (and the
    // user asked for a chrome-free surface matching the Numbers window).
    const sec = content.createDiv({ cls: "av-sheet" });
    for (const d of sheet.drawables) {
      await emitDrawable(sec, d, pkg, opts.strings);
    }
  };

  const buttons = tabBar
    ? sheets.map((s, i) =>
        tabBar.createEl("button", {
          cls: "any-viewer-tab",
          text: s.name || String(i + 1),
          attr: { type: "button", role: "tab", "aria-selected": "false" },
        }),
      )
    : [];
  const activate = async (i: number): Promise<void> => {
    buttons.forEach((b, j) => {
      b.classList.toggle("is-active", j === i);
      b.setAttribute("aria-selected", j === i ? "true" : "false");
    });
    await show(i);
  };
  buttons.forEach((btn, i) => {
    btn.addEventListener("click", () => void activate(i));
  });
  await activate(active);
}

/** In-place cell-range clip for one table (1-based inclusive; ec 0 = last). */
function clipTableModel(d: Extract<Drawable, { k: "table" }>, range: { sc: number; sr: number; ec: number; er: number }): void {
  const firstRow = Math.max(0, range.sr - 1);
  const lastRow = range.er === 0 ? d.rows.length : Math.min(range.er, d.rows.length);
  if (firstRow > 0 || lastRow < d.rows.length) d.rows = d.rows.slice(firstRow, lastRow);
  const lastCol = range.ec === 0 ? (d.rows[0]?.length ?? 0) : Math.min(range.ec, d.rows[0]?.length ?? 0);
  if (range.sc > 1 || lastCol < (d.rows[0]?.length ?? 0)) {
    d.rows = d.rows.map((row) => row.slice(Math.max(0, range.sc - 1), Math.max(0, lastCol)));
    if (d.colWidths) d.colWidths = d.colWidths.slice(Math.max(0, range.sc - 1), Math.max(0, lastCol));
  }
}

// ---------------------------------------------------------------------------
// Package open + typed errors
// ---------------------------------------------------------------------------

async function openPackage(stage: HTMLElement, data: ArrayBuffer, app: IworkApp, strings: IworkStrings): Promise<IworkPackage | null> {
  try {
    return await openIwork(data, app);
  } catch (err) {
    if (err instanceof IworkError) {
      stage.createDiv({ cls: "any-viewer-error", text: strings[err.code] });
      return null;
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Paragraph / run emission
// ---------------------------------------------------------------------------

async function emitParas(
  parent: HTMLElement,
  paras: ParaModel[],
  pkg: IworkPackage,
  strings: IworkStrings,
  blocks?: Array<{ afterPara: number; drawable: Drawable }>,
  dark = false,
  scaleBasis = 0,
): Promise<void> {
  for (const [paraIndex, para] of paras.entries()) {
    const el = parent.createEl(para.tag);
    applyCss(el, scaleBasis ? scaleCss(para.css, scaleBasis) : para.css);
    // Keynote authors colours per paragraph. The text box frame also carries a
    // base colour, and inherited colour would beat an also-inherited one — so
    // the paragraph's own colour is written on the paragraph element itself.
    const paraColor = para.css.find((d) => d.p === "color");
    if (paraColor) el.setCssProps({ color: paraColor.v });
    const inlineBlocks: Drawable[] = [];
    for (const run of para.runs) {
      if (run.k === "text") {
        if (!run.text) continue;
        let target: HTMLElement = el;
        if (run.em) {
          target = el.createEl("em");
        } else if (run.strong) {
          target = el.createEl("strong");
        } else if (run.css && run.css.length) {
          target = el.createSpan();
        }
        applyCss(target, scaleBasis ? scaleCss(run.css ?? [], scaleBasis) : run.css ?? []);
        // Documented colour wins. It may sit on the RUN or on the PARAGRAPH
        // style (Keynote authors a whole text box's colours per paragraph —
        // the cover subtitle is cyan at para level, and checking only the run
        // made the dark-background fallback overwrite it with white).
        const hasColor =
          run.css?.some((d) => d.p === "color") === true ||
          para.css.some((d) => d.p === "color");
        if (dark && !hasColor) {
          target.setCssProps({ color: "rgb(255 255 255 / 0.92)" });
        }
        target.appendText(run.text);
      } else {
        // Attachment runs: textual stand-ins inline; images inline; block
        // drawables (tables/textboxes/groups) become siblings after the
        // paragraph — tables inside a <p> would be invalid HTML.
        if (run.textual !== undefined) {
          el.appendText(run.textual);
          continue;
        }
        if (!run.drawable) continue;
        if (run.drawable.k === "image") {
          await emitImage(el, run.drawable, pkg, strings);
        } else {
          inlineBlocks.push(run.drawable);
        }
      }
    }
    // Document-level anchored blocks (hoisted attachments) render after the
    // paragraph they were anchored in.
    if (blocks) {
      for (const b of blocks) {
        if (b.afterPara !== paraIndex) continue;
        await emitDrawable(parent, b.drawable, pkg, strings);
      }
    }
    for (const d of inlineBlocks) {
      await emitDrawable(parent, d, pkg, strings);
    }
  }
}

async function emitImage(container: HTMLElement, d: Extract<Drawable, { k: "image" }>, pkg: IworkPackage, strings: IworkStrings, flow = false): Promise<void> {
  const bytes = d.pdf || !d.entry ? null : await pkg.readEntry(d.entry);
  if (!bytes) {
    container.createSpan({ cls: "av-image-missing", text: d.pdf ? strings.pdfImage : "" });
    return;
  }
  const img = container.createEl("img", { cls: "av-image" });
  // Copy into a standalone ArrayBuffer: JSZip views are ArrayBufferLike and
  // Blob parts must be plain ArrayBuffer under the current lib types.
  const part = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(part).set(bytes);
  img.src = URL.createObjectURL(new Blob([part]));
  if (flow && d.width && d.width > 0) {
    // Flow documents: pt-sized frame so the rescale-to-cqw pass picks it up.
    img.setCssProps({ width: `${Math.round(d.width)}pt`, height: "auto" });
  } else {
    if (d.width && d.width > 0) img.width = Math.round(d.width);
    if (d.height && d.height > 0) img.height = Math.round(d.height);
  }
}

function applyCss(el: HTMLElement, css: CssDecl[]): void {
  if (!css.length) return;
  // Obsidian's setCssProps feeds style.setProperty, which requires KEBAB-CASE
  // names — camelCase keys ("backgroundColor") are silently ignored. Convert.
  for (const decl of css) {
    el.setCssProps({ [decl.p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)]: decl.v });
  }
}

// ---------------------------------------------------------------------------
// Drawable emission
// ---------------------------------------------------------------------------

async function emitDrawable(container: HTMLElement, d: Drawable, pkg: IworkPackage, strings: IworkStrings, flow = false): Promise<void> {
  switch (d.k) {
    case "image":
      await emitImage(container, d, pkg, strings, flow);
      return;
    case "table":
      emitTable(container, d);
      return;
    case "textbox": {
      const box = container.createDiv({ cls: "av-textbox" });
      await emitParas(box, d.paras, pkg, strings, undefined, false, flow ? 595 : 0);
      return;
    }
    case "shape": {
      // Decorative/positioned shape (Pages section-master marks, rule bars,
      // colour blocks). Without this case they were silently dropped.
      const box = container.createDiv({ cls: "av-shape-box" });
      applyCss(box, d.css ?? []);
      applyFillVisual(box, d.fill, (d.css ?? []).some((x) => x.p === "color"));
      applyShapeRadius(box, d);
      if (d.paras.length) {
        await emitParas(box, d.paras, pkg, strings, undefined, false, flow ? 595 : 0);
      }
      return;
    }
    case "group": {
      const box = container.createDiv({ cls: "av-group" });
      for (const child of d.children) {
        await emitDrawable(box, child, pkg, strings, flow);
      }
      return;
    }
    case "skip":
      return;
  }
}

function emitTable(container: HTMLElement, d: Extract<Drawable, { k: "table" }>): void {
  const wrap = container.createDiv({ cls: "av-table-wrap" });
  if (d.name) wrap.createDiv({ cls: "av-table-name", text: d.name });
  const table = wrap.createEl("table", { cls: "av-table" });
  // Column widths from the document's own header-column sizes (pt), so wide
  // 说明 columns and narrow label columns keep their designed proportions.
  const widths = d.colWidths?.filter((w) => w !== undefined && w > 0);
  if (widths && widths.length === d.colWidths?.length) {
    const colgroup = table.createEl("colgroup");
    for (const w of d.colWidths) {
      const col = colgroup.createEl("col");
      col.setCssProps({ "--av-col-min-width": `${Math.round(w ?? 0)}pt` }); // styles.css turns the var into col min-width
    }
  }
  const tbody = table.createEl("tbody");
  for (const row of d.rows) {
    const tr = tbody.createEl("tr");
    emitRow(tr, row);
  }
}

/**
 * Render one grid row. Rows whose only content sits in the first cell
 * (table titles, subtitles, section bands, footnotes — merged across the
 * grid in Numbers) collapse into a single full-width cell; without this
 * they'd render as one populated cell followed by a trail of empty boxes.
 */
function emitRow(tr: HTMLElement, cells: CellModel[]): void {
  const contentCount = cells.filter((c) => !c.empty).length;
  if (cells.length > 1 && contentCount === 1 && !cells[0].empty) {
    const td = tr.createEl("td", { cls: "av-cell-span" });
    td.setAttribute("colspan", String(cells.length));
    emitCellContent(td, cells[0]);
    return;
  }
  for (const cell of cells) emitCell(tr, cell);
}

function emitCell(tr: HTMLElement, cell: CellModel): void {
  const td = tr.createEl("td");
  applyCss(td, cell.css ?? []);
  applyCellVisual(td, cell);
  if (cell.empty) return;
  if (cell.unknown !== undefined) {
    td.createSpan({ cls: "av-cell-unknown", text: cell.unknown });
    return;
  }
  if (cell.text !== undefined) {
    td.textContent = cell.text;
    return;
  }
  if (cell.paras && cell.paras.length) {
    for (const para of cell.paras) {
      const el = td.createEl(para.tag);
      applyCss(el, para.css);
      for (const run of para.runs) {
        if (run.k !== "text" || !run.text) continue;
        const target = run.em ? el.createEl("em") : run.strong ? el.createEl("strong") : run.css?.length ? el.createSpan() : el;
        applyCss(target, run.css ?? []);
        target.appendText(run.text);
      }
    }
  }
}

function emitCellContent(td: HTMLElement, cell: CellModel): void {
  applyCss(td, cell.css ?? []);
  applyCellVisual(td, cell);
  if (cell.text !== undefined) {
    td.textContent = cell.text;
    return;
  }
  if (cell.paras && cell.paras.length) {
    for (const para of cell.paras) {
      const el = td.createEl(para.tag);
      applyCss(el, para.css);
      for (const run of para.runs) {
        if (run.k !== "text" || !run.text) continue;
        el.appendText(run.text);
      }
    }
  }
}

/**
 * Per-cell fill from the document's style archives + readable text color.
 * Numbers header bands use dark fills with white text — a luminance switch
 * keeps contrast right without decoding the full text-style chain.
 *
 * Theme adaptation: white / near-neutral light fills are skipped so cells
 * follow the Obsidian theme (dark themes would glare with white boxes);
 * chromatic highlights (yellow input columns, blue totals, navy headers)
 * always apply — they carry the table's designed emphasis.
 */
function applyCellVisual(td: HTMLElement, cell: CellModel): void {
  applyFillVisual(td, cell.fill, cell.css?.some((d) => d.p === "color") === true);
}

/** Shared fill/contrast application for table cells and canvas shapes. */
function applyFillVisual(el: HTMLElement, fill: string | undefined, hasExplicitColor: boolean): void {
  if (!fill) return;
  // Gradients first: the value contains rgb(...) stops, so a color-first check
  // would either mis-read the first stop or drop the gradient entirely.
  // backgroundColor cannot hold a gradient — it belongs in backgroundImage.
  if (fill.includes("gradient")) {
    el.style.backgroundImage = fill;
    return;
  }
  // Modern CSS rgb() may carry an alpha channel ("rgb(10 27 61 / 62%)") —
  // Keynote's backdrop scrims rely on it, so parse it instead of skipping.
  const m = /rgb\((\d+)[ ,]+(\d+)[ ,]+(\d+)(?:\s*\/\s*([\d.]+)(%)?)?/.exec(fill);
  if (!m) {
    // Any other valid CSS color (named, hex) is better than dropping the fill.
    el.style.backgroundColor = fill;
    return;
  }
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  const alpha = m[4] !== undefined ? (m[5] ? Number(m[4]) / 100 : Number(m[4])) : 1;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  // Fully transparent paint is meaningless; near-white opaque paint lets the
  // theme surface show through (documented behaviour for light documents).
  if (alpha <= 0.01) return;
  if (alpha >= 0.99 && lum >= 0.93 && chroma < 10) return;
  el.style.backgroundColor = fill;
  // Explicit text color (documented style) wins; luminance white is only a
  // contrast fallback when the text style doesn't name a color itself.
  if (alpha >= 0.5 && lum < 0.6 && !hasExplicitColor) el.setCssProps({ color: "rgb(255 255 255)" });
}

/** Shape outline: iWork shapes carry a stroke (color + width) that reads as a
 *  CSS border. Without it, Keynote's pill outlines and card frames vanish. */
function applyStrokeVisual(el: HTMLElement, stroke: string | undefined, basisPt: number): void {
  if (!stroke) return;
  const m = /^([\d.]+)pt\s+solid\s+(.*)$/.exec(stroke);
  if (!m) {
    el.setCssProps({ border: stroke });
    return;
  }
  const widthPt = Number(m[1]);
  // Author-space pt → container percentage (cqw) so the outline scales with
  // the slide, then a px floor keeps hairlines visible at small sizes.
  const pct = basisPt > 0 ? (widthPt / basisPt) * 100 : 0;
  el.setCssProps({ border: `${widthPt > 0 ? Math.max(0.5, pct) : 0}cqw solid ${m[2]}` });
}

/**
 * Corner radius for a decorative shape. Keynote keeps the radius in the shape
 * path data, which the current record walk does not expose, so this infers the
 * authored intent from the frame: a wide shallow outlined box is a pill
 * (rounded ends), a card-sized box gets a soft corner radius.
 */
function applyShapeRadius(el: HTMLElement, d: { geometry?: { w: number; h: number }; stroke?: string; fill?: string }): void {
  const g = d.geometry;
  if (!g || g.w <= 0 || g.h <= 0) return;
  if (!d.stroke && !d.fill) return;
  // Wide and short → pill ends (labels, progress bars).
  if (g.w >= g.h * 2.2 && g.h <= 90) {
    el.addClass("av-shape-pill");
    return;
  }
  // Card/block sized squares carry a soft corner in both apps.
  if (g.w >= 60 && g.h >= 60) el.addClass("av-shape-rounded");
}

// ---------------------------------------------------------------------------
// Keynote slides
// ---------------------------------------------------------------------------

/** Creator Studio slide coordinate space — Keynote 16:9 logical canvas. */
const SLIDE_W = 960;
const SLIDE_H = 540;
/** Full-size Keynote slide canvas: modern decks carry geometry in this space. */
const SLIDE_W_LARGE = 1920;
const SLIDE_H_LARGE = 1080;

/**
 * Canvas slide: every drawable carries explicit geometry in the 960×540pt
 * slide space — rendered absolutely positioned (percentages scale with the
 * card), z-order = array order. Placeholder title/body are fallbacks for
 * slides without drawable geometry.
 */
async function emitSlide(
  root: HTMLElement,
  slide: SlideModel,
  n: number,
  pkg: IworkPackage,
  strings: IworkStrings,
  dark = false,
): Promise<HTMLElement> {
  const el = root.createDiv({ cls: "av-slide" });
  if (dark) el.addClass("av-slide-dark");
  el.dataset.slideIndex = String(n);
  el.createDiv({ cls: "av-slide-num", text: String(n) });
  type Placed = Drawable & { geometry: { x: number; y: number; w: number; h: number } };
  const positioned = slide.drawables.filter((d): d is Placed => d.k !== "skip" && "geometry" in d && d.geometry != null);
  if (positioned.length) {
    // Decks are authored on either a 960×540 or a 1920×1080 canvas (Keynote's
    // default slide size). Normalise per deck from the content extent — using
    // a fixed 960 basis double-scales 1920-based decks and pushes every object
    // off the slide.
    const basis = slideBasis(positioned);
    const canvas = el.createDiv({ cls: "av-slide-canvas" });
    for (const d of positioned) {
      const g = d.geometry;
      const box = canvas.createDiv({ cls: "av-drawable" });
      box.setCssProps({
        left: `${round1((g.x / basis.w) * 100)}%`,
        top: `${round1((g.y / basis.h) * 100)}%`,
        width: `${round1((g.w / basis.w) * 100)}%`,
        height: g.h > 0 ? `${round1((g.h / basis.h) * 100)}%` : "auto",
      });
      await emitDrawableContent(box, d, pkg, strings, dark, basis.w);
    }
  } else {
    // Legacy fallback: placeholder flow rendering
    const titleBox = el.createDiv({ cls: "av-slide-title" });
    await emitParas(titleBox, slide.title, pkg, strings);
    const bodyBox = el.createDiv({ cls: "av-slide-body" });
    await emitParas(bodyBox, slide.body, pkg, strings);
  }
  return el;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * Slide canvas size for one deck. Keynote authors on 960×540 or 1920×1080;
 * pick the standard size that contains the deck's content extent (closest
 * match with a margin), so relative positions stay intact.
 */
function slideBasis(placed: Array<{ geometry: { x: number; y: number; w: number; h: number } }>): { w: number; h: number } {
  let maxRight = 0;
  let maxBottom = 0;
  for (const d of placed) {
    const g = d.geometry;
    maxRight = Math.max(maxRight, g.x + g.w);
    maxBottom = Math.max(maxBottom, g.y + g.h);
  }
  const large = maxRight > SLIDE_W * 1.25 || maxBottom > SLIDE_H * 1.25;
  return large ? { w: SLIDE_W_LARGE, h: SLIDE_H_LARGE } : { w: SLIDE_W, h: SLIDE_H };
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Canvas text scales with the card: convert pt values to container-query
 *  units (slide basis 960pt → 1% = 9.6pt, so Npt = N/9.6 cqw). */
/** Convert pt css values to container-query units against `basisPt` (the
 *  container width the layout was designed at): Npt = N/basis*100 cqw. */
function scaleCss(css: CssDecl[], basisPt: number): CssDecl[] {
  return css.map((d) => {
    const m = /^(-?\d+(?:\.\d+)?)pt$/.exec(d.v);
    return m ? { p: d.p, v: ((Number(m[1]) / basisPt) * 100).toFixed(2) + "cqw" } : d;
  });
}

/** Canvas drawable content: fills for shapes, text for text boxes, images. */
async function emitDrawableContent(box: HTMLElement, d: Drawable, pkg: IworkPackage, strings: IworkStrings, dark = false, scaleBasis = 0): Promise<void> {
  switch (d.k) {
    case "image":
      // Canvas images fill their frame (Keynote scale-to-fill).
      box.addClass("av-drawable-image");
      await emitImage(box, d, pkg, strings);
      return;
    case "table":
      emitTable(box, d);
      return;
    case "textbox": {
      applyCss(box, scaleBasis ? scaleCss(d.css ?? [], scaleBasis) : d.css ?? []);
      applyFillVisual(box, d.fill, (d.css ?? []).some((x) => x.p === "color"));
      const inner = box.createDiv({ cls: "av-textbox-content" });
      await emitParas(inner, d.paras, pkg, strings, undefined, dark, scaleBasis);
      return;
    }
    case "shape": {
      applyCss(box, scaleBasis ? scaleCss(d.css ?? [], scaleBasis) : d.css ?? []);
      applyFillVisual(box, d.fill, (d.css ?? []).some((x) => x.p === "color"));
      applyStrokeVisual(box, d.stroke, scaleBasis);
      applyShapeRadius(box, d);
      if (d.paras.length) {
        const inner = box.createDiv({ cls: "av-shape-content" });
        await emitParas(inner, d.paras, pkg, strings, undefined, dark, scaleBasis);
      }
      return;
    }
    case "group": {
      // Group children store coordinates relative to the group frame, so each
      // child needs its own positioned box — flowing them stacks everything
      // in the group's top-left corner.
      const gw = d.geometry?.w ?? 0;
      const gh = d.geometry?.h ?? 0;
      for (const child of d.children) {
        const cg = child.k === "skip" ? undefined : child.geometry;
        if (!cg || gw <= 0 || gh <= 0) {
          await emitDrawableContent(box, child, pkg, strings, dark, scaleBasis);
          continue;
        }
        const slot = box.createDiv({ cls: "av-group-child" });
        // Group-local percentages of the group frame. A child with w/h = 0 is
        // an auto-sized text run pinned at its anchor: give it the remaining
        // width so the label lays out on one line instead of a 0-wide column.
        // A child with no authored width is an auto-sized label (pill captions,
        // icon labels): let it size to its text and centre it on the anchor
        // horizontally, otherwise it wraps into a narrow column.
        const autoSized = !(cg.w > 0);
        const wPct = autoSized ? 0 : (cg.w / gw) * 100;
        const hPct = cg.h > 0 ? (cg.h / gh) * 100 : 100;
        slot.setCssProps({
          left: `${round2((cg.x / gw) * 100)}%`,
          top: `${round2((cg.y / gh) * 100)}%`,
          width: autoSized ? "auto" : `${round2(wPct)}%`,
          height: `${round2(hPct)}%`,
        });
        if (autoSized) slot.addClass("av-group-child-auto");
        await emitDrawableContent(slot, child, pkg, strings, dark, scaleBasis);
      }
      return;
    }
    case "skip":
      return;
  }
}

/** Embed clip semantics: hide slides outside the range (any-viewer-hidden). */
function applySlideRange(els: HTMLElement[], range: { start: number; end: number }): void {
  if (range.start > els.length) return; // out-of-document range → whole deck
  const end = Math.min(range.end, els.length);
  els.forEach((el, i) => {
    const n = i + 1;
    if (n < range.start || n > end) el.addClass("any-viewer-hidden");
  });
}
