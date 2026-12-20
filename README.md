# Obsidian Any Viewer

[![Release](https://img.shields.io/github/v/release/tingke/obsidian-any-viewer?include_prereleases)](https://github.com/tingke/obsidian-any-viewer/releases)
[![Build & Release](https://github.com/tingke/obsidian-any-viewer/actions/workflows/release.yml/badge.svg)](https://github.com/tingke/obsidian-any-viewer/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**English** | [中文](README.zh.md)

An Obsidian plugin to **insert and preview any file type** inside your notes — Word, Excel, PowerPoint, HTML, CSV and more. Unsupported formats get a neat file card that opens with the system default app. **Macro-enabled .xlsm workbooks open right here — no security warning, no hand-off to a system app.**

> Package name `obsidian-any-viewer`, plugin ID `any-viewer`.

### Syntax cheat sheet

```md
![[report.xlsx|400]]            ← width 400px (xH height-only / WxH both; or CSS |width:50%)
![[deck.pptx#page=3~10]]        ← only slides 3–10
![[book.xlsx#Sheet2!A1:D10]]    ← worksheet + cell range
![[report.docx#Conclusion]]     ← from that heading to the end
![[page.html#hero]]             ← render/scroll to that element
![[notes.txt#5:20]]             ← line range
[[deck.pptx#page=3]]            ← deep link: opens a tab and locates it
```

Full tables below under "Embeds & sizing" and "Display syntax (fragments)". Since 0.9 every tab ships PDF-reader-style navigation — **a thumbnail/outline sidebar (drag-resizable), page jump, Ctrl+wheel zoom, fullscreen and copy-page-link**.

## ✨ What's new in v0.6

<details>
<summary>v0.6 highlights (click to expand)</summary>

- **docx outline panel**: an H1–H9 outline tree (with page numbers) beside docx tabs — click to jump to a section
- **In-document search**: `Ctrl/Cmd+F` inside tabs opens a native-style search bar with highlighting, match count and jump navigation (huge documents cap at the first 2000 matches with a notice); rebindable under Settings → Hotkeys
- **Reading position memory**: tabs remember where you left off (and which worksheet you were on) and restore it on reopen. Fragment locate always wins; embeds never participate
- **HTML source mode**: flip any HTML view between rendered and syntax-highlighted source
- **Single-element extraction**: `![[page.html#hero]]` renders just that element instead of the whole page
- **Edge-to-edge tabs**: tab content fills the pane — no card border
- **Appearance tweaks**: with [Style Settings](https://github.com/mgmeyers/obsidian-style-settings) installed, fine-tune density, file icon colors and shapes (zero visual change without it)

</details>

![Outline panel](https://raw.githubusercontent.com/tingke/obsidian-any-viewer/main/promo/assets/demo-outline.gif)

## ✨ What's new in v0.8

- **Plain text (.txt)**: embeds + tabs, GBK decode fallback, theme-following monospace rendering, and a new `#5:20` line-range fragment
- **Deep links**: `[[report.docx#Conclusion]]`, `[[deck.pptx#page=3]]`, `[[notes.txt#5:20]]` … open a tab and jump to the position
- **Apple iWork**: `.pages` / `.key` / `.numbers` preview — pure-JS IWA/protobuf parsing, no WASM
- **docx → Markdown**: copy to clipboard or export as `.md` with images as files (mammoth + turndown, loaded lazily)
- **HTML gap-closing**: `.shtml`/`.xht`/`.xhtml` support; iframes now receive a `color-scheme` hint so pages using `prefers-color-scheme` follow your Obsidian theme (hardcoded pages untouched)
- **Mobile**: real mobile support pass — on-device rendering for docx/pptx/html/txt, a working "open with system app" path, and documented behavior for every format

## Supported file types

### Inline embeds + tab view

| Format | Rendering |
|---|---|
| `.docx` | High-fidelity rendering (styles, page breaks, headers/footers) via [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) |
| `.xlsx` `.xlsm` | **Real cell styling**: fills (incl. theme colors & tint), fonts, borders, alignment, merged cells, column widths, row heights, number formats via [exceljs](https://github.com/exceljs/exceljs) (loaded on demand on desktop; mobile falls back to unstyled tables) |
| `.xls` `.csv` `.tsv` | Table rendering with sheet tabs via [SheetJS](https://sheetjs.com/) |
| `.pptx` | Slide rendering (great for image-based decks) via [pptx-preview](https://www.npmjs.com/package/pptx-preview) (loaded on demand on desktop; not supported on mobile) |
| `.pages` `.key` `.keynote` `.numbers` | Apple iWork: Pages body text (headings, bold/italic, indent/spacing, inline images & tables), Keynote slides, Numbers workbooks with sheet tabs (like .xlsx) and tables keeping the document's own fills, fonts, column widths and merged band rows — pure-JS parsing of the IWA/protobuf format (no WASM), iWork '13+ files; legacy '08/'09 and password-protected files are detected and skipped. **Off by default** — enable in settings to avoid claiming extensions other iWork plugins may own |
| `.html` `.htm` `.shtml` `.xht` `.xhtml` | Sandboxed iframe (srcdoc with sibling stylesheets inlined; script execution configurable). The iframe gets a `color-scheme` hint following your Obsidian base color — pages that opt in with `prefers-color-scheme` adapt, hardcoded pages stay untouched |
| `.txt` | Monospace text with wrapping; GBK-encoded files decode correctly (UTF-8 first, GBK fallback) |

![Mixed embeds](https://raw.githubusercontent.com/tingke/obsidian-any-viewer/main/promo/assets/static-mixed-embeds.png)

### File card fallback

Any other type Obsidian doesn't natively render (`.zip`, `.exe`, `.psd`, `.sketch`, …) becomes a file card: type icon + filename + size.

- Click → open with the system default app
- Shift+click → reveal in the system file manager (desktop only)

### Left untouched

Images, audio, video, PDF, Markdown and Canvas are rendered by Obsidian itself.

## Usage

### Easy insertion (any type)

- **Command palette** → `Any Viewer: 插入本地文件（任意类型）`, or click the **paperclip** ribbon icon
- **Paste** a copied file with `Ctrl/Cmd+V`, or **drag & drop** it into the editor
- Files are stored in the vault (location configurable) and an `![[file]]` embed is inserted at the cursor; name conflicts are auto-numbered

### Embeds & sizing

Write `![[filename.ext]]` in a note to preview it inline:

| Syntax | Effect |
|---|---|
| `![[report.xlsx]]` | Default size (full width, default height from settings) |
| `![[report.xlsx\|300]]` | Card sized to 300px wide; content keeps natural size and scrolls inside |
| `![[doc.docx\|x400]]` | Height only: 400px tall |
| `![[doc.docx\|300x400]]` | 300px wide + 400px tall |
| `![[report.xlsx\|width:50%]]` | CSS declaration sizes (v0.9.1): `width / min-width / max-width / height / min-height / max-height`, semicolon-separated; numeric syntax always wins (`\|300\|width:50%` applies 300) |

### Display syntax (fragments)

Pick which part of the file to show — combines freely with the sizing syntax
(fragment before the `\|`, size after):

| Syntax | Effect |
|---|---|
| `![[deck.pptx#page=3]]` | Only slide 3 (single page ≡ `3~3`) |
| `![[deck.pptx#page=3~10]]` | Slides 3–10, stacked (`3~` = to the last slide) |
| `![[talk.key#page=2~5]]` | Keynote slides 2–5 (same page grammar as pptx) |
| `![[账目.numbers#Sheet 2]]` | Start on the named sheet (sheet tab bar hidden in the embed) |
| `![[账目.numbers#Sheet 2!B2:C6]]` | Named sheet + cell range (same range forms as xlsx) |
| `![[doc.docx#page=2]]` | Only page 2 (same range forms as pptx) |
| `![[doc.docx#Conclusion]]` | From the page containing that heading to the end of the document (falls back to the whole file if no heading matches) |
| `![[book.xlsx#Sheet2]]` | Start on the named worksheet (tab bar stays) |
| `![[book.xlsx#A1:D10]]` | Only that cell range |
| `![[book.xlsx#Sheet2!A1:D10]]` | Named worksheet + range |
| `![[book.xlsx#5:20]]` | Only rows 5–20 |
| `![[page.html#header]]` | Renders **only that element** (v0.6: single-element extraction) |
| `![[notes.txt#5:20]]` | Only lines 5–20 (v0.8) |

![Element extraction](https://raw.githubusercontent.com/tingke/obsidian-any-viewer/main/promo/assets/static-element-extract.png)

Range rules: `-` works like `~`; reversed ranges normalize automatically
(`8~3` → `3~8`); the end clamps to the last page; an out-of-bounds start or an
unresolved heading falls back to the whole file. The embed header shows a badge
("Pages 3–10", "Heading …"). **Fragments scope the inline embed only** (a
worksheet/range fragment hides the sheet tab bar) — **opening the file in a tab
shows the whole document and auto-scrolls to the fragment position** (like
Obsidian's native PDF embeds). Note that `#element-id` means different things
per channel: embeds extract the element, tabs render the full page and scroll.

Embeds have a header bar: **click the filename** or **double-click the content**
to open the file in a tab; header buttons open a tab or the system app (HTML
embeds additionally get a reading/source toggle).

### Deep links

Fragments also work in plain `[[wikilinks]]` (v0.8): clicking
`[[report.docx#Conclusion]]`, `[[book.xlsx#Sheet2!A1:C8]]`, `[[deck.pptx#page=3]]`,
`[[page.html#hero]]`, `[[talk.key#page=2]]` or `[[notes.txt#5:20]]` opens the file in a tab and
**jumps to that position** — the same locate semantics as an embed's
"open in tab". Links to formats Any Viewer doesn't handle, and fragments that
don't parse, keep Obsidian's native behavior (zero interference with other
plugins). Works when "Detect all file extensions" is off, too.

### Tab view

Clicking supported files (`.docx/.xlsx/.xls/.csv/.tsv/.pptx/.html/.htm/.../.txt/.pages/.key/.numbers`) in the explorer opens them in a full-height preview pane — **edge-to-edge, no card border**. 0.9 turns the tab into a PDF-reader-grade reading surface: top navigation bar, thumbnail/outline sidebar (drag-resizable), continuous zoom and copy-page-link:

![Tab fill](https://raw.githubusercontent.com/tingke/obsidian-any-viewer/main/promo/assets/static-tab-fill.png)

- **Navigation toolbar** (v0.9, laid out like PDF readers): **thumbnails AND outline merged into one sidebar** (switch views from the toolbar dropdown, drag to resize, a reflowing thumbnail wall, outline auto-follows your reading position; not on spreadsheet tabs — their sheet list already lives in the tab bar), **page jump** (a plain editable "N / M" field + prev/next, synced while scrolling), **zoom** (in / out buttons plus a dropdown with checkmarked fit-width / fit-height that stays locked across pane resizes, actual size — page-level CSS zoom so text stays crisp), **fullscreen**, and **copy page link** (builds a `[[file#page=N]]` deep link); search, reload, open-with-system-app and copy-as-markdown live on the navbar's right side
- **Reader shortcuts**: `←` / `→` (or PageUp/PageDown) page through, `Home` / `End` jump to the first/last page, `+` / `-` zoom, `0` resets to 100%, `F` toggles fullscreen — never intercepted while typing in an input or the search bar
- **docx outline panel**: H1–H9 tree on the left, click to jump, collapsible
- **In-document search**: `Ctrl/Cmd+F` (rebindable in Settings → Hotkeys) opens the search bar; `Enter` / `Shift+Enter` to jump between matches, `Esc` to close; supported for docx / xlsx / pptx / txt / pages / keynote / numbers
- **Reading position memory**: close and reopen — the view scrolls back to where you left off (xlsx also restores the last active worksheet; v0.9 also restores the zoom level)
- **docx → Markdown** (v0.8): copy the converted Markdown to your clipboard (pane action) or export it as a `.md` file next to the docx with images landed as separate files (command palette). Headings, lists, tables (GFM) and bold survive the conversion

![In-document search](https://raw.githubusercontent.com/tingke/obsidian-any-viewer/main/promo/assets/demo-search.gif)

### HTML source mode

Both HTML embeds (header button) and HTML tabs (pane action bar) offer a reading/source toggle: source mode shows the raw HTML with syntax highlighting (oversized files are truncated). `#element-id` fragment locating only applies in reading mode.

![Source mode](https://raw.githubusercontent.com/tingke/obsidian-any-viewer/main/promo/assets/demo-html-source.gif)

### Appearance tweaks (Style Settings)

With [Style Settings](https://github.com/mgmeyers/obsidian-style-settings) installed, its panel gains an **Any Viewer** group:

- **Density & sizes**: header height, toolbar buttons, content padding, table cell padding, table font size, scrollbar width, selection/hover tint strength
- **File icon colors**: Word / Excel / PowerPoint / HTML (off by default — icons follow the host theme palette)
- **Shapes**: compact mode, tighter/larger/square corners, flat embeds, no table stripes

Every option defaults to the plugin's built-in value — **without Style Settings, or with everything untouched, the visuals are exactly as they've always been**.

![Style Settings](https://raw.githubusercontent.com/tingke/obsidian-any-viewer/main/promo/assets/demo-style-settings.gif)

### Coexisting with other plugins

- Extensions claimed by other plugins are skipped automatically (with a notice); inline embeds keep working
- Turning a format **off** in settings makes this plugin completely hands-off that type (view registration *and* embeds — restart required), leaving it to plugins like styled-ms-office-viewer or CodeSpace

## Mobile

Any Viewer runs on Obsidian mobile ( phones & tablets ):

- **docx / pptx / html / txt / pages / key / numbers** embeds and tabs render fully on-device; **xlsx** falls back to unstyled SheetJS tables (the styled renderer needs a desktop filesystem)
- **Insert** works: paste, drag & drop (where supported) and the paperclip command
- **"Open with system app"** hands the file to the OS open handler on mobile too (falls back to a notice on very old app versions); "reveal in file manager" stays desktop-only
- Deep links work the same as on desktop
- docx → Markdown conversion is desktop-only for now (the conversion library ships as a lazily-loaded module that mobile cannot require)

Touch scrolling, soft keyboards and narrow panes are handled; if you hit a
mobile-specific glitch, please open an issue with your device and app version.

## Installation

### Manual

1. Download `main.js`, `styles.css`, `manifest.json` from the [latest release](https://github.com/tingke/obsidian-any-viewer/releases)
2. Put them in `<your vault>/.obsidian/plugins/any-viewer/`
3. Restart Obsidian → Settings → Community plugins → enable **Any Viewer**

### BRAT

BRAT → Add Plugin → paste this repository's Git URL.

## Privacy, cost & network access

- **Free, no paywall**: Any Viewer is MIT-licensed freeware — no paid features, no ads, no license keys, no upsells. Nothing here requires payment, now or later.
- **No network access**: files are parsed and rendered entirely on your device. The plugin itself makes **zero network requests** — no telemetry, no analytics, no AI calls; your documents never leave your vault.
- **One caveat**: HTML embeds render local `.html` files inside a sandboxed iframe. If such a file itself references external URLs (CDN fonts / scripts / images), those assets are loaded by the embedded page — governed by Obsidian's CSP and the "Allow scripts in HTML" setting (on by default, can be turned off).

## Building from source

```bash
npm install
npm run build     # produces main.js
npm test          # fragment parser + Style Settings consistency checks
```

The demo GIFs in this README are generated by `promo/make_demo_gifs.py` (`python3 promo/make_demo_gifs.py`) — regenerate after visual changes.

## Known limitations

- Legacy binary formats (`.doc`, `.ppt`) can't be previewed inline (file card instead); they still open with the system app
- In HTML embeds, external `<script src>` may be blocked by Obsidian's CSP; inline scripts run fine
- "Reveal in file manager" is desktop-only (open-with-system-app works on mobile too)
- `.pptx` preview is static — animations and media don't play
- In-document search covers docx / xlsx / pptx / txt tabs only (HTML body lives inside an iframe; embeds have no search bar)
- In-document search covers docx / xlsx / pptx / txt / pages / keynote / numbers tabs (HTML body lives inside an iframe; embeds have no search bar)
- iWork preview is semantic HTML (fidelity tradeoff by design): Pages paginates on section breaks and explicit page breaks (pages flow by content height, so a page may break slightly earlier than the native layout); floating objects are positioned on their page, headers/footers/footnotes/comments are not rendered; legacy iWork '08/'09 and password-protected files are detected with a friendly error
- Reading position memory applies to the tab channel only; fragment locating always wins over memory restore
- The docx outline relies on standard built-in heading styles (canonical style ids written by Word); generators using non-standard style ids silently show no outline
- `.log` files and single-line txt fragments (`#12`) are intentionally out of scope
- docx → Markdown conversion needs the desktop app (lazy chunk); pptx/xlsx conversion is not offered
- Compared to WASM-based viewers (e.g. styled-ms-office-viewer), docx/pptx fidelity is lower; both can coexist — tabs for them, inline embeds for Any Viewer

## Acknowledgements

- Rendering: [docx-preview](https://github.com/VolodymyrBaydalka/docxjs), [exceljs](https://github.com/exceljs/exceljs), [SheetJS](https://sheetjs.com/), [pptx-preview](https://www.npmjs.com/package/pptx-preview)
- docx → Markdown: [mammoth](https://github.com/mwilliamson/mammoth.js) + [turndown](https://github.com/domchristie/turndown)
- HTML sandbox approach adapted from [mnaoumov/obsidian-embed-html](https://github.com/mnaoumov/obsidian-embed-html)
- iWork format research builds on [obriensp/iWorkFileFormat](https://github.com/obriensp/iWorkFileFormat) (format docs, protobuf dumps, type tables) and [dunhamsteve/iwork](https://github.com/dunhamsteve/iwork) (index/render approach); table cell storage cross-checked against [masaccio/numbers-parser](https://github.com/masaccio/numbers-parser)
- Research phase referenced [obsidian-file-link](https://github.com/marcjulianschwarz/obsidian-file-link), [Styled MS Office Viewer](https://github.com/zoroaster1x/Styled-MS-Office-Viewer-for-Obsidian) and other community plugins

## License

[MIT](LICENSE)
