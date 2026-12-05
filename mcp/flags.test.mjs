// Run: node --test mcp/flags.test.mjs
// The flags of a posting (job_flags: who the title is aimed at, whether a posting that states no years still asks for experience), at the tool handlers, once without the search index and
// once with it: the new_grad switch, the facts in every result (asks_experience is a fact and never a cut), and a file without the flags, which is served all the same. The rules are tested in
// posting-rules.test.mjs, the table and its writer in flags-table.test.mjs.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004';
const URL_OF = (name) => `https://flags.example/${name}`;
const POSTING = (company, name, title) => [company, URL_OF(name), 'hrmos', title ?? `FLAGWORD ${name}`, '東京都', null, null, `FLAGWORD ${name}の募集です。\n`];
const POSTINGS = [
  POSTING(SELMINA, 'fz1', '【27卒】総合職 FLAGWORD fz1'), POSTING(SELMINA, 'fz2', '【第二新卒歓迎】営業 FLAGWORD fz2'), POSTING(PEVLO, 'fz3', 'インターンシップ FLAGWORD fz3'),
  POSTING(PEVLO, 'fz4'), POSTING(TORUMI, 'fz5', '新卒採用 FLAGWORD fz5'), POSTING(TORUMI, 'fz6'), POSTING(SELMINA, 'fz7'), POSTING(PEVLO, 'fz8'), POSTING(TORUMI, 'fz9'),
];
const TYPES = Object.fromEntries(POSTINGS.map((p) => [p[1], ['regular']]));
// what the table says (decoupled from the rules): fz1, fz2, fz3 and fz5 are aimed at students; fz4 and fz5 state no years and ask for experience; fz7 does too but states 0 years (a flag that is out
// of date: the years of the table win); fz6 states no years and nothing asks; fz8 states 2 years; fz9 was never processed
const FLAG_ROWS = {
  fz1: { new_grad: 'new_grad' }, fz2: { new_grad: 'second_new_grad' }, fz3: { new_grad: 'internship' }, fz4: { asks_experience: 1 }, fz5: { new_grad: 'new_grad', asks_experience: 1 }, fz7: { asks_experience: 1 },
};
const LAYER4 = {
  fz1: { remote: 'hybrid' }, fz2: { remote: 'full' }, fz3: {}, fz4: { remote: 'hybrid' }, fz5: {}, fz6: { remote: 'hybrid' }, fz7: { required_experience_years: 0 }, fz8: { required_experience_years: 2 },
  // fz9: not in the table: nobody read it
};
const flagsDb = async ({ flags = FLAG_ROWS, name = 'flags', jobs = POSTINGS } = {}) => (await makeFixtureDb(join(tmp.dir, name), {
  jobs, fields: TYPES, layer4: Object.fromEntries(Object.entries(LAYER4).map(([short, columns]) => [URL_OF(short), columns])),
  ...(flags ? { flags: Object.fromEntries(Object.entries(flags).map(([short, row]) => [URL_OF(short), row])) } : {}),
})).path;
const nameOf = (result) => result.url.replace('https://flags.example/', '');
const names = (found) => found.results.map(nameOf).sort();
const filter = (service, args = {}) => call(service, 'filter_jobs', { limit: 25, ...args }).then(json);
const idOf = (name) => jobId(POSTINGS.find((p) => p[1] === URL_OF(name))[0], URL_OF(name));
const byName = (found) => Object.fromEntries(found.results.map((r) => [nameOf(r), r]));

