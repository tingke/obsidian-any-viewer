declare module "pptx-preview" {
  export interface PptxViewer {
    /** Resolves once every slide has been rendered into the DOM. */
    preview(data: ArrayBuffer): Promise<unknown>;
  }
  export interface PptxInitOptions {
    width?: number;
    height?: number;
  }
  export function init(el: HTMLElement, opts?: PptxInitOptions): PptxViewer;
}

/** mammoth ships types only for the node entry; the browser bundle (what our
 *  lazy chunk requires) reuses them via re-declaration. */
declare module "mammoth/mammoth.browser" {
  import type mammoth from "mammoth";
  const mammothBrowser: typeof mammoth;
  export = mammothBrowser;
}

