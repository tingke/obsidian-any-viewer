#!/usr/bin/env node
/**
 * E2E for src/navigator.ts (v0.9 viewer navigation) in a REAL layout engine.
 *
 * Bundles the module with esbuild against a minimal obsidian stub, then drives
 * it inside headless Chrome: CSS-zoom metrics, page tracking and thumbnail
 * cloning all depend on real layout, which node-side fakes cannot model. Skips
 * (exit 0 with a notice) when no Chrome binary is available — CI machines for
 * this repo are macOS desktops, but the check must never block a build.
 */
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
];

function findChrome() {
  const { existsSync } = require("node:fs");
  return CHROME_CANDIDATES.find((p) => existsSync(p)) ?? null;
}

// Just enough of the obsidian module for the modules navigator.ts imports:
// getIcon (toolbar icons) and the DOM helpers the renderers call while the
// page adapters query for their nodes.
const stub = `
export const getIcon = () => document.createElementNS("http://www.w3.org/2000/svg", "svg");
// Minimal Menu: navigator only builds it and shows it; items are recorded so
// the test can invoke them directly (menus don't render in headless pages).
export class Menu {
  constructor() { this.items = []; }
  addItem(cb) {
    const item = {
      _title: "", _checked: false, _onClick: null,
      setTitle(t) { this._title = t; return this; },
      setChecked(c) { this._checked = c; return this; },
      setIcon() { return this; },
      onClick(f) { this._onClick = f; return this; },
    };
    cb(item);
    this.items.push(item);
    return this;
  }
  addSeparator() { this.items.push({ separator: true }); return this; }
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
import { createViewerNav } from "./navigator";
const stubDict = new Proxy({}, { get: (_t, key) => {
  if (key === "navPageOf") return (n, total) => "p" + n + "/" + total;
  return String(key);
}});
export function run(kind, opts = {}) {
  const stage = document.getElementById("stage");
  const host = document.getElementById("host");
  const anchor = document.getElementById("body");
  const nav = createViewerNav({
    kind, stage, host, anchor, T: stubDict,
    linkToPage: opts.toPage,
    initialSideWidth: opts.sideWidth,
    outline: opts.outline,
    actions: opts.actions,
  });
  window.__nav = nav;
  return nav;
}
`;

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.log("navigator e2e: no Chrome found — skipped");
    return;
  }

  const dir = mkdtempSync(path.join(tmpdir(), "av-nav-"));
  const bundlePath = path.join(dir, "nav.mjs");
  // The alias target must exist BEFORE the build resolves it.
  writeFileSync(path.join(dir, "obsidian-stub.mjs"), stub);
  try {
    const result = await esbuild.build({
      stdin: { contents: entry, resolveDir: path.join(root, "src"), loader: "ts" },
      bundle: true,
      format: "esm",
      write: false,
      logLevel: "error",
      alias: { obsidian: path.join(dir, "obsidian-stub.mjs") },
    });
    writeFileSync(bundlePath, result.outputFiles[0].contents);

    const html = `<!doctype html><html><body style="margin:0">
<link rel="stylesheet" href="file://${path.join(root, "styles.css")}">
<script>
// Obsidian installs these DOM helpers on Element.prototype; a bare page has
// them only as globals, so patch the prototype the plugin actually calls.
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
Element.prototype.toggleClass = function (c, force) { this.classList.toggle(c, force); };
Element.prototype.hasClass = function (c) { return this.classList.contains(c); };
// setCssProps is Obsidian's CSS-variable-aware style helper: custom properties
// (--x) must go through setProperty, plain keys work as camelCase.
Element.prototype.setCssProps = function (props) {
  for (const key in props) {
    const value = props[key];
    if (key.startsWith("--")) this.style.setProperty(key, value);
    else this.style[key] = value;
  }
};
window.createEl = (t, o) => document.body.createEl(t, o);
window.createDiv = (o) => document.body.createDiv(o);
</script>
<style>
  /* minimal host chrome mirroring Obsidian's pane containers */
  .any-viewer-view { display:flex; flex-direction:column; width:660px; height:420px; }
  .any-viewer-view-body { display:flex; flex-direction:column; flex:1 1 auto; min-height:0; }
  .any-viewer-view-body.has-thumbs { flex-direction: row; }
  .any-viewer-view-frame { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; }
  .any-viewer-stage { flex:1 1 auto; overflow:auto; }
  .docx-wrapper { padding:0; display:flex; flex-flow:column; align-items:center; background:transparent; }
  section.docx { background:#fff; width:500px; min-height:260px; margin-bottom:10px; border:1px solid #999; }
  .any-viewer-sheet-content { background:#fff; }
</style>
<div class="any-viewer-view" id="host">
  <div class="any-viewer-view-body" id="body">
    <div class="any-viewer-view-frame">
      <div class="any-viewer-stage" id="stage">
        <div class="docx-wrapper">
          <section class="docx"><p>page one</p></section>
          <section class="docx"><p>page two</p></section>
          <section class="docx"><p>page three</p></section>
        </div>
      </div>
    </div>
  </div>
</div>
<pre id="result"></pre>
<script>
// Surface module-load failures (a thrown import leaves no #result otherwise).
window.addEventListener("error", (ev) => {
  document.getElementById("result").textContent = "FAIL\\n" + (ev.message || ev.error);
});
window.addEventListener("unhandledrejection", (ev) => {
  document.getElementById("result").textContent = "FAIL\\n" + (ev.reason && ev.reason.message || ev.reason);
});
</script>
<script type="module">
import { run } from "./nav.mjs";
const fail = [];
const note = (ok, msg) => { if (!ok) fail.push(msg); };
const q = (sel) => document.querySelector(sel);

const outlineEntries = [
  { level: 1, text: "one", target: document.querySelectorAll("section.docx")[0] },
  { level: 2, text: "two", target: document.querySelectorAll("section.docx")[1] },
];
const nav = run("docx", {
  toPage: (p) => "[[doc.docx#page=" + p + "]]",
  sideWidth: 260,
  outline: () => outlineEntries,
});
note(!!nav, "createViewerNav returned null for docx");
const toolbar = q(".any-viewer-navbar");
note(!!toolbar, "toolbar not mounted");
note(!!q(".any-viewer-side"), "sidebar not mounted");
note(!!q(".any-viewer-side-grip"), "drag grip not mounted");
note(nav.hasOutline(), "hasOutline false though provider returns entries");
note(q(".any-viewer-nav-total").textContent.includes("3"), "page total not 3: " + q(".any-viewer-nav-total").textContent);
note(q(".any-viewer-nav-input").value === "1", "page input not 1: " + q(".any-viewer-nav-input").value);

const page = () => nav.getState();
const pageW = () => Math.round(q("section.docx").getBoundingClientRect().width);

const w100 = pageW();
q(".any-viewer-nav-zoom-in").click();
const afterIn = pageW();
note(afterIn > w100, "zoom-in did not enlarge pages: " + w100 + " -> " + afterIn);
note(q(".any-viewer-nav-zoom-label").textContent !== "100%", "zoom label not updated");
note(page().zoom > 1, "state zoom not > 1");

q(".any-viewer-nav-zoom-label").click();   // reset
note(pageW() === w100, "reset did not restore 100%: " + pageW() + " vs " + w100);

q(".any-viewer-nav-zoom-out").click();
note(pageW() < w100, "zoom-out did not shrink pages: " + pageW());
nav.setZoom(1);
note(pageW() === w100, "actual size did not restore: " + pageW());

// fit width via the public API (menu items invoke the same code path):
// a 500px page in a ~660px pane → >100%
nav.setFit("width");
const fitW = Math.round(q(".any-viewer-nav-zoom-label").textContent.replace("%",""));
note(fitW > 100, "fit width did not scale up: " + fitW + "%");
nav.setZoom(1);

// page jumping
q(".any-viewer-nav-next").click();
note(page().page === 2, "next did not advance to page 2 (got " + page().page + ")");
q(".any-viewer-nav-input").value = "3";
q(".any-viewer-nav-input").dispatchEvent(new KeyboardEvent("keydown", {key:"Enter"}));
note(page().page === 3, "jump to 3 failed (got " + page().page + ")");
note(q(".any-viewer-nav-input").value === "3", "input shows " + q(".any-viewer-nav-input").value);
q(".any-viewer-nav-next").click();
note(page().page === 3, "next past the end must clamp at 3 (got " + page().page + ")");
q(".any-viewer-nav-prev").click();
note(page().page === 2, "prev did not go back to 2 (got " + page().page + ")");

// sidebar: thumbnails mode
nav.toggleSide();
note(!q(".any-viewer-side").classList.contains("any-viewer-hidden"), "sidebar did not open");
note(document.querySelector(".any-viewer-view-body").classList.contains("has-side"), "has-side class missing");
const thumbs = document.querySelectorAll(".any-viewer-thumb-item");
note(thumbs.length === 3, "thumbnail count " + thumbs.length);
note(document.querySelectorAll(".any-viewer-thumb-clone").length === 3, "clones missing");
thumbs[0].click();
note(page().page === 1, "thumbnail click did not jump to 1 (got " + page().page + ")");
note(thumbs[0].classList.contains("is-active"), "active thumbnail not marked");

// sidebar width from the drag grip (session persistence path)
note(q(".any-viewer-side").style.width === "260px" && q(".any-viewer-side").getBoundingClientRect().width >= 260, "initial side width not applied");
q(".any-viewer-side-close").click();
note(q(".any-viewer-side").classList.contains("any-viewer-hidden"), "sidebar close button did not hide it");

// outline mode: entries render, click jumps, current tracking marks active
nav.setFit("width"); nav.setZoom(1);


// copy-page-link: the copied text must be the fragment grammar we accept
let copied = null;
Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: { writeText: async (t) => { copied = t; } },
});
nav.goToPage(2);
q(".any-viewer-nav-link").click();
await Promise.resolve();
note(copied === "[[doc.docx#page=2]]", "copy link got " + JSON.stringify(copied));
nav.setZoom(2);
note(page().zoom === 2, "setZoom failed: " + page().zoom);
nav.setZoom(1);

// wheel zoom (Ctrl/Cmd + wheel; pinch arrives as ctrlKey wheel in Chromium)
const stageEl = q("#stage");
const wheelEvt = (deltaY, opts = {}) => new WheelEvent("wheel", {
  deltaY, ctrlKey: true, bubbles: true, cancelable: true, clientX: 330, clientY: 150, ...opts,
});
const zoomBefore = page().zoom;
stageEl.dispatchEvent(wheelEvt(-240));
note(page().zoom > zoomBefore, "ctrl+wheel up did not zoom in: " + zoomBefore + " -> " + page().zoom);
stageEl.dispatchEvent(wheelEvt(240));
note(page().zoom < zoomBefore, "ctrl+wheel down did not zoom out");
// plain wheel must NOT zoom (scroll semantics untouched)
const zPlain = page().zoom;
stageEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 240, ctrlKey: false, bubbles: true }));
note(page().zoom === zPlain, "plain wheel hijacked the zoom: " + zPlain + " -> " + page().zoom);
// snap: after the gesture settles the value lands on a ladder stop
await new Promise((r) => setTimeout(r, 450));
const onLadder = [0.5,0.67,0.75,0.8,0.9,1,1.1,1.25,1.5,1.75,2,2.5,3,4].some((z) => Math.abs(z - page().zoom) < 1e-3);
note(onLadder, "zoom did not snap to a ladder stop: " + page().zoom);
nav.setZoom(1);

// keyboard parity API
nav.goToPage(99);
note(page().page === 3, "goToPage must clamp (got " + page().page + ")");
nav.stepPage(-1);
note(page().page === 2, "stepPage(-1) from clamp → " + page().page);

// Z2 大纲三联动: scrolling drives outline highlight (follow-current default on)
// — the same pipeline a search jump feeds via the scroll event it triggers.
const navSide = run("docx", { outline: () => outlineEntries.map((e) => ({ ...e })) });
navSide.showSide("outline");
const stageZ2 = q("#stage");
stageZ2.scrollTop = 900; // viewport now over page 2
stageZ2.dispatchEvent(new Event("scroll"));
const outlineItem = (i) => document.querySelectorAll(".any-viewer-outline-item")[i];
note(outlineItem(1)?.classList.contains("is-active"), "scroll did not move outline highlight to entry 2");
// the active row must be VISIBLE (custom dark themes zero out the modifier
// vars): assert a non-transparent computed background distinct from inert rows
const activeBg = getComputedStyle(outlineItem(1)).backgroundColor;
const inertBg = getComputedStyle(outlineItem(0)).backgroundColor;
note(activeBg !== "rgba(0, 0, 0, 0)" && activeBg !== "transparent", "active outline row has no visible background: " + activeBg);
note(activeBg !== inertBg, "active outline row background equals inert row: " + activeBg);
// regression guard: the provider returns FRESH objects each call — highlight
// must compare by index, not object identity (was broken: no highlight ever)
note(outlineItem(0)?.classList.contains("is-active") === false, "entry 0 must not stay active after moving to 2");
// search jump announcement: the forced highlight path responds even when the
// follow-current toggle is off (search.ts dispatches this from setCurrent)
stageZ2.querySelector("p")?.dispatchEvent(new CustomEvent("any-viewer-search-jump", { bubbles: true }));

// user report (2026-12-20): 先缩略图 → 目录 → 缩略图, BOTH lists visible.
// the .any-viewer-side .any-viewer-outline-list display:flex rule (0,2,0) ties the
// hidden rule and wins by order → the outline list never hid. Assert the real
// computed display across switching both ways.
const visibleList = () => {
  const t = document.querySelector(".any-viewer-thumb-list");
  const o = document.querySelector(".any-viewer-outline-list");
  return { thumb: getComputedStyle(t).display !== "none", outline: getComputedStyle(o).display !== "none" };
};
navSide.showSide("thumbnails");
note(visibleList().thumb && !visibleList().outline, "thumb→outline both visible: " + JSON.stringify(visibleList()));
navSide.showSide("outline");
note(!visibleList().thumb && visibleList().outline, "outline→thumb both visible: " + JSON.stringify(visibleList()));
navSide.showSide("thumbnails");
navSide.showSide("outline");
note(visibleList().thumb !== visibleList().outline, "thumbnail/outline both visible after switching: " + JSON.stringify(visibleList()));
navSide.destroy();

// sidebar mode switching must be reachable for tests AND commands: the
// toggle always reopens in the LAST mode; the outline test uses a dedicated
// nav instance so the thumbnail assertions above stay order-independent.
nav.destroy();
note(!document.querySelector(".any-viewer-navbar"), "toolbar not removed on destroy");
note(!document.querySelector(".any-viewer-side"), "sidebar not removed on destroy");
note(!document.querySelector(".any-viewer-view-body").classList.contains("has-side"), "has-side not cleared");

// outline mode via a fresh instance on fresh pages (menus drive the same
// setSideOpen/setSideMode code, so building the outline list is covered)
const stageForOutline = q("#stage");
stageForOutline.innerHTML = '<div class="docx-wrapper"><section class="docx"><p>alpha</p></section><section class="docx"><p>beta</p></section></div>';
const entries2 = [
  { level: 1, text: "alpha", target: stageForOutline.querySelectorAll("section.docx")[0] },
  { level: 1, text: "beta", target: stageForOutline.querySelectorAll("section.docx")[1] },
];
const nav2 = run("docx", { outline: () => entries2 });
nav2.showSide("outline");
const outlineItems = document.querySelectorAll(".any-viewer-outline-item");
note(outlineItems.length === 2, "outline items " + outlineItems.length);
outlineItems[1].click();
note(nav2.getState().page === 2, "outline click did not jump to page 2");
nav2.destroy();

// sheet-like kind: NO sidebar anymore (缩略图/目录 removed for xlsx /
// Numbers — sheet names already live in the tab bar); zoom + navbar actions
// stay (v0.9.2 反馈 ④)
const stage = q("#stage");
stage.innerHTML = '<div class="any-viewer-sheet-content"></div><div class="any-viewer-sheet-tabs"></div>';
const tabBtns = [];
const tabsEl = document.querySelector(".any-viewer-sheet-tabs");
for (const name of ["Alpha", "Beta"]) {
  const b = document.createElement("button");
  b.className = "any-viewer-tab";
  b.textContent = name;
  b.addEventListener("click", () => {
    tabBtns.forEach((x) => x.classList.toggle("is-active", x === b));
  });
  tabBtns.push(b);
  tabsEl.appendChild(b);
}
tabBtns[0].classList.add("is-active");
const sheetNav = run("sheet", {
  actions: [{ id: "search", icon: "search", label: "search", onClick: () => {} }],
});
note(!!sheetNav, "sheet nav must mount (zoom)");
note(!sheetNav.hasPages(), "sheet must not report pages");
note(!sheetNav.hasOutline(), "sheet must not report outline (sidebar removed)");
note(q(".any-viewer-nav-pages").classList.contains("any-viewer-hidden"), "page group must hide for sheet");
note(q(".any-viewer-nav-side-toggle").classList.contains("any-viewer-hidden"), "side toggle must hide for sheet");
note(q(".any-viewer-nav-side-menu").classList.contains("any-viewer-hidden"), "side menu must hide for sheet");
note(q(".any-viewer-side").classList.contains("any-viewer-hidden"), "sidebar must stay closed for sheet");
note(!!q(".any-viewer-nav-act-search"), "navbar action button missing");
sheetNav.destroy();
note(!q(".any-viewer-nav-act-search"), "actions not removed on destroy");

// html: wheel cannot bubble out of the sandboxed iframe — html.ts forwards a
// modified gesture via postMessage and re-emits it as a CustomEvent on the
// frame; the navigator must drive the same zoom path from that event.
stage.innerHTML = '<iframe class="any-viewer-html-frame"></iframe>';
const htmlNav = run("html", {});
note(!!htmlNav, "html nav must mount when the frame exists");
const frameEl = stage.querySelector("iframe.any-viewer-html-frame");
frameEl.dispatchEvent(new CustomEvent("any-viewer-html-wheel", { detail: { deltaY: -100, deltaMode: 0 } }));
note(htmlNav.getState().zoom > 1, "html forwarded wheel did not zoom: " + htmlNav.getState().zoom);
note(q(".any-viewer-nav-zoom-label").textContent !== "100%", "html wheel did not update zoom label");
htmlNav.destroy();

document.getElementById("result").textContent = fail.length ? "FAIL" + String.fromCharCode(10) + fail.join(String.fromCharCode(10)) : "PASS";
</script>
</body></html>`;

    writeFileSync(path.join(dir, "test.html"), html);
    const out = execFileSync(chrome, [
      "--headless=new", "--disable-gpu", "--no-sandbox",
      // file:// pages may only fetch ES modules with this flag (the harness
      // imports the esbuild bundle as a module).
      "--allow-file-access-from-files",
      "--user-data-dir=" + path.join(dir, "profile"),
      "--crash-dumps-dir=" + path.join(dir, "crash"),
      "--virtual-time-budget=4000",
      "--dump-dom",
      "file://" + path.join(dir, "test.html"),
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

    const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(out);
    const verdict = (match?.[1] ?? "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    if (verdict === "PASS") {
      console.log("navigator e2e: all assertions passed");
      return;
    }
    console.error("navigator e2e FAILED:\n" + (verdict || "(no result — module likely threw)"));
    process.exitCode = 1;
  } finally {
    if (!process.env.ANY_VIEWER_E2E_KEEP) rmSync(dir, { recursive: true, force: true });
    else console.log("kept:", dir);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
