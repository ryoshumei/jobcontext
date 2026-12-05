// Run: node --test mcp/embedding-words.test.mjs
// What the tools and the guide say of the embedder follows the embedder the server has (tools.mjs OFFLINE, vectors.mjs offline): with the offline stand-in (vectors/fake.mjs) the
// descriptions of match_resume, similar_jobs and search_by_meaning and the privacy topic of the guide say that the text is embedded on this machine, that nothing is sent anywhere and that
// the stand-in compares characters, not meaning; with Vertex AI, or with no embedder at all, they are the words they always were, and no word of the stand-in is in them. The services
// here are opened on the fixture, and nothing is embedded: the embedder of a real model refuses if it is asked anything.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openService } from './service.mjs';
import { LIVE_MODEL, makeFixtureDb, skip, tempDir } from './testdb.mjs';
import { createFakeEmbedder } from '../vectors/fake.mjs';

const tmp = tempDir();
const opened = [];
after(() => { for (const service of opened) service.close(); tmp.remove(); });
const fx = skip ? null : await makeFixtureDb(join(tmp.dir, 'fixture'));

// a Vertex AI embedder as the service sees it: the model of the live service, and an embed() that must never be called here
const liveEmbedder = { model: LIVE_MODEL, dim: 64, embed: async () => { throw new Error('nothing is embedded in this test'); }, secrets: () => [] };

async function words(embedder, settings = {}) {
  const service = await openService({ db: fx.path, ...settings }, { embedder, log: () => {} });
  opened.push(service);
  const privacy = (await service.tools.job_search_guide.handler({ topic: 'privacy' })).content[0].text;
  const description = (name) => service.tools[name]?.description ?? null;
  return { match: description('match_resume'), similar: description('similar_jobs'), meaning: description('search_by_meaning'), privacy };
}

const VERTEX = {
  match: '(the text is sent to Google Vertex AI to be embedded)',
  similar: 'Nothing is sent to an embedding service or paid for: use it freely',
  meaning: 'The request is sent to Google Vertex AI to be embedded; nothing else of the conversation is.',
  privacy: '- match_resume sends the profile text to Google Vertex AI to be embedded: use it only when the user chooses to send their profile to this service, and leave out names and contact details. Nothing else of the conversation is sent. Otherwise use search_by_meaning.',
};
const STAND_IN = {
  match: '(an offline stand-in embeds it on this machine by characters, not meaning; nothing is sent anywhere)',
  similar: 'Nothing is sent anywhere or paid for (the vectors are an offline stand-in\'s: characters, not meaning): use it freely',
  meaning: 'An offline stand-in embeds the request on this machine by characters, not meaning; nothing is sent anywhere.',
  privacy: '- match_resume embeds the profile text on this machine with an offline stand-in, which compares characters, not meaning, and sends nothing anywhere: use it only when the user chooses to send their profile to this service, and leave out names and contact details. Otherwise use search_by_meaning.',
};

test('with the offline stand-in the three tools and the guide say that the text stays on this machine and is compared by its characters; nothing names Google or Vertex AI', { skip }, async () => {
  const said = await words(createFakeEmbedder());
  for (const [key, sentence] of Object.entries(STAND_IN)) assert.ok(said[key].includes(sentence), `${key}: ${said[key]}`);
  for (const [key, text] of Object.entries(said)) assert.doesNotMatch(text, /Google|Vertex/, key);
});

test('with Vertex AI, and with no embedder, the words are those of before, and nothing says that an offline stand-in embeds', { skip }, async () => {
  for (const embedder of [liveEmbedder, undefined]) {
    const said = await words(embedder);
    for (const [key, sentence] of Object.entries(VERTEX)) assert.ok(said[key].includes(sentence), `${embedder ? 'Vertex AI' : 'no embedder'}, ${key}: ${said[key]}`);
    for (const [key, text] of Object.entries(said)) assert.doesNotMatch(text, /stand-in/, key);
  }
});

test('the public version (no match_resume): its two tools follow the embedder as well, and its guide names no match_resume', { skip }, async () => {
  const offline = await words(createFakeEmbedder(), { matchResume: 'off', sourceText: 'excerpt' });
  const live = await words(liveEmbedder, { matchResume: 'off', sourceText: 'excerpt' });
  assert.equal(offline.match, null);
  assert.ok(offline.meaning.includes(STAND_IN.meaning) && offline.similar.includes(STAND_IN.similar));
  assert.ok(live.meaning.includes(VERTEX.meaning) && live.similar.includes(VERTEX.similar));
  for (const said of [offline, live]) assert.doesNotMatch(said.privacy, /match_resume/);
});
