// The hand-written company profiles of the sample (companies.json): every company is invented, and the file says so in the shape the generator reads.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ALIAS_KINDS, MIN_ALIAS_CHARS, aliasKey } from '../mcp/company-names.mjs';
import { COMPANY_TAGS } from '../mcp/fields.mjs';
import { prefectureName } from '../mcp/prefectures.mjs';
import { JSIC_DIVISIONS, LEGAL_FORMS } from '../mcp/build-company-facts.mjs';

const { companies } = JSON.parse(readFileSync(new URL('./companies.json', import.meta.url), 'utf8'));

// a host is on a domain that is reserved for examples (RFC 2606, and the .jp names JPRS keeps for the purpose)
const RESERVED = /(?:^|\.)(?:example\.com|example\.jp|example\.co\.jp|example)$/;
const reserved = (url) => RESERVED.test(new URL(url).hostname);

test('there are 24 companies, each with a key, a name and a legal form of its own', () => {
  assert.equal(companies.length, 24);
  assert.equal(new Set(companies.map((c) => c.key)).size, 24);
  assert.equal(new Set(companies.map((c) => c.name)).size, 24);
  for (const c of companies) {
    assert.match(c.key, /^[a-z]+$/, c.key);
    assert.ok(LEGAL_FORMS[c.legal_form], `${c.key}: legal form ${c.legal_form}`);
    const form = LEGAL_FORMS[c.legal_form];
    assert.ok(c.name.startsWith(form) || c.name.endsWith(form), `${c.key}: ${c.name} carries ${form}`);
  }
});

test('every corporate number is 0999, five zeros and a four-digit counter: no real 法人番号 starts with 0 (its check digit is 1 to 9), and such a number shares at most eight digits in a row with one', () => {
  assert.equal(new Set(companies.map((c) => c.hojin_bango)).size, 24);
  for (const c of companies) assert.match(c.hojin_bango, /^099900000\d{4}$/, c.key);
});

test('every address is in a real prefecture, and the head office is one of the offices', () => {
  for (const c of companies) {
    assert.ok(c.offices[c.head_office], `${c.key}: the head office is one of its offices`);
    for (const [key, office] of Object.entries(c.offices)) {
      assert.match(key, /^[a-z]+$/);
      assert.equal(prefectureName(office.prefecture), office.prefecture, `${c.key}.${key}: ${office.prefecture} is a canonical prefecture`);
      assert.ok(office.city && office.street && office.label, `${c.key}.${key}: city, street and label`);
    }
  }
});

test('every web address is on a reserved domain', () => {
  for (const c of companies) {
    for (const url of [c.site, c.careers]) assert.ok(reserved(url), `${c.key}: ${url}`);
  }
});

test('the reading is katakana, and the site label and the English name make aliases the server would keep', () => {
  assert.deepEqual([...ALIAS_KINDS].sort(), ['kana', 'name_en', 'site']);
  for (const c of companies) {
    assert.match(c.kana, /^[゠-ヿ]+$/, c.key);
    const label = new URL(c.site).hostname.replace(/^www\./, '').split('.')[0];
    assert.ok(aliasKey(label).length >= MIN_ALIAS_CHARS, `${c.key}: ${label}`);
    if (c.name_en !== null) assert.match(c.name_en, /^[A-Z][A-Za-z ]+ (?:Co\., Ltd\.|Inc\.|LLC)$/, c.key);
  }
});

test('the industry is a division of the Japan Standard Industrial Classification and the type a tag of the server', () => {
  const untagged = companies.filter((c) => c.type === null);
  assert.equal(untagged.length, 1, 'one company is not judged, as some are in the real data');
  for (const c of companies) {
    assert.ok(JSIC_DIVISIONS[c.industry], `${c.key}: ${c.industry}`);
    if (c.type === null) continue;
    assert.ok(COMPANY_TAGS.includes(c.type.tag), `${c.key}: ${c.type.tag}`);
    if (c.type.secondary !== null) assert.ok(COMPANY_TAGS.includes(c.type.secondary), c.key);
  }
});

test('the company figures are plausible: employees, capital, days and a summary of at most 400 characters', () => {
  for (const c of companies) {
    assert.ok(Number.isInteger(c.employees) && c.employees >= 30 && c.employees <= 5000, c.key);
    if (c.employees_by_sex) assert.ok(c.employees_by_sex.men + c.employees_by_sex.women > 0, c.key);
    assert.ok(Number.isInteger(c.capital_yen) && c.capital_yen >= 1_000_000, c.key);
    assert.match(c.established, /^(?:19|20)\d{2}-\d{2}-\d{2}$/, c.key);
    assert.ok(c.summary.length >= 40 && c.summary.length <= 400, `${c.key}: summary of ${c.summary.length}`);
  }
});
