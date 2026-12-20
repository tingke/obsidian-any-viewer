import { TFile } from "obsidian";
import type AnyViewerPlugin from "./main";
import type { AnyViewerSettings } from "./settings";
import { buildFileCard } from "./card";
import { buildDocxOutline, findDocxHeading, renderDocx, type DocxOutlineEntry } from "./docx";
import type { PageRange, ParsedFragment } from "./fragment";
import { renderHtmlFrame, renderHtmlSource, createVaultAssetReader, currentColorScheme } from "./html";
import type { ReadingPosition } from "./positions";
import { renderPptx } from "./pptx";
import { renderSheet, type SheetRenderOpts } from "./sheet";
import { renderIworkKeynote, renderIworkNumbers, renderIworkPages, locateIworkKeynote, type IworkStrings } from "./iwork";
import { findTextLine, renderText } from "./text";
import { DOCX_EXTS, HTML_EXTS, IWORK_EXTS, KEY_EXTS, NUMBERS_EXTS, PAGES_EXTS, PPTX_EXTS, SHEET_EXTS, TEXT_EXTS, pluginAbsolutePath } from "./util";
import { t } from "./i18n";

export type RenderKind = "docx" | "sheet" | "pptx" | "html" | "text" | "pages" | "keynote" | "numbers" | "card";

/** Map a lowercase extension to the renderer kind; disabled formats are skipped entirely
 *  (leaving them to Obsidian or other plugins), unknown types fall back to the card. */
export function kindForExt(
  ext: string,
  opts: { docx: boolean; sheet: boolean; pptx: boolean; html: boolean; text: boolean; iwork: boolean; card: boolean }
): RenderKind | null {
  if (DOCX_EXTS.includes(ext)) return opts.docx ? "docx" : null;
  if (SHEET_EXTS.includes(ext)) return opts.sheet ? "sheet" : null;
  if (PPTX_EXTS.includes(ext)) return opts.pptx ? "pptx" : null;
  if (HTML_EXTS.includes(ext)) return opts.html ? "html" : null;
  if (TEXT_EXTS.includes(ext)) return opts.text ? "text" : null;
  if (IWORK_EXTS.includes(ext)) {
    if (!opts.iwork) return null;
    if (PAGES_EXTS.includes(ext)) return "pages";
    if (KEY_EXTS.includes(ext)) return "keynote"; // .key and legacy .keynote
    if (NUMBERS_EXTS.includes(ext)) return "numbers";
  }
  return opts.card ? "card" : null;
}

/** Per-embed rendering options (sizes, header bar, html scripts, fragment). */
export interface RenderIntoOptions {
  /** Display width hint in px (from `![[file|300]]` / width attr). */
  widthHint?: number;
  /** CSS declaration sizes (v0.9.1 Z3, `![[file|width:50%]]`) — embed only;
   *  numeric aliases win and short-circuit these (v0.8 priority ruling). */
  cssSizes?: import("./fragment").CssSizeDecls;
  /** Display height hint in px (from `![[file|300x200]]` / height attr). */
  heightHint?: number;
  /** Slide width for pptx rendering (px). */
  pptxWidth?: number;
  /** Slide viewport height for pptx rendering (px). */
  pptxHeight?: number;
  /** Max height in px (embeds only; views fill the pane). */
  maxHeight?: number;
  /** Show filename header bar with actions. */
  showHeader?: boolean;
  /** Allow JavaScript inside embedded HTML files. */
  allowScripts?: boolean;
  /** Bypass the shared render queue — user-initiated tab renders jump ahead. */
  direct?: boolean;
  /** Display-syntax fragment for INLINE embeds — renderers clip to it. */
  frag?: ParsedFragment;
  /** Display-syntax fragment for TAB/locate mode — render the FULL file, then bring this position into view. */
  locate?: ParsedFragment;
  /** Tab-only memory restore hint: remembered active worksheet (sheet kind, no fragment). */
  memorySheet?: string;
  /** Tab-only HTML view mode: true renders the raw source instead of the iframe. */
  htmlSource?: boolean;
}

/** Card renderers draw without file bytes; binary renderers get real data. */
export const EMPTY_DATA = new ArrayBuffer(0);

