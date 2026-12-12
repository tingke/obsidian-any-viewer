/**
 * Lazy pptx-preview loader (v0.8 体积优化). pptx-preview pulls echarts +
 * zrender + lodash (~78% of the pre-split bundle source) — shipping it in
 * main.js made plugin startup pay for slide/chart rendering that most
 * sessions never open. The library ships as a sibling bundle (`pptx.js`
 * next to main.js, built by esbuild.config.mjs) and is require()d on the
 * FIRST pptx render, then cached — same R3 pattern as exceljs-lazy.ts.
 *
 * Mobile has no Node runtime (`require` undefined) → the caller renders a
 * graceful fallback (pptx is desktop-render only; recorded tradeoff — mobile
 * matrix deferred per user). A missing chunk (old install) degrades the same
 * way instead of failing.
 */
export type PptxPreviewModule = typeof import("pptx-preview");

let cached: Promise<PptxPreviewModule | null> | undefined;

/**
 * `absPluginDir` must be ABSOLUTE (vault root + manifest.dir, computed by the
 * caller via FileSystemAdapter) — a vault-relative dir resolves against the
 * app bundle and fails silently. Only SUCCESS is cached: a failed load
 * retries on the next render.
 */
export function loadPptxPreview(absPluginDir?: string): Promise<PptxPreviewModule | null> {
  if (typeof require !== "function" || !absPluginDir) return Promise.resolve(null);
  cached ??= (async () => {
    try {
      const dir = absPluginDir.replace(/[\\/]+$/, "");
      // eslint-disable-next-line @typescript-eslint/no-require-imports, no-undef -- deliberate CJS require, see comment above
      return require(`${dir}/pptx.js`) as PptxPreviewModule;
    } catch (err) {
      console.warn("[Any Viewer] pptx chunk unavailable — pptx rendering falls back", err);
      return null;
    }
  })().then((mod) => {
    if (!mod) cached = undefined;
    return mod;
  });
  return cached;
}
