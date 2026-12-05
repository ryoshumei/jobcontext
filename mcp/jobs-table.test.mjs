// Run: node --test mcp/jobs-table.test.mjs
// The table of the postings and its full-text index (jobs-table.mjs), made in a database in memory: what the table holds, that the index follows it, and that the module loads nothing else.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// node:sqlite is missing or behind a flag on an old Node: without it the tests that need it are skipped instead of failing to load.
let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch { /* not available */ }
const skip = sqlite ? false : 'node:sqlite is not available on this Node (this project needs Node 24 or later)';
const { createJobsTables } = await import('./jobs-table.mjs');
const t = (name, fn) => test(name, { skip }, fn);

const fresh = () => { const db = new sqlite.DatabaseSync(':memory:'); createJobsTables(db); return db; };

t('createJobsTables makes the table of the postings, keyed by company and final URL, with its two indexes, the trigram index over title and text and the triggers that keep it; making them again changes nothing', () => {
  const db = fresh();
  createJobsTables(db);
  assert.deepEqual(db.prepare("SELECT name, type, pk FROM pragma_table_info('jobs')").all().map((c) => [c.name, c.type, c.pk]), [
    ['hojin_bango', 'TEXT', 1], ['url', 'TEXT', 0], ['final_url', 'TEXT', 2], ['source', 'TEXT', 0], ['page_type', 'TEXT', 0], ['title', 'TEXT', 0], ['location', 'TEXT', 0], ['employment_type', 'TEXT', 0],
    ['date_posted', 'TEXT', 0], ['json_ld', 'TEXT', 0], ['text', 'TEXT', 0], ['text_chars', 'INTEGER', 0], ['fetched_at', 'TEXT', 0], ['http_status', 'INTEGER', 0], ['robots', 'TEXT', 0], ['redactions', 'TEXT', 0],
    ['ai_bots_blocked', 'TEXT', 0], ['ai_restricted', 'INTEGER', 0], ['meta_robots', 'TEXT', 0], ['text_truncated', 'INTEGER', 0],
  ]);
  const made = db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND (name NOT LIKE 'jobs_fts_%' OR type = 'trigger') ORDER BY type, name").all().map((r) => `${r.type} ${r.name}`);
  assert.deepEqual(made, ['index jobs_ai_restricted', 'index jobs_source', 'table jobs', 'table jobs_fts', 'trigger jobs_fts_ad', 'trigger jobs_fts_ai', 'trigger jobs_fts_au']);
  assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'jobs_fts'").get().sql, /fts5\(title, text, content='jobs', content_rowid='rowid', tokenize='trigram'\)/);
  db.close();
});

t('the index follows the table: a posting that is added is found by a word of its title or text, a new title or text by its new words and not its old ones, a deleted posting not at all, and an update of any other column leaves the index alone', () => {
  const db = fresh();
  const found = (term) => db.prepare('SELECT j.final_url AS u FROM jobs_fts JOIN jobs j ON j.rowid = jobs_fts.rowid WHERE jobs_fts MATCH ? ORDER BY j.rowid').all(term).map((r) => r.u);
  const changesBy = (sql) => { const before = db.prepare('SELECT total_changes() AS n').get().n; db.prepare(sql).run(); return db.prepare('SELECT total_changes() AS n').get().n - before; };
  const add = db.prepare('INSERT INTO jobs (hojin_bango, final_url, title, text) VALUES (?, ?, ?, ?)');
  add.run('0999000002104', 'https://x.example/1', '経理スタッフ', '月次決算の担当');
  add.run('0999000002104', 'https://x.example/2', 'Data Engineer', 'Pipelines in Python');
  assert.deepEqual(found('月次決算'), ['https://x.example/1'], 'Japanese text, which has no spaces, is found by three characters or more');
  assert.deepEqual(found('title:経理'), [], 'a term of two characters finds nothing');
  assert.deepEqual(found('title:スタッフ'), ['https://x.example/1'], 'a term can be held to one column');
  assert.deepEqual(found('pipelines'), ['https://x.example/2'], 'and Latin text, in any letter case');
  assert.equal(changesBy("UPDATE jobs SET fetched_at = '2026-11-05T00:00:00.000Z', ai_restricted = 1 WHERE final_url = 'https://x.example/1'"), 1, 'the row, and not its entry in the index');
  assert.ok(changesBy("UPDATE jobs SET text = '海外営業の担当' WHERE final_url = 'https://x.example/1'") > 1, 'a new text: the old entry out and the new one in');
  assert.deepEqual([found('月次決算'), found('海外営業')], [[], ['https://x.example/1']]);
  db.prepare("DELETE FROM jobs WHERE final_url = 'https://x.example/1'").run();
  assert.deepEqual(found('海外営業'), []);
  db.close();
});

test('the module imports nothing: a test fixture or a step that makes the table loads no loader of postings, no reader of files and no rule of what a posting is', () => {
  const source = readFileSync(new URL('./jobs-table.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*import\b|\bimport\s*\(|^\s*export\s[^\n]*\bfrom\s*['"]/m);
});