/** Everything a renderer needs to draw one file into a stage element. */
export interface RenderContext {
  plugin: AnyViewerPlugin;
  file: TFile;
  /** The `.any-viewer-frame` root (width fallbacks). */
  host: HTMLElement;
  /** The `.any-viewer-stage` container to render into. */
  stage: HTMLElement;
  /** File bytes; `EMPTY_DATA` for renderers that skip reading (card). */
  data: ArrayBuffer;
  frag?: ParsedFragment;
  opts: RenderIntoOptions;
}

/**
 * One renderer per supported kind. Concrete subclasses own everything
 * kind-specific: scroll behavior, fragment → options mapping, and the call
 * into the underlying engine. Adding a format = one subclass + one registry
 * entry; embed/tab plumbing (header, loading, errors, fragments) stays shared.
 */
export abstract class FileRenderer {
  abstract readonly kind: RenderKind;
  /** Renders its own scrolling surface (pptx/html) — stage gets no scroll clamp. */
  readonly selfScrolling: boolean = false;
  /** Read the file bytes before render; card renderers draw without them. */
  readonly needsBinary: boolean = true;
  /**
   * Double-click on embed content opens the tab view. Text-like kinds (txt)
   * opt OUT: double-click is word-selection there, same rationale as the
   * html source-mode exemption in embed.ts.
   */
  readonly dblclickOpensTab: boolean = true;

  abstract render(ctx: RenderContext): Promise<void>;

  /**
   * Locate mode (tab view): called after a full unclipped render to bring the
   * fragment position into view (scroll/activate). Default: nothing to do.
   */
  locate?(ctx: RenderContext): void;

  /**
   * Tab-view reading-position memory: the element whose scrollTop encodes the
   * reading position. Default: the stage itself. Return null to opt out
   * (html scrolls inside its iframe — out of M0 scope).
   */
  scrollSurface?(stage: HTMLElement): HTMLElement | null;

  /**
   * Re-apply a remembered reading position post-render. Default: set the
   * surface's scrollTop directly. Override when layout settles asynchronously
   * (pptx builds slides incrementally).
   */
  restorePosition?(stage: HTMLElement, mem: ReadingPosition): void;

  /** Extra position info to store alongside scrollTop (e.g. active worksheet). */
  positionHint?(stage: HTMLElement): { sheet?: string } | undefined;

  /**
   * Tab-view outline entries built from the rendered stage (docx headings).
   * Return [] when the document has no outline. Call after render resolves.
   */
  buildOutline?(stage: HTMLElement): OutlineEntry[];
}

/** One sidebar-outline entry; `target` is the click-to-scroll element. */
export interface OutlineEntry {
  level: number;
  text: string;
  page?: number;
  target: HTMLElement;
}

/** Fragment (display syntax) → pptx/docx page range, if applicable. */
function pagesOf(frag?: ParsedFragment): PageRange | undefined {
  return frag?.type === "pages" ? { start: frag.start, end: frag.end } : undefined;
}

/** Fragment (display syntax) → sheet renderer options (active sheet, range).
 *  Fragment embeds scope to one region — the sheet tab bar stays hidden. */
function sheetOptsOf(frag?: ParsedFragment): SheetRenderOpts | undefined {
  if (!frag) return undefined;
  const base: SheetRenderOpts = { hideTabBar: true };
  if (frag.type === "sheet") return { ...base, activeSheetName: frag.name };
  if (frag.type === "sheetRange") return { ...base, activeSheetName: frag.sheet, range: frag.range };
  return base;
}

/** Fragment → sheet options for LOCATE mode: activate the sheet, never clip. */
function sheetLocateOpts(frag?: ParsedFragment): SheetRenderOpts | undefined {
  if (!frag) return undefined;
  if (frag.type === "sheet") return { activeSheetName: frag.name };
  if (frag.type === "sheetRange") return { activeSheetName: frag.sheet };
  return undefined;
}

export class DocxRenderer extends FileRenderer {
  readonly kind = "docx" as const;

  async render(ctx: RenderContext): Promise<void> {
    await renderDocx(ctx.stage, ctx.data, {
      pageRange: ctx.opts.locate ? undefined : pagesOf(ctx.frag),
      // `#标题` frag semantics: clip from the heading's page to the end.
      heading: !ctx.opts.locate && ctx.frag?.type === "heading" ? ctx.frag.text : undefined,
    });
  }