t('new_grad: true returns only the postings aimed at new graduates, in filter_jobs and in the filter of the other tools, and each result says which kind', async () => {
  const service = await open({ db: await flagsDb() });
  const found = await filter(service, { new_grad: true });
  assert.deepEqual([found.total, names(found)], [4, ['fz1', 'fz2', 'fz3', 'fz5']]);
  const all = byName(found);
  assert.deepEqual(Object.fromEntries(Object.entries(all).map(([name, r]) => [name, r.new_grad_kind])), { fz1: 'new_grad', fz2: 'second_new_grad', fz3: 'internship', fz5: 'new_grad' });
  assert.equal((await filter(service, {})).total, 9, 'without the switch every posting');
  assert.deepEqual(names(await filter(service, { new_grad: true, remote: ['hybrid'] })), ['fz1'], 'with another condition: both must hold');
  assert.deepEqual(names(await filter(service, { new_grad: true, include_unstated: true, remote: ['hybrid'] })), ['fz1', 'fz3', 'fz5'], 'include_unstated works for the other conditions as before; it does not touch the switch');
  assert.deepEqual(names(await filter(service, { new_grad: true, company: SELMINA })), ['fz1', 'fz2']);
  assert.deepEqual(names(await filter(service, { new_grad: true, query: 'FLAGWORD' })), ['fz1', 'fz2', 'fz3', 'fz5'], 'with a keyword as well');
  assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'FLAGWORD', limit: 25, filter: { new_grad: true } }))), ['fz1', 'fz2', 'fz3', 'fz5']);
  const profile = 'FLAGWORD fz1の募集です。\n';
  assert.deepEqual(names(json(await call(service, 'match_resume', { resume: profile, limit: 25, filter: { new_grad: true } }))), ['fz1', 'fz2', 'fz3', 'fz5']);
  for (const bad of [false, 'true', 1, null, [true]]) {
    assert.equal((await service.tools.filter_jobs.handler({ new_grad: bad })).isError, true, JSON.stringify(bad));
    assert.equal((await service.tools.search_jobs.handler({ query: 'FLAGWORD', filter: { new_grad: bad } })).isError, true, JSON.stringify(bad));
  }
});

t('every result carries the facts, whether or not the switch was used: who the title is aimed at, and for a posting that states no years, whether its text asks for experience', async () => {
  const service = await open({ db: await flagsDb() });
  const lists = {
    filter_jobs: byName(await filter(service, {})),
    search_jobs: byName(json(await call(service, 'search_jobs', { query: 'FLAGWORD', limit: 25 }))),
    match_resume: byName(json(await call(service, 'match_resume', { resume: 'FLAGWORD fz1の募集です。\n', limit: 25 }))),
  };
  for (const [tool, all] of Object.entries(lists)) {
    assert.equal(all.fz1.new_grad_kind, 'new_grad', tool);
    assert.equal(all.fz2.new_grad_kind, 'second_new_grad', tool);
    assert.equal(all.fz3.new_grad_kind, 'internship', tool);
    assert.ok(!('new_grad_kind' in all.fz4) && !('new_grad_kind' in all.fz6), `${tool}: no kind where the title is aimed at nobody in particular`);
    assert.equal(all.fz4.asks_experience, true, `${tool}: states no years, and the text asks`);
    assert.equal(all.fz5.asks_experience, true, tool);
    assert.equal(all.fz4.experience_not_stated, true, `${tool}: and says that the years are not stated`);
    assert.ok(!('asks_experience' in all.fz6), `${tool}: states no years and nothing asks: no mark`);
    assert.ok(!('asks_experience' in all.fz7), `${tool}: states 0 years: a flag in the table is not shown for it`);
    assert.ok(!('asks_experience' in all.fz8) && all.fz8.extracted.experience_years === 2, tool);
  }
  const read = async (name) => json(await call(service, 'get_job', { id: idOf(name) }));
  assert.equal((await read('fz1')).new_grad_kind, 'new_grad');
  assert.equal((await read('fz4')).asks_experience, true);
  assert.ok(!('asks_experience' in await read('fz7')));
  assert.ok(!('new_grad_kind' in await read('fz6')));
});

t('max_years: 0 leaves out only the postings that STATE more than 0 years: a posting that states none and whose text asks for experience stays, with asks_experience in its result (a fact is returned, a cut on an inference is not made)', async () => {
  const service = await open({ db: await flagsDb() });
  const zero = await filter(service, { experience: { max_years: 0 } });
  // fz8 states 2 years: out. Every other posting stays: fz7 states 0, fz4 and fz5 state none and ask for experience (the flag is on them), fz1, fz2, fz3, fz6 state none and nothing asks, fz9 was never processed
  assert.deepEqual([zero.total, names(zero)], [8, ['fz1', 'fz2', 'fz3', 'fz4', 'fz5', 'fz6', 'fz7', 'fz9']]);
  assert.ok(!('applied' in zero), 'nothing is left out for asking, so there is nothing to tell');
  const all = byName(zero);
  assert.equal(all.fz4.asks_experience, true, 'and the fact is on the result: the model can read it and tell the user');
  assert.equal(all.fz5.asks_experience, true);
  const one = await filter(service, { experience: { max_years: 1 } });
  assert.deepEqual(names(one), names(zero), 'for 1 year as for 0');
  assert.ok(!('applied' in one), 'nothing to tell');
  assert.deepEqual(names(await filter(service, { experience: { max_years: 0 }, include_unstated: true })), names(zero), 'the flag changes nothing for experience');
  assert.deepEqual(names(await filter(service, { experience: { max_years: 0 }, remote: ['hybrid'] })), ['fz1', 'fz4', 'fz6'], 'with another condition');
  assert.deepEqual(names(await filter(service, { experience: { max_years: 0 }, new_grad: true })), ['fz1', 'fz2', 'fz3', 'fz5'], 'a new graduate with no experience: the switch and the years together');
  assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'FLAGWORD', limit: 25, filter: { experience: { max_years: 0 } } }))), names(zero));
  assert.deepEqual(names(json(await call(service, 'match_resume', { resume: 'FLAGWORD fz1の募集です。\n', limit: 25, filter: { experience: { max_years: 0 } } }))), names(zero));
  const search = json(await call(service, 'search_jobs', { query: 'FLAGWORD', limit: 25, filter: { experience: { max_years: 0 } } }));
  assert.ok(!('applied' in search), 'and the other tools say nothing either');
});

