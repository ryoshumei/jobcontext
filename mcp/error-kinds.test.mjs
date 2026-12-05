// Run: node --test mcp/error-kinds.test.mjs
// Every failure a tool can end in has a kind, one word of a fixed list (errors.mjs ERROR_KINDS), which server.mjs puts at the end of the log line of the call (", error: no_company"),
// so that Cloud Logging can tell failures apart and nothing of what was asked gets into the log. Here: the kind of each failure at the handler boundary, over the made-up database
// of testdb.mjs; the log line itself is in http.test.mjs (rate_limited, failed) and journal.test.mjs (journal).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, FIXTURE_JOBS, makeFixtureDb } from './testdb.mjs';

const { ERROR_KINDS, ToolError, errorKindOf, failure } = await import('./errors.mjs');
const { EMBEDDING_MESSAGES } = await import('./vectors.mjs');
const { tmp, open, call, text, t } = await createHarness();
const PEVLO_KEIRI = '0999000002001-dd671a3c2e34';

const kindOf = async (service, tool, args) => { const r = await call(service, tool, args); assert.equal(r.isError, true, `${tool} ${JSON.stringify(args)}: ${text(r).slice(0, 100)}`); return errorKindOf(r); };

t('a company that no name stands for is no_company (an unknown number, a text that is only a legal form, a name nobody has), one that too many stand for is too_many_companies', async () => {
  const service = await open();
  for (const company of ['カフィロ', '0999000006002', '株式会社']) assert.equal(await kindOf(service, 'filter_jobs', { company }), 'no_company', company);
  assert.equal(await kindOf(service, 'search_jobs', { query: '経理', company: 'カフィロ' }), 'no_company');
  assert.equal(await kindOf(service, 'match_resume', { resume: '経理の経験', company: 'カフィロ' }), 'no_company');
  const crowd = Array.from({ length: 120 }, (_, n) => [`0999000006${101 + n}`, `共通名${n}株式会社`, 100, null, null, null, null]);
  const jobs = crowd.map(([id], n) => [id, `https://crowd.example/${n}`, 'html', `求人${n}`, null, null, null, 'クラウド基盤の運用']);
  const { path } = await makeFixtureDb(join(tmp.dir, 'crowd'), { withVectors: false, companies: crowd, jobs });
  assert.equal(await kindOf(await open({ db: path }), 'filter_jobs', { company: '共通名' }), 'too_many_companies');
});

t('a source the database does not have is unknown_source; a query that cannot be searched is invalid_query', async () => {
  const service = await open();
  assert.equal(await kindOf(service, 'search_jobs', { query: '経理', sources: ['nosuchboard'] }), 'unknown_source');
  assert.equal(await kindOf(service, 'filter_jobs', { sources: ['nosuchboard'] }), 'unknown_source');
  for (const query of ['S', 'AAAAAAAAAAAAAAAA']) assert.equal(await kindOf(service, 'search_jobs', { query }), 'invalid_query', query);
});

t('get_job: something that is not an id is invalid_id, an id no posting has is no_posting, an offset past the end of the text is invalid_offset', async () => {
  const service = await open();
  assert.equal(await kindOf(service, 'get_job', { id: 'SECRET-is-not-an-id' }), 'invalid_id');
  assert.equal(await kindOf(service, 'get_job', { id: '0999000002001-000000000000' }), 'no_posting');
  assert.equal(await kindOf(service, 'get_job', { id: PEVLO_KEIRI, offset: 99_999 }), 'invalid_offset');
});

t('an argument the tool cannot use is invalid_argument: an empty profile, a filter with a condition it does not have, and a value the handler checks again against its own schema', async () => {
  const service = await open();
  assert.equal(await kindOf(service, 'match_resume', { resume: '   ' }), 'invalid_argument');
  const layered = await makeFixtureDb(join(tmp.dir, 'layered'), { withVectors: false, fields: {}, layer4: { [FIXTURE_JOBS[0][1]]: { salary_period: 'month' } } }); // a file that has the filter argument
  const filtered = await open({ db: layered.path });
  assert.equal(await kindOf(filtered, 'search_jobs', { query: '経理', filter: { nonsense: 1 } }), 'invalid_argument');
  assert.equal(await kindOf(filtered, 'match_resume', { resume: '経理の経験', filter: { company: 'トルミ' } }), 'invalid_argument', 'company is an argument of its own, not a condition of the filter (employment is read as the argument: filter-arguments.test.mjs)');
  const direct = await service.tools.search_jobs.handler({ query: '経理', limit: 0 }); // the SDK would have refused it first; the handler does not rely on that
  assert.equal(direct.isError, true);
  assert.equal(errorKindOf(direct), 'invalid_argument');
});

