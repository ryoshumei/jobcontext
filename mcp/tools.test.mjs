// Run: node --test mcp/tools.test.mjs
// The tool-handler boundary: what a model gets back from search_jobs, get_job and match_resume, over a made-up database that has the real tables (testdb.mjs).
// Each call goes through the tool's input schema first, exactly as the MCP SDK does before it runs a handler.
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeEmbedder } from '../vectors/fake.mjs';
import { createHarness } from './harness.mjs';
import { DatabaseSync, FIXTURE_JOBS, LONG_TEXT, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { EMBEDDING_MESSAGES, INDEX_UNAVAILABLE } = await import('./vectors.mjs');
const { openService } = await import('./service.mjs');
const { TITLE_NOTE_MAX } = await import('./config.mjs');
const { tmp, fx, open, call, text, json, t, idOf, order } = await createHarness();

// The id of the first fixture posting, worked out outside this code base (sha256 of the URL, first 5 bytes, base32 in lower case, after the 法人番号 and a hyphen).
const PEVLO_KEIRI = '0999000002001-dd671a3c2e34';

t('get_job returns the posting, its source URL and fetch date, the company facts and the text', async () => {
  const service = await open();
  const job = json(await call(service, 'get_job', { id: PEVLO_KEIRI }));
  assert.equal(job.id, PEVLO_KEIRI);
  assert.equal(job.title, '経理スタッフ（月次決算）');
  assert.equal(job.url, 'https://example.test/jobs/1');
  assert.equal(job.location, '東京都 練馬区');
  assert.equal(job.employment_type, '正社員');
  assert.equal(job.posted, '2026-09-01');
  assert.equal(job.fetched, '2026-10-10');
  assert.equal(job.source, 'hrmos');
  assert.deepEqual(job.company, { name: '架空建設株式会社', hojin_bango: '0999000002001', employees: 548, site_url: 'http://www.pevlo-kensetsu.example/' });
  assert.equal(job.credit, '出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成', 'the employee count is a gBizINFO value: one credit line for the answer');
  assert.equal(job.text, FIXTURE_JOBS[0][7]);
  assert.equal(job.text_chars, FIXTURE_JOBS[0][7].length);
  assert.equal(job.next_offset, null);
});

const LONG = idOf(11);

t('get_job pages a long text at line ends: next_offset carries on where the page stopped, and the pages add up to the whole text', async () => {
  const service = await open();
  const first = json(await call(service, 'get_job', { id: LONG }));
  assert.equal(first.text_chars, LONG_TEXT.length);
  assert.equal(first.offset, 0);
  assert.ok(first.text.length <= 8000 && first.text.length > 4000, `the default page is about 8,000 characters, not ${first.text.length}`);
  assert.ok(first.text.endsWith('\n'), 'a page ends at the end of a line');
  assert.equal(first.next_offset, first.text.length);

  let pages = [first], more = first.next_offset;
  while (more !== null) {
    const page = json(await call(service, 'get_job', { id: LONG, offset: more, max_chars: 5000 }));
    assert.equal(page.offset, more);
    assert.ok(page.text.length <= 5000);
    assert.equal(page.title, first.title, 'every page repeats the posting fields, so any page can be read alone');
    pages.push(page);
    more = page.next_offset;
    assert.ok(pages.length < 20, 'paging must end');
  }
  assert.equal(pages.map((p) => p.text).join(''), LONG_TEXT);
  assert.ok(pages.at(-1).text.endsWith('END-OF-LONG-TEXT\n'));
});

t('get_job says when the collector cut the text at its own size limit, and says nothing otherwise', async () => {
  const service = await open();
  assert.equal(json(await call(service, 'get_job', { id: LONG })).text_truncated, true);
  assert.ok(!('text_truncated' in json(await call(service, 'get_job', { id: PEVLO_KEIRI }))));
});

t('get_job: an offset past the end, a max_chars above the operator limit and a short limit are told to the model', async () => {
  const service = await open({ maxTextChars: 3000 });
  const past = await call(service, 'get_job', { id: LONG, offset: LONG_TEXT.length + 1 });
  assert.equal(past.isError, true);
  assert.match(text(past), new RegExp(`${LONG_TEXT.length} characters`));
  const big = await call(service, 'get_job', { id: LONG, max_chars: 3001 });
  assert.equal(big.isError, true);
  assert.match(text(big), /max_chars/);
  assert.match(text(big), /3000/);
  const small = json(await call(service, 'get_job', { id: LONG }));
  assert.ok(small.text.length <= 3000, 'the default page never exceeds the operator limit');
});

t('get_job: a malformed id and an unknown id are errors that say where ids come from', async () => {
  const service = await open();
  const malformed = await call(service, 'get_job', { id: 'not-an-id' });
  assert.equal(malformed.isError, true);
  assert.match(text(malformed), /search_jobs/);
  const unknown = await call(service, 'get_job', { id: '0999000002001-aaaaaaaaaaaa' });
  assert.equal(unknown.isError, true);
  assert.match(text(unknown), /No posting has the id 0999000002001-aaaaaaaaaaaa/);
  const otherCompany = await call(service, 'get_job', { id: PEVLO_KEIRI.replace('0999000002001', '0999000002002') });
  assert.equal(otherCompany.isError, true, 'the hash belongs to a company, so another company with the same hash is another (missing) posting');
});

t('get_job: a posting of a company that is not in companies, and a posting with no title, location or date, are served without those keys', async () => {
  const service = await open();
  const orphan = json(await call(service, 'get_job', { id: idOf(13) }));
  assert.deepEqual(orphan.company, { hojin_bango: '0999000000000' });
  assert.equal(orphan.title, '事務スタッフ');
  const bare = json(await call(service, 'get_job', { id: idOf(14) }));
  assert.ok(!('title' in bare) && !('location' in bare) && !('posted' in bare) && !('employment_type' in bare));
  assert.equal(bare.text, '経理補助のパート募集です。\n');
  const acme = json(await call(service, 'get_job', { id: idOf(8) }));
  assert.deepEqual(acme.company, { name: 'Acme Japan K.K.', hojin_bango: '0999000002005', site_url: 'https://acme.example/' }, 'no employee count is not shown as 0 or null; the careers site stands in for a missing registered homepage');
});

t('site_url is the first of the homepage in gBizINFO, the one in しょくばらぼ, then the careers site the finder resolved', async () => {
  const service = await open();
  const site = async (n) => json(await call(service, 'get_job', { id: idOf(n) })).company.site_url;
  assert.equal(site(0) instanceof Promise, true);
  assert.equal(await site(0), 'http://www.pevlo-kensetsu.example/'); // gBizINFO company_url wins over the careers site
  assert.equal(await site(2), 'https://torumi.example/'); // company_url
  assert.equal(await site(5), 'https://www.selmina.example/ja/'); // only しょくばらぼ has one
  assert.equal(await site(7), 'https://www.kvxsys.example/recruit/top/'); // only the careers finder has one: its final URL
});

t('ai_restricted postings are served by default and not served at all in public mode (a row with no verdict counts as restricted)', async () => {
  const restricted = idOf(9), noVerdict = idOf(10), plain = idOf(0);
  const beta = await open();
  assert.equal(json(await call(beta, 'get_job', { id: restricted })).title, 'ZETAUNIQUE エンジニア');
  assert.equal(json(await call(beta, 'get_job', { id: noVerdict })).title, 'クラウドアーキテクト');

  const pub = await open({ aiRestricted: 'exclude' });
  for (const id of [restricted, noVerdict]) {
    const r = await call(pub, 'get_job', { id });
    assert.equal(r.isError, true);
    assert.match(text(r), /No posting has the id/, 'a withheld posting looks the same as one that does not exist');
  }
  assert.equal(json(await call(pub, 'get_job', { id: plain })).title, '経理スタッフ（月次決算）');
});

t('an id comes from the posting\'s key, not its rowid: it opens the same posting in a database that was reloaded in another order, and after a vacuum', async () => {
  const rowidOf = (file) => { const db = new DatabaseSync(file, { readOnly: true }); const r = db.prepare('SELECT rowid AS rid FROM jobs WHERE final_url = ?').get(FIXTURE_JOBS[11][1]).rid; db.close(); return r; };
  const reloaded = await makeFixtureDb(join(tmp.dir, 'reloaded'), { withVectors: false, jobs: [...FIXTURE_JOBS].reverse() });
  assert.notEqual(rowidOf(reloaded.path), rowidOf(fx.path), 'the reload put the posting at another rowid, or this test proves nothing');
  const service = await open({ db: reloaded.path });
  assert.equal(json(await call(service, 'get_job', { id: LONG })).url, FIXTURE_JOBS[11][1]);

  const copy = join(tmp.dir, 'vacuumed.sqlite');
  copyFileSync(fx.path, copy);
  const rw = new DatabaseSync(copy);
  rw.exec('DELETE FROM jobs WHERE rowid < 6');
  rw.exec('VACUUM');
  rw.close();
  const vacuumed = await open({ db: copy });
  assert.equal(json(await call(vacuumed, 'get_job', { id: LONG })).title, '現場監督（長文）');
});

t('search_jobs: a keyword of three or more characters finds postings by title and text, titles first, each with id, title, company, location, employment type, URL and a snippet', async () => {
  const service = await open();
  const found = json(await call(service, 'search_jobs', { query: 'エンジニア' }));
  assert.equal(found.more, false);
  const titles = found.results.map((r) => r.title);
  assert.deepEqual(titles.slice(0, 3).sort(), ['AIエンジニア', 'ZETAUNIQUE エンジニア', 'ネットワークエンジニア'], 'the three titles that hold the word come before the one that only mentions it in the text');
  assert.equal(titles[3], 'プロジェクトマネージャー');
  assert.equal(titles.length, 4);

  const textHit = found.results[3];
  assert.deepEqual(Object.keys(textHit).sort(), ['company', 'employment_type', 'fetched', 'id', 'location', 'snippet', 'title', 'url']);
  assert.equal(textHit.id, idOf(18));
  assert.equal(textHit.company, 'ＫＶＸ情報システム株式会社');
  assert.equal(textHit.location, '東京都 板橋区');
  assert.equal(textHit.employment_type, '正社員');
  assert.equal(textHit.url, 'https://careers.kvxsys.example/jobs/19');
  assert.match(textHit.snippet, /エンジニア/, 'the snippet is cut around the match');

  const titleOnly = found.results.find((r) => r.title === 'AIエンジニア');
  assert.ok(titleOnly.snippet.startsWith('生成AIを活用した'), 'a posting that matches in the title only shows the beginning of its text');
});

const titles = (found) => found.results.map((r) => r.title).sort();

t('search_jobs: the company filter takes part of a name (width, case and 株式会社 do not matter) or a 法人番号', async () => {
  const service = await open();
  const search = async (args) => json(await call(service, 'search_jobs', { query: 'python', ...args }));
  assert.deepEqual(titles(await search({})), ['AIエンジニア', 'Data Engineer', '営業企画マネージャー']);
  assert.deepEqual(titles(await search({ company: 'トルミ' })), ['Data Engineer', '営業企画マネージャー']);
  assert.deepEqual(titles(await search({ company: 'トルミ自動車株式会社' })), ['Data Engineer', '営業企画マネージャー']);
  assert.deepEqual(titles(await search({ company: '株式会社セルミナグループ' })), ['AIエンジニア']);
  assert.deepEqual(titles(await search({ company: '0999000002004' })), ['AIエンジニア']);
  assert.deepEqual(titles(await search({ company: ' ０９９９０００００２００４ ' })), ['AIエンジニア'], 'full-width digits and blanks around the number do not matter');
  const wide = json(await call(service, 'search_jobs', { query: 'エンジニア', company: 'kvx' })); // ＫＶＸ情報システム株式会社 is written in full-width letters
  assert.deepEqual(titles(wide), ['ネットワークエンジニア', 'プロジェクトマネージャー']);
});

t('search_jobs: a company that matches nothing, or too much, is an error that says what to try', async () => {
  const service = await open();
  const none = await call(service, 'search_jobs', { query: 'python', company: 'カフィロ' });
  assert.equal(none.isError, true);
  assert.match(text(none), /カフィロ/);
  assert.match(text(none), /法人番号/);
  const noNumber = await call(service, 'search_jobs', { query: 'python', company: '0999000006002' });
  assert.equal(noNumber.isError, true);
  const empty = await call(service, 'search_jobs', { query: 'python', company: '株式会社' });
  assert.equal(empty.isError, true, 'only a legal form is not a name');
  const crowd = Array.from({ length: 120 }, (_, n) => [`0999000006${101 + n}`, `共通名${n}株式会社`, 100, null, null, null, null]);
  const jobs = crowd.map(([id], n) => [id, `https://crowd.example/${n}`, 'html', `求人${n}`, null, null, null, 'クラウド基盤の運用']);
  const { path } = await makeFixtureDb(join(tmp.dir, 'crowd'), { withVectors: false, companies: crowd, jobs });
  const tooMany = await call(await open({ db: path }), 'search_jobs', { query: 'クラウド', company: '共通名' });
  assert.equal(tooMany.isError, true);
  assert.match(text(tooMany), /120 companies/);
  assert.match(text(tooMany), /法人番号/);
  assert.equal(json(await call(await open({ db: path }), 'search_jobs', { query: 'クラウド', company: '共通名119株式会社' })).results.length, 1, 'a name that names one company works in the same database');
});

t('search_jobs: sources narrows to the collectors named (any case); an unknown source lists the real ones', async () => {
  const service = await open();
  const only = json(await call(service, 'search_jobs', { query: 'エンジニア', sources: ['Workday'] }));
  assert.deepEqual(titles(only), ['AIエンジニア']);
  const two = json(await call(service, 'search_jobs', { query: 'エンジニア', sources: ['workday', 'jposting'] }));
  assert.deepEqual(titles(two), ['AIエンジニア', 'ネットワークエンジニア', 'プロジェクトマネージャー']);
  const unknown = await call(service, 'search_jobs', { query: 'エンジニア', sources: ['nosuchboard'] });
  assert.equal(unknown.isError, true);
  assert.match(text(unknown), /nosuchboard/);
  assert.match(text(unknown), /greenhouse, hrmos, html, jposting, workday/, 'the sources of this database, so the model can pick one');
});

t('search_jobs: limit caps the list and `more` says whether the cap cut something off', async () => {
  const service = await open();
  const two = json(await call(service, 'search_jobs', { query: 'エンジニア', limit: 2 }));
  assert.equal(two.results.length, 2);
  assert.equal(two.more, true);
  const exact = json(await call(service, 'search_jobs', { query: 'エンジニア', limit: 4 }));
  assert.equal(exact.results.length, 4);
  assert.equal(exact.more, false);
  const small = await open({ maxResults: 3 });
  const over = await call(small, 'search_jobs', { query: 'エンジニア', limit: 4 });
  assert.equal(over.isError, true);
  assert.match(text(over), /limit/);
  assert.equal(json(await call(small, 'search_jobs', { query: 'エンジニア' })).results.length, 3, 'the default never exceeds the operator limit');
});

t('search_jobs: postings of sites that bar AI crawlers are found by default and not at all in public mode', async () => {
  const beta = await open();
  assert.deepEqual(titles(json(await call(beta, 'search_jobs', { query: 'ZETAUNIQUE' }))), ['ZETAUNIQUE エンジニア', 'クラウドアーキテクト']);
  const pub = await open({ aiRestricted: 'exclude' });
  assert.deepEqual(json(await call(pub, 'search_jobs', { query: 'ZETAUNIQUE' })).results, []);
  assert.deepEqual(titles(json(await call(pub, 'search_jobs', { query: 'エンジニア' }))), ['AIエンジニア', 'ネットワークエンジニア', 'プロジェクトマネージャー']);
});


t('search_jobs: a two-character term (経理) finds titles first, then postings that only mention it, without the trigram index', async () => {
  const service = await open();
  const found = json(await call(service, 'search_jobs', { query: '経理' }));
  // J1 and J16 have it in the title (the same title: without the search index the older row comes first, with it the one whose text has the term more often), then J2, J10 (restricted, served by default) and J15 (no title) hold it in their text
  assert.deepEqual(order(found).slice(0, 2).sort(), [0, 15].map(idOf).sort());
  assert.deepEqual(order(found).slice(2).sort(), [1, 9, 14].map(idOf).sort());
  assert.equal(found.more, false);
  const textOnly = found.results.find((r) => r.id === idOf(1));
  assert.match(textOnly.snippet, /経理部門との連携/, 'the snippet is cut around the two-character term');
});

t('search_jobs: a posting with the term in its title comes before one that only mentions it, however often: 40 mentions in the text do not outrank one in the title', async () => {
  const jobs = [...FIXTURE_JOBS,
    ['0999000002001', 'https://rank.example/1', 'hrmos', '事務補助', '東京都', '正社員', null, `${'帳簿の確認をお願いします。\n'.repeat(40)}`],
    ['0999000002001', 'https://rank.example/2', 'hrmos', '帳簿係', '東京都', '正社員', null, 'ご応募をお待ちしています。\n']];
  const { path } = await makeFixtureDb(join(tmp.dir, 'rank'), { withVectors: false, jobs });
  const found = json(await call(await open({ db: path }), 'search_jobs', { query: '帳簿' }));
  assert.deepEqual(found.results.map((r) => r.title), ['帳簿係', '事務補助'], 'the title first, then the text');
  const both = json(await call(await open({ db: path }), 'search_jobs', { query: '帳簿 確認' }));
  assert.deepEqual(both.results.map((r) => r.title), ['事務補助'], 'with a second term only the posting that has both is left');
});

t('search_jobs: a title that ENDS in the term is found too (法人営業 for 営業), and so is a posting that only has it in the text', async () => {
  const service = await open();
  const found = json(await call(service, 'search_jobs', { query: '営業' }));
  assert.deepEqual(order(found).slice(0, 2).sort(), [2, 3].map(idOf).sort(), '法人営業 and 営業企画マネージャー, the two with the term in the title, come first (in either order: the one that says it more often may lead)');
  assert.equal(order(found)[2], idOf(7), 'then the text-only ネットワークエンジニア');
  assert.equal(found.results.length, 3);
});

t('search_jobs: a rare two-character term is found in the text of long postings too', async () => {
  const service = await open();
  const found = json(await call(service, 'search_jobs', { query: '溶接' }));
  assert.deepEqual(order(found), [1, 11].map(idOf));
  assert.match(found.results[1].snippet, /溶接検査/);
});

t('search_jobs: every term must occur, short ones and long ones together', async () => {
  const service = await open();
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '経理 東京' }))), [0, 1].map(idOf));
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '東京 経理' }))), [0, 1].map(idOf), 'the order of the terms does not change what is found');
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '月次決算 東京' }))), [0].map(idOf), 'a long term picks the postings, the short one is checked on them');
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '月次決算 経理' }))).sort(), [0, 15].map(idOf).sort());
  assert.deepEqual(json(await call(service, 'search_jobs', { query: '経理 ぬるぽ' })).results, []);
});

