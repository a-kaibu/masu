// PNG in and out for the page's runs, as tests/corpus/shots.py's encode/decode: 8-bit RGB written
// (filter 0 rows), 8-bit RGB or RGBA read (alpha dropped), not interlaced.
import { deflateSync, inflateSync } from "node:zlib";

const CRC = new Int32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(b) {
  let c = -1;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** PNG bytes of w*h BGRA pixels (sake's frames) */
export function png(w, h, bgra) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, d = y * (w * 3 + 1) + 1 + x * 3;
      raw[d] = bgra[s + 2]; raw[d + 1] = bgra[s + 1]; raw[d + 2] = bgra[s];
    }
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, "ascii"); data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const paeth = (a, b, c) => {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** PNG bytes -> {w, h, rgb} (shots.py decode) */
export function decodePng(bytes) {
  const b = Buffer.from(bytes);
  if (!b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error("not a PNG");
  let ihdr = null;
  const idat = [];
  for (let i = 8; i + 8 <= b.length; ) {
    const n = b.readUInt32BE(i), t = b.toString("ascii", i + 4, i + 8), d = b.subarray(i + 8, i + 8 + n);
    if (t === "IHDR") ihdr = d;
    else if (t === "IDAT") idat.push(d);
    else if (t === "IEND") break;
    i += 12 + n;
  }
  if (!ihdr) throw new Error("no IHDR");
  const w = ihdr.readUInt32BE(0), h = ihdr.readUInt32BE(4), depth = ihdr[8], ctype = ihdr[9], inter = ihdr[12];
  if (depth !== 8 || (ctype !== 2 && ctype !== 6) || inter)
    throw new Error(`unsupported PNG: depth ${depth} colour type ${ctype} interlace ${inter}`);
  const bpp = ctype === 2 ? 3 : 4, stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * h) throw new Error("short image data");
  const rgb = Buffer.alloc(w * h * 3);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1), f = raw[o];
    const cur = Buffer.from(raw.subarray(o + 1, o + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, up = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      if (f === 1) cur[i] = (cur[i] + a) & 255;
      else if (f === 2) cur[i] = (cur[i] + up) & 255;
      else if (f === 3) cur[i] = (cur[i] + ((a + up) >> 1)) & 255;
      else if (f === 4) cur[i] = (cur[i] + paeth(a, up, c)) & 255;
      else if (f !== 0) throw new Error(`bad filter ${f} in row ${y}`);
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) rgb[(y * w + x) * 3 + k] = cur[x * bpp + k];
    prev = cur;
  }
  return { w, h, rgb };
}
