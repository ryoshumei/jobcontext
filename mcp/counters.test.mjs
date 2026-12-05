// Run: node --test mcp/counters.test.mjs
// The daily counters (counters.mjs: how the service is used, and which words of a fixed vocabulary are asked for): in the memory of the process, one aggregate line for each day in Japan when it is over and one when the server stops, and nothing stored for a request.
// What is counted: the conversations that began (an initialize request, by the kind of client), the calls of each tool, the calls of each search tool that found nothing, and how often a word of a fixed
// vocabulary was asked for in a search. What is never counted: the words of a resume (match_resume), a word that is not in the vocabulary, the string a client calls itself, the time of a request, the
// address it came from, and which words came together in one request. Pure: the clock, the log and the sink are given, so the tests need no server.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { CLIENT_KINDS, MIN_WORD_USES, WORD_ARGUMENTS, clientKindOf, createCounters, zeroResult } = await import('./counters.mjs');

const TOOLS = ['search_jobs', 'filter_jobs', 'search_by_meaning', 'match_resume', 'similar_jobs', 'get_job', 'get_company', 'job_search_guide'];
const VOCABULARY = new Set(['経理', '東京', 'エンジニア', 'python', '東京都', 'リモート']);
// 2026-10-<day> at <hour>:<minute> in Japan, as the milliseconds a clock gives
const jst = (day, hour = 12, minute = 0, second = 0) => Date.parse(`2026-10-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}+09:00`);
const ok = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const failed = { isError: true, content: [{ type: 'text', text: 'No posting has the id x.' }] };
const lineOf = (lines, n = 0) => { const line = lines[n]; assert.match(line, /^counts: \{/); return JSON.parse(line.slice('counts: '.length)); };

function make(options = {}) {
  const lines = [], sunk = [];
  let clock = jst(26, 12);
  const counters = createCounters({ tools: TOOLS, vocabulary: VOCABULARY, now: () => clock, log: (line) => lines.push(line), sink: (record) => { sunk.push(record); }, ...options });
  return { counters, lines, sunk, at: (ms) => { clock = ms; }, get clock() { return clock; } };
}

test('the kinds of client: claude.ai, Claude Desktop, Claude Code, ChatGPT, and everything else; what the client calls itself is looked at and not kept', () => {
  assert.deepEqual(CLIENT_KINDS, ['claude_ai', 'claude_desktop', 'claude_code', 'chatgpt', 'other']);
  for (const [name, kind] of [
    ['claude-ai', 'claude_ai'], ['Claude.ai', 'claude_ai'], ['claude', 'claude_ai'], ['Claude AI', 'claude_ai'],
    ['claude-desktop', 'claude_desktop'], ['Claude Desktop', 'claude_desktop'],
    ['claude-code', 'claude_code'], ['Claude Code', 'claude_code'], ['claude_code', 'claude_code'],
    ['openai-mcp', 'chatgpt'], ['ChatGPT', 'chatgpt'], ['chatgpt-connector', 'chatgpt'],
    ['cursor-vscode', 'other'], ['mcp-inspector', 'other'], ['gemini-cli-mcp-client', 'other'], ['', 'other'], ['x'.repeat(5000), 'other'],
    [undefined, 'other'], [null, 'other'], [42, 'other'], [{ name: 'claude-ai' }, 'other'], [['claude-ai'], 'other'],
  ]) assert.equal(clientKindOf(name), kind, JSON.stringify(name));
  // the answer is one of five fixed words, whatever the string was
  for (const name of ['claude-code SECRETCLIENTSTRING', 'anything at all 03-1234-5678', 'claude-desktop/9.9.9 (taro@example.com)']) assert.ok(CLIENT_KINDS.includes(clientKindOf(name)), name);
});

test('one aggregate for each day in Japan: the conversations by kind, the calls of each tool, the searches that found nothing, and the words asked for from ten uses; keys sorted, nothing that was not counted', () => {
  const { counters, lines, sunk, at } = make();
  counters.start('claude-ai'); counters.start('claude-ai'); counters.start('claude-code/1.2.3'); counters.start('something else');
  counters.served('search_jobs', { query: '経理 東京' }, ok({ total: 12, results: [{}] }));
  counters.served('search_jobs', { query: 'ありえない' }, ok({ total: 0, results: [] }));
  counters.served('filter_jobs', { limit: 0 }, ok({ total: 0, results: [] }));
  counters.served('search_by_meaning', { request: 'python エンジニア' }, ok({ total: 0, results: [] }));
  counters.served('match_resume', { resume: 'x' }, ok({ results: [] }));
  counters.served('similar_jobs', { ids: ['a'] }, ok({ seeds: [], results: [] }));
  counters.served('get_job', { id: 'a' }, ok({ id: 'a' }));
  counters.served('get_job', { id: 'b' }, failed);
  counters.served('job_search_guide', {}, { content: [{ type: 'text', text: '# guide' }] });
  assert.deepEqual(lines, [], 'nothing is written while the day goes on');
  at(jst(27, 0, 0, 1));
  counters.tick();
  assert.equal(lines.length, 1);
  assert.deepEqual(lineOf(lines), {
    day: '2026-10-26',
    starts: { claude_ai: 2, claude_code: 1, other: 1 },
    calls: { filter_jobs: 1, get_job: 2, job_search_guide: 1, match_resume: 1, search_by_meaning: 1, search_jobs: 2, similar_jobs: 1 },
    zero: { filter_jobs: 1, match_resume: 1, search_by_meaning: 1, search_jobs: 1, similar_jobs: 1 },
    words: {},
  });
  assert.deepEqual(sunk, [lineOf(lines)], 'the same record goes to the sink');
  assert.deepEqual(Object.keys(lineOf(lines)), ['day', 'starts', 'calls', 'zero', 'words'], 'a fixed shape');
  assert.deepEqual(Object.keys(lineOf(lines).calls), [...Object.keys(lineOf(lines).calls)].sort(), 'keys in order');
});

test('a call that failed is a call but no empty result; a tool that is not one of the server is not counted; a call counts for the day it is made, a day with nothing has no line', () => {
  const { counters, lines, at } = make();
  counters.served('get_company', { company: 'x' }, failed);
  counters.served('search_jobs', { query: '経理' }, failed);
  counters.served('delete_everything', {}, ok({}));
  counters.served('__proto__', {}, ok({}));
  counters.served('constructor', {}, ok({}));
  at(jst(27, 0, 0, 1));
  counters.tick();
  assert.deepEqual(lineOf(lines), { day: '2026-10-26', starts: {}, calls: { get_company: 1, search_jobs: 1 }, zero: {}, words: {} });
  at(jst(29, 9));
  counters.tick();
  counters.tick();
  assert.equal(lines.length, 1, 'the days with nothing have no line');
  counters.start('claude-ai');
  at(jst(30, 0, 0, 1));
  counters.tick();
  assert.deepEqual(lineOf(lines, 1), { day: '2026-10-29', starts: { claude_ai: 1 }, calls: {}, zero: {}, words: {} }, 'a day with a conversation and no call has a line');
});

test('the day ends at 00:00 in Japan and not at midnight UTC; the first call of the next day writes the line of the day that is over', () => {
  const { counters, lines, at } = make();
  at(jst(26, 8, 59, 59)); // 23:59:59 UTC of the 25th
  counters.served('get_job', { id: 'a' }, ok({}));
  at(jst(26, 9, 0, 1)); // 00:00:01 UTC of the 26th: the same day in Japan
  counters.served('get_job', { id: 'a' }, ok({}));
  assert.deepEqual(lines, []);
  at(jst(27, 0, 0, 0));
  counters.served('get_job', { id: 'a' }, ok({}));
  assert.equal(lines.length, 1);
  assert.deepEqual(lineOf(lines).calls, { get_job: 2 });
  assert.equal(lineOf(lines).day, '2026-10-26');
  at(jst(26, 5)); // a clock set back never gives a day back
  counters.served('get_job', { id: 'a' }, ok({}));
  at(jst(28, 0, 0, 1));
  counters.tick();
  assert.deepEqual(lineOf(lines, 1).calls, { get_job: 2 }, 'the 27th has its two');
});

test('when the server stops the day as it stands is written once, marked so_far, and the sink is awaited; a day with nothing says nothing', async () => {
  const lines = [], sunk = [];
  let finished = false;
  const made = () => createCounters({ tools: TOOLS, vocabulary: VOCABULARY, now: () => jst(26, 20), log: (line) => lines.push(line), sink: (record) => { sunk.push(record); return new Promise((resolve) => setTimeout(() => { finished = true; resolve(); }, 20)); } });
  await made().close();
  assert.deepEqual(lines, [], 'nothing counted, nothing written');
  assert.equal(finished, false);
  const counters = made();
  counters.start('openai-mcp');
  counters.served('search_jobs', { query: '経理' }, ok({ total: 3, results: [{}] }));
  await counters.close();
  assert.equal(lines.length, 1);
  assert.deepEqual(lineOf(lines), { day: '2026-10-26', starts: { chatgpt: 1 }, calls: { search_jobs: 1 }, zero: {}, words: {}, so_far: true });
  assert.equal(finished, true, 'close waits for the sink');
  assert.deepEqual(sunk, [lineOf(lines)]);
  await counters.close();
  assert.equal(lines.length, 1, 'once');
  counters.start('claude-ai');
  counters.served('get_job', { id: 'a' }, ok({}));
  await counters.close();
  assert.equal(lines.length, 1, 'and what comes after the stop is not counted');
});

test('a sink that never answers does not hold up the stop of the server for longer than closeWaitMs', async () => {
  const lines = [];
  const counters = createCounters({ tools: TOOLS, vocabulary: VOCABULARY, now: () => jst(26, 20), log: (line) => lines.push(line), sink: () => new Promise(() => {}), closeWaitMs: 30 });
  counters.start('claude-ai');
  const started = performance.now();
  await counters.close();
  assert.ok(performance.now() - started >= 25 && performance.now() - started < 1_000);
  assert.equal(lines.length, 1, 'and the line is in the log');
});

test('a sink that fails or throws never stops the counting or the server; the log has the line all the same', async () => {
  for (const sink of [() => { throw new Error('boom'); }, () => Promise.reject(new Error('boom'))]) {
    const { counters, lines, at } = make({ sink });
    counters.served('get_job', { id: 'a' }, ok({}));
    at(jst(27, 0, 0, 1));
    counters.tick();
    await counters.close();
    assert.equal(lines.filter((line) => line.startsWith('counts: ')).length, 1);
    counters.served('get_job', { id: 'a' }, ok({}));
  }
});

// ---- the words -----------------------------------------------------------------------------------------------------------------------------------------------------------------------
test('a word counts only if it is in the vocabulary; every other word is dropped on the spot and never held; each word is counted once for a request', () => {
  const { counters, lines, at } = make();
  for (let n = 0; n < 20; n++) {
    counters.served('search_jobs', { query: `経理 経理 東京 SECRETWORD${n} 山田太郎 09012345678 taro@example.com` }, ok({ total: 1, results: [{}] }));
  }
  assert.deepEqual(counters.held(), { words: 2 }, 'two words are held, whatever else was typed: 20 different secrets are held nowhere');
  at(jst(27, 0, 0, 1));
  counters.tick();
  const record = lineOf(lines);
  assert.deepEqual(record.words, { 東京: 20, 経理: 20 }, 'twenty requests, each word once however many times it stood');
  assert.ok(!lines.join('\n').match(/SECRET|山田|09012345678|example/), 'nothing else is in the line');
  assert.deepEqual(counters.held(), { words: 0 }, 'and the next day starts empty');
});

test('a word is reported only from MIN_WORD_USES uses in the day; below that it is held and never written, and then forgotten with the day', () => {
  assert.equal(MIN_WORD_USES, 10);
  const { counters, lines, at, sunk } = make();
  for (let n = 0; n < 9; n++) counters.served('search_jobs', { query: '経理' }, ok({ total: 1, results: [{}] }));
  for (let n = 0; n < 10; n++) counters.served('search_jobs', { query: '東京' }, ok({ total: 1, results: [{}] }));
  at(jst(27, 0, 0, 1));
  counters.tick();
  assert.deepEqual(lineOf(lines).words, { 東京: 10 }, 'ten is reported, nine is not');
  assert.ok(!JSON.stringify(sunk).includes('経理'), 'and the nine reach no sink either');
  counters.served('search_jobs', { query: '経理' }, ok({ total: 1, results: [{}] }));
  at(jst(28, 0, 0, 1));
  counters.tick();
  assert.deepEqual(lineOf(lines, 1).words, {}, 'the uses of the day before do not add to it: no word is reported on the strength of a count that crosses days');
  const low = make({ minWordUses: 2 });
  low.counters.served('search_jobs', { query: '経理' }, ok({ total: 1, results: [{}] }));
  low.counters.served('search_jobs', { query: '経理' }, ok({ total: 1, results: [{}] }));
  low.at(jst(27, 0, 0, 1));
  low.counters.tick();
  assert.deepEqual(lineOf(low.lines).words, { 経理: 2 }, 'the threshold is a setting of the module');
});

test('the words are those of the request terms of the search tools and nothing else: not the resume of match_resume, not a company name, not an id, not a location text; the places named in the prefecture condition are words', () => {
  assert.deepEqual(Object.keys(WORD_ARGUMENTS).sort(), ['filter_jobs', 'search_by_meaning', 'search_jobs']);
  const { counters, lines, at } = make({ minWordUses: 1 });
  counters.served('search_jobs', { query: '経理', filter: { prefecture: ['東京'] , location: 'python' } }, ok({ total: 1, results: [{}] }));
  counters.served('search_by_meaning', { request: 'エンジニア リモート', keywords: 'python', filter: { prefecture: ['Tokyo', '大阪府'] } }, ok({ total: 1, results: [{}] }));
  counters.served('filter_jobs', { query: 'リモート', prefecture: ['東京都'], location: 'python', company: 'エンジニア' }, ok({ total: 1, results: [{}] }));
  counters.served('match_resume', { resume: '経理 東京 エンジニア python リモート' }, ok({ results: [{}] }));
  counters.served('get_company', { company: '経理 東京 エンジニア' }, ok({ company: {} }));
  counters.served('get_job', { id: '経理-東京-エンジニア' }, ok({ id: 'x' }));
  counters.served('similar_jobs', { ids: ['経理', '東京'], filter: { prefecture: ['東京'] } }, ok({ results: [{}] }));
  counters.served('job_search_guide', { topic: 'エンジニア' }, { content: [{ type: 'text', text: 'x' }] });
  at(jst(27, 0, 0, 1));
  counters.tick();
  // search_jobs: 経理, 東京; search_by_meaning: エンジニア, リモート, python, tokyo (not in this vocabulary), 大阪府 (not either); filter_jobs: リモート, 東京都
  assert.deepEqual(lineOf(lines).words, { python: 1, エンジニア: 1, リモート: 2, 東京: 1, 東京都: 1, 経理: 1 });
});

test('which words came together in a request is not kept: the aggregate holds each word apart, and a request of two words is not a pair', () => {
  const { counters, lines, at } = make({ minWordUses: 1 });
  counters.served('search_jobs', { query: '経理 東京' }, ok({ total: 1, results: [{}] }));
  counters.served('search_jobs', { query: '経理' }, ok({ total: 1, results: [{}] }));
  counters.served('search_jobs', { query: '東京 python' }, ok({ total: 1, results: [{}] }));
  at(jst(27, 0, 0, 1));
  counters.tick();
  const record = lineOf(lines);
  assert.deepEqual(record.words, { python: 1, 東京: 2, 経理: 2 });
  assert.ok(Object.values(record.words).every((n) => Number.isInteger(n)), 'numbers, not lists');
  assert.ok(Object.keys(record.words).every((word) => VOCABULARY.has(word)), 'no key is a pair or a phrase');
  assert.doesNotMatch(JSON.stringify(record), /経理 東京|経理,東京|東京 python/);
});

test('with no vocabulary (a file that cannot make one, stdio) no word is counted and the rest is', () => {
  const { counters, lines, at } = make({ vocabulary: null });
  counters.served('search_jobs', { query: '経理 東京' }, ok({ total: 1, results: [{}] }));
  at(jst(27, 0, 0, 1));
  counters.tick();
  assert.deepEqual(lineOf(lines), { day: '2026-10-26', starts: {}, calls: { search_jobs: 1 }, zero: {}, words: {} });
  assert.deepEqual(counters.held(), { words: 0 });
  assert.match(counters.describe(), /words: not counted \(no vocabulary\)/);
});

test('zeroResult: a search that found nothing is total 0, or no result where the answer has no total; an error, a count with a list and anything that is no answer are not', () => {
  assert.equal(zeroResult('search_jobs', ok({ total: 0, results: [] })), true);
  assert.equal(zeroResult('filter_jobs', ok({ total: 0, results: [], facets: {} })), true);
  assert.equal(zeroResult('filter_jobs', ok({ total: 7, results: [], more: false })), false, 'limit 0 lists nothing and counted 7');
  assert.equal(zeroResult('search_by_meaning', ok({ total: 3, results: [{}] })), false);
  assert.equal(zeroResult('match_resume', ok({ results: [] })), true);
  assert.equal(zeroResult('similar_jobs', ok({ seeds: [{}], results: [] })), true);
  assert.equal(zeroResult('similar_jobs', ok({ seeds: [{}], results: [{}] })), false);
  assert.equal(zeroResult('get_job', ok({ results: [] })), false, 'only the search tools');
  assert.equal(zeroResult('search_jobs', failed), false);
  assert.equal(zeroResult('search_jobs', { content: [{ type: 'text', text: 'not json' }] }), false);
  assert.equal(zeroResult('search_jobs', { content: [] }), false);
  assert.equal(zeroResult('search_jobs', undefined), false);
  assert.equal(zeroResult('search_jobs', ok({ total: 'no' })), false);
});

test('the start line says what is counted, how the words are held, and where the counts go', () => {
  const lines = [];
  const withWords = createCounters({ tools: TOOLS, vocabulary: new Set(['a1', 'a2', 'a3']), now: () => jst(26), log: (line) => lines.push(line) });
  assert.equal(withWords.describe(), 'per day in Japan, in memory and in this log only: conversations by kind of client, calls and empty results of each tool, and words of the requests of the search tools that are in a fixed vocabulary of 3 words, reported from 10 uses a day; nothing is stored for a request, no time of day, no address, no pair of words');
  assert.equal(createCounters({ tools: TOOLS, vocabulary: null, now: () => jst(26), log: () => {} }).describe(), 'per day in Japan, in memory and in this log only: conversations by kind of client, calls and empty results of each tool; words: not counted (no vocabulary); nothing is stored for a request, no time of day, no address');
  assert.match(createCounters({ tools: TOOLS, vocabulary: null, now: () => jst(26), log: () => {}, sink: () => {} }).describe(), /^per day in Japan, in memory, in this log and in the bucket of the operator \(--counts-gcs\): conversations by kind of client/, 'with a sink the start does not say "in this log only"');
});
