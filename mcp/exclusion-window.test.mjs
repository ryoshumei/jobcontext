// Run: node --test mcp/exclusion-window.test.mjs
// The postings of job_exclusions (exclusions.mjs) are in no answer, so they must take no place in the window of the closest 200 postings that the tools which rank by meaning read
// (search_by_meaning, its hybrid form with keywords, match_resume, similar_jobs). A serving file does not hold them, so its window is filled with postings that are served; a main file that ranked them
// first and left them out afterwards showed fewer than 200 where the serving file showed 200, and the operator's check that compares the two files found it on the first run on the real data
// (2026-10-17, in a rehearsal of a release): once 2,399 list pages were excluded, 14 of 60 calls differed (a total of 109 to 199 against 200), because list pages are close to almost every request.
// Here the 40 excluded postings are the closest to the request, so that the old order of work cannot hide: ranked first and dropped after, the window would hold 160 postings. At the handlers
// (the main file; the serving file made from it), over a made-up file in which the vector of every posting is chosen by hand (vectors-fixture.mjs), so that the order is worked out on paper.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFixtureDb } from './testdb.mjs';
import { scriptedEmbedder, vectorise as vectoriseBy } from './vectors-fixture.mjs';

const { jobId } = await import('./ids.mjs');
const { buildServing } = await import('./build-serving.mjs');
const h = await createHarness();

// ---- the made-up file ---------------------------------------------------------------------------------------------------------------------------------------------------
const ALPHA = '1000000000001', BETA = '2000000000002';
const COMPANIES = [[ALPHA, 'アルファ株式会社', 1000, 'https://alpha.example/', null, null, null], [BETA, 'ベータ株式会社', 2000, 'https://beta.example/', null, null, null]];
const url = (name) => `https://window.example/${name}`;
const posting = (company, name, title, body) => [company, url(name), 'hrmos', title, '東京都', '正社員', null, body];
const N_EXCLUDED = 40, N_SERVED = 230; // 200 is the window: 160 would be left of it if the excluded ones were ranked
const EXCLUDED = Array.from({ length: N_EXCLUDED }, (_, n) => posting(ALPHA, `excluded${n}`, `除外${n}`, `EXCLUDEDWORD ${n} の募集です。`));
const SERVED = Array.from({ length: N_SERVED }, (_, n) => posting(n % 2 ? BETA : ALPHA, `served${n}`, `求人${n}`, `SERVEDWORD ${n} の募集です。`));
const REASONS = ['company_request', 'robots_opt_out', 'not_a_posting']; // the window is the same whatever the reason
const EXCLUSIONS = EXCLUDED.map((job, n) => [job[0], job[1], REASONS[n % REASONS.length]]);
// the request is the first axis: the excluded postings lie on it (cosine 1 less 10^-8 or so), the served ones leave it by 0.01 more each, so the served ones come in the order of their numbers after all of the excluded
const VECTORS = {
  ...Object.fromEntries(EXCLUDED.map((_, n) => [`excluded${n}`, [1, 0.0001 * (n + 1), 0]])),
  ...Object.fromEntries(SERVED.map((_, n) => [`served${n}`, [1, 0.01 * (n + 1), 0]])),
};
const REQUEST = '求人の募集 東京';
const PROFILE = '東京で求人に応募したい人のプロフィールです。';
const EMBEDS = { [REQUEST]: [1, 0, 0], [PROFILE]: [1, 0, 0] };
const named = (found) => found.results.map((r) => r.url.replace('https://window.example/', ''));
const served = (from, to) => Array.from({ length: to - from }, (_, n) => `served${from + n}`);

const vectorise = (path) => vectoriseBy(path, VECTORS, url);
async function made(name, options = {}) {
  const { path } = await makeFixtureDb(join(h.tmp.dir, name), { companies: COMPANIES, jobs: [...EXCLUDED, ...SERVED], withVectors: false, exclusions: EXCLUSIONS, ...options });
  vectorise(path);
  return path;
}