t('search_jobs: a term of two letters or digits (AI) must stand alone: "maintain", "email" and "available" are not AI', async () => {
  const service = await open();
  for (const query of ['AI', 'ai', 'ＡＩ']) {
    const found = json(await call(service, 'search_jobs', { query }));
    assert.equal(order(found)[0], idOf(5), `${query}: the title hit comes first`);
    assert.deepEqual(order(found).slice(1).sort(), [3, 4, 25].map(idOf).sort(), `${query}: then the postings that use the word (one of them in full-width letters, ＡＩ), and no other`);
  }
  const lowered = json(await call(service, 'search_jobs', { query: 'email' }));
  assert.deepEqual(order(lowered).sort(), [4, 6].map(idOf).sort(), 'a longer term is a plain substring search, as for Japanese');
});

t('search_jobs: quotes keep a phrase together, other spaces separate terms, full-width spaces and quotes count', async () => {
  const service = await open();
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '"data engineer"' }))), [4].map(idOf));
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '"engineer data"' }))), []);
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: 'engineer data' }))), [4].map(idOf), 'unquoted, the words may come in any order and place');
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '“data engineer”　python' }))), [4].map(idOf));
  assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '「経理」' }))).sort(), [0, 15, 1, 9, 14].map(idOf).sort());
});

