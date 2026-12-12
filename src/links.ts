/**
 * Deep-link open syntax (v0.8 B): `[[报告.docx#结论]]`, `[[表.xlsx#Sheet2!A1:C8]]`,
 * `[[deck.pptx#page=3]]`, `[[网页.html#hero]]`, `[[纪要.txt#5:20]]`.
 *
 * Obsidian drops the `#fragment` on non-markdown links — the whole file opens.
 * One CAPTURE-phase delegated listener intercepts clicks on `.internal-link`
 * whose target is OURS (extension viewable + toggle on + fragment parses for
 * that kind) → preventDefault + openFileWithFragment (locate semantics, the
 * same path as an embed's "open in tab").
 * Everything else — broken links, foreign formats, unparsable fragments,
 * modifier/aux clicks — falls through to Obsidian untouched (zero side
 * effects; Auto Card Link-style plugins keep working).
 */

import { MarkdownView, Notice, TFile } from "obsidian";
import type AnyViewerPlugin from "./main";
import { parseFragment, splitLinkFragment } from "./fragment";
import { DOCX_EXTS, HTML_EXTS, isNativeExt, openFileWithFragment, PPTX_EXTS, resolveByBasename, SHEET_EXTS, TEXT_EXTS, VIEWABLE_EXTS } from "./util";
import { t } from "./i18n";

interface LinkTarget {
  file: TFile;
  fragRaw: string;
}

/** ext → renderer kind for the fragment-capable families (
 *  no fragments; the per-family ext lists come from util.ts so adding a
 *  format only ever touches ONE list, not this hand-written copy). */
function kindForLinkExt(ext: string): "docx" | "sheet" | "pptx" | "html" | "text" | null {
  if (DOCX_EXTS.includes(ext)) return "docx";
  if (PPTX_EXTS.includes(ext)) return "pptx";
  if (TEXT_EXTS.includes(ext)) return "text";
  if (HTML_EXTS.includes(ext)) return "html";
  if (SHEET_EXTS.includes(ext)) return "sheet";
  return null;
}

/**
 * Resolve a clicked link to one of our files WITH a fragment. Returns null
 * whenever the click is not unambiguously ours (no fragment, foreign ext,
 * unresolvable path, format toggle off, fragment matching no form).
 */
export function resolveLinkClick(plugin: AnyViewerPlugin, linktext: string, sourcePath: string): LinkTarget | null {
  const split = splitLinkFragment(linktext);
  if (!split) return null;
  const { path, fragmentRaw } = split;
  if (!fragmentRaw) return null;

  const app = plugin.app;
  // "Detect all file extensions" off → metadataCache misses non-md files;
  // the basename fallback keeps the link channel consistent with embed cards.
  const found = app.metadataCache.getFirstLinkpathDest(path, sourcePath) ?? resolveByBasename(app, path, sourcePath);
  if (!(found instanceof TFile)) return null;

  const ext = (found.extension ?? "").toLowerCase();
  const kind = kindForLinkExt(ext);
  if (!kind || isNativeExt(ext) || !VIEWABLE_EXTS.includes(ext)) return null;

  // Respect the per-format toggles (mirror kindForExt's gating).
  const s = plugin.settings;
  const claimed =
    (kind === "docx" && s.enableDocx) ||
    (kind === "sheet" && s.enableSheet) ||
    (kind === "pptx" && s.enablePptx) ||
    (kind === "html" && s.enableHtml) ||
    (kind === "text" && s.enableText);
  if (!claimed) return null;

  const frag = parseFragment(fragmentRaw, kind);
  if (!frag) return null; // bad fragment → native open of the whole file
  return { file: found, fragRaw: fragmentRaw };
}

/** Click → locate-mode tab open. Failure falls back to a plain tab open. */
async function openLink(plugin: AnyViewerPlugin, target: LinkTarget): Promise<void> {
  try {
    const ext = (target.file.extension ?? "").toLowerCase();
    const kind = kindForLinkExt(ext);
    const frag = kind ? parseFragment(target.fragRaw, kind) : null;
    if (!frag) throw new Error("fragment no longer parses");
    await openFileWithFragment(plugin.app, target.file, frag);
  } catch (err) {
    console.error("[Any Viewer] deep-link open failed:", err);
    new Notice(t(plugin.settings).noticeOpenFailed(String((err as Error)?.message ?? err)));
  }
}

/** The linktext a click refers to (editor links vs reading-view chips). */
function linktextOf(link: HTMLElement): string | null {
  const dataHref = link.getAttribute("data-href") ?? link.getAttribute("href");
  if (dataHref) return dataHref;
  // Chips without href carry data-path or only the visible text.
  const path = link.getAttribute("data-path");
  if (path) return path;
  const text = (link.textContent ?? "").trim();
  return text.includes("#") ? text : null;
}

/**
 * Register the delegated capture-phase click handler on a DOM surface
 * (document covers live preview, source mode and reading view; tests may
 * pass a smaller root).
 */
export function registerDeepLinkSurface(plugin: AnyViewerPlugin, root: HTMLElement | Document): void {
  const handler = (ev: Event): void => {
    if (!(ev instanceof MouseEvent)) return;
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
    const target = ev.target as HTMLElement | null;
    const link = target?.closest<HTMLElement>(".internal-link");
    if (!link) return;
    const linktext = linktextOf(link);
    if (!linktext) return;
    const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const sourcePath = view?.file?.path ?? "";
    const resolved = resolveLinkClick(plugin, linktext, sourcePath);
    if (!resolved) return;
    ev.preventDefault();
    ev.stopPropagation();
    void openLink(plugin, resolved);
  };
  root.addEventListener("click", handler, { capture: true });
  plugin.register(() => root.removeEventListener("click", handler, { capture: true }));
}