// ---- at the handlers: the main file ---------------------------------------------------------------------------------------------------------------------------------------
h.t('search_by_meaning: the window of the closest 200 holds 200 postings that are served, the excluded ones that lie closest to the request take no place in it, and the last page of it is full', async () => {
  const service = await h.open({ db: await made('window') }, { embedder: scriptedEmbedder(EMBEDS) });
  const first = h.json(await h.call(service, 'search_by_meaning', { request: REQUEST, limit: 25 }));
  assert.equal(first.total, 200, 'the 200 closest postings of those that are served, and not 160 of them after 40 excluded ones took places');
  assert.deepEqual(first.considered, { meaning: 200 });
  assert.deepEqual(named(first), served(0, 25), 'best first, in the order of the cosines worked out on paper');
  assert.equal(first.more, true);
  assert.equal(first.next_offset, 25);
  const last = h.json(await h.call(service, 'search_by_meaning', { request: REQUEST, limit: 25, offset: 175 }));
  assert.deepEqual(named(last), served(175, 200), 'the last page of the window is full: 25 postings, as it is in a serving file');
  assert.equal(last.more, false);
  assert.equal(last.partial, true, 'the closest 200 were used up before the list was full: the window ends there, whatever lies beyond it');
  const past = await h.call(service, 'search_by_meaning', { request: REQUEST, limit: 25, offset: 200 });
  assert.equal(past.isError, true, 'and nothing lies after it');
});

h.t('search_by_meaning with keywords (boost): the meaning half of the hybrid is the same window, 200 postings that are served; the keywords find only postings that are served', async () => {
  const service = await h.open({ db: await made('hybrid') }, { embedder: scriptedEmbedder(EMBEDS) });
  const found = h.json(await h.call(service, 'search_by_meaning', { request: REQUEST, keywords: 'SERVEDWORD', limit: 25 }));
  assert.equal(found.considered.meaning, 200);
  assert.ok(found.results.every((r) => !r.url.includes('excluded')), 'no excluded posting, from either half');
  const nothing = h.json(await h.call(service, 'search_by_meaning', { request: REQUEST, keywords: 'EXCLUDEDWORD', keywords_mode: 'boost', limit: 25 }));
  assert.equal(nothing.considered.keywords, 0, 'the keywords of an excluded posting find nothing');
  assert.equal(nothing.considered.meaning, 200);
});

h.t('match_resume and similar_jobs rank the same window: 200 postings that are served for the closest 200, and none of the excluded', async () => {
  const service = await h.open({ db: await made('others'), maxResults: 200 }, { embedder: scriptedEmbedder(EMBEDS) });
  const matched = h.json(await h.call(service, 'match_resume', { resume: PROFILE, limit: 200 }));
  assert.equal(matched.results.length, 200, 'the 200 closest that are served');
  assert.deepEqual(named(matched), served(0, 200));
  const similar = h.json(await h.call(service, 'similar_jobs', { ids: [jobId(ALPHA, url('served0'))], scope: 'any', limit: 200 }));
  assert.equal(similar.results.length, 199, 'the window of 200 around a posting is full too: the 200 closest are the seed itself, which is never listed, and 199 others (not 159 after 40 excluded ones took places)');
  assert.ok(similar.results.every((r) => !r.url.includes('excluded')));
  assert.deepEqual(named(similar).slice(0, 5), served(1, 6), 'the closest to served0 are served1, served2, ...: not the excluded ones, which lie nearer to it than they do to any other posting');
});

// ---- the serving file made from it answers in the same bytes -----------------------------------------------------------------------------------------------------------------------
h.t.index('a serving file made from the main file answers the calls above in the same bytes: the window is the same 200 postings in both', async () => {
  const mainPath = await made('serve-main', { companyFacts: [] });
  const out = join(h.tmp.dir, 'serve-out', 'serving.sqlite');
  await buildServing({ source: mainPath, out, log: () => {} });
  const embedder = scriptedEmbedder(EMBEDS);
  const main = await h.open({ db: mainPath, maxResults: 200 }, { embedder, tuning: { flags: false } });
  const serving = await h.open({ db: out, maxResults: 200 }, { embedder, tuning: { flags: false } });
  const asked = [
    ['search_by_meaning', { request: REQUEST, limit: 25 }], ['search_by_meaning', { request: REQUEST, limit: 25, offset: 100 }], ['search_by_meaning', { request: REQUEST, limit: 25, offset: 175 }],
    ['search_by_meaning', { request: REQUEST, keywords: 'SERVEDWORD', limit: 25 }], ['search_by_meaning', { request: REQUEST, keywords: 'SERVEDWORD', keywords_mode: 'require', limit: 25 }],
    ['match_resume', { resume: PROFILE, limit: 200 }], ['similar_jobs', { ids: [jobId(ALPHA, url('served0'))], scope: 'any', limit: 200 }], ['similar_jobs', { ids: [jobId(BETA, url('served1'))], scope: 'other_companies', limit: 50 }],
  ];
  for (const [tool, args] of asked) assert.equal(h.text(await h.call(serving, tool, args)), h.text(await h.call(main, tool, args)), `${tool} ${JSON.stringify(args)}`);
});
