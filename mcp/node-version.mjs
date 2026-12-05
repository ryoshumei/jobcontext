// Which Node may run the steps that read the texts of the postings. The steps of the operator that do (build-index.mjs, build-serving.mjs, exclude-jobs.mjs --screen, and three steps of the operator's pipeline
// that are not in this repository: the oracle that compares two serving files, the field build and the reparse of the extraction) refuse to run on a Node whose node:sqlite cuts a text at a NUL character, and say so, with the exit code 2, before they open a file: the texts they would read are not
// the ones in the file, and a file made from the wrong ones looks right and is not. Whether a Node does is asked of its node:sqlite (nulProbe), never of its version number.
//
// Why. Through node:sqlite, Node 25.6.1 (Homebrew's build, which linked Homebrew's SQLite 3.53.1) returned a text that holds a NUL character only up to the NUL, and Node 24.21.0 (SQLite 3.53.4, the
// Node the live service runs) returns it whole; SQL's own length() stops at the NUL in both. Postings of a real file have had a NUL in their text, so a search index made by Node 25.6.1 did not know the
// words after it, the gate of the loader (exclude-jobs.mjs --screen, build-serving.mjs) read a shortened text, and the oracle compared an index made by one Node with an index made by the other (it
// reported counts that were one apart, all from those postings: build a file with the Node that will serve it). nul-text.test.mjs builds such an index on the Node that runs it.
//
// The probe decides (since 2026-12-01; before, every Node from 25 on was refused for its number as well). Which of the two cut the text -- Node 25.6.1, or the SQLite it linked (SELECT sqlite_version()
// said 3.53.1, process.versions.sqlite 3.51.2) -- was never established, so a version number was only a guess at it, and it turned out wrong: Homebrew's Node 26.13.1 (SQLite 3.54.1) hands the text back whole. nulProbe runs
// SELECT 'a' || char(0) || 'b' through node:sqlite on a database in memory (it writes nothing, and takes well under a millisecond), and the text must come back with its 3 characters (SQL's own length()
// says 1 on every Node and is no probe). A Node whose text comes back cut is refused, and so is one where the probe cannot be made, since what it would read is not known; the refusal says what the probe
// saw and which Nodes are known to hand such a text back whole (MEASURED).
//
// It is not the list of the Nodes this repository supports, which is Node 24 or later (the engines of package.json; the CI runs 24 and 26): the probe guards a fault of the
// engine, and lets any Node run whose text comes back whole, an older one too.
//
// Where it is asked. At the entry of each command, when the file is run as a command, and not in main(): the tests call main() in this process, whatever Node runs them, and a library function that
// refused would refuse them. The tests that start a command as a child process (build-index.test.mjs) may say so by the environment variable below, which the command does not advertise: it exists for
// them. It is not a flag of the commands.
//
// The two steps of the fields (the rules of the field build, and the checks of a stored answer against its text in the reparse of the extraction) change fields of the postings whose text holds a NUL when they run on
// a Node that cuts it (the review of 2026-10-21: 13 fields in a rehearsal of the reparse on Node 25.6.1; a salary or an overtime that the cut text no longer holds is taken away). They say it in their own
// words (FIELDS_REASON).
//
// It is an operator's module: the server never imports it (it needs nothing outside the server's folder, and the operator's deployment notes list the files that go to a server).
export const NODE_FOR_TEXTS = '24.21.0';
export const OVERRIDE = 'JC_ALLOW_ANY_NODE'; // '1': the tests that start a command as a child process on a Node that is refused

// The Nodes whose probe has been seen, with the SQLite they used (sqlite_version()) and whether the text came back whole. A refusal names them; a Node that is not here is asked like any other.
export const MEASURED = Object.freeze([
  { node: '24.21.0', sqlite: '3.53.4', whole: true }, // the official build, which the live service runs (2026-10-15, and again 2026-12-01)
  { node: '24.22.3', sqlite: '3.54.1', whole: true }, // Homebrew's node@24, which links Homebrew's SQLite (2026-12-01)
  { node: '26.13.1', sqlite: '3.54.1', whole: true }, // Homebrew's node, which links Homebrew's SQLite (2026-12-01)
  { node: '25.6.1', sqlite: '3.53.1', whole: false }, // Homebrew's node, which linked Homebrew's SQLite of then (2026-10-15 and 2026-10-21)
].map((measured) => Object.freeze(measured)));

