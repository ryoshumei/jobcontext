// The flags of a posting, in a side table of the database file: what the rules of posting-rules.mjs say about each posting, worked out once when the serving file is made
// (build-serving.mjs) and read by the server (store.mjs). The table is sparse: a row for a posting that has a flag, none for the others.
//   job_flags       hojin_bango, final_url (the key of jobs), new_grad (who the title is aimed at: NEW_GRAD_KINDS, else NULL), asks_experience (1: the posting states no years of
//                   experience but its text asks for experience, else NULL)
//   job_flags_meta  key/value: version (FLAGS_VERSION of the rules that made the table), built_at, and the counts
// A file without the table is served all the same: the new_grad switch is not offered and the results carry no new_grad_kind and no asks_experience. A table made by rules that
// this server does not know (another version) is not used either: its flags would mean something else. The one before is read, see OLDER_FLAGS_VERSIONS_READ.
import { EXPERIENCE_COLUMN } from './fields.mjs';
import { FLAGS_VERSION, NEW_GRAD_KINDS, asksExperience, newGradKind } from './posting-rules.mjs';

// The versions before this one whose table a server still reads. A server that read only its own would turn the new_grad switch and the facts of the results off for every serving file made before a change of the rules,
// until the file is made again (2026-10-20: the rule that lets a general statement that experience is not required win, FLAGS_VERSION 3, changed asks_experience for 106 of the 31,965 flagged postings of the file
// 2026-10-19a, which is version 2, and a retrieval measurement of a version 3 server on that file lost both). The table has the same shape; an older one says what the older rules said, it is used as it is, and the start
// says so (store.mjs). A file that is about to take its name must carry the rules of this version (flagsInfo(db, {current: true}), build-serving.mjs).
export const OLDER_FLAGS_VERSIONS_READ = [2];

export const FLAGS_TABLE = 'job_flags';
export const FLAGS_META_TABLE = 'job_flags_meta';

