/**
 * docx → Markdown user entry points (v0.8 D/E):
 *  - 「复制为 Markdown」: clipboard copy, inline base64 images (no fs).
 *  - 「导出为 Markdown」: write <name>.md next to the docx, images land as
 *    files beside it (`<stem>-image-N.ext`, collision-safe via chooseFilePath).
 *  - 「生成摘要笔记」: frontmatter + deep-link outline + raw text (E).
 *
 * Conversion runs through the lazy docx-md chunk (desktop only — mobile has
 * no require; recorded as a documented limitation, see v0.8 实施记录).
 */

import { Notice, TFile } from "obsidian";
import type AnyViewerPlugin from "./main";
import { convertDocxBuffer, type DocxImage } from "./docx-md";
import { loadDocxMdLibs } from "./docx-md-lazy";
import { chooseFilePath, pluginAbsolutePath } from "./util";
import { t } from "./i18n";

/** Load the lazy libs or surface the unsupported-platform notice. */
async function libsOrNotify(plugin: AnyViewerPlugin): Promise<import("./docx-md-lazy").DocxMdLibs | null> {
  const libs = await loadDocxMdLibs(pluginAbsolutePath(plugin.app, plugin.manifest.dir ?? "") ?? undefined);
  if (!libs) new Notice(t(plugin.settings).noticeMdUnsupportedPlatform);
  return libs;
}

/** Which image placeholders remain as link targets after disk landing. */
function substituteImages(markdown: string, images: DocxImage[], resolve: (img: DocxImage) => string | null): string {
  let md = markdown;
  for (const img of images) {
    const final = resolve(img);
    if (!final) continue;
    md = md.split(`(${img.placeholder})`).join(`(${final})`);
    md = md.split(img.placeholder).join(final);
  }
  return md;
}

async function readDocxData(plugin: AnyViewerPlugin, file: TFile): Promise<ArrayBuffer> {
  return plugin.app.vault.readBinary(file);
}

/** Copy the docx as Markdown to the clipboard (inline images). */
export async function copyDocxAsMarkdown(plugin: AnyViewerPlugin, file: TFile): Promise<void> {
  const T = t(plugin.settings);
  const libs = await libsOrNotify(plugin);
  if (!libs) return;
  const notice = new Notice(T.mdWorking(file.name));
  try {
    const data = await readDocxData(plugin, file);
    const result = await convertDocxBuffer(libs, data, "inline");
    await navigator.clipboard.writeText(result.markdown);
    new Notice(T.mdCopied(file.name));
  } catch (err) {
    console.error("[Any Viewer] docx→md copy failed:", err);
    new Notice(T.mdFailed(String((err as Error)?.message ?? err)));
  } finally {
    notice.hide();
  }
}

/** Export the docx as a .md file next to it; images become sibling files. */
export async function exportDocxAsMarkdown(plugin: AnyViewerPlugin, file: TFile): Promise<void> {
  const T = t(plugin.settings);
  const libs = await libsOrNotify(plugin);
  if (!libs) return;
  const notice = new Notice(T.mdWorking(file.name));
  try {
    const app = plugin.app;
    const vault = app.vault;
    const data = await readDocxData(plugin, file);
    const result = await convertDocxBuffer(libs, data, "files");

    // md path: same folder as the docx, never overwriting an existing note.
    const slash = file.path.lastIndexOf("/");
    const dir = slash >= 0 ? file.path.slice(0, slash) : "";
    const mdPath = await chooseFilePath(vault, dir, `${file.basename}.md`);

    // Land images beside the note; rename on collision and rewrite the links.
    const mdDir = dir;
    let markdown = result.markdown;
    for (const img of result.images) {
      const wanted = `${file.basename}-image-${result.images.indexOf(img) + 1}.${img.ext}`;
      const imgPath = await chooseFilePath(vault, mdDir, wanted);
      await vault.createBinary(imgPath, base64ToArrayBuffer(img.base64));
      // Obsidian resolves markdown image links relative to the note's folder.
      const rel = mdDir ? imgPath.slice(mdDir.length + 1) : imgPath;
      markdown = substituteImages(markdown, [img], () => encodeURI(rel));
    }

    const mdFile = await vault.create(mdPath, markdown);
    new Notice(T.mdExported(mdFile.name));
  } catch (err) {
    console.error("[Any Viewer] docx→md export failed:", err);
    new Notice(T.mdFailed(String((err as Error)?.message ?? err)));
  } finally {
    notice.hide();
  }
}

/** Decode a base64 payload into a fresh ArrayBuffer. */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const bin = window.atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
