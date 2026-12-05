// Run: node --test mcp/companytype.test.mjs
// The company type (company_tags, which a step of the operator's pipeline writes, not in this repository: what kind of business the employer is), at the tool-handler boundary and, as for every test of the handlers, once
// without the search index and once with it: filter_jobs includes and excludes by it, the same two conditions are in the filter object of search_jobs and match_resume, results and
// get_job show the tag of the company, and a file without the table is served without the condition.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, addCompanyTags, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003', ACME = '0999000002005', ORPHAN = '0999000000000';
// Pevlo builds, Torumi makes its own product, Selmina is judged to place engineers (with SI as its second type), KVX is SI (with staffing as its second type: not a match for staffing),
// Acme has no row (not judged), and the company that is in no registry was judged unknown
const TAGS = { [PEVLO]: ['other_industry', null], [TORUMI]: ['product', null], [SELMINA]: ['staffing', 'si_contract'], [KVX]: ['si_contract', 'staffing'], [ORPHAN]: ['unknown', null] };
const tagDb = async (tags = TAGS, name = 'tags') => (await makeFixtureDb(join(tmp.dir, name), { companyTags: tags })).path;
const filter = (service, args = {}) => call(service, 'filter_jobs', { limit: 25, ...args }).then(json);
const COMPANY_NAME = { [PEVLO]: '架空建設株式会社', [TORUMI]: 'トルミ自動車株式会社', [SELMINA]: 'セルミナグループ株式会社', [KVX]: 'ＫＶＸ情報システム株式会社', [ACME]: 'Acme Japan K.K.' };

// how many postings are served for each company (the sum of these is what a type may select)
async function sizes(service) {
  const out = {};
  for (const company of [PEVLO, TORUMI, SELMINA, KVX, ACME, ORPHAN]) out[company] = (await filter(service, { company: company === ORPHAN ? undefined : company, limit: 1, ...(company === ORPHAN ? { query: '事務スタッフ' } : {}) })).total;
  return out;
}
const sum = (size, companies) => companies.reduce((n, company) => n + size[company], 0);

t('company_type keeps the postings of companies of the types asked for and exclude_company_type leaves out those of the types it names; both on the tag, never on the secondary', async () => {
  const service = await open({ db: await tagDb() });
  const size = await sizes(service);
  const everything = (await filter(service, {})).total;
  assert.ok(size[TORUMI] > 1 && size[SELMINA] > 1 && size[KVX] > 1, 'the made-up companies have postings');
  const total = async (args) => (await filter(service, args)).total;
  assert.equal(await total({ company_type: ['product'] }), size[TORUMI]);
  assert.equal(await total({ company_type: ['staffing'] }), size[SELMINA], 'KVX has staffing as its second type only');
  assert.equal(await total({ company_type: ['si_contract'] }), size[KVX], 'and Selmina has si_contract as its second type only');
  assert.equal(await total({ company_type: ['product', 'other_industry'] }), size[TORUMI] + size[PEVLO]);
  assert.equal(await total({ exclude_company_type: ['staffing'] }), everything - size[SELMINA], 'Acme has no row and passes; KVX has staffing as a second type and passes');
  assert.equal(await total({ exclude_company_type: ['staffing', 'si_contract'] }), everything - size[SELMINA] - size[KVX]);
  assert.equal(await total({ exclude_company_type: ['staffing'], company_type: ['product', 'staffing'] }), size[TORUMI], 'both: product or staffing, but not staffing');
  assert.equal(await total({ company_type: ['unknown'] }), size[ORPHAN]);
  assert.equal(await total({ company_type: ['product'], query: '営業' }) >= 1, true, 'with a keyword');
  assert.equal(await total({ company_type: ['staffing'], company: TORUMI }), 0);
});

t('a company with no row fails company_type and passes exclude_company_type; include_unstated lets the companies that are not judged (no row, or unknown) through company_type, and changes nothing for an exclusion', async () => {
  const service = await open({ db: await tagDb() });
  const size = await sizes(service);
  const everything = (await filter(service, {})).total;
  const total = async (args) => (await filter(service, args)).total;
  assert.equal(await total({ company_type: ['product'] }), size[TORUMI], 'Acme (no row) and the unknown one fail');
  assert.equal(await total({ company_type: ['product'], include_unstated: true }), size[TORUMI] + size[ACME] + size[ORPHAN]);
  assert.equal(await total({ company_type: ['staffing'], include_unstated: true }), size[SELMINA] + size[ACME] + size[ORPHAN]);
  assert.equal(await total({ exclude_company_type: ['staffing'], include_unstated: true }), everything - size[SELMINA]);
  assert.equal(await total({ exclude_company_type: ['product', 'unknown'] }), everything - size[TORUMI] - size[ORPHAN]);
  const lonely = await open({ db: await tagDb({ [TORUMI]: ['product', null] }, 'one') });
  assert.equal((await filter(lonely, { exclude_company_type: ['staffing'] })).total, (await filter(lonely, {})).total, 'with one company judged, an exclusion of another type still keeps everything');
  assert.equal((await filter(lonely, { company_type: ['staffing'] })).total, 0);
});

