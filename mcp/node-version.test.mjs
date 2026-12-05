// Run: node --test mcp/node-version.test.mjs
// The steps of the operator that read the texts of the postings (build-index.mjs, build-serving.mjs, exclude-jobs.mjs --screen, and steps of the operator's pipeline that are not in this repository: a check of
// the serving file against the main file, and two steps of the extraction of the fields) refuse to run on a Node whose node:sqlite
// cuts a text at a NUL character, whatever its version: through node:sqlite Node 25.6.1 (Homebrew's build, with SQLite 3.53.1) returned such a text only up to the NUL, and Node 24.21.0, which the container
// runs, returns it whole, so a search index or a verdict of the gate made on the first differs from the one the server needs (nul-text.test.mjs builds such an index). Until 2026-12-01 every Node from 25 on
// was refused for its number; Homebrew's Node 26.13.1 (SQLite 3.54.1) hands the text back whole, and the probe decides now.
//   - nodeProblem: the probe decides, never the version; what the message says (what failed, and which Nodes are known to hand the text back whole); the override of the tests
//   - the commands: started as commands (a child process, the environment of a user: no override) they refuse on a host whose probe fails, before they open a file, with the exit code 2 and the message;
//     on a host whose probe passes they run, whatever its version. The check is made on the host's own Node: on Node 24.21.0 and on this Mac's Node 26.13.1 it is the run that is seen.
//   - exclude-jobs.mjs refuses --screen only: its other modes read no text, and the command is the one the operator uses to list and to exclude by host on any Node
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { DatabaseSync, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { FIELDS_REASON, MEASURED, NODE_FOR_TEXTS, OVERRIDE, nodeProblem, nulProbe, refuseNode } = await import('./node-version.mjs');
const tmp = tempDir('jc-node-version');
after(() => tmp.remove());
const here = (name) => fileURLToPath(new URL(name, import.meta.url));

// What a probe can answer: the text came back cut (as on Node 25.6.1 with SQLite 3.53.1), whole (as on Node 24.21.0 with SQLite 3.53.4), or the probe could not be made at all
const cut = () => ({ ok: false, length: 1, sqlite: '3.53.1', error: null }), whole = () => ({ ok: true, length: 3, sqlite: '3.53.4', error: null });
const unknown = () => ({ ok: null, length: null, sqlite: null, error: 'node:sqlite is not available' });
const ENDING = /Run it with a Node that does, such as 24\.21\.0 \(build a file with the Node that will serve it\)\.$/;

test('no Node is refused for its version: one whose probe hands the text back whole runs, Node 25 and 26 included, and one whose probe cuts it is refused, Node 22 and 24 included', () => {
  assert.equal(NODE_FOR_TEXTS, '24.21.0');
  for (const version of ['22.13.0', '22.22.1', '24.21.0', '25.6.1', '26.0.0', '26.13.1', '30.1.2']) {
    assert.equal(nodeProblem(version, {}, undefined, whole), null, `${version}, whole`);
    const message = nodeProblem(version, {}, undefined, cut);
    assert.match(message, new RegExp(`^this step cannot run on Node ${version.replaceAll('.', '\\.')}: `), `${version}, cut`);
    assert.match(message, /NUL character only up to the NUL/);
    assert.match(message, /The probe SELECT 'a' \|\| char\(0\) \|\| 'b' came back through node:sqlite with length 1, not 3 \(SQLite 3\.53\.1\)\./, 'what failed');
    assert.match(message, ENDING, 'it names the Node that will run it');
  }
  assert.equal(nodeProblem('25.6.1', { [OVERRIDE]: '1' }, undefined, cut), null, 'the override of the tests skips the probe');
  assert.ok(nodeProblem('25.6.1', { [OVERRIDE]: '0' }, undefined, cut) && nodeProblem('25.6.1', { [OVERRIDE]: 'yes' }, undefined, cut), 'only 1 is the override');
  assert.equal(nodeProblem('24.21.0', {}, undefined, cut).startsWith('this step cannot run on Node 24.21.0: '), true, 'a Node 24 with the SQLite of Node 25.6.1 would be refused');
  assert.notEqual(nodeProblem(null, {}, undefined, cut), null, 'a version that cannot be read is still probed');
});

test('a refusal says which Nodes are known to hand such a text back whole and which one is known not to, with the SQLite each used', () => {
  for (const message of [nodeProblem('25.6.1', {}, undefined, cut), nodeProblem('22.12.0', {}, undefined, unknown)]) {
    assert.match(message, /Node 24\.21\.0 \(SQLite 3\.53\.4\), 24\.22\.3 \(SQLite 3\.54\.1\) and 26\.13\.1 \(SQLite 3\.54\.1\) are known to hand such a text back whole, and 25\.6\.1 \(SQLite 3\.53\.1\) is known not to\./);
    assert.match(message, ENDING);
  }
});

test('a probe that cannot be made refuses too, and says that it could not see rather than what it did not see', () => {
  const message = nodeProblem('22.12.0', {}, undefined, unknown);
  assert.match(message, /^this step cannot run on Node 22\.12\.0: the probe SELECT 'a' \|\| char\(0\) \|\| 'b' could not be asked of node:sqlite \(node:sqlite is not available\), so it is not known whether this Node hands back a text that holds a NUL character whole\. /);
  assert.doesNotMatch(message, /only up to the NUL|came back/, 'it claims no cut it did not see');
  assert.match(message, ENDING);
  assert.equal(nodeProblem('22.12.0', { [OVERRIDE]: '1' }, undefined, unknown), null, 'the override skips it too');
});

test('the probe asks node:sqlite for a text that holds a NUL and says whether it came back whole (length 3); on this host it agrees with a plain query', () => {
  const probe = nulProbe();
  assert.deepEqual(Object.keys(probe).sort(), ['error', 'length', 'ok', 'sqlite']);
  const db = new DatabaseSync(':memory:');
  try {
    const direct = db.prepare("SELECT 'a' || char(0) || 'b' AS v, sqlite_version() AS sqlite").get();
    assert.deepEqual([probe.length, probe.ok, probe.sqlite, probe.error], [direct.v.length, direct.v.length === 3, direct.sqlite, null]);
  } finally { db.close(); }
  assert.equal(nodeProblem(process.versions.node, {}), nodeProblem(process.versions.node, {}, undefined, nulProbe), 'no probe given: the probe of this host');
});

test('the Nodes that a refusal names as measured agree with this host when this host is one of them (the same Node with the same SQLite)', () => {
  assert.ok(MEASURED.length >= 4 && MEASURED.every((m) => /^\d+\.\d+\.\d+$/.test(m.node) && /^3\.\d+\.\d+$/.test(m.sqlite) && typeof m.whole === 'boolean'), JSON.stringify(MEASURED));
  assert.deepEqual(MEASURED.find((m) => m.node === NODE_FOR_TEXTS), { node: '24.21.0', sqlite: '3.53.4', whole: true }, 'the Node the builders name is measured, and hands the text back whole');
  const probe = nulProbe();
  const same = MEASURED.find((m) => m.node === process.versions.node && m.sqlite === probe.sqlite);
  if (same) assert.equal(probe.ok, same.whole, `Node ${same.node} with SQLite ${same.sqlite}`);
});

test('refuseNode asks the probe: it prints "<command>: <message>", sets the exit code 2 and says so; with a text that comes back whole it does nothing', () => {
  const saved = process.exitCode;
  const printed = [];
  try {
    process.exitCode = undefined;
    assert.equal(refuseNode('build-index', { version: '26.13.1', env: {}, err: (m) => printed.push(m), probe: cut }), true);
    assert.equal(process.exitCode, 2);
    assert.match(printed.join('\n'), /^build-index: this step cannot run on Node 26\.13\.1: .*came back through node:sqlite with length 1, not 3/);
    process.exitCode = undefined;
    printed.length = 0;
    assert.equal(refuseNode('build-index', { version: '26.13.1', env: {}, err: (m) => printed.push(m), probe: whole }), false);
    assert.deepEqual([process.exitCode, printed], [undefined, []]);
    assert.equal(refuseNode('build-index', { version: '22.12.0', env: {}, err: (m) => printed.push(m), probe: unknown }), true);
    assert.equal(process.exitCode, 2);
    assert.match(printed.join('\n'), /^build-index: this step cannot run on Node 22\.12\.0: the probe .* could not be asked of node:sqlite/);
  } finally { process.exitCode = saved; }
});

test('the commands that read the texts ask at their entry, before anything else, and the others do not', () => {
  for (const file of ['build-serving.mjs', 'build-index.mjs', 'exclude-jobs.mjs']) {
    const source = readFileSync(here(`./${file}`), 'utf8');
    assert.ok(source.includes("import { refuseNode } from './node-version.mjs';"), `${file} imports the check`);
    const entry = source.slice(source.lastIndexOf('if (process.argv[1] && realpathSync(process.argv[1])'));
    assert.match(entry, /refuseNode\(/, `${file}: the entry asks`);
    assert.ok(entry.indexOf('refuseNode(') < entry.indexOf('main('), `${file}: it asks before main() runs`);
  }
  // not the server, not the other steps: the server needs no check (it reads the file whole on the Node that runs it), and a command that reads no text is not refused
  for (const file of ['server.mjs', 'service.mjs', 'store.mjs', 'tools.mjs', 'build-aliases.mjs', 'build-company-facts.mjs']) assert.doesNotMatch(readFileSync(here(`./${file}`), 'utf8'), /node-version\.mjs/, file);
  // the server never imports it: it is not one of the files that go into the container of a server
  for (const file of ['server.mjs', 'service.mjs', 'store.mjs', 'tools.mjs', 'removals.mjs', 'exclusions.mjs', 'vectors.mjs']) assert.doesNotMatch(readFileSync(here(`./${file}`), 'utf8'), /from '\.\/node-version\.mjs'/, file);
});

test('the refusal of the fields commands says what goes wrong in their step, and keeps the rest of the wording', () => {
  const problem = nodeProblem('25.6.1', {}, FIELDS_REASON, cut);
  assert.match(problem, /^this step cannot run on Node 25\.6\.1: /);
  assert.match(problem, /NUL character only up to the NUL \(the text of a posting can hold one\)/);
  assert.match(problem, /the checks of the stored answers and the rules would read a shortened text and change the fields of those postings/);
  assert.doesNotMatch(problem, /search index|oracle/, 'not the reason of the index and the oracle');
  assert.match(problem, /The probe SELECT 'a' \|\| char\(0\) \|\| 'b' came back through node:sqlite with length 1, not 3/);
  assert.match(problem, ENDING);
  for (const version of ['22.22.1', '24.21.0', '26.13.1']) assert.equal(nodeProblem(version, {}, FIELDS_REASON, whole), null, version);
  assert.equal(nodeProblem('25.6.1', { [OVERRIDE]: '1' }, FIELDS_REASON, cut), null);
});

// The environment of a user: PATH and nothing else, so that no override is in it
const asUser = { PATH: process.env.PATH, TMPDIR: tmp.dir };
const start = (script, ...args) => spawnSync(process.execPath, [here(`./${script}`), ...args], { encoding: 'utf8', env: asUser, timeout: 60_000 });
const hostProbe = nulProbe();
const refused = hostProbe.ok !== true;
const host = `Node ${process.versions.node}, whose probe ${refused ? 'fails' : 'passes'}: ${JSON.stringify(hostProbe)}`;
// what a refusal on this host says it saw: the length that came back, or why the probe could not be made
const saw = /The probe SELECT 'a' \|\| char\(0\) \|\| 'b' came back through node:sqlite with length \d+, not 3 \(SQLite [\d.]+\)\.|the probe SELECT 'a' \|\| char\(0\) \|\| 'b' could not be asked of node:sqlite/;

test(`started as a command, build-serving.mjs and build-index.mjs ${refused ? 'refuse' : 'run'} on this host (${host})`, () => {
  for (const script of ['build-serving.mjs', 'build-index.mjs']) {
    const run = start(script, '--help');
    if (refused) {
      assert.equal(run.status, 2, `${script}: ${run.stdout}${run.stderr}`);
      assert.match(run.stderr, new RegExp(`^${script.replace('.mjs', '')}: this step cannot run on Node ${process.versions.node.replaceAll('.', '\\.')}: `), script);
      assert.match(run.stderr, saw, `${script}: the refusal shows what was measured`);
      assert.match(run.stderr, /Run it with Node 24\.21\.0/, script);
      assert.equal(run.stdout, '', `${script}: it printed no usage: it did not start`);
    } else {
      assert.equal(run.status, 0, `${script}: ${run.stderr}`);
      assert.match(run.stdout, /usage:/, script);
    }
  }
});

test(`exclude-jobs.mjs ${refused ? 'refuses --screen, with and without --dry-run, and writes nothing; it still lists, excludes by host and takes back, which read no text' : 'runs --screen'} on this host (${host})`, { skip }, async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'screen'), { withVectors: false });
  const before = readFileSync(path);
  for (const extra of [[], ['--dry-run']]) {
    const run = start('exclude-jobs.mjs', '--db', path, '--screen', ...extra);
    if (refused) {
      assert.equal(run.status, 2, `${extra.join(' ')}: ${run.stdout}${run.stderr}`);
      assert.match(run.stderr, new RegExp(`^exclude-jobs: this step cannot run on Node ${process.versions.node.replaceAll('.', '\\.')}: `));
      assert.match(run.stderr, saw);
      assert.match(run.stderr, /Run it with Node 24\.21\.0/);
    } else {
      assert.equal(run.status, 0, run.stderr);
    }
  }
  if (refused) assert.deepEqual(readFileSync(path), before, 'not a byte');
  // the other modes are no step that reads a text
  const listed = start('exclude-jobs.mjs', '--db', path, '--list');
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /job_exclusions: no table, nothing is excluded/);
  const help = start('exclude-jobs.mjs', '--help');
  assert.equal(help.status, 0, help.stderr);
  assert.deepEqual(readdirSync(tmp.dir).filter((name) => /\.lock$/.test(name)), [], 'no lock left behind');
});

test('the override that the tests use lets a command run on a host that refuses it, and the command says nothing of it', { skip }, () => {
  const run = spawnSync(process.execPath, [here('./build-serving.mjs'), '--help'], { encoding: 'utf8', env: { ...asUser, [OVERRIDE]: '1' }, timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /usage: node mcp\/build-serving\.mjs/);
  assert.doesNotMatch(run.stdout + run.stderr, new RegExp(OVERRIDE), 'the usage does not advertise it');
  assert.ok(!existsSync(join(tmp.dir, 'jobcontext-serving.sqlite')));
});