t('a file without the flags is served all the same: no new_grad switch, no facts in the results', async () => {
  const service = await open({ db: await flagsDb({ flags: null, name: 'no-flags' }) });
  assert.equal(service.tools.filter_jobs.inputSchema.shape.new_grad, undefined, 'the switch is not offered');
  assert.ok(service.tools.filter_jobs.inputSchema.shape.experience, 'the rest is');
  const refused = await service.tools.filter_jobs.handler({ new_grad: true });
  assert.equal(refused.isError, true);
  assert.match(text(refused), /^Invalid arguments for filter_jobs/);
  const search = await service.tools.search_jobs.handler({ query: 'FLAGWORD', filter: { new_grad: true } });
  assert.equal(search.isError, true);
  const zero = await filter(service, { experience: { max_years: 0 } });
  assert.deepEqual(names(zero), ['fz1', 'fz2', 'fz3', 'fz4', 'fz5', 'fz6', 'fz7', 'fz9'], 'the postings that state no years pass; nothing says which of them ask, and with the flags it is the same');
  assert.ok(!('applied' in zero));
  const all = await filter(service, {});
  assert.ok(all.results.every((r) => !('new_grad_kind' in r) && !('asks_experience' in r)));
  assert.ok(!('new_grad_kind' in json(await call(service, 'get_job', { id: idOf('fz1') }))));
  for (const tool of ['filter_jobs', 'search_jobs', 'match_resume', 'get_job']) assert.doesNotMatch(service.tools[tool].description, /new_grad_kind|asks_experience/, tool);
  assert.doesNotMatch(service.tools.filter_jobs.inputSchema.shape.experience.description, /asks_experience/);
});

t('the flags can be switched off by the caller (the oracle compares a serving file with a main file that has none), and a table made by other rules is not used', async () => {
  const path = await flagsDb({ name: 'switched' });
  const logs = [];
  const off = await open({ db: path }, { tuning: { flags: false }, log: (m) => logs.push(m) });
  assert.equal(off.tools.filter_jobs.inputSchema.shape.new_grad, undefined);
  assert.match(logs.join('\n'), /flags: not used \(switched off\)/);
  assert.deepEqual(names(await filter(off, { experience: { max_years: 0 } })), ['fz1', 'fz2', 'fz3', 'fz4', 'fz5', 'fz6', 'fz7', 'fz9']);
  const rw = new DatabaseSync(path);
  rw.exec("UPDATE job_flags_meta SET value = '0' WHERE key = 'version'");
  rw.close();
  const stale = [];
  const other = await open({ db: path }, { log: (m) => stale.push(m) });
  assert.equal(other.tools.filter_jobs.inputSchema.shape.new_grad, undefined);
  assert.match(stale.join('\n'), /flags: not available \(job_flags was made by version 0 of the rules, this server reads version \d+; make the serving file again with node mcp\/build-serving\.mjs\)/);
});

