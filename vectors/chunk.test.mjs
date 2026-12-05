// Run: node --test vectors/chunk.test.mjs
// A JD becomes chunks of at most ~4,000 characters, cut at line boundaries; the hash of title + text keys the vector.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MIN_CHUNK_CHARS, chunkHash, chunkJob, chunkText } from './chunk.mjs';

test('a short JD is one chunk that carries the whole text, the JD title and a hash of title + text', () => {
  const job = { title: '法人営業', text: '仕事内容\n既存顧客への提案営業' };
  const chunks = chunkJob(job);
  assert.equal(chunks.length, 1);
  const [c] = chunks;
  assert.deepEqual({ index: c.index, start: c.start, end: c.end, text: c.text, title: c.title }, { index: 0, start: 0, end: job.text.length, text: job.text, title: '法人営業' });
  // sha256 of the bytes `法人営業 NUL 仕事内容 LF 既存顧客への提案営業`, computed with `printf ... | shasum -a 256`: the stored vectors are keyed by it, so a changed scheme re-embeds everything
  assert.equal(c.hash, '26dcf8e844c90c175238d7e50cb474e5bf8b3e41ba86fb1d8264bfa0ac59b465');
  assert.equal(chunkHash('法人営業', job.text), c.hash);
});

test('a long JD is cut at line boundaries into chunks of at most maxChars that hold every line once, in order', () => {
  const text = Array.from({ length: 80 }, (_, i) => `${i}: ${'求人情報'.repeat(10)}`).join('\n'); // 80 lines of 42-43 characters
  const chunks = chunkText(text, { maxChars: 1000 });
  assert.ok(chunks.length >= 4, `${chunks.length} chunks`);
  let prevEnd = 0;
  chunks.forEach((c, i) => {
    assert.equal(c.index, i);
    assert.equal(c.text, text.slice(c.start, c.end), 'start/end index the original text');
    assert.ok(c.text.length <= 1000, `chunk ${i} has ${c.text.length} characters`);
    assert.ok(c.start >= prevEnd, 'in order, no overlap');
    assert.ok(c.start === 0 || text[c.start - 1] === '\n', 'a chunk starts at the start of a line');
    assert.ok(c.end === text.length || text[c.end] === '\n', 'a chunk ends at the end of a line');
    prevEnd = c.end;
  });
  assert.equal(chunks.map((c) => c.text).join('\n'), text);
});

test('chunks are balanced: a text just over the limit makes two similar halves, not a full chunk and a stub', () => {
  const text = Array.from({ length: 41 }, () => 'あ'.repeat(99)).join('\n'); // 41 lines of 99 characters + 40 newlines = 4,099 characters
  assert.equal(text.length, 4099);
  const sizes = chunkText(text, { maxChars: 4000 }).map((c) => c.text.length);
  assert.equal(sizes.length, 2);
  assert.ok(sizes.every((n) => n > 1900 && n < 2200), sizes.join());
});

test('a line longer than maxChars is cut after a sentence end; with no sentence end it is cut hard, never inside a surrogate pair', () => {
  const sentence = '私たちは新しい仲間を募集しています。'; // 18 characters
  const long = sentence.repeat(30); // one 540-character line
  const cut = chunkText(long, { maxChars: 200 });
  assert.ok(cut.length >= 3);
  for (const c of cut) {
    assert.ok(c.text.length <= 200, `${c.text.length}`);
    assert.ok(c.text.endsWith('。') && c.text.startsWith('私'), 'cut at sentence boundaries');
    assert.equal(c.text, long.slice(c.start, c.end));
  }
  assert.equal(cut.map((c) => c.text).join(''), long);

  const emoji = '😀'.repeat(1000); // 2,000 UTF-16 units and no sentence end; 9 even pieces of 223 units would cut the 112th pair in half
  const hard = chunkText(emoji, { maxChars: 230 });
  assert.ok(hard.length >= 9);
  for (const c of hard) {
    assert.ok(c.text.length <= 230);
    assert.ok(c.text.isWellFormed(), 'no half of a surrogate pair');
  }
  assert.equal(hard.map((c) => c.text).join(''), emoji);
});

test('blank lines and surrounding whitespace stay out of the chunk edges but inside a chunk the text is untouched; no text, no chunks', () => {
  const text = '\n\n　仕事内容\n\n勤務地  \n\n';
  const [c, ...rest] = chunkText(text);
  assert.equal(rest.length, 0);
  assert.equal(c.text, '仕事内容\n\n勤務地');
  assert.equal(text.slice(c.start, c.end), c.text);
  assert.deepEqual(chunkText(' \n\t\n'), []);
  assert.deepEqual(chunkText(null), []);
  assert.deepEqual(chunkJob({ title: '営業', text: '' }), []);
});

test('a chunk size below 200 is refused: found in a review: chunkText("😀", { maxChars: 1 }) never returned and ran out of memory', () => {
  assert.throws(() => chunkText('😀', { maxChars: 1 }), { name: 'RangeError', message: /maxChars must be at least 200/ });
  assert.throws(() => chunkText('x'.repeat(500), { maxChars: 199 }), RangeError);
  assert.throws(() => chunkText('abc', { maxChars: NaN }), RangeError);
  assert.throws(() => chunkText('', { maxChars: 10 }), RangeError, 'checked before looking at the text');
  assert.throws(() => chunkJob({ title: 't', text: 'abc' }, { maxChars: 10 }), RangeError);
  assert.doesNotThrow(() => chunkText('x'.repeat(500), { maxChars: 200 }));
  assert.equal(MIN_CHUNK_CHARS, 200);
});
