import type { RenderKind } from "./renderers";

/**
 * Fragment (display-syntax) parser for `![[file#fragment]]` embeds.
 *
 * Grammar by renderer kind — case-insensitive, `~` canonical for ranges
 * (`-` accepted), fragments must precede the `|alias` (Obsidian grammar):
 *   pptx / docx / keynote : `page=N` / `N` (single page, N ≡ N~N),
 *                 `page=N~M` / `N~M` (range; open end `page=3~` means "to
 *                 the last page"; keynote pages = slides),
 *   docx only   : any other text = heading fragment (v0.6) — `#章节标题`,
 *                 unresolved headings fall back to the whole document,
 *   sheet /     : `SheetName`, `A1:D10`, `5:20` (rows), `SheetName!A1:D10`,
 *   numbers       `SheetName!5:20` — split at the LAST `!` so names may
 *                 contain spaces/unicode (numbers = Apple spreadsheet,
 *                 same mental model and grammar as xlsx),
 *   html        : any text = element id to scroll into view,
 *   text        : `5:20` — inclusive 1-based line range (v0.8 G2; swapped
 *                 ends normalize; bare numbers NOT accepted — reserved for
 *                 the page mental model).
 *
 * Anything unparsed → null → callers render the whole file (silent fallback).
 */

/** Inclusive 1-based page range; `end` may be POSITIVE_INFINITY ("3~"). */
export interface PageRange {
  start: number;
  end: number;
}

/** Inclusive 1-based cell range; `ec === 0` means "to the last column" (row form `5:20`). */
export interface CellRange {
  sc: number;
  sr: number;
  ec: number;
  er: number;
}

export type ParsedFragment =
  | { type: "pages"; start: number; end: number; raw: string }
  | { type: "heading"; text: string; raw: string }
  | { type: "sheet"; name: string; raw: string }
  | { type: "sheetRange"; sheet?: string; range: CellRange; isRowForm: boolean; raw: string }
  | { type: "element"; id: string; raw: string }
  | { type: "lines"; start: number; end: number; raw: string };

export const OPEN_END = Number.POSITIVE_INFINITY;

// (\d*) — NOT (\d+)? — so an open end ("page=3~") captures "" while a plain
// "page=3" leaves the group undefined: that distinction is the whole grammar.
const PAGE_WITH_PREFIX = /^page=(\d+)(?:[~-](\d*))?$/i;
const PAGE_BARE = /^(\d+)(?:[~-](\d*))?$/;
const CELL_RANGE = /^([A-Za-z]{1,3})(\d+):([A-Za-z]{1,3})(\d+)$/;
const ROW_RANGE = /^(\d+):(\d+)$/;

