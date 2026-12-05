// Run: node --test mcp/listing-frozen.test.mjs
// The listing is what a client holds after it connects: the descriptions and input schemas of the tools (tools/list) and the server's `instructions`. A change in it reaches a client only after a
// reconnect, so it is pinned: a change of one byte fails this test, and whoever changes the listing on purpose pins the new hashes and says in this comment what changed and that clients must reconnect.
//
// History. Guidance v3 (2026-10-24) changed the guide alone (job_search_guide answers from guideOf, which is not in the listing), and the listing stayed byte for byte the old listing, the last one
// a client had connected to. The bundle of the public version (2026-10-26: no posting left out on an inference, and the excerpt mode of the public version) changed it on purpose: the clients
// of the full mode reconnect once. What changed, tool by tool (the other four tools and the instructions are byte for byte those of the old listing, and are pinned as such):
//   search_jobs        the argument filter: its text no longer says that max_years: 0 also leaves out the postings whose text asks for experience
//   get_job            the rule: "△ not stated or met in part" and "(years and level are never ×)"
//   filter_jobs        the description: a condition matches only postings that state the field, "not experience, japanese, english or visa"; the arguments experience (years: the years the user has,
//                      each result then shows experience_gap; max_years only when the user asks: no more "a career changer has 0 there: set it" and "exclude on years only for clear mismatches"),
//                      include_unstated (the three that pass by default, and false), sort (experience_fit puts the postings that state none among those that fit) and visa
//   search_by_meaning  the rule: no × on years and level, △ also for a condition met in part, a posting with a concern stays, flagged; the argument request: "the level wanted"
// The re-review of 2026-10-27 made room in the listing (it was 23 characters under the limit of 30,000 and is about 190 more under) and changed three tools again, still before any deploy: filter_jobs says "with
// one it is ranked" and "sort changes the order", gives the number of the postings that have the extracted fields as "(128233 of the 128252 postings served)" (the percentage only when it is not all of them),
// and the prefecture says how many postings have a place only when it is not all of them; search_jobs says "its deadline has passed" and its argument filter is as short as the others'; similar_jobs says
// "stated_pay_among_similar is the pay that the listed postings state". Nothing is lost: the sentences are the same facts in fewer words. The sentences about which conditions let the postings that state nothing
// through are built from one rule (fields.mjs LENIENT_BY_DEFAULT, lenient-text.mjs) and were, with the list as it was, the bytes they were.
// The review of 2026-10-26 changed it a second time before any deploy, so it is the same reconnect: get_job (both versions) says that it gives requirements and requirements_preferred (what the posting calls
// welcome); filter_jobs: the sort experience_fit puts the postings that state none after those that state up to the years and before those that state more, and the tail of the argument experience is shorter;
// search_jobs: "Read a posting with get_job(id)" (it said "in full": the public version has no text). The public version (--source-text excerpt) no longer carries the note of a deployment, in the first words of its
// instructions or in the title of the server, and its get_job says the same of requirements as the full mode's.
// The owner's answer on the defaults (2026-10-28) changed filter_jobs once more, before any deploy, so it is the same reconnect: japanese asking not_required (the user who cannot work in Japanese) and visa are
// strict by default, any other japanese and english stay lenient. The description says "not experience or english, nor japanese unless it asks not_required"; the argument include_unstated names who lets the
// postings that state nothing through (experience and english, and japanese unless it asks not_required) and "false: not english and japanese either"; the argument visa no longer lets them through ("true:
// postings that say they sponsor a visa (not those that say they do not or say nothing)"). The other tools and the instructions are byte for byte those of before. The sentences follow the rule
// (fields.mjs LENIENT_BY_DEFAULT and STRICT_WHEN_ASKED, lenient-text.mjs).
// Another change of 2026-10-28 touched the public version's get_job once more, and nothing else: it says "The full text is not served here: compare and shortlist with these facts and the requirement lines, and open the url only
// when the user wants the details of that posting or is about to apply" (it said "read the posting at its url", which invited a fetch for every posting a client reads). The listing of the full mode, with and
// without the restricted postings, is byte for byte the one before; the public version is new, so nobody reconnects for it.
// The public version (--match-resume off --source-text excerpt, and --ai-restricted serve since 2026-10-30, below) has a listing of its own: get_job has no paging and says what it gives instead of the text (requirements, the url and
// the day), and the three tools with a passage do not describe passage_offset, which a result does not carry there. It is new, so nobody reconnects for it, and it is pinned here as well.
// Since 2026-10-30 the public version serves the AI-restricted postings as the full mode does (--ai-restricted serve; it was pinned with exclude until 2026-10-31), so its figures are those of
// every posting served and its hashes were pinned again; the mode that leaves them out (--ai-restricted exclude, the default of the HTTP mode, "excluded" here, "public" before) is pinned as it was.
// The directory's check (2026-11-06): the automated check of Claude's directory flagged two things in the public service, and the listing changed for them in every tool and in every mode, the public version and the
// full mode alike (a public service was live since 2026-11-03): every tool has annotations.title, the words of its title (the four hints are as they were), and the argument filter of the tools that take one
// (search_jobs, search_by_meaning, similar_jobs, and match_resume where it is served) has the type object in its schema. Nothing else changed, and a test below holds that: with the title and the type taken away
// again each listing is the one pinned before, byte for byte, instructions included; so the hashes of `tools` and of the five tools in `changed` are new, and the other three tools are those of the old listing apart from
// annotations.title. Clients reconnect once, or refresh their list of tools (a client that keeps the old listing keeps working: nothing a call takes changed).
// The examples (2026-12-01, before the server is published): the posting id that the argument of get_job gives as an example began with a real company's 法人番号, and the examples of the company
// argument of search_jobs were real companies. They are invented now: an id whose number starts with 0, which no real 法人番号 does, and made-up companies. search_jobs and get_job changed in every
// mode and nothing else did (the instructions, the other tools, and get_company, match_resume and job_search_guide as in the old listing); BEFORE_THE_DIRECTORY_CHECK holds the same listing with the new
// examples. Clients reconnect once, or refresh their list of tools.
// The embedder (2026-12-01): three sentences say what the embedder does with a text, and with the offline stand-in (--fake, or a file whose vectors are the stand-in's, as the fictional sample's are) they
// said that Google Vertex AI embeds it, which was false there. They follow the embedder now (tools.mjs OFFLINE): with the stand-in, match_resume, similar_jobs and search_by_meaning say that it embeds on
// this machine, sends nothing and compares characters, not meaning; with Vertex AI every byte is as it was. Until then the pins below were taken with --fake on a file of fake vectors; they are taken on a
// copy of that file whose vectors name the live model (testdb.mjs liveModelCopy), started with a stub project and asked for nothing that embeds, and they did not move: the live listing is unchanged and
// nobody reconnects. OFFLINE pins the listing of the stand-in: those three tools, and the others as in the live listing.
// The note of a deployment (2026-12-01): a server called itself jobContext (internal beta) in its title and the first words of its instructions whenever it served the text of postings, also on a
// stranger's machine. The note is a setting now (--title-note, JC_MCP_TITLE_NOTE; none by default). The pins below are taken with one deployment's note,
// internal beta, and they did not move; with no note the title is jobContext and the instructions begin with jobContext: (NO_NOTE); the public version carries no note either way.
// The example id (2026-12-02): every made-up 法人番号 of the repository has one form now, 0999, five zeros and four digits, and the example of the argument of get_job follows its posting of the fixture:
// 0999000002001-dd671a3c2e34 (the hash is that of the same address). get_job changed in every mode, live and with the stand-in, and nothing else did: with the old example put back each listing is the one
// pinned before, byte for byte. The hashes of get_job, of `tools` (PINS and OFFLINE) and of BEFORE_THE_DIRECTORY_CHECK are new. Clients reconnect once, or refresh their list of tools.
// The reading example (2026-12-02): the made-up company that the example of a reading in katakana in search_jobs named had a name that rhymed with a well-known company's; it has a coined name now
// (カフィロ finds 株式会社ＫＡＦＩＲＯ), the one that the comments of build-aliases.mjs and company-names.mjs and the tests give it. search_jobs changed in every mode, live and with the stand-in, and nothing else did (the instructions and the other seven tools as they were): with
// the old example put back each listing is the one pinned before, byte for byte. The hashes of search_jobs, of `tools` (PINS and OFFLINE) and of BEFORE_THE_DIRECTORY_CHECK are new. Clients reconnect
// once, or refresh their list of tools.
// The data figures in a listing (postings, companies, collectors) come from the made-up file of real size and are the same each time.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { liveModelCopy, makeRealSizedFixtureDb, skip, tempDir } from './testdb.mjs';

