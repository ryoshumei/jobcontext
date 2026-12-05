// Run: node --test scripts/scan.test.mjs
// The leak scan (scan.mjs) keeps this repository free of what must stay private. Written here are only generic shapes: e-mail addresses, ids of private notes, machine paths,
// key-looking strings, corporate numbers, URL hosts and IP addresses, pointers to files that are not here, and the product domain outside the documents. What belongs to the operator
// alone (ids and names of a deployment, real company and person names) is never written here: it is read from files outside the repository. The scanner is tested on planted leaks,
// built from pieces so that this file holds none of them itself (paths and file names too: a pointer written whole would point at a file that is not here), and on made-up tokens and
// names; the last test scans this file and the scanner.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NAMED_HOSTS, PUBLIC_KINDS, SHARED_HOSTS, loadNames, loadTokens, scanText, scanTree } from './scan.mjs';

const kinds = (path, text, options) => [...new Set(scanText(path, text, options).map((p) => p.kind))]; // a line may hold several findings of one kind
// pieces of paths: the operator's folder, the documents' folder, a path from its parts, a .md file from its name
const BETA = 'be' + 'ta', DOCS = 'do' + 'cs';
const at = (...parts) => parts.join('/');
const md = (name) => `${name}.md`;
const NOTE = md('x'); // a file whose path plays no part in the test

test('an e-mail address is a leak, unless its domain is reserved for examples; a package version is not an address', () => {
  const real = ['hiring', '@', 'some-company', '.co.jp'].join('');
  assert.deepEqual(kinds(NOTE, `write to ${real}`), ['e-mail address']);
  for (const fake of ['taro@example.com', 'a@b.example', 'x@sub.example.org', 'who@host.test', 'q@mail.invalid', 'me@example.net', 'node@24.21.0', '@modelcontextprotocol/server@2.3.1']) {
    assert.deepEqual(kinds(NOTE, fake), [], fake);
  }
  assert.deepEqual(kinds(NOTE, ['a@example.com', real].join(' ')), ['e-mail address'], 'one real one among fake ones');
});

test('ids of private notes are leaks: a decision (D and three digits), a risk (R and two), a question (Q and three); the same letters inside a longer token are not', () => {
  assert.deepEqual(kinds('x.mjs', `// see ${'D' + '000'}`), ['decision id']);
  assert.deepEqual(kinds('x.mjs', `(${'D' + '999'}, ${'D' + '998'})`), ['decision id']);
  assert.deepEqual(kinds('x.mjs', `// the risk ${'R' + '12'} of the plan`), ['risk id']);
  assert.deepEqual(kinds('x.mjs', `// asked as ${'Q' + '001'}`), ['question id']);
  for (const fine of ['ID999', 'D99', 'D9999', 'AD999X', 'dd999', 'R1', 'R123', 'BR12', 'Q12', 'Q1234', 'sha-R12x']) assert.deepEqual(kinds('x.mjs', fine), [], fine);
});

test('machine paths are leaks: a home folder, macOS temporary and library folders, a Homebrew install', () => {
  assert.deepEqual(kinds(NOTE, `cd ${'/Us' + 'ers'}/someone/project`), ['machine path']);
  assert.deepEqual(kinds(NOTE, `${'/ho' + 'me'}/someone/project`), ['machine path']);
  assert.deepEqual(kinds(NOTE, `${'/pri' + 'vate'}/tmp/agent-1/scratch`), ['machine path']);
  assert.deepEqual(kinds(NOTE, `${'/va' + 'r'}/folders/xy/T/run`), ['machine path']);
  assert.deepEqual(kinds(NOTE, `${'~/Lib' + 'rary'}/Mobile Documents/notes`), ['machine path']);
  assert.deepEqual(kinds(NOTE, `const python = '${'/opt/home' + 'brew'}/bin/python3.12';`), ['machine path'], 'a Homebrew install on this machine');
  for (const fine of ['/tmp/x', 'node_modules/x', '/usr/bin/env node', 'home/page', '/opt/app/server.mjs']) assert.deepEqual(kinds(NOTE, fine), [], fine);
});

test('key-looking strings are leaks', () => {
  assert.deepEqual(kinds('x.mjs', `key=${'AI' + 'za'}SyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE0`), ['key-looking string']);
  assert.deepEqual(kinds('x.mjs', `token ${'ya' + '29'}.A0-fake`), ['key-looking string']);
  assert.deepEqual(kinds('x.mjs', `${'-----BEGIN ' + 'PRIVATE KEY-----'}`), ['key-looking string']);
  assert.deepEqual(kinds('x.mjs', `${'gh' + 'p_'}${'a'.repeat(36)}`), ['key-looking string']);
  assert.deepEqual(kinds('x.mjs', `${'e' + 'yJ'}${'a'.repeat(20)}.${'b'.repeat(20)}.${'c'.repeat(20)}`), ['key-looking string']);
});

test('a corporate number is a leak: 13 digits whose first is the check digit of the other twelve (real ones always are; a made-up one starting with 0 never is)', () => {
  const valid = '8' + '000000000001'; // 9 - (1 mod 9): the check digit fits
  assert.deepEqual(scanText('x.mjs', `company: '${valid}'`).map((p) => [p.kind, p.match]), [['corporate number', valid]]);
  assert.deepEqual(kinds(NOTE, `法人番号${valid}の会社`), ['corporate number'], 'in Japanese text');
  assert.deepEqual(kinds(NOTE, `${'８'}${'０'.repeat(11)}${'１'}`), ['corporate number'], 'in full-width digits');
  assert.deepEqual(kinds(NOTE, `T${valid}`), ['corporate number'], 'in an invoice registration number');
  for (const fine of ['1' + '234567890123', '0999' + '000000011', '80' + '000000000012', '8' + '00000000001', `0.${valid}`, `sha ab${valid}cdef0123456789abcdef`]) {
    assert.deepEqual(kinds('x.mjs', fine), [], fine);
  }
  assert.deepEqual(kinds(NOTE, `the agency's own number, ${'7' + '000012050002'}`), [], 'on the allowlist: the number of the National Tax Agency, which explains the check digit');
});

