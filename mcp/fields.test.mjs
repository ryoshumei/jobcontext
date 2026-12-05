// Run: node --test mcp/fields.test.mjs
// What the table job_fields (the extracted fields: the employment types of every posting) changes for the three tools, at the tool-handler boundary, over a made-up database and, as for
// every test of the handlers, once without the search index and once with it: postings that offer nothing but part-time work are not found unless the operator says so, the
// employment types are shown and can be asked for, and a file without the table is served as it always was.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { createFakeEmbedder } from '../vectors/fake.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { openService } = await import('./service.mjs');
const { tmp, open, call, text, json, t, idOf: fixtureId, mode } = await createHarness();
const fx_embedder = () => createFakeEmbedder();

// One keyword (FIELDWORD) in every posting, so that a search for it lists them all; the URL's last part names the posting. Nine postings of five companies.
const URL_OF = (name) => `https://fields.example/${name}`;
const POSTING = (company, name, source, title, extra, raw = null) => [company, URL_OF(name), source, `FIELDWORD ${title}`, '東京都', raw, null, `FIELDWORD ${title}の募集です。\n`, extra];
const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003', ACME = '0999000002005';
const POSTINGS = [
  POSTING(PEVLO, 'regular', 'hrmos', '経理（正社員）', undefined, '正社員'),
  POSTING(PEVLO, 'parttime', 'hrmos', '経理補助（パート）'),
  POSTING(TORUMI, 'mixed', 'workday', '営業（正社員・パート）', undefined, '正社員, パート'),
  POSTING(TORUMI, 'contract', 'workday', '事務（契約社員）'),
  POSTING(SELMINA, 'unspecified', 'workday', '企画'),
  POSTING(SELMINA, 'dispatch', 'engage', '受付（派遣）'),
  POSTING(KVX, 'intern', 'jposting', '研究（インターン）'),
  POSTING(KVX, 'restricted', 'jposting', '開発（正社員）', { ai_restricted: 1 }),
  POSTING(ACME, 'mixed2', 'html', '事務（パート・業務委託）'),
];
// what the step of the operator's pipeline that writes job_fields found in each of them; the posting with no entry is unspecified
const TYPES = {
  [URL_OF('regular')]: ['regular'], [URL_OF('parttime')]: ['part_time'], [URL_OF('mixed')]: ['regular', 'part_time'], [URL_OF('contract')]: ['contract'], [URL_OF('dispatch')]: ['dispatch'],
  [URL_OF('intern')]: ['intern'], [URL_OF('restricted')]: ['regular'], [URL_OF('mixed2')]: ['part_time', 'outsourcing'],
};
const fieldsDb = async (extra = {}) => (await makeFixtureDb(join(tmp.dir, 'fields'), { jobs: POSTINGS, fields: TYPES, ...extra })).path;
const idOf = (name) => jobId(POSTINGS.find((p) => p[1] === URL_OF(name))[0], URL_OF(name));
const names = (found) => found.results.map((r) => r.url.replace('https://fields.example/', '')).sort();
const ALL = ['contract', 'dispatch', 'intern', 'mixed', 'mixed2', 'parttime', 'regular', 'restricted', 'unspecified'];
const search = (service, args = {}) => call(service, 'search_jobs', { query: 'FIELDWORD', limit: 25, ...args }).then(json);

t('a posting that offers nothing but part-time work is not found by default, is found when the operator says so, and can be read by its id either way', async () => {
  const path = await fieldsDb();
  const hiding = await open({ db: path });
  assert.deepEqual(names(await search(hiding)), ALL.filter((n) => n !== 'parttime'), 'the mixed ones (part-time next to another type) stay');
  const showing = await open({ db: path, partTimeOnly: 'show' });
  assert.deepEqual(names(await search(showing)), ALL);
  const read = json(await call(hiding, 'get_job', { id: idOf('parttime') }));
  assert.equal(read.url, URL_OF('parttime'), 'get_job answers for a posting the search leaves out');
});

