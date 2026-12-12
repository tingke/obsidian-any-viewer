/**
 * Lazy docx→Markdown loader (v0.8 D). The libraries ship as a sibling bundle
 * (`docx-md.js` next to main.js, built by scripts/docx-md-chunk.cjs) and are
 * require()d on the FIRST conversion, then cached — main.js startup stays
 * mammoth/turndown-free (R3 pattern, same rationale as exceljs-lazy.ts).
 *
 * Mobile has no Node runtime (`require` undefined) → conversions report a
 * clear unsupported notice instead of failing silently.
 */
import type * as mammothNS from "mammoth";
import type * as turndownNS from "turndown";

export interface DocxMdLibs {
  mammoth: typeof mammothNS;
  TurndownService: typeof turndownNS;
}

let cached: Promise<DocxMdLibs | null> | undefined;

/**
 * `absPluginDir` must be ABSOLUTE (vault root + manifest.dir) — a vault-
 * relative dir resolves against the app bundle and fails silently.
 * Only SUCCESS is cached: a failed load retries on the next conversion.
 */
export function loadDocxMdLibs(absPluginDir?: string): Promise<DocxMdLibs | null> {
  if (typeof require !== "function" || !absPluginDir) return Promise.resolve(null);
  cached ??= (async () => {
    try {
      const dir = absPluginDir.replace(/[\\/]+$/, "");
      // eslint-disable-next-line @typescript-eslint/no-require-imports, no-undef -- deliberate CJS require, see comment above
      return require(`${dir}/docx-md.js`) as DocxMdLibs;
    } catch (err) {
      console.warn("[Any Viewer] docx-md chunk unavailable — conversion disabled", err);
      return null;
    }
  })().then((mod) => {
    if (!mod) cached = undefined;
    return mod;
  });
  return cached;
}
