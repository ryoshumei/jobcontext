// Run: node --test mcp/matcher.test.mjs
// The matcher (vectors.mjs), the link of the tools that rank by meaning to the vector layer, below the tool handlers: embedQuery (a text -> its query vector, remembered for a while),
// searchVector (a vector -> the closest postings of a scope) and, on top of them, match (a profile) and similar (postings like these). The handlers have their own tests
// (tools.test.mjs, similar.test.mjs); here is what only the matcher can be asked: the memory of the vectors and its limits, whom an error names, what is sent and what is not.
// A fake embedder stands in for the paid one (it counts its calls); nothing here touches the network.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createFakeEmbedder } from '../vectors/fake.mjs';
import { FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { resolveConfig } = await import('./config.mjs');
const { openStore } = await import('./store.mjs');
const { createMatcher } = await import('./vectors.mjs');
const { jobId } = await import('./ids.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const fx = skip ? null : await makeFixtureDb(tmp.dir);
const t = (name, fn) => test(name, { skip }, fn);

// A matcher over a store of the made-up database, made as service.mjs makes it. settings: what the operator decides (config.mjs); now: the clock of the memory of vectors; maxMasks: how many
// kinds of conditions are kept as a list of postings (vectors.mjs MAX_MASKS).
const opened = [];
after(() => { for (const { matcher, store } of opened) { matcher.close(); store.close(); } });
async function open({ db = fx.path, embedder = createFakeEmbedder(), settings = {}, now, log, maxMasks } = {}) {
  const config = resolveConfig({ db, ...settings });
  const store = await openStore(config);
  const matcher = createMatcher({ config, embedder, db: store.db, log, served: { sql: store.servedSql, jobs: store.stats.jobs, excluded: store.excludedRowids }, ...(now ? { now } : {}), ...(maxMasks ? { maxMasks } : {}) });
  opened.push({ matcher, store });
  return { matcher, store, embedder };
}
const asked = (embedder) => embedder.calls.map((call) => [call.task, ...call.texts]); // what the embedder was asked: the task and the texts

t('embedQuery gives the unit vector of a text as the embedder sees it, and remembers it: the same text asked again, in another width or with blanks around it, is not embedded again; in another case it is another text', async () => {
  const logs = [];
  const { matcher, embedder } = await open({ log: (line) => logs.push(line) });
  const request = 'Python で データ分析 の仕事';

  const first = await matcher.embedQuery(request, { tool: 'search_by_meaning' });
  assert.ok(first instanceof Float32Array && first.length === 64);
  assert.ok(Math.abs(Math.hypot(...first) - 1) < 1e-6, 'unit length');
  assert.deepEqual(asked(embedder), [['RETRIEVAL_QUERY', request]], 'embedded as a query, as it was written');

  assert.deepEqual(await matcher.embedQuery(request, { tool: 'search_by_meaning' }), first);
  assert.deepEqual(await matcher.embedQuery('Ｐｙｔｈｏｎ で データ分析 の仕事', { tool: 'search_by_meaning' }), first, 'full-width letters are the same letters (NFKC)');
  assert.deepEqual(await matcher.embedQuery(`  ${request}\n`, { tool: 'search_by_meaning' }), first, 'blanks at the ends are none');
  assert.equal(embedder.calls.length, 1, 'one call for four asks');
  assert.deepEqual(asked(embedder), [['RETRIEVAL_QUERY', request]]);

  const other = await matcher.embedQuery('経理 の 仕事', { tool: 'search_by_meaning' });
  assert.notDeepEqual(other, first);
  assert.equal(embedder.calls.length, 2, 'another text is another call');
  // case is part of what a word is: Go and go, IT and it, Swift and swift are not the same request (the key is not lowercased)
  for (const [one, another] of [['Go 言語 バックエンド', 'go 言語 バックエンド'], ['IT 営業', 'it 営業'], ['Swift iOS 開発', 'swift iOS 開発']]) {
    await matcher.embedQuery(one, { tool: 'search_by_meaning' });
    const before = embedder.calls.length;
    await matcher.embedQuery(another, { tool: 'search_by_meaning' });
    assert.equal(embedder.calls.length, before + 1, `${one} / ${another}`);
    await matcher.embedQuery(another, { tool: 'search_by_meaning' });
    assert.equal(embedder.calls.length, before + 1, `${another}: remembered as it is`);
  }
  // what the embedder is sent is the trimmed text, as it was written
  await matcher.embedQuery('  ＳＱＬ 設計 \n', { tool: 'search_by_meaning' });
  assert.deepEqual(embedder.calls.at(-1).texts, ['ＳＱＬ 設計']);
  assert.doesNotMatch(logs.join('\n'), /Python|python|データ|経理|Go|SQL/, 'what was asked is never logged');
});

t('a profile (match_resume) is embedded at every call and nothing of it is kept: the memory of vectors is for the short requests of search_by_meaning only, which a guard has checked', async () => {
  const profile = '経理の実務経験が5年あります。月次決算と税務申告を担当してきました。東京で働きたいです。';
  const { matcher, embedder } = await open();
  assert.equal(matcher.remembered(), 0, 'a count of the vectors held, never their content');

  await matcher.match(profile, { k: 5 });
  await matcher.match(profile, { k: 5 });
  await matcher.embedQuery(profile, { tool: 'match_resume' });
  assert.equal(embedder.calls.length, 3, 'three asks, three paid calls');
  assert.equal(matcher.remembered(), 0, 'and nothing of the profile is kept: the project tells its users that the server keeps no resume content, and a vector made from one is as much of it as an embedding is');

  // a failed call keeps nothing either
  const failing = { model: 'fake-hash', dim: 64, embed: async () => { throw Object.assign(new Error('Vertex said no'), { status: 503 }); } };
  const broken = await open({ embedder: failing });
  await assert.rejects(broken.matcher.match(profile, { k: 5 }), (e) => e.kind === 'embedding_failed');
  assert.equal(broken.matcher.remembered(), 0);

  // a request of search_by_meaning is kept; the same words asked as a profile are neither served from it nor added to it
  await matcher.embedQuery(profile, { tool: 'search_by_meaning' });
  assert.equal(embedder.calls.length, 4, 'the request was not in the memory: the profile left nothing for it to find');
  assert.equal(matcher.remembered(), 1);
  await matcher.embedQuery(profile, { tool: 'match_resume' });
  assert.equal(embedder.calls.length, 5, 'a profile is embedded again, although a request of the same words is remembered');
  assert.equal(matcher.remembered(), 1, 'and still only the request');
  await matcher.embedQuery(profile, { tool: 'search_by_meaning' });
  assert.equal(embedder.calls.length, 5, 'the request is served from the memory');

  // a tool that is not named as one of those is not remembered: the memory is for the tools that are listed
  await matcher.embedQuery('データ分析の仕事', { tool: 'some_other_tool' });
  await matcher.embedQuery('データ分析の仕事', { tool: 'some_other_tool' });
  assert.equal(embedder.calls.length, 7);
  assert.equal(matcher.remembered(), 1);
});

t('a vector is remembered for 30 minutes from the call that made it, not longer', async () => {
  let clock = Date.UTC(2026, 9, 16, 12, 0, 0);
  const { matcher, embedder } = await open({ now: () => clock });
  const ask = () => matcher.embedQuery('データ分析の仕事', { tool: 'search_by_meaning' });
  await ask();
  clock += 29 * 60_000 + 59_000;
  await ask();
  assert.equal(embedder.calls.length, 1, 'still remembered after 29 minutes and 59 seconds (using it does not make it last longer)');
  clock += 2_000;
  await ask();
  assert.equal(embedder.calls.length, 2, 'gone after 30 minutes: embedded again');
  clock += 29 * 60_000;
  await ask();
  assert.equal(embedder.calls.length, 2, 'and the new vector is remembered from its own call');
});

t('a vector that has had its 30 minutes is gone from memory when the memory is next used, not when 500 newer texts push it out', async () => {
  let clock = Date.UTC(2026, 9, 16, 12, 0, 0);
  const { matcher, embedder } = await open({ now: () => clock });
  const ask = (text) => matcher.embedQuery(text, { tool: 'search_by_meaning' });
  await ask('データ分析の仕事'); clock += 20 * 60_000; await ask('経理の仕事');
  assert.equal(matcher.remembered(), 2);
  clock += 15 * 60_000; // 35 and 15 minutes: the first is past its time, the second is not
  await ask('営業の仕事');
  assert.equal(matcher.remembered(), 2, 'the first was dropped when the next vector was stored: the second and the new one are held');
  clock += 20 * 60_000; // 55, 35 and 20 minutes
  assert.equal((await ask('経理の仕事')).length, 64);
  assert.equal(embedder.calls.length, 4, 'a text past its time is embedded again, although it is still in memory');
  assert.equal(matcher.remembered(), 2, 'and the one that is still there is the new vector');
  clock += 31 * 60_000;
  await ask('人事の仕事');
  assert.equal(matcher.remembered(), 1, 'everything else had its time');
});

t('at most 500 vectors are remembered, and the one used longest ago leaves first', async () => {
  const { matcher, embedder } = await open();
  const ask = (n) => matcher.embedQuery(`request number ${n}`, { tool: 'search_by_meaning' });
  for (let n = 0; n < 500; n++) await ask(n);
  assert.equal(embedder.calls.length, 500);
  await ask(0); // used again: now the most recently used
  assert.equal(embedder.calls.length, 500, 'the first one is still there');
  await ask(500); // the 501st: one has to go, and it is request 1, not request 0
  assert.equal(embedder.calls.length, 501);
  await ask(0);
  assert.equal(embedder.calls.length, 501, 'request 0 was used lately and stays');
  await ask(1);
  assert.equal(embedder.calls.length, 502, 'request 1 was used longest ago and left');
});

t('a failure is not remembered: the next ask reaches the embedder again', async () => {
  const real = createFakeEmbedder();
  let calls = 0, failing = true;
  const flaky = { model: real.model, dim: real.dim, embed: async (...args) => { calls++; if (failing) throw Object.assign(new Error('Vertex said no'), { status: 503 }); return real.embed(...args); } };
  const { matcher } = await open({ embedder: flaky });
  await assert.rejects(matcher.embedQuery('データ分析の仕事', { tool: 'search_by_meaning' }), (e) => e.name === 'ToolError' && e.kind === 'embedding_failed');
  failing = false;
  assert.equal((await matcher.embedQuery('データ分析の仕事', { tool: 'search_by_meaning' })).length, 64);
  assert.equal(calls, 2);
  await matcher.embedQuery('データ分析の仕事', { tool: 'search_by_meaning' });
  assert.equal(calls, 2, 'and the vector that came is remembered');
});

t('closing the matcher forgets every vector', async () => {
  const { matcher, embedder } = await open();
  await matcher.embedQuery('データ分析の仕事', { tool: 'search_by_meaning' });
  matcher.close();
  await matcher.embedQuery('データ分析の仕事', { tool: 'search_by_meaning' });
  assert.equal(embedder.calls.length, 2);
});

// The messages match_resume has always given, word for word (a change of the tool that asks must not change what match_resume says)
const MATCH_RESUME_SAYS = {
  auth: "The embedding service refused the server's Google Cloud credentials, so match_resume cannot work until the operator signs in again (gcloud auth login) or fixes access to the Vertex AI project. Trying again will not help; search_jobs and get_job still work.",
  rate: 'The embedding service is limiting how often this server may call it. Wait a minute, then try match_resume again.',
  unavailable: 'The embedding service did not answer (a network problem or an outage). Try match_resume again in a moment; search_jobs and get_job still work.',
  rejected: 'The embedding service refused this profile text. Shorten it or remove unusual characters, then try again.',
  other: 'The profile could not be embedded. Try once more; if it fails again, tell the operator.',
};

t('a failure of the embedding service names the tool that asked, whichever it is, never another tool, and never the far end\'s own words; match_resume says what it always said', async () => {
  const { EMBEDDING_MESSAGES } = await import('./vectors.mjs');
  assert.deepEqual({ ...EMBEDDING_MESSAGES }, MATCH_RESUME_SAYS);
  for (const [error, kind, namesTheTool] of [[{ status: 401 }, 'auth', true], [{ status: 429 }, 'rate', true], [{ status: 503 }, 'unavailable', true], [{ status: 400 }, 'rejected', false], [{}, 'other', false]]) {
    const failing = { model: 'fake-hash', dim: 64, embed: async () => { throw Object.assign(new Error('the far end said: SECRET-DETAIL'), error); } };
    const logs = [];
    const { matcher } = await open({ embedder: failing, log: (line) => logs.push(line) });
    for (const [tool, other] of [['match_resume', 'search_by_meaning'], ['search_by_meaning', 'match_resume']]) {
      await assert.rejects(matcher.embedQuery('データ分析の仕事', { tool }), (e) => {
        assert.equal(e.name, 'ToolError');
        assert.equal(e.kind, 'embedding_failed');
        assert.doesNotMatch(e.message, /SECRET-DETAIL/, `${kind}: the far end's words are for the log`);
        assert.ok(!e.message.includes(other), `${kind} of ${tool} must not name ${other}: ${e.message}`);
        if (namesTheTool) assert.ok(e.message.includes(tool), `${kind} of ${tool} names it: ${e.message}`);
        if (tool === 'match_resume') assert.equal(e.message, MATCH_RESUME_SAYS[kind]);
        return true;
      });
    }
    assert.match(logs.join('\n'), new RegExp(`embedding failed \\(${kind}\\): .*SECRET-DETAIL`), 'the operator reads them');
  }
});

t('nothing is embedded when nothing could search with the answer: no vectors of the model in the file, no embedding model at all; and the tool that asks has to be named', async () => {
  const bare = await makeFixtureDb(join(tmp.dir, 'bare'), { withVectors: false });
  const embedder = createFakeEmbedder();
  const without = await open({ db: bare.path, embedder });
  for (const ask of [() => without.matcher.embedQuery('データ分析の仕事', { tool: 'search_by_meaning' }), () => without.matcher.match('データ分析の仕事', { k: 5 })]) {
    await assert.rejects(ask(), (e) => e.name === 'ToolError' && e.kind === 'unavailable' && /^(search_by_meaning|match_resume) is not available: this database has no vectors of fake-hash \(64 dimensions, recipe c\d+-title-doc-v\d+\); it has no vectors at all\. The operator has to run vectors\/build\.mjs/.test(e.message));
  }
  assert.equal(embedder.calls.length, 0, 'no paid call for an answer that cannot be searched');

  const none = await open({ embedder: null });
  await assert.rejects(none.matcher.embedQuery('データ分析の仕事', { tool: 'search_by_meaning' }), (e) => e.kind === 'unavailable' && e.message.startsWith('search_by_meaning is not set up on this server: it has no embedding model.'));

  const { matcher } = await open();
  await assert.rejects(matcher.embedQuery('データ分析の仕事', {}), TypeError);
  await assert.rejects(matcher.embedQuery('データ分析の仕事'), TypeError);
  await assert.rejects(matcher.searchVector(new Float32Array(64), { k: 1 }), TypeError, 'the tool is named for a search as well');
  await assert.rejects(matcher.embedQuery(42, { tool: 'search_by_meaning' }), TypeError, 'a text that is no text is a bug of the caller, not a message for the model');
});

t('a text that cannot be used is an error the model can read, and is not remembered: blank, or too long', async () => {
  const { matcher, embedder } = await open();
  await assert.rejects(matcher.embedQuery('  \n ', { tool: 'match_resume' }), (e) => e.name === 'ToolError' && e.kind === 'invalid_argument' && /^The profile cannot be used: nothing to match: the text is empty\.$/.test(e.message));
  await assert.rejects(matcher.embedQuery('x'.repeat(20_001), { tool: 'search_by_meaning' }), (e) => e.kind === 'invalid_argument' && /^The request cannot be used: the text is 20001 characters; at most 20000 are accepted\.$/.test(e.message));
  assert.equal(embedder.calls.length, 0);
});

t('match is embedQuery and searchVector together; searchVector narrows the postings before it ranks them: companies, other companies, sources, rowids, k, public mode', async () => {
  const PEVLO = '0999000002001', TORUMI = '0999000002002';
  const profile = '経理の実務経験が5年あります。月次決算と税務申告を担当してきました。東京で働きたいです。';
  const { matcher, store } = await open();
  const vector = await matcher.embedQuery(profile, { tool: 'match_resume' });
  const search = async (scope, options = {}) => (await matcher.searchVector(vector, { tool: 'match_resume', k: 200, ...scope, ...options }));

  const everything = await search({});
  assert.equal(everything.hits.length, 31, 'all the postings of the file are served and embedded');
  assert.equal(everything.notMatchable, 0);
  assert.deepEqual(await matcher.match(profile, { k: 200 }), everything, 'match: the same answer');
  for (const hit of everything.hits.slice(0, 5)) assert.equal(store.jobByRowid(hit.rowid).final_url, hit.final_url, 'the rowid is the rowid of the posting in the table jobs');

  // each narrowing gives what is left of the full list when the hits are filtered by hand, in the same order
  const keep = (test) => everything.hits.filter(test).map((hit) => hit.rowid);
  const rowids = (found) => found.hits.map((hit) => hit.rowid);
  assert.deepEqual(rowids(await search({ companyIds: [TORUMI] })), keep((h) => h.hojin_bango === TORUMI));
  assert.deepEqual(rowids(await search({ excludeCompanyIds: [TORUMI, PEVLO] })), keep((h) => ![TORUMI, PEVLO].includes(h.hojin_bango)));
  assert.deepEqual(rowids(await search({ excludeCompanyIds: [] })), keep(() => true), 'an empty list leaves nothing out');
  assert.deepEqual(rowids(await search({ companyIds: [PEVLO, TORUMI], excludeCompanyIds: [PEVLO] })), keep((h) => h.hojin_bango === TORUMI));
  const sources = new Map(everything.hits.map((hit) => [hit.rowid, store.jobByRowid(hit.rowid).source]));
  assert.deepEqual(rowids(await search({ sources: ['hrmos'] })), keep((h) => sources.get(h.rowid) === 'hrmos'));
  const some = [everything.hits[3].rowid, everything.hits[10].rowid, everything.hits[20].rowid];
  assert.deepEqual(rowids(await search({ rowids: some.toReversed() })), some, 'only those, best first');
  assert.deepEqual(rowids(await search({}, { k: 3 })), rowids(everything).slice(0, 3));
  assert.deepEqual(rowids(await search({ rowids: some, sources: ['hrmos'], excludeCompanyIds: [TORUMI] })), some.filter((rid) => sources.get(rid) === 'hrmos' && store.jobByRowid(rid).hojin_bango !== TORUMI), 'all of them must hold');

  // public mode: a restricted posting and one with no verdict are in no answer (the fixture has one of each, with vectors)
  const withheld = new Set([FIXTURE_JOBS[9][1], FIXTURE_JOBS[10][1]]);
  assert.ok(everything.hits.some((hit) => withheld.has(hit.final_url)), 'the default serves them');
  const pub = await open({ settings: { aiRestricted: 'exclude' } });
  const publicVector = await pub.matcher.embedQuery(profile, { tool: 'match_resume' });
  const publicHits = (await pub.matcher.searchVector(publicVector, { tool: 'match_resume', k: 200 })).hits;
  assert.deepEqual(publicHits.map((hit) => hit.rowid), keep((h) => !withheld.has(h.final_url)));
});

// ---- postings like these ---------------------------------------------------------------------------------------------------------------------------------

// A file in which every posting offers regular work but the ones named, and the vectors of the fake embedder: what the conditions of a call narrow, and whom a search by seeds leaves out
const { conditionsOf } = await import('./fields.mjs');
async function fielded() {
  const types = Object.fromEntries(FIXTURE_JOBS.map((job) => [job[1], ['regular']]));
  types[FIXTURE_JOBS[1][1]] = ['contract']; // 施工管理 of Pevlo
  types[FIXTURE_JOBS[3][1]] = ['contract']; // 営業企画マネージャー of Torumi
  const { path } = await makeFixtureDb(join(tmp.dir, 'fielded'), { fields: types });
  return path;
}

t('the conditions of a call narrow the postings before they are ranked: the k best of the allowed ones, not the best k of which some are then dropped', async () => {
  const { matcher, store } = await open({ db: await fielded() });
  const vector = await matcher.embedQuery('営業の仕事。法人のお客様への提案と営業企画。', { tool: 'match_resume' });
  const rowids = (found) => found.hits.map((hit) => hit.rowid);
  const everyone = await matcher.searchVector(vector, { tool: 'match_resume', k: 200 });
  const contract = conditionsOf({ employment: ['contract'] });
  const asked = await matcher.searchVector(vector, { tool: 'match_resume', conditions: contract, k: 1 });
  assert.equal(asked.hits.length, 1, 'one hit, although the best posting of the file is not a contract one');
  assert.notEqual(asked.hits[0].rowid, everyone.hits[0].rowid);
  assert.deepEqual(rowids(await matcher.searchVector(vector, { tool: 'match_resume', conditions: contract, k: 200 })), rowids(everyone).filter((rid) => ['contract'].includes(JSON.parse(store.jobByRowid(rid).employment_types)[0])), 'the contract postings, in the order they have in the full list');
});

t('similar searches with the vectors the file holds for the seeds, and nothing is embedded: the seeds are among the hits, their companies are left out, kept or ignored by scope', async () => {
  const PEVLO = '0999000002001', TORUMI = '0999000002002';
  const { matcher, store, embedder } = await open();
  const rowOf = (n) => store.job(jobId(FIXTURE_JOBS[n][0], FIXTURE_JOBS[n][1]));
  const seed = (n) => { const row = rowOf(n); return { id: jobId(row.hojin_bango, row.final_url), rowid: row.rid, hojin_bango: row.hojin_bango, title: row.title, text: row.text }; };
  const seeds = [seed(0), seed(2)]; // 経理スタッフ of Pevlo, 法人営業 of Torumi
  const search = async (scope) => (await matcher.similar(seeds, { scope, k: 200 })).hits;
  const any = await search('any');
  assert.equal(any.length, 31);
  assert.ok(seeds.every((s) => any.some((hit) => hit.rowid === s.rowid)), 'the seeds are among the hits: the caller leaves them out');
  assert.deepEqual((await search(undefined)).map((hit) => hit.rowid), (await search('other_companies')).map((hit) => hit.rowid), 'other_companies is the default');
  assert.deepEqual((await search('other_companies')).map((hit) => hit.rowid), any.filter((hit) => ![PEVLO, TORUMI].includes(hit.hojin_bango)).map((hit) => hit.rowid));
  assert.deepEqual((await search('same_company')).map((hit) => hit.rowid), any.filter((hit) => [PEVLO, TORUMI].includes(hit.hojin_bango)).map((hit) => hit.rowid));
  assert.equal(embedder.calls.length, 0, 'nothing was embedded');
  assert.equal((await matcher.similar(seeds, { scope: 'any', k: 3 })).hits.length, 3);

  await assert.rejects(matcher.similar(seeds, { scope: 'everywhere', k: 3 }), RangeError);
  await assert.rejects(matcher.similar([], { k: 3 }), RangeError, 'no seed, no search');
  const gone = { id: 'x-1', rowid: 987654, hojin_bango: PEVLO, title: 'x', text: 'y' }; // no posting of the index has this rowid
  await assert.rejects(matcher.similar([seeds[0], gone], { k: 3 }), (e) => e.name === 'ToolError' && e.kind === 'not_embedded' && e.message.startsWith('similar_jobs cannot start from x-1 (it has no complete vectors yet), so there is nothing to compare it with.') && !e.message.includes(seeds[0].id));
  // a seed whose text is not the text the vectors were made from: the title, the text, and the text a rowid has been given to another posting (the live row is what the caller read)
  await assert.rejects(matcher.similar([{ ...seeds[0], text: `${seeds[0].text}と、少し足した文章` }], { k: 3 }), (e) => e.kind === 'not_embedded' && e.message.includes(`${seeds[0].id} (its text changed since it was embedded)`));
  await assert.rejects(matcher.similar([{ ...seeds[0], title: '別のタイトル' }], { k: 3 }), (e) => e.kind === 'not_embedded' && /its text changed since it was embedded/.test(e.message));
  await assert.rejects(matcher.similar([{ ...seeds[0], rowid: seeds[1].rowid }], { k: 3 }), (e) => e.kind === 'not_embedded' && /its text changed since it was embedded/.test(e.message), 'the vectors held at that rowid are of the other posting');
  await assert.rejects(matcher.similar([{ id: seeds[0].id, rowid: seeds[0].rowid, hojin_bango: seeds[0].hojin_bango }], { k: 3 }), (e) => e.kind === 'not_embedded', 'a seed that brings no text has nothing to compare the vectors with');
  await assert.rejects(matcher.similar([seeds[0], { ...seeds[1], text: 'other' }, { ...gone }], { k: 3 }), (e) => e.message.includes(`${seeds[1].id} (its text changed since it was embedded), x-1 (it has no complete vectors yet)`), 'every seed that cannot be started from, in the order given, each with its reason');
});

t('every posting of the made-up file, cut into chunks by the real chunker (the long one in several), passes the check that its vectors are of its text: the check and the chunker agree on what is lost', async () => {
  const { matcher, store } = await open();
  let checked = 0, long = 0;
  for (const [company, finalUrl] of FIXTURE_JOBS.map((job) => [job[0], job[1]])) {
    const row = store.jobByKey(company, finalUrl);
    const seed = { id: jobId(company, finalUrl), rowid: row.rid, hojin_bango: company, title: row.title, text: row.text };
    const { hits } = await matcher.similar([seed], { scope: 'any', k: 3 });
    assert.ok(hits.length > 0, finalUrl);
    checked++;
    if (row.text.length > 3000) long++;
  }
  assert.equal(checked, 31);
  assert.ok(long >= 1, 'a text of more than one chunk is among them');
});

// ---- review of slices 1 to 3: what happens beyond the lists of allowed postings that are kept -----------------------------------------------------------------------------------------
const { typesOf } = await import('./fields.mjs');
async function typed(name) { // every posting offers one or two types of work, in a fixed pattern
  const all = ['regular', 'contract', 'dispatch', 'outsourcing', 'intern', 'other'];
  const types = Object.fromEntries(FIXTURE_JOBS.map((job, n) => [job[1], [all[n % all.length], ...(n % 3 === 0 ? [all[(n + 2) % all.length]] : [])]]));
  const { path } = await makeFixtureDb(join(tmp.dir, name), { fields: types });
  return { path, all };
}

t('the postings that a set of conditions allows are kept as a list for at most maxMasks kinds of calls; a kind beyond them narrows just as correctly, asking the table every time, and the kinds that were kept stay kept', async () => {
  const { path, all } = await typed('typed-small');
  const { matcher, store } = await open({ db: path, maxMasks: 2 });
  assert.equal(matcher.masks(), 0, 'none before a call has conditions');
  const vector = await matcher.embedQuery('営業の仕事。法人のお客様への提案と営業企画。経理、決算。', { tool: 'match_resume' });
  const everyone = (await matcher.searchVector(vector, { tool: 'match_resume', k: 200 })).hits;
  assert.equal(matcher.masks(), 0, 'a call without conditions keeps nothing');
  const offered = new Map(everyone.map((hit) => [hit.rowid, typesOf(store.jobByRowid(hit.rowid).employment_types)]));
  const found = async (subset) => (await matcher.searchVector(vector, { tool: 'match_resume', conditions: conditionsOf({ employment: subset }), k: 200 })).hits.map((hit) => hit.rowid);
  const expected = (subset) => everyone.filter((hit) => offered.get(hit.rowid).some((type) => subset.includes(type))).map((hit) => hit.rowid);
  const kinds = [['contract'], ['regular'], ['dispatch', 'other'], ['intern'], all];
  for (const [n, subset] of kinds.entries()) {
    assert.deepEqual(await found(subset), expected(subset), `kind #${n + 1}: ${subset.join(',')}`);
    assert.equal(matcher.masks(), Math.min(n + 1, 2), `after ${n + 1} kinds of conditions: the room is for two`);
  }
  for (const subset of [kinds[0], kinds[4], kinds[1], kinds[2]]) assert.deepEqual(await found(subset), expected(subset), `again: ${subset.join(',')}`);
  assert.equal(matcher.masks(), 2);
  assert.ok(expected(kinds[0]).length > 0 && expected(kinds[0]).length < everyone.length && expected(kinds[2]).length !== expected(kinds[0]).length, 'the kinds narrow differently, or the test proves nothing');
  matcher.close();
  assert.equal(matcher.masks(), 0, 'closed: nothing is kept');
});

t('more kinds of conditions than the default room of 16 narrow correctly, the 17th and later through the fallback (24 distinct sets of employment types)', async () => {
  const { path, all } = await typed('typed-default');
  const { matcher, store } = await open({ db: path });
  const vector = await matcher.embedQuery('営業の仕事。法人のお客様への提案と営業企画。経理、決算。', { tool: 'match_resume' });
  const everyone = (await matcher.searchVector(vector, { tool: 'match_resume', k: 200 })).hits;
  const offered = new Map(everyone.map((hit) => [hit.rowid, typesOf(store.jobByRowid(hit.rowid).employment_types)]));
  const subsets = [];
  for (let bits = 1; bits < 64 && subsets.length < 24; bits++) subsets.push(all.filter((_, i) => bits & (1 << i)));
  for (const [n, subset] of subsets.entries()) {
    const got = (await matcher.searchVector(vector, { tool: 'match_resume', conditions: conditionsOf({ employment: subset }), k: 200 })).hits.map((hit) => hit.rowid);
    assert.deepEqual(got, everyone.filter((hit) => offered.get(hit.rowid).some((type) => subset.includes(type))).map((hit) => hit.rowid), `kind #${n + 1}: ${subset.join(',')}`);
  }
  assert.equal(matcher.masks(), 16, 'the room is 16 kinds');
});

// ---- found in a rehearsal: the postings of job_exclusions take no place in a ranking ---------------------------------------------------------------------------------------------------------
t('the postings of job_exclusions are left out BEFORE a ranking, whether the conditions of the call are kept as a list of postings or asked of the table (the room for lists is one kind here): a window of k holds k postings that are served', async () => {
  const keys = [FIXTURE_JOBS[0], FIXTURE_JOBS[2], FIXTURE_JOBS[5]].map((job) => [job[0], job[1]]);
  const all = ['regular', 'contract', 'dispatch', 'outsourcing', 'intern', 'other'];
  const types = Object.fromEntries(FIXTURE_JOBS.map((job, n) => [job[1], [all[n % all.length], ...(n % 3 === 0 ? [all[(n + 2) % all.length]] : [])]]));
  const { path } = await makeFixtureDb(join(tmp.dir, 'excluded-window'), { fields: types, exclusions: keys });
  const { matcher, store } = await open({ db: path, maxMasks: 1 });
  assert.equal(store.excludedRowids.length, 3, 'the store lists the rowids of the postings of job_exclusions');
  const out = new Set(store.excludedRowids);
  const vector = await matcher.embedQuery('営業の仕事。法人のお客様への提案と営業企画。経理、決算。', { tool: 'match_resume' });
  // no condition: the call keeps a list of the postings that are served (the room is one kind), and none of the three is in the ranking
  const plain = (await matcher.searchVector(vector, { tool: 'match_resume', k: 200 })).hits;
  assert.equal(matcher.masks(), 1);
  assert.ok(plain.length > 0 && plain.every((hit) => !out.has(hit.rowid)), 'no excluded posting is among the hits');
  // a window of k is full of postings that are served: asking for as many as the file has served gives all of them, and one less gives one less
  const served = plain.length;
  assert.equal((await matcher.searchVector(vector, { tool: 'match_resume', k: served - 1 })).hits.length, served - 1, 'k hits when more than k are served (the window is not shortened afterwards)');
  // a kind of conditions beyond the room: asked of the table every time, and the excluded are left out there too
  const regular = (await matcher.searchVector(vector, { tool: 'match_resume', conditions: conditionsOf({ employment: ['regular'] }), k: 200 })).hits;
  assert.equal(matcher.masks(), 1, 'the room is full: the kind is not kept');
  assert.ok(regular.length > 0 && regular.every((hit) => !out.has(hit.rowid) && typesOf(store.jobByRowid(hit.rowid).employment_types).includes('regular')));
  // a store without exclusions keeps nothing for a call without conditions, as before
  const none = await open({ db: fx.path });
  await none.matcher.searchVector(await none.matcher.embedQuery('経理', { tool: 'match_resume' }), { tool: 'match_resume', k: 10 });
  assert.equal(none.matcher.masks(), 0, 'no exclusion, no list: the serving file, which holds none, is not slower');
});
