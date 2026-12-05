// The sample data (data/, written by generate.mjs) read back, and turned into the rows that mcp/testdb.mjs insertFixture takes, table by table: the seam that the build of the sample
// database stands on. Nothing here works anything out: every value is the one the files hold, but for the two counts of the company facts (rows and companies) that their table's description
// carries, as build-company-facts.mjs writes them, so that the server says how many there are when it starts.
//
//   readSample(dir)      -> {companies, postings, fields, facts, tables}: the five files of data/, parsed
//   fixtureRows(sample)  -> {companies, jobs, fields, layer4, places, companyTags, flags, gbiz, aliases, exclusions, companyFacts, validThrough, closedText}: insertFixture's options
//
// The code is under the Apache License 2.0; the data it reads under CC BY 4.0 (README.md).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DATA = new URL('./data/', import.meta.url);

export function readSample(dir = DATA) {
  const base = dir instanceof URL ? dir : pathToFileURL(dir.endsWith('/') ? dir : `${dir}/`);
  const text = (name) => readFileSync(new URL(name, base), 'utf8');
  const jsonl = (name) => text(name).trimEnd().split('\n').map((line) => JSON.parse(line));
  return {
    companies: jsonl('companies.jsonl'), postings: jsonl('postings.jsonl'), fields: jsonl('fields.jsonl'), facts: jsonl('company-facts.jsonl'), tables: JSON.parse(text('tables.json')),
  };
}

export function fixtureRows({ companies, postings, fields, facts, tables } = readSample()) {
  const byUrl = (rows, value) => Object.fromEntries(rows.map((row) => [row.url, value(row)]));
  return {
    // [hojin_bango, name, employees, company_url, shokuba_url, careers site_url, careers site_final_url]
    companies: companies.map((c) => [c.hojin_bango, c.name, c.employees, c.company_url, null, c.site_url, c.site_final_url]),
    // [hojin_bango, url (= final_url), source, title, location, employment_type, date_posted, text, extra]
    jobs: postings.map((p) => [p.hojin_bango, p.url, p.source, p.title, p.location, p.employment_type, p.date_posted, p.text, { page_type: p.page_type, ai_restricted: p.ai_restricted, fetched_at: p.fetched_at, json_ld: p.json_ld }]),
    fields: byUrl(fields, (f) => f.employment),
    layer4: byUrl(fields.filter((f) => f.extracted !== null), (f) => f.extracted),
    places: byUrl(fields, (f) => ({ prefectures: f.place.prefectures, scope: f.place.scope, source: f.place.source, estimated: f.place.estimated })),
    companyTags: Object.fromEntries(companies.filter((c) => c.company_type !== null).map((c) => [c.hojin_bango, [c.company_type.tag, c.company_type.secondary]])),
    gbiz: Object.fromEntries(companies.map((c) => [c.hojin_bango, { kana: c.kana, name_en: c.name_en }])),
    aliases: tables.aliases.map((a) => [a.hojin_bango, a.alias, a.kind]),
    exclusions: tables.exclusions.map((x) => [x.hojin_bango, x.final_url, x.reason]),
    validThrough: tables.valid_through.map((v) => [v.hojin_bango, v.final_url, v.valid_through]),
    closedText: tables.closed_text.map((c) => [c.hojin_bango, c.final_url, c.notice]),
    flags: Object.fromEntries(tables.flags.map((f) => [f.final_url, { new_grad: f.new_grad, asks_experience: f.asks_experience }])),
    companyFacts: {
      rows: facts.map((f) => ({ hojin_bango: f.hojin_bango, source: f.source, as_of: f.as_of, updated: f.updated, items: f.items })),
      meta: { rows: facts.length, companies: new Set(facts.map((f) => f.hojin_bango)).size },
    },
  };
}