t('search_jobs: a query the tool cannot use comes back as an error that says what to change', async () => {
  const service = await open();
  const one = await call(service, 'search_jobs', { query: 'C' });
  assert.equal(one.isError, true);
  assert.match(text(one), /single character/);
  assert.match(text(one), /C言語/);
  const mixed = await call(service, 'search_jobs', { query: 'python R' });
  assert.equal(mixed.isError, true, 'one term of one character spoils the query: it would match everything');
  const blank = await call(service, 'search_jobs', { query: '   ' });
  assert.equal(blank.isError, true);
  assert.match(text(blank), /no search terms/);
  const many = await call(service, 'search_jobs', { query: 'aa bb cc dd ee ff gg hh ii' });
  assert.equal(many.isError, true);
  assert.match(text(many), /at most 8/);
  const long = await call(service, 'search_jobs', { query: 'x'.repeat(61) });
  assert.equal(long.isError, true);
  assert.match(text(long), /60 characters/);
  const tooLong = await call(service, 'search_jobs', { query: 'あ'.repeat(201) });
  assert.equal(tooLong.isError, true, 'the schema bounds the whole query');
  const repeated = await call(service, 'search_jobs', { query: `経理 ${'0'.repeat(25)}` });
  assert.equal(repeated.isError, true, 'a term that is one character repeated is the one query whose cost has no limit');
  assert.match(text(repeated), /one character repeated 25 times/);
  const broad = await call(service, 'search_jobs', { query: [0x4e00, 0x4e40, 0x4e80].map((from) => Array.from({ length: 40 }, (_, k) => String.fromCodePoint(from + k)).join('')).join(' ') });
  assert.equal(broad.isError, true, 'three phrases of 40 characters');
  assert.match(text(broad), /120 characters.*at most 100/);
});

