// Run: node --test mcp/removals.test.mjs
// removals.mjs: the postings that were taken out of service, and what a client that asks for one is told. The list is read from the table job_removals of a serving file (id, reason and
// date, no content) or, in a main file, from the table job_exclusions that the operator keeps; the notices say what was removed, why and when, and with the official link, every one of them
// that it was removed FROM JOBCONTEXT ONLY: it does not mean that the company closed the job or stopped hiring: the assistant must be told that the posting may only have been taken down here. The expected texts
// are written out by hand.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { join } from 'node:path';
import { DatabaseSync, skip, tempDir } from './testdb.mjs';
import { jobId } from './ids.mjs';

const removals = await import('./removals.mjs');
const { ONLY_HERE, REASON_TEXT, REMOVAL_TABLE, listNotice, postingNotice, readRemovalList } = removals;
const { EXCLUSION_REASONS } = await import('./exclusions.mjs');
const tmp = tempDir('jc-removals');
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const A = '0999000002001', B = '0999000002002';
const URL_A1 = 'https://a.example/1', URL_A2 = 'https://a.example/2', URL_B1 = 'https://b.example/1';

const mainFile = (name, exclusions) => {
  const db = new DatabaseSync(join(tmp.dir, `${name}.sqlite`));
  db.exec(`CREATE TABLE jobs (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url));
    CREATE TABLE job_exclusions (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
  for (const [id, url] of [[A, URL_A1], [A, URL_A2], [B, URL_B1]]) db.prepare('INSERT INTO jobs (hojin_bango, final_url) VALUES (?, ?)').run(id, url);
  for (const [id, url, reason, at] of exclusions) db.prepare('INSERT INTO job_exclusions (hojin_bango, final_url, reason, added_at) VALUES (?, ?, ?, ?)').run(id, url, reason, at);
  return db;
};

test('every reason the operator can give has the words a notice says it with, and no other; the words say what a person needs: why, and that the posting may well be open', () => {
  assert.deepEqual(Object.keys(REASON_TEXT).sort(), Object.keys(EXCLUSION_REASONS).sort(), 'one text for each reason of exclusions.mjs');
  assert.deepEqual(Object.keys(EXCLUSION_REASONS), ['robots_opt_out', 'company_request', 'gone_from_source', 'bot_blocked', 'deadline_passed', 'not_a_posting', 'company_closed', 'wrong_company'], 'the order is the order of the ties in a list; the newest reason is the last');
  // the fixups of a refresh (2026-10-30): another company's posting, collected under this company through a link to that company's careers tenant or site. The words say whose it is not, that it MAY
  // be listed under the company it belongs to (found in a review of the fixups: 6 of the 690 rows are stored under no company, 5 of them of a careers site whose company is in jobContext, and 22 are out
  // of service under their owner), and where this company's own openings are; they read for one posting and for a list of them, as the other reasons do ("this posting" was singular)
  const WRONG = "listed under this company by mistake: it is another company's, reached through a link to that company's careers site, so jobContext does not show it here; it may be listed under the company it belongs to, and this company's own openings are on its official site";
  assert.equal(REASON_TEXT.wrong_company, WRONG);
  assert.doesNotMatch(WRONG, /this posting|stays listed|when that company is in jobContext/);
  const rows = ['a', 'b', 'c'].map((id) => ({ id, hojin_bango: '0999000004019', reason: 'wrong_company', removed_at: '2026-10-30' }));
  assert.deepEqual(listNotice(rows, null).by_reason.wrong_company, { n: 3, removed_at: '2026-10-30', why: WRONG }, 'a list of three says the same words');
  assert.equal(REASON_TEXT.company_request, "not shown in this service at the company's request; the job may still be open (see the official site)");
  assert.equal(REASON_TEXT.robots_opt_out, 'this service does not collect from the site that serves it, because the site does not allow it; the company may well be hiring');
  assert.equal(REASON_TEXT.gone_from_source, 'not found on the official site at our last check; it may have closed (confirm there)');
  assert.equal(REASON_TEXT.bot_blocked, "this service can no longer read the company's careers system; see the official site");
  assert.equal(REASON_TEXT.deadline_passed, "the page's own deadline passed (per the page); it may be closed (confirm on the official site)");
  // a list or search page that the loader's quality gate (jobs/quality.mjs) would not have loaded; what is said is what the page is, that jobContext does not serve it as a posting, and where the openings are
  assert.equal(REASON_TEXT.not_a_posting, "this page lists several openings (or holds no posting) instead of being one posting, so jobContext does not serve it as a posting; the company's openings are on its official site");
  // the company that the posting was collected for is a legal entity that gBizINFO has closed (閉鎖: merged into another company, or dissolved); it is not shown under that name, and
  // the words say what a person needs: that the entity is gone, that the business may go on under another company, and where to look
  assert.equal(REASON_TEXT.company_closed, 'the company this posting was collected for no longer exists as a legal entity (it was merged into another company or dissolved), so jobContext does not show its postings under that name; its business may go on under another company (see the official site)');
  assert.equal(ONLY_HERE, 'Removed from jobContext only: that does not mean the company closed the job or stopped hiring. Check the official site before telling the user anything about it.');
});

t('a main file gives the list from job_exclusions: the id of each posting that jobs has, why, and the day; a row for a posting that is not in jobs gives nothing', () => {
  const db = mainFile('main', [
    [B, URL_B1, 'company_request', '2026-10-16T09:00:00.000Z'],
    [A, URL_A2, 'robots_opt_out', '2026-10-15T23:30:00.000Z'],
    [A, 'https://a.example/gone', 'robots_opt_out', '2026-10-15T23:30:00.000Z'],
  ]);
  try {
    assert.deepEqual(readRemovalList(db), {
      present: true, source: 'job_exclusions',
      rows: [
        { id: jobId(A, URL_A2), hojin_bango: A, reason: 'robots_opt_out', removed_at: '2026-10-16' }, // 23:30 UTC of the 15th is 08:30 of the 16th in Japan
        { id: jobId(B, URL_B1), hojin_bango: B, reason: 'company_request', removed_at: '2026-10-16' },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    });
  } finally { db.close(); }
});

// Found in a review: the screen of 07:05 on the 17th in Japan (22:05 UTC of the 16th) was dated 2026-10-16. A day that a person reads in a notice is the day in Japan, like the day of a deadline
// (valid-through.mjs jstDay): added_at is the ISO text of a moment in UTC, and the day is worked out from the moment and not cut from the text.
t('the day of a removal is the day in Japan (Asia/Tokyo, UTC+9) of the moment it was excluded: the evening of the 16th in UTC is the morning of the 17th, the end of the day in Japan stays', () => {
  const at = (added) => {
    const db = mainFile(`jst-${added}`, [[A, URL_A1, 'company_request', added]]);
    try { return readRemovalList(db).rows[0].removed_at; } finally { db.close(); }
  };
  assert.equal(at('2026-10-16T22:05:11.000Z'), '2026-10-17', 'the screen of the rehearsal: 07:05 on the 17th in Japan');
  assert.equal(at('2026-10-16T14:59:59.999Z'), '2026-10-16', 'the last millisecond of the 16th in Japan');
  assert.equal(at('2026-10-16T15:00:00.000Z'), '2026-10-17', 'midnight in Japan');
  assert.equal(at('2026-12-31T16:00:00.000Z'), '2027-01-01', 'over the end of a year');
  assert.equal(at('2026-10-16T23:59:00+09:00'), '2026-10-16', 'a time with an offset is the moment it says: 23:59 in Japan is 14:59 UTC, and the 16th here (read as UTC it would be the 17th)');
  assert.equal(at('2026-10-16T10:00:00-06:00'), '2026-10-17', 'and one with another offset: 16:00 UTC, 01:00 of the 17th in Japan (read as UTC it would be the 16th)');
  assert.equal(at('2026-10-16 22:05:11'), '2026-10-17', 'a time of the form of SQLite\'s datetime() is UTC');
  assert.equal(at('2026-10-16'), '2026-10-16', 'a day without a time of day is the day it is');
});

t('a serving file gives the list from job_removals, as it was written; a file with neither table has none', () => {
  const db = new DatabaseSync(join(tmp.dir, 'serving.sqlite'));
  try {
    assert.deepEqual(readRemovalList(db), { present: false, source: null, rows: [] });
    db.exec(`CREATE TABLE ${REMOVAL_TABLE} (id TEXT PRIMARY KEY, hojin_bango TEXT NOT NULL, reason TEXT NOT NULL, removed_at TEXT NOT NULL) WITHOUT ROWID`);
    assert.deepEqual(readRemovalList(db), { present: true, source: REMOVAL_TABLE, rows: [] });
    db.prepare(`INSERT INTO ${REMOVAL_TABLE} (id, hojin_bango, reason, removed_at) VALUES (?, ?, ?, ?)`).run(jobId(A, URL_A1), A, 'bot_blocked', '2026-10-17');
    assert.deepEqual(readRemovalList(db).rows, [{ id: jobId(A, URL_A1), hojin_bango: A, reason: 'bot_blocked', removed_at: '2026-10-17' }]);
  } finally { db.close(); }
});

t('a table that lacks a column is not read, and says why, instead of notices made of nothing; the other schema of a connection can be read by its name, which is a plain name', () => {
  const db = new DatabaseSync(join(tmp.dir, 'lacking.sqlite'));
  try {
    db.exec(`CREATE TABLE ${REMOVAL_TABLE} (id TEXT PRIMARY KEY, hojin_bango TEXT NOT NULL) WITHOUT ROWID`);
    assert.deepEqual(readRemovalList(db), { present: false, source: null, rows: [], reason: `table ${REMOVAL_TABLE} has no column reason, removed_at` });
    assert.throws(() => readRemovalList(db, { schema: 'main; DROP TABLE x' }), RangeError);
  } finally { db.close(); }
  const attached = new DatabaseSync(':memory:');
  const source = mainFile('attached-main', [[A, URL_A1, 'gone_from_source', '2026-10-01T00:00:00.000Z']]);
  source.close();
  try {
    attached.exec(`ATTACH DATABASE '${join(tmp.dir, 'attached-main.sqlite')}' AS src`);
    assert.deepEqual(readRemovalList(attached, { schema: 'src' }).rows, [{ id: jobId(A, URL_A1), hojin_bango: A, reason: 'gone_from_source', removed_at: '2026-10-01' }]);
  } finally { attached.close(); }
});

test('the notice for a posting: what was removed, why, when, the company and its official link, and that this is from jobContext only', () => {
  const removal = { id: jobId(A, URL_A1), hojin_bango: A, reason: 'company_request', removed_at: '2026-10-16' };
  assert.deepEqual(postingNotice(removal, { name: '架空建設株式会社', hojin_bango: A, site_url: 'https://www.pevlo-kensetsu.example/' }), {
    id: jobId(A, URL_A1),
    removed_from_jobcontext: true,
    reason: 'company_request',
    why: "not shown in this service at the company's request; the job may still be open (see the official site)",
    removed_at: '2026-10-16',
    company: { name: '架空建設株式会社', hojin_bango: A },
    official_link: 'https://www.pevlo-kensetsu.example/',
    note: ONLY_HERE,
  });
  const noLink = postingNotice(removal, { name: '架空建設株式会社', hojin_bango: A });
  assert.ok(!('official_link' in noLink), 'no link, no key');
  assert.match(noLink.note, /Removed from jobContext only/);
  const unknown = postingNotice({ ...removal, reason: 'something_new' }, { name: 'X', hojin_bango: A });
  assert.equal(unknown.why, 'taken out of service for a reason this server has no words for; it may well still be open (see the official site)');
  assert.equal(postingNotice(removal, null).company.hojin_bango, A, 'a company the file does not know is named by its number');
});

test('every line of a list says on which day: the day when the removals of a reason share one, the first and the last when they do not, nothing when the file does not know; gone_from_source says it in its own words as a rule of the owner asks (at our last check, with the day)', () => {
  const row = (id, reason, removed_at) => ({ id, hojin_bango: A, reason, removed_at });
  const notice = listNotice([row('a', 'gone_from_source', '2026-10-12'), row('b', 'gone_from_source', '2026-10-10'), row('c', 'gone_from_source', '2026-10-12'), row('d', 'robots_opt_out', null), row('e', 'company_request', '2026-10-16'), row('f', 'company_request', null)], null);
  assert.deepEqual(notice.by_reason.gone_from_source, { n: 3, removed_at: '2026-10-10 to 2026-10-12', why: 'not found on the official site at our last check (2026-10-10 to 2026-10-12); it may have closed (confirm there)' });
  assert.deepEqual(notice.by_reason.robots_opt_out, { n: 1, why: REASON_TEXT.robots_opt_out }, 'a removal of a file that does not know the day says no day: no key, and nothing made up');
  assert.deepEqual(notice.by_reason.company_request, { n: 2, removed_at: '2026-10-16', why: REASON_TEXT.company_request }, 'the day that is known');
  const one = listNotice([row('a', 'gone_from_source', '2026-10-12')], null).by_reason.gone_from_source;
  assert.deepEqual(one, { n: 1, removed_at: '2026-10-12', why: 'not found on the official site at our last check (2026-10-12); it may have closed (confirm there)' });
  assert.equal(listNotice([row('a', 'gone_from_source', null)], null).by_reason.gone_from_source.why, REASON_TEXT.gone_from_source, 'no day known: the words without the brackets');
  // the notice of one posting: the same words
  const posting = postingNotice({ id: 'x', hojin_bango: A, reason: 'gone_from_source', removed_at: '2026-10-12' }, null);
  assert.equal(posting.why, 'not found on the official site at our last check (2026-10-12); it may have closed (confirm there)');
  assert.equal(posting.removed_at, '2026-10-12');
  assert.equal(postingNotice({ id: 'x', hojin_bango: A, reason: 'gone_from_source', removed_at: null }, null).why, REASON_TEXT.gone_from_source);
  assert.equal(postingNotice({ id: 'x', hojin_bango: A, reason: 'bot_blocked', removed_at: '2026-10-12' }, null).why, REASON_TEXT.bot_blocked, 'the other reasons do not carry the day in their words: removed_at has it');
});

test('the notice in a list: how many more were removed, by why, with the official link of a single company, and that this is from jobContext only; nothing when none were', () => {
  assert.equal(listNotice([], null), undefined);
  const rows = [
    { id: 'a', hojin_bango: A, reason: 'robots_opt_out', removed_at: '2026-10-15' },
    { id: 'b', hojin_bango: A, reason: 'robots_opt_out', removed_at: '2026-10-15' },
    { id: 'c', hojin_bango: A, reason: 'company_request', removed_at: '2026-10-16' },
  ];
  assert.deepEqual(listNotice(rows, 'https://www.pevlo-kensetsu.example/'), {
    n: 3,
    by_reason: {
      robots_opt_out: { n: 2, removed_at: '2026-10-15', why: 'this service does not collect from the site that serves it, because the site does not allow it; the company may well be hiring' },
      company_request: { n: 1, removed_at: '2026-10-16', why: "not shown in this service at the company's request; the job may still be open (see the official site)" },
    },
    official_link: 'https://www.pevlo-kensetsu.example/',
    note: `3 postings of the company named were removed from jobContext and are not in the results; this server cannot tell whether they would have matched. ${ONLY_HERE}`,
  });
  assert.ok(!('official_link' in listNotice(rows, null)));
  assert.match(listNotice(rows.slice(0, 1), null).note, /^1 posting of the company named was removed from jobContext and is not in the results; this server cannot tell whether it would have matched\. Removed from jobContext only/);
  const several = listNotice([...rows, { id: 'd', hojin_bango: B, reason: 'bot_blocked', removed_at: '2026-10-17' }], null);
  assert.equal(several.n, 4);
  assert.match(several.note, /^4 postings of the companies named were removed from jobContext and are not in the results; this server cannot tell whether they would have matched\. Removed from jobContext only/, 'the text can stand for several companies');
  assert.doesNotMatch(several.note, /\bmore\b/, 'these are the removed postings of the company, and not more matches');
  assert.deepEqual(Object.keys(several.by_reason), ['robots_opt_out', 'company_request', 'bot_blocked'], 'the most first, ties in the order of the reasons of exclusions.mjs');
});