  locate(ctx: RenderContext): void {
    const frag = ctx.opts.locate;
    if (frag?.type === "pages") {
      ctx.stage.querySelectorAll<HTMLElement>(".docx-wrapper > section.docx")[frag.start - 1]?.scrollIntoView({ block: "start" });
      return;
    }
    // `#标题` locate semantics: full document already rendered — scroll to it
    // (same exact-then-prefix matching as the frag clip, so both channels land
    // on the same heading).
    if (frag?.type === "heading") {
      findDocxHeading(ctx.stage, frag.text)?.scrollIntoView({ block: "start" });
    }
  }

  /** Outline from the rendered DOM — empty when no heading styles resolve. */
  buildOutline(stage: HTMLElement): OutlineEntry[] {
    const entries: DocxOutlineEntry[] = buildDocxOutline(stage);
    return entries.map((e) => ({ level: e.level, text: e.text, page: e.page, target: e.el }));
  }
}

export class SheetRenderer extends FileRenderer {
  readonly kind = "sheet" as const;

  async render(ctx: RenderContext): Promise<void> {
    // Locate wins over fragment; remembered worksheet applies only when both
    // are absent (tab view, no fragment — memory adjudication rule 4).
    const opts =
      ctx.opts.locate
        ? sheetLocateOpts(ctx.opts.locate)
        : sheetOptsOf(ctx.frag) ?? (ctx.opts.memorySheet ? { activeSheetName: ctx.opts.memorySheet } : undefined);
    // Channel hint for renderer copy (truncation note): a tab view has
    // nowhere else to go, "open in a tab" would be nonsense there.
    const sheetOpts: SheetRenderOpts = opts ?? {};
    sheetOpts.scope = ctx.opts.locate ? "tab" : "embed";
    // R3: ABSOLUTE plugin dir locates the lazily-required exceljs chunk
    // (manifest.dir alone is vault-relative and require() can't resolve it)
    sheetOpts.manifestDir = pluginAbsolutePath(ctx.plugin.app, ctx.plugin.manifest.dir ?? "") ?? undefined;
    sheetOpts.zebra = ctx.plugin.settings.tableStripe;
    await renderSheet(ctx.stage, ctx.file, ctx.data, t(ctx.plugin.settings), sheetOpts);
  }

  locate(ctx: RenderContext): void {
    const frag = ctx.opts.locate;
    if (frag?.type === "sheetRange" && frag.range.sr > 1) {
      ctx.stage
        .querySelector<HTMLElement>(`.any-viewer-sheet-content table tr:nth-child(${frag.range.sr})`)
        ?.scrollIntoView({ block: "start" });
    }
  }

  positionHint(stage: HTMLElement): { sheet?: string } | undefined {
    const active = stage.querySelector<HTMLElement>(".any-viewer-tab.is-active");
    const sheet = active?.textContent?.trim();
    return sheet ? { sheet } : undefined;
  }
}

export class PptxRenderer extends FileRenderer {
  readonly kind = "pptx" as const;
  readonly selfScrolling = true;

  async render(ctx: RenderContext): Promise<void> {
    ctx.stage.addClass("no-scroll"); // the pptx viewer scrolls internally
    const width = ctx.opts.pptxWidth ?? Math.max(480, Math.min(960, ctx.stage.clientWidth || ctx.host.clientWidth || 800));
    const height = ctx.opts.pptxHeight ?? Math.round((width * 9) / 16);
    await renderPptx(ctx.plugin, ctx.stage, ctx.file, ctx.data, width, height, {
      pageRange: ctx.opts.locate ? undefined : pagesOf(ctx.frag),
      locatePage: pagesOf(ctx.opts.locate)?.start,
    });
  }

  /** pptx-preview scrolls inside its own wrapper, not the stage. */
  scrollSurface(stage: HTMLElement): HTMLElement | null {
    return stage.querySelector<HTMLElement>(".pptx-preview-wrapper");
  }

  /** Slides build incrementally — apply the remembered scrollTop once they settle. */
  restorePosition(stage: HTMLElement, mem: ReadingPosition): void {
    let tries = 0;
    const tick = () => {
      const wrap = stage.querySelector<HTMLElement>(".pptx-preview-wrapper");
      if (wrap) {
        wrap.scrollTop = mem.scroll;
        return;
      }
      if (++tries <= 240) window.requestAnimationFrame(tick);
    };
    window.requestAnimationFrame(tick);
  }
}

