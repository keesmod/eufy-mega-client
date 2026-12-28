// Synthetic 4:2:0 JPEG. A gray 8x8 block uses two zero bits (DC zero, end
// of block). The optional first AC coefficient exercises nonzero runs and
// stuffing. No device images or codec dependencies.
export function grayPreview({
  width = 288,
  height = 176,
  units = 40 * 23,
  detail = false,
  extraBytes = 0,
} = {}) {
  const word = (n) => [n >> 8, n & 255];
  const segment = (marker, ...bytes) => [255, marker, ...word(bytes.length + 2), ...bytes];
  const quant = (id) => segment(0xdb, id, ...Array(64).fill(1));
  const dc = (id) => segment(0xc4, id, 1, 1, ...Array(14).fill(0), 0, 1);
  const coefficient = extraBytes ? 0x05 : 0x28;
  const ac = (id) => segment(0xc4, id, 1, 1, 1, ...Array(13).fill(0), 0, 0xf0, coefficient);
  // Two gray blocks, DC zero, AC code 110 (two zeros, eight value bits).
  const prefix = detail ? '00000110111111110' : '';
  // For a large valid scan, each AC code 110 and its five bits add one byte.
  let bits = prefix;
  for (let b = detail ? 3 : 0; b < units * 6; b++) {
    const count = Math.min(extraBytes, 62);
    bits += '0' + '11010000'.repeat(count) + '0';
    extraBytes -= count;
  }
  const scan = [];
  for (let i = 0; i < bits.length; i += 8) {
    const byte = parseInt(bits.slice(i, i + 8).padEnd(8, '1'), 2);
    scan.push(byte);
    if (byte === 255) scan.push(0);
  }
  return Buffer.from([
    255,
    216,
    ...segment(0xe0, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0),
    ...quant(0),
    ...quant(1),
    ...segment(0xc0, 8, ...word(height), ...word(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1),
    ...dc(0),
    ...ac(0x10),
    ...dc(1),
    ...ac(0x11),
    ...segment(0xda, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0),
    ...scan,
    255,
    217,
  ]);
}