const { Client } = await import('@modelcontextprotocol/client');
const { StdioClientTransport, getDefaultEnvironment } = await import('@modelcontextprotocol/client/stdio');
const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));

// sha256 of JSON.stringify(tools) of tools/list, of the instructions, and of each tool, by mode
const PINS = Object.freeze({
  normal: {
    tools: '22873aa39897932e8672632fc6d1d2d61ddaeaa9a51abb74b759f5833f4e5074', instructions: '947c211dfa6acf14cdb81eefc89a5292413e0e2901bdc4794649981a870a9122',
    changed: {
      search_jobs: '955fc2622091807dc751ded21365153cb0a0bbf078daa219c2bfc8aa2e877b91', get_job: 'e92975c949bbb9e18b91dfb230c3054a32c3acc99d0a8f08f4ad4ddb7e4455d2',
      filter_jobs: '583cac432d9dba63cdc73af4f5197de095b059de8e8562fbcfed3a4e2c561150', similar_jobs: '631d2a99ea8eb0724bf20db6e3123e21de625de9e46bfa5d7a06bc635c2aba23',
      search_by_meaning: '986596d3e52cc70065567efe32ae75e1788deaeee6ad75afb757b13bf94a6838',
    },
  },
  excluded: {
    tools: 'cade382923cbf82157747fbbace575bcac81d4b1b4c72ca41cbdb564cb915a0a', instructions: '947c211dfa6acf14cdb81eefc89a5292413e0e2901bdc4794649981a870a9122',
    changed: {
      search_jobs: 'bdb73a83eed74ad4478aa27857e1eacb8f92373dbd3b834e2210c2ccb0eeea26', get_job: 'e92975c949bbb9e18b91dfb230c3054a32c3acc99d0a8f08f4ad4ddb7e4455d2',
      filter_jobs: 'e3aa3a59abfbc3b48a250c4a9d8a753fdea21601187bd966c884010d4675fd38', similar_jobs: '631d2a99ea8eb0724bf20db6e3123e21de625de9e46bfa5d7a06bc635c2aba23',
      search_by_meaning: '986596d3e52cc70065567efe32ae75e1788deaeee6ad75afb757b13bf94a6838',
    },
  },
  'public version': {
    tools: 'fab9432e0f5bbe9ee402d22e774031eedb9934141b41be27af33b73c4d51be6b', instructions: '8a6809a0be180733ecc4e5f6472947b5aaf6ebc2c066ec1af055ec061d4c9843',
    changed: { // since 2026-10-30: search_jobs and filter_jobs say the figures of every posting served (as in the normal mode); the others are as they were
      search_jobs: '955fc2622091807dc751ded21365153cb0a0bbf078daa219c2bfc8aa2e877b91', get_job: '2b0f651542d88e48d2bbdd20b0a833ff78ac220ca525683ad1b3f3991d1588ef',
      filter_jobs: '583cac432d9dba63cdc73af4f5197de095b059de8e8562fbcfed3a4e2c561150', similar_jobs: '73dc147125a4a1556bc221e66e223fed1f05b8f9b1a7a76308f0c4c30632d6cf',
      search_by_meaning: '61b199b544595fab1b446399e63af8ec0e23c61ce0ad1fbc1e947c2f044e99f5',
    },
  },
});
// the tools that the bundle did not touch: the same bytes as in the old listing (before 2026-10-26), in every mode that has them (similar_jobs was one of them until the re-review of 2026-10-27), apart from
// annotations.title, which every tool has since the directory's check of 2026-11-06 (below)
const SINCE_7F0B2FF = Object.freeze({
  get_company: 'f68a9954fd7c7a9b1d1d456d2c1e694745c68d5bc5f7834bd50ce7e4862ab935',
  match_resume: 'd75712c4ceafaaeaa0183962a1bd9e5622a7eba32ff1066644dd7ab1f148fe50',
  job_search_guide: '6f3df7823cb4a103f08e8624120ad5e5baa2c85af56b329fb8a11713557659a0',
});