t('search_jobs: nothing found is an empty list, not an error', async () => {
  const service = await open();
  assert.deepEqual(json(await call(service, 'search_jobs', { query: '存在しない職種名' })), { total: 0, offset: 0, results: [], more: false });
});

t('search_jobs: the snippet skips the lines that only repeat the title and shows the sentence that mentions the term', async () => {
  const service = await open();
  const found = json(await call(service, 'search_jobs', { query: 'アナリスト' }));
  assert.equal(found.results.length, 1);
  assert.match(found.results[0].snippet, /アナリストが意思決定/);
  assert.doesNotMatch(found.results[0].snippet, /・データアナリスト/);
  const titleOnly = json(await call(service, 'search_jobs', { query: 'データアナリスト' }));
  assert.equal(titleOnly.results.length, 1);
  assert.doesNotMatch(titleOnly.results[0].snippet, /データアナリスト/, 'only the title holds the term, so the snippet is the start of the page without the title echo');
  assert.ok(titleOnly.results[0].snippet.startsWith('・正社員'));
});

t('search_jobs: a snippet is about snippetChars long, shows cut ends as …, and cuts around the term wherever it sits in a long text', async () => {
  const service = await open({ snippetChars: 60 });
  const found = json(await call(service, 'search_jobs', { query: '圧力容器' }));
  const snip = found.results[0].snippet;
  assert.ok(snip.length <= 62, `${snip.length} characters`);
  assert.ok(snip.startsWith('…') && snip.endsWith('…'));
  assert.match(snip, /圧力容器/);
  const start = json(await call(service, 'search_jobs', { query: '現場監督' }));
  assert.ok(!start.results[0].snippet.startsWith('…'), 'a snippet from the beginning of the text has no cut start');
});

const ACCOUNTING_PROFILE = '決算書作成・仕訳入力・税務申告補助・年次決算・月次決算を5年担当した経理です。簿記2級、東京希望。';

t('match_resume: the postings closest to a profile come back best first with a score and the passage that matched', async () => {
  const service = await open();
  const found = json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE }));
  assert.ok(found.results.length > 3 && found.results.length <= 10, 'the default list');
  assert.deepEqual(found.results.slice(0, 2).map((r) => r.title), ['経理スタッフ（月次決算）', '経理スタッフ（大阪支店 月次決算）'], 'the two accounting postings lead');
  const scores = found.results.map((r) => r.score);
  assert.deepEqual([...scores].sort((a, b) => b - a), scores, 'best first');
  assert.ok(scores.every((s) => s > 0 && s <= 1));
  const top = found.results[0];
  assert.deepEqual(Object.keys(top).sort(), ['company', 'date_posted', 'employment_type', 'fetched', 'id', 'location', 'passage', 'passage_offset', 'score', 'title', 'url']);
  assert.equal(top.company, '架空建設株式会社');
  assert.match(top.passage, /月次決算/);
  assert.equal(top.passage_offset, 0);
  assert.equal(json(await call(service, 'get_job', { id: top.id })).title, top.title, 'the id opens with get_job');
});

t('match_resume: the profile is embedded as a query, as it was written, and nothing but the profile is sent', async () => {
  const embedder = createFakeEmbedder();
  const service = await open({}, { embedder });
  await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE });
  assert.deepEqual(embedder.calls.map((c) => ({ task: c.task, texts: c.texts, titles: c.titles })), [{ task: 'RETRIEVAL_QUERY', texts: [ACCOUNTING_PROFILE], titles: [null] }]);
});

t('match_resume: a profile is embedded at every call and nothing of it is kept, however often the same one is asked (the server keeps no resume content, and a vector made from one is as much of it as an embedding is)', async () => {
  const embedder = createFakeEmbedder();
  const service = await open({}, { embedder });
  const first = json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE, limit: 25 }));
  const narrowed = json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE, company: 'kvx', limit: 25 }));
  const again = json(await call(service, 'match_resume', { resume: `${ACCOUNTING_PROFILE}\n`, limit: 25 }));
  assert.equal(embedder.calls.length, 3, 'three asks, three paid calls: the vector of a profile does not outlive the call');
  assert.deepEqual(again, first);
  const ofKvx = first.results.filter((r) => r.company === 'ＫＶＸ情報システム株式会社').map((r) => r.id);
  assert.ok(ofKvx.length >= 2 && narrowed.results.length >= ofKvx.length);
  assert.deepEqual(narrowed.results.map((r) => r.id).slice(0, ofKvx.length), ofKvx, 'the same ranking, narrowed (and it reaches further down for the company)');
});

