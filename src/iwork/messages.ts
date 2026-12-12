/**
 * iWork protobuf message catalogue.
 *
 * Message definitions reverse-engineered by obriensp/iWorkFileFormat (proto-dump
 * against the iWork binaries); only the subset the preview renderer consumes is
 * modelled here. Unknown FIELDS inside known messages are skipped wire-field by
 * wire-field, unknown message TYPES are skipped at the registry level — both
 * give forward compatibility with newer iWork versions.
 *
 * Field numbers come straight from the .proto sources; keep them in sync when
 * extending the renderer (proto files: github.com/obriensp/iWorkFileFormat,
 * Messages/Proto/*.proto).
 */
import { WireError, WireReader, WT_BYTES, WT_FIXED32, WT_FIXED64, WT_VARINT } from "./wire";

/** Decoded message: registry name + fields by spec key. */
export interface IworkMsg {
  /** Registry message name, e.g. "TSWP.StorageArchive". */
  n: string;
  /** Fields by spec key (camelCase), per the specs below. */
  f: Record<string, unknown>;
  /** Raw payload bytes — lets the model walk unknown fields/records (e.g. the
   *  Keynote show tree whose intermediate archives have no registry names). */
  raw?: Uint8Array;
}

type FieldKind =
  | "u32" | "u64" | "bool" | "f32" | "f64" | "str" | "bytes"
  | "msg" | "ref" | "pu32";

interface FieldSpec {
  k: FieldKind;
  name: string;
  /** Target message name for k = "msg". */
  m?: string;
  /** Repeated field → always an array. */
  r?: boolean;
}

type Spec = Record<number, FieldSpec>;

const f = (name: string, k: FieldKind = "u32", m?: string, r = false): FieldSpec => ({ name, k, m, r });
const rep = (name: string, k: FieldKind = "u32", m?: string): FieldSpec => ({ name, k, m, r: true });