t('the employment types of a posting are shown, normalised and compact, next to the type the page wrote, in all three tools; a posting that does not say shows none', async () => {
  const service = await open({ db: await fieldsDb() });
  const found = await search(service);
  const by = (name) => found.results.find((r) => r.url === URL_OF(name));
  assert.deepEqual(by('regular').employment, ['regular']);
  assert.equal(by('regular').employment_type, '正社員', 'what the page wrote stays');
  assert.deepEqual(by('mixed').employment, ['regular', 'part_time'], 'in the order of the types, not of the page');
  assert.deepEqual(by('mixed2').employment, ['part_time', 'outsourcing']);
  assert.ok(!('employment' in by('unspecified')), 'unspecified is left out, not an empty list');
  assert.deepEqual(Object.keys(by('mixed')), ['id', 'title', 'company', 'location', 'employment_type', 'employment', 'fetched', 'url', 'snippet']);

  assert.deepEqual(json(await call(service, 'get_job', { id: idOf('mixed') })).employment, ['regular', 'part_time']);
  assert.ok(!('employment' in json(await call(service, 'get_job', { id: idOf('unspecified') }))));
  const matched = json(await call(service, 'match_resume', { resume: 'FIELDWORD 営業（正社員・パート）の募集です。', limit: 25 }));
  assert.deepEqual(matched.results.find((r) => r.url === URL_OF('mixed')).employment, ['regular', 'part_time']);
  assert.ok(!('employment' in matched.results.find((r) => r.url === URL_OF('unspecified'))));
});

t('a file without the table job_fields is served as it always was: it says so at start, nothing is left out as part-time only, no employment is shown, and there is no employment argument', async () => {
  const logs = [];
  const service = await open({}, { log: (m) => logs.push(m) });
  assert.match(logs.join('\n'), /employment types: not available \(the file has no table job_fields\).*the field build/);
  assert.deepEqual(service.tools.search_jobs.inputSchema.shape.employment, undefined);
  assert.deepEqual(service.tools.match_resume.inputSchema.shape.employment, undefined);
  const found = json(await call(service, 'search_jobs', { query: 'パート' }));
  assert.deepEqual(found.results.map((r) => r.id), [fixtureId(14)], 'the posting that is a part-time job (経理補助のパート募集です) is found');
  assert.ok(found.results.every((r) => !('employment' in r)));
  const refused = await call(service, 'search_jobs', { query: '経理', employment: ['regular'] });
  assert.equal(refused.isError, true);
  assert.match(text(refused), /employment/);
  assert.ok(!('employment' in json(await call(service, 'get_job', { id: (await call(service, 'search_jobs', { query: '経理' }).then(json)).results[0].id }))));
  assert.doesNotMatch(service.tools.search_jobs.description, /part-time/i, 'nothing is said about postings that are not left out');
});

t('employment asks for the postings that offer any of the types; a posting that does not say is never found by it', async () => {
  const path = await fieldsDb();
  const service = await open({ db: path });
  const asking = async (employment, more = {}) => names(await search(service, { employment, ...more }));
  assert.deepEqual(await asking(['contract']), ['contract']);
  assert.deepEqual(await asking(['regular', 'intern']), ['intern', 'mixed', 'regular', 'restricted'], 'any of them');
  assert.deepEqual(await asking(['regular', 'regular']), ['mixed', 'regular', 'restricted'], 'twice the same is once');
  assert.deepEqual(await asking(['outsourcing']), ['mixed2']);
  assert.deepEqual(await asking(['other']), []);
  assert.deepEqual(await asking(['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other']), ALL.filter((n) => n !== 'unspecified' && n !== 'parttime'), 'every type: all that say anything (and the part-time-only one is hidden)');
  assert.deepEqual(await asking(['dispatch'], { company: 'セルミナ' }), ['dispatch'], 'with the company filter');
  assert.deepEqual(await asking(['dispatch'], { company: 'トルミ' }), []);
  assert.deepEqual(await asking(['regular'], { sources: ['workday'] }), ['mixed']);
  assert.deepEqual(await asking(['regular'], { query: 'FIELDWORD 経理' }), ['regular'], 'with two terms');
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  assert.deepEqual(names(await search(pub, { employment: ['regular'] })), ['mixed', 'regular'], 'public mode: the restricted regular posting is not found');
});

t('part_time while the operator hides the postings that offer nothing else finds the mixed ones only; with show it finds the part-time-only ones too', async () => {
  const path = await fieldsDb();
  assert.deepEqual(names(await search(await open({ db: path }), { employment: ['part_time'] })), ['mixed', 'mixed2']);
  assert.deepEqual(names(await search(await open({ db: path, partTimeOnly: 'show' }), { employment: ['part_time'] })), ['mixed', 'mixed2', 'parttime']);
  const hiding = await open({ db: path });
  const described = hiding.tools.search_jobs.inputSchema.shape.employment.description;
  assert.match(described, /part_time/);
  assert.match(described, /only .*mixed|besides|another type/i, 'the description says what part_time finds while part-time-only postings are hidden');
  const showing = await open({ db: path, partTimeOnly: 'show' });
  assert.doesNotMatch(showing.tools.search_jobs.inputSchema.shape.employment.description, /hidden|not served|left out/i, 'and says nothing of the kind when they are served');
});

