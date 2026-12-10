// Standalone docx→Markdown bundle (v0.8 D): built by esbuild.config.mjs into
// docx-md.js next to main.js and require()d lazily by src/docx-md-lazy.ts on
// the first conversion. Kept out of main.js so plugin startup pays neither
// mammoth nor turndown (~300KB combined) until a conversion actually runs.
// Same pattern as the exceljs chunk (v0.7 R3).
//
// Browser builds only: mammoth's node entry pulls fs/path shims; the browser
// field entry is the documented frontend API surface.
module.exports = {
  mammoth: require("mammoth/mammoth.browser.js"),
  TurndownService: require("turndown"),
};