export function colToLetter(n: number): string {
  let s = "";
  let v = n;
  while (v > 0) {
    const rem = (v - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    v = Math.floor((v - 1) / 26);
  }
  return s;
}

function colToIndex(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** Human-readable normalized form ("A1:D10"), for badges. */
export function formatCellRange(range: CellRange): string {
  const from = `${colToLetter(range.sc)}${range.sr}`;
  const to = range.ec > 0 ? `${colToLetter(range.ec)}${range.er}` : `${range.er}`;
  return `${from}:${to}`;
}

function parsePageForm(m: RegExpExecArray): { start: number; end: number } | null {
  const start = parseInt(m[1], 10);
  if (!Number.isFinite(start) || start < 1) return null;
  let end: number;
  if (m[2] === undefined) {
    end = start; // "page=3" ≡ "3~3"
  } else if (m[2] === "") {
    end = OPEN_END; // "page=3~" → to the last page
  } else {
    end = parseInt(m[2], 10);
    if (!Number.isFinite(end) || end < 1) return null;
  }
  // "8~3" is a typo for "3~8" — normalize instead of failing.
  if (end !== OPEN_END && start > end) {
    return { start: end, end: start };
  }
  return { start, end };
}

function parseCellRangeForm(text: string): CellRange | null {
  const m = CELL_RANGE.exec(text.trim());
  if (!m) return null;
  let sc = colToIndex(m[1]);
  let sr = parseInt(m[2], 10);
  let ec = colToIndex(m[3]);
  let er = parseInt(m[4], 10);
  if (!sc || !ec || !sr || !er) return null;
  if (sc > ec) [sc, ec] = [ec, sc];
  if (sr > er) [sr, er] = [er, sr];
  return { sc, sr, ec, er };
}

function parseRowRangeForm(text: string): CellRange | null {
  const m = ROW_RANGE.exec(text.trim());
  if (!m) return null;
  let sr = parseInt(m[1], 10);
  let er = parseInt(m[2], 10);
  if (!sr || !er) return null;
  if (sr > er) [sr, er] = [er, sr];
  return { sc: 1, sr, ec: 0, er };
}

/**
 * v0.8 B (deep links): split a link's `path#fragment` across BOTH channels
 * the link layer sees. Editor links carry `data-href` / `href` (percent-
 * encoded, hash kept); reading-view chips resolve via `data-path` + text.
 * Splits at the FIRST "#" — link fragments are raw text (a literal `%23` in
 * the filename decodes before splitting never happens here; the hash always
 * wins). Returns null for fragmentless links (native Obsidian behavior).
 */
export function splitLinkFragment(linktext: string): { path: string; fragmentRaw: string } | null {
  const hash = linktext.indexOf("#");
  if (hash < 0) return null;
  const rawPath = linktext.slice(0, hash).trim();
  if (!rawPath) return null; // `[[#heading]]` — same-note heading, never ours
  let path = rawPath;
  let fragmentRaw = linktext.slice(hash + 1).trim();
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    /* keep raw */
  }
  try {
    fragmentRaw = decodeURIComponent(fragmentRaw);
  } catch {
    /* keep raw */
  }
  return { path, fragmentRaw };
}

/** Parse `fragmentRaw` for `kind`; returns null when it matches no form. */
export function parseFragment(raw: string, kind: RenderKind): ParsedFragment | null {
  const text = raw.trim();
  if (!text) return null;

  if (kind === "pptx" || kind === "docx" || kind === "keynote") {
    const m = PAGE_WITH_PREFIX.exec(text) ?? PAGE_BARE.exec(text);
    if (m) {
      const pages = parsePageForm(m);
      if (pages) return { type: "pages", ...pages, raw: text };
    }
    // An explicit "page=" prefix is unambiguous page syntax: when it fails to
    // parse ("page=abc", "page=3~x"), don't let docx reinterpret it as a
    // heading — that lookup can never resolve and would only burn 20 retry
    // frames plus a misleading "标题 page=abc" badge. Fall straight through
    // to "unparsed → whole file".
    if (/^page=/i.test(text)) return null;
    // docx only: any other text is a heading fragment (v0.6) — matched against
    // rendered heading paragraphs; not-found headings fall back to the whole
    // document. pptx/keynote keep the stricter "unparsed → null" behavior.
    if (kind === "docx") return { type: "heading", text, raw: text };
    return null;
  }

  if (kind === "sheet" || kind === "numbers") {
    // "Sheet 2!A1:D10" — the range part never contains "!", so split at the
    // LAST "!" and fall through to sheet-name when the right side isn't one.
    const bang = text.lastIndexOf("!");
    if (bang > 0) {
      const left = text.slice(0, bang).trim();
      const right = text.slice(bang + 1).trim();
      const range = parseCellRangeForm(right) ?? parseRowRangeForm(right);
      if (range && left) {
        return { type: "sheetRange", sheet: left, range, isRowForm: ROW_RANGE.test(right), raw: text };
      }
    }
    const range = parseCellRangeForm(text) ?? parseRowRangeForm(text);
    if (range) {
      return { type: "sheetRange", range, isRowForm: ROW_RANGE.test(text), raw: text };
    }
    return { type: "sheet", name: text, raw: text };
  }

  if (kind === "html") {
    return { type: "element", id: text, raw: text };
  }

  if (kind === "text") {
    // v0.8 G2: `#5:20` — INCLUSIVE 1-based line range. Shape-identical to the
    // sheet row form but dispatched per kind (isolated grammars by design).
    // Bare numbers (`#12`) are deliberately NOT accepted — they stay reserved
    // for the page mental model (docx/pptx); no single-line excerpt form.
    const m = ROW_RANGE.exec(text);
    if (!m) return null;
    let start = parseInt(m[1], 10);
    let end = parseInt(m[2], 10);
    if (!start || !end) return null; // zero rows rejected (rows are 1-based)
    // "20:5" is a typo for "5:20" — normalize instead of failing (same rule
    // as page ranges and cell ranges).
    if (start > end) [start, end] = [end, start];
    return { type: "lines", start, end, raw: text };
  }

  return null; // "card", "iwork", and unparsed fragments
}

// ---------------------------------------------------------------------------
// CSS declaration size syntax (v0.9.1 Z3 — the alias layer, `|` before `#`)
// ---------------------------------------------------------------------------

/** Whitelisted CSS size properties the alias syntax accepts. */
const CSS_SIZE_PROPS = new Set([
  "width", "min-width", "max-width",
  "height", "min-height", "max-height",
]);

/**
 * Value guard: numbers + units + simple math only. Anything that could carry
 * side effects (quotes, braces, `url(`, `expression`, `@`, `var(`, attribute
 * chars) is rejected — the declarations end up as inline styles on the stage.
 */
const CSS_VALUE_SAFE = /^[-\d.,%\s()+*/a-z]*$/i;
const CSS_VALUE_BANNED = /(url|expression|var|attr|calc|image|element|image-set)\s*\(|[{}"'@!;]|\/\*|<|>/i;

export interface CssSizeDecls {
  /** Property order preserved for deterministic style application. */
  decls: Array<{ prop: string; value: string }>;
}

/**
 * Parse a size-alias string like `width:50%;min-width:300px` (the `|` alias
 * slot of `![[file|…]]`). Returns null when nothing valid is found. NOT part
 * of the `#fragment` grammar — this is the alias/size layer that 0.5's numeric
 * `|W / xH / WxH` lives in; numeric aliases short-circuit before this runs.
 */
export function parseCssSizeDecls(alias: string): CssSizeDecls | null {
  const raw = alias.trim();
  if (!raw || !raw.includes(":")) return null;
  const decls: Array<{ prop: string; value: string }> = [];
  for (const part of raw.split(";")) {
    const chunk = part.trim();
    if (!chunk) continue;
    const colon = chunk.indexOf(":");
    if (colon <= 0) return null; // a malformed chunk rejects the whole alias
    const prop = chunk.slice(0, colon).trim().toLowerCase();
    const value = chunk.slice(colon + 1).trim();
    if (!CSS_SIZE_PROPS.has(prop)) return null;
    if (!value || value.length > 64) return null;
    if (!CSS_VALUE_SAFE.test(value) || CSS_VALUE_BANNED.test(value)) return null;
    // A bare number without a unit is not a CSS length — reject (the numeric
    // alias syntax owns bare numbers; `width:300` must be written `300px`).
    if (/^-?\d+(\.\d+)?$/.test(value)) return null;
    decls.push({ prop, value });
  }
  return decls.length ? { decls } : null;
}