t('employment takes the fixed names only, at least one and no other value: nothing else reaches the database', async () => {
  const service = await open({ db: await fieldsDb() });
  for (const bad of [[], ['full_time'], ['regular', 'パート'], 'regular', [1], [null], ['regular; DROP TABLE job_fields'], ["x') OR 1=1 --"], Array(8).fill('regular'), { 0: 'regular' }, ['REGULAR']]) {
    const r = await call(service, 'search_jobs', { query: 'FIELDWORD', employment: bad });
    assert.equal(r.isError, true, JSON.stringify(bad));
    assert.match(text(r), /employment/, JSON.stringify(bad));
    const direct = await service.tools.search_jobs.handler({ query: 'FIELDWORD', employment: bad });
    assert.equal(direct.isError, true, `${JSON.stringify(bad)} direct to the handler`);
    assert.match(text(direct), /^Invalid arguments for search_jobs/);
    const match = await service.tools.match_resume.handler({ resume: 'FIELDWORD', employment: bad });
    assert.equal(match.isError, true, `${JSON.stringify(bad)} match_resume`);
  }
  assert.equal(json(await call(service, 'search_jobs', { query: 'FIELDWORD' })).results.length > 0, true, 'the table is still there');
});

t('the conditions narrow the search itself, not only the list: part-time-only postings that rank first do not use up the postings the search may read', async () => {
  const crowd = Array.from({ length: 30 }, (_, n) => [PEVLO, `https://crowd.example/part-${n}`, 'hrmos', `PARTCROWDWORD PARTCROWDWORD アルバイト${n}`, '東京都', null, null, `${'PARTCROWDWORD のアルバイト募集。'.repeat(5)}\n`]);
  const regular = Array.from({ length: 2 }, (_, n) => [TORUMI, `https://crowd.example/regular-${n}`, 'workday', `営業${n}`, '東京都', null, null, `PARTCROWDWORD を扱う営業職${n}。\n`]);
  const interns = Array.from({ length: 3 }, (_, n) => [SELMINA, `https://crowd.example/intern-${n}`, 'workday', `研究${n}`, '東京都', null, null, `PARTCROWDWORD の研究インターン${n}。\n`]);
  const types = Object.fromEntries([...crowd.map((j) => [j[1], ['part_time']]), ...regular.map((j) => [j[1], ['regular']]), ...interns.map((j) => [j[1], ['intern']])]);
  const { path } = await makeFixtureDb(join(tmp.dir, 'crowd'), { withVectors: false, jobs: [...crowd, ...regular, ...interns], fields: types });
  const service = await open({ db: path }, { tuning: { maxExamined: 5 } });
  const hiding = json(await call(service, 'search_jobs', { query: 'PARTCROWDWORD', limit: 10 }));
  assert.equal(hiding.results.length, 5, '2 regular and 3 interns, all of the postings that are not part-time only');
  assert.equal(hiding.partial, undefined, 'the budget was not spent on the 30 that are left out');
  const asking = json(await call(service, 'search_jobs', { query: 'PARTCROWDWORD', employment: ['intern'], limit: 10 }));
  assert.deepEqual(asking.results.map((r) => r.url).sort(), interns.map((j) => j[1]).sort());
  assert.equal(asking.partial, undefined);
  const showing = json(await call(await open({ db: path, partTimeOnly: 'show' }, { tuning: { maxExamined: 5 } }), 'search_jobs', { query: 'PARTCROWDWORD', limit: 10 }));
  assert.equal(showing.partial, true, 'and where they are served, they do use it up: the control that proves the two above');
});

