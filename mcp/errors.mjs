// Two kinds of failure, kept apart on purpose:
//   ToolError     the request cannot be answered as asked (a bad id, an unknown company, a term that is too short). The message is written for the model, which reads it
//                 and tries again, so it says what was wrong and what would work. It becomes a tool result with isError: true.
//   StartupError  the server cannot start (no database, a table is missing, a setting is out of range). The message is for the operator; server.mjs prints it and exits.
// Anything else that is thrown is a bug: it is logged to stderr and the model gets a plain "try again" message (tools.mjs).
//
// Every failed call has a kind besides its message, one word of ERROR_KINDS. server.mjs ends the log line of the call with it (", error: no_company"), so that Cloud Logging can tell
// the failures apart: a log line has the tool, the time and the size of a call and never anything of the request, and a kind is a word of this list and nothing a request said (an
// error or a result with a kind that is not on the list is refused where it is made). The message is for the model, the kind is for the operator.
export const ERROR_KINDS = Object.freeze({
  no_company: 'the company argument stands for no company: no name, reading, English name or website name matches it, or no company has that 法人番号',
  too_many_companies: 'the company argument stands for more than 100 companies (a word that is in every name)',
  unknown_source: 'a source that the database does not have',
  invalid_argument: 'an argument the tool cannot use: a condition or a filter that is wrong, an empty or unusable profile, a request that reads like a resume or holds contact details, a value out of its bounds',
  invalid_query: 'a keyword query that cannot be searched: a single-character term, too many terms, a term that is too long',
  invalid_id: 'get_job or similar_jobs was given something that is not a posting id',
  no_posting: 'no posting has the id that get_job or similar_jobs was given (or it may not be served)',
  not_embedded: 'similar_jobs was asked to start from a posting that has no complete vectors yet (a restricted posting that nobody embedded, or one whose text is still to be embedded)',
  invalid_offset: 'an offset is past the end: of the text of get_job, or of the list of postings of filter_jobs, search_jobs or search_by_meaning',
  unavailable: 'the server cannot do it now: the extracted fields or the employment types are not in the file, keyword search has no index, there is no embedding model or no vector index',
  embedding_failed: 'the embedding service refused the profile or the request, or did not answer (match_resume, search_by_meaning)',
  rate_limited: 'the rate limit of match_resume or of search_by_meaning (HTTP mode)',
  daily_limit: 'the limit on all tool calls together for the day in Japan is used up (HTTP mode, JC_MCP_DAILY_LIMIT)',
  burst_limit: 'too many tool calls of all the tools together in the last minute (HTTP mode, JC_MCP_PER_MINUTE)',
  journal: 'the database file has an unfinished write that only a writer can undo',
  failed: 'a failure the server did not expect (a bug): its details are in the log, and a result nobody classified is this kind',
});
const requireKind = (kind) => { if (!Object.hasOwn(ERROR_KINDS, kind)) throw new RangeError('the kind of a failure is a key of ERROR_KINDS (errors.mjs)'); };

export class ToolError extends Error {
  constructor(message, kind = 'invalid_argument') { super(message); requireKind(kind); this.name = 'ToolError'; this.kind = kind; }
}

export class StartupError extends Error {
  constructor(message) { super(message); this.name = 'StartupError'; }
}

// A write that was killed halfway (a build of the search index or of the database) leaves a journal next to the file. A reader that opens the file read-only, as the server
// does, cannot clear it: SQLite answers every statement with SQLITE_READONLY_ROLLBACK (776, "attempt to write a readonly database") until a writer has opened the file once.
// The server never writes, so it says what to do instead of passing the SQLite error on.
export const isHotJournal = (e) => e?.code === 'ERR_SQLITE_ERROR' && (e.errcode & 0xff) === 8; // SQLITE_READONLY, whatever its extended code

export const journalAdvice = (db) => `rerun node mcp/build-index.mjs --db ${db} (or open the file once for writing, for example with the sqlite3 shell: any writer undoes the unfinished write)`;

// for the operator, when the server cannot start
export const journalStartupMessage = (db) => `${db} cannot be read: a write to it was stopped halfway (a build of the search index or of the database was killed) and left ${db}-journal. To fix it, ${journalAdvice(db)}; then start the server again.`;

// for the model, when a search or a read fails on a running server
export const journalToolMessage = (db) => `The database file is in the middle of an unfinished write: a build was stopped halfway. Tell the operator to ${journalAdvice(db)}; searches work again at once.`;

// A tool result that is a failure: one text block, isError: true, and the kind, which the result does not carry (a client gets what it always got): it is looked up by the result
// itself, errorKindOf. A result that nobody made with failure() is of the kind failed.
const kinds = new WeakMap();
export function failure(message, kind) {
  requireKind(kind);
  const result = { isError: true, content: [{ type: 'text', text: message }] };
  kinds.set(result, kind);
  return result;
}
export const errorKindOf = (result) => kinds.get(result) ?? 'failed';
