// Run: node --test mcp/leader-removals.test.mjs
// leader-removals.mjs: the fingerprint of a business summary, and the reading of the table of the requests to take a representative out (company_leaders_removed), which the facts step checks
// before it makes the summary of a company into a fact. Tested at the two functions, on tables made by hand in memory: the three states a file can be in (no table, the table of the first
// version without the fingerprint, the table with it), and a table in an attached schema, which is how build-serving.mjs reads the main file. build-company-facts.test.mjs tests what
// the facts step does with it; the removal itself is a step of the operator's pipeline, tested where it lives.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync, skip } from './testdb.mjs';
import { LEADER_REMOVED_TABLE, readRemovals, summaryFingerprint, summaryMayBeUsed, textToStore, vouches } from './leader-removals.mjs';

const t = (name, fn) => test(name, { skip }, fn);
const A = '0999000003751', B = '0999000003752', C = '0999000003753';

test('summaryFingerprint: the SHA-256 of the text in hex (values worked out elsewhere), also for the empty text and for characters of more than one byte; what is not a text has none', () => {
  assert.equal(summaryFingerprint('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(summaryFingerprint(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(summaryFingerprint('あ'), 'dc5a4d3d82f7e15792959dc661538ae0e541ce66494516f5c9cfd9cd3308494d');
  for (const notText of [null, undefined, 0, 42, true, {}, ['abc'], Buffer.from('abc')]) assert.equal(summaryFingerprint(notText), null, String(notText));
});

t('readRemovals: nothing for a file without the table; the fingerprint of each company for the table with it; none for the table of the first version, which vouches for nothing', () => {
  const db = new DatabaseSync(':memory:');
  try {
    assert.deepEqual([...readRemovals(db)], [], 'no table');
    db.exec(`CREATE TABLE ${LEADER_REMOVED_TABLE} (hojin_bango TEXT PRIMARY KEY, removed_at TEXT NOT NULL) WITHOUT ROWID`);
    db.prepare(`INSERT INTO ${LEADER_REMOVED_TABLE} (hojin_bango, removed_at) VALUES (?, ?)`).run(A, '2026-09-14T00:00:00.000Z');
    assert.deepEqual([...readRemovals(db)], [[A, { summary_sha: null, shokuba_sha: null }]], 'the first version: the company asked, nothing is vouched for');
    db.exec(`ALTER TABLE ${LEADER_REMOVED_TABLE} ADD COLUMN summary_sha TEXT`);
    db.prepare(`INSERT INTO ${LEADER_REMOVED_TABLE} (hojin_bango, removed_at, summary_sha) VALUES (?, ?, ?)`).run(B, '2026-09-15T00:00:00.000Z', summaryFingerprint('abc'));
    db.prepare(`INSERT INTO ${LEADER_REMOVED_TABLE} (hojin_bango, removed_at, summary_sha) VALUES (?, ?, NULL)`).run(C, '2026-09-16T00:00:00.000Z');
    assert.deepEqual([...readRemovals(db)].sort(), [[A, { summary_sha: null, shokuba_sha: null }], [B, { summary_sha: summaryFingerprint('abc'), shokuba_sha: null }], [C, { summary_sha: null, shokuba_sha: null }]], 'the second: the summary has a fingerprint');
    db.exec(`ALTER TABLE ${LEADER_REMOVED_TABLE} ADD COLUMN shokuba_sha TEXT`);
    db.prepare(`UPDATE ${LEADER_REMOVED_TABLE} SET shokuba_sha = ? WHERE hojin_bango = ?`).run(summaryFingerprint('あ'), B);
    assert.deepEqual(readRemovals(db).get(B), { summary_sha: summaryFingerprint('abc'), shokuba_sha: summaryFingerprint('あ') }, 'the third: the 事業概要 of しょくばらぼ has one too');
    assert.deepEqual(readRemovals(db).get(C), { summary_sha: null, shokuba_sha: null });
  } finally { db.close(); }
});

t('readRemovals reads the schema it is given and no other: the main file attached as src is read as src, and a schema name that is not a plain name is refused', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("ATTACH DATABASE ':memory:' AS src");
    db.exec(`CREATE TABLE src.${LEADER_REMOVED_TABLE} (hojin_bango TEXT PRIMARY KEY, removed_at TEXT NOT NULL, summary_sha TEXT) WITHOUT ROWID`);
    db.prepare(`INSERT INTO src.${LEADER_REMOVED_TABLE} (hojin_bango, removed_at, summary_sha) VALUES (?, ?, ?)`).run(A, '2026-09-14T00:00:00.000Z', summaryFingerprint('abc'));
    assert.deepEqual([...readRemovals(db, { schema: 'src' })], [[A, { summary_sha: summaryFingerprint('abc'), shokuba_sha: null }]]);
    assert.deepEqual([...readRemovals(db)], [], 'main has no table: what src has is not main\'s');
    assert.deepEqual([...readRemovals(db, { schema: 'main' })], []);
    for (const bad of ['', 'src; DROP TABLE x', "s'rc", 'Src', 'src.x', ' src']) assert.throws(() => readRemovals(db, { schema: bad }), RangeError, JSON.stringify(bad));
  } finally { db.close(); }
});

