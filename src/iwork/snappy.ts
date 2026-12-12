/**
 * Snappy raw-block decoder + iWork IWA stream framing.
 *
 * IWA files store a sequence of snappy-compressed chunks wrapped in a loose
 * framing format (see obriensp/iWorkFileFormat Docs/index.md): each chunk is a
 * 4-byte header — 1 chunk-type byte (always 0x00 = compressed) followed by a
 * 24-bit little-endian payload length — and the payload is one RAW snappy
 * block (no stream identifier, no CRC-32C, unlike the official framing
 * format). Decoded chunks are concatenated.
 *
 * Implemented by hand (no dependency): the raw block format is small and
 * stable — varint uncompressed length, then tag bytes whose low 2 bits select
 * literal / copy1 / copy2 / copy4.
 */

/** Thrown on malformed snappy blocks or IWA framing. */
export class SnappyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnappyError";
  }
}

/** Read one LEB128 varint at `pos`; returns [value, nextPos]. */
export function readUvarint(buf: Uint8Array, pos: number, end: number): [number, number] {
  let result = 0;
  let shift = 0;
  for (;;) {
    if (pos >= end) throw new SnappyError("varint runs past end of buffer");
    const b = buf[pos++];
    // Number math is exact up to 2^53; snappy lengths and iWork identifiers
    // are far below that.
    result += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (shift > 42) throw new SnappyError("varint too long");
  }
  return [result, pos];
}

/** Decode one RAW snappy block (the payload inside an IWA chunk). */
export function snappyDecode(src: Uint8Array, start = 0, end = src.length): Uint8Array {
  let pos = start;
  const [uncompressedLength, afterPreamble] = readUvarint(src, pos, end);
  pos = afterPreamble;
  const out = new Uint8Array(uncompressedLength);
  let outPos = 0;

  while (outPos < uncompressedLength) {
    if (pos >= end) throw new SnappyError("truncated snappy block");
    const tag = src[pos++];
    const type = tag & 0x03;

    if (type === 0) {
      // Literal: length either in the tag (1..60) or in 1-4 extra bytes.
      const lenCode = tag >> 2;
      let literalLength: number;
      if (lenCode < 60) {
        literalLength = lenCode + 1;
      } else {
        const extraBytes = lenCode - 59; // 60..63 → 1..4 bytes
        if (pos + extraBytes > end) throw new SnappyError("literal length bytes truncated");
        let extended = 0;
        for (let i = 0; i < extraBytes; i++) extended |= src[pos + i] << (8 * i);
        pos += extraBytes;
        literalLength = extended + 1;
      }
      if (pos + literalLength > end || outPos + literalLength > uncompressedLength) {
        throw new SnappyError("literal overruns buffer");
      }
      out.set(src.subarray(pos, pos + literalLength), outPos);
      pos += literalLength;
      outPos += literalLength;
      continue;
    }

    // Copy: back-reference into already-decoded output.
    let length: number;
    let offset: number;
    if (type === 1) {
      // 1-byte offset packed into the tag: 3 bits length, 3 high bits = offset>>8.
      length = ((tag >> 2) & 0x07) + 4;
      if (pos >= end) throw new SnappyError("copy1 offset truncated");
      offset = ((tag >> 5) << 8) | src[pos++];
    } else if (type === 2) {
      length = (tag >> 2) + 1;
      if (pos + 2 > end) throw new SnappyError("copy2 offset truncated");
      offset = src[pos] | (src[pos + 1] << 8);
      pos += 2;
    } else {
      length = (tag >> 2) + 1;
      if (pos + 4 > end) throw new SnappyError("copy4 offset truncated");
      offset = (src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16) | (src[pos + 3] << 24)) >>> 0;
      pos += 4;
    }

    if (offset === 0 || offset > outPos) throw new SnappyError("copy offset out of range");
    if (outPos + length > uncompressedLength) throw new SnappyError("copy overruns block length");
    // Byte-at-a-time forward copy: overlapping copies (offset < length) must
    // see their own output — that repetition is the point of the encoding.
    for (let i = 0; i < length; i++) {
      out[outPos] = out[outPos - offset];
      outPos++;
    }
  }

  if (outPos !== uncompressedLength) throw new SnappyError(`decoded ${outPos} bytes, expected ${uncompressedLength}`);
  return out;
}

/** Decode one complete IWA stream: framed snappy chunks, concatenated. */
export function iwaDecompress(data: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let offset = 0;
  const length = data.length;

  while (offset + 4 <= length) {
    const chunkType = data[offset];
    if (chunkType !== 0) throw new SnappyError(`unexpected IWA chunk type ${chunkType} at ${offset}`);
    const chunkLength = data[offset + 1] | (data[offset + 2] << 8) | (data[offset + 3] << 16);
    offset += 4;
    if (offset + chunkLength > length) throw new SnappyError("IWA chunk overruns stream");
    chunks.push(snappyDecode(data, offset, offset + chunkLength));
    total += chunks[chunks.length - 1].length;
    offset += chunkLength;
  }

  const out = new Uint8Array(total);
  let outPos = 0;
  for (const chunk of chunks) {
    out.set(chunk, outPos);
    outPos += chunk.length;
  }
  return out;
}