// URLs are built from pieces too: a whole one would be found in this file by the scan itself
const url = (host, path = '/') => `${'https'}://${host}${path}`;

test('a URL host is a leak (it may be a company\'s), unless it is reserved for examples, local, or a host of the infrastructure or of a recruiting platform', () => {
  assert.deepEqual(scanText('x.mjs', `fetch('${url('www.zz-quux-corp.co.jp', '/recruit/')}')`).map((p) => [p.kind, p.match]), [['URL host', 'www.zz-quux-corp.co.jp']]);
  assert.deepEqual(kinds('x.mjs', url('zz-quux-corp.com:8443', '/x?a=1')), ['URL host'], 'with a port');
  assert.deepEqual(kinds('x.mjs', url(['user:secret', 'zz-quux-corp.com'].join('@'))), ['URL host'], 'with user info');
  assert.deepEqual(kinds('x.mjs', url(['svc-zz', 'a', 'run', 'app'].join('.'), '/mcp')), ['URL host'], 'a service of a deployment is its operator\'s own');
  const fine = [
    url('example.com', '/x'), url('jobs.example.org'), url('www.acme.example'), url('shop.test'), 'http://localhost:8080/', 'http://127.0.0.1:3000/mcp', 'http://[::1]:8080/', 'http://0.0.0.0:8080',
    'http://192.168.0.1/', url('oauth2.googleapis.com', '/token'), 'http://metadata.google.internal/computeMetadata/v1/', url('info.gbiz.go.jp', '/hojin/ichiran'), url('registry.npmjs.org', '/zod'),
    url('schema.org', '/JobPosting'), url('github.com', '/modelcontextprotocol/typescript-sdk'), url('hrmos.co', '/pages/zz-fictional/jobs/1'),
    url('zz-fictional.wd5.myworkdayjobs.com', '/en-US/careers'), url('boards.greenhouse.io', '/zz-fictional/jobs/1'), url('zz-fictional.snar.jp'),
  ];
  for (const text of fine) assert.deepEqual(kinds('x.mjs', text), [], text);
});

test('a URL host written with placeholders is fine when what is left is reserved, infrastructure, a platform or only a public suffix; a real domain beside a placeholder is not', () => {
  for (const text of [url('${host}', '/x'), url('<tenant>.hrmos.co'), url('COMPANY.co.jp'), url('REGION-aiplatform.googleapis.com', '/v1'), url('api.${region}.example.com'), url('{tenant}.snar.jp')]) {
    assert.deepEqual(kinds('x.mjs', text), [], text);
  }
  assert.deepEqual(scanText('x.mjs', url('<tenant>.zz-quux-corp.co.jp')).map((p) => [p.kind, p.match]), [['URL host', '<tenant>.zz-quux-corp.co.jp']]);
  assert.deepEqual(kinds('x.mjs', `http://${'93.184'}.216.34/`), ['URL host'], 'a public IP address');
});

test('a URL may name a domain that many companies share and none owns (SHARED_HOSTS: a company\'s page on a recruiting service, a social network ...), any page of it and any host under it; a longer label is another domain, and an address there is still found', () => {
  for (const domain of SHARED_HOSTS) {
    assert.deepEqual(kinds('x.mjs', url(domain, '/companies/zz-quux')), [], domain);
    assert.deepEqual(kinds('x.mjs', url(`zz-quux.${domain}`)), [], `a host under ${domain}`);
    assert.deepEqual(kinds('x.mjs', url(`zz-quux${domain}`)), ['URL host'], `a longer label than ${domain}`);
  }
  assert.deepEqual(kinds(NOTE, ['someone', '@', SHARED_HOSTS[0]].join('')), ['e-mail address'], 'an address names a person, wherever it is');
});

test('two hosts of a test of the regional rules are admitted by name (NAMED_HOSTS), and nothing beside them: another label under the same suffix, or a host under one of them, is a finding', () => {
  assert.equal(NAMED_HOSTS.length, 2);
  for (const host of NAMED_HOSTS) {
    assert.deepEqual(kinds('x.mjs', url(host)), [], host);
    assert.deepEqual(kinds('x.mjs', url(host.replace(/^www\.[^.]+/, 'www.zz-quux'))), ['URL host'], `another label beside ${host}`);
    assert.deepEqual(kinds('x.mjs', url(`jobs.${host}`)), ['URL host'], `a host under ${host}`);
  }
});

test('an IPv4 address is a leak unless it is unspecified, private, loopback, link-local or for documentation; version numbers and an address in a URL are not counted here', () => {
  const ip = `${'93.184'}.216.34`;
  assert.deepEqual(scanText('x.mjs', `const peer = '${ip}';`).map((p) => [p.kind, p.match]), [['IPv4 address', ip]]);
  for (const fine of ['0.0.0.0', '127.0.0.1', '10.1.2.3', '172.20.0.5', '192.168.1.10', '169.254.169.254', '192.0.2.10', '198.51.100.1', '203.0.113.7', 'section 5.3.1.2',
    'node 24.21.0', '1.2.3.4.5', '999.1.1.1', `http://${ip}/`]) {
    assert.ok(!kinds('x.mjs', fine).includes('IPv4 address'), fine);
  }
});

