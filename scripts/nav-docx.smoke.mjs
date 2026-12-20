#!/usr/bin/env node
/**
 * Real-document verification for the v0.9 navigation toolbar: renders an actual
 * .docx through src/docx.ts (docx-preview) inside headless Chromium, then mounts
 * the toolbar on the RESULT — synthetic fixtures cannot prove that the page
 * adapter's selectors match what the library really emits.
 *
 *   node scripts/nav-docx.smoke.mjs [path/to/file.docx]
 *
 * Skips (exit 0) without a Chrome binary or the demo assets.
 */
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const docxPath = process.argv[2] ?? path.join(root, "promo", "demo-assets", "产品周报.docx");

const CHROME = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].find((p) => existsSync(p));

if (!CHROME) {
  console.log("nav-docx smoke: no Chrome — skipped");
  process.exit(0);
}
if (!existsSync(docxPath)) {
  console.log(`nav-docx smoke: ${docxPath} not found — skipped`);
  process.exit(0);
}

const stub = `
export const getIcon = () => document.createElementNS("http://www.w3.org/2000/svg", "svg");
export class Menu {
  addItem(cb) {
    const item = { setTitle() { return this; }, setChecked() { return this; }, setIcon() { return this; }, onClick() { return this; } };
    cb(item);
    return this;
  }
  addSeparator() { return this; }
  showAtMouseEvent() { return this; }
}
export const getLanguage = () => "en";
export const requestUrl = async () => ({ text: "", status: 200 });
export const normalizePath = (p) => p;
export const Platform = { isDesktopApp: true, isMobileApp: false };
export class Notice { constructor() {} }
export class FileSystemAdapter {}
export class FileView {}
export class TFile {}
`;

const entry = `
import { buildDocxOutline, renderDocx } from "./docx";
import { createViewerNav } from "./navigator";
const T = { navPageOf: (a, b) => a + " / " + b };
export async function run(bytes) {
  const host = document.getElementById("host");
  const body = document.getElementById("body");
  const stage = document.getElementById("stage");
  await renderDocx(stage, bytes);
  const nav = createViewerNav({
    kind: "docx", stage, host, anchor: body, T,
    // the REAL outline builder — same call view.ts makes for the 目录 mode
    outline: () => buildDocxOutline(stage).map((e) => ({ level: e.level, text: e.text, page: e.page, target: e.el })),
  });
  window.__nav = nav;
  return { nav: !!nav, pages: nav ? nav.hasPages() : false, outline: nav.hasOutline() };
}
`;

