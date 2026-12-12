/**
 * iWork package loader: .pages / .key / .numbers bytes → object graph.
 *
 * Modern iWork files are a zip of the document bundle; the bundle's Index.zip
 * (which Apple writes STORE-ONLY — no deflate) holds the serialized
 * components as .iwa files, each a snappy-framed stream of protobuf objects
 * (see src/iwork/snappy.ts). Every object gets an identifier and messages
 * cross-reference each other through TSP.Reference identifiers, so the whole
 * document is one flat map — exactly the "Index" structure obriensp's
 * inspector and dunhamsteve's index package build.
 */
import * as JSZip from "jszip";
import { decodeMessage, type IworkMsg } from "./messages";
import { iwaDecompress } from "./snappy";
import { lookupTypeName, type IworkApp } from "./typetables";
import { WireReader } from "./wire";

export type { IworkApp };

/** Typed failure so renderers can show a human message instead of a stack. */
export class IworkError extends Error {
  constructor(readonly code: "encrypted" | "legacy" | "format", message: string) {
    super(message);
    this.name = "IworkError";
  }
}

export interface IworkPackage {
  app: IworkApp;
  /** identifier → decoded message (skip-unknown policy, see messages.ts). */
  records: Map<number, IworkMsg>;
  /** TSP.DataInfo entries from PackageMetadata (media file names by id). */
  datas: IworkMsg[];
  /** Component locators from PackageMetadata (Keynote slide ordering). */
  components: IworkMsg[];
  /** Read a file from the outer package, e.g. "Data/foo.jpg" (case-insensitive). */
  readEntry(name: string): Promise<Uint8Array | null>;
}

/** Resolve a TSP.Reference field value to its record. */
export function deref(pkg: IworkPackage, ref: unknown): IworkMsg | null {
  if (typeof ref !== "number") return null;
  return pkg.records.get(ref) ?? null;
}

export async function openIwork(data: ArrayBuffer, app: IworkApp): Promise<IworkPackage> {
  let outer: JSZip;
  try {
    outer = await JSZip.loadAsync(data);
  } catch {
    throw new IworkError("format", "not a zip container");
  }
  const names = Object.keys(outer.files).filter((n) => !outer.files[n].dir);

  // Password-protected bundles carry verifier files at the bundle root
  // (match the BASE name — Keynote 2018 nests the whole bundle in a folder).
  const lowered = names.map((n) => n.toLowerCase());
  if (lowered.some((n) => n.endsWith(".iwpv2") || n.endsWith(".iwph"))) {
    throw new IworkError("encrypted", "encrypted iWork document");
  }
  // Legacy iWork '08/'09 documents: plain XML at the bundle root.
  if (lowered.some((n) => n.endsWith("index.xml"))) {
    throw new IworkError("legacy", "legacy iWork '09 document");
  }

  // Component archive: an inner Index.zip — at the bundle root OR nested in a
  // subfolder (Keynote 2018 packages `Presentation.key/Index.zip`) — or the
  // outer file itself when the .iwa entries sit at top level (iWork 5.x).
  let componentZip: JSZip = outer;
  let entryPrefix = ""; // "Data/foo.png" resolves through this prefix
  const indexZipName = names.find((n) => n.toLowerCase().endsWith("index.zip"));
  if (indexZipName) {
    entryPrefix = indexZipName.slice(0, indexZipName.length - "Index.zip".length);
    const bytes = await outer.files[indexZipName].async("uint8array");
    try {
      componentZip = await JSZip.loadAsync(bytes);
    } catch {
      throw new IworkError("format", "Index.zip unreadable");
    }
  }
  const iwaNames = Object.keys(componentZip.files)
    .filter((n) => /^index\/.*\.iwa$/i.test(n) && !componentZip.files[n].dir)
    .sort();
  if (!iwaNames.length) {
    throw new IworkError("format", "no Index/*.iwa components found");
  }

  const records = new Map<number, IworkMsg>();
  for (const name of iwaNames) {
    const raw = await componentZip.files[name].async("uint8array");
    let stream: Uint8Array;
    try {
      stream = iwaDecompress(raw);
    } catch {
      // One unreadable component must not kill the whole document; its
      // objects (often command history / undo state) are non-essential.
      continue;
    }
    parseIwaStream(app, stream, records);
  }

  const metadata = [...records.values()].find((m) => m.n === "TSP.PackageMetadata") ?? null;
  const datas = metadata && Array.isArray(metadata.f.datas) ? (metadata.f.datas as IworkMsg[]) : [];
  const components =
    metadata && Array.isArray(metadata.f.components) ? (metadata.f.components as IworkMsg[]) : [];

  return {
    app,
    records,
    datas,
    components,
    readEntry: (name: string) => readEntry(outer, entryPrefix + name),
  };
}

/**
 * Parse one decompressed .iwa stream: a sequence of
 * `varint archiveInfoLength | ArchiveInfo | payload…` objects.
 */
function parseIwaStream(app: IworkApp, stream: Uint8Array, records: Map<number, IworkMsg>): void {
  const rd = new WireReader(stream, stream.length);
  while (!rd.done) {
    const infoLength = rd.uvarint();
    if (rd.pos + infoLength > stream.length) break;
    let info: IworkMsg;
    try {
      info = decodeMessage("TSP.ArchiveInfo", stream, rd.pos, rd.pos + infoLength);
    } catch {
      break; // corrupt object header — stop parsing this stream
    }
    rd.pos += infoLength;

    const identifier = typeof info.f.identifier === "number" ? info.f.identifier : undefined;
    const infos = Array.isArray(info.f.message_infos) ? (info.f.message_infos as IworkMsg[]) : [];
    for (const mi of infos) {
      const type = typeof mi.f.type === "number" ? mi.f.type : undefined;
      const length = typeof mi.f.length === "number" ? mi.f.length : undefined;
      if (type === undefined || length === undefined) continue;
      if (rd.pos + length > stream.length) break;
      // Unknown types still get a record entry (raw bytes only) — the model
      // layer's generic reference walks traverse them (Keynote show tree).
      const typeName = lookupTypeName(app, type) ?? "?type" + type;
      if (identifier !== undefined && !records.has(identifier)) {
        try {
          const msg = decodeMessage(typeName, stream, rd.pos, rd.pos + length);
          msg.raw = stream.subarray(rd.pos, rd.pos + length);
          records.set(identifier, msg);
        } catch {
          // Skip undecodable payloads; the rest of the document stays usable.
        }
      }
      rd.pos += length;
    }
  }
}

/** Case-insensitive entry lookup in the outer package zip. */
async function readEntry(outer: JSZip, name: string): Promise<Uint8Array | null> {
  const wanted = name.toLowerCase();
  const match = Object.keys(outer.files).find(
    (n) => n.toLowerCase() === wanted && !outer.files[n].dir,
  );
  if (!match) return null;
  return await outer.files[match].async("uint8array");
}