t.index('a posting that the index still lists but the table now says is part-time only is not shown, and one that the table says offers another type now is not found for the old one: the table has the last word', async () => {
  const path = await fieldsDb();
  const before = await open({ db: path });
  assert.ok(names(await search(before)).includes('regular'));
  const rw = new DatabaseSync(path);
  rw.prepare(`UPDATE job_fields SET employment_types = '["part_time"]', part_time_only = 1 WHERE final_url = ?`).run(URL_OF('regular'));
  rw.prepare(`UPDATE job_fields SET employment_types = '["contract"]' WHERE final_url = ?`).run(URL_OF('dispatch'));
  rw.close();
  const logs = [];
  const trusting = await openService({ db: path }, { embedder: null, log: (m) => logs.push(m), tuning: { trustIndex: true } }); // the start-up check is skipped; the index is as it was built
  try {
    assert.equal(trusting.search.mode, 'index');
    assert.ok(!names(await search(trusting)).includes('regular'), 'the index lists it and the table says part-time only');
    assert.ok(!names(await search(trusting, { employment: ['regular'] })).includes('regular'));
    assert.ok(!names(await search(trusting, { employment: ['dispatch'] })).includes('dispatch'), 'the index says dispatch, the table says contract');
  } finally { trusting.close(); }
  const checking = await openService({ db: path }, { embedder: null, log: (m) => logs.push(m) }); // and the check at start sees that the index no longer fits the table
  try {
    assert.equal(checking.search.mode, 'legacy');
    assert.match(logs.join('\n'), /employment types changed/);
    assert.deepEqual(names(await search(checking, { employment: ['contract'] })), ['contract', 'dispatch'], 'and the paths without the index answer from the table as it is');
  } finally { checking.close(); }
});

t('match_resume leaves out the postings that offer nothing but part-time work, and the employment asked for narrows the postings before they are ranked', async () => {
  const path = await fieldsDb();
  const hiding = await open({ db: path });
  const aboutPart = 'FIELDWORD 経理補助（パート）の募集です。\n'; // the text of the part-time-only posting itself
  const own = json(await call(hiding, 'match_resume', { resume: aboutPart, limit: 25 }));
  assert.deepEqual(names(own), ALL.filter((n) => n !== 'parttime'), 'the best match of its own text is not there');
  const showing = await open({ db: path, partTimeOnly: 'show' });
  const first = json(await call(showing, 'match_resume', { resume: aboutPart, limit: 1 }));
  assert.deepEqual(names(first), ['parttime'], 'where the operator serves it, it leads');
  assert.deepEqual(names(json(await call(showing, 'match_resume', { resume: aboutPart, limit: 25 }))), ALL);

  const aboutRegular = 'FIELDWORD 経理（正社員）の募集です。\n';
  const contract = json(await call(hiding, 'match_resume', { resume: aboutRegular, employment: ['contract'], limit: 1 }));
  assert.deepEqual(names(contract), ['contract'], 'the best of the postings that offer a contract, although the profile is closest to a regular one: the k best of the allowed ones');
  assert.deepEqual(names(json(await call(hiding, 'match_resume', { resume: aboutRegular, employment: ['regular', 'intern'], limit: 25 }))), ['intern', 'mixed', 'regular', 'restricted']);
  assert.deepEqual(names(json(await call(hiding, 'match_resume', { resume: aboutRegular, employment: ['part_time'], limit: 25 }))), ['mixed', 'mixed2'], 'part_time: the mixed ones only, while the part-time-only ones are left out');
  assert.deepEqual(names(json(await call(showing, 'match_resume', { resume: aboutRegular, employment: ['part_time'], limit: 25 }))), ['mixed', 'mixed2', 'parttime']);
  assert.deepEqual(names(json(await call(hiding, 'match_resume', { resume: aboutRegular, employment: ['regular'], company: 'トルミ', limit: 25 }))), ['mixed'], 'with the company filter');
  assert.deepEqual(names(json(await call(hiding, 'match_resume', { resume: aboutRegular, employment: ['regular'], sources: ['jposting'], limit: 25 }))), ['restricted'], 'with the sources filter');
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  assert.deepEqual(names(json(await call(pub, 'match_resume', { resume: aboutRegular, employment: ['regular'], limit: 25 }))), ['mixed', 'regular'], 'public mode holds with the conditions');
  assert.deepEqual(names(json(await call(pub, 'match_resume', { resume: aboutRegular, limit: 25 }))), ALL.filter((n) => !['parttime', 'restricted'].includes(n)));
});

