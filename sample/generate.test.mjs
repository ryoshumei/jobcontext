// The generator of the sample (generate.mjs): seeded and deterministic, so that the committed data/ is exactly what the sources make.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DATA_FILES, SEED, generateSample, loadSources, parseOpening, randomOf, sampleFiles } from './generate.mjs';

const DATA = new URL('./data/', import.meta.url);
const GENERATOR = fileURLToPath(new URL('./generate.mjs', import.meta.url));

test('the committed data files are what the generator writes from the sources, byte for byte', () => {
  const files = sampleFiles(generateSample(loadSources()));
  assert.deepEqual(Object.keys(files), [...DATA_FILES]);
  for (const name of DATA_FILES) {
    const committed = readFileSync(new URL(name, DATA), 'utf8');
    assert.ok(committed === files[name], `data/${name} is not what generate.mjs writes: run node sample/generate.mjs and commit the result`);
  }
});

test('the same seed gives the same bytes, another seed other postings', () => {
  const sources = loadSources();
  const once = sampleFiles(generateSample({ ...sources, seed: SEED }));
  const again = sampleFiles(generateSample({ ...sources, seed: SEED }));
  assert.deepEqual(again, once);
  const other = sampleFiles(generateSample({ ...sources, seed: `${SEED}-other` }));
  assert.equal(other['companies.jsonl'], once['companies.jsonl'], 'the companies are hand-written: no seed changes them');
  assert.notEqual(other['postings.jsonl'], once['postings.jsonl']);
});

test('the random numbers are a fixed function of their key', () => {
  const a = randomOf('key'), b = randomOf('key'), c = randomOf('other key');
  const draws = (r) => Array.from({ length: 8 }, () => r.next());
  const first = draws(a);
  assert.deepEqual(draws(b), first);
  assert.notDeepEqual(draws(c), first);
  assert.ok(first.every((x) => x >= 0 && x < 1));
  const r = randomOf('ranges');
  for (let i = 0; i < 200; i++) {
    const n = r.int(3, 5);
    assert.ok(Number.isInteger(n) && n >= 3 && n <= 5);
  }
  assert.deepEqual([...r.shuffle([1, 2, 3, 4, 5])].sort(), [1, 2, 3, 4, 5]);
});

test('an opening line is read into its family, level, place and flags, and a line that is not one is refused', () => {
  assert.deepEqual(parseOpening('software senior @tokyo en visa ja:none en:business'), {
    family: 'software', level: 'senior', at: 'tokyo', english: true,
    flags: { visa: true }, lang: { ja: 'none', en: 'business' }, remote: null, removed: null,
  });
  assert.deepEqual(parseOpening('list @osaka'), { family: 'list', level: null, at: 'osaka', english: false, flags: {}, lang: {}, remote: null, removed: null });
  assert.equal(parseOpening('hr_admin mid @tokyo removed:gone_from_source').removed, 'gone_from_source');
  assert.equal(parseOpening('marketing mid @tokyo remote:hybrid').remote, 'hybrid');
  assert.throws(() => parseOpening('cooking mid @tokyo'), /family/);
  assert.throws(() => parseOpening('software @tokyo'), /level/);
  assert.throws(() => parseOpening('software mid'), /office/);
  assert.throws(() => parseOpening('software mid @tokyo shiny'), /flag/);
  assert.throws(() => parseOpening('software mid @tokyo removed:because'), /reason/);
});

test('node generate.mjs --check says whether data/ is what the sources make', () => {
  const run = spawnSync(process.execPath, [GENERATOR, '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /data\/ is what the sources make/);
});
