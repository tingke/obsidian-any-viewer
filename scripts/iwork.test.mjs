#!/usr/bin/env node
// Unit tests for the iWork preview pipeline (pure layers, no DOM):
//   - src/iwork/snappy.ts   raw snappy block decode + IWA framing
//   - src/iwork/messages.ts protobuf wire decode against the message specs
//   - src/iwork/archive.ts  zip → Index.zip → .iwa → object graph
//   - src/iwork/model.ts    storage → paragraphs/styles, TST tile tables
// Snappy vectors are hand-constructed from the format spec (literal, copy1
// overlap, copy2, multi-byte varints); the .pages fixture is built byte-by-byte
// (protobuf + literal-only snappy + JSZip) so the whole chain runs in node.
import { createRequire } from "node:module";
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const JSZip = require("jszip");

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(path.join(tmpdir(), "av-iwork-"));

function bundle(entry, outfile) {
  esbuild.buildSync({
    entryPoints: [path.resolve(here, "..", "src", entry)],
    bundle: true,
    format: "cjs",
    target: "node20",
    outfile,
    logLevel: "error",
    // obsidian is never imported by these modules; keep it external just in case
    external: ["obsidian"],
  });
}

bundle("iwork/snappy.ts", path.join(outDir, "snappy.cjs"));
bundle("iwork/messages.ts", path.join(outDir, "messages.cjs"));
bundle("iwork/archive.ts", path.join(outDir, "archive.cjs"));
bundle("iwork/model.ts", path.join(outDir, "model.cjs"));

// ---------------------------------------------------------------------------
// Byte-level test helpers
// ---------------------------------------------------------------------------

function varint(n) {
  const out = [];
  n = Math.floor(n);
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

const tag = (fieldNo, wireType) => varint((fieldNo << 3) | wireType);
const vfield = (fieldNo, value) => [...tag(fieldNo, 0), ...varint(value)];
const f32field = (fieldNo, v) => {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, v, true);
  return [...tag(fieldNo, 5), ...new Uint8Array(buf)];
};
const f64raw = (v) => {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, v, true);
  return [...new Uint8Array(buf)];
};
const lenDelim = (fieldNo, payload) => [...tag(fieldNo, 2), ...varint(payload.length), ...payload];
const strBytes = (s) => Array.from(new TextEncoder().encode(s));
const refPayload = (id) => vfield(1, id); // TSP.Reference {1: identifier}
const refField = (fieldNo, id) => lenDelim(fieldNo, refPayload(id));

/** TSP.ObjectAttributeTable with {character_index, object ref} entries. */
function attrTable(entries) {
  const out = [];
  for (const e of entries) {
    const entry = e.ref !== undefined ? [...vfield(1, e.ci), ...refField(2, e.ref)] : vfield(1, e.ci);
    out.push(...lenDelim(1, entry));
  }
  return out;
}

/** One IWA stream: objects = [{id, messages: [{type, payload}]}]. */
function iwaStream(objects) {
  const out = [];
  for (const obj of objects) {
    const infos = [];
    for (const m of obj.messages) {
      infos.push(...lenDelim(2, [...vfield(1, m.type), ...vfield(3, m.payload.length)]));
    }
    const info = [...vfield(1, obj.id), ...infos];
    out.push(...varint(info.length), ...info);
    for (const m of obj.messages) out.push(...m.payload);
  }
  return Uint8Array.from(out);
}

/** Snappy block built from literal instructions only (valid, just verbose). */
function snappyLiteralBlock(bytes) {
  const out = [...varint(bytes.length)];
  let pos = 0;
  while (pos < bytes.length) {
    const end = Math.min(pos + 60000, bytes.length);
    const len = end - pos - 1; // stored value = length - 1
    // 2-byte extended literal length (lenCode 61)
    out.push(61 << 2, len & 0xff, (len >> 8) & 0xff);
    for (let i = pos; i < end; i++) out.push(bytes[i]);
    pos = end;
  }
  return Uint8Array.from(out);
}

