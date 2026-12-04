import { mkdirSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

type Rgb = readonly [number, number, number];
type Bar = { depth: number; end: number; color: Rgb; row: number };

const INK: Rgb = [0x1f, 0x3a, 0x5f];
const PAPER: Rgb = [0xf7, 0xf4, 0xec];
const VERB: Rgb = [0xe0, 0xa4, 0x3a];

const BARS: Bar[] = [
  { row: 0, depth: 0, end: 0.78, color: PAPER },
  { row: 1, depth: 1, end: 0.74, color: VERB },
  { row: 2, depth: 2, end: 0.78, color: PAPER },
  { row: 3, depth: 1, end: 0.62, color: PAPER }
];

const colorAt = (x: number, y: number): Rgb => {
  for (const bar of BARS) {
    const top = 0.27 + bar.row * 0.13;
    const left = 0.22 + bar.depth * 0.1;
    if (y >= top && y < top + 0.07 && x >= left && x < bar.end)
      return bar.color;
  }
  return INK;
};

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

const png = (size: number) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      rows.set(
        colorAt((x + 0.5) / size, (y + 0.5) / size),
        y * (1 + size * 3) + 1 + x * 3
      );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
};

const ICONS = {
  'favicon.png': 48,
  'apple-touch-icon.png': 180,
  'icon-192.png': 192,
  'icon-512.png': 512
};

const dir = new URL('../static/icons/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const [name, size] of Object.entries(ICONS))
  writeFileSync(new URL(name, dir), png(size));