const SPECS: Record<string, Spec> = {
  // ---- TSP: archive container primitives ---------------------------------
  "TSP.ArchiveInfo": {
    1: f("identifier", "u64"),
    2: rep("message_infos", "msg", "TSP.MessageInfo"),
  },
  "TSP.MessageInfo": {
    1: f("type"),
    2: rep("version", "pu32"),
    3: f("length"),
  },
  "TSP.Reference": { 1: f("identifier", "u64") },
  "TSP.Unknown": {},
  "TSP.DataReference": { 1: f("identifier", "u64") },
  "TSP.PackageMetadata": {
    3: rep("components", "msg", "TSP.ComponentInfo"),
    4: rep("datas", "msg", "TSP.DataInfo"),
  },
  "TSP.ComponentInfo": {
    1: f("identifier", "u64"),
    2: f("preferred_locator", "str"),
    3: f("locator", "str"),
  },
  "TSP.DataInfo": {
    1: f("identifier", "u64"),
    2: f("digest", "bytes"),
    3: f("preferred_file_name", "str"),
    4: f("file_name", "str"),
  },
  "TSP.Size": { 1: f("width", "f32"), 2: f("height", "f32") },
  "TSP.Point": { 1: f("x", "f32"), 2: f("y", "f32") },
  "TSP.Color": {
    1: f("model"),
    3: f("r", "f32"),
    4: f("g", "f32"),
    5: f("b", "f32"),
    6: f("a", "f32"),
  },

  // ---- TSK / TSS / TSA: shared document scaffolding ----------------------
  "TSK.DocumentArchive": {},
  "TSS.StyleArchive": { 1: f("name", "str"), 3: f("parent", "ref") },
  "TSA.DocumentArchive": {},

  // ---- TSWP: word-processing (text storage + styles) ---------------------
  "TSWP.StorageArchive": {
    1: f("kind"),
    2: f("style_sheet", "ref"),
    3: rep("text", "str"),
    4: f("has_itext", "bool"),
    5: f("table_para_style", "msg", "TSWP.ObjectAttributeTable"),
    6: f("table_para_data", "msg", "TSWP.ParaDataAttributeTable"),
    7: f("table_list_style", "msg", "TSWP.ObjectAttributeTable"),
    8: f("table_char_style", "msg", "TSWP.ObjectAttributeTable"),
    9: f("table_attachment", "msg", "TSWP.ObjectAttributeTable"),
    10: f("in_document", "bool"),
    11: f("table_smartfield", "msg", "TSWP.ObjectAttributeTable"),
    12: f("table_layout_style", "msg", "TSWP.ObjectAttributeTable"),
    14: f("table_para_starts", "msg", "TSWP.ParaDataAttributeTable"),
    15: f("table_bookmark", "msg", "TSWP.ObjectAttributeTable"),
    16: f("table_footnote", "msg", "TSWP.ObjectAttributeTable"),
    17: f("table_section", "msg", "TSWP.ObjectAttributeTable"),
    19: f("table_language", "msg", "TSWP.StringAttributeTable"),
  },
  "TSWP.ObjectAttributeTable": { 1: rep("entries", "msg", "TSWP.ObjectAttribute") },
  "TSWP.ObjectAttribute": { 1: f("character_index"), 2: f("object", "ref") },
  "TSWP.StringAttributeTable": { 1: rep("entries", "msg", "TSWP.StringAttribute") },
  "TSWP.StringAttribute": { 1: f("character_index"), 2: f("object", "str") },
  "TSWP.ParaDataAttributeTable": { 1: rep("entries", "msg", "TSWP.ParaDataAttribute") },
  "TSWP.ParaDataAttribute": { 1: f("character_index"), 2: f("first"), 3: f("second") },

  "TSWP.ParagraphStyleArchive": {
    1: f("super", "msg", "TSS.StyleArchive"),
    11: f("char_properties", "msg", "TSWP.CharacterStylePropertiesArchive"),
    12: f("para_properties", "msg", "TSWP.ParagraphStylePropertiesArchive"),
  },
  "TSWP.CharacterStyleArchive": {
    1: f("super", "msg", "TSS.StyleArchive"),
    11: f("char_properties", "msg", "TSWP.CharacterStylePropertiesArchive"),
  },
  "TSWP.CharacterStylePropertiesArchive": {
    1: f("bold", "bool"),
    2: f("italic", "bool"),
    3: f("font_size", "f32"),
    5: f("font_name", "str"),
    7: f("font_color", "msg", "TSP.Color"),
    10: f("superscript"),
    11: f("underline"),
    12: f("strikethru"),
    13: f("capitalization"),
  },
  "TSWP.ParagraphStylePropertiesArchive": {
    1: f("alignment"),
    7: f("first_line_indent", "f32"),
    11: f("left_indent", "f32"),
    13: f("line_spacing", "msg", "TSWP.LineSpacingArchive"),
    19: f("right_indent", "f32"),
    20: f("space_after", "f32"),
    21: f("space_before", "f32"),
    27: f("outline_level"),
    14: f("page_break_before", "bool"),
    15: f("borders"),
    18: f("rule_width", "f32"),
    32: f("stroke", "msg", "TSD.StrokeArchive"),
  },
  "TSD.StrokeArchive": {
    1: f("color", "msg", "TSP.Color"),
    2: f("width", "f32"),
  },
  "TSWP.LineSpacingArchive": { 1: f("mode"), 2: f("amount", "f32") },
  "TSWP.DrawableAttachmentArchive": {
    1: f("drawable", "ref"),
    3: f("h_offset", "f32"),
    5: f("v_offset", "f32"),
  },
  "TSWP.TextualAttachmentArchive": { 1: f("string_equivalent", "str"), 2: f("kind") },
  "TSWP.NumberAttachmentArchive": {
    1: f("super", "msg", "TSWP.TextualAttachmentArchive"),
    3: f("string_value", "str"),
  },
  "TSWP.ShapeInfoArchive": {
    1: f("super", "msg", "TSD.ShapeArchive"),
    2: f("containedStorage", "ref"),
  },

  // ---- TSD: drawing (images, shapes, groups) -----------------------------
  "TSD.DrawableArchive": {
    1: f("geometry", "msg", "TSD.GeometryArchive"),
    2: f("parent", "ref"),
  },
  "TSD.ShapeArchive": {
    1: f("super", "msg", "TSD.DrawableArchive"),
    2: f("style", "ref"),
  },
  "TSD.GeometryArchive": {
    1: f("position", "msg", "TSP.Point"),
    2: f("size", "msg", "TSP.Size"),
    4: f("angle", "f32"),
  },
  "TSD.ImageArchive": {
    1: f("super", "msg", "TSD.DrawableArchive"),
    2: f("database_data", "ref"),
    4: f("originalSize", "msg", "TSP.Size"),
    11: f("data", "msg", "TSP.DataReference"),
    12: f("thumbnailData", "msg", "TSP.DataReference"),
    13: f("originalData", "msg", "TSP.DataReference"),
  },
  "TSD.GroupArchive": { 1: f("super", "msg", "TSD.DrawableArchive"), 2: rep("children", "ref") },

  // ---- TP: Pages ----------------------------------------------------------
  "TP.DocumentArchive": {
    15: f("super", "msg", "TSA.DocumentArchive"),
    3: f("floating_drawables", "ref"),
    4: f("body_storage", "ref"),
    5: f("section", "ref"),
    30: f("page_width", "f32"),
    31: f("page_height", "f32"),
    32: f("left_margin", "f32"),
    33: f("right_margin", "f32"),
    34: f("top_margin", "f32"),
    35: f("bottom_margin", "f32"),
  },
  "TP.FloatingDrawablesArchive": { 1: rep("page_groups", "msg", "TP.PageGroup") },
  // Page-level z-order: EVERY drawable the page paints, in paint order. This is
  // what surfaces objects that no text run anchors (Pages keeps loose shapes
  // here instead of in the body's attachment table) — e.g. a decorative box
  // that must appear on a later page than the paragraph flow.
  "TP.DrawablesZOrderArchive": { 1: rep("drawables", "ref") },
  "TP.PageGroup": {
    1: f("page_index"),
    2: rep("background_drawables", "msg", "TP.DrawableEntry"),
    3: rep("foreground_drawables", "msg", "TP.DrawableEntry"),
    4: rep("drawables", "msg", "TP.DrawableEntry"),
  },
  "TP.DrawableEntry": { 1: f("drawable", "ref") },

  // ---- KN: Keynote --------------------------------------------------------
  "KN.DocumentArchive": {
    2: f("show", "ref"),
    3: f("super", "msg", "TSA.DocumentArchive"),
  },
  "KN.ShowArchive": {},
  "KN.SlideStyleArchive": {
    1: f("super", "msg", "TSS.StyleArchive"),
    11: f("slide_properties", "msg", "KN.SlideStylePropertiesArchive"),
  },
  "KN.SlideStylePropertiesArchive": {
    1: f("fill", "msg", "TSD.FillArchive"),
  },
  "TSWP.ShapeStyleArchive": {
    1: f("super", "msg", "TSD.ShapeStyleArchive"),
    10: f("override_count"),
    11: f("text_properties", "msg", "TSWP.ShapeStylePropertiesArchive"),
  },
  "TSWP.ShapeStylePropertiesArchive": {
    6: f("padding", "msg", "TSWP.PaddingArchive"),
    10: f("paragraph_style", "ref"),
  },
  "KN.SlideNodeArchive": {
    1: rep("children", "ref"),
    2: f("slide", "ref"),
  },
  "KN.SlideArchive": {
    1: f("style", "ref"),
    17: f("master", "ref"),
    20: f("slideNumberPlaceholder", "ref"),
    30: f("objectPlaceholder", "ref"),
    5: f("titlePlaceholder", "ref"),
    6: f("bodyPlaceholder", "ref"),
    7: rep("drawables", "ref"),
    10: f("name", "str"),
  },
  "KN.PlaceholderArchive": {
    1: f("super", "msg", "TSWP.ShapeInfoArchive"),
    2: f("kind"),
  },

  // ---- TN: Numbers --------------------------------------------------------
  "TN.DocumentArchive": { 1: rep("sheets", "ref") },
  "TN.SheetArchive": { 1: f("name", "str"), 2: rep("drawable_infos", "ref") },

  // ---- TST: tables --------------------------------------------------------
  "TST.TableInfoArchive": { 1: f("super", "msg", "TSD.DrawableArchive"), 2: f("tableModel", "ref") },
  "TST.WPTableInfoArchive": { 1: f("super", "msg", "TST.TableInfoArchive"), 2: f("storage", "ref") },
  "TST.TableModelArchive": {
    3: f("table_style", "ref"),
    4: f("data_store", "msg", "TST.DataStore"),
    6: f("number_of_rows"),
    7: f("number_of_columns"),
    8: f("table_name", "str"),
    22: f("table_name_enabled", "bool"),
    9: f("number_of_header_rows"),
    10: f("number_of_header_columns"),
    11: f("number_of_footer_rows"),
    14: f("number_of_hidden_rows"),
    15: f("number_of_hidden_columns"),
    16: f("default_row_height", "f64"),
    17: f("default_column_width", "f64"),
    18: f("body_cell_style", "ref"),
    19: f("header_row_style", "ref"),
    20: f("header_column_style", "ref"),
    21: f("footer_row_style", "ref"),
    24: f("body_text_style", "ref"),
    25: f("header_row_text_style", "ref"),
    26: f("header_column_text_style", "ref"),
    27: f("footer_row_text_style", "ref"),
  },
  "TST.DataStore": {
    1: f("rowHeaders", "msg", "TST.HeaderStorage"),
    2: f("columnHeaders", "ref"),
    3: f("tiles", "msg", "TST.TileStorage"),
    4: f("stringTable", "ref"),
    5: f("styleTable", "ref"),
    // Field 11 is a legacy/stub list (usually empty); the table's real format
    // list — the one cell format ids index — lives in field 22.
    11: f("formatTableLegacy", "ref"),
    22: f("formatTable", "ref"),
    13: f("merge_region_map", "ref"),
    17: f("richTextPayloadTable", "ref"),
  },
  "TST.HeaderStorage": {
    1: f("bucketHashFunction", "str"),
    2: rep("buckets", "ref"),
  },
  "TST.HeaderStorageBucket": {
    1: f("bucketHashFunction", "str"),
    2: rep("headers", "msg", "TST.HeaderEntry"),
  },
  "TST.HeaderEntry": {
    1: f("index"),
    2: f("size", "f32"),
    3: f("hidingState"),
    4: f("numberOfCells"),
    5: f("cell_style", "ref"),
    6: f("text_style", "ref"),
  },
  "TST.TileStorage": { 1: rep("tiles", "msg", "TST.TileRef") },
  "TST.TileRef": { 1: f("tileid"), 2: f("tile", "ref") },
  "TST.Tile": { 4: f("numrows"), 5: rep("rowInfos", "msg", "TST.TileRowInfo"), 7: f("last_saved_in_BNC", "bool") },
  "TST.TileRowInfo": {
    1: f("tile_row_index"),
    2: f("cell_count"),
    3: f("cell_storage_buffer_pre_bnc", "bytes"),
    4: f("cell_offsets_pre_bnc", "bytes"),
    5: f("storage_version"),
    6: f("cell_storage_buffer", "bytes"),
    7: f("cell_offsets", "bytes"),
    8: f("has_wide_offsets", "bool"),
  },
  "TST.TableDataList": { 3: rep("entries", "msg", "TST.ListEntry") },
  "TST.ListEntry": {
    1: f("key"),
    3: f("string", "str"),
    4: f("reference", "ref"),
    6: f("format", "msg", "TSK.FormatStructArchive"),
    9: f("richTextPayload", "ref"),
  },
  // Cell value formatting (TSK.FormatStructArchive). Numbers keeps the display
  // format here — percent/currency/decimals — instead of in a separate table.
  "TSK.FormatStructArchive": {
    1: f("format_type"),
    2: f("decimal_places"),
    3: f("currency_code", "str"),
    4: f("negative_style"),
    5: f("show_thousands_separator", "bool"),
    6: f("use_accounting_style", "bool"),
    8: f("base"),
    9: f("base_places"),
    11: f("fraction_accuracy"),
    14: f("date_time_format", "str"),
    18: f("custom_format_string", "str"),
    19: f("scale_factor", "f64"),
  },
  "TST.RichTextPayloadArchive": { 1: f("storage", "ref") },
  "TST.TableStyleNetworkArchive": {
    9: f("table_style", "ref"),
    1: f("body_text_style", "ref"),
    2: f("header_row_text_style", "ref"),
    5: f("body_cell_style", "ref"),
    6: f("header_row_style", "ref"),
    7: f("header_column_style", "ref"),
    8: f("footer_row_style", "ref"),
  },
  "TST.TableStyleArchive": {
    1: f("super", "msg", "TSS.StyleArchive"),
    2: f("network", "ref"),
  },
  "TST.CellStyleArchive": {
    1: f("super", "msg", "TSS.StyleArchive"),
    11: f("cell_properties", "msg", "TST.CellStylePropertiesArchive"),
  },
  "TST.CellStylePropertiesArchive": {
    1: f("cell_fill", "msg", "TSD.FillArchive"),
  },
  "TSD.FillArchive": {
    1: f("color", "msg", "TSP.Color"),
    2: f("gradient", "msg", "TSD.GradientArchive"),
  },
  "TSD.GradientArchive": {
    1: f("type"),
    2: rep("stops", "msg", "TSD.GradientStopArchive"),
    3: f("opacity", "f32"),
    5: f("anglegradient", "msg", "TSD.AngleGradientArchive"),
  },
  "TSD.GradientStopArchive": {
    1: f("color", "msg", "TSP.Color"),
    2: f("fraction", "f32"),
    3: f("inflection", "f32"),
  },
  "TSD.AngleGradientArchive": {
    2: f("gradientangle", "f32"),
  },
  "TSD.ShapeStyleArchive": {
    1: f("super", "msg", "TSS.StyleArchive"),
    11: f("shape_properties", "msg", "TSD.ShapeStylePropertiesArchive"),
  },
  "TSD.ShapeStylePropertiesArchive": {
    1: f("fill", "msg", "TSD.FillArchive"),
    2: f("stroke", "msg", "TSD.StrokeArchive"),
    3: f("opacity", "f32"),
  },
};

