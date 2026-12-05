// Run: node --test mcp/crc32c.test.mjs
// CRC-32C (Castagnoli), the checksum Cloud Storage keeps for every object (crc32c, base64 of the four bytes, big-endian): computed here in pieces that arrive in any order and
// joined, so that a download in parallel ranges is checked as it arrives, and the file once.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { crc32c, crc32cCombine, crc32cOfFile, crc32cToBase64, crc32cFromBase64 } = await import('./crc32c.mjs');

test('the check values of the standard: the iSCSI vectors of RFC 3720 and "123456789"', () => {
  assert.equal(crc32c(Buffer.alloc(0)), 0);
  assert.equal(crc32c(Buffer.from('123456789')), 0xe3069283);
  assert.equal(crc32c(Buffer.alloc(32, 0x00)), 0x8a9136aa);
  assert.equal(crc32c(Buffer.alloc(32, 0xff)), 0x62a8ab43);
  assert.equal(crc32c(Buffer.from(Array.from({ length: 32 }, (_, i) => i))), 0x46dd794e);
  assert.equal(crc32c(Buffer.from(Array.from({ length: 32 }, (_, i) => 31 - i))), 0x113fdb5c);
  assert.equal(crc32c(Buffer.from('a')), 0xc1d04330);
});

test('what Cloud Storage shows: the checksum is the four bytes of the number, big-endian, in base64 ("hello" is mnG7TA==, as gsutil hash prints it)', () => {
  assert.equal(crc32cToBase64(crc32c(Buffer.from('hello'))), 'mnG7TA==');
  assert.equal(crc32cToBase64(0), 'AAAAAA==');
  assert.equal(crc32cToBase64(0xffffffff), '/////w==');
  assert.equal(crc32cFromBase64('mnG7TA=='), crc32c(Buffer.from('hello')));
  for (const number of [0, 1, 0x80000000, 0xe3069283, 0xffffffff]) assert.equal(crc32cFromBase64(crc32cToBase64(number)), number);
  for (const bad of [undefined, null, '', 'abc', 'mnG7TA', 'mnG7TAAA', 'mnG7T===', '****', 42]) assert.equal(crc32cFromBase64(bad), null, String(bad));
});

test('a checksum can be continued: the pieces of a buffer, cut anywhere (also in the middle of a word of eight bytes), give the checksum of the whole', () => {
  const data = randomBytes(5000);
  const whole = crc32c(data);
  for (const cut of [0, 1, 2, 3, 7, 8, 9, 15, 16, 17, 100, 4999, 5000]) assert.equal(crc32c(data.subarray(cut), crc32c(data.subarray(0, cut))), whole, `cut at ${cut}`);
  const three = crc32c(data.subarray(3000), crc32c(data.subarray(1234, 3000), crc32c(data.subarray(0, 1234))));
  assert.equal(three, whole);
  const view = Buffer.concat([Buffer.from('xyz'), data]).subarray(3); // a view with an offset into a larger buffer
  assert.equal(crc32c(view), whole);
  assert.equal(crc32c(new Uint8Array(data)), whole, 'a Uint8Array too');
});

test('two checksums are joined without the data: crc32cCombine(a, b, length of b) is the checksum of a followed by b, for any lengths, also those beyond 2^32', () => {
  for (let trial = 0; trial < 300; trial++) {
    const a = randomBytes(Math.floor(Math.random() * 300)), b = randomBytes(Math.floor(Math.random() * 300));
    assert.equal(crc32cCombine(crc32c(a), crc32c(b), b.length), crc32c(Buffer.concat([a, b])), `${a.length} + ${b.length}`);
  }
  const b = randomBytes(1000);
  assert.equal(crc32cCombine(crc32c(Buffer.from('abc')), crc32c(b), 0), crc32c(Buffer.from('abc')), 'nothing to add');
  assert.equal(crc32cCombine(0, crc32c(b), b.length), crc32c(b), 'nothing before');
  // a chain over many pieces, as the ranges of a download come
  const pieces = Array.from({ length: 40 }, () => randomBytes(Math.floor(Math.random() * 2000)));
  let joined = 0;
  for (const piece of pieces) joined = crc32cCombine(joined, crc32c(piece), piece.length);
  assert.equal(joined, crc32c(Buffer.concat(pieces)));
  // a length past 2^32 (and past 2^31, where bit operations on a number change sign) is no problem: the checksum of 2^k zero bytes by doubling, then 2^33 of them after a piece in one
  // step, against the same in eight steps of 2^30
  const zerosOf = (k) => { let c = crc32c(Buffer.alloc(1)); for (let i = 0; i < k; i++) c = crc32cCombine(c, c, 2 ** i); return c; };
  const start = crc32c(Buffer.from('start'));
  assert.equal(zerosOf(3), crc32c(Buffer.alloc(8)), 'the doubling is right');
  assert.equal(zerosOf(12), crc32c(Buffer.alloc(4096)));
  let steps = start;
  for (let k = 0; k < 8; k++) steps = crc32cCombine(steps, zerosOf(30), 2 ** 30);
  assert.equal(crc32cCombine(start, zerosOf(33), 2 ** 33), steps);
  assert.equal(crc32cCombine(start, zerosOf(32), 2 ** 32), crc32cCombine(crc32cCombine(start, zerosOf(31), 2 ** 31), zerosOf(31), 2 ** 31));
});

test('a file is read in pieces and checked; the number is the same as for the bytes in memory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crc32c-'));
  try {
    const data = randomBytes(3 * 1024 * 1024 + 17);
    const path = join(dir, 'data.bin');
    writeFileSync(path, data);
    assert.equal(await crc32cOfFile(path), crc32c(data));
    assert.equal(await crc32cOfFile(path, { chunkBytes: 1000 }), crc32c(data), 'whatever the size of the pieces');
    writeFileSync(join(dir, 'empty.bin'), '');
    assert.equal(await crc32cOfFile(join(dir, 'empty.bin')), 0);
    await assert.rejects(crc32cOfFile(join(dir, 'missing.bin')), /ENOENT/);
    assert.notEqual(createHash('md5').update(data).digest('hex'), '', 'the md5 is another checksum');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