t('match_resume: passage_offset says where in the posting the best-matching part starts, and get_job can read it from there', async () => {
  const service = await open();
  const profile = '圧力容器の溶接検査とX線透過試験の資格を持つ方を歓迎します。圧力容器の溶接検査とX線透過試験の資格。';
  const found = json(await call(service, 'match_resume', { resume: profile, limit: 25 }));
  const hit = found.results.find((r) => r.id === LONG);
  assert.ok(hit, 'the long posting is among the matches');
  assert.ok(hit.passage_offset > 3000, `the matching part is deep in the text, not at the start (${hit.passage_offset})`);
  const page = json(await call(service, 'get_job', { id: LONG, offset: hit.passage_offset, max_chars: 3000 }));
  assert.match(page.text, /圧力容器の溶接検査/, 'reading from passage_offset reaches the sentence that matched');
  assert.ok(page.text.startsWith(hit.passage.replace(/^…/, '').replace(/…$/, '').split(' / ')[0]));
});

t('match_resume: company and sources narrow the matches before they are ranked, like in search_jobs', async () => {
  const service = await open();
  const kvx = json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE, company: 'kvx' }));
  assert.deepEqual(kvx.results.map((r) => r.company), Array(kvx.results.length).fill('ＫＶＸ情報システム株式会社'));
  assert.ok(kvx.results.length >= 2, 'the k best of the allowed postings, not the matches that happen to be KVX among the best overall');
  const hrmos = json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE, sources: ['HRMOS'], limit: 25 }));
  assert.ok(hrmos.results.length > 0);
  for (const r of hrmos.results) assert.equal(json(await call(service, 'get_job', { id: r.id })).source, 'hrmos');
  const none = await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE, company: 'ミラクバ' });
  assert.equal(none.isError, true);
  assert.match(text(none), /ミラクバ/);
});

t('match_resume: limit caps the list; the operator limit caps limit', async () => {
  const service = await open({ maxResults: 4 });
  assert.equal(json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE, limit: 2 })).results.length, 2);
  assert.equal(json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE })).results.length, 4);
  const over = await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE, limit: 5 });
  assert.equal(over.isError, true);
});

t('match_resume: postings of sites that bar AI crawlers follow the operator setting, and the model cannot change it or any other filter of the vector layer', async () => {
  const profile = 'ZETAUNIQUE restricted posting. 経理の知識がある方。';
  const beta = await open();
  const served = json(await call(beta, 'match_resume', { resume: profile, limit: 25 }));
  assert.ok(served.results.some((r) => r.title === 'ZETAUNIQUE エンジニア'), 'embedded, and served by default');
  const pub = await open({ aiRestricted: 'exclude' });
  const withheld = json(await call(pub, 'match_resume', { resume: profile, limit: 25 }));
  assert.ok(withheld.results.length > 0);
  assert.ok(!withheld.results.some((r) => r.title === 'ZETAUNIQUE エンジニア' || r.title === 'クラウドアーキテクト'), 'public mode: neither the restricted row nor the one with no verdict');

  for (const extra of [{ aiRestricted: true }, { where: '1 = 1' }, { chunkChars: 200 }, { filter: { aiRestricted: true } }, { params: [] }, { k: 500 }]) {
    const refused = await call(pub, 'match_resume', { resume: profile, ...extra });
    assert.equal(refused.isError, true, `${JSON.stringify(extra)} is not an argument`);
    assert.match(text(refused), /Unrecognized key/);
  }
});

t('match_resume: an empty profile, a profile over the limit, and a profile of only blanks are errors the model can read', async () => {
  const service = await open({ maxResumeChars: 100 });
  assert.equal((await call(service, 'match_resume', { resume: '' })).isError, true);
  const blank = await call(service, 'match_resume', { resume: '   \n  ' });
  assert.equal(blank.isError, true);
  assert.match(text(blank), /empty/);
  const long = await call(service, 'match_resume', { resume: 'あ'.repeat(101) });
  assert.equal(long.isError, true);
  assert.match(text(long), /resume/);
  assert.match(text(long), /100/);
});

t('match_resume: when the database has no vectors of the embedder\'s model the tool says so and the other tools still work', async () => {
  const bare = await makeFixtureDb(join(tmp.dir, 'no-vectors'), { withVectors: false });
  const service = await open({ db: bare.path });
  const r = await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE });
  assert.equal(r.isError, true);
  assert.match(text(r), /no vectors of fake-hash/);
  assert.match(text(r), /vectors\/build\.mjs/);
  assert.equal(json(await call(service, 'search_jobs', { query: '経理' })).results.length, 5);

  const other = await open({}, { embedder: createFakeEmbedder({ model: 'fake-other', dim: 32 }) });
  const mismatch = await call(other, 'match_resume', { resume: ACCOUNTING_PROFILE });
  assert.equal(mismatch.isError, true);
  assert.match(text(mismatch), /fake-hash, 64 dimensions/, 'it says which vectors the file does have');

  const without = await open({}, { embedder: null });
  const unset = await call(without, 'match_resume', { resume: ACCOUNTING_PROFILE });
  assert.equal(unset.isError, true);
  assert.match(text(unset), /no embedding model/);
});

t('match_resume: a vector index that cannot be opened (tables of an older version) is one fixed message for the model, and the detail goes to the log', async () => {
  const old = join(tmp.dir, 'old-vectors.sqlite');
  copyFileSync(fx.path, old);
  const rw = new DatabaseSync(old);
  rw.exec('DROP TABLE chunk_vectors; DROP TABLE job_chunks');
  rw.exec(`CREATE TABLE chunk_vectors (model TEXT, dim INTEGER, hash TEXT, vec BLOB, tokens INTEGER, PRIMARY KEY (model, dim, hash));
    CREATE TABLE job_chunks (hojin_bango TEXT, final_url TEXT, chunk_idx INTEGER, start_char INTEGER, end_char INTEGER, hash TEXT, PRIMARY KEY (hojin_bango, final_url, chunk_idx))`);
  rw.close();
  const logs = [];
  const service = await open({ db: old }, { log: (m) => logs.push(m) });
  const r = await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE });
  assert.equal(r.isError, true);
  assert.equal(text(r), INDEX_UNAVAILABLE);
  assert.doesNotMatch(text(r), /recipe|older version|build\.mjs/);
  assert.match(logs.join('\n'), /older version/, 'the operator reads why');
  assert.equal(json(await call(service, 'search_jobs', { query: '経理' })).results.length > 0, true);
});

t('match_resume: an embedder that fails with an error nobody classified gives the model the fixed "could not be embedded" message, no stack trace and none of the error\'s words, and the next call may succeed', async () => {
  let failures = 1;
  const real = createFakeEmbedder();
  const flaky = { model: real.model, dim: real.dim, embed: async (...args) => { if (failures-- > 0) throw new Error('boom: internal detail 503'); return real.embed(...args); } };
  const service = await open({}, { embedder: flaky });
  const first = await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE });
  assert.equal(first.isError, true);
  assert.equal(text(first), EMBEDDING_MESSAGES.other);
  assert.doesNotMatch(text(first), /boom|503|\n\s+at /);
  assert.ok(json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE })).results.length > 0);
});