// What the directory's check of 2026-11-06 added to the listing: annotations.title in every tool, and the type of the argument filter in the tools that take one. With these two taken away again the listing is the one
// pinned until then, byte for byte, in every mode: these were the hashes of `tools` as they were on 2026-10-30, and are the same with the invented examples of 2026-12-01, the example id and the reading example of 2026-12-02 (above) put in.
const BEFORE_THE_DIRECTORY_CHECK = Object.freeze({
  normal: '7d54d09fe3807fb63e768b55184894c5e9ca1136b0a16998c9d4f6bd42b38f49', excluded: '0a33b93c4b9118f918fcf47805b76987f2d937b9dbcfe1afb704f6ff85181e3b', 'public version': '6ff5c8ae9acd31aef05f35d1b052df7141760a482290bab4fc64c7db40f01f87',
});
const withoutDirectoryFields = (tools) => tools.map((tool) => {
  const { title, ...hints } = tool.annotations; // (annotations and filter stay where they were among the keys)
  const { filter } = tool.inputSchema.properties ?? {};
  const untyped = filter === undefined ? tool.inputSchema : { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, filter: Object.fromEntries(Object.entries(filter).filter(([key]) => key !== 'type')) } };
  return { ...tool, inputSchema: untyped, annotations: hints };
});

