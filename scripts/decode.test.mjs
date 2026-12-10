#!/usr/bin/env node
// Unit tests for v0.8 pure functions that need no DOM:
//   - src/text.ts decodeTextData (UTF-8 strict → GBK → replacement ladder)
// Bundled with esbuild on the fly; obsidian aliased to the smoke stub
// (compiled into a fake node_modules so TFile stays a single shared class).
import { createRequire } from "node:module";
import assert from "node:assert";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(path.join(tmpdir(), "av-decode-"));

// shared stub package (see links.test.mjs — inlining twice breaks instanceof)
const stubDir = path.join(outDir, "node_modules", "obsidian");
mkdirSync(stubDir, { recursive: true });
esbuild.buildSync({
  entryPoints: [path.resolve(here, "obsidian-stub.ts")],
  bundle: true,
  format: "cjs",
  target: "node20",
  outfile: path.join(stubDir, "index.cjs"),
  logLevel: "error",
});
writeFileSync(path.join(stubDir, "package.json"), JSON.stringify({ name: "obsidian", main: "index.cjs" }));

const textOut = path.join(outDir, "text.cjs");
esbuild.buildSync({
  entryPoints: [path.resolve(here, "..", "src", "text.ts")],
  bundle: true, format: "cjs", target: "node20", outfile: textOut,
  logLevel: "error", external: ["obsidian"],
});

let failures = 0;
try {
  const { decodeTextData } = require(textOut);
  const enc = new TextEncoder();

  // --- decodeTextData ladder ---
  // strict UTF-8 path (incl. multi-byte Chinese)
  const utf8 = "会议纪要\n第二行 ✓ emoji";
  assert.equal(decodeTextData(enc.encode(utf8).buffer), utf8);
  // BOM stripped
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode("abc")]);
  assert.equal(decodeTextData(bom.buffer), "abc");
  // GBK bytes ("中文纪要") — NOT valid UTF-8, must take the GBK branch
  const gbkBytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xbc, 0xcd, 0xd2, 0xaa]);
  assert.equal(decodeTextData(gbkBytes.buffer), "中文纪要");
  // GBK with a UTF-8 BOM prefix still decodes
  const gbkWithBom = new Uint8Array([0xef, 0xbb, 0xbf, ...gbkBytes]);
  assert.equal(decodeTextData(gbkWithBom.buffer), "中文纪要");
  // garbage bytes: neither UTF-8 nor GBK → replacement chars, no throw
  const junk = new Uint8Array([0xff, 0xfe, 0x81, 0x8d, 0x90, 0x91]);
  const junkDecoded = decodeTextData(junk.buffer);
  assert.equal(typeof junkDecoded, "string");

  console.log("decode/image-size: all assertions passed");
} catch (err) {
  failures = 1;
  console.error(err);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
process.exit(failures);