/** One IWA chunk (type 0 + 24-bit LE length + snappy block). */
function iwaFrame(bytes) {
  const block = snappyLiteralBlock(bytes);
  return Uint8Array.from([
    0,
    block.length & 0xff,
    (block.length >> 8) & 0xff,
    (block.length >> 16) & 0xff,
    ...block,
  ]);
}

let failures = 0;
try {
  const { snappyDecode, iwaDecompress, SnappyError } = require(path.join(outDir, "snappy.cjs"));
  const { decodeMessage } = require(path.join(outDir, "messages.cjs"));
  const { openIwork } = require(path.join(outDir, "archive.cjs"));
  const {
    storageToParas,
    buildTableModel,
    buildPagesModel,
    buildSlidesModel,
    buildNumbersModel,
  } = require(path.join(outDir, "model.cjs"));

  const enc = new TextEncoder();
  const eqBytes = (a, b, msg) => assert.ok(Buffer.from(a).equals(Buffer.from(b)), msg);

  // --- snappy: literal-only block ------------------------------------------
  let decoded = snappyDecode(snappyLiteralBlock(enc.encode("hello snappy")));
  eqBytes(decoded, enc.encode("hello snappy"), "literal block decodes");

  // --- snappy: preamble varint ≥ 128 (extended literal length) --------------
  const long = enc.encode("x".repeat(200));
  eqBytes(snappyDecode(snappyLiteralBlock(long)), long, "200-byte literal block (multi-byte varint + extended length)");

  // --- snappy: copy1 with overlapping offset (run repetition) ---------------
  {
    // "aaaaaaaaaaaa": literal 'a' then copy length=11 offset=1 (stored raw,
    // per format_description.txt §2.2.1 — no bias).
    const tag1 = 0x01 | ((11 - 4) << 2) | ((1 >> 8) << 5); // copy1: 3-bit len-4, 3 high offset bits
    const block = Uint8Array.from([12, 0x00, 97, tag1, 1]); // preamble 12, literal 'a', copy1 low offset byte
    eqBytes(snappyDecode(block), enc.encode("a".repeat(12)), "copy1 overlap expands runs");
  }

  // --- snappy: copy2 (2-byte LE offset) --------------------------------------
  {
    const src = enc.encode("abcdef");
    // literal tag = (len-1)<<2 = 0x14 for six bytes, then copy2 len=6 offset=6
    const block = Uint8Array.from([12, 0x14, ...src, 0x02 | ((6 - 1) << 2), 6, 0]);
    eqBytes(snappyDecode(block), enc.encode("abcdefabcdef"), "copy2 repeats with 6-byte offset");
  }

  // --- snappy: malformed inputs throw, never loop forever --------------------
  assert.throws(() => snappyDecode(Uint8Array.from([5, 0x0f, 1, 2, 3])), SnappyError, "truncated literal throws");
  assert.throws(() => snappyDecode(Uint8Array.from([4, 0x01, 200, 0])), SnappyError, "copy offset before start throws");

  // --- IWA framing: two chunks concatenated ----------------------------------
  {
    const a = enc.encode("first chunk");
    const b = enc.encode("second");
    const stream = Uint8Array.from([...iwaFrame(a), ...iwaFrame(b)]);
    eqBytes(iwaDecompress(stream), Uint8Array.from([...a, ...b]), "IWA framing concatenates chunks");
  }

  // --- messages: ArchiveInfo/MessageInfo decode -------------------------------
  {
    const stream = iwaStream([{ id: 7, messages: [{ type: 2001, payload: strBytes("") }] }]);
    const [infoLen] = [...stream]; // first byte = varint length (small fixture)
    const info = decodeMessage("TSP.ArchiveInfo", stream, 1, 1 + infoLen);
    assert.equal(info.f.identifier, 7);
    assert.equal(info.f.message_infos[0].f.type, 2001);
    assert.equal(info.f.message_infos[0].f.length, 0);
  }

  // --- synthetic .pages: full pipeline ----------------------------------------
  // Text layout (rune offsets): 大标题\n (0-3) | 斜体测试\n (4-8)
  // para style 4 → outline_level 1 (h1); para style 5 → plain p
  // char style 6 → italic, applied from rune 5 on → "斜" plain + "体测试" em
  const text = "大标题\n斜体测试\n";
  const runeLen = Array.from(text).length; // 9
  assert.equal(runeLen, 9, "fixture rune length sanity");

  // outline_level = 1: varint field (wire type 0) → vfield, NOT lenDelim
  const paraStyleH1 = lenDelim(12, vfield(27, 1)); // para_properties.outline_level = 1
  const charStyleItalic = lenDelim(11, vfield(2, 1)); // char_properties.italic = true
  const storagePayload = [
    ...lenDelim(3, strBytes(text)), // repeated text (modern: one string)
    ...lenDelim(5, attrTable([{ ci: 0, ref: 4 }, { ci: 4, ref: 5 }])), // table_para_style
    ...lenDelim(8, attrTable([{ ci: 5, ref: 8 }])), // table_char_style → CharacterStyleArchive id 8
  ];
  const docPayload = [
    ...refField(4, 3), // body_storage → StorageArchive id 3
    ...refField(3, 5), // floating_drawables → id 5
    ...f32field(30, 595), // page_width
  ];
  // Floating image: FloatingDrawables(5) → PageGroup → DrawableEntry → Image(6)
  // Image data identifier 99 → PackageMetadata datas photo.png
  const dataInfo = [...vfield(1, 99), ...lenDelim(3, strBytes("photo.png")), ...lenDelim(4, strBytes("photo.png"))];
  const pkgPayload = lenDelim(4, dataInfo);
  const imagePayload = [...refField(11, 99), ...lenDelim(4, [...f32field(1, 100), ...f32field(2, 50)])];
  const pageGroup = [...vfield(1, 0), ...lenDelim(4, refField(1, 6))]; // drawables entry → id 6
  const floatingPayload = lenDelim(1, pageGroup);

  const objects = [
    { id: 1, messages: [{ type: 10000, payload: docPayload }] }, // TP.DocumentArchive
    { id: 2, messages: [{ type: 11006, payload: pkgPayload }] }, // TSP.PackageMetadata
    { id: 3, messages: [{ type: 2001, payload: storagePayload }] }, // TSWP.StorageArchive
    { id: 4, messages: [{ type: 2022, payload: paraStyleH1 }] }, // TSWP.ParagraphStyleArchive (h1)
    { id: 5, messages: [{ type: 10010, payload: floatingPayload }] }, // TP.FloatingDrawablesArchive
    { id: 6, messages: [{ type: 3005, payload: imagePayload }] }, // TSD.ImageArchive
    { id: 7, messages: [{ type: 2022, payload: [] }] }, // TSWP.ParagraphStyleArchive (plain)
    { id: 8, messages: [{ type: 2021, payload: charStyleItalic }] }, // TSWP.CharacterStyleArchive (italic)
  ];

  const innerZip = new JSZip();
  // .iwa content = snappy-framed stream (the fixture wraps the raw protobuf
  // stream in one literal-only frame, exactly like Apple's writer would).
  innerZip.file("Index/Document.iwa", iwaFrame(iwaStream(objects)));
  const innerBytes = await innerZip.generateAsync({ type: "uint8array" });
  const outer = new JSZip();
  outer.file("Index.zip", innerBytes);
  outer.file("Data/photo.png", Uint8Array.from([1, 2, 3]));
  outer.file("preview.jpg", Uint8Array.from([9]));
  const pagesBytes = await outer.generateAsync({ type: "uint8array" });

  const pkg = await openIwork(pagesBytes.buffer.slice(pagesBytes.byteOffset, pagesBytes.byteOffset + pagesBytes.byteLength), "pages");

  // --- model: paragraphs, heading tag, italic run, trailing \n trim ----------
  const model = buildPagesModel(pkg);
  const paras = model.paras;
  assert.equal(paras.length, 2, "two paragraphs");
  assert.equal(paras[0].tag, "h1", "outline_level 1 → h1");
  assert.deepEqual(
    paras[0].runs.map((r) => (r.k === "text" ? r.text : "<attach>")),
    ["大标题"],
    "h1 text with paragraph break trimmed",
  );
  assert.equal(paras[1].tag, "p");
  assert.equal(paras[1].runs.length, 2, "italic split produces two runs");
  assert.equal(paras[1].runs[0].text, "斜");
  assert.equal(paras[1].runs[0].em, undefined);
  assert.equal(paras[1].runs[1].em, true);
  assert.equal(paras[1].runs[1].text, "体测试");
  assert.equal(model.pageWidthPt, 595, "page width decoded (fixed32)");

  // --- model: floating drawables + DataInfo lookup ---------------------------
  assert.equal(model.floating.length, 1, "one floating drawable");
  assert.equal(model.floating[0].drawable.k, "image");
  assert.equal(model.floating[0].drawable.entry, "Data/photo.png");
  assert.equal(model.floating[0].drawable.width, 100);
  const bytes = await pkg.readEntry("Data/photo.png");
  assert.ok(bytes && bytes.length === 3, "readEntry resolves outer-zip Data/ paths");

  // --- legacy storage (one string per paragraph) degrades gracefully ---------
  const legacyStorage = decodeMessage("TSWP.StorageArchive", Uint8Array.from([...lenDelim(3, strBytes("甲")), ...lenDelim(3, strBytes("乙"))]));
  const legacyParas = storageToParas(pkg, legacyStorage);
  assert.equal(legacyParas.length, 1, "legacy multi-string storage joins into one block");
  assert.ok(legacyParas[0].runs.some((r) => r.k === "text" && r.text.includes("甲")));

  // --- model: TST table tile parsing ------------------------------------------
  // Row 1: number cell 3.14 at col 0, empty at col 1. Row 2: string cell.
  const offsetsNum = Uint8Array.from([0, 0, 0xff, 0xff]);
  const bufferNum = Uint8Array.from([4, 2, 0, 0, 0, 0, 0, 0, ...f64raw(3.14)]);
  const offsetsStr = Uint8Array.from([0, 0]);
  const bufferStr = Uint8Array.from([4, 3, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0]); // key=7
  const rowInfoNum = [...lenDelim(3, Array.from(bufferNum)), ...lenDelim(4, Array.from(offsetsNum))];
  const rowInfoStr = [...lenDelim(3, Array.from(bufferStr)), ...lenDelim(4, Array.from(offsetsStr))];
  const tileBytes = Uint8Array.from([...lenDelim(5, rowInfoNum), ...lenDelim(5, rowInfoStr)]);
  const stringList = lenDelim(3, [...vfield(1, 7), ...lenDelim(3, strBytes("文本单元格"))]); // ListEntry key 7
  const dataStore = [...lenDelim(3, lenDelim(1, refField(2, 12))), ...refField(2, 14), ...refField(4, 13)]; // tiles{tile ref 12}, columnHeaders ref 14, stringTable ref 13
  const tmPayload = [
    ...lenDelim(4, dataStore),
    ...vfield(6, 2),
    ...vfield(7, 2),
    ...lenDelim(8, strBytes("表1")),
    ...vfield(22, 1), // table_name_enabled → name renders
  ];
  // HeaderStorageBucket (id 14): col 0 width 100, col 1 hidden (width 0)
  const bucketPayload = lenDelim(2, [...vfield(1, 0), ...f32field(2, 100), ...vfield(3, 0)]);
  const bucketHidden = lenDelim(2, [...vfield(1, 1), ...vfield(3, 1)]); // hidingState 1
  const colBucketBytes = Uint8Array.from([...bucketPayload, ...bucketHidden]);
  const tablePkg = {
    records: new Map([
      [10, decodeMessage("TST.TableModelArchive", Uint8Array.from(tmPayload))],
      [12, decodeMessage("TST.Tile", tileBytes)],
      [13, decodeMessage("TST.TableDataList", Uint8Array.from(stringList))],
      [14, decodeMessage("TST.HeaderStorageBucket", colBucketBytes)],
    ]),
    datas: [],
    components: [],
    readEntry: async () => null,
  };
  const table = buildTableModel(tablePkg, 10);
  assert.equal(table.k, "table");
  assert.equal(table.name, "表1");
  // col 1 is empty in every row AND hidden (hidingState=1) → trimmed away
  assert.equal(table.rows.length, 2, "two tile rows (empty padding row trimmed)");
  assert.equal(table.rows[0].length, 1, "trailing empty + hidden column trimmed");
  assert.deepEqual(table.colWidths, [100], "column width from HeaderStorageBucket (pt)");
  assert.equal(table.rows[0][0].text, "3.14", "number cell decodes (f64)");
  assert.equal(table.rows[1][0].text, "文本单元格", "string cell via string table key");

  // --- keynote: slides from PackageMetadata locators ---------------------------
  const slidePayload = [...refField(5, 20), ...refField(7, 21)]; // titlePlaceholder ref 20, drawables [21]
  const shapePayload = refField(2, 22); // TSWP.ShapeInfoArchive.containedStorage → 22
  const slideTextStorage = lenDelim(3, strBytes("封面标题\n"));
  const knPkg = {
    records: new Map([
      [5, decodeMessage("KN.SlideArchive", Uint8Array.from(slidePayload))],
      [20, decodeMessage("KN.PlaceholderArchive", Uint8Array.from(lenDelim(1, shapePayload)))],
      [21, decodeMessage("TSWP.ShapeInfoArchive", Uint8Array.from(shapePayload))],
      [22, decodeMessage("TSWP.StorageArchive", Uint8Array.from(slideTextStorage))],
    ]),
    datas: [],
    components: [decodeMessage("TSP.ComponentInfo", Uint8Array.from([...vfield(1, 5), ...lenDelim(2, strBytes("Slide"))]))],
    readEntry: async () => null,
  };
  const slides = buildSlidesModel(knPkg);
  assert.equal(slides.length, 1, "one slide via locator");
  assert.equal(slides[0].title.length, 1, "title paragraph from placeholder storage");
  assert.equal(slides[0].title[0].runs[0].text, "封面标题");

  // --- numbers: sheets ---------------------------------------------------------
  const sheetPayload = [...lenDelim(1, strBytes("Sheet 2")), ...refField(2, 30)];
  const tnPkg = {
    records: new Map([
      [1, decodeMessage("TN.DocumentArchive", Uint8Array.from(refField(1, 2)))],
      [2, decodeMessage("TN.SheetArchive", Uint8Array.from(sheetPayload))],
    ]),
    datas: [],
    components: [],
    readEntry: async () => null,
  };
  const sheets = buildNumbersModel(tnPkg);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, "Sheet 2");

  // --- error typing: legacy + encrypted detection ------------------------------
  const legacyZip = new JSZip();
  legacyZip.file("index.xml", "<pages/>");
  const legacyBytes = await legacyZip.generateAsync({ type: "uint8array" });
  await assert.rejects(
    () => openIwork(legacyBytes.buffer.slice(legacyBytes.byteOffset, legacyBytes.byteLength), "pages"),
    (err) => err.code === "legacy",
    "index.xml → legacy error",
  );

  const encZip = new JSZip();
  encZip.file(".iwpv2", Uint8Array.from([1]));
  const encBytes = await encZip.generateAsync({ type: "uint8array" });
  await assert.rejects(
    () => openIwork(encBytes.buffer.slice(encBytes.byteOffset, encBytes.byteLength), "key"),
    (err) => err.code === "encrypted",
    ".iwpv2 → encrypted error",
  );

  const emptyZip = new JSZip();
  emptyZip.file("nothing.txt", "x");
  const emptyBytes = await emptyZip.generateAsync({ type: "uint8array" });
  await assert.rejects(
    () => openIwork(emptyBytes.buffer.slice(emptyBytes.byteOffset, emptyBytes.byteLength), "numbers"),
    (err) => err.code === "format",
    "no iwa components → format error",
  );

  console.log("iwork: all assertions passed");
} catch (err) {
  failures = 1;
  console.error(err);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
process.exit(failures);