test('vouches: a text is vouched for when its fingerprint is the one that was recorded, and nothing is vouched for when none was', () => {
  const sha = summaryFingerprint('雑貨の輸入。');
  assert.equal(vouches(sha, '雑貨の輸入。'), true);
  assert.equal(vouches(sha, '雑貨の輸入。 '), false, 'one character more is another text');
  assert.equal(vouches(sha, null), false);
  assert.equal(vouches(sha, undefined), false);
  for (const none of [null, undefined, '']) assert.equal(vouches(none, '雑貨の輸入。'), false, `no fingerprint (${JSON.stringify(none)}) vouches for no text`);
  assert.equal(vouches(summaryFingerprint(''), ''), true, 'the empty text can be the cleared one');
  assert.equal(vouches(null, null), false, 'and null with null is not a match');
});

test('summaryMayBeUsed: a company that did not ask is as it was; one that asked has its summary used only while it is the text that was cleared', () => {
  const removals = new Map([[A, { summary_sha: summaryFingerprint('雑貨の輸入。'), shokuba_sha: null }], [B, { summary_sha: null, shokuba_sha: null }]]);
  assert.equal(summaryMayBeUsed(removals, C, '代表取締役　見本　太郎'), true, 'C did not ask: the name stays, as the company wrote it');
  assert.equal(summaryMayBeUsed(removals, C, null), true);
  assert.equal(summaryMayBeUsed(removals, A, '雑貨の輸入。'), true);
  assert.equal(summaryMayBeUsed(removals, A, '雑貨の輸入。代表取締役　見本　太郎'), false);
  assert.equal(summaryMayBeUsed(removals, A, null), false, 'no text to vouch for');
  assert.equal(summaryMayBeUsed(removals, B, '雑貨の輸入。'), false, 'B asked and nothing was cleared');
  assert.equal(summaryMayBeUsed(new Map(), A, 'x'), true, 'no requests at all');
});

test('textToStore: what to keep of a free text when the raw layer is loaded again: the incoming text when nothing was cleared or when it is the cleared text itself, the stored text when that is the cleared one, otherwise nothing', () => {
  const cleared = '雑貨の輸入。代表取締役　が設立。';
  const named = '雑貨の輸入。代表取締役　見本　太郎　が設立。';
  const sha = summaryFingerprint(cleared);
  assert.equal(textToStore(null, cleared, named), named, 'nothing was cleared (no name was known): the incoming text is stored as it is');
  assert.equal(textToStore(undefined, cleared, named), named);
  assert.equal(textToStore(sha, cleared, named), cleared, 'the incoming text has the name back in it: the stored cleared text is kept');
  assert.equal(textToStore(sha, cleared, cleared), cleared, 'the incoming text is already the cleared one');
  assert.equal(textToStore(sha, named, cleared), cleared, 'the incoming text is the cleared one although the stored one is not');
  assert.equal(textToStore(sha, named, named), null, 'neither is the cleared text (the stored one was brought back by an earlier load): none is stored');
  assert.equal(textToStore(sha, null, named), null, 'no stored text to keep');
  assert.equal(textToStore(sha, undefined, named), null);
  assert.equal(textToStore(sha, cleared, null), cleared, 'the source no longer has a text: the cleared one stays');
  assert.equal(textToStore(sha, cleared, undefined), cleared);
});