// The listing with the offline stand-in (--fake on the made-up file of real size): the three tools whose sentences on the embedder differ from the live listing (the other tools and the instructions are those of
// PINS), and the whole listing
const OFFLINE = Object.freeze({
  normal: { tools: '0ab7501d63eb2dec392c450794e2ead4cfe1aec20ef62ff7421ce14704d1f749', by: { match_resume: 'a1cadf5a70f54707730ce38f188d11db7b7772d76e65b6025ec661768b7c6c9d', similar_jobs: 'e0b7c87f58bfa018fb395b2472dfb43da551bfb7bda165aa0e6b612f5052f66a', search_by_meaning: '60dec2d05f02493bfa401717a83eeea5cd0444c2af1d1e2416d698e3338e1677' } },
  excluded: { tools: 'c2bc2526ed77493ae623eb015160c5857648e408f0f1d574e27ac18bb2a7f9f8', by: { match_resume: 'a1cadf5a70f54707730ce38f188d11db7b7772d76e65b6025ec661768b7c6c9d', similar_jobs: 'e0b7c87f58bfa018fb395b2472dfb43da551bfb7bda165aa0e6b612f5052f66a', search_by_meaning: '60dec2d05f02493bfa401717a83eeea5cd0444c2af1d1e2416d698e3338e1677' } },
  'public version': { tools: '8c424c14c2042a925658459da714acf68c7902ab9274786ca876dc7ce868ee6a', by: { similar_jobs: '78cc9c0d3600297986f5a96a44af36a0715085c6a92321110b5a69b7cc707e3b', search_by_meaning: '5620b5bc01c6ce98239aeb2bb5d5786069153fd559f5ec861b08752c23dd9f88' } },
});

const sha = (text) => createHash('sha256').update(text).digest('hex');
const tmp = tempDir();
after(() => tmp.remove());

// live: the file's vectors name a real model and no --fake is given, so the server embeds with Vertex AI as the live service does; the project is a stub, and listing the tools asks nothing of it
// One deployment's note (--title-note): with it the title and the instructions of the full mode are those pinned below; the instructions with none are NO_NOTE's
const NOTE = ['--title-note', 'internal beta'];
const MODES = Object.freeze({ excluded: ['--ai-restricted', 'exclude', ...NOTE], normal: [...NOTE], 'public version': ['--ai-restricted', 'serve', '--match-resume', 'off', '--source-text', 'excerpt', ...NOTE] });
const NO_NOTE = Object.freeze({ instructions: '919bc5030628f2204254310c82bbdfa1f3341d9134dcb9563108b78f48f709c3' });