const PRODUCT = ['jobcontext', 'app'].join('.'); // the product's own domain, never written whole in this file

test('the product domain may be named only in the documents (a README, CONTRIBUTING, SECURITY, the docs folder); in code, tests or data it is a leak, as a host of a URL or on its own', () => {
  assert.deepEqual(scanText('mcp/tools.mjs', `connect to ${url(`beta.${PRODUCT}`, '/mcp')}`).map((p) => [p.kind, p.match]), [['product domain outside the documents', `beta.${PRODUCT}`]]);
  assert.deepEqual(kinds('mcp/x.test.mjs', `// served at ${PRODUCT.toUpperCase()}`), ['product domain outside the documents']);
  for (const doc of [md('README'), md('README.ja'), md('CONTRIBUTING'), md('SECURITY'), at(DOCS, md('deploy-cloud-run')), at('sample', md('README'))]) {
    assert.deepEqual(kinds(doc, `try ${url(`beta.${PRODUCT}`, '/mcp')} or ${PRODUCT}`), [], doc);
  }
  for (const fine of ['jobcontext', 'jobContext', `my${PRODUCT}`, `${PRODUCT}le.com`]) assert.deepEqual(kinds('mcp/x.mjs', fine), [], fine);
});

// ---- the operator's own lists: made up here; the real ones are files outside the repository ---------------------------------------------------------------------------------------------
const NAMES = { 'real company name': ['Quuxcorp', 'quux-recruit', '架空商事'], 'real person name': ['架空 太郎', '架空太郎'] };
const TOKENS = [
  { kind: 'fake project id', pattern: 'fake-project-0000' },
  { kind: 'fake service name', pattern: '\\bfake-svc\\b|fake-svc-beta' },
  { kind: 'fake wording', pattern: 'sample secret phrase|\\bQuuxphase [1-4]\\b', flags: 'gi' },
];
const MASK = '[masked]';

test('tokens of the operator (ids, service names, private wording) are looked for only when a list is given, with their own kind and flags; a finding never shows the token', () => {
  const found = (text) => kinds(NOTE, text, { tokens: TOKENS });
  assert.deepEqual(found('project fake-project-0000 here'), ['fake project id']);
  assert.deepEqual(found('service fake-svc and fake-svc-beta'), ['fake service name']);
  assert.deepEqual(found('a Sample Secret Phrase in capitals'), ['fake wording'], 'flags: i');
  assert.deepEqual(found('in QUUXPHASE 3 of it'), ['fake wording']);
  assert.deepEqual(found('fake-svcs is another word'), [], 'a pattern with \\b stands alone');
  assert.deepEqual(kinds(NOTE, 'project fake-project-0000 here'), [], 'no list: no token check');
  assert.deepEqual(scanText(NOTE, 'one\nproject fake-project-0000', { tokens: TOKENS }), [{ path: NOTE, line: 2, column: 9, end: 25, kind: 'fake project id', match: MASK }]);
});

test('a real company or person name is looked for whatever its width or case, in the text and in the path, when a list is given; a finding never shows the name', () => {
  const found = (path, text) => kinds(path, text, { names: NAMES });
  assert.deepEqual(found(NOTE, 'a posting of Quuxcorp says'), ['real company name']);
  assert.deepEqual(found(NOTE, 'ＱＵＵＸＣＯＲＰ'), ['real company name'], 'full-width letters');
  assert.deepEqual(found(NOTE, 'see quux-recruit.example/jobs'), ['real company name']);
  assert.deepEqual(found(NOTE, '株式会社架空商事の求人'), ['real company name']);
  assert.deepEqual(found(NOTE, '代表取締役 架空　太郎'), ['real person name'], 'a full-width space folds to a space');
  assert.deepEqual(found(NOTE, 'Quuxcorporation is another word'), [], 'a name in Latin letters must stand alone as a word');
  assert.deepEqual(found(NOTE, 'nothing of the kind'), []);
  assert.deepEqual(kinds(NOTE, 'a posting of Quuxcorp says'), [], 'no list: no name check');
  assert.deepEqual(scanText(NOTE, 'a\nthe Quuxcorp page', { names: NAMES }), [{ path: NOTE, line: 2, column: 5, end: 12, kind: 'real company name', match: MASK }]);
  assert.deepEqual(scanText(at(DOCS, md('Quuxcorp')), 'nothing', { names: NAMES }), [{ path: at(DOCS, MASK), line: null, column: null, kind: 'real company name', match: MASK }], 'in the name of a file');
  const names = ['Quuxcorp']; // a plain list is a list of company names
  assert.deepEqual(kinds(NOTE, 'Quuxcorp', { names }), ['real company name']);
});

test('a finding of a private name or token says where it is in the line, from its first column to its last, in the line as written (folding may change the length of what is before it)', () => {
  const span = (text, options) => scanText(NOTE, text, options).map((p) => [p.kind, p.column, p.end, p.match]);
  assert.deepEqual(span('x = "QUUXCORP";', { names: NAMES }), [['real company name', 6, 13, MASK]]);
  assert.deepEqual(span('㈱Quuxcorp', { names: NAMES }), [['real company name', 2, 9, MASK]], 'one character that folds to three before it');
  assert.deepEqual(span('ｶﾞｲﾄﾞ 架空商事の案内', { names: NAMES }), [['real company name', 7, 10, MASK]], 'half-width katakana and their marks fold to fewer characters');
  assert.deepEqual(span('ＱＵＵＸＣＯＲＰ', { names: NAMES }), [['real company name', 1, 8, MASK]], 'full-width letters, one column each');
  assert.deepEqual(span('a fake-svc-beta b', { tokens: TOKENS }), [['fake service name', 3, 10, MASK]], 'the first of the alternatives of the pattern that matches');
  assert.deepEqual(scanText(NOTE, `// ${'D' + '123'}`).map((p) => 'end' in p), [false], 'a finding of a generic check shows what it found and needs no span');
});