t('match_resume: a posting whose text changed after it was embedded is left out, because its score belongs to the old text', async () => {
  const copy = join(tmp.dir, 'edited.sqlite');
  copyFileSync(fx.path, copy);
  const rw = new DatabaseSync(copy);
  rw.prepare('UPDATE jobs SET text = ? WHERE final_url = ?').run(FIXTURE_JOBS[0][7].replace('年次決算', '年次の決算'), FIXTURE_JOBS[0][1]);
  rw.close();
  const service = await open({ db: copy });
  const found = json(await call(service, 'match_resume', { resume: ACCOUNTING_PROFILE, limit: 25 }));
  assert.ok(!found.results.some((r) => r.id === PEVLO_KEIRI));
  assert.ok(found.results.length > 3);
});

t('the model never sees SQL: query, company and sources are data, whatever they hold', async () => {
  const service = await open();
  const hostile = ['" OR 1=1 --', "'; DROP TABLE jobs; --", '* NEAR(a b) AND title:x', '%', '_', 'a" OR "b', ')(', '\u0000', '\\'];
  for (const word of hostile) {
    for (const args of [{ query: `${word}xx` }, { query: `経理 ${word}xx` }, { query: 'python', company: word.length > 1 ? word : 'xx' }, { query: 'python', sources: [word] }]) {
      const r = await call(service, 'search_jobs', args);
      assert.ok(r.isError === true ? /^(No company|Unknown source|The term|The query|The company)/.test(text(r)) : Array.isArray(JSON.parse(text(r)).results), `${JSON.stringify(args)} -> ${text(r).slice(0, 100)}`);
    }
  }
  assert.equal(json(await call(service, 'search_jobs', { query: '経理' })).results.length, 5, 'the table is still there');
});

t('search_jobs: among postings that only have a two-character term in the text, the ones that use it most come first', async () => {
  const service = await open();
  const found = json(await call(service, 'search_jobs', { query: '検査' }));
  const ids = order(found);
  assert.equal(ids[0], idOf(21), 'six mentions in a short page beat one in a long page, although the long page is earlier in the database');
  assert.deepEqual(ids.slice().sort(), [1, 11, 20, 21].map(idOf).sort());
});

t.legacy('search_jobs: a short term that is too common to look up through the index of the postings (or an index that cannot be listed) is found by reading texts, with the same result as the index', async () => {
  const viaIndex = await open();
  const viaScan = await open({}, { tuning: { maxFtsDocs: 0 } });
  const tooManyGrams = await open({}, { tuning: { maxGrams: 1 } });
  for (const query of ['経理', '営業', '溶接', '検査', 'AI', 'ai', '経理 東京', '東京 営業', '月次 決算', '人事', 'qz', 'ぬる']) {
    const expected = json(await call(viaIndex, 'search_jobs', { query, limit: 25 }));
    for (const [name, service] of [['scan', viaScan], ['too many trigrams', tooManyGrams]]) {
      const got = json(await call(service, 'search_jobs', { query, limit: 25 }));
      assert.deepEqual(order(got).slice().sort(), order(expected).slice().sort(), `${query}: ${name} finds the same postings`);
      assert.equal(got.more, expected.more);
    }
  }
});

t('a database made by an older loader of the operator (a column the tools read is missing) is refused at start, naming the column and what to run', async () => {
  const old = join(tmp.dir, 'old.sqlite');
  const db = new DatabaseSync(old);
  db.exec(`CREATE TABLE companies (hojin_bango TEXT PRIMARY KEY, name TEXT); CREATE TABLE careers (hojin_bango TEXT PRIMARY KEY, site_url TEXT);
    CREATE TABLE jobs (hojin_bango TEXT, final_url TEXT, title TEXT, text TEXT); CREATE VIRTUAL TABLE jobs_fts USING fts5(title, text);`);
  db.close();
  await assert.rejects(openService({ db: old }), (e) => e.name === 'StartupError' && /table jobs has no column .*ai_restricted/.test(e.message) && /older loader of the main database/.test(e.message));
  await assert.rejects(openService({ db: join(tmp.dir, 'absent.sqlite') }), (e) => e.name === 'StartupError' && /cannot open/.test(e.message));
});

t('search_jobs: company, sources and public mode apply to two-character terms as well, whichever way the text is searched', async () => {
  const viaIndex = await open();
  const viaScan = await open({}, { tuning: { maxFtsDocs: 0 } });
  const pubIndex = await open({ aiRestricted: 'exclude' });
  const pubScan = await open({ aiRestricted: 'exclude' }, { tuning: { maxFtsDocs: 0 } });
  for (const service of [viaIndex, viaScan]) {
    assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '営業', company: 'トルミ' }))).sort(), [2, 3].map(idOf).sort());
    assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '営業', company: 'kvx' }))), [7].map(idOf), 'a text-only match of that company');
    assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '経理', sources: ['hrmos'] }))).sort(), [0, 1, 14, 15].map(idOf).sort());
    assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '経理', sources: ['engage'] }))), [9].map(idOf));
    assert.deepEqual(order(json(await call(service, 'search_jobs', { query: '経理', company: 'セルミナ' }))), [9].map(idOf));
    assert.deepEqual(json(await call(service, 'search_jobs', { query: 'ai', company: 'セルミナ', sources: ['hrmos'] })).results, []);
  }
  for (const service of [pubIndex, pubScan]) {
    const found = order(json(await call(service, 'search_jobs', { query: '経理' })));
    assert.ok(!found.includes(idOf(9)), 'public mode: the restricted posting that has 経理 in its text is not found');
    assert.deepEqual(found.sort(), [0, 1, 14, 15].map(idOf).sort());
    assert.deepEqual(json(await call(service, 'search_jobs', { query: 'ZETAUNIQUE' })).results, []);
    assert.deepEqual((await call(service, 'search_jobs', { query: '経理', sources: ['engage'] })).isError, true, 'a source that has only restricted postings does not exist in public mode');
  }
});

t('search_jobs: a search that reads too many candidates before it has enough stops and says so in `partial`; `more` stays false because it only means "more matched than limit"', async () => {
  const service = await open({}, { tuning: { maxExamined: 2 } });
  const found = json(await call(service, 'search_jobs', { query: 'エンジニア', limit: 10 }));
  assert.equal(found.results.length, 2);
  assert.equal(found.partial, true);
  assert.equal(found.more, false, 'nothing is known about limit here: the budget ended the search');
  const exact = json(await call(await open({}, { tuning: { maxExamined: 2 } }), 'search_jobs', { query: 'エンジニア', limit: 1 }));
  assert.deepEqual({ n: exact.results.length, more: exact.more, partial: exact.partial }, { n: 1, more: true, partial: undefined }, 'when limit is exceeded the answer is simply "more"');
  assert.ok(!('partial' in json(await call(await open(), 'search_jobs', { query: 'エンジニア' }))), 'a complete search has no partial key');
});

