/**
 * Registry mapping: MessageInfo.type (int) → protobuf message name, per app.
 *
 * Recovered from the running iWork applications ([TSPRegistry sharedRegistry])
 * by obriensp/iWorkFileFormat; JSON sources (trailing-comma cleanup by
 * dunhamsteve/iwork) live in that repo under Persistence/MessageTypes (also
 * mirrored in dunhamsteve/iwork codegen/). Only types this renderer decodes
 * are listed — anything absent resolves to undefined and the payload is
 * skipped, which keeps newer documents readable.
 */

/** Types shared by Pages / Keynote / Numbers. */
export const COMMON_TYPES: Record<number, string> = {
  200: "TSK.DocumentArchive",
  400: "TSS.StyleArchive",
  600: "TSA.DocumentArchive",
  2001: "TSWP.StorageArchive",
  2003: "TSWP.DrawableAttachmentArchive",
  2004: "TSWP.TextualAttachmentArchive",
  2005: "TSWP.StorageArchive", // second StorageArchive id used by newer docs
  2007: "TSWP.TextualAttachmentArchive",
  2009: "TSWP.TextualAttachmentArchive",
  2011: "TSWP.ShapeInfoArchive",
  2021: "TSWP.CharacterStyleArchive",
  2022: "TSWP.ParagraphStyleArchive",
  2043: "TSWP.NumberAttachmentArchive",
  3002: "TSD.DrawableArchive",
  3004: "TSD.ShapeArchive",
  3005: "TSD.ImageArchive",
  3008: "TSD.GroupArchive",
  6000: "TST.TableInfoArchive",
  6001: "TST.TableModelArchive",
  6002: "TST.Tile",
  6003: "TST.TableStyleArchive",
  6004: "TST.CellStyleArchive",
  6005: "TST.TableDataList",
  6006: "TST.HeaderStorageBucket",
  6007: "TST.WPTableInfoArchive",
  6008: "TST.TableStylePresetArchive",
  6201: "TST.TableDataList",
  6218: "TST.RichTextPayloadArchive",
  6247: "TST.TableStyleNetworkArchive",
  2023: "TSWP.ListStyleArchive",
  2024: "TSWP.ColumnStyleArchive",
  2025: "TSWP.ShapeStyleArchive",
  11006: "TSP.PackageMetadata",
};

export type IworkApp = "pages" | "keynote" | "numbers";

/** App-specific ranges (Pages TP.*, Keynote KN.*, Numbers TN.*). */
export const APP_TYPES: Record<IworkApp, Record<number, string>> = {
  pages: {
    7: "TP.PlaceholderArchive",
    10000: "TP.DocumentArchive",
    10010: "TP.FloatingDrawablesArchive",
    10011: "TP.SectionArchive",
    10015: "TP.DrawablesZOrderArchive",
    10143: "TP.PageMasterArchive",
  },
  keynote: {
    1: "KN.DocumentArchive",
    2: "KN.ShowArchive",
    3: "KN.UIStateArchive",
    4: "KN.SlideNodeArchive",
    5: "KN.SlideArchive",
    6: "KN.SlideArchive",
    7: "KN.PlaceholderArchive",
    12: "KN.PlaceholderArchive",
    14: "TSWP.TextualAttachmentArchive",
    15: "KN.NoteArchive",
    19: "KN.ClassicStylesheetRecordArchive",
    22: "KN.SlideNumberAttachmentArchive",
  },
  numbers: {
    1: "TN.DocumentArchive",
    2: "TN.SheetArchive",
  },
};

/** Common table first, app table second (dunhamsteve/iwork lookup order). */
export function lookupTypeName(app: IworkApp, type: number): string | undefined {
  return COMMON_TYPES[type] ?? APP_TYPES[app][type];
}
