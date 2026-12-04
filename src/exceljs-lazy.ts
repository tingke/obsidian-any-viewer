/**
 * Lazy exceljs loader (v0.7 R3). The library ships as a sibling bundle
 * (`exceljs.js` next to main.js, built by scripts/exceljs-chunk.cjs) and is
 * require()d on the FIRST sheet render, then cached. Why require() and not
 * dynamic import / code splitting: esbuild splitting needs ESM while Obsidian
 * loads plugins as CJS, dynamic import can't cross the app:// origin to a
 * plugin-dir file, and runtime codegen (eval) is banned by review.
 *
 * Mobile has no Node runtime (`require` undefined) — sheets there fall back
 * to the SheetJS renderer: plain tables without theme styling (recorded
 * tradeoff, promo/v0.7-tasks.md R3). A missing chunk (old install, smoke
 * environment) degrades the same way instead of failing the render.
 */
import type * as ExcelJSNS from "exceljs";
let cached: Promise<typeof ExcelJSNS | null> | undefined;

/**
 * `absPluginDir` must be ABSOLUTE (vault root + manifest.dir, computed by the
 * caller via FileSystemAdapter.getBasePath) — a vault-relative dir resolves
 * against the app bundle and fails silently into the SheetJS fallback.
 * Only SUCCESS is cached: a failed load (deploy race, missing chunk) retries
 * on the next render instead of locking the session into the plain renderer.
 */
export function loadExcelJS(absPluginDir?: string): Promise<typeof ExcelJSNS | null> {
  if (typeof require !== "function" || !absPluginDir) return Promise.resolve(null);
  cached ??= (async () => {
    try {
      const dir = absPluginDir.replace(/[\\/]+$/, "");
      // eslint-disable-next-line @typescript-eslint/no-require-imports, no-undef -- deliberate CJS require, see comment above
      return require(`${dir}/exceljs.js`) as typeof ExcelJSNS;
    } catch (err) {
      console.warn("[Any Viewer] exceljs chunk unavailable — using the plain sheet renderer", err);
      return null;
    }
  })().then((mod) => {
    if (!mod) cached = undefined;
    return mod;
  });
  return cached;
}
