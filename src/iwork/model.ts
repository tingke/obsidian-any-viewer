/**
 * DOM-free model builder: decoded iWork object graph → renderable structures.
 *
 * Pure TypeScript (no DOM, no Obsidian) so the whole pipeline down to
 * "paragraphs with runs, drawables, table cells" is unit-testable in node;
 * src/iwork.ts is the thin DOM emitter on top. Port of the storage/style
 * traversal in dunhamsteve/iwork iwork2html, extended with:
 *   - full recursive style-parent resolution (dunham stops after one level),
 *   - attachments positioned anywhere inside a paragraph (not only at starts),
 *   - graceful legacy handling (old per-paragraph text strings).
 */
import { deref, type IworkPackage } from "./archive";
import { WireReader } from "./wire";
import { msgField, msgList, numField, refField, refList, strField, type IworkMsg } from "./messages";

/** camelCase CSS declaration ready for el.setCssProps(). */
export interface CssDecl {
  p: string;
  v: string;
}

/** A styled text run; css/em/strong absent → plain text. */
export interface TextRun {
  k: "text";
  text: string;
  css?: CssDecl[];
  em?: boolean;
  strong?: boolean;
}

/** Inline attachment: a drawable, or a textual stand-in (page number etc.). */
export interface AttachRun {
  k: "attach";
  drawable?: Drawable;
  /** Drawable record id — poster docs anchor one drawable from many
   *  paragraphs (stacked copies in Pages); dedupe keys on this. */
  ref?: number;
  textual?: string;
}

export type Run = TextRun | AttachRun;

export type ParaTag = "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6";

export interface ParaModel {
  tag: ParaTag;
  css: CssDecl[];
  runs: Run[];
  /** Major section heading (large run type after the cover) — Pages starts a
   *  new page here. */
  sectionHeading?: boolean;
  /** First spacer paragraph after the cover — its page holds only the footer
   *  (the blank page Pages shows between the cover and the first section). */
  pageBreakBefore?: boolean;
}

