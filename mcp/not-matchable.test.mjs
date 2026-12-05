// Run: node --test mcp/not-matchable.test.mjs
// match_resume ranks the postings that have vectors. A served posting without them (a restricted posting that nobody paid to embed, one whose chunks are not all embedded) is never in its
// answer, and an answer that is empty or short for that reason must not be silent about it: the server says at start how many served postings have no complete vectors, and a call says
// how many its scope holds (not_matchable), with where to find them. Over a file made as the operator makes it: the restricted postings have a map and no vectors.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';

const { buildVectors } = await import('../vectors/build.mjs');
const { tmp, open, call, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004';
const url = (name) => `https://nomatch.example/${name}`;
const job = (company, name, source, extra) => [company, url(name), source, `NMWORD ${name}`, '東京都', null, null, `NMWORD ${name} の募集です。経理の経験を活かせます。\n`, extra];
const JOBS = [
  job(PEVLO, 'pevlo-1', 'hrmos'), job(PEVLO, 'pevlo-2', 'hrmos'),
  job(SELMINA, 'selmina-ok', 'hrmos'),
  job(SELMINA, 'selmina-restricted-workday', 'workday', { ai_restricted: 1 }),
  job(SELMINA, 'selmina-restricted-greenhouse', 'greenhouse', { ai_restricted: 1 }),
  job(SELMINA, 'selmina-restricted-excluded', 'workday', { ai_restricted: 1 }), // taken out of service: served nowhere
  job(SELMINA, 'selmina-restricted-parttime', 'workday', { ai_restricted: 1 }), // offers part-time work only: hidden unless the operator shows it
  job(TORUMI, 'torumi-r1', 'workday', { ai_restricted: 1 }), job(TORUMI, 'torumi-r2', 'workday', { ai_restricted: 1 }), // a company whose postings are all restricted
];
const FIELDS = Object.fromEntries(JOBS.map((j) => [j[1], j[3].includes('greenhouse') ? ['contract'] : j[3].includes('parttime') ? ['part_time'] : ['regular']]));
const made = async (name, { exclusions = [[SELMINA, url('selmina-restricted-excluded')]] } = {}) => {
  const layer4 = { [url('pevlo-1')]: { remote: 'full' } }; // one posting with extracted fields, so that the file offers the filter argument
  const { path, embedder } = await makeFixtureDb(join(tmp.dir, name), { jobs: JOBS, fields: FIELDS, layer4, exclusions, withVectors: false });
  const db = new DatabaseSync(path);
  await buildVectors(db, { embedder, includeAiRestricted: false, log: () => {} }); // as the operator's build does: a restricted posting gets its map and no vector
  db.close();
  return path;
};
const RESUME = '経理の経験が5年あります。NMWORD の仕事を探しています。';
const names = (found) => found.results.map((r) => r.url.replace('https://nomatch.example/', '')).sort();

t('a scope that holds served postings without vectors says how many, with where to find them; a scope that holds none says nothing', async () => {
  const service = await open({ db: await made('serve'), aiRestricted: 'serve' });
  const match = async (args) => json(await call(service, 'match_resume', { resume: RESUME, limit: 25, ...args }));
  const selmina = await match({ company: SELMINA });
  assert.deepEqual(names(selmina), ['selmina-ok'], 'what has vectors is ranked');
  assert.equal(selmina.not_matchable.total, 2, 'the two restricted postings that are served (not the excluded one, not the part-time-only one)');
  assert.match(selmina.not_matchable.hint, /no vectors yet, so match_resume cannot rank them/);
  assert.match(selmina.not_matchable.hint, /search_jobs and filter_jobs find them/);
  assert.deepEqual(Object.keys(selmina.not_matchable), ['total', 'hint']);
  // the case of the review: every posting of the company is restricted, the answer is empty and says why
  const torumi = await match({ company: TORUMI });
  assert.deepEqual(torumi.results, []);
  assert.equal(torumi.not_matchable.total, 2);
  assert.equal(json(await call(service, 'filter_jobs', { company: TORUMI })).total, 2, 'and filter_jobs finds them');
  // nothing without vectors in the scope: nothing said
  const pevlo = await match({ company: PEVLO });
  assert.equal(pevlo.results.length, 2);
  assert.ok(!('not_matchable' in pevlo), JSON.stringify(pevlo));
  // the scope is the scope of the call: the sources, the employment types (as the argument and inside filter), the conditions of the filter
  assert.equal((await match({ company: SELMINA, sources: ['workday'] })).not_matchable.total, 1);
  assert.equal((await match({ company: SELMINA, sources: ['greenhouse'] })).not_matchable.total, 1);
  assert.ok(!('not_matchable' in await match({ company: SELMINA, sources: ['hrmos'] })));
  assert.equal((await match({ company: SELMINA, employment: ['contract'] })).not_matchable.total, 1);
  assert.equal((await match({ company: SELMINA, filter: { employment: ['regular'] } })).not_matchable.total, 1);
  assert.equal((await match({ company: SELMINA, filter: { employment: ['contract', 'regular'] } })).not_matchable.total, 2);
  assert.equal((await match({})).not_matchable.total, 4, 'no company: every served posting without vectors (two of Selmina, two of Torumi)');
  assert.equal((await match({ sources: ['workday'] })).not_matchable.total, 3);
});

t('a posting that is not served is not counted: public mode serves no restricted posting, so there is nothing to say; the part-time-only one counts when the operator shows it', async () => {
  const path = await made('modes');
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  const selmina = json(await call(pub, 'match_resume', { resume: RESUME, company: SELMINA, limit: 25 }));
  assert.deepEqual(names(selmina), ['selmina-ok']);
  assert.ok(!('not_matchable' in selmina), 'the restricted postings are in no answer of public mode');
  const shown = await open({ db: path, aiRestricted: 'serve', partTimeOnly: 'show' });
  assert.equal(json(await call(shown, 'match_resume', { resume: RESUME, company: SELMINA, limit: 25 })).not_matchable.total, 3, 'the part-time-only restricted posting is served now, and has no vectors');
});

t('the server says at start how many served postings have no complete vectors, once, and says nothing when there are none', async () => {
  const logs = [];
  const service = await open({ db: await made('log'), aiRestricted: 'serve' }, { log: (line) => logs.push(line) });
  assert.equal(await service.preload(), true);
  const loaded = logs.filter((line) => /^vector index/.test(line));
  assert.equal(loaded.length, 2, loaded.join('\n'));
  assert.match(loaded[0], /^vector index loaded: 3 postings, 3 chunks/);
  assert.match(loaded[1], /^vector index: 4 of the 7 postings served have no complete vectors, so the tools that rank by meaning \(search_by_meaning, similar_jobs, match_resume\) cannot rank them \(search_jobs, filter_jobs and get_job find them; vectors\/build\.mjs embeds them, the restricted ones with --include-ai-restricted\)$/);
  const offLogs = [];
  const off = await open({ db: await made('log-off'), aiRestricted: 'serve', matchResume: 'off' }, { log: (line) => offLogs.push(line) });
  await off.preload();
  assert.match(offLogs.find((line) => /have no complete vectors/.test(line)), /so the tools that rank by meaning \(search_by_meaning, similar_jobs\) cannot rank them/, 'match_resume is not named where it is not offered');
  const quiet = [];
  const pub = await open({ db: await made('log-public'), aiRestricted: 'exclude' }, { log: (line) => quiet.push(line) });
  await pub.preload();
  assert.equal(quiet.filter((line) => /^vector index/.test(line)).length, 1, 'public mode serves only postings that have vectors');
  assert.match(quiet.find((line) => /^vector index loaded/.test(line)), /^vector index loaded: 3 postings/);
});

t('the description of search_by_meaning says that not_matchable exists and what it means, and match_resume and similar_jobs point to it (the sentence was said three times; found in a review)', async () => {
  const service = await open({ db: await made('description') });
  const sentence = /not_matchable counts the postings in scope that have no vectors yet, which cannot be ranked; search_jobs and filter_jobs find them\./;
  assert.match(service.tools.search_by_meaning.description, sentence);
  assert.doesNotMatch(service.tools.match_resume.description, sentence);
  assert.doesNotMatch(service.tools.similar_jobs.description, sentence);
  assert.match(service.tools.match_resume.description, /not_matchable and partial are as in search_by_meaning\./);
  assert.match(service.tools.similar_jobs.description, /not_matchable and partial are as in search_by_meaning\./);
});
