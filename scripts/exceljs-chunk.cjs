// Standalone exceljs bundle (v0.7 R3): built by esbuild.config.mjs into
// exceljs.js next to main.js and require()d lazily by src/exceljs-lazy.ts on
// first sheet render. Kept out of main.js so plugin startup doesn't pay for
// ~1MB of exceljs when no spreadsheet was opened.
//
// Pin the exact dist file: resolving bare "exceljs" goes through the browser
// field, which esbuild resolves ambiguously — a cwd exceljs.js (our own
// previous output) shadows the library and the chunk would bundle itself.
module.exports = require("exceljs/dist/exceljs.min.js");