export class HtmlRenderer extends FileRenderer {
  readonly kind = "html" as const;
  readonly selfScrolling = true;

  async render(ctx: RenderContext): Promise<void> {
    // Vault.getResourcePath(path) is a documented API since 1.7.2.
    const resourceUrl = ctx.plugin.app.vault.getResourcePath(ctx.file);
    if (ctx.opts.htmlSource) {
      await renderHtmlSource(ctx.stage, ctx.data, { maxHeight: ctx.opts.maxHeight });
      return;
    }
    // Two fragment semantics (AGENTS.md §6, never merged): an embed `#元素id`
    // EXTRACTS the element (frag clips); a tab locate scrolls to it (v0.6 T3.2).
    const extractElement = ctx.frag?.type === "element" ? ctx.frag.id : undefined;
    const scrollToId = ctx.opts.locate?.type === "element" ? ctx.opts.locate.id : undefined;
    await renderHtmlFrame(ctx.stage, ctx.data, {
      allowScripts: ctx.opts.allowScripts ?? true,
      height: ctx.opts.heightHint,
      maxHeight: ctx.opts.maxHeight,
      resourceUrl,
      scrollToId,
      extractElement,
      // F2: environment hint for the page's own prefers-color-scheme rules
      colorScheme: currentColorScheme(ctx.plugin.app),
      // R4: sibling assets (style.css etc.) resolve through the vault first
      readVaultAsset: createVaultAssetReader(ctx.plugin, ctx.file.path),
    });
  }

  /** Scrolling happens inside the iframe — memory record/restore is out of M0 scope. */
  scrollSurface(): HTMLElement | null {
    return null;
  }
}

export class TextRenderer extends FileRenderer {
  readonly kind = "text" as const;
  // text: double-click selects words (reading/copying), never opens a tab
  readonly dblclickOpensTab = false;

  async render(ctx: RenderContext): Promise<void> {
    await renderText(ctx.stage, ctx.data, {
      // Two fragment semantics (AGENTS §6): embed `#5:20` CLIPS to the lines;
      // tab locate renders the FULL file, then jumps to the first line.
      lines: !ctx.opts.locate && ctx.frag?.type === "lines" ? { start: ctx.frag.start, end: ctx.frag.end } : undefined,
      scope: ctx.opts.locate ? "tab" : "embed",
      maxHeight: ctx.opts.maxHeight,
      T: t(ctx.plugin.settings),
    });
  }

  locate(ctx: RenderContext): void {
    const frag = ctx.opts.locate;
    if (frag?.type === "lines") {
      findTextLine(ctx.stage, frag.start)?.scrollIntoView({ block: "start" });
    }
  }
}


export class CardRenderer extends FileRenderer {
  readonly kind = "card" as const;
  readonly needsBinary = false;

  async render(ctx: RenderContext): Promise<void> {
    // With the header bar shown, the artwork+copy row replaces the old card box.
    ctx.stage.appendChild(buildFileCard(ctx.plugin, ctx.file, { headerShown: ctx.opts.showHeader !== false }));
  }
}

// ---------------------------------------------------------------------------
// Apple iWork (.pages / .key / .numbers) — one family, three renderer kinds.
// The parse/model layer lives in src/iwork/; these classes only glue
// fragments + localized strings onto the DOM emitters in src/iwork.ts.
// ---------------------------------------------------------------------------

function iworkStringsOf(settings: AnyViewerSettings): IworkStrings {
  const T = t(settings);
  return {
    legacy: T.iworkLegacy,
    encrypted: T.iworkEncrypted,
    format: T.iworkFormat,
    pdfImage: T.iworkPdfImage,
    floating: T.iworkFloating,
  };
}

export class IworkPagesRenderer extends FileRenderer {
  readonly kind = "pages" as const;

  async render(ctx: RenderContext): Promise<void> {
    // No fragment grammar for Pages flow documents (no pagination in the
    // semantic render) — always the whole document, both channels.
    await renderIworkPages(ctx.stage, ctx.data, { strings: iworkStringsOf(ctx.plugin.settings) });
  }