export function createFlagsTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${FLAGS_TABLE} (
      hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL,
      new_grad TEXT CHECK (new_grad IN (${NEW_GRAD_KINDS.map((kind) => `'${kind}'`).join(', ')})),
      asks_experience INTEGER CHECK (asks_experience = 1),
      PRIMARY KEY (hojin_bango, final_url)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS ${FLAGS_META_TABLE} (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID`);
}

// Replaces the content of the table with `rows` ({hojin_bango, final_url, new_grad, asks_experience}) and the description with `meta` (the version is added), in one transaction.
export function putFlags(db, rows, meta = {}) {
  createFlagsTables(db);
  db.exec('BEGIN');
  try {
    db.exec(`DELETE FROM ${FLAGS_TABLE}; DELETE FROM ${FLAGS_META_TABLE}`);
    const add = db.prepare(`INSERT INTO ${FLAGS_TABLE} (hojin_bango, final_url, new_grad, asks_experience) VALUES (?, ?, ?, ?)`);
    for (const row of rows) add.run(row.hojin_bango, row.final_url, row.new_grad ?? null, row.asks_experience ?? null);
    const put = db.prepare(`INSERT INTO ${FLAGS_META_TABLE} (key, value) VALUES (?, ?)`);
    for (const [key, value] of Object.entries({ version: FLAGS_VERSION, ...meta })) put.run(key, String(value));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// -> [{hojin_bango, final_url, new_grad, asks_experience}] for the postings of the file that have a flag, by the rules. `db` is read only here. A posting that states years of
// experience (job_fields) is never marked as asking; a file with no such column marks by the text alone.
export function computeFlags(db, { onProgress } = {}) {
  const have = (table) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  const hasYears = have('job_fields') && db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get('job_fields', EXPERIENCE_COLUMN) !== undefined;
  const sql = hasYears
    ? `SELECT j.hojin_bango, j.final_url, j.title, j.text, f.${EXPERIENCE_COLUMN} AS years FROM jobs j LEFT JOIN job_fields f ON f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url ORDER BY j.rowid`
    : 'SELECT j.hojin_bango, j.final_url, j.title, j.text, NULL AS years FROM jobs j ORDER BY j.rowid';
  const rows = [];
  let seen = 0;
  for (const r of db.prepare(sql).iterate()) {
    const kind = newGradKind(r.title);
    const asks = !Number.isInteger(r.years) && typeof r.text === 'string' && asksExperience(r.text, r.title ?? '');
    if (kind || asks) rows.push({ hojin_bango: r.hojin_bango, final_url: r.final_url, new_grad: kind, asks_experience: asks ? 1 : null });
    if (onProgress && ++seen % 20000 === 0) onProgress(seen);
  }
  return rows;
}

// Works out the flags of the file and writes them (the file must be open for writing). -> {rows, newGrad, asksExperience, seconds}
export function writeFlags(db, { now = () => new Date().toISOString(), onProgress } = {}) {
  const started = performance.now();
  const rows = computeFlags(db, { onProgress });
  const newGrad = rows.filter((r) => r.new_grad).length, asks = rows.filter((r) => r.asks_experience).length;
  putFlags(db, rows, { built_at: now(), rows: rows.length, new_grad: newGrad, asks_experience: asks });
  return { rows: rows.length, newGrad, asksExperience: asks, seconds: (performance.now() - started) / 1000 };
}

// -> {available, reason, meta[, older]}: does the file have the table, in the shape this server reads, made by the rules of this version (or, unless `current`, by those of a version before that it still reads:
// then `older` is that version)?
export function flagsInfo(db, { current = false } = {}) {
  const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  if (!have.has(FLAGS_TABLE)) return { available: false, reason: `the file has no table ${FLAGS_TABLE}`, meta: null };
  const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(FLAGS_TABLE).map((c) => c.name));
  const lacking = ['hojin_bango', 'final_url', 'new_grad', 'asks_experience'].filter((c) => !columns.has(c));
  if (lacking.length) return { available: false, reason: `table ${FLAGS_TABLE} has no column ${lacking.join(', ')}`, meta: null };
  const meta = have.has(FLAGS_META_TABLE) ? Object.fromEntries(db.prepare(`SELECT key, value FROM ${FLAGS_META_TABLE}`).all().map((r) => [r.key, r.value])) : {};
  if (meta.version !== String(FLAGS_VERSION)) {
    if (!current && OLDER_FLAGS_VERSIONS_READ.map(String).includes(meta.version)) return { available: true, reason: null, meta, older: Number(meta.version) };
    return { available: false, reason: `${FLAGS_TABLE} was made by version ${meta.version ?? 'unknown'} of the rules, this server reads version ${FLAGS_VERSION}; make the serving file again with node mcp/build-serving.mjs`, meta };
  }
  return { available: true, reason: null, meta };
}

// Does the table say what the rules say of the postings of the file? -> {rows, differing: [{hojin_bango, final_url, table, rules}] (the first few), count}
export function checkFlags(db) {
  const want = new Map(computeFlags(db).map((r) => [`${r.hojin_bango}\n${r.final_url}`, r]));
  const have = new Map(db.prepare(`SELECT hojin_bango, final_url, new_grad, asks_experience FROM ${FLAGS_TABLE}`).all().map((r) => [`${r.hojin_bango}\n${r.final_url}`, r]));
  const differing = [];
  let count = 0;
  const show = (r) => (r ? { new_grad: r.new_grad ?? null, asks_experience: r.asks_experience ?? null } : null);
  for (const key of new Set([...want.keys(), ...have.keys()])) {
    const a = want.get(key), b = have.get(key);
    if ((a?.new_grad ?? null) === (b?.new_grad ?? null) && (a?.asks_experience ?? null) === (b?.asks_experience ?? null)) continue;
    count++;
    if (differing.length < 5) differing.push({ key: key.replace('\n', ' '), table: show(b), rules: show(a) });
  }
  return { rows: have.size, count, differing };
}
