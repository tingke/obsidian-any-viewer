#!/usr/bin/env node
// Unit tests for src/fragment.ts (display-syntax parser).
// Bundles the TS source with esbuild on the fly (no prebuilt artifacts), then
// asserts the grammar rules: page forms, ranges, normalization, open ends,
// sheet/range/row forms, element ids, and fallback semantics.
import { createRequire } from "node:module";
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(path.join(tmpdir(), "av-fragment-"));
const outFile = path.join(outDir, "fragment.cjs");

esbuild.buildSync({
  entryPoints: [path.resolve(here, "..", "src", "fragment.ts")],
  bundle: true,
  format: "cjs",
  outfile: outFile,
  logLevel: "error",
});

let failures = 0;
try {
  const { parseFragment, formatCellRange, OPEN_END, splitLinkFragment, parseCssSizeDecls } = require(outFile);
  const pages = (raw, kind = "pptx") => {
    const f = parseFragment(raw, kind);
    return f && f.type === "pages" ? [f.start, f.end] : null;
  };

  // --- pptx/docx page forms ---
  assert.deepEqual(pages("page=3"), [3, 3]);
  assert.deepEqual(pages("3", "docx"), [3, 3]);
  assert.deepEqual(pages("page=3~10"), [3, 10]);
  assert.deepEqual(pages("3~10", "docx"), [3, 10]);
  assert.deepEqual(pages("3-10"), [3, 10]);
  assert.deepEqual(pages("3~"), [3, OPEN_END]);
  assert.deepEqual(pages("page=3~", "docx"), [3, OPEN_END]);
  // reversed ranges normalize (swap)
  assert.deepEqual(pages("page=8~3"), [3, 8]);
  assert.deepEqual(pages("10-3"), [3, 10]);
  // invalid / fallback semantics
  assert.equal(pages("page=0"), null);
  assert.equal(pages("page=abc"), null);
  assert.equal(pages("page=3~x"), null);
  assert.equal(parseFragment("Page=3", "pptx").start, 3); // case-insensitive

  // --- docx heading fragments (v0.6): non-page text resolves as a heading;
  // unresolved headings fall back to the whole document at render time ---
  const h1 = parseFragment("非功能需求", "docx");
  assert.equal(h1.type, "heading");
  assert.equal(h1.text, "非功能需求");
  const h2 = parseFragment("第三章 结论", "docx");
  assert.equal(h2.type, "heading");
  assert.equal(h2.text, "第三章 结论");
  assert.equal(parseFragment("非功能需求", "pptx"), null); // pptx unchanged
  // --- keynote (slides = pages, same grammar as pptx) ---
  assert.deepEqual(pages("page=2", "keynote"), [2, 2]);
  assert.deepEqual(pages("3", "keynote"), [3, 3]);
  assert.deepEqual(pages("page=2~4", "keynote"), [2, 4]);
  assert.deepEqual(pages("2~", "keynote"), [2, OPEN_END]);
  assert.equal(pages("page=0", "keynote"), null);
  assert.equal(parseFragment("第2页", "keynote"), null); // non-page text stays unparsed
  // pages (Pages flow documents) have NO fragment grammar — everything falls
  // through to null → whole-file render (silent fallback rule). numbers now
  // shares the sheet grammar (see the numbers section below).
  assert.equal(parseFragment("page=3", "pages"), null);
  assert.equal(parseFragment("第2页", "pages"), null);

  // --- numbers shares the sheet grammar (Apple spreadsheet ≡ xlsx) ---
  const sheetFrag = (raw, kind = "numbers") => {
    const f = parseFragment(raw, kind);
    return f && f.type === "sheet" ? f.name : f && f.type === "sheetRange" ? [f.sheet, f.range.sc, f.range.sr, f.range.ec, f.range.er, f.isRowForm] : null;
  };
  assert.equal(sheetFrag("Sheet 2"), "Sheet 2");
  assert.deepEqual(sheetFrag("A1:D10"), [undefined, 1, 1, 4, 10, false]);
  assert.deepEqual(sheetFrag("5:20", "numbers"), [undefined, 1, 5, 0, 20, true]);
  assert.deepEqual(sheetFrag("财报!B2:C6"), ["财报", 2, 2, 3, 6, false]);
  // arbitrary text is a (possibly unresolved) sheet name — same as xlsx:
  // not-found names fall back to the first sheet with a console warn.
  assert.equal(sheetFrag("第2页"), "第2页");
  // "page=abc" on docx: an explicit page= prefix that fails to parse is
  // UNPARSED, not a heading — null → whole-document fallback, without the
  // futile 20-frame heading retry or the misleading "标题 page=abc" badge.
  // Case-insensitive ("Page=") gets the same treatment.
  assert.equal(parseFragment("page=abc", "docx"), null);
  assert.equal(parseFragment("Page=3~x", "docx"), null);
  // Non-page text still resolves as a heading.
  assert.equal(parseFragment("附录", "docx").type, "heading");

  // --- sheet forms ---
  const s1 = parseFragment("Sheet2", "sheet");
  assert.equal(s1.type, "sheet");
  assert.equal(s1.name, "Sheet2");
  const s2 = parseFragment("sheet 2", "sheet"); // name with spaces
  assert.equal(s2.name, "sheet 2");
  const r1 = parseFragment("A1:D10", "sheet");
  assert.equal(r1.type, "sheetRange");
  assert.deepEqual(r1.range, { sc: 1, sr: 1, ec: 4, er: 10 });
  assert.equal(r1.isRowForm, false);
  const r2 = parseFragment("D10:A1", "sheet"); // swap
  assert.deepEqual(r2.range, { sc: 1, sr: 1, ec: 4, er: 10 });
  const r3 = parseFragment("5:20", "sheet"); // row form → all columns
  assert.equal(r3.type, "sheetRange");
  assert.equal(r3.isRowForm, true);
  assert.deepEqual(r3.range, { sc: 1, sr: 5, ec: 0, er: 20 });
  const r4 = parseFragment("Sheet 2!A1:D10", "sheet"); // split at LAST "!"
  assert.equal(r4.type, "sheetRange");
  assert.equal(r4.sheet, "Sheet 2");
  const r5 = parseFragment("2024年报表!5:20", "sheet");
  assert.equal(r5.type, "sheetRange");
  assert.equal(r5.sheet, "2024年报表");
  assert.equal(r5.isRowForm, true);
  const r6 = parseFragment("bad!notrange", "sheet"); // right side not a range → whole is a name
  assert.equal(r6.type, "sheet");
  assert.equal(r6.name, "bad!notrange");
  assert.equal(parseFragment("Z9:Z8", "sheet").range.sc, 26); // column letters

  // --- html / card ---
  const h = parseFragment("header", "html");
  assert.equal(h.type, "element");
  assert.equal(h.id, "header");
  // v0.8 F1: new HTML variants share the element-id grammar (kind dispatch by
  // caller — parseFragment sees "html" regardless of which ext mapped to it)
  const hx = parseFragment("toc", "html");
  assert.equal(hx.type, "element");
  assert.equal(hx.id, "toc");
  // unicode/whitespace ids pass through raw (renderer matches by getElementById)
  const hu = parseFragment("我的 区块", "html");
  assert.equal(hu.id, "我的 区块");
  // txt element-like fragment is NOT valid (lines grammar only) — no leak
  assert.equal(parseFragment("我的 区块", "text"), null);
  assert.equal(parseFragment("anything", "card"), null);

  // --- text line ranges (v0.8 G2) ---
  const t1 = parseFragment("5:20", "text");
  assert.equal(t1.type, "lines");
  assert.deepEqual([t1.start, t1.end], [5, 20]);
  assert.equal(t1.raw, "5:20");
  const t2 = parseFragment("20:5", "text"); // reversed → normalize
  assert.deepEqual([t2.start, t2.end], [5, 20]);
  const t3 = parseFragment("7:7", "text"); // single line via range form
  assert.deepEqual([t3.start, t3.end], [7, 7]);
  // invalid inputs → null → whole-file fallback
  assert.equal(parseFragment("abc", "text"), null);
  assert.equal(parseFragment("12", "text"), null); // bare number reserved for pages
  assert.equal(parseFragment("5:", "text"), null);
  assert.equal(parseFragment(":20", "text"), null);
  assert.equal(parseFragment("0:20", "text"), null); // zero rejected
  assert.equal(parseFragment("5:0", "text"), null);
  assert.equal(parseFragment("5:20:30", "text"), null);
  assert.equal(parseFragment("-5:20", "text"), null);
  assert.equal(parseFragment("", "text"), null);

  // sheet row form untouched (kind-isolated dispatch)
  const sIso = parseFragment("5:20", "sheet");
  assert.equal(sIso.type, "sheetRange");
  assert.equal(sIso.isRowForm, true);
  // iWork deferred (v0.8 C 撤下): unknown kinds return null — no fragments
  assert.equal(parseFragment("5:20", "iwork"), null);

  // --- link-channel fragment splitting (v0.8 B) ---
  // `[[file.ext#frag]]` → path + fragment; first "#" wins
  const l1 = splitLinkFragment("报告.docx#结论");
  assert.equal(l1.path, "报告.docx");
  assert.equal(l1.fragmentRaw, "结论");
  const l2 = splitLinkFragment("deck.pptx#page=3");
  assert.equal(l2.path, "deck.pptx");
  assert.equal(l2.fragmentRaw, "page=3");
  const l3 = splitLinkFragment("表.xlsx#Sheet2!A1:C8");
  assert.equal(l3.path, "表.xlsx");
  assert.equal(l3.fragmentRaw, "Sheet2!A1:C8");
  const l4 = splitLinkFragment("纪要.txt#5:20");
  assert.equal(l4.fragmentRaw, "5:20");
  // percent escapes decode on both sides; a "%" must never open a fragment
  const l5 = splitLinkFragment("my%20file%23x.txt#5:20");
  assert.equal(l5.path, "my file#x.txt");
  assert.equal(l5.fragmentRaw, "5:20");
  // no fragment / same-note heading → null (native handling)
  assert.equal(splitLinkFragment("plain.docx"), null);
  assert.equal(splitLinkFragment("#heading"), null);
  assert.equal(splitLinkFragment("#heading#sub"), null);
  // bad percent escapes keep the raw text
  const l6 = splitLinkFragment("a%zz.txt#5:20");
  assert.equal(l6.path, "a%zz.txt");


  // --- formatCellRange ---
  assert.equal(formatCellRange({ sc: 1, sr: 1, ec: 4, er: 10 }), "A1:D10");
  assert.equal(formatCellRange({ sc: 26, sr: 5, ec: 28, er: 20 }), "Z5:AB20");
  assert.equal(formatCellRange({ sc: 1, sr: 5, ec: 0, er: 20 }), "A5:20");

  console.log("fragment parser: all assertions passed");
} catch (err) {
  failures = 1;
  console.error(err);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
process.exit(failures);

// --- v0.9.1 Z3: CSS declaration size syntax (alias layer) ---
const css = (raw) => {
  const r = parseCssSizeDecls(raw);
  return r ? r.decls.map((d) => `${d.prop}:${d.value}`).join(";") : null;
};
assert.equal(css("width:50%"), "width:50%");
assert.equal(css("width: 50% ; min-width:300px"), "width:50%;min-width:300px");
assert.equal(css("WIDTH:50%"), "width:50%"); // property case-insensitive
assert.equal(css("min-height:2em;max-height:80vh;height:400px"), "min-height:2em;max-height:80vh;height:400px");
assert.equal(css("width:calc(100% - 20px)"), "width:calc(100% - 20px)"); // simple math allowed
assert.equal(css("width:-10px"), "width:-10px");
// priority rule handled by the caller; parser itself is permissive here
// rejections
assert.equal(css("width:300"), null); // bare number — numeric syntax owns it
assert.equal(css("width:"), null);
assert.equal(css("width"), null);
assert.equal(css("color:red"), null); // property whitelist
assert.equal(css("width:50%;color:red"), null);
assert.equal(css("width:url(x)"), null);
assert.equal(css("width:expression(alert(1))"), null);
assert.equal(css("width:var(--x)"), null);
assert.equal(css('width:"50%"'), null);
assert.equal(css("width:50%;oops"), null); // malformed chunk rejects the alias
assert.equal(css(""), null);
assert.equal(css("300"), null); // numeric aliases never enter this parser
console.log("css size decls: all assertions passed");
