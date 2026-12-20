import { getIcon, requestUrl, TFile } from "obsidian";
import type { App } from "obsidian";
import type AnyViewerPlugin from "./main";
import type { Dict } from "./i18n";

/**
 * Build a resolver for assets referenced RELATIVELY by an HTML file (R4):
 * `dirname(htmlPath) + href` normalized (posix, no node:path — mobile-safe),
 * looked up in the vault. Returns the CSS text, or null when the vault has no
 * such file (caller falls back to requestUrl on the absolutized URL).
 * requestUrl cannot read `app://` resource URLs reliably — a vault lookup
 * first is what makes "html + sibling style.css" actually style.
 */
export function createVaultAssetReader(plugin: AnyViewerPlugin, htmlPath: string): (rel: string) => Promise<string | null> {
  const dir = htmlPath.slice(0, htmlPath.lastIndexOf("/") + 1);
  return async (rel: string) => {
    try {
      let decoded = rel;
      try {
        decoded = decodeURIComponent(rel);
      } catch {
        /* keep raw */
      }
      // normalize "./x", "a/../b", leading "/" against the html file's folder
      const parts: string[] = [];
      for (const seg of decoded.split("/")) {
        if (!seg || seg === ".") continue;
        if (seg === "..") parts.pop();
        else parts.push(seg);
      }
      if (!parts.length) return null;
      const f = plugin.app.vault.getAbstractFileByPath(dir + parts.join("/"));
      if (!(f instanceof TFile)) return null;
      return await plugin.app.vault.read(f);
    } catch (err) {
      console.warn("[Any Viewer] vault asset lookup failed", rel, String(err));
      return null;
    }
  };
}

/**
 * F2 color-scheme environment broadcast. This is ENVIRONMENT HINTING, never
 * content rewriting: `color-scheme` only tells the browser which palette the
 * document lives in, so the page's OWN `@media (prefers-color-scheme: ...)`
 * rules decide. Pages with hardcoded colors render identically — the choice
 * stays with the author. The property inherits across the sandbox boundary,
 * so setting it on the iframe element is enough; no DOM access needed.
 * Deliberately NOT for docx/sheet/pptx — their colors are file content.
 */
const schemeFrames = new Set<HTMLIFrameElement>();

