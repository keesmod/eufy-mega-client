// ha-eufy-cam#550. The T8010 preview route can deliver a complete baseline
// JPEG with the dimensions of a smaller thumbnail. Check the compressed
// block count before changing the two SOF fields. A genuine small JPEG, a
// partial download or a different JPEG layout must pass through unchanged.
const width = 640;
const height = 360;
const smallFrame = Buffer.from([8, 0, 176, 1, 32, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const interleavedScan = Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);

// Only the observed single-scan 4:2:0 layout. ITU-T T.81, annexes B, C and F.
function checkFrame(jpeg: Buffer): number {
  const invalid = () => {
    throw new Error('Unexpected JPEG layout');
  };
  let offset = 2;
  function segment(marker: number): Buffer {
    if (jpeg.readUInt16BE(offset) !== marker) invalid();
    const length = jpeg.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > jpeg.length) invalid();
    const start = offset + 4;
    offset += 2 + length;
    return jpeg.subarray(start, offset);
  }
  const jfif = segment(0xffe0);
  if (jfif.length !== 14 || jfif.toString('latin1', 0, 5) !== 'JFIF\0') invalid();
  for (const id of [0, 1]) {
    const table = segment(0xffdb);
    if (table.length !== 65 || table[0] !== id || table.includes(0, 1)) invalid();
  }
  const frame = offset + 4;
  if (!segment(0xffc0).equals(smallFrame)) invalid();

  // Canonical Huffman codes with a leading 1 to distinguish code lengths.
  function table(id: number) {
    const data = segment(0xffc4);
    if (data[0] !== id || data.length < 18 || data.length > 273) invalid();
    const codes = new Map<number, number>();
    let code = 1;
    let next = 17;
    for (let bits = 1; bits <= 16; bits++) {
      code *= 2;
      const count = data[bits]!;
      if (code + count >= 2 ** (bits + 1) || next + count > data.length) invalid();
      for (let n = 0; n < count; n++) {
        const value = data[next++]!;
        // Validate every baseline symbol, including ones absent from this scan.
        if (id < 0x10) {
          if (value > 11) invalid();
        } else {
          const bits = value & 15;
          if (bits > 10 || (!bits && value !== 0 && value !== 0xf0)) invalid();
        }
        codes.set(code++, value);
      }
    }
    if (next !== data.length) invalid();
    return codes;
  }
  const dcY = table(0);
  const acY = table(0x10);
  const dcC = table(1);
  const acC = table(0x11);
  if (!segment(0xffda).equals(interleavedScan)) invalid();

  let byte = 0;
  let remaining = 0;
  function bit() {
    if (!remaining) {
      if (offset >= jpeg.length) invalid();
      byte = jpeg[offset++]!;
      if (byte === 0xff && jpeg[offset++] !== 0) invalid();
      remaining = 8;
    }
    return (byte >> --remaining) & 1;
  }
  function symbol(codes: Map<number, number>): number {
    let code = 1;
    for (let i = 0; i < 16; i++) {
      code = 2 * code + bit();
      const value = codes.get(code);
      if (value !== undefined) return value;
    }
    return invalid();
  }
  // Skip coefficient values. No pixel allocation or re-encoding.
  function block(dc: Map<number, number>, ac: Map<number, number>) {
    const size = symbol(dc);
    for (let i = 0; i < size; i++) bit();
    for (let k = 1; k < 64;) {
      const value = symbol(ac);
      if (value === 0) return;
      const bits = value & 15;
      k += (value >> 4) + 1;
      if (k > 64) invalid();
      for (let i = 0; i < bits; i++) bit();
    }
  }
  const units = Math.ceil(width / 16) * Math.ceil(height / 16);
  for (let i = 0; i < units; i++) {
    for (let y = 0; y < 4; y++) block(dcY, acY);
    block(dcC, acC);
    block(dcC, acC);
  }
  while (remaining) if (!bit()) invalid();
  if (offset !== jpeg.length - 2 || jpeg.readUInt16BE(offset) !== 0xffd9) invalid();
  return frame;
}

export function previewThumbnail(jpeg: Buffer): Buffer {
  if (jpeg.length < 4 || jpeg.length > 256_000 || jpeg.readUInt16BE(0) !== 0xffd8) return jpeg;
  let frame: number;
  try {
    frame = checkFrame(jpeg);
  } catch {
    return jpeg;
  }
  const corrected = Buffer.from(jpeg);
  corrected.writeUInt16BE(height, frame + 1);
  corrected.writeUInt16BE(width, frame + 3);
  return corrected;
}