t('results and get_job show the type of the company, and its second type when there is one; a company that was not judged shows none', async () => {
  const service = await open({ db: await tagDb() });
  const first = async (company) => (await filter(service, { company, limit: 1 })).results[0];
  const torumi = await first(TORUMI), selmina = await first(SELMINA), kvx = await first(KVX), acme = await first(ACME);
  assert.equal(torumi.company_type, 'product');
  assert.ok(!('company_type_secondary' in torumi), 'no second type, no key');
  assert.deepEqual([selmina.company_type, selmina.company_type_secondary], ['staffing', 'si_contract']);
  assert.deepEqual([kvx.company_type, kvx.company_type_secondary], ['si_contract', 'staffing']);
  assert.ok(!('company_type' in acme), 'not judged: no key');
  assert.deepEqual(Object.keys(selmina).slice(0, 5), ['id', 'title', 'company', 'company_type', 'company_type_secondary'], 'next to the company');
  const search = json(await call(service, 'search_jobs', { query: 'エンジニア', limit: 25 })).results;
  assert.ok(search.length >= 2 && search.every((r) => (r.company === COMPANY_NAME[ACME] ? !('company_type' in r) : typeof r.company_type === 'string')), 'search_jobs shows it too');
  const match = json(await call(service, 'match_resume', { resume: 'エンジニアの経験', limit: 25 }));
  assert.ok(match.results.some((r) => r.company_type), 'and match_resume');
  const selminaId = jobId(SELMINA, 'https://careers.selmina.example/jobs/6');
  const job = json(await call(service, 'get_job', { id: selminaId }));
  assert.deepEqual([job.company.type, job.company.type_secondary, job.company.name], ['staffing', 'si_contract', COMPANY_NAME[SELMINA]]);
  const acmeJob = json(await call(service, 'get_job', { id: jobId(ACME, 'https://acme.example/careers/9') }));
  assert.ok(!('type' in acmeJob.company) && !('type_secondary' in acmeJob.company));
});

t('the filter object of search_jobs and match_resume takes the same two conditions', async () => {
  const service = await open({ db: await tagDb() });
  const companies = (found) => [...new Set(found.results.map((r) => r.company))].sort();
  const search = async (filterObject, query = 'エンジニア') => companies(json(await call(service, 'search_jobs', { query, limit: 25, filter: filterObject })));
  assert.deepEqual(await search({ company_type: ['staffing'] }), [COMPANY_NAME[SELMINA]]);
  assert.deepEqual(await search({ company_type: ['si_contract'] }), [COMPANY_NAME[KVX]], 'on the tag, not on the secondary');
  const excluded = await search({ exclude_company_type: ['staffing'] });
  assert.ok(!excluded.includes(COMPANY_NAME[SELMINA]) && excluded.includes(COMPANY_NAME[KVX]), String(excluded));
  const included = await search({ company_type: ['product'], include_unstated: true }, '営業');
  assert.ok(included.includes(COMPANY_NAME[TORUMI]) && !included.includes(COMPANY_NAME[SELMINA]) && !included.includes(COMPANY_NAME[PEVLO]), String(included));
  const untagged = await search({ exclude_company_type: ['staffing', 'product', 'si_contract', 'other_industry'] }, '営業');
  assert.ok(untagged.every((name) => name === COMPANY_NAME[ACME] || name === undefined), `only companies that are not judged: ${untagged}`);
  const match = async (filterObject) => companies(json(await call(service, 'match_resume', { resume: 'エンジニアの経験 営業 経理', limit: 25, filter: filterObject })));
  assert.deepEqual(await match({ company_type: ['product'] }), [COMPANY_NAME[TORUMI]]);
  assert.ok(!(await match({ exclude_company_type: ['product'] })).includes(COMPANY_NAME[TORUMI]));
  assert.deepEqual(await match({ company_type: ['staffing'], include_unstated: true }).then((names) => names.includes(COMPANY_NAME[TORUMI])), false);
  for (const bad of [{ company_type: ['x'] }, { company_type: [] }, { exclude_company_type: 'staffing' }, { company_type: ['product', 'product', 'staffing', 'si_contract', 'other_industry', 'unknown'] }, { exclude_company_type: ["staffing') OR 1=1 --"] }]) {
    for (const [tool, base] of [['search_jobs', { query: '経理' }], ['match_resume', { resume: 'x' }]]) {
      const r = await service.tools[tool].handler({ ...base, filter: bad });
      assert.equal(r.isError, true, `${tool} ${JSON.stringify(bad)}`);
      assert.match(text(r), /^Invalid arguments for /);
    }
    assert.equal((await service.tools.filter_jobs.handler(bad)).isError, true, JSON.stringify(bad));
  }
});