/** The Obsidian base appearance ("light"/"dark"), following Appearance settings. */
export function currentColorScheme(app: App): "light" | "dark" {
  try {
    return app.isDarkMode() ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** Re-apply the current scheme to every live frame (on Obsidian `css-change`). */
export function syncHtmlColorSchemes(app: App): void {
  const scheme = currentColorScheme(app);
  for (const frame of Array.from(schemeFrames)) {
    if (!frame.isConnected) {
      schemeFrames.delete(frame);
      continue;
    }
    frame.setCssProps({ "--av-html-color-scheme": scheme });
  }
}

/**
 * Renders an HTML file inside a sandboxed iframe built with `srcdoc`.
 *
 * A plain `src` iframe is blocked by Obsidian's preview CSP (`frame-src 'none'`),
 * and external stylesheets referenced by srcdoc are blocked too (the CSP follows
 * the embed into the iframe). So, following the approach proven by
 * mnaoumov/obsidian-embed-html:
 *  1. parse the document, absolutize relative asset URLs against the vault
 *     resource URL, inline every external stylesheet (R4: relative hrefs
 *     resolve through the vault FIRST, then requestUrl);
 *  2. set the processed markup as the iframe's `srcdoc` — sandboxed WITHOUT
 *     allow-same-origin (R2), so the frame can never touch the plugin document;
 *  3. size the frame via postMessage size reports from an injected reporter
 *     script, capped by max height (fixed fallback when scripts are off).
 */
export async function renderHtmlFrame(
  container: HTMLElement,
  data: ArrayBuffer,
  opts: { allowScripts: boolean; height?: number; width?: number; maxHeight?: number; resourceUrl?: string; scrollToId?: string; extractElement?: string; colorScheme?: "light" | "dark"; readVaultAsset?: (rel: string) => Promise<string | null> }
): Promise<void> {
  const text = new TextDecoder().decode(data);
  const parsed = new DOMParser().parseFromString(text, "text/html");

  const baseDir = opts.resourceUrl
    ? opts.resourceUrl.slice(0, opts.resourceUrl.lastIndexOf("/") + 1)
    : undefined;
  const absolute = (u: string): string => {
    if (!baseDir) return u;
    try {
      return new URL(u, baseDir).toString();
    } catch {
      console.warn("[Any Viewer] failed to resolve asset URL", u);
      return u;
    }
  };
  const isExternal = (u: string) => /^(https?:|data:|blob:|app:)/i.test(u);

  // Inline stylesheets BEFORE the absolutize pass (v0.7 R4 hotfix): the pass
  // rewrites `<link href>` into `app://…`, which isExternal() then treats as
  // external — the vault branch never saw a relative path, and requestUrl
  // can't read `app://` either, so sibling stylesheets died bare.
  // R4: relative hrefs resolve against the VAULT first (requestUrl can't read
  // `app://` reliably); external http(s) hrefs keep the requestUrl path.
  const links = Array.from(parsed.querySelectorAll('link[rel="stylesheet"][href]'));
  await Promise.all(
    links.map(async (link) => {
      const href = link.getAttribute("href")!;
      if (!isExternal(href) && opts.readVaultAsset) {
        try {
          const css = await opts.readVaultAsset(href);
          if (css !== null) {
            const style = createEl("style");
            style.textContent = css;
            link.replaceWith(parsed.importNode(style, true));
            return;
          }
        } catch (err) {
          console.warn("[Any Viewer] vault stylesheet inline failed", href, String(err));
          /* fall through to requestUrl */
        }
      }
      try {
        const response = await requestUrl(absolute(href));
        const style = createEl("style");
        style.textContent = response.text;
        link.replaceWith(parsed.importNode(style, true));
      } catch (err) {
        console.warn("[Any Viewer] failed to inline stylesheet", href, String(err));
        /* keep the original link */
      }
    })
  );

  // absolutize relative asset URLs (srcdoc inherits app://obsidian.md as base).
  // Runs AFTER stylesheet inlining so the vault branch above sees raw relative
  // hrefs; remaining links/images/scripts go through the resource URL.
  parsed.querySelectorAll("img[src], script[src], source[src], video[src], audio[src], track[src]").forEach((el) => {
    const s = el.getAttribute("src");
    if (s && !isExternal(s)) el.setAttribute("src", absolute(s));
  });
  parsed.querySelectorAll("link[href]").forEach((el) => {
    const h = el.getAttribute("href");
    if (h && !isExternal(h)) el.setAttribute("href", absolute(h));
  });

  // `#元素id` frag semantics (v0.6 T3.2): keep ONLY the target element in the
  // body — <head> styles survive so the fragment keeps its styling context.
  // Unresolved id → silently render the whole page (consistent fallback).
  if (opts.extractElement) {
    const target = parsed.getElementById(opts.extractElement);
    if (target) {
      const body = parsed.body;
      while (body.firstChild) body.removeChild(body.firstChild);
      body.appendChild(target);
    } else {
      console.warn(`[Any Viewer] html element "#${opts.extractElement}" not found — rendering the whole page`);
    }
  }

  // R2 security: no `allow-same-origin` — `allow-scripts` alone means the
  // frame runs on an opaque origin and can no longer touch the plugin
  // document (the old pair let sandboxed JS strip its own sandbox). Sizing
  // and `#元素id` scrolling therefore cross the boundary via postMessage.
  const sandbox = ["allow-forms", "allow-popups", "allow-modals"];
  if (opts.allowScripts) sandbox.push("allow-scripts");

  const frame = container.createEl("iframe", {
    cls: "any-viewer-html-frame",
    attr: {
      referrerpolicy: "no-referrer",
    },
  });
  frame.setAttribute("sandbox", sandbox.join(" "));
  if (opts.width) frame.style.width = `${opts.width}px`;
  // F2: environment hint — set BEFORE srcdoc so the first paint already uses
  // the right palette. The custom property feeds `color-scheme` in styles.css
  // (setCssProps key must be a CSS variable per the official lint rule; the
  // var indirection keeps the mechanism themable too).
  if (opts.colorScheme) {
    frame.setCssProps({ "--av-html-color-scheme": opts.colorScheme });
    schemeFrames.add(frame);
  }

  // Fixed fallback until the first size report arrives — and permanently when
  // scripts are off (no reporter exists to ask).
  const fallbackHeight = opts.height ?? Math.min(opts.maxHeight ?? 400, 400);
  frame.style.height = `${fallbackHeight}px`;

  // Sandbox-safe sizing reporter: runs inside the frame, reports scrollHeight
  // on load/resize/element growth, and executes scroll commands for the
  // `#元素id` locate semantics. Injected only when scripts are allowed.
  if (opts.allowScripts) {
    const reporter = [
      "(function(){",
      'var send=function(){parent.postMessage({type:"any-viewer-html-size",',
      "height:Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0)},\"*\")};",
      'window.addEventListener("load",send);',
      'document.addEventListener("DOMContentLoaded",send);',
      'window.addEventListener("resize",send);',
      "if(window.ResizeObserver){var ro=new ResizeObserver(send);",
      "ro.observe(document.documentElement);if(document.body)ro.observe(document.body);}",
      'window.addEventListener("message",function(ev){var d=ev.data||{};',
      'if(d.type==="any-viewer-html-scroll"&&d.id){var el=document.getElementById(d.id);',
      'if(el)el.scrollIntoView({block:"start"});}',
      // v0.9 zoom: scale the whole document, then re-measure. CSS `zoom` on
      // the <iframe> ELEMENT would only resize its box — the frame's document
      // is a separate realm (sandboxed, deliberately no same-origin), so the
      // factor has to be applied inside, one message at a time.
      'if(d.type==="any-viewer-html-zoom"&&typeof d.zoom==="number"){',
      'document.documentElement.style.zoom=String(d.zoom);send();}});',
      // v0.9.1 实测: wheel events do NOT bubble out of a cross-origin (sandboxed,
      // opaque origin) iframe — the navigator's wheel listener on the stage never
      // saw Ctrl+wheel over HTML content. Forward the modified gesture instead
      // (plain wheel keeps its native scroll untouched).
      'window.addEventListener("wheel",function(e){',
      'if(!(e.ctrlKey||e.metaKey))return;e.preventDefault();',
      'parent.postMessage({type:"any-viewer-html-wheel",deltaY:e.deltaY,deltaMode:e.deltaMode},"*");',
      '},{passive:false});',
      "send();",
      "})();",
    ].join("");
    const script = createEl("script");
    script.textContent = reporter;
    parsed.body.appendChild(parsed.importNode(script, true));
  }

  // `srcdoc` carries the markup on the element itself, so re-attaching the
  // iframe (e.g. when Obsidian re-renders the note) reloads it cleanly.
  frame.srcdoc = `<!DOCTYPE html>${parsed.documentElement.outerHTML}`;

  // Parent side of the size channel: accept reports only from THIS frame's
  // window — sandboxed frames have opaque origins, so event.origin is "null"
  // and useless for validation.
  const onMessage = (ev: MessageEvent) => {
    if (ev.source !== frame.contentWindow) return;
    const d = ev.data as { type?: string; height?: number; deltaY?: number; deltaMode?: number } | null;
    // v0.9.1: Ctrl/Cmd+wheel inside the sandboxed HTML document is forwarded
    // here (wheel does not bubble across the opaque-origin boundary). Re-emit
    // as a DOM event on the frame so the navigator can drive its zoom path.
    if (d && d.type === "any-viewer-html-wheel") {
      frame.dispatchEvent(new CustomEvent("any-viewer-html-wheel", { detail: { deltaY: d.deltaY, deltaMode: d.deltaMode } }));
      return;
    }
    // an explicit height hint always wins (embed size syntax / tab viewport),
    // matching the pre-postMessage behavior
    if (opts.height) return;
    if (!d || d.type !== "any-viewer-html-size") return;
    const h = Number(d.height);
    if (!Number.isFinite(h) || h <= 0) return;
    const capped = opts.maxHeight ? Math.min(h, opts.maxHeight) : h;
    frame.style.height = `${Math.max(Math.ceil(capped), 120)}px`;
  };
  window.addEventListener("message", onMessage);
  // Same teardown pattern as the old reaper: the stage may be emptied while
  // still connected (source/reading toggles) — poll until the frame is gone.
  const reaper = window.setInterval(() => {
    if (!container.isConnected || !frame.isConnected) {
      window.removeEventListener("message", onMessage);
      window.clearInterval(reaper);
      schemeFrames.delete(frame);
    }
  }, 10_000);

  frame.addEventListener("load", () => {
    // `#元素id` locate semantics cross the sandbox as a command — silent when
    // scripts are off or the id doesn't exist.
    if (opts.allowScripts && opts.scrollToId) {
      frame.contentWindow?.postMessage({ type: "any-viewer-html-scroll", id: opts.scrollToId }, "*");
    }
  });
}

/**
 * Split raw HTML source into (class, text) tokens for cheap, zero-dependency
 * highlighting (v0.6 T3.1 验收反馈). Not a parser — a tokenizer good enough
 * for display: comments, doctype, tag names, attribute names/values, strings.
 */
function tokenizeHtmlSource(text: string): { cls: string | null; text: string }[] {
  const tokens: { cls: string | null; text: string }[] = [];
  const re = /(<!--[\s\S]*?-->)|(<!DOCTYPE[^>]*>)|(<\/?)([a-zA-Z][\w:.-]*)([^>]*?)(\/?>)|([^<]+)|</g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) tokens.push({ cls: null, text: text.slice(last, m.index) });
    if (m[1] !== undefined) {
      tokens.push({ cls: "tok-comment", text: m[1] });
    } else if (m[2] !== undefined) {
      tokens.push({ cls: "tok-doctype", text: m[2] });
    } else if (m[3] !== undefined) {
      tokens.push({ cls: "tok-punct", text: m[3] });
      tokens.push({ cls: "tok-tag", text: m[4] });
      const attrs = m[5];
      const attrRe = /([a-zA-Z_:][-\w:.]*)|(=)|("[^"]*"|'[^']*')|(\s+)|([^\s"'=]+)/g;
      let aLast = 0;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrs))) {
        if (am.index > aLast) tokens.push({ cls: null, text: attrs.slice(aLast, am.index) });
        const cls = am[1] !== undefined ? "tok-attr" : am[2] !== undefined ? "tok-punct" : am[3] !== undefined ? "tok-string" : null;
        tokens.push({ cls, text: am[0] });
        aLast = am.index + am[0].length;
      }
      if (aLast < attrs.length) tokens.push({ cls: null, text: attrs.slice(aLast) });
      tokens.push({ cls: "tok-punct", text: m[6] });
    } else if (m[7] !== undefined) {
      tokens.push({ cls: null, text: m[7] });
    } else {
      tokens.push({ cls: "tok-punct", text: "<" });
    }
    last = re.lastIndex;
  }
  if (last < text.length) tokens.push({ cls: null, text: text.slice(last) });
  return tokens;
}