export function hasSpec(name: string): boolean {
  return name in SPECS;
}

/** Typed view helpers over decoded fields. */
export function msgField(msg: IworkMsg | null | undefined, key: string): IworkMsg | null {
  const v = msg?.f[key];
  return v && typeof v === "object" ? (v as IworkMsg) : null;
}

export function msgList(msg: IworkMsg | null | undefined, key: string): IworkMsg[] {
  const v = msg?.f[key];
  return Array.isArray(v) ? (v as IworkMsg[]) : [];
}

export function refField(msg: IworkMsg | null | undefined, key: string): number | undefined {
  const v = msg?.f[key];
  return typeof v === "number" ? v : undefined;
}

export function refList(msg: IworkMsg | null | undefined, key: string): number[] {
  const v = msg?.f[key];
  return Array.isArray(v) ? (v as number[]) : [];
}

export function strField(msg: IworkMsg | null | undefined, key: string): string | undefined {
  const v = msg?.f[key];
  return typeof v === "string" ? v : undefined;
}

export function numField(msg: IworkMsg | null | undefined, key: string): number | undefined {
  const v = msg?.f[key];
  return typeof v === "number" ? v : undefined;
}

/** Decode one message of `name` from buf[start, end). */
export function decodeMessage(name: string, buf: Uint8Array, start = 0, end = buf.length): IworkMsg {
  const spec = SPECS[name];
  if (!spec) throw new WireError(`no spec registered for ${name}`);
  const out: Record<string, unknown> = {};
  const rd = new WireReader(buf, end);
  rd.pos = start;
  while (!rd.done) {
    const tag = rd.uvarint();
    const fieldNo = Math.floor(tag / 8);
    const wireType = tag % 8;
    const spec2: FieldSpec | undefined = spec[fieldNo];
    if (!spec2) {
      rd.skip(wireType);
      continue;
    }
    let value: unknown;
    switch (spec2.k) {
      case "u32":
        if (wireType !== WT_VARINT) { rd.skip(wireType); continue; }
        value = rd.uvarint() >>> 0;
        break;
      case "u64":
        if (wireType !== WT_VARINT) { rd.skip(wireType); continue; }
        value = rd.uvarint();
        break;
      case "pu32":
        if (wireType !== WT_BYTES) { rd.skip(wireType); continue; }
        value = packedU32(rd.bytes());
        break;
      case "bool":
        if (wireType !== WT_VARINT) { rd.skip(wireType); continue; }
        value = rd.uvarint() !== 0;
        break;
      case "f32":
        if (wireType !== WT_FIXED32) { rd.skip(wireType); continue; }
        value = rd.f32();
        break;
      case "f64":
        if (wireType !== WT_FIXED64) { rd.skip(wireType); continue; }
        value = rd.f64();
        break;
      case "str":
        if (wireType !== WT_BYTES) { rd.skip(wireType); continue; }
        value = new TextDecoder().decode(rd.bytes());
        break;
      case "bytes":
        if (wireType !== WT_BYTES) { rd.skip(wireType); continue; }
        value = Uint8Array.from(rd.bytes());
        break;
      case "ref":
        if (wireType !== WT_BYTES) { rd.skip(wireType); continue; }
        value = numField(decodeMessage("TSP.Reference", rd.bytes()), "identifier");
        break;
      case "msg":
        if (wireType !== WT_BYTES || !spec2.m || !SPECS[spec2.m]) { rd.skip(wireType); continue; }
        value = decodeMessage(spec2.m, rd.bytes());
        break;
    }
    if (spec2.r) {
      if (!Array.isArray(out[spec2.name])) out[spec2.name] = [];
      (out[spec2.name] as unknown[]).push(value);
    } else {
      out[spec2.name] = value;
    }
  }
  return { n: name, f: out };
}

function packedU32(bytes: Uint8Array): number[] {
  const rd = new WireReader(bytes, bytes.length);
  const values: number[] = [];
  while (!rd.done) values.push(rd.uvarint() >>> 0);
  return values;
}
