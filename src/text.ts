/**
 * Plain-text rendering (v0.8 G1) — one module, both channels (AGENTS §2).
 *
 * txt has no intrinsic styling, so THEME FOLLOWING is legitimate here
 * (unlike docx/pptx whose colors are file content): themed surface, the
 * monospace token, and wrapping. Encoding ladder: strict UTF-8 → GBK →
 * replacement chars — GBK-encoded .txt files are common in Chinese vaults
 * and Obsidian's bare editor (hard UTF-8) shows them mojibake'd.
 */

import type { Dict } from "./i18n";

/** Hard cap per render, aligned with the html.ts source-view precedent. */
export const TEXT_MAX_CHARS = 1_000_000;

/** Inclusive 1-based line range from the `#5:20` fragment (G2). */
export interface TextLineRange {
  start: number;
  end: number;
}

export interface TextRenderOpts {
  /** Embed clip semantics: show ONLY these lines (frag). */
  lines?: TextLineRange;
  /** Which channel renders — only the embed shows a truncation note. */
  scope: "embed" | "tab";
  /** Tab/embed max height in px (embed scroll clamp). */
  maxHeight?: number;
  /** Translated strings for the truncation note. */
  T: Dict;
}

/**
 * Decode bytes with the fallback ladder: strip a UTF-8 BOM first (a GBK file
 * saved with one would otherwise mojibake it into a 锘 prefix), then strict
 * UTF-8 → GBK → replacement mode.
 */
export function decodeTextData(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const payload = hasBom ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(payload);
  } catch {
    /* not valid UTF-8 — try GBK */
  }
  try {
    return new TextDecoder("gbk").decode(payload);
  } catch {
    /* encoding unsupported — replacement chars below */
  }
  return new TextDecoder().decode(payload);
}

/** Render a .txt into `container` (embed clip + tab full render). */
export async function renderText(container: HTMLElement, data: ArrayBuffer, opts: TextRenderOpts): Promise<void> {
  const full = decodeTextData(data);
  const truncated = full.length > TEXT_MAX_CHARS;
  const shown = truncated ? full.slice(0, TEXT_MAX_CHARS) : full;

  const box = container.createDiv({ cls: "any-viewer-text" });
  if (opts.maxHeight) box.setCssProps({ maxHeight: `${opts.maxHeight}px` });
  const pre = box.createDiv({ cls: "any-viewer-text-body" });

  const lines = shown.split("\n");
  // A trailing newline makes split() emit a phantom empty last line — drop it
  // so `#N:end` clips and the line count stay honest.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();

  // G2 embed semantics: clip to the requested lines. Out-of-range or garbage
  // ranges fall back to the whole file (consistent silent fallback).
  let view = lines;
  if (opts.lines) {
    const { start, end } = opts.lines;
    if (start < 1 || start > lines.length) {
      console.warn(`[Any Viewer] line range starts at ${start} but the file has ${lines.length} line(s) — rendering the whole file`);
    } else {
      view = lines.slice(start - 1, Math.min(end, lines.length));
    }
  }

  // One div per line: keeps search (DOM text walk) and locate (nth-child)
  // trivial; `white-space: pre-wrap` on the container preserves spacing while
  // wrapping long lines.
  for (const line of view) {
    pre.createDiv({ cls: "any-viewer-text-line" }).setText(line);
  }

  if (truncated) {
    box.createDiv({
      cls: "any-viewer-text-note",
      // channel-specific wording, mirroring the sheet truncated/truncatedTab pair
      text: opts.scope === "tab" ? opts.T.textTruncatedTab(TEXT_MAX_CHARS) : opts.T.textTruncated(TEXT_MAX_CHARS),
    });
  }
}

/** DOM element for a 1-based line number (tab locate semantics), or null. */
export function findTextLine(box: HTMLElement, line: number): HTMLElement | null {
  return box.querySelector<HTMLElement>(`.any-viewer-text-line:nth-child(${line})`);
}