/**
 * Source view (v0.6 T3.1): left-aligned, syntax-highlighted raw HTML in a
 * scrolling <pre>. Highlighting stops at HIGHLIGHT_LIMIT (spans are per-token);
 * large files cap at MAX_CHARS so a multi-megabyte document can't freeze the
 * pane. buildSpan uses textContent only — the source is never parsed as HTML.
 */
export async function renderHtmlSource(container: HTMLElement, data: ArrayBuffer, opts?: { maxHeight?: number }): Promise<void> {
  const MAX_CHARS = 1_000_000;
  const HIGHLIGHT_LIMIT = 200_000;
  let text = new TextDecoder().decode(data);
  const truncated = text.length > MAX_CHARS;
  if (truncated) text = text.slice(0, MAX_CHARS);
  const box = container.createDiv({ cls: "any-viewer-html-source" });
  if (opts?.maxHeight) box.setCssProps({ maxHeight: `${opts.maxHeight}px` });
  const pre = box.createEl("pre", { cls: "any-viewer-html-source-code" });
  const highlightLength = Math.min(text.length, HIGHLIGHT_LIMIT);
  for (const token of tokenizeHtmlSource(text.slice(0, highlightLength))) {
    const span = pre.createSpan({ cls: token.cls ?? undefined });
    span.setText(token.text);
  }
  if (text.length > highlightLength) pre.createSpan({ text: text.slice(highlightLength) });
  if (truncated) pre.createSpan({ text: "\n\n<!-- … truncated / 已截断 -->" });
}

