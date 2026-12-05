// Run: node --test mcp/posting-order.test.mjs
// The order of a list (posting-rules.mjs orderPostings) was made faster for lists of 128,000 postings (the speed gate of the operator): the turns of the neutral order are kept apart as they are made and each is sorted by itself, instead
// of one sort over every entry. The order must be the one it always was. Here the first version of the function is kept as the REFERENCE, and the two are compared on made-up lists with every kind of case: companies with
// one posting and with many, dates that are missing, malformed, or after the day the posting was fetched, two postings of a company that tie on everything but the URL or the rowid, two companies with the same hash.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { annualYen, companyHash, orderPostings, postedDate, SORTS } from './posting-rules.mjs';

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// the first version, as it was before the change
function referenceNeutral(rows) {
  const byCompany = new Map();
  for (const row of rows) {
    const list = byCompany.get(row.hojin_bango);
    if (list) list.push(row); else byCompany.set(row.hojin_bango, [row]);
  }
  const entries = [];
  for (const [company, list] of byCompany) {
    const hash = companyHash(company);
    list.map((row) => ({ row, date: postedDate(row) }))
      .sort((a, b) => (a.date === null) - (b.date === null) || -compare(a.date, b.date) || compare(a.row.final_url, b.row.final_url) || compare(a.row.rid, b.row.rid))
      .forEach((entry, turn) => entries.push({ ...entry, turn, hash, company }));
  }
  return entries.sort((a, b) => a.turn - b.turn || a.hash - b.hash || compare(a.company, b.company));
}
function referenceOrder(rows, { sort, years, keepOrder = false } = {}) {
  const entries = keepOrder ? rows.map((row) => ({ row, date: postedDate(row) })) : referenceNeutral(rows);
  if (sort === 'newest') {
    entries.sort((a, b) => (a.date === null) - (b.date === null) || -compare(a.date, b.date));
  } else if (sort === 'salary') {
    for (const entry of entries) {
      const { salary_period: period, salary_min_jpy: min, salary_max_jpy: max } = entry.row;
      entry.bottom = annualYen(period, min ?? max);
      entry.top = annualYen(period, max ?? min);
      entry.group = entry.bottom === null ? 2 : period === 'month' || period === 'year' ? 0 : 1;
      entry.maxOnly = min == null ? 1 : 0;
    }
    entries.sort((a, b) => a.group - b.group || (a.group === 2 ? 0 : a.maxOnly - b.maxOnly || b.bottom - a.bottom || (b.top ?? 0) - (a.top ?? 0)));
  } else if (sort === 'experience_fit') {
    for (const entry of entries) {
      const stated = entry.row.required_experience_years;
      entry.fit = Number.isInteger(stated) ? (stated <= years ? [0, years - stated] : [1, stated - years]) : [0, years + 1];
    }
    entries.sort((a, b) => a.fit[0] - b.fit[0] || a.fit[1] - b.fit[1]);
  }
  return entries.map((entry) => entry.row.rid);
}

// a small generator with a seed, so that a failure can be run again
function random(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PERIODS = ['month', 'year', 'day', 'hour', null, 'unspecified'];
// The companies are made-up numbers in the form of the tree's, 0999, five zeros and four digits (the block 4101 to 4998 of these tests), so that no number made here is a real one;
// each list draws its own, without repeats, in an order of its seed. The neutral order goes by their hashes, and two of them share a hash by chance only.
const COMPANY_NUMBERS = Array.from({ length: 898 }, (_, i) => `099900000${4101 + i}`);
function listOf(seed, size) {
  const rnd = random(seed), pick = (items) => items[Math.floor(rnd() * items.length)];
  const pool = [...COMPANY_NUMBERS];
  const companies = Array.from({ length: Math.min(pool.length, Math.max(1, Math.floor(size / 4))) }, (_, i) => { // a quarter of the postings, as many as the block holds at most
    const j = i + Math.floor(rnd() * (pool.length - i)); // one draw a company, as before, so that the rest of a list comes from the seed as it did
    [pool[i], pool[j]] = [pool[j], pool[i]];
    return pool[i];
  });
  const rows = [];
  for (let rid = 1; rid <= size; rid++) {
    const company = rnd() < 0.5 ? pick(companies.slice(0, 3)) : pick(companies); // a few companies have many postings, most have one or two
    const day = (n) => `2026-${String(1 + Math.floor(n / 28)).padStart(2, '0')}-${String(1 + (n % 28)).padStart(2, '0')}`;
    const posted = pick([null, null, 'not a date', day(Math.floor(rnd() * 120)), day(Math.floor(rnd() * 120)), `${day(Math.floor(rnd() * 120))}T09:00:00+09:00`, '2030-01-01']);
    const fetched = pick([null, '2026-04-30T00:00:00Z', '2026-06-30T00:00:00Z', 'garbage', '2026-12-31T00:00:00Z']);
    rows.push({
      rid: Math.floor(rnd() * 1e9) + rid, hojin_bango: company, final_url: `https://example.test/${pick(['a', 'b', 'c'])}/${Math.floor(rnd() * 50)}`, date_posted: posted, fetched_at: fetched,
      salary_period: pick(PERIODS), salary_min_jpy: pick([null, 200000, 300000, 4000000, 1500]), salary_max_jpy: pick([null, 500000, 6000000, 2000]), required_experience_years: pick([null, 0, 1, 3, 5, 10]),
    });
  }
  return rows;
}

test('the order of a list is the order of the first version: the neutral order, every sort, and a list that is ranked already, on made-up lists of every kind', () => {
  for (const [seed, size] of [[1, 0], [2, 1], [3, 2], [4, 7], [5, 40], [6, 300], [7, 1500], [8, 1500], [9, 6000]]) {
    const rows = listOf(seed, size);
    for (const options of [{}, { sort: 'newest' }, { sort: 'salary' }, { sort: 'experience_fit', years: 2 }, { sort: 'experience_fit', years: 0 }, { sort: 'newest', keepOrder: true }]) {
      assert.deepEqual(orderPostings(rows, options), referenceOrder(rows, options), `seed ${seed}, ${size} postings, ${JSON.stringify(options)}`);
    }
    const some = rows.filter((_, i) => i % 3 !== 1); // a part of the list, in another order of arrival
    assert.deepEqual(orderPostings([...some].reverse(), {}), referenceOrder([...some].reverse(), {}), `seed ${seed}: a part of the list, reversed`);
  }
  assert.deepEqual(SORTS, ['salary', 'newest', 'experience_fit']);
});

test('the neutral order does not depend on the order the rows come in, and a longer page starts with the shorter one', () => {
  const rows = listOf(11, 800);
  const first = orderPostings(rows, {});
  assert.deepEqual(orderPostings([...rows].reverse(), {}), first, 'reversed');
  assert.deepEqual(orderPostings([...rows].sort((a, b) => compare(a.final_url, b.final_url)), {}), first, 'sorted by URL');
  assert.equal(new Set(first).size, rows.length, 'each posting once');
  // the first turn: one posting of each company, the companies in the order of their hashes
  const companies = new Set(rows.map((row) => row.hojin_bango));
  const byRid = new Map(rows.map((row) => [row.rid, row]));
  const firstTurn = first.slice(0, companies.size).map((rid) => byRid.get(rid).hojin_bango);
  assert.equal(new Set(firstTurn).size, companies.size, 'the first turn names every company once');
  assert.deepEqual(firstTurn.map(companyHash), [...firstTurn.map(companyHash)].sort((a, b) => a - b), 'in the order of the hashes');
});