/** Placed geometry in page points (anchored/floating drawables). */
export interface Geometry {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Drawable =
  | { k: "image"; entry: string | null; width?: number; height?: number; pdf?: boolean; geometry?: Geometry }
  | { k: "table"; name?: string; rows: CellModel[][]; colWidths?: (number | undefined)[]; geometry?: Geometry }
  | { k: "textbox"; paras: ParaModel[]; fill?: string; stroke?: string; css?: CssDecl[]; geometry?: Geometry }
  | { k: "shape"; paras: ParaModel[]; fill?: string; stroke?: string; css?: CssDecl[]; geometry?: Geometry }
  | { k: "group"; children: Drawable[]; geometry?: Geometry }
  | { k: "skip" };

export interface CellModel {
  empty: boolean;
  text?: string;
  paras?: ParaModel[];
  unknown?: string;
  /** Resolved cell fill from the table style archives (css color). */
  fill?: string;
  /** Resolved text style (font/size/color/weight) from the style archives. */
  css?: CssDecl[];
}

export interface SlideModel {
  name?: string;
  title: ParaModel[];
  body: ParaModel[];
  /** All slide drawables in z-order — rendered as an absolutely positioned
   *  canvas over the 960×540pt slide coordinate space (Creator Studio 26
   *  slides carry explicit geometry for every element). */
  drawables: Drawable[];
  /** True when the slide background is dark → light text for colorless runs. */
  darkBg?: boolean;
}

export interface SheetModel {
  name: string;
  drawables: Drawable[];
}

/** One rendered page card: paras + anchored blocks + optional banner background. */
export interface PageFloating {
  drawable: Drawable;
  /** Paragraph after which this positioned object is anchored. */
  afterPara?: number;
  /** Original drawable record, used to suppress duplicate attachment references. */
  ref?: number;
  /** Explicit document page index for floating master/page-group objects. */
  pageIndex?: number;
}

export interface PagesDocModel {
  /** Body paragraphs in document order (flowing document, Pages-style). */
  paras: ParaModel[];
  /** Blocks anchored after a paragraph (tables/textboxes/images in flow). */
  blocks: Array<{ afterPara: number; drawable: Drawable }>;
  /** Positioned drawables outside the text flow. */
  floating: PageFloating[];
  pageWidthPt?: number;
  pageHeightPt?: number;
  /** Document margins (pt). */
  marginLeftPt?: number;
  marginRightPt?: number;
  marginTopPt?: number;
  marginBottomPt?: number;
  /** Page footer text (footer storage), repeated on every page. */
  footerText?: string;
  /** Section-master objects: painted on EVERY page. Pages keeps them as
   *  standalone drawables that no text run references (the author moved them
   *  into the section master so they repeat), so they are collected by being
   * unreferenced rather than by a parent link. */
  repeating?: Drawable[];
}

const PARA_BREAK = /[\n\r\u2028\u2029]+$/;

export function findRecord(pkg: IworkPackage, name: string, fallbackId?: number): IworkMsg | null {
  for (const rec of pkg.records.values()) {
    if (rec.n === name) return rec;
  }
  if (fallbackId !== undefined) {
    const rec = pkg.records.get(fallbackId);
    if (rec && rec.n === name) return rec;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Style resolution (full parent chain, memoized, cycle-safe)
// ---------------------------------------------------------------------------

interface StyleIndex {
  char: Map<number, CssDecl[]>;
  para: Map<number, { css: CssDecl[]; outline?: number }>;
}

function newStyleIndex(): StyleIndex {
  return { char: new Map(), para: new Map() };
}

function mergeCss(base: CssDecl[], over: CssDecl[]): CssDecl[] {
  const map = new Map(base.map((d) => [d.p, d.v]));
  for (const d of over) map.set(d.p, d.v);
  return [...map].map(([p, v]) => ({ p, v }));
}

/** char_properties of a style archive → CSS declarations. */
function charPropsToCss(props: IworkMsg | null): CssDecl[] {
  if (!props) return [];
  const css: CssDecl[] = [];
  if (props.f.bold === true) css.push({ p: "fontWeight", v: "600" });
  if (props.f.italic === true) css.push({ p: "fontStyle", v: "italic" });
  const underline = numField(props, "underline") ?? 0;
  const strikethru = numField(props, "strikethru") ?? 0;
  const decorations: string[] = [];
  if (underline > 0) decorations.push("underline");
  if (strikethru > 0) decorations.push("line-through");
  if (decorations.length) css.push({ p: "textDecoration", v: decorations.join(" ") });
  const size = numField(props, "font_size");
  if (size !== undefined && size > 0) css.push({ p: "fontSize", v: `${round2(size)}pt` });
  const font = strField(props, "font_name");
  if (font) css.push(...fontFamilyCss(font));
  const color = msgField(props, "font_color");
  if (color) {
    const r = numField(color, "r");
    const g = numField(color, "g");
    const b = numField(color, "b");
    if (r !== undefined && g !== undefined && b !== undefined) {
      const a = numField(color, "a") ?? 1;
      css.push({ p: "color", v: `rgba(${pct(r)},${pct(g)},${pct(b)},${round2(a)})` });
    }
  }
  const superscript = numField(props, "superscript") ?? 0;
  if (superscript === 1) css.push({ p: "verticalAlign", v: "super" });
  if (superscript === 2) css.push({ p: "verticalAlign", v: "sub" });
  const caps = numField(props, "capitalization") ?? 0;
  if (caps === 1) css.push({ p: "textTransform", v: "uppercase" });
  if (caps === 2) css.push({ p: "textTransform", v: "lowercase" });
  if (caps === 3) css.push({ p: "textTransform", v: "capitalize" });
  return css;
}

function paraPropsToCss(props: IworkMsg | null): CssDecl[] {
  if (!props) return [];
  const css: CssDecl[] = [];
  // TATvalue mapping per numbers-parser HorizontalJustification:
  // 0=left 1=right 2=center 3=justified 4=auto
  const alignment = numField(props, "alignment") ?? 0;
  if (alignment === 1) css.push({ p: "textAlign", v: "right" });
  if (alignment === 2) css.push({ p: "textAlign", v: "center" });
  if (alignment === 3) css.push({ p: "textAlign", v: "justify" });
  const leftIndent = numField(props, "left_indent") ?? 0;
  if (leftIndent !== 0) css.push({ p: "marginLeft", v: `${round2(leftIndent)}pt` });
  const rightIndent = numField(props, "right_indent") ?? 0;
  if (rightIndent > 0) css.push({ p: "marginRight", v: `${round2(rightIndent)}pt` });
  // First-line indent composes with the left indent in iWork (indent − margin).
  const firstLine = numField(props, "first_line_indent");
  if (firstLine !== undefined) {
    const textIndent = firstLine - leftIndent;
    if (textIndent !== 0) css.push({ p: "textIndent", v: `${round2(textIndent)}pt` });
  }
  // Explicit margins even when 0 — the container resets theme margins so the
  // document's own spacing drives layout (and pagination heights).
  const before = numField(props, "space_before") ?? 0;
  css.push({ p: "marginTop", v: `${round2(before)}pt` });
  const after = numField(props, "space_after") ?? 0;
  css.push({ p: "marginBottom", v: `${round2(after)}pt` });
  const spacing = msgField(props, "line_spacing");
  if (spacing) {
    const mode = numField(spacing, "mode") ?? 0;
    const amount = numField(spacing, "amount");
    if (amount !== undefined && amount > 0) {
      if (mode === 0) css.push({ p: "lineHeight", v: String(round2(amount)) });
      if (mode === 2) css.push({ p: "lineHeight", v: `${round2(amount)}pt` });
    }
  }
  return css;
}

function pct(v: number): number {
  return Math.round(v * 255);
}

/**
 * iWork stores PostScript font names ("PingFangSC-Semibold") that browsers
 * can't match directly — split the style suffix into a CSS weight and the
 * human family name ("PingFang SC"), with CJK fallbacks for coverage.
 */
function fontFamilyCss(name: string): CssDecl[] {
  const weights: Record<string, string> = {
    Thin: "100",
    UltraLight: "100",
    Light: "300",
    Regular: "400",
    Medium: "500",
    Semibold: "600",
    Bold: "700",
    Heavy: "800",
    Black: "900",
  };
  const m = /^(.+?)-(Thin|UltraLight|Light|Regular|Medium|Semibold|Bold|Heavy|Black)$/.exec(name);
  const base = m ? m[1] : name;
  const weight = m ? weights[m[2]] : undefined;
  const original = name.replace(/'/g, "\\'");
  // Camel-split guesses the human family name ("PingFangSC" → "Ping Fang SC")
  // but acronym tails break it ("PingFang SC" is the real name) — stack BOTH;
  // the first that exists wins, CJK fallbacks cover the rest.
  const split = base.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/'/g, "\\'");
  const stack = [...new Set([original, split, "PingFang SC", "Microsoft YaHei"])]
    .map((n) => `'${n}'`)
    .join(", ");
  const css: CssDecl[] = [{ p: "fontFamily", v: `${stack}, sans-serif` }];
  if (weight && weight !== "400") css.push({ p: "fontWeight", v: weight });
  return css;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Parent chain of a style archive (TSS.StyleArchive.parent refs), leaf→root. */
function styleChain(pkg: IworkPackage, msg: IworkMsg): IworkMsg[] {
  const chain: IworkMsg[] = [];
  const seen = new Set<number>();
  let cur: IworkMsg | null = msg;
  while (cur) {
    chain.push(cur);
    const superMsg = msgField(cur, "super");
    const parentRef = refField(superMsg, "parent");
    if (parentRef === undefined || seen.has(parentRef)) break;
    seen.add(parentRef);
    cur = deref(pkg, parentRef);
  }
  return chain; // [leaf, …, root]
}

function resolveCharStyle(pkg: IworkPackage, id: number, memo: StyleIndex): CssDecl[] {
  const cached = memo.char.get(id);
  if (cached) return cached;
  const msg = deref(pkg, id);
  let css: CssDecl[] = [];
  if (msg) {
    // Merge root → leaf so leaf properties win.
    for (const style of styleChain(pkg, msg).reverse()) {
      css = mergeCss(css, charPropsToCss(msgField(style, "char_properties")));
    }
  }
  memo.char.set(id, css);
  return css;
}

function resolveParaStyle(
  pkg: IworkPackage,
  id: number,
  memo: StyleIndex,
): { css: CssDecl[]; outline?: number } {
  const cached = memo.para.get(id);
  if (cached) return cached;
  const msg = deref(pkg, id);
  let css: CssDecl[] = [];
  let outline: number | undefined;
  if (msg) {
    for (const style of styleChain(pkg, msg).reverse()) {
      // A paragraph style's char_properties are the default character
      // formatting for its text (e.g. Keynote text boxes: 58pt title para +
      // 30pt subtitle para in one box) — merge before para properties.
      css = mergeCss(css, charPropsToCss(msgField(style, "char_properties")));
      const pp = msgField(style, "para_properties");
      css = mergeCss(css, paraPropsToCss(pp));
      // Paragraph rules (Pages 段落边框): borders type + stroke color/width.
      const borders = numField(pp, "borders");
      const stroke = msgField(pp, "stroke");
      if (stroke && borders !== undefined && borders > 0) {
        const color = colorToCss(msgField(stroke, "color")) ?? "currentColor";
        const width = numField(stroke, "width") ?? numField(pp, "rule_width") ?? 1;
        const line = `${Math.max(0.5, width)}pt solid ${color}`;
        if (borders === 1) css = mergeCss(css, [{ p: "borderTop", v: line }]);
        else if (borders === 2) css = mergeCss(css, [{ p: "borderBottom", v: line }]);
        else if (borders === 3) css = mergeCss(css, [{ p: "borderTop", v: line }, { p: "borderBottom", v: line }]);
        else if (borders === 4) css = mergeCss(css, [{ p: "border", v: line }]);
      }
      const level = numField(pp, "outline_level");
      if (level !== undefined) outline = level;
    }
  }
  const resolved = { css, outline };
  memo.para.set(id, resolved);
  return resolved;
}

// ---------------------------------------------------------------------------
// Storage → paragraphs
// ---------------------------------------------------------------------------

interface Entry {
  pos: number;
  ref?: number;
}

function entriesOf(table: IworkMsg | null): Entry[] {
  return msgList(table, "entries")
    .map((e) => ({ pos: numField(e, "character_index") ?? 0, ref: refField(e, "object") }))
    .sort((a, b) => a.pos - b.pos);
}

interface PendingAttach {
  pos: number;
  run: AttachRun;
}

/** Build runs for one paragraph range with styles and inline attachments. */
function runsForRange(
  pkg: IworkPackage,
  runes: string[],
  start: number,
  end: number,
  charEntries: Entry[],
  attachments: PendingAttach[],
  memo: StyleIndex,
): Run[] {
  const runs: Run[] = [];
  // Segment boundaries: paragraph edges, char-style entry starts, attachments.
  const bounds = new Set<number>([start, end]);
  for (const e of charEntries) {
    if (e.pos > start && e.pos < end) bounds.add(e.pos);
  }
  for (const a of attachments) {
    if (a.pos > start && a.pos < end) bounds.add(a.pos);
  }
  const points = [...bounds].sort((a, b) => a - b);

  const styleAt = (pos: number): number | undefined => {
    let found: number | undefined;
    for (const e of charEntries) {
      if (e.pos > pos) break;
      found = e.ref;
    }
    return found;
  };

  let attachIdx = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i];
    const to = points[i + 1];
    // Flush attachments scheduled at this boundary before the text.
    while (attachIdx < attachments.length && attachments[attachIdx].pos <= from) {
      runs.push(attachments[attachIdx].run);
      attachIdx++;
    }
    // U+FFFC is iWork's object-replacement character marking inline attachments
    // (which flush as their own runs at this position) — never rendered as text.
    const text = runes.slice(from, to).join("").replace(/\uFFFC/g, "");
    if (text.length === 0) continue;
    const styleRef = styleAt(from);
    if (styleRef === undefined) {
      runs.push({ k: "text", text });
      continue;
    }
    const css = resolveCharStyle(pkg, styleRef, memo);
    if (!css.length) {
      runs.push({ k: "text", text });
    } else if (css.length === 1 && css[0].p === "fontStyle") {
      runs.push({ k: "text", text, em: true });
    } else if (css.length === 1 && css[0].p === "fontWeight") {
      runs.push({ k: "text", text, strong: true });
    } else {
      runs.push({ k: "text", text, css });
    }
  }
  // Trailing attachments exactly at `end` (defensive; normally none).
  while (attachIdx < attachments.length && attachments[attachIdx].pos <= end) {
    runs.push(attachments[attachIdx].run);
    attachIdx++;
  }
  return runs;
}

/** One TSWP.StorageArchive → paragraph models (the whole body of a document). */
export function storageToParas(pkg: IworkPackage, storage: IworkMsg | null): ParaModel[] {
  if (!storage || storage.n !== "TSWP.StorageArchive") return [];
  const texts = Array.isArray(storage.f.text) ? (storage.f.text as string[]) : [];
  if (!texts.length) return [];
  // Modern format: ONE string with \n paragraph separators. Legacy format:
  // one string per paragraph (offset tables then index per-paragraph chunks —
  // unsupported; joining degrades styling but keeps the text readable).
  const legacy = texts.length > 1;
  const full = legacy ? texts.join("\n") : texts[0];
  const runes = Array.from(full);
  const total = runes.length;
  const memo = newStyleIndex();

  const paraEntries = legacy
    ? [] // legacy: no reliable offsets — single block below
    : entriesOf(msgField(storage, "table_para_style"));
  const charEntries = legacy ? [] : entriesOf(msgField(storage, "table_char_style"));

  // Collect inline attachments (drawable/textual) with their rune positions.
  const attachments: PendingAttach[] = [];
  if (!legacy) {
    for (const e of entriesOf(msgField(storage, "table_attachment"))) {
      if (e.ref === undefined) continue;
      const obj = deref(pkg, e.ref);
      if (!obj) continue;
      if (obj.n === "TSWP.DrawableAttachmentArchive") {
        const drawableRef = refField(obj, "drawable");
        const drawable = drawableRef !== undefined ? buildDrawable(pkg, drawableRef) : undefined;
        if (drawable && drawable.k !== "skip") {
          attachments.push({ pos: e.pos, run: { k: "attach", drawable, ref: drawableRef } });
        }
      } else if (obj.n === "TSWP.NumberAttachmentArchive") {
        const text = strField(obj, "string_value") ?? strField(msgField(obj, "super"), "string_equivalent");
        if (text) attachments.push({ pos: e.pos, run: { k: "attach", textual: text } });
      } else if (obj.n === "TSWP.TextualAttachmentArchive") {
        const text = strField(obj, "string_equivalent");
        if (text) attachments.push({ pos: e.pos, run: { k: "attach", textual: text } });
      }
    }
    attachments.sort((a, b) => a.pos - b.pos);
  }

  const paras: ParaModel[] = [];
  const ranges: Array<{ start: number; end: number; ref?: number }> = [];
  if (paraEntries.length) {
    for (let i = 0; i < paraEntries.length; i++) {
      const start = Math.min(Math.max(paraEntries[i].pos, 0), total);
      const end = i + 1 < paraEntries.length ? Math.min(paraEntries[i + 1].pos, total) : total;
      // Preserve zero-length ranges: consecutive paragraph entries represent
      // deliberate blank paragraphs (Pages uses them for visual spacing/page layout).
      if (end >= start) ranges.push({ start, end, ref: paraEntries[i].ref });
    }
  } else {
    ranges.push({ start: 0, end: total });
  }

  let pendingBreak = false;
  for (const range of ranges) {
    const rangeText = runes.slice(range.start, range.end).join("");
    // Pages stores a manual page break as U+0005 at the end of the paragraph
    // it follows (CONTROL_CHARS strips it later, so read it here).
    const breaksAfter = rangeText.includes("\u0005");
    const rangeAttachments = legacy
      ? []
      : attachments.filter((a) => a.pos >= range.start && (a.pos < range.end || (range.end === total && a.pos <= range.end)));
    const runs = legacy
      ? [{ k: "text", text: runes.slice(range.start, range.end).join("") } as Run]
      : runsForRange(pkg, runes, range.start, range.end, charEntries, rangeAttachments, memo);
    // The paragraph separator rune sits at the END of each range — strip it
    // from the last text run. An empty paragraph is NOT dropped: Pages uses
    // blank paragraphs as visual spacing, and they can carry formatting of
    // their own (the cover's rule line under the subtitle is an empty
    // paragraph with a bottom border).
    trimRunsTail(runs);
    const style = range.ref !== undefined ? resolveParaStyle(pkg, range.ref, memo) : { css: [] as CssDecl[], outline: undefined };
    const hasContent = runs.some((r) => (r.k === "text" ? r.text.length > 0 : true));
    if (!hasContent && !style.css.length) continue;
    const level = style.outline ?? 0;
    const tag: ParaTag = level >= 1 && level <= 6 ? (`h${level}` as ParaTag) : "p";
    const model2: ParaModel = { tag, css: style.css, runs };
    if (pendingBreak) model2.pageBreakBefore = true;
    pendingBreak = breaksAfter;
    paras.push(model2);
  }
  return paras;
}

/** Strip trailing paragraph-break runes from the last text run (in place). */
function trimRunsTail(runs: Run[]): void {
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i];
    if (run.k !== "text") return;
    const trimmed = run.text.replace(PARA_BREAK, "");
    if (trimmed.length === run.text.length) return;
    if (trimmed.length > 0) {
      runs[i] = { ...run, text: trimmed };
      return;
    }
    runs.pop();
  }
}

/** Text of a shape/placeholder's embedded storage (textboxes). */
function shapeStorage(pkg: IworkPackage, msg: IworkMsg | null): IworkMsg | null {
  if (!msg) return null;
  const shape = msg.n === "TSWP.ShapeInfoArchive" ? msg : msgField(msg, "super");
  if (!shape || shape.n !== "TSWP.ShapeInfoArchive") return null;
  const storageRef = refField(shape, "containedStorage");
  return storageRef !== undefined ? deref(pkg, storageRef) : null;
}

// ---------------------------------------------------------------------------
// Drawables
// ---------------------------------------------------------------------------

/** Geometry of a drawable (TSD.DrawableArchive somewhere in the super chain). */
function drawableGeometry(pkg: IworkPackage, msg: IworkMsg | null): Geometry | undefined {
  let cur = msg;
  for (let depth = 0; cur && depth < 6; depth++) {
    if (cur.n === "TSD.DrawableArchive") {
      const geom = msgField(cur, "geometry");
      const pos = msgField(geom, "position");
      const size = msgField(geom, "size");
      const x = numField(pos, "x");
      const y = numField(pos, "y");
      const w = numField(size, "width");
      const h = numField(size, "height");
      if (x === undefined || y === undefined || w === undefined || h === undefined) return undefined;
      return { x, y, w, h };
    }
    cur = msgField(cur, "super");
  }
  return undefined;
}

/** One TSP.Reference to a drawable → model. Unknown kinds degrade to "skip". */
export function buildDrawable(pkg: IworkPackage, ref: number): Drawable {
  const msg = deref(pkg, ref);
  if (!msg) return { k: "skip" };
  const geometry = drawableGeometry(pkg, msg);

  if (msg.n === "TSD.ImageArchive") {
    const dataId =
      numField(msgField(msg, "data"), "identifier") ??
      numField(msgField(msg, "originalData"), "identifier") ??
      numField(msgField(msg, "thumbnailData"), "identifier");
    let entry: string | null = null;
    if (dataId !== undefined) {
      const info = pkg.datas.find((d) => numField(d, "identifier") === dataId);
      const fileName = info ? (strField(info, "file_name") ?? strField(info, "preferred_file_name")) : undefined;
      if (fileName) entry = `Data/${fileName}`;
    }
    const size = msgField(msg, "originalSize");
    // Placed geometry (page pt) wins over the original pixel-ish size — it is
    // how big the image actually sits in the document.
    const width = geometry?.w ?? numField(size, "width");
    const height = geometry?.h ?? numField(size, "height");
    return { k: "image", entry, width, height, pdf: entry?.toLowerCase().endsWith(".pdf") === true, geometry };
  }

  if (msg.n === "TST.WPTableInfoArchive" || msg.n === "TST.TableInfoArchive") {
    const modelRef = refField(msg, "tableModel");
    const table: Drawable = modelRef !== undefined ? buildTableModel(pkg, modelRef) : { k: "skip" };
    return table.k === "skip" ? table : { ...table, geometry };
  }

  if (msg.n === "TSWP.ShapeInfoArchive" || msg.n === "KN.PlaceholderArchive") {
    const storage = shapeStorage(pkg, msg);
    const paras = storageToParas(pkg, storage);
    const hasText = paras.some((p) => p.runs.some((r) => r.k === "text" ? r.text.trim().length > 0 : r.k === "attach"));
    // The shape's fill + base text style live on its style chain:
    // style record (TSWP.ShapeStyleArchive 2025) → text_properties.paragraph_style
    // → ParagraphStyleArchive (char props = font/size/color) and the TSD super
    // level (fill).
    const styleRef = msg.n === "TSWP.ShapeInfoArchive" ? refField(msgField(msg, "super"), "style") : undefined;
    const fill = styleRef !== undefined ? resolveShapeFill(pkg, styleRef) : undefined;
    const stroke = styleRef !== undefined ? resolveShapeStroke(pkg, styleRef) : undefined;
    const textCss: CssDecl[] = [];
    if (styleRef !== undefined) {
      const styleRec = deref(pkg, styleRef);
      const pRef = styleRec ? refField(msgField(styleRec, "text_properties"), "paragraph_style") : undefined;
      if (pRef !== undefined) {
        const pCss = resolveTextStyle(pkg, deref(pkg, pRef));
        textCss.push(...pCss);
      }
    }
    const geometry = drawableGeometry(pkg, msg);
    if (!hasText && fill === undefined && stroke === undefined && textCss.length === 0) return { k: "skip" };
    // A text box's own frame is not drawn in Keynote: the visible outline
    // belongs to a separate decorative shape behind the text. Keeping the
    // resolved (usually theme-default) stroke here draws black boxes.
    return hasText
      ? { k: "textbox", paras, fill, css: textCss.length ? textCss : undefined, geometry }
      : { k: "shape", paras: [], fill, stroke, css: textCss.length ? textCss : undefined, geometry };
  }

  if (msg.n === "TSD.GroupArchive") {
    const children = refList(msg, "children")
      .map((childRef) => buildDrawable(pkg, childRef))
      .filter((d) => d.k !== "skip");
    return { k: "group", children, geometry };
  }

  return { k: "skip" };
}

// ---------------------------------------------------------------------------
// Tables (TST tile format)
//
// Two storage generations coexist (field numbers per masaccio/numbers-parser's
// updated protos — the authoritative reference for Numbers 10–14.x):
//   - modern rows carry cell_storage_buffer/cell_offsets (fields 6/7) with
//     per-cell records laid out as version-5 packed binary (parseCellV5),
//   - legacy rows use the pre-BNC fields (3/4) with version-4 records
//     (parseCellPreBnc, the layout dunhamsteve/iwork reverse-engineered).
// Offsets are SIGNED 16-bit (-1 = empty cell); when TileRowInfo.has_wide_offsets
// is set they scale by 4.
// ---------------------------------------------------------------------------

export function buildTableModel(pkg: IworkPackage, modelRef: number): Drawable {
  const tm = deref(pkg, modelRef);
  if (!tm || tm.n !== "TST.TableModelArchive") return { k: "skip" };
  const ds = msgField(tm, "data_store");
  const stringTable = ds ? tableList(pkg, refField(ds, "stringTable")) : [];
  const richTable = ds ? tableList(pkg, refField(ds, "richTextPayloadTable")) : [];
  const styleEntries = ds ? tableList(pkg, refField(ds, "styleTable")) : [];
  const styles: StyleMaps = {
    fills: resolveCellFills(pkg, styleEntries),
    texts: resolveTextStyles(pkg, styleEntries),
    formats: resolveCellFormats(
      [...tableList(pkg, refField(ds, "formatTable")), ...tableList(pkg, refField(ds, "styleTable"))],
    ),
  };
  // Table-default text (body_text_style) applies where a cell carries no
  // explicit text style id.
  const bodyTextRef = refField(tm, "body_text_style");
  if (bodyTextRef !== undefined) {
    const resolved = resolveTextStyle(pkg, deref(pkg, bodyTextRef));
    if (resolved.length) {
      styles.texts.set(-2, resolved);
    }
  }
  const cols = numField(tm, "number_of_columns") ?? 0;
  const tiles = ds ? msgList(msgField(ds, "tiles"), "tiles") : [];

  // Column visibility + widths from the header-column bucket (points; 0-width
  // or hidingState≠0 columns are invisible in the app → skipped here too).
  let visible: number[] = [];
  let widths: (number | undefined)[] | undefined;
  const bucket = deref(pkg, refField(ds, "columnHeaders"));
  if (bucket) {
    const entries = new Map<number, { size: number; hiding: number }>();
    for (const h of msgList(bucket, "headers")) {
      const idx = numField(h, "index") ?? -1;
      if (idx >= 0 && idx < cols) {
        entries.set(idx, { size: numField(h, "size") ?? 0, hiding: numField(h, "hidingState") ?? 0 });
      }
    }
    for (let c = 0; c < cols; c++) {
      // Columns ABSENT from the bucket are ordinary default-width columns —
      // only an explicit hidingState≠0 or zero size hides a column.
      const e = entries.get(c);
      if (e && (e.hiding !== 0 || e.size <= 0)) continue;
      visible.push(c);
      widths = widths ?? new Array(cols).fill(undefined);
      widths[c] = e?.size;
    }
  }
  if (!visible.length) visible = Array.from({ length: cols }, (_, i) => i);

  const rows: CellModel[][] = [];
  for (const tileRef of tiles) {
    const tile = deref(pkg, refField(tileRef, "tile"));
    if (!tile) continue;
    for (const rowInfo of msgList(tile, "rowInfos")) {
      const row: CellModel[] = visible.map(() => ({ empty: true }));
      const wide = rowInfo.f.has_wide_offsets === true;
      const offsetsBytes = (rowInfo.f.cell_offsets ?? rowInfo.f.cell_offsets_pre_bnc) as Uint8Array | undefined;
      const buffer = (rowInfo.f.cell_storage_buffer ?? rowInfo.f.cell_storage_buffer_pre_bnc) as Uint8Array | undefined;
      if (offsetsBytes && buffer) {
        const offsets = parseI16Array(offsetsBytes).map((v) => (v < 0 ? v : wide ? v * 4 : v));
        for (let c = 0; c < visible.length; c++) {
          const src = visible[c];
          const off = src < offsets.length ? offsets[src] : -1;
          if (off < 0 || off >= buffer.length) continue; // empty cell (offset -1, ×4 when wide)
          row[c] = parseCellRecord(pkg, buffer, off, stringTable, richTable, styles);
          const pc = row[c];
          if (!pc.css && pc.fill !== undefined) {
            // filled cells without text style keep default theme text
          }
        }
      }
      rows.push(row);
    }
  }

  // Trim leading/trailing all-empty columns (spacer + unused grid columns —
  // `number_of_columns` often exceeds the used range in saved files) and any
  // fully-empty trailing rows (padding rows Numbers writes for style-only
  // grids). Only cells, not header metadata, decide the used range.
  const used = (c: number): boolean => rows.some((r) => c < r.length && !r[c].empty);
  let first = 0;
  while (first < visible.length && !used(first)) first++;
  let last = visible.length - 1;
  while (last >= first && !used(last)) last--;
  if (last < first) {
    // No cell had content (an empty grid): keep the table's full width so the
    // visible structure survives instead of collapsing to one column.
    first = 0;
    last = Math.max(0, visible.length - 1);
  }
  // A table with dimensions but no stored cell records (a freshly inserted
  // grid) still renders as an empty grid in Pages/Numbers — synthesise the rows
  // so the visible structure survives.
  if (!rows.length) {
    const rowCount = numField(tm, "number_of_rows") ?? 0;
    const synthCols = visible.length || (numField(tm, "number_of_columns") ?? 0);
    for (let r = 0; r < rowCount; r++) {
      rows.push(Array.from({ length: synthCols }, () => ({ empty: true })));
    }
  }

  const trimmed = rows.map((r) => r.slice(first, last + 1));
  // Keep ONE trailing blank row when the document has any: the table's own
  // grid includes that spacer row (visible in Pages/Numbers as an empty band
  // under the last data row). Extra trailing blanks beyond one are noise.
  let trailingBlanks = 0;
  for (let i = trimmed.length - 1; i >= 0 && trimmed[i].every((c) => c.empty); i--) trailingBlanks++;
  // An entirely empty grid keeps its full height (it is the visible table);
  // only a table with data trims surplus blank rows down to one spacer.
  const allBlank = trailingBlanks === trimmed.length;
  if (!allBlank && trailingBlanks > 1) trimmed.splice(trimmed.length - (trailingBlanks - 1));

  const colWidths = widths
    ? (() => {
        const sliced = widths.slice(first, last + 1).map((w) => w ?? numField(tm, "default_column_width"));
        return sliced.some((w) => w !== undefined && w > 0) ? sliced : undefined;
      })()
    : undefined;

  // Numbers shows the table name only when the author enabled it — the
  // default "表格 1" names carry table_name_enabled=false and stay hidden.
  const nameEnabled = tm.f.table_name_enabled === true;
  return {
    k: "table",
    name: nameEnabled ? strField(tm, "table_name") || undefined : undefined,
    rows: trimmed,
    colWidths,
  };
}

/**
 * styleTable entries whose reference decodes as a paragraph/text style
 * (TSWP.ParagraphStyleArchive) → text CSS declarations (font, size, color,
 * weight, alignment). Cell styles and text styles SHARE one key space.
 */
function resolveTextStyles(pkg: IworkPackage, entries: IworkMsg[]): Map<number, CssDecl[]> {
  const map = new Map<number, CssDecl[]>();
  for (const e of entries) {
    const key = numField(e, "key");
    if (key === undefined || map.has(key)) continue;
    const resolved = resolveTextStyle(pkg, deref(pkg, refField(e, "reference")));
    if (resolved.length) map.set(key, resolved);
  }
  return map;
}

/** Character properties of a paragraph/text style chain → CSS. */
function resolveTextStyle(pkg: IworkPackage, msg: IworkMsg | null): CssDecl[] {
  if (!msg) return [];
  const chain = styleChain(pkg, msg).reverse(); // root → leaf
  let css: CssDecl[] = [];
  let align: number | undefined;
  for (const style of chain) {
    css = mergeCss(css, charPropsToCss(msgField(style, "char_properties")));
    const a = numField(msgField(style, "para_properties"), "alignment");
    if (a !== undefined) align = a;
  }
  if (align === 1) css.push({ p: "textAlign", v: "right" });
  if (align === 2) css.push({ p: "textAlign", v: "center" });
  if (align === 3) css.push({ p: "textAlign", v: "justify" });
  return css;
}

/** Shape stroke from its style chain. Keynote's default shape style carries a
 *  black hairline; only the record with the highest override_count holds the
 *  author's actual outline (or none at all), so read the topmost explicit
 *  shape_properties and stop — never inherit the theme hairline. */
function resolveShapeStroke(pkg: IworkPackage, styleRef: number): string | undefined {
  let cur = deref(pkg, styleRef);
  let best: IworkMsg | null = null;
  let bestOverride = -1;
  for (let depth = 0; cur && depth < 8; depth++) {
    if (cur.n !== "TSWP.ShapeStyleArchive") break;
    const tsd = msgField(cur, "super");
    const props = msgField(tsd, "shape_properties");
    if (props) {
      const override = numField(cur, "override_count") ?? 0;
      if (override > bestOverride) {
        bestOverride = override;
        best = props;
      }
    }
    const tss = msgField(tsd, "super");
    const parentRef = tss ? refField(tss, "parent") : undefined;
    cur = parentRef !== undefined ? deref(pkg, parentRef) : null;
  }
  if (!best) return undefined;
  // No explicit stroke in the authoring layer → the shape is unframed.
  const stroke = msgField(best, "stroke");
  if (!stroke) return undefined;
  const color = colorToCss(msgField(stroke, "color"));
  const width = numField(stroke, "width") ?? 0;
  if (!color || width <= 0) return undefined;
  return `${round2(width)}pt solid ${color}`;
}

/** Shape fill from its style chain: record(2025 TSWP) → super(TSD) →
 *  shape_properties.fill → parent(next 2025 record via TSS.StyleArchive.parent). */
function resolveShapeFill(pkg: IworkPackage, styleRef: number): string | undefined {
  let cur = deref(pkg, styleRef);
  for (let depth = 0; cur && depth < 8; depth++) {
    if (cur.n === "TSWP.ShapeStyleArchive") {
      const tsd = msgField(cur, "super"); // TSD.ShapeStyleArchive level
      const fill = msgField(msgField(tsd, "shape_properties"), "fill");
      const css = colorToCss(msgField(fill, "color"));
      if (css) return css;
      const cssGrad = gradientToCss(msgField(fill, "gradient"));
      if (cssGrad) return cssGrad;
      // parent: TSD.super(TSS.StyleArchive).parent → next style record
      const tss = msgField(tsd, "super");
      const parentRef = tss ? refField(tss, "parent") : undefined;
      cur = parentRef !== undefined ? deref(pkg, parentRef) : null;
    } else {
      return undefined;
    }
  }
  return undefined;
}

function gradientToCss(grad: IworkMsg | null | undefined): string | undefined {
  if (!grad) return undefined;
  const stops = msgList(grad, "stops")
    .map((st) => {
      const c = msgField(st, "color");
      if (!c) return null;
      const chan = (f: string) => Math.round(Math.min(1, Math.max(0, numField(c, f) ?? 0)) * 255);
      return `rgb(${chan("r")} ${chan("g")} ${chan("b")})`;
    })
    .filter(Boolean);
  if (stops.length < 2) return undefined;
  const ag = msgField(grad, "anglegradient");
  // iWork gradient angle → CSS deg (both clockwise from 12 o'clock in modern
  // iWork; 0 = vertical top→bottom which matches CSS 180deg).
  const angle = numField(ag, "gradientangle") ?? 0;
  const cssAngle = Math.round((360 - angle) % 360);
  return `linear-gradient(${cssAngle}deg, ${stops.join(", ")})`;
}

/**
 * styleTable entries (ListEntry {key → CellStyleArchive}) → fill colors.
 * Fill properties inherit down the style parent chain, so each chain is
 * walked root → leaf until a color shows up.
 */
function resolveCellFills(pkg: IworkPackage, entries: IworkMsg[]): Map<number, string> {
  const map = new Map<number, string>();
  for (const e of entries) {
    const key = numField(e, "key");
    if (key === undefined || map.has(key)) continue;
    let cur = deref(pkg, refField(e, "reference"));
    for (let depth = 0; cur && depth < 8; depth++) {
      const fill = msgField(msgField(cur, "cell_properties"), "cell_fill");
      const css = colorToCss(msgField(fill, "color"));
      if (css) {
        map.set(key, css);
        break;
      }
      cur = deref(pkg, refField(msgField(cur, "super"), "parent"));
    }
  }
  return map;
}

function colorToCss(color: IworkMsg | null): string | undefined {
  if (!color) return undefined;
  const r = numField(color, "r");
  const g = numField(color, "g");
  const b = numField(color, "b");
  if (r === undefined || g === undefined || b === undefined) return undefined;
  const chan = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  const a = Math.min(1, Math.max(0, numField(color, "a") ?? 1));
  return `rgb(${chan(r)} ${chan(g)} ${chan(b)}${a < 1 ? ` / ${Math.round(a * 100)}%` : ""})`;
}

/** Average luminance of a css color/gradient string (0-1), or undefined. */
function cssLuminance(css: string | undefined): number | undefined {
  if (!css) return undefined;
  const matches = [...css.matchAll(/rgb\((\d+)[ ,]+(\d+)[ ,]+(\d+)/g)];
  if (!matches.length) return undefined;
  let sum = 0;
  for (const m of matches) {
    sum += (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
  }
  return sum / matches.length;
}

function tableList(pkg: IworkPackage, listRef: number | undefined): IworkMsg[] {
  if (listRef === undefined) return [];
  const list = deref(pkg, listRef);
  return list ? msgList(list, "entries") : [];
}

function parseI16Array(bytes: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out.push((bytes[i] | (bytes[i + 1] << 8)) << 16 >> 16); // sign-extend
  }
  return out;
}

const APPLE_EPOCH_OFFSET = 978307200; // 2001-01-01T00:00:00Z in unix seconds

/** Author-set display format for one cell (TST.ListEntry.format). */
interface CellFormat {
  /** numbers-parser FormatType: 256 decimal, 257 currency, 258 percent,
   *  259 scientific, 260 text, 261 date, … */
  type: number;
  /** 253 (DECIMAL_PLACES_AUTO) means "as many as the value needs". */
  decimals: number;
  currency: string;
  thousands: boolean;
  accounting: boolean;
  negativeStyle: number;
}

interface StyleMaps {
  fills: Map<number, string>;
  texts: Map<number, CssDecl[]>;
  formats?: Map<number, CellFormat>;
}

/** Author display formats keyed by list-entry key (TST.ListEntry.format). */
function resolveCellFormats(entries: IworkMsg[]): Map<number, CellFormat> {
  const out = new Map<number, CellFormat>();
  for (const entry of entries) {
    const key = numField(entry, "key");
    const fmt = msgField(entry, "format");
    if (key === undefined || !fmt) continue;
    out.set(key, {
      type: numField(fmt, "format_type") ?? 256,
      decimals: numField(fmt, "decimal_places") ?? 253,
      currency: strField(fmt, "currency_code") ?? "",
      thousands: fmt.f.show_thousands_separator === true,
      accounting: fmt.f.use_accounting_style === true,
      negativeStyle: numField(fmt, "negative_style") ?? 0,
    });
  }
  return out;
}

/** Currency codes → glyphs, mirroring numbers-parser's table (the authoritative
 *  reverse-engineering source for the Numbers archive). */
const CURRENCY_SYMBOLS: Record<string, string> = {
  AUD: "A$", BRL: "R$", CAD: "CA$", CNY: "CN¥", EUR: "€", GBP: "£",
  HKD: "HK$", ILS: "₪", INR: "₹", JPY: "JP¥", KRW: "₩", MXN: "MX$",
  NZD: "NZ$", THB: "฿", TWD: "NT$", USD: "$",
};

/** DECIMAL_PLACES_AUTO — the author left the小数位 automatic. */
const DECIMAL_PLACES_AUTO = 253;

/**
 * Render a cell number the way Numbers does, using the cell's own format
 * record when the table carries one and falling back to General otherwise.
 * Percent cells store the raw ratio (0.482), so they scale by 100.
 */
function formatCellNumber(
  v: number,
  numFormatId: number,
  currencyFormatId: number,
  styles?: StyleMaps,
): string {
  const formats = styles?.formats;
  if (!formats) return formatNumber(v);
  const fmt =
    (currencyFormatId >= 0 ? formats.get(currencyFormatId) : undefined) ??
    (numFormatId >= 0 ? formats.get(numFormatId) : undefined);
  if (!fmt) return formatNumber(v);

  const percent = fmt.type === 258;
  const currency = fmt.type === 257 || fmt.type === 274;
  const scientific = fmt.type === 259;
  let value = percent ? v * 100 : v;

  let negativeWrap = false;
  if (value < 0) {
    if (fmt.negativeStyle === 1) value = -value;
    else if (fmt.negativeStyle >= 2) {
      value = -value;
      negativeWrap = true;
    }
  }

  let body: string;
  if (scientific) {
    body = value.toExponential(fmt.decimals >= DECIMAL_PLACES_AUTO ? undefined : fmt.decimals);
  } else if (fmt.decimals >= DECIMAL_PLACES_AUTO) {
    // Automatic precision: integers grouped, decimals trimmed to 6 places.
    body = formatNumber(value);
  } else {
    body = value.toFixed(fmt.decimals);
    if (fmt.thousands) {
      const neg = body.startsWith("-");
      const bare = neg ? body.slice(1) : body;
      const [intPart, frac] = bare.split(".");
      const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
      body = (neg ? "-" : "") + (frac !== undefined ? `${grouped}.${frac}` : grouped);
    }
  }
  if (percent) body += "%";
  if (currency) {
    const symbol = CURRENCY_SYMBOLS[fmt.currency] ?? (fmt.currency ? `${fmt.currency} ` : "");
    body = symbol + body;
  }
  if (negativeWrap) body = `(${body})`;
  return body;
}

function parseCellRecord(
  pkg: IworkPackage,
  buffer: Uint8Array,
  off: number,
  stringTable: IworkMsg[],
  richTable: IworkMsg[],
  styles?: StyleMaps,
): CellModel {
  const version = buffer[off];
  if (version === 5) return parseCellV5(pkg, buffer, off, stringTable, richTable, styles);
  if (version === 4) return parseCellPreBnc(pkg, buffer, off, stringTable, richTable);
  return { empty: false, unknown: "?" };
}

const CELL_FLAG_BITS = [
  0x1, 0x2, 0x4, 0x8, 0x10, 0x20, 0x40, 0x80, 0x100, 0x200, 0x400, 0x800,
  0x1000, 0x2000, 0x4000, 0x8000, 0x10000, 0x20000, 0x40000, 0x80000,
] as const;

/** Modern (storage version 5) packed cell record. */
function parseCellV5(
  pkg: IworkPackage,
  buffer: Uint8Array,
  off: number,
  stringTable: IworkMsg[],
  richTable: IworkMsg[],
  styles?: StyleMaps,
): CellModel {
  try {
    const cellType = buffer[off + 1];
    const flags =
      (buffer[off + 8] | (buffer[off + 9] << 8) | (buffer[off + 10] << 16) | (buffer[off + 11] << 24)) | 0;
    let p = off + 12;
    let d128: number | undefined;
    let dbl: number | undefined;
    let seconds: number | undefined;
    let stringId = -1;
    let richId = -1;
    let styleId = -1;
    let textStyleId = -1;
    let numFormatId = -1;
    let currencyFormatId = -1;
    for (const bit of CELL_FLAG_BITS) {
      if (!(flags & bit)) continue;
      switch (bit) {
        case 0x1: // decimal128 number
          d128 = unpackDecimal128(buffer, p);
          p += 16;
          break;
        case 0x2: // double (number / bool / duration value)
          dbl = readF64(buffer, p);
          p += 8;
          break;
        case 0x4: // double (date seconds since 2001)
          seconds = readF64(buffer, p);
          p += 8;
          break;
        case 0x8: // string table id
          stringId = readU32(buffer, p);
          p += 4;
          break;
        case 0x10: // rich text table id
          richId = readU32(buffer, p);
          p += 4;
          break;
        case 0x20: // cell style id (styleTable key → fill color)
          styleId = readU32(buffer, p);
          p += 4;
          break;
        case 0x40: // text style id (styleTable key → font/size/color)
          textStyleId = readU32(buffer, p);
          p += 4;
          break;
        // Display-format ids per numbers-parser's flag table: 0x2000 is the
        // numeric format, 0x4000 the currency format (0x1000 is not a format —
        // it is the suggestion id). Both index the table's format list.
        case 0x2000:
          numFormatId = readU32(buffer, p);
          p += 4;
          break;
        case 0x4000:
          currencyFormatId = readU32(buffer, p);
          p += 4;
          break;
        default:
          p += 4; // style / formula ids — irrelevant for preview
          break;
      }
      if (p > buffer.length) return { empty: false, unknown: "?" };
    }
    const fill = styles?.fills.get(styleId);
    const css = styles?.texts.get(textStyleId);

    switch (cellType) {
      case 0: // genericCellType — no value
        return { empty: true };
      case 2: // numberCellType
      case 10: // currency cell type (CURRENCY_CELL_TYPE — not in the enum)
        return {
          empty: false,
          text: formatCellNumber(d128 ?? dbl ?? 0, numFormatId, currencyFormatId, styles),
          fill,
          css,
        };
      case 3: { // textCellType
        const entry = stringTable.find((e) => (numField(e, "key") ?? -1) === stringId);
        return { empty: false, text: entry ? (strField(entry, "string") ?? "") : "", fill, css };
      }
      case 5: { // dateCellType
        const date = new Date(((seconds ?? 0) + APPLE_EPOCH_OFFSET) * 1000);
        return { empty: false, text: Number.isNaN(date.getTime()) ? "?" : date.toLocaleString(), fill, css };
      }
      case 6: // boolCellType
        return { empty: false, text: (dbl ?? 0) > 0 ? "TRUE" : "FALSE", fill, css };
      case 7: // durationCellType
        return { empty: false, text: formatDuration(dbl ?? seconds ?? 0), fill, css };
      case 9: { // automaticCellType → rich text payload
        const entry = richTable.find((e) => (numField(e, "key") ?? -1) === richId);
        const payloadRef = entry ? refField(entry, "richTextPayload") : undefined;
        const payload = payloadRef !== undefined ? deref(pkg, payloadRef) : null;
        const storageRef = payload ? refField(payload, "storage") : undefined;
        const storage = storageRef !== undefined ? deref(pkg, storageRef) : null;
        const paras = storageToParas(pkg, storage);
        return paras.length ? { empty: false, paras, fill, css } : { empty: true };
      }
      default:
        return { empty: false, unknown: `type ${cellType}`, fill, css };
    }
  } catch {
    return { empty: false, unknown: "?" };
  }
}

/** IEEE decimal128 (Apple packs it little-endian with biased exponent). */
function unpackDecimal128(buffer: Uint8Array, at: number): number {
  const exp = (((buffer[at + 15] & 0x7f) << 7) | (buffer[at + 14] >> 1)) - 6176;
  let mantissa = buffer[at + 14] & 1;
  for (let i = at + 13; i >= at; i--) {
    mantissa = mantissa * 256 + buffer[i];
  }
  if (buffer[at + 15] & 0x80) mantissa = -mantissa;
  return mantissa * 10 ** exp;
}

function readU32(buffer: Uint8Array, at: number): number {
  return (buffer[at] | (buffer[at + 1] << 8) | (buffer[at + 2] << 16) | (buffer[at + 3] << 24)) >>> 0;
}

function readF64(buffer: Uint8Array, at: number): number {
  return new DataView(buffer.buffer, buffer.byteOffset + at, 8).getFloat64(0, true);
}

function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (mins) parts.push(`${mins}m`);
  if (secs || !parts.length) parts.push(`${secs}s`);
  return parts.join(" ");
}

/** Numbers renders plain numbers with a thousands separator (2,000 / 50,000)
 *  and keeps a bounded number of decimals. The file's per-cell format record
 *  is not reachable from the parsed tables, so this is the app's default
 *  General presentation rather than a per-cell format. */
function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  const rounded = Math.round(v * 1e6) / 1e6;
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const [intPart, fracPart] = String(abs).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const body = fracPart ? `${grouped}.${fracPart}` : grouped;
  return negative ? `-${body}` : body;
}