/**
 * Toggle one embed between reading (iframe) and source view. State lives on
 * the stage element (dataset), so a fresh render always starts in reading
 * mode. Swaps the button icon/label to reflect the mode being switched TO.
 */
export async function toggleHtmlView(
  plugin: AnyViewerPlugin,
  stage: HTMLElement,
  file: TFile,
  btn: HTMLButtonElement,
  T: Dict,
  opts: { allowScripts?: boolean; heightHint?: number; maxHeight?: number; extractElement?: string; colorScheme?: "light" | "dark" }
): Promise<void> {
  const toSource = stage.dataset.htmlSource !== "1";
  stage.dataset.htmlSource = toSource ? "1" : "0";
  const icon = getIcon(toSource ? "book-open" : "code");
  if (icon) btn.replaceChildren(icon);
  btn.setAttribute("aria-label", toSource ? T.viewReading : T.viewSource);
  stage.empty();
  const data = await plugin.app.vault.readBinary(file);
  if (toSource) {
    await renderHtmlSource(stage, data, { maxHeight: opts.maxHeight });
  } else {
    // Keep the embed's `#元素id` frag semantics (extraction) across the toggle —
    // otherwise toggling back to reading mode silently widens to the whole page.
    await renderHtmlFrame(stage, data, {
      allowScripts: opts.allowScripts ?? true,
      height: opts.heightHint,
      maxHeight: opts.maxHeight,
      resourceUrl: plugin.app.vault.getResourcePath(file),
      extractElement: opts.extractElement,
      colorScheme: opts.colorScheme,
      readVaultAsset: createVaultAssetReader(plugin, file.path),
    });
  }
}
