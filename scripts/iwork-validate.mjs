#!/usr/bin/env node
// One-off validation harness: run the iWork pipeline against REAL files and
// dump a summary of what the model layer extracted. Not part of npm test —
// lives for the feature branch only (deleted before merge if unwanted).
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(path.join(tmpdir(), "av-iwork-val-"));
for (const [src, out] of [["iwork/archive.ts", "a.cjs"], ["iwork/model.ts", "m.cjs"]]) {
  esbuild.buildSync({
    entryPoints: [path.resolve(here, "..", "src", src)],
    bundle: true, format: "cjs", target: "node20",
    outfile: path.join(outDir, out), logLevel: "error",
  });
}
const { openIwork } = require(path.join(outDir, "a.cjs"));
const { buildPagesModel, buildSlidesModel, buildNumbersModel } = require(path.join(outDir, "m.cjs"));
rmSync(outDir, { recursive: true, force: true });

const [file, app] = process.argv.slice(2);
const data = readFileSync(file);
const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
try {
  const pkg = await openIwork(buf, app);
  const records = [...pkg.records.entries()];
  const names = {};
  for (const [, m] of records) names[m.n] = (names[m.n] ?? 0) + 1;
  console.log(`== ${path.basename(file)} (${app})`);
  console.log("records:", records.length);
  console.log("message kinds:", JSON.stringify(names, null, 0).slice(0, 600));
  console.log("datas:", pkg.datas.map((d) => `${d.f.identifier}:${d.f.file_name ?? d.f.preferred_file_name}`).slice(0, 10).join(", "));
  if (app === "pages") {
    const model = buildPagesModel(pkg);
    const textOf = (paras) => paras.map((p) => `[${p.tag}] ${p.runs.map((r) => (r.k === "text" ? r.text : r.k === "attach" ? (r.textual ?? `{${r.drawable?.k ?? "?"}}`) : "?")).join("")}`).join("\n");
    console.log(`pages: ${model.paras.length} paras, blocks ${model.blocks.length}, floating: ${model.floating.length}, page ${model.pageWidthPt}x${model.pageHeightPt}pt`);
    console.log(textOf(model.paras.slice(0, 10)));
    const draws = model.paras.flatMap((p) => p.runs.filter((r) => r.k === "attach" && r.drawable).map((r) => r.drawable.k));
    console.log("inline drawables:", draws.join(",") || "(none)");
  } else if (app === "keynote") {
    const slides = buildSlidesModel(pkg);
    console.log(`slides: ${slides.length}`);
    for (const [i, s] of slides.slice(0, 5).entries()) {
      const t = (s.title[0]?.runs ?? []).map((r) => (r.k === "text" ? r.text : "")).join("");
      const bodyN = s.body.length;
      const draws = s.drawables.map((d) => d.k).join(",");
      console.log(`  slide ${i + 1}: title="${t.slice(0, 40)}" bodyParas=${bodyN} drawables=[${draws}]`);
    }
  } else {
    const sheets = buildNumbersModel(pkg);
    console.log(`sheets: ${sheets.length}`);
    for (const s of sheets.slice(0, 6)) {
      const tables = s.drawables.filter((d) => d.k === "table");
      const imgs = s.drawables.filter((d) => d.k === "image");
      console.log(`  sheet "${s.name}": drawables=${s.drawables.length} tables=${tables.length} images=${imgs.length}`);
      for (const t of tables.slice(0, 3)) {
        const rows = t.rows.length, cols = Math.max(0, ...t.rows.map((r) => r.length));
        const filled = t.rows.flat().filter((c) => !c.empty).length;
        const unknown = t.rows.flat().filter((c) => c.unknown).length;
        const sample = t.rows.slice(0, 3).map((r) => r.slice(0, 4).map((c) => c.text ?? (c.paras ? "{rt}" : c.unknown ?? "·")).join(" | ")).join("\n    ");
        console.log(`    table "${t.name ?? ""}": ${rows}x${cols}, filled=${filled}, unknown=${unknown}\n    ${sample}`);
      }
    }
  }
} catch (err) {
  console.log("FAILED:", err.code ?? "", err.message);
  console.log(err.stack);
  process.exit(1);
}
