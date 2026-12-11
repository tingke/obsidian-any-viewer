/**
 * Minimal protobuf WIRE-FORMAT reader (no protobuf library).
 *
 * Only what the iWork archives need: varint / fixed32 / fixed64 /
 * length-delimited fields. Group wire types (3/4) are legacy and rejected.
 * Unknown fields are skipped field-by-field by the caller via `skip()`, which
 * is what gives us forward compatibility with newer Pages/Keynote/Numbers
 * versions that add message types and fields we don't know.
 */

export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WireError";
  }
}

export const WT_VARINT = 0;
export const WT_FIXED64 = 1;
export const WT_BYTES = 2;
export const WT_FIXED32 = 5;

export class WireReader {
  pos: number;
  constructor(private readonly buf: Uint8Array, private readonly end: number) {
    this.pos = 0;
  }

  get done(): boolean {
    return this.pos >= this.end;
  }

  /** One LEB128 varint, exact while <= 2^53. */
  uvarint(): number {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (this.pos >= this.end) throw new WireError("varint past end");
      const b = this.buf[this.pos++];
      result += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
      if (shift > 49) throw new WireError("varint too long");
    }
    return result;
  }

  private fixed(n: number): number {
    if (this.pos + n > this.end) throw new WireError("fixed field past end");
    const p = this.pos;
    this.pos += n;
    return p;
  }

  /** Raw little-endian 32-bit value. */
  u32(): number {
    const p = this.fixed(4);
    return (this.buf[p] | (this.buf[p + 1] << 8) | (this.buf[p + 2] << 16) | (this.buf[p + 3] << 24)) >>> 0;
  }

  /** Raw little-endian 64-bit value (exact while <= 2^53). */
  u64(): number {
    const p = this.fixed(8);
    const lo = (this.buf[p] | (this.buf[p + 1] << 8) | (this.buf[p + 2] << 16) | (this.buf[p + 3] << 24)) >>> 0;
    const hi = (this.buf[p + 4] | (this.buf[p + 5] << 8) | (this.buf[p + 6] << 16) | (this.buf[p + 7] << 24)) >>> 0;
    return lo + hi * 2 ** 32;
  }

  f32(): number {
    const p = this.fixed(4);
    return new DataView(this.buf.buffer, this.buf.byteOffset + p, 4).getFloat32(0, true);
  }

  f64(): number {
    const p = this.fixed(8);
    return new DataView(this.buf.buffer, this.buf.byteOffset + p, 8).getFloat64(0, true);
  }

  /** Length-delimited payload as a subarray view (no copy). */
  bytes(): Uint8Array {
    const len = this.uvarint();
    if (this.pos + len > this.end) throw new WireError("bytes field overruns message");
    const view = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return view;
  }

  /** Consume a field of the given wire type without decoding it. */
  skip(wireType: number): void {
    switch (wireType) {
      case WT_VARINT:
        this.uvarint();
        break;
      case WT_FIXED64:
        this.fixed(8);
        break;
      case WT_BYTES:
        this.bytes();
        break;
      case WT_FIXED32:
        this.fixed(4);
        break;
      default:
        throw new WireError(`unsupported wire type ${wireType}`);
    }
  }
}
