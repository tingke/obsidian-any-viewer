#!/usr/bin/env node
// Selector contract test for the v0.9 navigation adapters.
//
// src/navigator.ts addresses each renderer by the class names its engine emits
// (docx-preview sections, pptx-preview slide wrappers, iWork slide/page nodes).
// Our renderers own their own class names, but docx-preview and pptx-preview
// are dependencies: an upgrade that renames a class would silently turn the
// toolbar into "no pages detected" with no error anywhere. This pins the
// contract at the bundled artefacts (the exact bytes the plugin ships).
import assert from "node:assert";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

/**
 * Dependency contract: docx-preview COMPOSES the class names at runtime
 * (`className = "docx"`, then `${className}-wrapper` and `section.${c}`), so the
 * literal strings are not in the bundle. What must hold is that the base class
 * and the two composition rules survive — that is exactly what yields
 * `.docx-wrapper > section.docx`, the selector the adapter uses.
 */
const CONTRACTS = [
  {
    file: "node_modules/docx-preview/dist/docx-preview.js",
    classes: ['className = "docx"', "-wrapper", "section.${c}"],
    why: "navigator.ts docx adapter: .docx-wrapper > section.docx (composed from these)",
  },
  {
    file: "node_modules/pptx-preview/dist/pptx-preview.es.js",
    classes: ['"pptx-preview-slide-wrapper'],
    why: "navigator.ts pptx adapter: .pptx-preview-slide-wrapper",
  },
];

/** iWork / sheet / text classes are ours — assert against src so a rename
 *  trips here instead of silently killing the toolbar in production. */
const OWN_CLASSES = [
  { file: "src/iwork.ts", classes: ["av-slide", "av-page"], why: "navigator.ts keynote / pages adapters" },
  { file: "src/sheet.ts", classes: ["any-viewer-sheet-content"], why: "navigator.ts sheet adapter" },
  { file: "src/text.ts", classes: ["any-viewer-text"], why: "navigator.ts text adapter" },
];

let failures = 0;
function check(file, classes, why) {
  const abs = path.join(root, file);
  if (!existsSync(abs)) {
    console.warn(`selector contract: ${file} missing — skipped`);
    return;
  }
  const source = readFileSync(abs, "utf8");
  for (const cls of classes) {
    if (!source.includes(cls)) {
      console.error(`selector contract FAILED: "${cls}" not found in ${file}`);
      console.error(`  navigator.ts depends on it — ${why}`);
      failures++;
    }
  }
}

for (const { file, classes, why } of CONTRACTS) check(file, classes, why);
for (const { file, classes, why } of OWN_CLASSES) if (classes.length) check(file, classes, why);

// The adapter table itself must keep listing every paged kind; a dropped
// entry silently downgrades that format to "no toolbar".
const nav = readFileSync(path.join(root, "src/navigator.ts"), "utf8");
for (const kind of ["docx", "pptx", "keynote", "pages", "sheet", "numbers", "text", "html"]) {
  assert.ok(new RegExp(`\\b${kind}:\\s*\\{`).test(nav), `navigator.ts ADAPTERS lost the "${kind}" entry`);
}

if (failures) {
  console.error(`\nselector contract: ${failures} failure(s)`);
  process.exit(1);
}
console.log("selector contract: adapters ↔ engine DOM classes consistent");
