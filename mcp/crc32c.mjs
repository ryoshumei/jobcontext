// CRC-32C (Castagnoli, polynomial 0x1EDC6F41, the reflected form 0x82F63B78): the checksum that Cloud Storage keeps for every object as `crc32c`, the four bytes of the number
// big-endian in base64. Not the CRC-32 of zlib (another polynomial). Plain JavaScript, eight bytes at a time through eight tables; crc32cCombine joins the checksums of two pieces
// without the data, so that the ranges of a parallel download are checked when they arrive and the object once, in the order of the file.
import { createReadStream } from 'node:fs';

const POLY = 0x82f63b78;
const T = Array.from({ length: 8 }, () => new Uint32Array(256));
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ POLY : c >>> 1;
  T[0][i] = c >>> 0;
}
for (let i = 0; i < 256; i++) for (let n = 1; n < 8; n++) T[n][i] = (T[0][T[n - 1][i] & 0xff] ^ (T[n - 1][i] >>> 8)) >>> 0;
const [T0, T1, T2, T3, T4, T5, T6, T7] = T;

// -> the checksum of `bytes` (a Buffer or Uint8Array) continued from `previous` (the checksum of what came before, 0 for nothing), as an unsigned 32-bit number
export function crc32c(bytes, previous = 0) {
  let c = ~previous;
  let i = 0;
  const end = bytes.length;
  for (; i + 8 <= end; i += 8) {
    const lo = c ^ (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24));
    const hi = bytes[i + 4] | (bytes[i + 5] << 8) | (bytes[i + 6] << 16) | (bytes[i + 7] << 24);
    c = T7[lo & 0xff] ^ T6[(lo >>> 8) & 0xff] ^ T5[(lo >>> 16) & 0xff] ^ T4[lo >>> 24] ^ T3[hi & 0xff] ^ T2[(hi >>> 8) & 0xff] ^ T1[(hi >>> 16) & 0xff] ^ T0[hi >>> 24];
  }
  for (; i < end; i++) c = T0[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

// The matrix method of zlib's crc32_combine, for this polynomial: the effect of appending `len2` zero bytes to a message, applied to the checksum of the first.
const times = (matrix, vector) => { let sum = 0; for (let i = 0; vector; vector >>>= 1, i++) if (vector & 1) sum ^= matrix[i]; return sum >>> 0; };
const square = (into, matrix) => { for (let n = 0; n < 32; n++) into[n] = times(matrix, matrix[n]); };

// -> the checksum of A followed by B, from crc32c(A), crc32c(B) and the length of B in bytes (a whole number up to 2^53)
export function crc32cCombine(crc1, crc2, len2) {
  if (!(len2 > 0)) return crc1 >>> 0;
  const even = new Uint32Array(32), odd = new Uint32Array(32);
  odd[0] = POLY;
  let row = 1;
  for (let n = 1; n < 32; n++) { odd[n] = row; row <<= 1; }
  square(even, odd); // the operator for two zero bits
  square(odd, even); // ... for four
  let length = len2;
  crc1 >>>= 0;
  do { // each round squares the operator and applies it for the lowest bit of the length (a division, not a shift: the length may be past 2^31)
    square(even, odd);
    if (length % 2 === 1) crc1 = times(even, crc1);
    length = Math.floor(length / 2);
    if (length === 0) break;
    square(odd, even);
    if (length % 2 === 1) crc1 = times(odd, crc1);
    length = Math.floor(length / 2);
  } while (length !== 0);
  return (crc1 ^ crc2) >>> 0;
}

// the form Cloud Storage uses: four bytes, big-endian, base64
export function crc32cToBase64(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value >>> 0);
  return bytes.toString('base64');
}

// -> the number from the base64 form, or null when it is not one
export function crc32cFromBase64(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]{6}==$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64');
  return bytes.length === 4 ? bytes.readUInt32BE(0) : null;
}

// -> the checksum of a file, read in pieces
export async function crc32cOfFile(path, { chunkBytes = 8 * 1024 * 1024 } = {}) {
  let value = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: chunkBytes })) value = crc32c(chunk, value);
  return value;
}