t('a serving file made by version 2 of the rules (before 2026-10-20) is served all the same: its flags are read as they were, the start says that the table is older, and a version that this server does not know is still not used', async () => {
  const { FLAGS_VERSION } = await import('./posting-rules.mjs');
  assert.equal(FLAGS_VERSION, 3, 'the rules of this server are version 3: a general statement that experience is not required wins (posting-rules.mjs)');
  const path = await flagsDb({ name: 'v2' });
  const rw = new DatabaseSync(path);
  rw.exec("UPDATE job_flags_meta SET value = '2' WHERE key = 'version'");
  rw.close();
  const logs = [];
  const service = await open({ db: path }, { log: (m) => logs.push(m) });
  assert.ok(service.tools.filter_jobs.inputSchema.shape.new_grad, 'the new_grad switch is offered, as before the change of the rules');
  assert.deepEqual(names(await filter(service, { new_grad: true })), ['fz1', 'fz2', 'fz3', 'fz5']);
  const zero = await filter(service, { experience: { max_years: 0 } });
  assert.deepEqual(names(zero), ['fz1', 'fz2', 'fz3', 'fz4', 'fz5', 'fz6', 'fz7', 'fz9'], 'max_years: 0 leaves out only the posting that states 2 years, whatever version made the flags');
  assert.ok(!('applied' in zero));
  assert.equal(byName(await filter(service, {})).fz4.asks_experience, true, 'and the facts are the table\'s');
  assert.match(logs.join('\n'), /flags: from job_flags, made by version 2 of the rules \(this server's are version 3\); 4 of the 9 postings served are aimed at new graduates \(the new_grad switch\), 2 that state no years ask for experience \(asks_experience, a fact in the results that leaves nothing out\); the table is used as it is until the serving file is made again with node mcp\/build-serving\.mjs/);
  // a version that this server does not know (an older one than 2, a newer one, none) is not used
  for (const version of ['1', '4', '999']) {
    const other = new DatabaseSync(path);
    other.exec(`UPDATE job_flags_meta SET value = '${version}' WHERE key = 'version'`);
    other.close();
    const unknown = await open({ db: path });
    assert.equal(unknown.tools.filter_jobs.inputSchema.shape.new_grad, undefined, `version ${version}`);
    assert.equal((await filter(unknown, { experience: { max_years: 0 } })).total, 8, `version ${version}: the same eight, flags or not`);
  }
});

t('the server says at start what the flags are', async () => {
  const logs = [];
  await open({ db: await flagsDb({ name: 'log' }) }, { log: (m) => logs.push(m) });
  assert.match(logs.join('\n'), /flags: from job_flags; 4 of the 9 postings served are aimed at new graduates \(the new_grad switch\), 2 that state no years ask for experience \(asks_experience, a fact in the results that leaves nothing out\)/);
  // three rows say that the posting asks (fz4, fz5, fz7); fz7 states 0 years, so the file says now that it does not count
  const none = [];
  await open({ db: await flagsDb({ flags: null, name: 'log-none' }) }, { log: (m) => none.push(m) });
  assert.match(none.join('\n'), /flags: not available \(the file has no table job_flags\); the new_grad switch is not offered, and no result carries new_grad_kind or asks_experience/);
});

t('the descriptions say what the flags are and how to use them: the switch only for a new graduate, the facts; the experience argument no longer says that max_years: 0 leaves out postings that ask', async () => {
  const service = await open({ db: await flagsDb({ name: 'descriptions' }) });
  const shape = service.tools.filter_jobs.inputSchema.shape;
  assert.match(shape.new_grad.description, /only postings aimed at new graduates/);
  assert.match(shape.new_grad.description, /新卒, 27卒, 卒業予定, 第二新卒/);
  assert.match(shape.new_grad.description, /インターン/);
  assert.match(shape.new_grad.description, /Use it only when the user says they are a new graduate/);
  assert.match(shape.new_grad.description, /new_grad_kind/);
  assert.doesNotMatch(shape.experience.description, /asks_experience|text asks for experience/, 'asks_experience never excludes, so the argument does not speak of it');
  // the facts of a result are told once, where the results are described (search_jobs); get_job and the lists point to it (a review cut the names that get_job listed again)
  assert.match(service.tools.search_jobs.description, /new_grad_kind \(new_grad, second_new_grad or internship\)/);
  assert.match(service.tools.search_jobs.description, /asks_experience: true \(no years stated, but the text asks for experience\)/);
  assert.match(service.tools.get_job.description, /Returns the fields of a result of search_jobs/);
  assert.doesNotMatch(service.tools.get_job.description, /new_grad_kind|asks_experience/, 'said once, in search_jobs');
  assert.match(service.tools.filter_jobs.description, /postings as in search_jobs/);
  assert.match(service.tools.search_jobs.inputSchema.shape.filter.description, /new_grad/);
});
