// rows.mjs: the sample data as the rows of insertFixture (mcp/testdb.mjs), the seam the build of the sample database uses. The tables it makes are the ones the server reads, and each says
// it is there in the way the server asks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { companyFactsInfo } from '../mcp/company-facts.mjs';
import { companyTagsInfo, fieldsInfo, layer4Info, placesInfo } from '../mcp/fields.mjs';
import { flagsInfo } from '../mcp/flags.mjs';
import { DatabaseSync, insertFixture, skip } from '../mcp/testdb.mjs';
import { closedTextInfo, validThroughInfo } from '../mcp/valid-through.mjs';
import { fixtureRows, readSample } from './rows.mjs';

test('the sample is read back from data/ whole', () => {
  const sample = readSample();
  assert.equal(sample.companies.length, 24);
  assert.equal(sample.postings.length, sample.fields.length);
  for (const key of ['meta', 'aliases', 'exclusions', 'valid_through', 'closed_text', 'flags']) assert.ok(key in sample.tables, key);
});

test('insertFixture takes the rows and makes every table the server reads', { skip }, () => {
  const sample = readSample();
  const rows = fixtureRows(sample);
  const db = new DatabaseSync(':memory:');
  insertFixture(db, rows);
  const n = (sql) => db.prepare(sql).get().n;
  assert.equal(n('SELECT count(*) AS n FROM companies'), 24);
  assert.equal(n('SELECT count(*) AS n FROM careers'), 24);
  assert.equal(n('SELECT count(*) AS n FROM jobs'), sample.postings.length);
  assert.equal(n('SELECT count(*) AS n FROM jobs WHERE ai_restricted = 1'), sample.postings.filter((p) => p.ai_restricted === 1).length);
  assert.equal(n("SELECT count(*) AS n FROM jobs WHERE page_type = 'jd_list'"), sample.postings.filter((p) => p.page_type === 'jd_list').length);
  assert.equal(n('SELECT count(*) AS n FROM job_fields'), sample.postings.length);
  assert.equal(n('SELECT count(*) AS n FROM job_fields WHERE part_time_only = 1'), sample.fields.filter((f) => f.employment.join() === 'part_time' && sample.postings.find((p) => p.url === f.url).page_type === 'jd').length);
  assert.equal(n('SELECT count(*) AS n FROM job_fields WHERE llm_at IS NOT NULL'), sample.fields.filter((f) => f.extracted !== null).length);
  assert.equal(n('SELECT count(*) AS n FROM job_prefectures'), sample.fields.reduce((sum, f) => sum + f.place.prefectures.length, 0));
  assert.equal(n('SELECT count(*) AS n FROM job_fields WHERE estimated_prefecture IS NOT NULL'), sample.fields.filter((f) => f.place.estimated !== null).length);
  assert.equal(n("SELECT count(*) AS n FROM job_fields WHERE location_source = 'text'"), sample.fields.filter((f) => f.place.source === 'text').length);
  assert.equal(n('SELECT count(*) AS n FROM job_fields WHERE monthly_overtime_scope = \'company\''), sample.fields.filter((f) => f.extracted?.monthly_overtime_scope === 'company').length);
  assert.equal(n('SELECT count(*) AS n FROM company_tags'), sample.companies.filter((c) => c.company_type !== null).length);
  assert.equal(n('SELECT count(*) AS n FROM gbiz_raw WHERE section = \'basic\''), 24);
  assert.equal(n('SELECT count(*) AS n FROM company_aliases'), sample.tables.aliases.length);
  assert.equal(n('SELECT count(*) AS n FROM job_exclusions'), sample.tables.exclusions.length);
  assert.equal(n('SELECT count(*) AS n FROM job_valid_through'), sample.tables.valid_through.length);
  assert.equal(n('SELECT count(*) AS n FROM job_closed_text'), sample.tables.closed_text.length);
  assert.equal(n('SELECT count(*) AS n FROM job_flags'), sample.tables.flags.length);
  assert.equal(n('SELECT count(*) AS n FROM company_facts'), sample.facts.length);

  assert.equal(fieldsInfo(db).available, true);
  const layer4 = layer4Info(db);
  assert.deepEqual({ available: layer4.available, optional: layer4.optional, shown: layer4.shown, provenance: layer4.provenance },
    { available: true, optional: ['required_experience_years', 'engagement'], shown: ['monthly_overtime_hours', 'monthly_overtime_scope'], provenance: true });
  assert.deepEqual(placesInfo(db), { available: true, reason: null, source: true, estimates: true });
  assert.deepEqual(companyTagsInfo(db), { available: true, reason: null, secondary: true });
  assert.equal(flagsInfo(db).available, true);
  assert.equal(companyFactsInfo(db).available, true);
  assert.equal(validThroughInfo(db).available, true);
  assert.equal(closedTextInfo(db).available, true);
  db.close();
});

test('a posting reads back as the server stores it: its key, its text and its extracted fields', { skip }, () => {
  const sample = readSample();
  const db = new DatabaseSync(':memory:');
  insertFixture(db, fixtureRows(sample));
  const posting = sample.postings.find((p) => sample.fields.find((f) => f.url === p.url).extracted?.salary_period === 'year');
  const extracted = sample.fields.find((f) => f.url === posting.url).extracted;
  const row = db.prepare('SELECT j.title, j.text, j.employment_type, j.date_posted, f.salary_min_jpy, f.salary_period, f.remote, f.engagement FROM jobs j JOIN job_fields f USING (hojin_bango, final_url) WHERE j.final_url = ?').get(posting.url);
  assert.deepEqual({ ...row }, {
    title: posting.title, text: posting.text, employment_type: posting.employment_type, date_posted: posting.date_posted,
    salary_min_jpy: extracted.salary_min_jpy, salary_period: 'year', remote: extracted.remote, engagement: extracted.engagement,
  });
  db.close();
});
