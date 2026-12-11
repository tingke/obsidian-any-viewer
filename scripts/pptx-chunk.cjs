// Standalone pptx-preview bundle (v0.8 体积优化): pptx-preview pulls echarts
// + zrender + lodash (~78% of the pre-split bundle source) — built by
// esbuild.config.mjs into pptx.js next to main.js and require()d lazily by
// src/pptx-lazy.ts on the first pptx render. Same R3 pattern as the exceljs
// chunk.
//
// Bare specifier is safe here: at BUILD time "pptx-preview" resolves from
// node_modules (the output pptx.js lives in the repo root but bare requires
// never resolve there), and at RUNTIME the loader requires the chunk by
// absolute path.
module.exports = require("pptx-preview");