const TEXTS_REASON = 'through node:sqlite it returns a text that holds a NUL character only up to the NUL (the text of a posting can hold one), so the search index and the gate of the loader would not see the words after it, and the oracle would compare indexes made from different texts';
export const FIELDS_REASON = 'through node:sqlite it returns a text that holds a NUL character only up to the NUL (the text of a posting can hold one), so the checks of the stored answers and the rules would read a shortened text and change the fields of those postings';
const PROBE = "SELECT 'a' || char(0) || 'b'";

const listed = (rows) => rows.map((row) => `${row.node} (SQLite ${row.sqlite})`);
const and = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const wholeOnes = listed(MEASURED.filter((row) => row.whole)), cutOnes = listed(MEASURED.filter((row) => !row.whole));
const KNOWN = `Node ${and(wholeOnes)} ${wholeOnes.length === 1 ? 'is' : 'are'} known to hand such a text back whole${cutOnes.length ? `, and ${and(cutOnes)} ${cutOnes.length === 1 ? 'is' : 'are'} known not to` : ''}.`;

// -> {ok, length, sqlite, error}: does node:sqlite hand back a text that holds a NUL whole? ok is true when the text has its 3 characters, false when it is cut, null when the probe cannot be made
// (node:sqlite is not there, or the query failed), and error then says why.
export function nulProbe() {
  const cannot = (error) => ({ ok: null, length: null, sqlite: null, error });
  try {
    const sqlite = process.getBuiltinModule?.('node:sqlite');
    if (!sqlite) return cannot('node:sqlite is not available on this Node');
    const db = new sqlite.DatabaseSync(':memory:');
    try {
      const seen = db.prepare(`${PROBE} AS v, sqlite_version() AS sqlite`).get();
      if (typeof seen.v !== 'string') return cannot(`the text came back as ${seen.v === null ? 'null' : typeof seen.v}`);
      return { ok: seen.v.length === 3, length: seen.v.length, sqlite: String(seen.sqlite), error: null };
    } finally { db.close(); }
  } catch (e) { return cannot(e.message); }
}

// -> null when this Node may run such a step, else the message to print (the first word is the step: "build-serving: ..." is added by the caller). The probe decides, never the version, which is named
// in the message only. probe: a function that answers like nulProbe (the default asks this Node).
export function nodeProblem(version = process.versions.node, env = process.env, reason = TEXTS_REASON, probe = nulProbe) {
  if (env[OVERRIDE] === '1') return null;
  const seen = (probe ?? nulProbe)();
  if (seen.ok === true) return null;
  const failed = seen.ok === false
    ? `${reason}. The probe ${PROBE} came back through node:sqlite with length ${seen.length}, not 3 (SQLite ${seen.sqlite}).`
    : `the probe ${PROBE} could not be asked of node:sqlite (${seen.error ?? 'it gave no answer'}), so it is not known whether this Node hands back a text that holds a NUL character whole.`;
  return `this step cannot run on Node ${version}: ${failed} ${KNOWN} Run it with a Node that does, such as ${NODE_FOR_TEXTS} (build a file with the Node that will serve it).`;
}

// For the entry of a command: prints the refusal as "<command>: <message>" and sets the exit code 2, and says whether it did. A command that is run as a script calls it first.
export function refuseNode(command, { version = process.versions.node, env = process.env, err = console.error, reason, probe = nulProbe } = {}) {
  const problem = nodeProblem(version, env, reason, probe);
  if (problem === null) return false;
  err(`${command}: ${problem}`);
  process.exitCode = 2;
  return true;
}
