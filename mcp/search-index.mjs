// The search index in the database file, seen from both sides: the names of its tables (build-index.mjs writes them, store.mjs reads them), its description, and the check
// that says whether a server may trust it. The index is made of two tables of its own, next to the postings and never in place of any of them:
//   jobs_fold_fts   FTS5, contentless: one row per posting, with the rowid of the posting, holding the tokens of fold.mjs (title, text, and the filters as a third column)
//   jobs_fold_meta  key/value: what the index was built from, so that a server can tell when it no longer fits the postings
import { fieldsInfo } from './fields.mjs';
import { FORMAT } from './fold.mjs';

export const INDEX_TABLE = 'jobs_fold_fts';
export const NEXT_TABLE = 'jobs_fold_fts_next'; // the build writes here and swaps it in, so that the index that is in use is whole until the new one is
export const META_TABLE = 'jobs_fold_meta';

// -> {key: value} (all values are text), or null when the file has no description of an index.
export function readIndexMeta(db) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(META_TABLE);
  if (!exists) return null;
  const meta = {};
  for (const { key, value } of db.prepare(`SELECT key, value FROM ${META_TABLE}`).all()) meta[key] = value;
  return Object.keys(meta).length ? meta : null;
}

// ---- does the index fit the postings? --------------------------------------------------------------------------------------------------------------------------------
// Three fingerprints, each the exclusive or of a 32-bit hash of every row, so that it does not depend on the order the rows are read in: one of which postings there are (their
// rowid, 法人番号 and URL: a posting added, removed or replaced, or a file loaded in another order, all change it), one of their ai_restricted flags and one of their sources.
// All three are read from indexes that hold nothing else, which is why the check is quick (0.4 s for 113,000 postings). The text of a posting is not part of them: a posting fetched
// again leaves the index as it was, and a search checks every posting it shows against its text as it is now, so that a stale index can only miss new words, never show a
// posting for words it lost. Run build-index.mjs again after postings are fetched again. The fields of job_fields that the index holds as tokens (the employment types and
// part-time-only: fold.mjs) have one of their own, below.
const fnv = (text) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
};
export const addKey = (acc, rowid, company, url) => (acc ^ fnv(`${rowid}\u0000${company}\u0000${url}`)) >>> 0;
export const addFlag = (acc, rowid, flag) => (acc ^ fnv(`${rowid}:${flag}`)) >>> 0;
export const addSource = (acc, rowid, source) => (acc ^ fnv(`${rowid}/${source}`)) >>> 0;
export const hex8 = (n) => n.toString(16).padStart(8, '0');

// The texts have a third: jobs_fts, the full-text index of the postings, keeps the number of tokens of every title and text (jobs_fts_docsize) up to date whenever a posting
// is changed, so a hash of those says whether any text or title was edited (an edit that leaves the length as it was goes unseen). null when the file has no such table.
export function textFingerprint(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'jobs_fts_docsize'").get()) return null;
  let acc = 0;
  for (const row of db.prepare('SELECT id, sz FROM jobs_fts_docsize').iterate()) acc = (acc ^ fnv(`${row.id}:${Buffer.from(row.sz).toString('latin1')}`)) >>> 0;
  return hex8(acc);
}

// The fields (job_fields) have a fourth: the hash of every row of the table, key and the columns the index holds as tokens (fieldsFingerprint). 'none' for a file that has no such
// table. The field build (a step of the operator's pipeline) run again on other rules, or for other postings, changes it: the index no longer says what the table says, and the server falls back until
// build-index.mjs has run again (a posting that is shown is tested against the table as it is now in any case, but the index could keep one out that now passes).
export function fieldsFingerprint(db) {
  if (!fieldsInfo(db).available) return 'none';
  let acc = 0;
  for (const row of db.prepare('SELECT hojin_bango, final_url, employment_types, part_time_only FROM job_fields').iterate()) {
    acc = (acc ^ fnv(`${row.hojin_bango}\u0000${row.final_url}\u0000${row.employment_types}\u0000${row.part_time_only}`)) >>> 0;
  }
  return hex8(acc);
}

// -> {jobs, maxRowid, visible, keys, flags, srcs} of the postings in the file now
export function liveFingerprint(db) {
  let keys = 0, flags = 0, srcs = 0, jobs = 0, visible = 0, maxRowid = 0;
  for (const row of db.prepare('SELECT rowid AS rid, hojin_bango, final_url FROM jobs').iterate()) {
    keys = addKey(keys, row.rid, row.hojin_bango, row.final_url);
    jobs++;
    if (row.rid > maxRowid) maxRowid = row.rid;
  }
  for (const row of db.prepare('SELECT rowid AS rid, ai_restricted FROM jobs').iterate()) {
    flags = addFlag(flags, row.rid, row.ai_restricted);
    if (row.ai_restricted === 0) visible++;
  }
  for (const row of db.prepare('SELECT rowid AS rid, source FROM jobs').iterate()) srcs = addSource(srcs, row.rid, row.source);
  return { jobs, maxRowid, visible, keys: hex8(keys), flags: hex8(flags), srcs: hex8(srcs) };
}

// -> {usable, reason, warning, meta}: usable when the file has a complete index of this format that covers every posting that is in it now. reason says why not (a clause
// that reads after "not used (" ), warning is something to say although it is used.
export function checkIndex(db, { trust = false } = {}) {
  const meta = readIndexMeta(db);
  if (!meta) return { usable: false, reason: 'the file has none', meta: null };
  const no = (reason) => ({ usable: false, reason, meta });
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(INDEX_TABLE)) return no(`the file has no table ${INDEX_TABLE}`);
  if (meta.status !== 'complete') return no('its build was not finished');
  if (meta.format !== String(FORMAT)) return no(`it was made by another version of build-index.mjs: format ${meta.format}, this server reads ${FORMAT}`);
  if (meta.limit) return no(`it covers only the first ${meta.limit} postings`);
  const live = trust ? { jobs: meta.jobs, maxRowid: meta.max_rowid, keys: meta.keys, visible: meta.visible, flags: meta.flags, srcs: meta.srcs } : liveFingerprint(db); // trust: tests only
  if (String(live.jobs) !== meta.jobs || String(live.maxRowid) !== meta.max_rowid || live.keys !== meta.keys) return no(`the postings changed since it was built: ${meta.jobs} postings then, ${live.jobs} now`);
  if (String(live.visible) !== meta.visible || live.flags !== meta.flags) return no(`the ai_restricted flags changed since it was built: ${meta.visible} visible postings then, ${live.visible} now`);
  if (live.srcs !== meta.srcs) return no('the sources changed since it was built: postings now come from other collectors');
  const fields = trust ? meta.fields : fieldsFingerprint(db);
  if (fields !== (meta.fields ?? 'none')) {
    return no(meta.fields === 'none' || meta.fields === undefined ? 'the table job_fields was added since it was built' : fields === 'none' ? 'the table job_fields is gone since it was built'
      : 'the employment types changed since it was built (the field build ran again)');
  }
  if (!trust && meta.texts && meta.texts !== 'none') {
    const texts = textFingerprint(db);
    if (texts !== null && texts !== meta.texts) return no('the texts changed since it was built: postings were fetched again');
  }
  const warning = meta.unicode !== process.versions.unicode ? `it was built with Unicode ${meta.unicode} and this Node has Unicode ${process.versions.unicode}: a few rare characters may fold differently, so rebuild it when convenient` : null;
  return { usable: true, reason: null, warning, meta };
}