test('a finding of a generic check that holds a private name or token shows it masked, and so does the path of every finding in a file named after one', () => {
  const options = { names: NAMES, tokens: TOKENS };
  const hits = scanText('mcp/x.mjs', `fetch('${url('www.quuxcorp.co.jp', '/jobs')}'); // ${'fake-svc'}@zz-quux-host.com`, options);
  assert.deepEqual(hits.map((p) => [p.kind, p.match]).sort(), [['URL host', MASK], ['e-mail address', MASK], ['fake service name', MASK], ['real company name', MASK]].sort());
  const inPath = scanText('mcp/quux-recruit.test.mjs', `// ${'D' + '123'}`, options);
  assert.deepEqual(inPath.map((p) => [p.path, p.kind]), [[`mcp/${MASK}`, 'decision id'], [`mcp/${MASK}`, 'real company name']]);
});

test('a finding says where it is: the line and the column of its first character, and what was found', () => {
  const [hit] = scanText('mcp/x.mjs', `one\n  two ${'D' + '123'}`);
  assert.deepEqual(hit, { path: 'mcp/x.mjs', line: 2, column: 7, kind: 'decision id', match: 'D' + '123' });
});

// ---- the tree -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
const roots = [];
after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const tree = (files, links = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'scan-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  for (const [path, target] of Object.entries(links)) symlinkSync(target, join(root, path));
  return root;
};
// the layout of the public repository: the files at the top, the server and its builders, the folders they import, the sample, the documents, the tools of the repository. The
// names of files are made up (zz-fixture) where they need not be real: the export reads a path written in a string as a file that the string names, and a real file that the export
// does not take would be a seam of this file

const GOOD = {
  [md('README')]: '# jobContext', [md('README.ja')]: '# jobContext', [md('CONTRIBUTING')]: 'c', [md('SECURITY')]: 's', LICENSE: 'Apache-2.0', 'LICENSE-CC-BY-4.0': 'CC BY 4.0', NOTICE: 'n',
  'package.json': '{}', '.gitignore': 'node_modules/\n', '.github/workflows/ci.yml': 'on: push', [at('.github', md('pull_request_template'))]: '- [ ]',
  'mcp/server.mjs': '// s', 'mcp/server.test.mjs': '// t', 'mcp/package.json': '{}', 'mcp/package-lock.json': '{}', 'vectors/zz-fixture.mjs': '// f', 'fields/zz-fixture.mjs': '// v', 'jobs/zz-fixture.mjs': '// q',
  [at('sample', md('README'))]: '# sample', 'sample/zz-fixture.mjs': '// g', 'sample/zz-fixture.json': '[]', 'sample/fragments/zz-fixture.json': '[]', 'sample/data/zz-fixture.jsonl': '{}\n',
  [at(DOCS, md('serving-file'))]: '# s', 'scripts/scan.mjs': '// x', 'scripts/scan.test.mjs': '// t',
};
// the lists are off unless a test asks for them
const scan = (files, links, options = {}) => scanTree(tree(files, links), { names: null, tokens: null, ...options });

test('scanTree: a tree of the layout\'s files with clean text has no problem; .git, node_modules and .DS_Store are not looked at', () => {
  const { files, problems, layoutChecked } = scan({ ...GOOD, '.DS_Store': 'x', 'mcp/node_modules/dep/index.js': `${'D' + '000'}`, '.git/config': ['x', '@', 'y.com'].join('') });
  assert.deepEqual(problems, []);
  assert.deepEqual(files.sort(), Object.keys(GOOD).sort());
  assert.equal(layoutChecked, true);
});

test('scanTree: a file that is not in the layout is a problem, however clean it is: a data file or a dump, another folder or type, a second level of folders, a secret file, a file of the top or of .github that this repository does not have (no container, no lock file at the top: the top has no dependencies; one workflow, one template)', () => {
  const extra = ['data.jsonl', 'mcp/postings.csv', 'mcp/db.sqlite', 'mcp/data/postings.jsonl', 'mcp/perf/zz-fixture.mjs', at('notes', md('todo')), 'mcp/secret.json', 'mcp/.env', '.env', 'image.png',
    at(DOCS, 'plan.txt'), at(DOCS, 'sub', NOTE), 'sample/data/postings.csv', 'sample/notes.txt', 'scripts/run.sh', at('vectors', md('README')), '.github/token.txt', md('README.zh'),
    'Docker' + 'file', '.docker' + 'ignore', 'package-lock.json', 'jobcontext.sqlite', '.github/workflows/release.yml', '.github/dependabot.yml', at('.github', 'ISSUE_TEMPLATE', md('bug')), at('.github', md('zz-fixture'))];
  for (const path of extra) {
    const { problems } = scan({ ...GOOD, [path]: 'x' });
    assert.deepEqual(problems.map((p) => [p.path, p.kind]), [[path, 'file not in the layout']], path);
  }
});

