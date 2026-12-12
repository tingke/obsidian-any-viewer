#!/usr/bin/env node
/**
 * Copy build artifacts into a local Obsidian vault plugin folder for testing.
 *
 *   npm run deploy
 *   ANY_VIEWER_VAULT=/path/to/vault npm run deploy   # override target vault
 *
 * Deploys main.js / manifest.json / styles.css / exceljs.js to
 *   <vault>/.obsidian/plugins/any-viewer/
 * (create the folder if missing; Obsidian picks the plugin up on next reload)
 */
const { cp, mkdir } = require("node:fs/promises");
const path = require("node:path");

const vault =
  process.env.ANY_VIEWER_VAULT ?? "/Users/tingke/Documents/Obsidian/Markdown";
const dest = path.join(vault, ".obsidian", "plugins", "any-viewer");
const root = path.resolve(__dirname, "..");
// exceljs.js = lazy chunk (v0.7 R3); optional at deploy time only if the
// build hasn't produced it yet — a missing chunk degrades to SheetJS at runtime
const FILES = ["main.js", "manifest.json", "styles.css", "exceljs.js", "pptx.js", "docx-md.js"];

async function main() {
  await mkdir(dest, { recursive: true });
  for (const file of FILES) {
    try {
      await cp(path.join(root, file), path.join(dest, file));
      console.log(`deploy: ${file} → ${dest}`);
    } catch (err) {
      if (file === "exceljs.js") {
        console.warn(`deploy: exceljs.js missing (build first) — vault will fall back to SheetJS`);
        continue;
      }
      if (file === "pptx.js") {
        console.warn(`deploy: pptx.js missing (build first) — pptx falls back to a notice box`);
        continue;
      }
      if (file === "docx-md.js") {
        console.warn(`deploy: docx-md.js missing (build first) — docx→Markdown conversion disabled`);
        continue;
      }
      throw err;
    }
  }
}

main().catch((err) => {
  console.error("deploy failed:", err);
  process.exit(1);
});