t('what the description says about the postings follows what the server does: the numbers count what can be served, and a source of part-time postings only is no source while they are left out', async () => {
  const arubaito = [ACME, URL_OF('arubaito'), 'arubaito', 'FIELDWORD 店舗スタッフ', '東京都', null, null, 'FIELDWORD 店舗スタッフ（アルバイト）の募集です。\n'];
  const { path } = await makeFixtureDb(join(tmp.dir, 'sources'), { jobs: [...POSTINGS, arubaito], fields: { ...TYPES, [URL_OF('arubaito')]: ['part_time'] } });
  const hiding = await open({ db: path });
  assert.equal(hiding.stats.jobs, 8, '9 postings of the made-up file offer more than part-time work or do not say, the tenth does not');
  assert.match(hiding.tools.search_jobs.description, /\(8 postings from 5 companies\)/);
  assert.match(hiding.tools.search_jobs.description, /not served/);
  assert.match(hiding.tools.search_jobs.description, /employment \(the types it offers\)/);
  assert.doesNotMatch(hiding.tools.search_jobs.inputSchema.shape.sources.description, /arubaito/);
  const unknown = await call(hiding, 'search_jobs', { query: 'FIELDWORD', sources: ['arubaito'] });
  assert.equal(unknown.isError, true);
  assert.match(text(unknown), /Unknown source "arubaito"/);
  const showing = await open({ db: path, partTimeOnly: 'show' });
  assert.equal(showing.stats.jobs, 10);
  assert.match(showing.tools.search_jobs.description, /\(10 postings from 5 companies\)/);
  assert.doesNotMatch(showing.tools.search_jobs.description, /not served/);
  assert.match(showing.tools.search_jobs.inputSchema.shape.sources.description, /arubaito/);
  assert.deepEqual(names(await search(showing, { sources: ['arubaito'] })), ['arubaito']);
});

t('match_resume: rows renumbered after the vector index was loaded (a reload in another order does it) move the filter of the vector search onto other postings, and one that offers nothing but part-time work still does not appear', async () => {
  const path = await fieldsDb();
  const service = await open({ db: path });
  const aboutPart = 'FIELDWORD 経理補助（パート）の募集です。\n';
  assert.deepEqual(names(json(await call(service, 'match_resume', { resume: aboutPart, limit: 25 }))), ALL.filter((n) => n !== 'parttime'), 'the vector index is loaded now');
  const rw = new DatabaseSync(path);
  const rowid = (url) => rw.prepare('SELECT rowid AS rid FROM jobs WHERE final_url = ?').get(url).rid;
  const [part, regular] = [rowid(URL_OF('parttime')), rowid(URL_OF('regular'))];
  rw.prepare('UPDATE jobs SET rowid = 1000 WHERE final_url = ?').run(URL_OF('parttime'));
  rw.prepare('UPDATE jobs SET rowid = ? WHERE final_url = ?').run(part, URL_OF('regular')); // the row at the number the part-time posting had is one that passes the filter
  assert.deepEqual([rowid(URL_OF('regular')), rowid(URL_OF('parttime'))], [part, 1000], `the rows moved (they were ${regular} and ${part})`);
  rw.close();
  const after = names(json(await call(service, 'match_resume', { resume: aboutPart, limit: 25 })));
  assert.ok(!after.includes('parttime'), 'the row that is read has the last word');
});

t('a posting that has no row in job_fields (it was loaded after the table was written) is served like one that does not say: not left out, no types shown, and no employment filter finds it', async () => {
  const path = await fieldsDb();
  const rw = new DatabaseSync(path);
  rw.prepare('DELETE FROM job_fields WHERE final_url IN (?, ?)').run(URL_OF('regular'), URL_OF('parttime')); // one that would pass, one that would have been left out
  rw.close();
  const service = await open({ db: path });
  const found = await search(service);
  assert.deepEqual(names(found), ALL, 'both are found: the one without a row is not known to be part-time only');
  assert.ok(!('employment' in found.results.find((r) => r.url === URL_OF('regular'))));
  assert.deepEqual(names(await search(service, { employment: ['regular'] })), ['mixed', 'restricted'], 'and no filter on the types finds them');
  assert.equal(json(await call(service, 'get_job', { id: idOf('parttime') })).url, URL_OF('parttime'));
  assert.deepEqual(names(json(await call(service, 'match_resume', { resume: 'FIELDWORD 経理補助（パート）の募集です。', limit: 25 }))), ALL);
});