test('scanTree: what the .gitignore of this repository ignores is not looked at, so that a newcomer who has installed the packages and built the sample gets no false alarm: node_modules at any depth, and sample/out/ at the top, where npm run sample writes its database; a stray file anywhere else is still found', () => {
  const built = { 'sample/out/zz-fixture.sqlite': 'SQLite format 3', 'sample/out/zz-fixture.sqlite-wal': 'x', 'mcp/node_modules/dep/index.js': `// ${'D' + '000'}` };
  const clean = scan({ ...GOOD, ...built });
  assert.deepEqual(clean.problems, []);
  assert.deepEqual(clean.files.sort(), Object.keys(GOOD).sort(), 'not listed either');
  for (const stray of ['sample/zz-fixture.sqlite', 'out/zz-fixture.sqlite', 'mcp/out/zz-fixture.sqlite', 'sample/output/zz-fixture.sqlite', 'sample/data/out/zz-fixture.sqlite', 'fields/sample/out/zz-fixture.sqlite']) {
    assert.deepEqual(scan({ ...GOOD, ...built, [stray]: 'x' }).problems.map((p) => [p.path, p.kind]), [[stray, 'file not in the layout']], stray);
  }
  // only the folder: a file of that name, or a link in its place, is no database that the build wrote
  assert.deepEqual(scan({ ...GOOD, 'sample/out': 'x' }).problems.map((p) => [p.path, p.kind]), [['sample/out', 'file not in the layout']]);
  assert.deepEqual(scan(GOOD, { 'sample/out': tmpdir() }).problems.map((p) => [p.path, p.kind]), [['sample/out', 'symbolic link']]);
});

test('scanTree: a file too large for its place and a symbolic link are problems; a leak inside an allowed file is reported with its path', () => {
  assert.deepEqual(scan({ ...GOOD, 'mcp/big.mjs': `// ${'x'.repeat(300_000)}` }).problems.map((p) => [p.path, p.kind]), [['mcp/big.mjs', 'file larger than its limit']]);
  assert.deepEqual(scan({ ...GOOD, 'sample/data/zz-fixture.jsonl': `${'{}\n'.repeat(150_000)}` }).problems, [], 'the sample data may be larger');
  assert.deepEqual(scan(GOOD, { 'mcp/link.mjs': join(tmpdir(), 'elsewhere.mjs') }).problems.map((p) => [p.path, p.kind]), [['mcp/link.mjs', 'symbolic link']]);
  const { problems } = scan({ ...GOOD, 'mcp/server.mjs': `// ${'D' + '000'}\nexport {};` });
  assert.deepEqual(problems.map((p) => [p.path, p.kind, p.line]), [['mcp/server.mjs', 'decision id', 1]]);
});

test('scanTree: a pointer into the operator\'s folder or the documents\' that is not in the tree dangles, and so does a .md file that is neither beside the file nor at the top', () => {
  const stage = at(BETA, 'mcp', 'zz-operator-tool.mjs'), notes = `${at(DOCS, 'decisions')}/`, out = `${at(BETA, 'out')}/`;
  const text = `// see ${stage}, ${notes} and ${md('DEPLOY')};\n// also ${md('README')}, ../${md('README')}, ${at(DOCS, md('serving-file'))}, [the rules](${md('CONTRIBUTING')}#tests) and ${out}<tag>/.\n`;
  const { problems } = scan({ ...GOOD, 'mcp/server.mjs': text });
  assert.deepEqual(problems.map((p) => [p.kind, p.match, p.line]), [['dangling path', stage, 1], ['dangling path', notes, 1], ['dangling path', out, 2], ['missing .md target', md('DEPLOY'), 1]]);
});

test('scanTree with a list of files: only those are read, they are the tree that pointers must reach, and the layout is not asked for (a tree of the private repository)', () => {
  const a = at(BETA, 'mcp', 'a.mjs'), b = at(BETA, 'mcp', 'b.mjs'), readme = at(BETA, 'mcp', md('README')), output = at(BETA, 'out', 'x.json'), gone = at(BETA, 'gone.mjs');
  const root = tree({ [a]: `// ${a} needs ${b} and ${output}; see ./${md('README')}\n`, [readme]: '# r', [b]: `// ${'D' + '000'}`, [output]: '{}' });
  const result = scanTree(root, { names: null, tokens: null, files: [a, readme, gone] });
  assert.deepEqual(result.files, [a, readme, gone]);
  assert.equal(result.layoutChecked, false);
  assert.deepEqual(result.problems.map((p) => [p.path, p.kind, p.match ?? null]), [[a, 'dangling path', b], [a, 'dangling path', output], [gone, 'listed file not found', null]]);
});

test('scanTree: names and tokens are looked for (in the files and their paths) when lists are given, and the result says which checks ran', () => {
  const files = { ...GOOD, 'mcp/server.mjs': '// the Quuxcorp page\nexport const a = 1; // fake-project-0000', 'mcp/quux-recruit.test.mjs': '// t' };
  const checked = scan(files, {}, { names: NAMES, tokens: TOKENS });
  assert.deepEqual(checked.problems.map((p) => [p.path, p.kind, p.line]), [[`mcp/${MASK}`, 'real company name', null], ['mcp/server.mjs', 'fake project id', 2], ['mcp/server.mjs', 'real company name', 1]]);
  assert.deepEqual([checked.namesChecked, checked.tokensChecked], [true, true]);
  const skipped = scan(files);
  assert.deepEqual(skipped.problems, []);
  assert.deepEqual([skipped.namesChecked, skipped.tokensChecked], [false, false]);
  const empty = scan(files, {}, { names: [], tokens: [] });
  assert.deepEqual([empty.namesChecked, empty.tokensChecked], [true, true], 'an empty list is a list');
});

