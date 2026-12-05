// Run: JC_TEST_SAMPLE_DB=<file of real postings> node --test mcp/index.oracle.test.mjs
// The search index against real postings (a private file of 1,531 real postings of the operator's; a copy is made and indexed, the file is never written), by an oracle that shares
// nothing with it: for every query the answer must be exactly the postings in which each term occurs in the title or the text after BOTH sides are folded on their own (NFKC, the
// wave dash and the dashes, lower case), a term of two letters or digits counting only when no letter or digit touches it. The queries are taken from the postings themselves: how
// texts end, random pieces of text of 2 to 9 characters as written, every pair of two letters or digits, windows around the characters NFKC changes (full-width and half-width
// forms, compatibility characters), decomposed kana; alone, two or three together, and in public mode. The file does not ship with this repository and is not its made-up sample:
// without it, as in a clone, these tests are skipped.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, test } from 'node:test';
import { DatabaseSync, makeSampleCopy, skip as noSqlite, tempDir } from './testdb.mjs';

const SAMPLE = process.env.JC_TEST_SAMPLE_DB;
const skip = noSqlite || (!SAMPLE || !existsSync(SAMPLE) ? 'JC_TEST_SAMPLE_DB does not name the private file of real postings, which does not ship' : false);
const { openService } = await import('./service.mjs');
const { buildIndex } = await import('./build-index.mjs');
const { jobId } = await import('./ids.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const sample = skip ? null : await makeSampleCopy(tmp.dir, SAMPLE);
if (!skip) { const db = new DatabaseSync(sample.path); await buildIndex(db); db.close(); }
const t = (name, fn) => test(name, { skip }, fn);

const opened = [];
after(() => { for (const s of opened) s.close(); });
const open = async (settings = {}) => {
  const logs = [];
  // no cap on the results of one company: these tests are about what is found
  const service = await openService({ db: sample.path, maxResults: 200, searchPerCompany: 0, matchPerCompany: 0, ...settings }, { embedder: sample.embedder, log: (m) => logs.push(m) });
  opened.push(service);
  return Object.assign(service, { logs });
};
const search = async (service, query, limit = 200) => { const r = await service.tools.search_jobs.handler({ query, limit }); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };

// It does not use fold.mjs: "the same text" is written out here once more, so that a change of the one in the server shows up as a difference. NFKC; then the wave dash and the
// tilde operator (U+301C, U+223C) as the tilde, and the hyphen and the dashes (U+2010 to U+2015, U+2212) as the hyphen-minus; then lower case. Never the long vowel mark ー.
const WAVES = new RegExp(`[${String.fromCodePoint(0x301c, 0x223c)}]`, 'g'), DASHES = new RegExp(`[${String.fromCodePoint(0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212)}]`, 'g');
const fold = (text) => (text ?? '').normalize('NFKC').replace(WAVES, '~').replace(DASHES, '-').toLowerCase();
const SIGNS = new Set([0x301c, 0x223c, 0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212].map((cp) => String.fromCodePoint(cp)));
const changes = (c) => c.normalize('NFKC') !== c || SIGNS.has(c); // a character that folding changes other than by case

const rows = skip ? [] : (() => {
  const db = new DatabaseSync(sample.path, { readOnly: true });
  const all = db.prepare('SELECT hojin_bango, final_url, title, text, ai_restricted FROM jobs').all().map((r) => ({ ...r, id: jobId(r.hojin_bango, r.final_url), ft: fold(r.title), fx: fold(r.text) }));
  db.close();
  return all;
})();

// The oracle. A term is what the model typed (folded here, on its own); a word has two letters or digits once folded.
const isWord = (term) => /^[a-z0-9]{2}$/.test(fold(term));
const has = (hay, term) => {
  const f = fold(term);
  if (!isWord(term)) return hay.includes(f);
  for (let i = hay.indexOf(f); i >= 0; i = hay.indexOf(f, i + 1)) if (!/[a-z0-9]/.test(hay[i - 1] ?? ' ') && !/[a-z0-9]/.test(hay[i + 2] ?? ' ')) return true;
  return false;
};
const truth = (terms, { visibleOnly = false } = {}) => rows.filter((r) => (!visibleOnly || r.ai_restricted === 0) && terms.every((term) => has(r.ft, term) || has(r.fx, term))).map((r) => r.id);

// The queries: seeded, from the postings
let seed = 20261011;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = (list) => list[Math.floor(rnd() * list.length)];
const BAD = new RegExp(`[\\s"“”「」『』\\u0000-\\u001f\\u007f${String.fromCharCode(0x2028, 0x2029)}]`, 'u');
const repeated = (f) => [...f].length > 4 && new Set(f).size === 1; // such a term is refused by the server (search.test.mjs)
const usable = (s) => !BAD.test(s) && !BAD.test(fold(s)) && [...fold(s)].length >= 2 && [...fold(s)].length <= 60 && !repeated(fold(s));
const pools = { 'end of a text': new Set(), 'bigram': new Set(), 'trigram': new Set(), '4-9 characters': new Set(), 'a form NFKC changes, as written': new Set(), 'the same, folded': new Set(), 'decomposed': new Set(), 'two letters or digits': new Set() };
if (!skip) {
  for (const r of rows) {
    for (const s of [r.title ?? '', r.text ?? '']) {
      const cp = [...s];
      if (cp.length >= 2) for (const tail of [cp.slice(-2).join(''), [...s.trimEnd()].slice(-2).join('')]) if (usable(tail)) pools['end of a text'].add(tail);
      for (let n = 0; n < 6 && cp.length > 12; n++) {
        const at = Math.floor(rnd() * (cp.length - 10));
        for (const [pool, len] of [['bigram', 2], ['trigram', 3], ['4-9 characters', 4 + Math.floor(rnd() * 6)]]) { const w = cp.slice(at, at + len).join(''); if (usable(w)) pools[pool].add(w); }
      }
      let taken = 0;
      for (let i = 0; i < cp.length && taken < 8; i++) {
        if (!changes(cp[i]) || /\s/.test(cp[i]) || rnd() < 0.7) continue;
        const w = cp.slice(Math.max(0, i - Math.floor(rnd() * 3)), Math.min(cp.length, i + 1 + Math.floor(rnd() * 4))).join('');
        if (usable(w)) { pools['a form NFKC changes, as written'].add(w); pools['the same, folded'].add(fold(w)); taken++; }
      }
      if (s.normalize('NFC') !== s) for (const m of s.matchAll(/.{0,3}[゙゚̀-ͯ].{0,3}/gu)) if (usable(m[0])) pools.decomposed.add(m[0]);
    }
  }
  for (const a of 'abcdefghijklmnopqrstuvwxyz0123456789') for (const b of 'abcdefghijklmnopqrstuvwxyz0123456789') pools['two letters or digits'].add(a + b);
}
const quote = (term) => (/\s/.test(term) ? `"${term}"` : term);
const capped = { bigram: 400, trigram: 200, '4-9 characters': 200, 'a form NFKC changes, as written': 450, 'the same, folded': 450, decomposed: 100, 'end of a text': 300, 'two letters or digits': 600 };

async function check(service, terms, options, failures, tally) {
  const query = terms.map(quote).join(' ');
  const expected = truth(terms, options);
  const limit = expected.length < 200 ? Math.max(expected.length + 1, 1) : 25; // one more than there is, to see that `more` is false; a long list only needs its first page
  const got = await search(service, query, limit);
  tally.queries++;
  if (got.error) { failures.push(`${query}: ${got.error.slice(0, 80)}`); return; }
  // A posting that has the same title, location and text as one above it, or is another posting of the same position of the same company, is not a result of its own but named in
  // that result (same_text, same_title; five of each kind at most, and the sixth is a result of its own): the postings found are the results and the ones named, and they are exactly the
  // postings that match.
  const ids = got.results.flatMap((r) => [r.id, ...(r.same_text ?? []).map((other) => other.id), ...(r.same_title ?? []).map((other) => other.id)]);
  if (new Set(ids).size !== ids.length) failures.push(`${query}: an id twice`);
  if (got.partial) failures.push(`${query}: partial`);
  if (expected.length < 200) {
    const missing = expected.filter((id) => !ids.includes(id)), extra = ids.filter((id) => !expected.includes(id));
    if (missing.length || extra.length || got.more) failures.push(`${query}: expected ${expected.length}, got ${ids.length} (missing ${missing.length}, extra ${extra.length}, more ${got.more})`);
  } else if (got.results.length !== limit || !got.more || ids.some((id) => !expected.includes(id))) failures.push(`${query}: ${expected.length} match, got ${got.results.length}, more ${got.more}`);
  if (options.visibleOnly) for (const r of got.results) if (rows.find((x) => x.id === r.id).ai_restricted !== 0) failures.push(`${query}: a posting that is not visible`);
  if (expected.length) tally.nonEmpty++;
}

for (const [mode, settings, options, share] of [['by default', {}, {}, 1], ['in public mode', { aiRestricted: 'exclude' }, { visibleOnly: true }, 0.4]]) {
  t(`the index finds exactly what folding both sides finds, ${mode}: single terms taken from the postings, in every form they are written in`, async () => {
    const service = await open(settings);
    assert.equal(service.search.mode, 'index');
    const failures = [], tally = { queries: 0, nonEmpty: 0 };
    for (const [pool, set] of Object.entries(pools)) for (const term of [...set].slice(0, Math.round((capped[pool] ?? 300) * share))) await check(service, [term], options, failures, tally);
    for (const term of ['10:00~19:00', '9:00~18:00', '10:00～19:00', '年末年始(12/29', '(例:', '3D', 'DX', 'ｄX', 'ハート', 'カート', '㈱', '(株)', '①', '１日', 'ＡＩ', '３年以上の企業経験', '100%', '18:00', '18：00']) if (usable(term)) await check(service, [term], options, failures, tally);
    assert.deepEqual(failures.slice(0, 12), []);
    assert.ok(tally.queries > 800 * share && tally.nonEmpty > 400 * share, JSON.stringify(tally));
  });

  t(`the index finds exactly what folding both sides finds, ${mode}: two and three terms together`, async () => {
    const service = await open(settings);
    const failures = [], tally = { queries: 0, nonEmpty: 0 };
    const short = [...pools.bigram, ...pools['two letters or digits'], ...pools['end of a text']], long = [...pools.trigram, ...pools['4-9 characters']], forms = [...pools['a form NFKC changes, as written']];
    for (let i = 0; i < Math.round(350 * share); i++) {
      const r = pick(rows), cp = [...(r.text ?? '')];
      if (cp.length < 40) continue;
      const terms = [];
      for (let k = 0, n = 2 + Math.floor(rnd() * 2); k < n; k++) { const at = Math.floor(rnd() * (cp.length - 8)); const w = cp.slice(at, at + pick([2, 2, 3, 4, 6])).join(''); if (usable(w)) terms.push(w); }
      if (new Set(terms.map(fold)).size === terms.length && terms.length > 1) await check(service, terms, options, failures, tally);
    }
    for (let i = 0; i < Math.round(250 * share); i++) { const terms = [pick(short), pick(short)]; if (fold(terms[0]) !== fold(terms[1])) await check(service, terms, options, failures, tally); }
    for (let i = 0; i < Math.round(150 * share); i++) { const terms = [pick(long), pick(short), pick(forms)]; if (new Set(terms.map(fold)).size === 3) await check(service, terms, options, failures, tally); }
    assert.deepEqual(failures.slice(0, 12), []);
    assert.ok(tally.queries > 400 * share && tally.nonEmpty > 150 * share, JSON.stringify(tally));
  });
}

t('the width and compatibility cases that were missed before the index are found in this file: a mix of widths in one term, ㈱, half-width kana with a voiced mark', async () => {
  const service = await open();
  const must = [['10:00~19:00', '10:00～19:00'], ['10:00~19:00', `10:00${String.fromCodePoint(0x301c)}19:00`], ['9:00~18:00', '9:00～18:00'], ['３年以上の企業経験', '3年以上の企業経験'], ['100%', '100％'], ['ｄX', 'DX']];
  for (const [a, b] of must) {
    const ga = (await search(service, a)).results.map((r) => r.id).sort(), gb = (await search(service, b)).results.map((r) => r.id).sort();
    assert.deepEqual(ga, gb, `${a} and ${b} find the same postings`);
    assert.ok(ga.length > 0, `${a} finds something here`);
  }
  assert.ok((await search(service, '10:00~19:00')).results.length >= 20, 'fifty postings write 10:00～19:00 in the production data; this file has some of them');
});