async function listing(args, db, { live = false } = {}) {
  const transport = new StdioClientTransport(live
    ? { command: process.execPath, args: [SERVER, '--db', db, ...args], stderr: 'pipe', env: { ...getDefaultEnvironment(), VECTORS_PROJECT: 'listing-pin-stub-project' } }
    : { command: process.execPath, args: [SERVER, '--db', db, '--fake', ...args], stderr: 'pipe' });
  const client = new Client({ name: 'listing-frozen-test', version: '1.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const before = withoutDirectoryFields(tools);
    return { title: client.getServerVersion()?.title, tools: sha(JSON.stringify(tools)), instructions: sha(client.getInstructions() ?? ''), by: Object.fromEntries(tools.map((tool) => [tool.name, sha(JSON.stringify(tool))])), count: tools.length,
      before: sha(JSON.stringify(before)), beforeBy: Object.fromEntries(before.map((tool) => [tool.name, sha(JSON.stringify(tool))])) };
  } finally { await client.close(); }
}

test('over stdio, the tool listing and the instructions are those pinned in both modes of the full text (with one deployment\'s note, internal beta) and in the public version; the tools that the bundle of 2026-10-26 did not touch are byte for byte those of the old listing (apart from annotations.title), and the whole listing is the one before the directory\'s check of 2026-11-06 apart from annotations.title and the type of filter', { skip }, async () => {
  const real = await makeRealSizedFixtureDb(join(tmp.dir, 'real-sized'));
  const live = liveModelCopy(real.path, join(tmp.dir, 'real-sized-live'));
  const seen = {};
  for (const [mode, args] of Object.entries(MODES)) seen[mode] = await listing(args, live, { live: true });
  for (const mode of ['excluded', 'normal']) assert.equal(seen[mode].count, 8, `${mode}: eight tools`);
  assert.equal(seen['public version'].count, 7, 'the public version: seven, without match_resume');
  assert.deepEqual(Object.fromEntries(Object.entries(seen).map(([mode, x]) => [mode, { tools: x.tools, instructions: x.instructions }])),
    Object.fromEntries(Object.entries(PINS).map(([mode, pin]) => [mode, { tools: pin.tools, instructions: pin.instructions }])),
    'the listing changed: clients must reconnect. If it was on purpose, pin the new hashes shown here and say what changed in the comment above');
  assert.deepEqual(Object.fromEntries(Object.entries(seen).map(([mode, x]) => [mode, x.before])), BEFORE_THE_DIRECTORY_CHECK, 'with annotations.title and the type of filter taken away, the listing is the one of before the directory\'s check: nothing else changed');
  for (const [mode, pin] of Object.entries(PINS)) {
    for (const [name, hash] of Object.entries(pin.changed)) assert.equal(seen[mode].by[name], hash, `${mode}: ${name} is pinned`);
    for (const [name, hash] of Object.entries(SINCE_7F0B2FF)) {
      if (name in seen[mode].by && !(name in pin.changed)) assert.equal(seen[mode].beforeBy[name], hash, `${mode}: ${name} is the one of the old listing, apart from annotations.title`);
    }
  }
});

test('over stdio, with the offline stand-in the listing differs from the live one only in the three sentences on the embedder (match_resume, similar_jobs, search_by_meaning), which say that the text is embedded on this machine, that nothing is sent and that the stand-in compares characters, not meaning; the instructions are the live ones', { skip }, async () => {
  const real = await makeRealSizedFixtureDb(join(tmp.dir, 'real-sized-offline'));
  const live = liveModelCopy(real.path, join(tmp.dir, 'real-sized-offline-live'));
  for (const [mode, args] of Object.entries(MODES)) {
    const offline = await listing(args, real.path), online = await listing(args, live, { live: true });
    assert.equal(offline.tools, OFFLINE[mode].tools, `${mode}: the listing of the stand-in is pinned`);
    assert.equal(offline.instructions, PINS[mode].instructions, `${mode}: the instructions say nothing of the embedder`);
    const differ = Object.keys(offline.by).filter((name) => offline.by[name] !== online.by[name]).sort();
    assert.deepEqual(differ, Object.keys(OFFLINE[mode].by).sort(), `${mode}: only the sentences on the embedder differ`);
    for (const [name, hash] of Object.entries(OFFLINE[mode].by)) assert.equal(offline.by[name], hash, `${mode}: ${name} with the stand-in is pinned`);
  }
});

test('over stdio, the note of a deployment: with one deployment\'s note (internal beta) the title and the instructions of the full mode are those of before; with no note the title is jobContext and the instructions begin with jobContext:, the listing being the same; the public version is the same with and without it', { skip }, async () => {
  const real = await makeRealSizedFixtureDb(join(tmp.dir, 'real-sized-note'));
  const live = liveModelCopy(real.path, join(tmp.dir, 'real-sized-note-live'));
  const strip = (args) => args.filter((arg, i) => arg !== '--title-note' && args[i - 1] !== '--title-note');
  for (const [mode, args] of Object.entries(MODES)) {
    const noted = await listing(args, live, { live: true }), plain = await listing(strip(args), live, { live: true });
    assert.equal(plain.tools, noted.tools, `${mode}: the note is not in the listing of the tools`);
    if (mode === 'public version') {
      assert.deepEqual([noted.title, noted.instructions], ['jobContext', PINS[mode].instructions], 'the public version carries no note');
      assert.deepEqual([plain.title, plain.instructions], [noted.title, noted.instructions], 'and is the same without it');
    } else {
      assert.deepEqual([noted.title, noted.instructions], ['jobContext (internal beta)', PINS[mode].instructions], `${mode}: with the note, the title and the instructions of before`);
      assert.deepEqual([plain.title, plain.instructions], ['jobContext', NO_NOTE.instructions], `${mode}: with no note, jobContext`);
    }
  }
});