t('two postings whose URLs share a hash (found by a birthday search: 12 hex characters collide once in about 20 million URLs): public mode does not count or mention the hidden one', async () => {
  const A = 'https://collide.example/jobs/8902644', B = 'https://collide.example/jobs/16954968';
  const jobs = [...FIXTURE_JOBS,
    ['0999000002002', A, 'workday', '衝突テストA 組立工', '長野県', '正社員', null, 'COLLIDEWORD 組立ラインの作業。\n'],
    ['0999000002002', B, 'workday', '衝突テストB 検査員', '長野県', '正社員', null, 'COLLIDEWORD 検査ラインの作業。\n', { ai_restricted: 1 }]];
  const { path } = await makeFixtureDb(join(tmp.dir, 'collide'), { withVectors: false, jobs });
  const id = jobId('0999000002002', A);
  assert.equal(id, jobId('0999000002002', B), 'the two URLs do share an id');

  const pub = await open({ db: path, aiRestricted: 'exclude' });
  assert.equal(json(await call(pub, 'get_job', { id })).title, '衝突テストA 組立工', 'only A is visible, so the id is A\'s');
  assert.deepEqual(json(await call(pub, 'search_jobs', { query: 'COLLIDEWORD' })).results.map((r) => r.id), [id]);

  const beta = await open({ db: path });
  const both = await call(beta, 'get_job', { id });
  assert.equal(both.isError, true, 'with both visible the id cannot be told apart, and the tool says so instead of guessing');
  assert.match(text(both), /2 postings/);
});

t('the bounds hold inside the handlers, not only in the schema the SDK checks first: nothing out of range reaches the database or the paid embedder', async () => {
  const embedder = createFakeEmbedder();
  const service = await open({ maxResults: 5, maxTextChars: 1000, maxResumeChars: 300 }, { embedder });
  const direct = (name, args) => service.tools[name].handler(args);
  const cases = [
    ['search_jobs', { query: 'エンジニア', limit: 6 }, /limit/], ['search_jobs', { query: 'エンジニア', limit: 0 }, /limit/], ['search_jobs', { query: 'エンジニア', limit: 1.5 }, /limit/],
    ['search_jobs', { query: 'x'.repeat(201) }, /query/], ['search_jobs', { query: '' }, /query/], ['search_jobs', { query: 'エンジニア', sources: Array(11).fill('hrmos') }, /sources/],
    ['search_jobs', { query: 'エンジニア', company: 'あ'.repeat(101) }, /company/], ['search_jobs', { query: 'エンジニア', where: '1 = 1' }, /where/],
    ['get_job', { id: PEVLO_KEIRI, max_chars: 1001 }, /max_chars/], ['get_job', { id: PEVLO_KEIRI, max_chars: 10 }, /max_chars/], ['get_job', { id: PEVLO_KEIRI, offset: -1 }, /offset/],
    ['get_job', { id: 'x'.repeat(101) }, /id/], ['get_job', {}, /id/],
    ['match_resume', { resume: 'あ'.repeat(301) }, /resume/], ['match_resume', { resume: 'ok', limit: 6 }, /limit/], ['match_resume', { resume: 'ok', aiRestricted: true }, /aiRestricted/],
    ['search_jobs', undefined, /query/], ['search_jobs', null, /query|arguments/], ['get_job', 'text', /arguments|id/],
  ];
  for (const [name, args, field] of cases) {
    const r = await direct(name, args);
    assert.equal(r.isError, true, `${name} ${JSON.stringify(args)?.slice(0, 60)}`);
    assert.match(text(r), /^Invalid arguments for /);
    assert.match(text(r), field);
  }
  assert.equal(embedder.calls.length, 0, 'the paid embedder was not called');
  assert.equal(json(await direct('search_jobs', { query: 'エンジニア', limit: 5 })).results.length, 4, 'the limits themselves are fine');
  assert.equal(json(await direct('get_job', { id: PEVLO_KEIRI, max_chars: 1000 })).text_chars > 0, true);
});

t('get_job: an offset inside a surrogate pair starts the page at the pair, and the answer says where the page starts', async () => {
  const KICHI = String.fromCodePoint(0x20BB7); // 𠮷: two UTF-16 units
  const line = `${KICHI}の字を店名に使う架空のパン屋で、店長を募集します。\n`;
  const jobs = [...FIXTURE_JOBS, ['0999000002002', 'https://astral.example/1', 'workday', `${KICHI}の字の架空店 店長`, '東京都', '正社員', null, line.repeat(10)]];
  const { path } = await makeFixtureDb(join(tmp.dir, 'astral'), { withVectors: false, jobs });
  const service = await open({ db: path });
  const id = jobId('0999000002002', 'https://astral.example/1');
  const first = json(await call(service, 'get_job', { id, offset: 1 }));
  assert.equal(first.offset, 0, 'offset 1 is the second half of the first character');
  assert.ok(first.text.startsWith(KICHI));
  const third = json(await call(service, 'get_job', { id, offset: 3 * line.length + 1, max_chars: 200 }));
  assert.equal(third.offset, 3 * line.length);
  assert.ok(third.text.startsWith(KICHI));
  assert.doesNotMatch(third.text, /^[\uDC00-\uDFFF]/, 'no page begins with half a character');
  const plain = json(await call(service, 'get_job', { id, offset: line.length }));
  assert.equal(plain.offset, line.length, 'an offset on a character boundary is kept');
});

t('where an id comes from: get_job, its errors and similar_jobs name every tool whose results carry ids (match_resume only where the operator offers it), and the server offers no tool that is not there (review of slices 1 to 3)', async () => {
  const all = 'search_jobs, filter_jobs, search_by_meaning, similar_jobs, get_company or match_resume';
  const service = await open();
  const malformed = await call(service, 'get_job', { id: 'not-an-id' });
  assert.match(text(malformed), new RegExp(`ids look like 0999000002001-dd671a3c2e34 and come from the results of ${all}\\b`));
  const unknown = await call(service, 'get_job', { id: '0999000002001-aaaaaaaaaaaa' });
  assert.match(text(unknown), new RegExp(`Take ids from the results of ${all}\\.`));
  assert.match(service.tools.get_job.description, new RegExp(`^Read one job posting by id \\(from ${all}\\)\\.`));
  assert.match(service.tools.similar_jobs.description, /ids from search_jobs, filter_jobs, search_by_meaning, similar_jobs, get_company or match_resume\)/);
  assert.match(service.tools.similar_jobs.inputSchema.shape.ids.description, /^1 to 5 posting ids the user liked or wants more of/, 'the argument says what to pass; the description above says where ids come from (the move of the guidance into the guide took the list out of the argument to save the listing 100 characters)');

  const off = await open({ matchResume: 'off' });
  const without = 'search_jobs, filter_jobs, search_by_meaning, similar_jobs or get_company';
  assert.match(text(await call(off, 'get_job', { id: 'not-an-id' })), new RegExp(`come from the results of ${without}\\b`));
  assert.match(text(await call(off, 'get_job', { id: '0999000002001-aaaaaaaaaaaa' })), new RegExp(`Take ids from the results of ${without}\\.`));
  assert.match(off.tools.get_job.description, new RegExp(`^Read one job posting by id \\(from ${without}\\)\\.`));
  assert.match(off.tools.similar_jobs.description, /ids from search_jobs, filter_jobs, search_by_meaning, similar_jobs or get_company\)/);
  const unknownSeed = await call(off, 'similar_jobs', { ids: ['0999000002001-aaaaaaaaaaaa'] });
  assert.match(text(unknownSeed), new RegExp(`Take ids from the results of ${without}\\.`));
  for (const [name, tool] of Object.entries(off.tools)) assert.doesNotMatch(`${tool.description} ${JSON.stringify(tool.inputSchema.shape ?? {})}`, /match_resume/, `${name}: match_resume is not one of the tools`);
});

