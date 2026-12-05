// Run: JC_TEST_SAMPLE_DB=<file of real postings> node --test mcp/sample.test.mjs
// The tools over real postings, by the paths that work without the search index: a private file of 1,531 real postings of the operator's (a copy is made; the file is never written).
// The file does not ship with this repository and is not its made-up sample: without it, as in a clone, these tests are skipped. The main check is an oracle: for each term the search
// must find exactly the postings a brute-force scan of every title and text finds.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, test } from 'node:test';
import { DatabaseSync, makeSampleCopy, skip as noSqlite, tempDir } from './testdb.mjs';

const SAMPLE = process.env.JC_TEST_SAMPLE_DB;
const skip = noSqlite || (!SAMPLE || !existsSync(SAMPLE) ? 'JC_TEST_SAMPLE_DB does not name the private file of real postings, which does not ship' : false);
const { openService } = await import('./service.mjs');
const { jobId } = await import('./ids.mjs');
const { spellings } = await import('./search.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const sample = skip ? null : await makeSampleCopy(tmp.dir, SAMPLE);
const t = (name, fn) => test(name, { skip }, fn);

const opened = [];
after(() => { for (const s of opened) s.close(); });
async function open(overrides = {}) {
  const service = await openService({ db: sample.path, maxResults: 200, searchIndex: 'off', searchPerCompany: 0, matchPerCompany: 0, ...overrides }, // these tests are about the paths that work without the index (index.oracle.test.mjs is about the index), and about what is found, so no cap on the results of one company
    { embedder: sample.embedder, log: (m) => { if (/unexpected|fatal/.test(m)) console.error(m); } });
  opened.push(service);
  return service;
}
const call = (service, name, args) => service.tools[name].handler(service.tools[name].inputSchema.parse(args));
const json = (result) => { assert.notEqual(result.isError, true, result.content[0].text); return JSON.parse(result.content[0].text); };

// Every posting as the brute force sees it.
const rows = skip ? [] : (() => {
  const db = new DatabaseSync(sample.path, { readOnly: true });
  const all = db.prepare('SELECT hojin_bango, final_url, title, text, ai_restricted FROM jobs').all().map((r) => ({ ...r, id: jobId(r.hojin_bango, r.final_url) }));
  db.close();
  return all;
})();
// What a scan of every title and text finds for a term: any spelling of it (search.mjs spellings: width, half-width katakana), case ignored, and a 2-letter word only
// when no letter or digit touches it; and then, because the server checks what the database found against folded text (NFKC and lower case, written out here again), only
// what folded text has too (a half-width voiced mark is part of its kana: ハート is not in ﾊｰﾄﾞ; ① is a digit and touches a word). The search has to give exactly this;
// how it gets there (trigram index, tails, scan) is its business.
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD = 'A-Za-z0-9Ａ-Ｚａ-ｚ０-９'; // a 2-letter word has no letter or digit of either width next to it, in any of its spellings
const fold = (text) => (text ?? '').normalize('NFKC').toLowerCase();
const foldedHas = (r, term, word) => {
  const f = fold(term), alone = new RegExp(`(?<![a-z0-9])${escape(f)}(?![a-z0-9])`);
  return word ? alone.test(fold(r.title)) || alone.test(fold(r.text)) : fold(r.title).includes(f) || fold(r.text).includes(f);
};
const bruteForce = (term, { word = false, visible = () => true } = {}) => {
  const res = spellings(term, term.normalize('NFKC')).map((v) => new RegExp(word ? `(?<![${WORD}])${escape(v)}(?![${WORD}])` : escape(v), word ? 'i' : 'iu'));
  return rows.filter((r) => visible(r) && res.some((re) => re.test(r.title ?? '') || re.test(r.text ?? '')) && foldedHas(r, term, word)).map((r) => r.id).sort();
};
const isWord = (term) => /^[a-z0-9]{2}$/i.test(term.normalize('NFKC')); // the server folds a term (NFKC) before it asks whether the term is a word of two letters or digits: ５F is the word 5f, and must stand alone (a rehearsal: a sample with a posting that ends in ５F found the raw test out)

t('the file is what the tests assume: postings of real sites, some restricted, vectors of the fake model', () => {
  assert.equal(rows.length, 1531);
  assert.equal(rows.filter((r) => r.ai_restricted === 1).length, 17);
});

// Every posting an answer holds: the results, and the postings folded into them (a copy with the same title, location and text, or another posting of the same position of the
// company), which a result names (same_text, same_title): every posting that is folded is named, five of each kind at most under a result (the sixth is a result of its own).
const idsOf = (found) => found.results.flatMap((r) => [r.id, ...(r.same_text ?? []).map((other) => other.id), ...(r.same_title ?? []).map((other) => other.id)]);

// The tool's answer to `query` against the postings a brute-force scan found: the same set when it fits in one answer (limit 200), else 200 of them and `more`. Postings folded into
// a result are found too.
async function agrees(service, query, expected) {
  const found = json(await call(service, 'search_jobs', { query, limit: 200 }));
  const got = idsOf(found).sort();
  if (expected.length <= 200) {
    const missing = expected.filter((id) => !got.includes(id)), extra = got.filter((id) => !expected.includes(id));
    return missing.length || extra.length || found.more || found.partial ? `${query}: expected ${expected.length}, got ${got.length} (missing ${missing.length}, extra ${extra.length}, more ${found.more}, partial ${found.partial})` : null;
  }
  const extra = got.filter((id) => !expected.includes(id));
  return extra.length || found.results.length !== 200 || !found.more ? `${query}: ${expected.length} postings match; got ${found.results.length}, ${extra.length} of them no match, more ${found.more}` : null;
}

t('search_jobs finds exactly the postings a brute-force scan finds, for terms of 2 characters (経理, 営業, ...), words of 2 letters (AI, SE) and longer terms', async () => {
  const service = await open();
  const checks = [
    ['経理', {}], ['営業', {}], ['人事', {}], ['総務', {}], ['法務', {}], ['開発', {}], ['設計', {}], ['製造', {}], ['研究', {}], ['看護', {}], ['鋳造', {}], ['東京', {}],
    ['AI', { word: true }], ['SE', { word: true }], ['IT', { word: true }], ['QA', { word: true }], ['PM', { word: true }], ['5G', { word: true }],
    ['法人営業', {}], ['経理担当', {}], ['データ', {}], ['python', {}], ['Python', {}], ['エンジニア', {}], ['data engineer', {}],
  ];
  const problems = [];
  for (const [term, opts] of checks) {
    const problem = await agrees(service, term.includes(' ') ? `"${term}"` : term, bruteForce(term, opts));
    if (problem) problems.push(problem);
  }
  assert.deepEqual(problems, []);
});

t('search_jobs with several terms finds the postings that have all of them, short and long', async () => {
  const service = await open();
  const problems = [];
  for (const terms of [['経理', '東京'], ['人事', '採用'], ['法人営業', '東京'], ['営業', 'AI'], ['鋳造', '製造'], ['研究', '創薬'], ['看護', '採用', '東京'], ['3年', '経験'], ['100%', '給与'], ['口】', '相談']]) {
    const sets = terms.map((term) => bruteForce(term, { word: isWord(term) }));
    const expected = sets[0].filter((id) => sets.every((set) => set.includes(id)));
    const problem = await agrees(service, terms.join(' '), expected);
    if (problem) problems.push(problem);
  }
  assert.deepEqual(problems, []);
});

t('every 2-character term that ENDS the text of a posting is found, although no trigram of the index starts there', async () => {
  const service = await open();
  const ends = new Set();
  for (const r of rows) {
    const tail = [...(r.text ?? '')].slice(-2).join('');
    if ([...tail].length === 2 && !/[\s"“”「」『』\u0000-\u001f]/u.test(tail)) ends.add(tail);
  }
  assert.ok(ends.size > 80, `${ends.size} different endings`);
  let onlyAtTheEnd = 0;
  const problems = [];
  for (const term of ends) {
    const expected = bruteForce(term, { word: isWord(term) });
    if (rows.some((r) => expected.includes(r.id) && !r.title?.toLowerCase().includes(term.toLowerCase()) && !r.text.slice(0, -2).toLowerCase().includes(term.toLowerCase()))) onlyAtTheEnd++;
    const problem = await agrees(service, term, expected);
    if (problem) problems.push(problem);
  }
  assert.ok(onlyAtTheEnd > 20, `${onlyAtTheEnd} of the endings are in some posting only at its end: the check means something`);
  assert.deepEqual(problems, []);
  for (const term of ['口】', '終了', '除く', '5階', 'KK', 'W3', '4F']) assert.equal(await agrees(service, term, bruteForce(term, { word: isWord(term) })), null, term);
});

t('width does not hide a posting: the full-width and half-width spellings of a term find the same postings', async () => {
  const service = await open();
  const problems = [];
  for (const term of ['３年以上の企業経験', '3年以上の企業経験', '3年以上', '３年以上', '3年', '３年', '年以上', '100%', '100％', '１００％', '18:00', '18：00', '1日', '８時間', 'ＡＩ', 'AI', 'ｴﾝｼﾞﾆｱ', 'エンジニア', 'ﾃﾞｰﾀ', 'データ', 'ｱｲ', 'ＩＴ', 'Excel', 'ＥＸＣＥＬ']) {
    const problem = await agrees(service, term, bruteForce(term, { word: isWord(term.normalize('NFKC')) }));
    if (problem) problems.push(problem);
  }
  assert.deepEqual(problems, []);
  const exact = rows.filter((r) => `${r.title ?? ''}\n${r.text ?? ''}`.includes('３年以上の企業経験')).map((r) => r.id); // the postings that have exactly that text, with U+FF13
  assert.ok(exact.length > 0, 'the file has a posting with exactly that text');
  const fullWidth = json(await call(service, 'search_jobs', { query: '３年以上の企業経験' })).results.map((r) => r.id);
  assert.ok(exact.some((id) => fullWidth.includes(id)), 'the posting that has exactly that text, with U+FF13, is found');
  const halfWidth = json(await call(service, 'search_jobs', { query: '3年以上の企業経験' })).results.map((r) => r.id);
  assert.ok(exact.some((id) => halfWidth.includes(id)), 'and by the half-width spelling');
});

t('a 2-letter word is exact over the whole file: every one of 1,296 letter-and-digit pairs (a quarter of them here) finds the postings in which no letter or digit touches it, and never says "more" for a word that is not there', async () => {
  const service = await open();
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const words = [];
  for (const a of alphabet) for (const b of alphabet) words.push(a + b);
  const problems = [];
  const chosen = [...words.filter((_, n) => n % 4 === 0), 'pt', 'ch', 'al', 'kk', 'w3', '4f', 'ml', 'ux', 'se', 'it', 'ai', 'qa', 'pm', 'hr', 'ui', 'dx', 'ac'];
  for (const word of chosen) {
    const problem = await agrees(service, word, bruteForce(word, { word: true }));
    if (problem) problems.push(problem);
  }
  assert.deepEqual(problems, []);
});

t('every snippet is a short single line, and it contains the term it was cut around whenever the text has the term outside its own title', async () => {
  const service = await open();
  for (const query of ['経理', '営業', 'AI', 'データ分析']) {
    const found = json(await call(service, 'search_jobs', { query, limit: 100 }));
    for (const r of found.results) {
      assert.ok(r.snippet.length <= 162, `${r.snippet.length} characters`);
      assert.doesNotMatch(r.snippet, /\n/);
      const row = rows.find((x) => x.id === r.id);
      const blanks = (x) => x.replace(/[\s\u3000]+/g, ' ');
      const body = blanks(row.text).replaceAll(blanks(row.title ?? '\u0000'), ''); // what is left of the page once the title lines are taken away
      if (new RegExp(query === 'AI' ? '(?<![a-z0-9])ai(?![a-z0-9])' : query, 'i').test(body)) assert.match(r.snippet.toLowerCase(), new RegExp(query.toLowerCase()), `${query}: ${r.title}`);
    }
  }
});

t('public mode withholds the restricted postings from search_jobs, get_job and match_resume; the default serves them', async () => {
  const beta = await open();
  const pub = await open({ aiRestricted: 'exclude' });
  const restricted = rows.filter((r) => r.ai_restricted === 1);
  assert.equal(restricted.length, 17);
  for (const r of restricted.slice(0, 6)) {
    const query = `"${r.title.replaceAll('"', ' ')}"`;
    assert.ok(idsOf(json(await call(beta, 'search_jobs', { query, limit: 200 }))).includes(r.id), `served by default: ${r.title}`);
    assert.ok(!idsOf(json(await call(pub, 'search_jobs', { query, limit: 200 }))).includes(r.id), `withheld in public mode: ${r.title}`);
    assert.equal(json(await call(beta, 'get_job', { id: r.id })).title, r.title);
    assert.equal((await call(pub, 'get_job', { id: r.id })).isError, true);
  }
  const profile = '製造スタッフとして工場で働きたい。 ZETA';
  const served = json(await call(beta, 'match_resume', { resume: profile, limit: 200 })).results.map((x) => x.id);
  const withheld = json(await call(pub, 'match_resume', { resume: profile, limit: 200 })).results.map((x) => x.id);
  for (const r of restricted) assert.ok(!withheld.includes(r.id));
  assert.ok(served.length >= withheld.length);
});

t('get_job and match_resume work on real postings: company facts, text, and matches with passages', async () => {
  const service = await open();
  const first = json(await call(service, 'search_jobs', { query: 'データエンジニア', limit: 5 })).results[0];
  const job = json(await call(service, 'get_job', { id: first.id }));
  assert.match(job.company.name, /^サンプル企業/);
  assert.match(job.company.site_url, /^https:\/\/sample-/);
  assert.ok(job.text_chars > 100 && job.text.length > 0);
  const matched = json(await call(service, 'match_resume', { resume: 'PythonとSQLで分析に使うデータの置き場と流れを五年つくってきたデータエンジニアです。', limit: 10 }));
  assert.equal(matched.results.length, 10);
  for (const m of matched.results) {
    const page = json(await call(service, 'get_job', { id: m.id, offset: m.passage_offset, max_chars: 3000 }));
    assert.ok(page.text.length > 0);
  }
});