/** Legacy (storage version 4) packed cell record — pre-BNC files only. */
function parseCellPreBnc(
  pkg: IworkPackage,
  buffer: Uint8Array,
  off: number,
  stringTable: IworkMsg[],
  richTable: IworkMsg[],
): CellModel {
  try {
    const cellType = buffer[off + 1];
    const flags = buffer[off + 4] | (buffer[off + 5] << 8);
    const o = off + 8 + popcount(flags) * 4;
    if (o + 4 > buffer.length) return { empty: true }; // at least the key u32 must fit
    const key = readU32(buffer, o);

    switch (cellType) {
      case 0:
        return { empty: true };
      case 2: // numberCellType
      case 10: { // currency cell type
        if (o + 8 > buffer.length) return { empty: false, unknown: "?" };
        return { empty: false, text: formatNumber(readF64(buffer, o)) };
      }
      case 5: {
        if (o + 8 > buffer.length) return { empty: false, unknown: "?" };
        const date = new Date((readF64(buffer, o) + APPLE_EPOCH_OFFSET) * 1000);
        return { empty: false, text: Number.isNaN(date.getTime()) ? "?" : date.toLocaleString() };
      }
      case 6: {
        if (o + 8 > buffer.length) return { empty: false, unknown: "?" };
        const value = readF64(buffer, o);
        return { empty: false, text: value === 0 ? "FALSE" : value === 1 ? "TRUE" : String(value) };
      }
      case 3: {
        const entry = stringTable.find((e) => (numField(e, "key") ?? -1) === key);
        return { empty: false, text: entry ? (strField(entry, "string") ?? "") : "" };
      }
      case 9: {
        const entry = richTable.find((e) => (numField(e, "key") ?? -1) === key);
        const payloadRef = entry ? refField(entry, "richTextPayload") : undefined;
        const payload = payloadRef !== undefined ? deref(pkg, payloadRef) : null;
        const storageRef = payload ? refField(payload, "storage") : undefined;
        const storage = storageRef !== undefined ? deref(pkg, storageRef) : null;
        const paras = storageToParas(pkg, storage);
        return paras.length ? { empty: false, paras } : { empty: true };
      }
      default:
        return { empty: false, unknown: `type ${cellType}` };
    }
  } catch {
    return { empty: false, unknown: "?" };
  }
}