t('what the file cannot do now is unavailable: conditions on fields it does not have, the employment types, match_resume with no embedding model', async () => {
  const service = await open();
  assert.equal(await kindOf(service, 'filter_jobs', { remote: ['full'] }), 'unavailable', 'the default fixture has no extracted fields');
  assert.equal(await kindOf(service, 'filter_jobs', { employment: ['regular'] }), 'unavailable', 'nor employment types');
  const bare = await open({}, { embedder: null });
  assert.equal(await kindOf(bare, 'match_resume', { resume: '経理の経験' }), 'unavailable');
  assert.equal(await kindOf(bare, 'similar_jobs', { ids: [PEVLO_KEIRI] }), 'unavailable', 'nor does similar_jobs: without the embedding model it does not know which vectors to read');
  const vectorless = await makeFixtureDb(join(tmp.dir, 'vectorless'), { withVectors: false });
  assert.equal(await kindOf(await open({ db: vectorless.path }), 'similar_jobs', { ids: [PEVLO_KEIRI] }), 'unavailable', 'a file with no vectors');
});

t('similar_jobs: a seed that is no id is invalid_id, one no posting has is no_posting (as for get_job), one that has no complete vectors is not_embedded, and a scope it does not have is invalid_argument', async () => {
  const half = await makeFixtureDb(join(tmp.dir, 'half-embedded'));
  const db = new DatabaseSync(half.path);
  db.prepare('DELETE FROM job_chunks WHERE final_url = ?').run(FIXTURE_JOBS[0][1]); // the posting is served and has no map: no vectors to start from
  db.close();
  const service = await open({ db: half.path });
  assert.equal(await kindOf(service, 'similar_jobs', { ids: ['SECRET-is-not-an-id'] }), 'invalid_id');
  assert.equal(await kindOf(service, 'similar_jobs', { ids: ['0999000002001-000000000000'] }), 'no_posting');
  assert.equal(await kindOf(service, 'similar_jobs', { ids: [PEVLO_KEIRI] }), 'not_embedded');
  const direct = await service.tools.similar_jobs.handler({ ids: [PEVLO_KEIRI], scope: 'nowhere' }); // the SDK would have refused it first; the handler does not rely on that
  assert.equal(direct.isError, true);
  assert.equal(errorKindOf(direct), 'invalid_argument');
});

t('an embedding service that fails is embedding_failed, whatever it said', async () => {
  const failing = { model: 'fake-hash', dim: 64, embed: async () => { throw Object.assign(new Error('Vertex said no'), { status: 503 }); } };
  const service = await open({}, { embedder: failing });
  const r = await call(service, 'match_resume', { resume: '経理の経験' });
  assert.equal(r.isError, true);
  assert.equal(text(r), EMBEDDING_MESSAGES.unavailable);
  assert.equal(errorKindOf(r), 'embedding_failed');
});

t('the kinds are a fixed list that nothing outside it can enter: an error with a kind that is not on it is refused where it is made, and a result nobody marked is "failed"', () => {
  assert.deepEqual(Object.keys(ERROR_KINDS).sort(), ['burst_limit', 'daily_limit', 'embedding_failed', 'failed', 'invalid_argument', 'invalid_id', 'invalid_offset', 'invalid_query', 'journal', 'no_company', 'no_posting', 'not_embedded', 'rate_limited', 'too_many_companies', 'unavailable', 'unknown_source']);
  for (const [kind, meaning] of Object.entries(ERROR_KINDS)) {
    assert.match(kind, /^[a-z]+(_[a-z]+)*$/, 'a word for a log line: lower case and underscores');
    assert.ok(meaning.length > 20, `${kind}: what it means is written`);
    assert.equal(errorKindOf(failure('message', kind)), kind);
  }
  assert.throws(() => new ToolError('x', 'SECRET query text'), RangeError);
  assert.throws(() => failure('x', 'whatever'), RangeError);
  assert.equal(new ToolError('x').kind, 'invalid_argument', 'the default');
  assert.equal(errorKindOf({ isError: true, content: [{ type: 'text', text: 'made by nobody we know' }] }), 'failed');
  assert.equal(failure('x', 'failed').isError, true);
  assert.deepEqual(Object.keys(failure('x', 'failed')), ['isError', 'content'], 'the result a client gets has nothing more than it ever had: the kind is not in it');
  assert.equal(JSON.stringify(failure('x', 'no_company')), '{"isError":true,"content":[{"type":"text","text":"x"}]}');
});