t('--match-resume: on (the default) offers match_resume and says to use it only when the user chooses to send their profile, pointing to search_by_meaning for a request; off leaves it out of the tools and out of the instructions', async () => {
  const on = await open();
  assert.deepEqual(Object.keys(on.tools), ['search_jobs', 'get_job', 'get_company', 'match_resume', 'filter_jobs', 'similar_jobs', 'search_by_meaning', 'job_search_guide']);
  assert.match(on.tools.match_resume.description, /Use it only when the user chooses to send their profile to this service; for the job they want to find, one short request at a time, use search_by_meaning\./);
  assert.match(on.instructions, /search_jobs finds postings by keyword, match_resume by fit to a profile \(only if the user chooses to send it\), search_by_meaning by the meaning of one short request about the job to find, similar_jobs by likeness to postings the user liked, and filter_jobs counts and lists/);
  const off = await open({ matchResume: 'off' });
  assert.deepEqual(Object.keys(off.tools), ['search_jobs', 'get_job', 'get_company', 'filter_jobs', 'similar_jobs', 'search_by_meaning', 'job_search_guide']);
  assert.match(off.instructions, /search_jobs finds postings by keyword, search_by_meaning by the meaning of one short request/);
  assert.doesNotMatch(off.instructions, /match_resume|profile/);
  for (const service of [on, off]) assert.match(service.instructions, /get_job reads a posting by id; get_company gives a company's facts with their sources\./, 'the tool that tells what a company is, in the instructions that every client with instructions reads');
  // ChatGPT reads the first 512 characters of the instructions: they name the guide and carry the essentials (e2e.test.mjs holds that over stdio); the tools follow
  assert.ok(on.instructions.slice(0, 512).includes('job_search_guide') && on.instructions.length > 512 && on.instructions.length <= 1_500, `${on.instructions.length} characters`);
});

t('--title-note: with none the instructions begin with jobContext:, a note goes in brackets after jobContext and changes nothing else, and with the longest note allowed every rule still ends within the first 512 characters (all that ChatGPT reads); the public version (--source-text excerpt) shows none', async () => {
  // the end of each rule of the essentials ("Rules: a; b; ...; z." before the tools)
  const ends = (instructions) => { const from = instructions.indexOf('Rules: ') + 'Rules: '.length; return instructions.slice(from, instructions.indexOf(' Tools: ')).split('; ').map((rule) => instructions.indexOf(rule, from) + rule.length); };
  const none = await open(), noted = await open({ titleNote: 'demo service' }), longest = await open({ titleNote: 'x'.repeat(TITLE_NOTE_MAX) });
  assert.match(none.instructions, /^jobContext: job postings of companies in Japan\. Call job_search_guide first\. Rules: /);
  assert.equal(noted.instructions, none.instructions.replace(/^jobContext:/, 'jobContext (demo service):'));
  assert.equal(longest.instructions, none.instructions.replace(/^jobContext:/, `jobContext (${'x'.repeat(TITLE_NOTE_MAX)}):`));
  for (const service of [none, noted, longest]) {
    const rules = ends(service.instructions);
    assert.ok(rules.length >= 10 && rules.every((end) => end <= 512), `every rule ends within the first 512 characters: ${rules.at(-1)}`);
  }
  assert.deepEqual(Object.keys(noted.tools), Object.keys(none.tools));
  for (const name of Object.keys(none.tools)) assert.equal(noted.tools[name].description, none.tools[name].description, `${name}: the note is not in the listing`);
  const excerpt = await open({ sourceText: 'excerpt' }), excerptNoted = await open({ sourceText: 'excerpt', titleNote: 'demo service' });
  assert.equal(excerptNoted.instructions, excerpt.instructions, 'the public version shows no note');
  assert.match(excerpt.instructions, /^jobContext: /);
});

t('every result of a list says the day the posting was collected (fetched, YYYY-MM-DD), so that the model can tell the user how old what it shows is; a posting with no such day has no key', async () => {
  const jobs = [...FIXTURE_JOBS, ['0999000002001', 'https://recruit.pevlo.example/jobs/40', 'hrmos', 'FETCHEDWORD 経理担当', '東京都', '正社員', null, 'FETCHEDWORD 経理の仕事です。\n', { fetched_at: null }],
    ['0999000002001', 'https://recruit.pevlo.example/jobs/41', 'hrmos', 'FETCHEDWORD 経理補助', '東京都', '正社員', null, 'FETCHEDWORD 経理の補助です。\n', { fetched_at: '2026-10-12T20:00:00.000Z' }]];
  const { path } = await makeFixtureDb(join(tmp.dir, 'fetched'), { jobs });
  const service = await open({ db: path });
  const days = (found) => Object.fromEntries(found.results.filter((r) => r.title?.startsWith('FETCHEDWORD')).map((r) => [r.url.slice(-2), r.fetched ?? null]));
  const expected = { 40: null, 41: '2026-10-12' };
  assert.deepEqual(days(json(await call(service, 'search_jobs', { query: 'FETCHEDWORD' }))), expected);
  assert.deepEqual(days(json(await call(service, 'filter_jobs', { query: 'FETCHEDWORD' }))), expected);
  const matched = json(await call(service, 'match_resume', { resume: 'FETCHEDWORD 経理の仕事です。経理担当', limit: 25 }));
  assert.deepEqual(days(matched), expected);
  assert.ok(matched.results.every((r) => r.fetched === undefined || /^\d{4}-\d{2}-\d{2}$/.test(r.fetched)));
  assert.equal(json(await call(service, 'search_jobs', { query: '経理スタッフ' })).results[0].fetched, '2026-10-10', 'the day, not the time: 2026-10-10T03:43:36.246Z');
  assert.equal(json(await call(service, 'get_job', { id: idOf(0) })).fetched, '2026-10-10', 'get_job says it as it always did');
  assert.match(service.tools.search_jobs.description, /fetched \(the day it was collected\)/);
});