const html = `<!doctype html><html><body style="margin:0">
<link rel="stylesheet" href="file://${path.join(root, "styles.css")}">
<script>
Element.prototype.createEl = function (tag, o) {
  if (typeof tag === "object" && tag !== null) { o = tag; tag = "div"; }
  const el = document.createElement(tag || "div");
  if (o && o.cls) el.className = o.cls;
  if (o && o.text != null) el.textContent = o.text;
  if (o && o.attr) for (const k in o.attr) el.setAttribute(k, o.attr[k]);
  this.appendChild(el);
  return el;
};
Element.prototype.createDiv = function (o) { return this.createEl("div", o); };
Element.prototype.createSpan = function (o) { return this.createEl("span", o); };
Element.prototype.setText = function (t) { this.textContent = t; };
Element.prototype.addClass = function (...c) { this.classList.add(...c); };
Element.prototype.removeClass = function (...c) { this.classList.remove(...c); };
Element.prototype.toggleClass = function (c, f) { this.classList.toggle(c, f); };
Element.prototype.hasClass = function (c) { return this.classList.contains(c); };
Element.prototype.setCssProps = function (p) { for (const k in p) { if (k.startsWith("--")) this.style.setProperty(k, p[k]); else this.style[k] = p[k]; } };
window.createEl = (t, o) => document.body.createEl(t, o);
window.createDiv = (o) => document.body.createDiv(o);
</script>
<link rel="stylesheet" href="file://${path.join(root, "styles.css")}">
<style>
  /* mirrors .workspace-leaf-content .view-content + AnyViewerFileView chrome */
  .any-viewer-view { display:flex; flex-direction:column; width:760px; height:560px; overflow:hidden; position:relative; background:#1e1e1e; }
  .any-viewer-view-body { display:flex; flex-direction:column; flex:1 1 auto; min-height:0; }
  .any-viewer-view-body.has-side { flex-direction: row; }
  .any-viewer-view-frame { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; background:#262626; }
  .any-viewer-stage { flex:1 1 auto; overflow:auto; padding:0; }
</style>
<div class="any-viewer-view" id="host"><div class="any-viewer-view-body" id="body">
  <div class="any-viewer-view-frame"><div class="any-viewer-stage" id="stage"></div></div>
</div></div>
<pre id="result"></pre>
<script>
window.addEventListener("error", (e) => { document.getElementById("result").textContent = "FAIL " + e.message; });
</script>
<script type="module">
import { run } from "./entry.mjs";
const bin = atob("${readFileSync(docxPath).toString("base64")}");
const bytes = new Uint8Array(bin.length);
for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
const fail = [];
try {
  const info = await run(bytes.buffer);
  if (!info.nav) fail.push("toolbar not mounted on a real docx render");
  if (!info.pages) fail.push("no pages detected — adapter selector does not match docx-preview output");
  if (!info.outline) fail.push("outline unavailable — buildDocxOutline found no headings");
  const sections = document.querySelectorAll(".docx-wrapper > section.docx").length;
  const total = document.querySelector(".any-viewer-nav-total");
  if (!total || !total.textContent.includes(String(sections))) {
    fail.push("page total mismatch: field says " + (total && total.textContent) + ", DOM has " + sections);
  }
  // real-page zoom must change rendered size
  const zoomLabel = document.querySelector(".any-viewer-nav-zoom-label");
  const first = document.querySelector(".docx-wrapper > section.docx");
  const before = first.getBoundingClientRect().width;
  document.querySelector(".any-viewer-nav-zoom-in").click();
  const after = first.getBoundingClientRect().width;
  if (!(after > before)) fail.push("zoom-in did not scale a real page: " + before + " -> " + after);
  if (zoomLabel.textContent === "100%") fail.push("zoom label did not leave 100%");
  // sidebar opens in thumbnails mode and clones real pages
  window.__nav.toggleSide();
  const thumbs = document.querySelectorAll(".any-viewer-thumb-item").length;
  if (thumbs !== sections) fail.push("thumbnails " + thumbs + " != pages " + sections);
  const clones = document.querySelectorAll(".any-viewer-thumb-clone").length;
  if (clones !== sections) fail.push("cloned pages " + clones + " != " + sections);
  // clamp: the page field must not page past the end, and the last page must
  // not be reachable beyond its index
  const input = document.querySelector(".any-viewer-nav-input");
  input.value = "999";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  if (input.value !== String(sections)) fail.push("clamped page field shows " + input.value + ", expected " + sections);
  if (!document.querySelector(".any-viewer-nav-next").classList.contains("is-disabled")) {
    fail.push("next must be disabled on the last page");
  }
  // fullscreen now lives in the zoom menu — the flat button is gone
  if (document.querySelector(".any-viewer-nav-fullscreen")) fail.push("fullscreen must be menu-only");
} catch (err) { fail.push("threw: " + (err && err.message || err)); }
document.getElementById("result").textContent = fail.length
  ? "FAIL" + String.fromCharCode(10) + fail.join(String.fromCharCode(10))
  : "PASS (" + document.querySelectorAll(".docx-wrapper > section.docx").length + " pages)";
</script></body></html>`;

const dir = mkdtempSync(path.join(tmpdir(), "av-nav-docx-"));
writeFileSync(path.join(dir, "obsidian-stub.mjs"), stub);
try {
  const out = await esbuild.build({
    stdin: { contents: entry, resolveDir: path.join(root, "src"), loader: "ts" },
    bundle: true, format: "esm", write: false, logLevel: "error",
    alias: { obsidian: path.join(dir, "obsidian-stub.mjs") },
  });
  writeFileSync(path.join(dir, "entry.mjs"), out.outputFiles[0].contents);
  writeFileSync(path.join(dir, "test.html"), html);
  const dom = execFileSync(CHROME, [
    "--headless=new", "--disable-gpu", "--no-sandbox", "--allow-file-access-from-files",
    "--user-data-dir=" + path.join(dir, "profile"),
    "--crash-dumps-dir=" + path.join(dir, "crash"),
    "--virtual-time-budget=8000", "--dump-dom",
    "file://" + path.join(dir, "test.html"),
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const verdict = (/<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1] ?? "").trim();
  if (verdict.startsWith("PASS")) {
    console.log("nav-docx smoke: all assertions passed " + verdict.slice(4));
  } else {
    console.error("nav-docx smoke FAILED:\n" + (verdict || "(no result)"));
    process.exitCode = 1;
  }
} finally {
  if (!process.env.ANY_VIEWER_E2E_KEEP) rmSync(dir, { recursive: true, force: true });
  else console.log("kept:", dir);
}
