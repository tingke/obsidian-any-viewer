/**
 * docx → Markdown conversion pipeline (v0.8 D, 副线功能补齐).
 *
 * mammoth does the semantic mapping (Heading styles → h1–h6, lists, tables,
 * images — the reason docx-preview DOM → turndown is NOT viable: it emits
 * styled `<p>`, not `<h*>`, losing heading semantics). turndown then walks
 * the HTML into Markdown. Both libraries live in the LAZY chunk (docx-md.js,
 * see docx-md-lazy.ts) — this module receives them as a parameter and never
 * imports the heavy libs statically, so main.js startup pays nothing.
 *
 * Two image modes (v0.8 D):
 *  - "inline": mammoth's default data-URI images — for clipboard copies where
 *    there is no filesystem to land files in.
 *  - "files": every image becomes `__av_img_N__` placeholder srcs; the caller
 *    writes the bytes to disk and substitutes the final vault-relative path.
 *
 * turndown core knows nothing about tables — a GFM table rule lives here so
 * 转出的表格在 Obsidian 里仍是表格（D 项验收），without adding another
 * runtime dependency (turndown-plugin-gfm).
 */

import type { DocxMdLibs } from "./docx-md-lazy";
import type * as turndownNS from "turndown";
// The @types package uses `export =` on the class itself; the namespace merge
// exposes options/rule interfaces. Both reach us through typeof aliases.
type TurndownService = turndownNS;

export interface DocxImage {
  /** Unique placeholder used as the img src ("__av_img_1__"). */
  placeholder: string;
  base64: string;
  /** File extension for the bytes ("png"/"jpg"/"gif"/"bmp"). */
  ext: string;
}

export interface DocxToMarkdownResult {
  markdown: string;
  /** The intermediate HTML (heading extraction for the summary note). */
  html: string;
  /** Populated only in "files" mode. */
  images: DocxImage[];
  /** mammoth warnings (style maps that didn't resolve etc.) — surfaced in notices. */
  warnings: string[];
}

/** Headings found in the converted HTML — the 摘要笔记 (v0.8 E) outline. */
export interface DocxHeading {
  level: number;
  text: string;
}

export interface DocxOutlineResult extends DocxToMarkdownResult {
  headings: DocxHeading[];
  /** Full plain text (extractRawText) — the summary body. */
  rawText: string;
}

function extForContentType(contentType: string): string {
  const slash = contentType.indexOf("/");
  const sub = slash >= 0 ? contentType.slice(slash + 1).split(";")[0] : "";
  const known: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/bmp": "bmp",
    "image/svg+xml": "svg",
    "image/x-emf": "emf",
    "image/x-wmf": "wmf",
  };
  return known[contentType] || (sub && sub !== "svg+xml" ? sub.replace(/[^a-z0-9]/gi, "") : "") || "png";
}

/** GFM table: header row + alignment divider + body rows, per-cell inline MD. */
function tableToMarkdown(tdInstance: TurndownService, table: HTMLElement): string {
  const rows = Array.from(table.querySelectorAll("tr"));
  if (!rows.length) return "";
  const grid = rows.map((tr) =>
    Array.from(tr.querySelectorAll("th, td")).map((cell) => {
      const html = (cell as HTMLElement).innerHTML ?? "";
      let md = "";
      try {
        md = tdInstance.turndown(html);
      } catch {
        md = (cell as HTMLElement).textContent ?? "";
      }
      // cell text must stay single-line and pipe-safe
      md = md.replace(/\s*\n+\s*/g, " ").replace(/\|/g, "\\|").trim();
      return md || " ";
    })
  );
  const width = Math.max(...grid.map((r) => r.length));
  const padded = grid.map((r) => {
    while (r.length < width) r.push(" ");
    return r;
  });
  const header = padded[0];
  const divider = Array.from({ length: width }, () => "---");
  const lines = [`| ${header.join(" | ")} |`, `| ${divider.join(" | ")} |`];
  for (const row of padded.slice(1)) lines.push(`| ${row.join(" | ")} |`);
  return `\n${lines.join("\n")}\n`;
}

function createTurndown(libs: DocxMdLibs): TurndownService {
  const td = new libs.TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    strongDelimiter: "**",
  });
  td.addRule("av-gfm-table", {
    filter: (node: Node) => node.nodeName === "TABLE",
    replacement: (_content: string, node: Node) => tableToMarkdown(td, node as HTMLElement),
  });
  return td;
}

/** Collapse the empty-paragraph runs mammoth tends to emit. */
function tidyMarkdown(md: string): string {
  return md.replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/** Extract headings (h1–h6, in document order) from converted HTML. */
export function headingsFromHtml(html: string): DocxHeading[] {
  // DOMParser (not innerHTML): the HTML comes from mammoth's conversion of
  // the user's own docx, but parseFromString never executes or attaches it.
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const out: DocxHeading[] = [];
  parsed.body.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((h) => {
    const text = (h.textContent ?? "").trim();
    if (!text) return;
    out.push({ level: parseInt(h.tagName.slice(1), 10), text });
  });
  return out;
}

/**
 * Core conversion. `mode: "files"` swaps image srcs for placeholders and
 * collects the bytes; the caller lands them next to the exported note.
 */
export async function convertDocxBuffer(libs: DocxMdLibs, data: ArrayBuffer, mode: "inline" | "files"): Promise<DocxToMarkdownResult> {
  const images: DocxImage[] = [];
  const options: Record<string, unknown> =
    mode === "files"
      ? {
          convertImage: libs.mammoth.images.imgElement(async (image: { readAsBase64String: () => Promise<string>; contentType: string }) => {
            const n = images.length + 1;
            const placeholder = `__av_img_${n}__`;
            // mammoth's browser types omit imageFilenameExtension; derive the
            // extension from the content type ourselves.
            const ext = extForContentType(image.contentType);
            images.push({ placeholder, base64: await image.readAsBase64String(), ext });
            return { src: placeholder };
          }),
        }
      : {}; // default: inline data URIs

  const converted = await libs.mammoth.convertToHtml({ arrayBuffer: data }, options);
  const td = createTurndown(libs);
  const html = converted.value ?? "";
  let markdown = td.turndown(html);

  // "files" mode: placeholders must survive as plain link srcs (no escaping).
  for (const img of images) markdown = markdown.split(img.placeholder).join(img.placeholder);
  markdown = tidyMarkdown(markdown);

  return {
    markdown,
    html,
    images,
    warnings: (converted.messages ?? []).map((m: { message: string }) => m.message).filter(Boolean),
  };
}

/** Summary-note bundle (v0.8 E): markdown + outline headings + raw text. */
export async function convertDocxWithOutline(libs: DocxMdLibs, data: ArrayBuffer, mode: "inline" | "files"): Promise<DocxOutlineResult> {
  const base = await convertDocxBuffer(libs, data, mode);
  const raw = await libs.mammoth.extractRawText({ arrayBuffer: data });
  const rawText = (raw.value ?? "").trim();
  return { ...base, headings: headingsFromHtml(base.html), rawText };
}