test('scanTree: a problem of the tree (out of the layout, a link, too large) in a file named after a company shows its path masked', () => {
  const { problems } = scan({ ...GOOD, 'mcp/Quuxcorp.csv': 'x' }, {}, { names: NAMES, tokens: null });
  assert.deepEqual(problems.map((p) => [p.path, p.kind]), [[`mcp/${MASK}`, 'file not in the layout']]);
});

// ---- where the lists come from: files outside the repository, named by --names and --tokens (or JC_SCAN_NAMES and JC_SCAN_TOKENS), and from nowhere else ----------------------------------
const listFile = (content) => { const file = join(tree({}), 'list.json'); writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content)); return file; };

test('loadNames: no file means no list; otherwise a JSON array of names (company names) or an object of kinds, each with its array of names', () => {
  assert.equal(loadNames(''), null);
  assert.equal(loadNames(undefined), null);
  assert.deepEqual(loadNames(listFile(NAMES)), NAMES);
  assert.deepEqual(loadNames(listFile(['Quuxcorp'])), ['Quuxcorp']);
  assert.deepEqual(loadNames(listFile([])), []);
});

test('loadNames and loadTokens: a file that cannot be used is an error that names where it came from, never a silent skip', () => {
  const missing = join(tree({}), 'missing.json');
  for (const file of [missing, listFile('not json'), listFile({ names: 'x' }), listFile([1, 2]), listFile(['fine', '']), listFile([['nested']]), listFile({ '': ['x'] })]) {
    assert.throws(() => loadNames(file, '--names'), /--names/, file);
  }
  const bad = [missing, listFile('not json'), listFile({ kind: 'k', pattern: 'p' }), listFile(['text']), listFile([{ pattern: 'p' }]), listFile([{ kind: 'k' }]), listFile([{ kind: 'k', pattern: '' }]),
    listFile([{ kind: 'k', pattern: '(' }]), listFile([{ kind: 'k', pattern: 'p', flags: 'zz' }]), listFile([{ kind: 'k', pattern: 'p', flags: 3 }])];
  for (const file of bad) assert.throws(() => loadTokens(file, 'JC_SCAN_TOKENS'), /JC_SCAN_TOKENS/, file);
  assert.equal(loadTokens(''), null);
  assert.deepEqual(loadTokens(listFile(TOKENS)), TOKENS);
});

// ---- the command line -------------------------------------------------------------------------------------------------------------------------------------------------------------------
const scanPath = fileURLToPath(new URL('./scan.mjs', import.meta.url));
const run = (args, env = {}) => spawnSync(process.execPath, [scanPath, ...args], { encoding: 'utf8', env: { ...process.env, JC_SCAN_NAMES: '', JC_SCAN_TOKENS: '', ...env } });
const skips = (r, what) => r.stderr.split('\n').filter((line) => line.includes(`no list of ${what}`)).length;
const DIRTY = { ...GOOD, 'mcp/server.mjs': `// Quuxcorp fake-project-0000 ${'D' + '000'}\nexport const a = 1;`, 'mcp/Quuxcorp.csv': 'x' };

test('the command line: a list that is not given is skipped with one line and every other check runs; a finding is printed with where it is', () => {
  const clean = run([tree(GOOD)]);
  assert.deepEqual([clean.status, clean.stdout.includes(`scan: clean (${Object.keys(GOOD).length} files)`), skips(clean, 'real names'), skips(clean, 'the operator')], [0, true, 1, 1]);
  const dirty = run([tree(DIRTY)]);
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /mcp\/server\.mjs:1:31: decision id \(D0{3}\)/);
  assert.match(dirty.stderr, /mcp\/Quuxcorp\.csv: file not in the layout/, 'no list given: nothing is private to the scan');
});

test('the command line: with the lists (from the options or the environment) names and tokens are looked for, and no finding, path or count shows one of them', () => {
  const names = listFile(NAMES), tokens = listFile(TOKENS);
  for (const r of [run([tree(DIRTY), '--names', names, '--tokens', tokens]), run([tree(DIRTY)], { JC_SCAN_NAMES: names, JC_SCAN_TOKENS: tokens })]) {
    assert.equal(r.status, 1);
    assert.deepEqual([skips(r, 'real names'), skips(r, 'the operator')], [0, 0]);
    for (const finding of [`mcp/server.mjs:1:31: decision id (${'D' + '000'})`, `mcp/server.mjs:1:4-11: real company name (${MASK})`, `mcp/server.mjs:1:13-29: fake project id (${MASK})`, `mcp/${MASK}: file not in the layout`]) {
      assert.ok(r.stderr.includes(finding), finding);
    }
    assert.doesNotMatch(r.stdout + r.stderr, /quuxcorp|fake-project-0000/i);
  }
  const summary = run([tree(DIRTY), '--names', names, '--tokens', tokens, '--summary']);
  assert.equal(summary.status, 1);
  for (const line of ['decision id: 1 in 1 file', 'real company name: 1 in 1 file', 'fake project id: 1 in 1 file', 'file not in the layout: 1 in 1 file']) assert.ok(summary.stderr.includes(line), line);
  assert.doesNotMatch(summary.stderr, /mcp\/server\.mjs/, 'counts only');
  assert.doesNotMatch(summary.stdout + summary.stderr, /quuxcorp|fake-project-0000/i);
});

