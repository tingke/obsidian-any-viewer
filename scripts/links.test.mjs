#!/usr/bin/env node
// Unit tests for the deep-link layer (v0.8 B): src/links.ts resolveLinkClick.
// Bundles the TS source with esbuild on the fly, aliasing 'obsidian' to the
// smoke stub (scripts/obsidian-stub.ts) — the link resolver only needs TFile
// instanceof, Platform, and i18n's getLanguage at call time.
import { createRequire } from "node:module";
import assert from "node:assert";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(path.join(tmpdir(), "av-links-"));
const outFile = path.join(outDir, "links.cjs");

esbuild.buildSync({
  entryPoints: [path.resolve(here, "..", "src", "links.ts")],
  bundle: true,
  format: "cjs",
  target: "node20",
  outfile: outFile,
  logLevel: "error",
  // obsidian stays EXTERNAL and resolves through outDir/node_modules — the
  // stub is ONE shared module instance for both links.cjs and the test, so
  // `file instanceof TFile` sees the same class (inlining it twice would
  // create two distinct TFile classes and break the check).
  external: ["obsidian"],
});

// The stub itself is TS — compile it once into a fake node_modules package.
const stubDir = path.join(outDir, "node_modules", "obsidian");
fs.mkdirSync(stubDir, { recursive: true });
esbuild.buildSync({
  entryPoints: [path.resolve(here, "obsidian-stub.ts")],
  bundle: true,
  format: "cjs",
  target: "node20",
  outfile: path.join(stubDir, "index.cjs"),
  logLevel: "error",
});
fs.writeFileSync(path.join(stubDir, "package.json"), JSON.stringify({ name: "obsidian", main: "index.cjs" }));

let failures = 0;
try {
  const { resolveLinkClick } = require(outFile);
  const { TFile } = require(require.resolve("obsidian", { paths: [outDir] }));

  /** Fake vault file. */
  const mk = (path_) => Object.assign(new TFile(), { path: path_, name: path_.split("/").pop(), extension: path_.split(".").pop().toLowerCase() });

  const vaultFiles = [mk("报告.docx"), mk("会议纪要.txt"), mk("demo/发布计划.pptx"), mk("demo/帮助文档.xhtml"), mk("笔记.md")];
  const app = {
    metadataCache: {
      // "detect all file extensions" ON: docx/pptx/txt/xhtml indexed
      getFirstLinkpathDest: (linkpath) => vaultFiles.find((f) => f.path === linkpath || f.name === linkpath) ?? null,
    },
    vault: { getFiles: () => vaultFiles },
    workspace: {},
  };
  const settings = {
    enableDocx: true,
    enableSheet: true,
    enablePptx: true,
    enableHtml: true,
    enableText: true,
    enableIwork: true,
    enableFallbackCard: true,
  };
  const plugin = { app, settings };
  const sourcePath = "notes/阅读笔记.md";

  // 1. indexed docx + heading fragment → intercepted, locate semantics
  const hit = resolveLinkClick(plugin, "报告.docx#四、下周计划", sourcePath);
  assert.ok(hit, "docx deep link resolves");
  assert.equal(hit.file.path, "报告.docx");
  assert.equal(hit.fragRaw, "四、下周计划");

  // 2. page / row-range / element fragments resolve per kind
  assert.equal(resolveLinkClick(plugin, "发布计划.pptx#page=3", sourcePath)?.fragRaw, "page=3");
  assert.equal(resolveLinkClick(plugin, "会议纪要.txt#10:13", sourcePath)?.fragRaw, "10:13");
  assert.equal(resolveLinkClick(plugin, "帮助文档.xhtml#toc", sourcePath)?.fragRaw, "toc");

  // 3. basename fallback ("detect all file extensions" OFF): metadataCache
  //    misses, vault basename scan hits — same file as the indexed case
  const fallbackApp = {
    metadataCache: { getFirstLinkpathDest: () => null },
    vault: { getFiles: () => vaultFiles },
    workspace: {},
  };
  const hitFallback = resolveLinkClick({ app: fallbackApp, settings }, "报告.docx#四、下周计划", sourcePath);
  assert.ok(hitFallback, "basename fallback resolves");
  assert.equal(hitFallback.file.path, "报告.docx");
  // genuinely broken link → null (Obsidian keeps its unresolved chip)
  assert.equal(resolveLinkClick({ app: fallbackApp, settings }, "不存在.docx#x", sourcePath), null);

  // 4. fragmentless link → native behavior untouched
  assert.equal(resolveLinkClick(plugin, "报告.docx", sourcePath), null);
  // same-note heading / subpath → null
  assert.equal(resolveLinkClick(plugin, "#标题", sourcePath), null);
  // markdown note → never ours
  assert.equal(resolveLinkClick(plugin, "笔记.md#标题", sourcePath), null);
  // bad fragment on our type → null → native whole-file open (验收: 坏片段回退)
  assert.equal(resolveLinkClick(plugin, "发布计划.pptx#abc", sourcePath), null);
  // iWork parses no fragments → null even with a fragment
  assert.equal(resolveLinkClick(plugin, "报告.pages#anything", sourcePath), null);
  // unknown extension → null
  assert.equal(resolveLinkClick(plugin, "设计素材.zip#x", sourcePath), null);

  // 5. format toggle off → hands the link back (coexistence protocol)
  const pptxOff = { ...settings, enablePptx: false };
  assert.equal(resolveLinkClick({ app, settings: pptxOff }, "发布计划.pptx#page=3", sourcePath), null);

  // 6. path-qualified link resolves through the metadata cache path form
  assert.equal(resolveLinkClick(plugin, "demo/发布计划.pptx#page=2", sourcePath)?.file.path, "demo/发布计划.pptx");

  console.log("link resolver: all assertions passed");
} catch (err) {
  failures = 1;
  console.error(err);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
process.exit(failures);