function popcount(v: number): number {
  let c = 0;
  while (v !== 0) {
    v &= v - 1;
    c++;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Document builders (one per app)
// ---------------------------------------------------------------------------

// Anchor/field marker control chars that leak into storage text — built from
// codepoints (no-control-regex forbids literal control ranges).
const CONTROL_CHARS = new RegExp(
  '[' + [0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31].map((c) => '\\u' + c.toString(16).padStart(4, '0')).join('') + ']',
  'g',
);

export function buildPagesModel(pkg: IworkPackage): PagesDocModel {
  const doc = findRecord(pkg, "TP.DocumentArchive", 1);
  const bodyRef = doc ? refField(doc, "body_storage") : undefined;
  const body = bodyRef !== undefined ? deref(pkg, bodyRef) : null;
  const paras = storageToParas(pkg, body);

  // Hoist anchored attachments OUT of the paragraph flow — Pages positions
  // them outside the run flow (inline rendering shatters the paragraph into
  // side-by-side image+text fragments). Geometry beyond a small anchor offset
  // means a page-positioned drawable; otherwise it's a block anchored at the
  // paragraph it sat in.
  const hoistedBlocks: Array<{ afterPara: number; drawable: Drawable }> = [];
  const hoistedFloating: PageFloating[] = [];
  const kept: ParaModel[] = [];
  let coverDone = false;
  // Poster brochures anchor the SAME banner image at every paragraph — Pages
  // stacks identical copies at one spot, showing one. Keep the first.
  const seenAnchors = new Set<string>();
  // Same rule for page-positioned objects: they are anchored by several
  // paragraphs but exist once, so dedupe by drawable record id.
  const seenFloating = new Set<number>();
  for (const para of paras) {
    const rest: Run[] = [];
    const paraBlocks: Drawable[] = [];
    for (const run of para.runs) {
      if (run.k === "attach" && run.drawable) {
        const d = run.drawable;
        const g = d.k === "skip" ? undefined : d.geometry;
        if (g && (Math.abs(g.x) > 4 || Math.abs(g.y) > 4)) {
          const sig = run.ref ?? -1;
          if (sig < 0 || !seenFloating.has(sig)) {
            if (sig >= 0) seenFloating.add(sig);
            hoistedFloating.push({ drawable: d, afterPara: kept.length, ref: run.ref });
          }
        } else {
          const sig = run.ref !== undefined
            ? `ref:${run.ref}`
            : d.k === "image"
              ? `${d.entry ?? ""}|${g ? `${g.x},${g.y},${g.w},${g.h}` : "nog"}`
              : `block:${d.k}`;
          if (!seenAnchors.has(sig)) {
            seenAnchors.add(sig);
            paraBlocks.push(d);
          }
        }
        continue;
      }
      if (run.k === "text") {
        const cleaned = run.text.replace(CONTROL_CHARS, "");
        if (cleaned.length === 0) continue;
        if (cleaned !== run.text) rest.push({ ...run, text: cleaned });
        else rest.push(run);
        continue;
      }
      rest.push(run);
    }
    // Empty paragraphs stay: Pages renders them as blank lines and the
    // pagination depends on their heights.
    const model2: ParaModel = { ...para, runs: rest };
    // Cover ends at the first long body paragraph; afterwards a large-type
    // para WITHOUT a numbered prefix is a major section heading (产品能力 /
    // 套餐与行动指南) → Pages starts a new page there. Numbered subsections
    // (01 四大 AI 场景 …) stay on the same page.
    if (!coverDone && paraText(model2).length >= 50) coverDone = true;
    if (coverDone && maxRunFontSize(model2) >= 16 && !/^\d{2}\s/.test(paraText(model2))) {
      model2.sectionHeading = true;
    }
    kept.push(model2);
    const after = kept.length - 1;
    for (const d of paraBlocks) hoistedBlocks.push({ afterPara: after, drawable: d });
  }

  const floating: PageFloating[] = hoistedFloating;
  const floatingRef = doc ? refField(doc, "floating_drawables") : undefined;
  const floatingMsg = floatingRef !== undefined ? deref(pkg, floatingRef) : null;
  for (const group of msgList(floatingMsg, "page_groups")) {
    const pageIndex = numField(group, "page_index");
    const refs = [
      ...msgList(group, "drawables"),
      ...msgList(group, "foreground_drawables"),
      ...msgList(group, "background_drawables"),
    ];
    for (const entry of refs) {
      const drawableRef = refField(entry, "drawable");
      if (drawableRef === undefined) continue;
      if (seenFloating.has(drawableRef)) continue;
      const drawable = buildDrawable(pkg, drawableRef);
      if (drawable.k === "skip") continue;
      seenFloating.add(drawableRef);
      floating.push({ drawable, pageIndex, ref: drawableRef });
    }
  }

  // Section-master objects (Pages: Arrange > Section Masters > Move Object to
  // Section Master) repeat on every page. They are NOT anchored by any text run
  // and nothing references them, so the reliable signal is "a drawable record
  // that no other record points at".
  const repeating: Drawable[] = [];
  const referenced = collectReferencedIds(pkg);
  for (const [id, rec] of pkg.records) {
    if (rec.n !== "TSWP.ShapeInfoArchive" && rec.n !== "TSD.ImageArchive") continue;
    if (referenced.has(id)) continue;
    const drawable = buildDrawable(pkg, id);
    if (drawable.k === "skip") continue;
    if (!drawable.geometry) continue;
    repeating.push(drawable);
  }

  // Page footer: the dedicated footer storage (kind 1) holds the running
  // footer text ("doc name · url"), repeated at the bottom of every page.
  let footerText: string | undefined;
  for (const rec of pkg.records.values()) {
    if (rec.n !== "TSWP.StorageArchive") continue;
    if (rec === body) continue;
    if (numField(rec, "kind") !== 1) continue;
    const texts = Array.isArray(rec.f.text) ? rec.f.text : [];
    const joined = texts.join(" ").trim();
    if (joined && joined.length <= 120) footerText = joined;
  }

  return {
    paras: kept,
    floating,
    blocks: hoistedBlocks,
    pageWidthPt: doc ? numField(doc, "page_width") : undefined,
    pageHeightPt: doc ? numField(doc, "page_height") : undefined,
    marginLeftPt: doc ? numField(doc, "left_margin") : undefined,
    marginRightPt: doc ? numField(doc, "right_margin") : undefined,
    marginTopPt: doc ? numField(doc, "top_margin") : undefined,
    marginBottomPt: doc ? numField(doc, "bottom_margin") : undefined,
    footerText,
    repeating: repeating.length ? repeating : undefined,
  };
}

/** Ids referenced by any record (varint fields, and field-1 refs inside
 *  length-delimited sub-messages). Used to spot orphaned section-master
 *  drawables that no anchor points at. */
function collectReferencedIds(pkg: IworkPackage): Set<number> {
  const seen = new Set<number>();
  for (const rec of pkg.records.values()) {
    if (!rec.raw) continue;
    try {
      const rd = new WireReader(rec.raw, rec.raw.length);
      while (!rd.done) {
        const tag = rd.uvarint();
        const wt = tag % 8;
        if (wt === 0) seen.add(rd.uvarint());
        else if (wt === 2) {
          const b = rd.bytes();
          try {
            const ir = new WireReader(b, b.length);
            while (!ir.done) {
              const t2 = ir.uvarint();
              const n2 = Math.floor(t2 / 8), w2 = t2 % 8;
              if (n2 === 1 && w2 === 0) seen.add(ir.uvarint());
              else ir.skip(w2);
            }
          } catch { /* opaque */ }
        } else if (wt === 1) rd.skip(1);
        else if (wt === 5) rd.skip(5);
        else break;
      }
    } catch { /* opaque */ }
  }
  return seen;
}

/** Largest run font size (pt) in a paragraph, from its resolved char styles. */
function maxRunFontSize(para: ParaModel): number {
  let max = 0;
  for (const r of para.runs) {
    if (r.k !== "text") continue;
    const decl = r.css?.find((d) => d.p === "fontSize");
    if (decl) max = Math.max(max, parseFloat(decl.v) || 0);
  }
  return max;
}

function paraText(para: ParaModel): string {
  return para.runs.map((r) => (r.k === "text" ? r.text : "")).join("").trim();
}

/** Collect slide ids reachable from the show root. References are recognized
 *  SEMANTICALLY (a TSP.Reference sub-message = exactly one field-1 varint) so
 *  opaque bytes (strings, packed data) can't pollute the walk, and traversal
 *  stops at slide/theme leaves so template slides never leak in. */
export function collectReachableIds(pkg: IworkPackage, rootId: number, out: number[], seen: Set<number>, depth = 0): void {
  if (depth > 10 || seen.has(rootId)) return;
  seen.add(rootId);
  const rec = pkg.records.get(rootId);
  if (!rec || !rec.raw) return;
  if (rec.n === "KN.SlideArchive") {
    if (!out.includes(rootId)) out.push(rootId);
    return;
  }
  if (rec.n === "KN.ThemeArchive") return;
  try {
    const rd = new WireReader(rec.raw, rec.raw.length);
    while (!rd.done) {
      const tag = rd.uvarint();
      const wt = tag % 8;
      if (wt !== 2) {
        rd.skip(wt);
        continue;
      }
      const b = rd.bytes();
      const ref = referenceId(b);
      if (ref !== undefined && pkg.records.has(ref)) {
        collectReachableIds(pkg, ref, out, seen, depth + 1);
      } else if (depth < 6) {
        // Nested archive (no reference shape) — walk it for references too.
        walkRefsTolerant(b, 0, b.length, (id) => {
          if (pkg.records.has(id)) collectReachableIds(pkg, id, out, seen, depth + 1);
        });
      }
    }
  } catch { return; }
}

/** True when the bytes parse as exactly a field-1 varint (TSP.Reference). */
function referenceId(b: Uint8Array): number | undefined {
  try {
    const rd = new WireReader(b, b.length);
    const tag = rd.uvarint();
    if (Math.floor(tag / 8) !== 1 || tag % 8 !== 0) return undefined;
    const v = rd.uvarint();
    return v;
  } catch {
    return undefined;
  }
}

function walkRefsTolerant(buf: Uint8Array, start: number, end: number, visit: (id: number) => void): void {
  const rd = new WireReader(buf, end); rd.pos = start;
  while (!rd.done) {
    let tag: number;
    try { tag = rd.uvarint(); } catch { return; }
    const wt = tag % 8;
    try {
      if (wt === 2) {
        const b = rd.bytes();
        const ref = referenceId(b);
        if (ref !== undefined) visit(ref);
        else if (b.length < 4096) walkRefsTolerant(buf, b.byteOffset, b.byteOffset + b.byteLength, visit);
      } else if (wt === 0) rd.uvarint();
      else if (wt === 1) rd.skip(1);
      else if (wt === 5) rd.skip(5);
      else return;
    } catch { return; }
  }
}

export function buildSlidesModel(pkg: IworkPackage): SlideModel[] {
  // Primary: the document's show tree (KN.DocumentArchive.show → slide nodes)
  // — the deck's real slides in order, excluding theme/template slides.
  const doc = findRecord(pkg, "KN.DocumentArchive", 1);
  const showRef = doc ? refField(doc, "show") : undefined;
  const slideIds: number[] = [];
  if (showRef !== undefined) {
    collectReachableIds(pkg, showRef, slideIds, new Set<number>());
  }
  // Fallback: PackageMetadata slide locators (older files).
  if (!slideIds.length) {
    const locatorIds = pkg.components
      .filter((c) => (strField(c, "preferred_locator") ?? "").includes("Slide"))
      .map((c) => numField(c, "identifier") ?? 0)
      .filter((id) => id > 0)
      .sort((a, b) => a - b);
    slideIds.push(...(locatorIds.length > 0 ? locatorIds : [...pkg.records.entries()].filter(([, m]) => m.n === "KN.SlideArchive").map(([id]) => id).sort((a, b) => a - b)));
  }

  const slides: SlideModel[] = [];
  for (const id of slideIds) {
    const slide = pkg.records.get(id);
    if (!slide || slide.n !== "KN.SlideArchive") continue;
    const title = storageToParas(pkg, shapeStorage(pkg, deref(pkg, refField(slide, "titlePlaceholder"))));
    const body = storageToParas(pkg, shapeStorage(pkg, deref(pkg, refField(slide, "bodyPlaceholder"))));
    const drawables = refList(slide, "drawables").map((ref) => buildDrawable(pkg, ref));
    // Dark background detection: the first full-slide filled shape (the
    // Keynote backdrop rectangle) decides light-vs-dark text for the slide.
    let darkBg = false;
    for (const d of drawables) {
      if (d.k !== "shape" || !d.geometry || d.geometry.w < 900 || d.geometry.h < 500) continue;
      const lum = cssLuminance(d.fill);
      if (lum !== undefined) darkBg = lum < 0.55;
      break;
    }
    slides.push({ name: strField(slide, "name"), title, body, drawables, darkBg });
  }
  return slides;
}

export function buildNumbersModel(pkg: IworkPackage): SheetModel[] {
  const doc = findRecord(pkg, "TN.DocumentArchive", 1);
  if (!doc) return [];
  const sheets: SheetModel[] = [];
  for (const sheetRef of refList(doc, "sheets")) {
    const sheet = deref(pkg, sheetRef);
    if (!sheet || sheet.n !== "TN.SheetArchive") continue;
    const drawables = refList(sheet, "drawable_infos")
      .map((ref) => buildDrawable(pkg, ref))
      .filter((d) => d.k !== "skip");
    sheets.push({ name: strField(sheet, "name") ?? "", drawables });
  }
  return sheets;
}