  /** Sidebar outline from the rendered headings (h1-h6 carry the levels). */
  buildOutline(stage: HTMLElement): OutlineEntry[] {
    const entries: OutlineEntry[] = [];
    for (const el of Array.from(stage.querySelectorAll<HTMLElement>(".any-viewer-pages :is(h1,h2,h3,h4,h5,h6)"))) {
      const text = (el.textContent ?? "").trim();
      if (!text) continue;
      const level = parseInt(el.tagName[1], 10) || 1;
      entries.push({ level, text, target: el });
    }
    return entries;
  }
}

export class IworkKeynoteRenderer extends FileRenderer {
  readonly kind = "keynote" as const;

  async render(ctx: RenderContext): Promise<void> {
    // Slide range: embed clips to it (frag); tab locate renders the FULL deck
    // and scrolls via locate() below — the two fragment semantics of §6,
    // same split as docx/pptx.
    await renderIworkKeynote(ctx.stage, ctx.data, {
      strings: iworkStringsOf(ctx.plugin.settings),
      range: !ctx.opts.locate ? pagesOf(ctx.frag) : undefined,
    });
  }

  locate(ctx: RenderContext): void {
    locateIworkKeynote(ctx.stage, pagesOf(ctx.opts.locate)?.start);
  }

  /** No outline: slides render as a full-bleed canvas deck (用户要求). */
  buildOutline(_stage: HTMLElement): OutlineEntry[] {
    return [];
  }
}

export class IworkNumbersRenderer extends FileRenderer {
  readonly kind = "numbers" as const;

  async render(ctx: RenderContext): Promise<void> {
    // Sheet fragments share the xlsx grammar (`#Sheet` / `#Sheet!A1:D10` /
    // `#5:20`): embeds scope to the sheet (tab bar hidden); tab locate
    // activates the sheet over the full workbook, then scrolls.
    const frag = ctx.opts.locate ? undefined : ctx.frag;
    const sheetFrag =
      frag && (frag.type === "sheet" || frag.type === "sheetRange") ? frag : undefined;
    const locateFrag = ctx.opts.locate;
    const locateSheetFrag =
      locateFrag && (locateFrag.type === "sheet" || locateFrag.type === "sheetRange") ? locateFrag : undefined;
    const scoped = locateSheetFrag ?? sheetFrag;
    await renderIworkNumbers(ctx.stage, ctx.data, {
      strings: iworkStringsOf(ctx.plugin.settings),
      zebra: ctx.plugin.settings.tableStripe,
      activeSheetName:
        scoped?.type === "sheet"
          ? scoped.name
          : scoped?.type === "sheetRange"
            ? scoped.sheet
            : !ctx.opts.locate
              ? ctx.opts.memorySheet
              : undefined,
      hideTabBar: !ctx.opts.locate && !!scoped,
      cellRange: scoped?.type === "sheetRange" ? scoped.range : undefined,
    });
  }

  locate(ctx: RenderContext): void {
    const frag = ctx.opts.locate;
    if (frag?.type === "sheetRange" && frag.range.sr > 1) {
      ctx.stage
        .querySelector<HTMLElement>(`.any-viewer-numbers .any-viewer-sheet-content table tr:nth-child(${frag.range.sr})`)
        ?.scrollIntoView({ block: "start" });
    }
  }

  /** Tab-view memory: remember the active sheet (same channel as xlsx). */
  positionHint(stage: HTMLElement): { sheet?: string } | undefined {
    const active = stage.querySelector<HTMLElement>(".any-viewer-numbers .any-viewer-tab.is-active");
    const sheet = active?.textContent?.trim();
    return sheet ? { sheet } : undefined;
  }

  // No outline hook: sheet names already live in the tab bar — a sidebar
  // listing the same names is pure duplication (user-requested removal).
}

const REGISTRY: Record<RenderKind, FileRenderer> = {
  docx: new DocxRenderer(),
  sheet: new SheetRenderer(),
  pptx: new PptxRenderer(),
  html: new HtmlRenderer(),
  text: new TextRenderer(),
  pages: new IworkPagesRenderer(),
  keynote: new IworkKeynoteRenderer(),
  numbers: new IworkNumbersRenderer(),
  card: new CardRenderer(),
};

/** Renderer for a dispatch kind (see kindForExt). */
export function getRenderer(kind: RenderKind): FileRenderer {
  return REGISTRY[kind];
}
