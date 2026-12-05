// The service behind the tools: the configuration, the open database, and the tool definitions bound to them. server.mjs puts it on stdio; the tests call the handlers.
import { resolveConfig } from './config.mjs';
import { openStore } from './store.mjs';
import { createTools, instructionsOf } from './tools.mjs';
import { loadVocabulary } from './search-words.mjs';
import { createMatcher } from './vectors.mjs';

// settings: see config.mjs. deps: {embedder, log, tuning, now}; the embedder is what match_resume embeds the profile with (server.mjs makes the real one); tuning is for the tests
// (store.mjs: which way short terms are looked up); now is the clock (a function that gives a Date: the day on which a posting's own deadline has passed is today in Japan), which the tests set.
export async function openService(settings, deps = {}) {
  const config = resolveConfig(settings);
  const log = deps.log ?? (() => {});
  const store = await openStore(config, deps.tuning, log, deps.now);
  const matcher = createMatcher({ config, embedder: deps.embedder, db: store.db, log, served: { sql: store.servedSql, jobs: store.stats.jobs, excluded: store.excludedRowids } });
  const tools = createTools({ store, config, matcher, log });
  // The vocabulary that the daily counters hold the words of searches against (counters.mjs): made from the titles and places of the postings that this file serves in this mode, when the server speaks
  // HTTP (stdio counts nothing). Not stored anywhere.
  const vocabulary = config.http === null ? null : loadVocabulary(store.db, store.servedSql);
  if (vocabulary) log(`search words: a vocabulary of ${vocabulary.size} words, made from the titles and places of the postings served and the names of the prefectures; a word that is not in it is never counted`);
  // What the first call would load, loaded now (the HTTP mode does, at start, before it listens): the snapshot of the facets, where the file has anything to count, the snapshot of the order of a list, and the vector
  // index. The answer is the vector index's (loaded or not); the snapshots never stop the start: where they cannot be made, the first call that needs them tries again.
  const preload = async () => {
    if (store.facetNames.length) { try { store.preloadFacets(); } catch (e) { log(`facets: not made at start (${e?.name ?? 'Error'}); the first call that asks for them tries again`); } }
    try { store.preloadOrder(); } catch (e) { log(`order: not made at start (${e?.name ?? 'Error'}); the first list that needs it tries again`); } // the company, URL and dates for the order of a list (store.mjs orderData)
    return matcher.preload();
  };
  let closed = false;
  return { config, tools, vocabulary, stats: store.stats, fields: store.fields, get search() { return store.search; }, instructions: instructionsOf(config, store.dataset), preload: () => preload(), close() { if (!closed) { closed = true; matcher.close(); store.close(); } }, dataset: store.dataset };
}
