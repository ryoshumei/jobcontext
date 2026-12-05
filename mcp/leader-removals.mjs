// The requests to take the representative of a company out of the data (made by --remove --company of the operator's step that loads the representatives, a step of the operator's pipeline that is not in
// this repository), as the steps that use the texts of the companies read them. The table
//   company_leaders_removed   hojin_bango, removed_at (an ISO time), summary_sha (the SHA-256 of the business summary of that company in gbiz_raw as it was after the name of the representative
//                             had been cut out of it), shokuba_sha (the same for the 事業概要 of しょくばらぼ in shokuba_raw); each null when there was nothing to vouch for: the company had no
//                             row, so no name to look for, or it had no such text
// holds no name: a request to delete a person must not leave the person in a list. It says which companies asked, so that a load of the representatives leaves them out, and, for the texts that a
// company wrote of itself (which may name its representative, and which are shown as they are when nobody asked), whether the text at hand is still the text that was cleared. A text that is
// another one, because the raw layer was loaded again from a download that has the name, cannot be trusted: the name is not kept, so it cannot be looked for. The steps follow one rule:
//   - the facts step (build-company-facts.mjs) and the input of the company types (a step of the operator's pipeline) use the business summary of such a company only while it is the cleared one (summaryMayBeUsed);
//   - the load of the raw layer (the loader of the main database, a step of the operator's pipeline) does not store a text that is not the cleared one: it keeps the text that is stored when that is the cleared one (textToStore).
// It imports nothing but node:crypto (the facts step reads it, and the server does not).
import { createHash } from 'node:crypto';

export const LEADER_REMOVED_TABLE = 'company_leaders_removed';

// the SHA-256 of a text in hex, or null for what is not a text
export const summaryFingerprint = (text) => (typeof text === 'string' ? createHash('sha256').update(text, 'utf8').digest('hex') : null);

// -> Map: hojin_bango -> {summary_sha, shokuba_sha}, each the fingerprint of the cleared text or null (none). Empty for a file without the table. A table of an earlier version, without a
// column, vouches for nothing in it.
export function readRemovals(db, { schema = 'main' } = {}) {
  if (!/^[a-z]+$/.test(schema)) throw new RangeError(`schema must be a plain name, not ${JSON.stringify(schema)}`);
  const columns = db.prepare('SELECT name FROM pragma_table_info(?, ?)').all(LEADER_REMOVED_TABLE, schema).map((c) => c.name);
  if (!columns.includes('hojin_bango')) return new Map();
  const column = (name) => (columns.includes(name) ? name : `NULL AS ${name}`);
  const rows = db.prepare(`SELECT hojin_bango, ${column('summary_sha')}, ${column('shokuba_sha')} FROM ${schema}.${LEADER_REMOVED_TABLE}`).all();
  return new Map(rows.map((row) => [row.hojin_bango, { summary_sha: row.summary_sha ?? null, shokuba_sha: row.shokuba_sha ?? null }]));
}

// Is `text` the one that was cleared, the one whose fingerprint is `sha`? Nothing is vouched for when no fingerprint was recorded.
export const vouches = (sha, text) => typeof sha === 'string' && summaryFingerprint(text) === sha;

// May the business summary of company `id` be used (made into a fact, sent to a model)? Yes when the company did not ask, and when it asked and the summary is the cleared one.
export const summaryMayBeUsed = (removals, id, summary) => !removals.has(id) || vouches(removals.get(id).summary_sha, summary);

// What to store of a free text of a company that asked, when the raw layer is loaded again (stored: the text that is in the table, or null/undefined; incoming: the one the load brings):
// the incoming text when nothing was cleared (no fingerprint: no name was known) or when it is the cleared text itself; the stored text when that is the cleared one, as the incoming one has
// the name back in it; otherwise none (null), because the name is not kept and cannot be cut out of a text that was not cleared.
export function textToStore(sha, stored, incoming) {
  if (typeof sha !== 'string' || vouches(sha, incoming)) return incoming;
  return vouches(sha, stored) ? stored : null;
}