test('the command line: --files scans the files of a list (paths under the folder, one a line) and says the layout was not asked for; an unusable list stops it with exit code 2', () => {
  const root = tree({ [at(BETA, 'mcp', 'a.mjs')]: `// ${'D' + '000'}`, [at(BETA, 'mcp', 'b.mjs')]: `// ${'D' + '001'}` });
  const list = join(root, 'list.txt');
  writeFileSync(list, `# the files of a set\n${at(BETA, 'mcp', 'a.mjs')}\n\n`);
  const r = run([root, '--files', list]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /a list of 1 file: the layout was not asked for/);
  assert.match(r.stderr, /beta\/mcp\/a\.mjs:1:4: decision id/);
  assert.doesNotMatch(r.stderr, /b\.mjs/);
  for (const args of [['--names', join(root, 'missing.json')], ['--tokens', join(root, 'missing.json')], ['--files', join(root, 'missing.txt')], ['--colour']]) {
    const bad = run([root, ...args]);
    assert.equal(bad.status, 2, args.join(' '));
    assert.match(bad.stderr, new RegExp(args[0]), args.join(' '));
  }
});

test('the command line: several token files (--tokens again, or the paths in JC_SCAN_TOKENS joined as in PATH) are one list', () => {
  const first = listFile([TOKENS[0]]), second = listFile([TOKENS[1]]);
  const files = { ...GOOD, 'mcp/server.mjs': '// fake-project-0000 and fake-svc\nexport {};' };
  for (const r of [run([tree(files), '--tokens', first, '--tokens', second]), run([tree(files)], { JC_SCAN_TOKENS: [first, second].join(delimiter) })]) {
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(`mcp/server.mjs:1:4-20: fake project id (${MASK})`) && r.stderr.includes(`mcp/server.mjs:1:26-33: fake service name (${MASK})`), r.stderr);
  }
  const clean = run([tree(GOOD), '--tokens', first, '--tokens', second]);
  assert.ok(clean.stdout.includes(`scan: clean (${Object.keys(GOOD).length} files, 2 tokens)`), clean.stdout);
});

test('scanTree with a list of files: a file gets the size limit of the place in the layout its path ends with (the sample data may be larger than code), else that of code', () => {
  const data = at(BETA, 'sample', 'data', 'zz-fixture.jsonl'), code = at(BETA, 'mcp', 'big.mjs');
  const root = tree({ [data]: '{}\n'.repeat(150_000), [code]: `// ${'x'.repeat(300_000)}` });
  const { problems } = scanTree(root, { files: [data, code] });
  assert.deepEqual(problems.map((p) => [p.path, p.kind]), [[code, 'file larger than its limit']]);
});

test('the scanner and this file hold nothing that the public scan would find: no id, address, key, number, host, domain or pointer, every one of them built from pieces', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  // the public tree as these two files see it: the documents at the top, and the folders of the layout
  const top = new Set([md('README'), md('README.ja'), md('CONTRIBUTING'), md('SECURITY'), 'scripts/scan.mjs', 'scripts/scan.test.mjs']);
  const publicTree = { has: (path) => top.has(path), hasFolder: (folder) => [DOCS, 'scripts', 'mcp', 'sample'].includes(folder) };
  for (const file of ['scan.mjs', 'scan.test.mjs']) assert.deepEqual(scanText(`scripts/${file}`, readFileSync(join(here, file), 'utf8'), { tree: publicTree }), [], file);
});

test('PUBLIC_KINDS names the kinds of the scan\'s own checks, and no kind of a private list is one of them', () => {
  const pub = scan({ ...DIRTY, 'mcp/zz-fixture.mjs': `// ${'D' + '001'} ${'R' + '12'} ${at(BETA, 'x.mjs')} ${md('MISSING')}\n` });
  for (const { kind } of pub.problems) assert.ok(PUBLIC_KINDS.includes(kind), kind);
  const listed = scan(DIRTY, {}, { names: NAMES, tokens: TOKENS });
  for (const { kind } of listed.problems.filter((p) => p.match === MASK && p.kind !== 'file not in the layout')) assert.ok(!PUBLIC_KINDS.includes(kind), kind);
  for (const kind of ['decision id', 'URL host', 'corporate number', 'dangling path', 'file not in the layout', 'symbolic link']) assert.ok(PUBLIC_KINDS.includes(kind), kind);
});

test('a listed host (a name with a dot and no space) is not found after a hyphen inside a longer label, which is another domain; after a dot it is a subdomain, and found; a name that is no host is found after a hyphen as before', () => {
  const names = { 'real company host': ['storage.example'] };
  assert.deepEqual(kinds(NOTE, 'see xj-storage.example/files', { names }), [], 'xj-storage.example is not storage.example');
  assert.deepEqual(kinds(NOTE, 'see www.storage.example/files', { names }), ['real company host'], 'a subdomain is the same domain');
  assert.deepEqual(kinds(NOTE, 'see storage.example', { names }), ['real company host']);
  assert.deepEqual(kinds(NOTE, 'the zz-Quuxcorp page', { names: NAMES }), ['real company name'], 'a name that is no host');
});

test('reserved are exactly the top-level domains .example, .test, .invalid and .localhost, example.com, example.net and example.org, and the example names of the .jp registry (EXAMPLE.JP, EXAMPLE.CO.JP, EXAMPLE.NE.JP, the same with one digit after EXAMPLE, ドメイン名例.JP), each with its subdomains: a label "example" under any other domain is a real host\'s', () => {
  for (const host of ['www.example.com', 'example.net', 'a.b.example.org', 'shop.example', 'x.test', 'y.invalid', 'z.localhost', 'example.jp', 'jobs.example.co.jp', 'a.b.example.ne.jp',
    'example0.jp', 'www.example5.co.jp', 'example9.ne.jp', 'xn--eckwd4c7cu47r2wf.jp', 'www.xn--eckwd4c7cu47r2wf.jp']) assert.deepEqual(kinds('x.mjs', url(host)), [], host);
  for (const host of ['example.osaka.jp', 'clinic.example.osaka.jp', 'example.or.jp', 'example.ac.jp', 'example.gr.jp', 'example10.jp', 'example1a.co.jp', 'exampleq.ne.jp', 'my-example.jp',
    'notexample.jp', 'example.co.jp.zz-quux.com', 'example.com.zz-quux.jp', 'notexample.com', 'xn--eckwd4c7cu47r2wf.co.jp']) {
    assert.deepEqual(kinds('x.mjs', url(host)), ['URL host'], host);
  }
  assert.deepEqual(kinds(NOTE, ['someone', '@', 'EXAMPLE2.CO.JP'].join('')), [], 'an address under one, in capitals as the registry writes it');
  assert.deepEqual(kinds(NOTE, ['someone', '@', 'example.or.jp'].join('')), ['e-mail address'], 'an address under another .jp name');
});

