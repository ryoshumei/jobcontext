// Run: node --test fields/llm-columns.test.mjs
// The columns of job_fields that the answer of a model fills and the columns that say where it came from, with the words and the bounds of their values (llm-columns.mjs): what the server and
// the test fixtures read of the extraction, as data that loads nothing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ENGAGEMENT, LANGUAGE_LEVELS, LANGUAGE_STATUS, LLM_COLUMNS, MAX_EXPERIENCE_YEARS, MAX_FIXED_OVERTIME_HOURS, PROVENANCE_COLUMNS, REMOTE, SALARY_BOUNDS, SALARY_PERIODS, WORK_AUTH,
} from './llm-columns.mjs';

test('the columns of the answer and of where it came from, with their SQLite types, in the order the table gets them', () => {
  assert.deepEqual(LLM_COLUMNS, [
    ['salary_min_jpy', 'INTEGER'], ['salary_max_jpy', 'INTEGER'], ['salary_period', 'TEXT'], ['fixed_overtime_hours', 'INTEGER'],
    ['ja_requirement', 'TEXT'], ['ja_level', 'TEXT'], ['en_requirement', 'TEXT'], ['en_level', 'TEXT'],
    ['work_auth', 'TEXT'], ['work_location', 'TEXT'], ['remote', 'TEXT'], ['onsite_days_per_week', 'INTEGER'],
    ['required_experience_years', 'INTEGER'], ['engagement', 'TEXT'],
  ]);
  assert.deepEqual(PROVENANCE_COLUMNS, [['llm_model', 'TEXT'], ['llm_prompt_version', 'TEXT'], ['llm_at', 'TEXT']]);
});

test('the words a column holds (unspecified: the posting does not say), and the bounds past which a figure is a slip and not a fact', () => {
  assert.deepEqual(SALARY_PERIODS, ['year', 'month', 'day', 'hour', 'unspecified']);
  assert.deepEqual(LANGUAGE_STATUS, ['required', 'not_required', 'either', 'unspecified']);
  assert.deepEqual(LANGUAGE_LEVELS, ['conversational', 'business', 'native']);
  assert.deepEqual(WORK_AUTH, ['existing_required', 'visa_provided', 'unspecified']);
  assert.deepEqual(REMOTE, ['full', 'hybrid', 'onsite', 'unspecified']);
  assert.deepEqual(ENGAGEMENT, ['in_house', 'client_site', 'client_project', 'unspecified']);
  assert.deepEqual(SALARY_BOUNDS, { year: [1_000_000, 50_000_000], month: [10_000, 2_000_000], day: [1_500, 200_000], hour: [300, 50_000] });
  assert.equal(MAX_FIXED_OVERTIME_HOURS, 100);
  assert.equal(MAX_EXPERIENCE_YEARS, 40);
});

test('the module is data: it imports nothing and reads no file, so that the server and the test fixtures load no prompt and no part of the extraction', () => {
  const source = readFileSync(new URL('./llm-columns.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*import\b|\bimport\s*\(|^\s*export\s[^\n]*\bfrom\s*['"]|readFileSync|import\.meta/m);
});