t('public mode and the hidden part-time-only postings hold as for every other condition', async () => {
  const path = await tagDb();
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  const found = await filter(pub, { company_type: ['staffing'] });
  assert.ok(found.results.every((r) => r.url !== 'https://en-gage.example/selmina/10'), 'the restricted posting of Selmina is not listed');
  const served = await filter(await open({ db: path }), { company_type: ['staffing'] });
  assert.ok(found.total < served.total, 'and it is not counted');
});

t('a file without the table starts and has no company_type; a table nobody has filled yet, and one without the second type, are told apart', async () => {
  const logs = [];
  const bare = await open({ db: (await makeFixtureDb(join(tmp.dir, 'bare'), {})).path }, { log: (m) => logs.push(m) });
  assert.match(logs.join('\n'), /company types: not available \(the file has no table company_tags\)/);
  assert.equal(bare.tools.filter_jobs.inputSchema.shape.company_type, undefined);
  assert.equal(bare.tools.filter_jobs.inputSchema.shape.exclude_company_type, undefined);
  assert.equal(bare.tools.search_jobs.inputSchema.shape.filter, undefined, 'nothing to filter by at all');
  assert.equal((await bare.tools.filter_jobs.handler({ company_type: ['product'] })).isError, true);
  assert.doesNotMatch(bare.tools.filter_jobs.description, /company_type/);
  assert.equal((await filter(bare, {})).total > 0, true, 'and everything else works');

  const emptyLogs = [];
  const empty = await open({ db: await tagDb({}, 'empty') }, { log: (m) => emptyLogs.push(m) });
  assert.match(emptyLogs.join('\n'), /company types: not available \(the table company_tags is there, but no company that has postings is tagged yet\)/);
  assert.equal(empty.tools.filter_jobs.inputSchema.shape.company_type, undefined, 'a condition that can find nothing is not offered');

  const plain = join(tmp.dir, 'plain');
  const { path } = await makeFixtureDb(plain, {});
  const rw = new DatabaseSync(path);
  addCompanyTags(rw, TAGS, { secondary: false });
  rw.close();
  const without = await open({ db: path });
  const selminaJob = json(await call(without, 'get_job', { id: jobId(SELMINA, 'https://careers.selmina.example/jobs/6') }));
  assert.equal(selminaJob.company.type, 'staffing');
  assert.ok(!('type_secondary' in selminaJob.company), 'a table without the second type shows the type only');
  assert.equal((await filter(without, { company_type: ['staffing'] })).total > 0, true);
});

t.index('the search index made before the table existed is still the index: the type has no token, and a keyword search with it goes through the index', async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'before'), { withIndex: true });
  const rw = new DatabaseSync(path);
  addCompanyTags(rw, TAGS);
  rw.close();
  const logs = [];
  const service = await open({ db: path }, { log: (m) => logs.push(m) });
  assert.equal(service.search.mode, 'index', logs.join('\n'));
  const found = json(await call(service, 'search_jobs', { query: 'エンジニア', limit: 25, filter: { exclude_company_type: ['staffing'] } }));
  assert.ok(found.results.length > 0 && found.results.every((r) => r.company !== COMPANY_NAME[SELMINA]));
});

t('the description tells the model what the type is, how it was judged and how far to trust it', async () => {
  const service = await open({ db: await tagDb() });
  const description = service.tools.filter_jobs.inputSchema.shape.company_type.description;
  assert.match(description, /judged once per company by a model/i);
  assert.match(text(await call(service, 'job_search_guide', { topic: 'companies' })), /company_type \(judged by a machine from registry data and its postings, with its quote\)/, 'what it was judged from is the guide\'s');
  assert.match(description, /about 96% precision for staffing and 100% for product on 148 companies/);
  assert.match(description, /secondary[^.]*hint/);
  assert.match(description, /staffing[^;.]*(dispatch|SES)/);
  assert.match(description, /no tag[^.]*include_unstated|include_unstated[^.]*no tag/i);
  assert.match(description, /\d+ of \d+ are tagged/);
  const exclude = service.tools.filter_jobs.inputSchema.shape.exclude_company_type.description;
  assert.match(exclude, /staffing/);
  assert.match(exclude, /no tag[^.]*passes/i);
  assert.match(service.tools.filter_jobs.description, /company_type/);
  assert.match(service.tools.search_jobs.description, /company_type/);
});