test('a name all in katakana is not found inside a longer katakana word, but beside anything else (a middle dot, kanji, Latin letters); a name in Latin letters must stand alone as a word', () => {
  const names = { 'real company name': ['クークス', 'Quux'] };
  assert.deepEqual(kinds(NOTE, 'クークスの求人', { names }), ['real company name']);
  assert.deepEqual(kinds(NOTE, 'クークス・ジャパン', { names }), ['real company name'], 'a middle dot ends the word');
  assert.deepEqual(kinds(NOTE, 'ビッグクークスタジオ', { names }), [], 'inside a longer katakana word');
  assert.deepEqual(kinds(NOTE, 'クークスー', { names }), [], 'a long vowel mark goes on with the word');
  assert.deepEqual(kinds(NOTE, 'Quuxcorp and quuxes', { names }), [], 'a Latin name inside a longer word');
  assert.deepEqual(kinds(NOTE, 'the Quux page', { names }), ['real company name']);
});

const MADE_UP = 'made-up corporate number outside 0999000000000 to 0999000009999';
test('a made-up corporate number, 13 digits from 0 (which no real one is), is 0999, five zeros and four digits, a form that shares at most eight digits in a row with a real one; any other number of 13 digits from 0 is reported, a larger counter after 0999 and the number of all zeros too', () => {
  for (const fine of ['0999' + '00000' + '0000', '0999' + '00000' + '0001', '0999' + '00000' + '9999', '０９９９' + '０'.repeat(5) + '１２３４']) assert.deepEqual(kinds('x.mjs', `id: '${fine}'`), [], fine);
  const other = '0' + '100000000012';
  assert.deepEqual(scanText('x.mjs', `id: '${other}'`).map((p) => [p.kind, p.match]), [[MADE_UP, other]], 'the message says the form');
  for (const flagged of ['0999' + '0000' + '10000', '0999' + '0000' + '10001', '0999' + '1' + '00000001', '0' + '000000000000', '0' + '000000000011', '0' + '998000000001', '０１' + '０'.repeat(9) + '１２']) {
    assert.deepEqual(kinds('x.mjs', flagged), [MADE_UP], flagged);
  }
  for (const fine of ['0' + '10000000001', '0' + '1000000000012', `0.${other}`, `sha ab${other}cdef0123456789abcdef`]) assert.deepEqual(kinds('x.mjs', fine), [], `not 13 digits of a number: ${fine}`);
  assert.ok(PUBLIC_KINDS.includes(MADE_UP));
});

test('a kind of names whose name ends with ", as written" is looked for with its capitals as written (a well-known name that is an ordinary word too), as a word; the names of every other kind in any case', () => {
  const names = { 'real company name, as written': ['ZORB', 'Quux Labs'], 'real company name': ['zorbex'] };
  const AS_WRITTEN = 'real company name, as written';
  assert.deepEqual(kinds(NOTE, 'the ZORB app', { names }), [AS_WRITTEN]);
  assert.deepEqual(kinds(NOTE, 'ＺＯＲＢ', { names }), [AS_WRITTEN], 'full-width capitals are these capitals');
  for (const text of ['the zorb line', 'a Zorb', 'ZORBS', 'XZORB', 'quux labs', 'QUUX LABS']) assert.deepEqual(kinds(NOTE, text, { names }), [], text);
  for (const text of ['MAX_ZORB_CHARS', 'ZORB_ID', 'THE_ZORB', 'ZORB9']) assert.deepEqual(kinds(NOTE, text, { names }), [], `a letter, a digit or an underscore goes on with the word: ${text}`);
  for (const text of ['ZORB-1', '(ZORB)', 'ZORBの求人', 'a ZORB.', 'ZORB$']) assert.deepEqual(kinds(NOTE, text, { names }), [AS_WRITTEN], `anything else ends it: ${text}`);
  assert.deepEqual(kinds(NOTE, 'MAX_ZORBEX_CHARS', { names }), ['real company name'], 'a name of another kind keeps its rule: an underscore ends the word');
  assert.deepEqual(kinds(NOTE, 'Quux Labs and Zorbex', { names }).sort(), [AS_WRITTEN, 'real company name'].sort(), 'the other kinds keep their rule: any case');
  assert.deepEqual(scanText(NOTE, '㈱ZORB', { names }), [{ path: NOTE, line: 1, column: 2, end: 5, kind: AS_WRITTEN, match: MASK }], 'where it is in the line as written');
  assert.deepEqual(scanText(at(DOCS, md('ZORB')), 'x', { names }).map((p) => [p.path, p.kind]), [[at(DOCS, MASK), AS_WRITTEN]], 'in a path, masked');
  assert.deepEqual(scanText(at(DOCS, md('zorb')), 'x', { names }), [], 'a path in another case');
});
