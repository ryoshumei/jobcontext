// Job ids: what the tools that list postings hand out and get_job takes back.
//
//   <法人番号>-<12 hex characters>      0999000002001-dd671a3c2e34
//
// The 12 characters are the first 48 bits of sha256(final_url). So an id is made of the posting's key (hojin_bango, final_url) and nothing else: it survives a reload
// of the database, a VACUUM (which renumbers rowids) and a rebuild, and it is the same on every machine. Looking one up needs no table of ids: the 法人番号 selects the
// company's rows through the primary key and the hash picks the URL among them (a company has at most a few thousand postings). Two URLs of one company share a hash
// with a chance of about 1 in 2.8 x 10^14 per pair; lookups still refuse to guess if it ever happens (store.mjs).
import { createHash } from 'node:crypto';

export const HASH_CHARS = 12;

// The tools whose results carry ids that get_job takes, as a phrase for what a model is told ("search_jobs, filter_jobs, ... or match_resume"; get_company has the ids of the newest postings of a company): match_resume only where the operator offers it
// (--match-resume), so that no text names a tool that is not there.
export function idSources(config) {
  const names = ['search_jobs', 'filter_jobs', 'search_by_meaning', 'similar_jobs', 'get_company', ...(config.matchResume === 'off' ? [] : ['match_resume'])]; // get_company names the newest postings of a company
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}
const ID_SHAPE = new RegExp(`^(.{1,60})-([0-9a-f]{${HASH_CHARS}})$`, 's');

export const urlHash = (finalUrl) => createHash('sha256').update(String(finalUrl), 'utf8').digest('hex').slice(0, HASH_CHARS);

export const jobId = (hojinBango, finalUrl) => `${hojinBango}-${urlHash(finalUrl)}`;

// -> {hojin_bango, hash}, or null when the text is not an id (the last 13 characters are always "-" and the hash, so a 法人番号 that holds hyphens still parses).
export function parseJobId(id) {
  const m = ID_SHAPE.exec(typeof id === 'string' ? id.trim() : '');
  return m ? { hojin_bango: m[1], hash: m[2] } : null;
}