t('a server that is running when the table is written again shows the types as they are now and does not show a posting that has become part-time only; restarting brings the index and the table together again', async () => {
  const path = await fieldsDb();
  const service = await open({ db: path });
  assert.ok(names(await search(service)).includes('regular'));
  const rw = new DatabaseSync(path);
  rw.prepare(`UPDATE job_fields SET employment_types = '["part_time"]', part_time_only = 1 WHERE final_url = ?`).run(URL_OF('regular'));
  rw.prepare(`UPDATE job_fields SET employment_types = '["contract","intern"]' WHERE final_url = ?`).run(URL_OF('contract'));
  rw.close();
  const after = await search(service);
  assert.ok(!names(after).includes('regular'), 'the posting the table now marks is gone from the list, index or not');
  assert.deepEqual(after.results.find((r) => r.url === URL_OF('contract')).employment, ['contract', 'intern'], 'and the types shown are the ones in the table now');
  assert.deepEqual(names(await search(service, { employment: ['intern'] })).filter((n) => n === 'contract'), mode() === 'index' ? [] : ['contract'], 'the paths without the index ask the table as it is; the index asks what it was built from, and the row that is read confirms it');
  assert.equal(after.partial, undefined);
  const restarted = await openService({ db: path }, { embedder: null, log: () => {} });
  try {
    assert.equal(restarted.search.mode, 'legacy', 'a restart sees that the index no longer fits the table');
    assert.deepEqual(names(JSON.parse((await restarted.tools.search_jobs.handler({ query: 'FIELDWORD', limit: 25, employment: ['intern'] })).content[0].text)), ['contract', 'intern']);
  } finally { restarted.close(); }
});

t('match_resume takes the postings its conditions allow from the table when the vector index is first used and keeps them, as it keeps the vectors: a change of the table is seen after a restart, and the postings it returns are tested against the table as it is now all the same', async () => {
  const path = await fieldsDb();
  const aboutPart = 'FIELDWORD 経理補助（パート）の募集です。\n';
  const service = await open({ db: path });
  const before = async (s, args = {}) => names(json(await call(s, 'match_resume', { resume: aboutPart, limit: 25, ...args })));
  assert.ok(!(await before(service)).includes('parttime'), 'left out as part-time only');
  assert.deepEqual(await before(service, { employment: ['contract'] }), ['contract']);
  const rw = new DatabaseSync(path);
  rw.prepare(`UPDATE job_fields SET employment_types = '["regular"]', part_time_only = 0 WHERE final_url = ?`).run(URL_OF('parttime')); // the rules changed: it offers a regular job
  rw.prepare(`UPDATE job_fields SET employment_types = '["part_time"]', part_time_only = 1 WHERE final_url = ?`).run(URL_OF('contract')); // and this one became part-time only
  rw.close();
  const during = await before(service);
  assert.ok(!during.includes('parttime'), 'the allowed postings were taken from the table before the change: it is found after a restart');
  assert.ok(!during.includes('contract'), 'and the one that became part-time only is not returned, whatever the vector search allowed');
  assert.deepEqual(await before(service, { employment: ['contract'] }), [], 'the types it shows and tests are the ones of the table now');
  const restarted = await openService({ db: path }, { embedder: fx_embedder(), log: () => {} });
  try {
    const afterRestart = names(JSON.parse((await restarted.tools.match_resume.handler({ resume: aboutPart, limit: 25 })).content[0].text));
    assert.ok(afterRestart.includes('parttime') && !afterRestart.includes('contract'), `after a restart the table as it is now decides: ${afterRestart}`);
  } finally { restarted.close(); }
});

t('match_resume keeps one set of allowed postings for each kind of call and never mixes them: the same conditions give the same answer, other conditions another, in any order and past the number of sets it keeps', async () => {
  const path = await fieldsDb();
  const service = await open({ db: path });
  const aboutRegular = 'FIELDWORD 経理（正社員）の募集です。\n';
  const ask = async (employment) => names(json(await call(service, 'match_resume', { resume: aboutRegular, limit: 25, ...(employment ? { employment } : {}) })));
  const expected = (employment) => ALL.filter((n) => n !== 'parttime' && (!employment || employment.some((type) => (TYPES[URL_OF(n)] ?? []).includes(type))));
  const lists = [undefined, ['regular'], ['contract'], ['regular', 'contract'], ['intern'], ['part_time'], ['dispatch'], ['outsourcing'], ['other'], ['intern', 'dispatch'], ['regular', 'intern'], ['contract', 'part_time', 'other'], ['regular'], undefined, ['contract']];
  for (const list of lists) assert.deepEqual(await ask(list), expected(list), JSON.stringify(list));
  for (const list of [...lists].reverse()) assert.deepEqual(await ask(list), expected(list), `again, ${JSON.stringify(list)}`);
});
