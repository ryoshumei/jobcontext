// The job_fields table of the SQLite file of the postings (nothing here imports node:sqlite: the callers hand in the database handle, as the loader of the postings does, a step of the operator's
// pipeline that is not in this repository). The rules that fill the columns (the field build and its readings of the text) are steps of that pipeline as well.
//
// One row per posting, keyed like jobs, (hojin_bango, final_url). The key is all the table starts with: every family of fields adds its own columns with
// ALTER TABLE ADD COLUMN and fills only those, so the families never meet and none needs the others to be rebuilt. Layer 4 so far:
//
//   employment_types     JSON array of what the posting offers, in this order: regular, contract, part_time, dispatch, outsourcing, intern, other; '[]' = looked at and
//                        unspecified, NULL = not looked at (a row that another family made first)
//                          SELECT ... WHERE EXISTS (SELECT 1 FROM json_each(employment_types) WHERE value = 'part_time')
//   employment_source    where it came from: 'raw' (jobs.employment_type), 'title' or 'text'; NULL when unspecified
//   employment_evidence  the value or the line it rests on (at most 120 characters)
//   part_time_only       1 when employment_types is exactly ["part_time"], else 0 (also for a posting not looked at, and always for a list page, jobs.page_type = 'jd_list',
//                        which covers several postings): what the vector build filters on
//
// and the location (read by the field build):
//
//   prefectures          JSON array of the prefectures the posting is in: canonical names with the suffix (北海道, 東京都, 京都府, 神奈川県 ...) in JIS order; '[]' = looked at and none
//                        found, NULL = not looked at
//                          SELECT ... WHERE EXISTS (SELECT 1 FROM json_each(prefectures) WHERE value = '東京都')
//   location_scope       JSON array of some of 'overseas', 'nationwide', 'remote'; '[]' when none applies, NULL = not looked at
//   location_source      where the prefectures or the flags came from: 'work_location' (what the extraction read as the workplace, Layer 4), 'location' (the column of the source of the
//                        posting) or 'text' (the workplace section of the text of the posting, read by rules of the field build); NULL when it names none
//   estimated_prefecture the prefecture of the head office of the company (companies.location), for a posting that names no prefecture and no flag; NULL for the others. An ESTIMATE, not a
//                        place: it is not in prefectures nor in job_prefectures, and the server uses it only for include_unstated
//
// and the monthly overtime (read by the field build):
//
//   monthly_overtime_hours  INTEGER: the average monthly overtime the posting states, in whole hours (a range gives its upper end); 0 when it says there is none (残業なし);
//                        NULL when it states none, or only hours that are not worked (固定残業 / みなし残業 N時間分), an income example, a legal limit or a busy season
//                          SELECT ... WHERE monthly_overtime_hours <= 20          (NULL is left out: not stated)
//   monthly_overtime_scope  TEXT: 'company' when that figure is the average of the whole company (全社平均), NULL otherwise (the figure is the job's or a team's)
//
// and the correction of the model's remote work by the text (read by the field build):
//
//   remote_fix           TEXT: JSON {from, line, where, llm_at} when the field build corrected remote (the model's hybrid or onsite) to 'full' because the text says fully remote in so many words:
//                        the model's value, the line, where it stood, and the llm_at of the model's answer that it is a correction of; NULL otherwise. The same column holds the guard on an onsite that no
//                        line of the text stands behind (added after a review of a sample of postings): {from: 'onsite', to: 'unspecified', line: null, where: 'no in-office-only statement', llm_at} ('to' is there for the guards only; a fix to 'full' has none). So does the guard on a hybrid that only a remote-work allowance or a benefit item stands behind: {from: 'hybrid', to: 'unspecified', line: the first such line, where: 'only an allowance or a benefit item names remote work', llm_at}. job_fields.remote holds the corrected value, so
//                        that every reader gets it; the model's own answer is in job_llm_raw, and the build reads `from` back when the text no longer says it
//                          SELECT ... WHERE remote_fix IS NOT NULL
//
// and the correction of the model's day rate by the text (read by the field build):
//
//   salary_fix           TEXT: JSON {from: {min, max, period}, to: 'unspecified', line, where, llm_at} when the field build set the model's day rate aside because the text shows the amount to be paid per
//                        visit or per task (an amount for each visit, or so much 円/回; pay per night shift is a day rate and stays): salary_min_jpy and salary_max_jpy are then NULL and salary_period
//                        is 'unspecified', exactly as for a posting with no salary; `from` is the model's value, `line` the line it rests on, llm_at the answer of the model that it is a correction of; NULL otherwise
//                          SELECT ... WHERE salary_fix IS NOT NULL
//   salary_source        TEXT: JSON {model, version, at, was: {min, max, period}} when the extraction (its salary-only pass) wrote salary_min_jpy, salary_max_jpy and salary_period from the answer of ANOTHER model or prompt
//                        version than the one that owns the other columns (llm_model, llm_prompt_version, llm_at stay the owner's): the model and prompt version of the answer, the time of the answer, and the
//                        salary that it replaced (the first one, whatever number of times it was written); NULL otherwise. A reparse of the owner's answers does not write the salary back while it is set
//                          SELECT ... WHERE salary_source IS NOT NULL
//
// and the correction of the model's Japanese requirement by the text (read by the field build):
//
//   ja_fix               TEXT: JSON {from, level, en_from, en_level, to: 'unspecified', line, where, llm_at} when the field build set a model's japanese (ja_requirement) not_required or either to unspecified because no
//                        line of the text stands behind it: not_required needs a line that says of Japanese that it is not needed (日本語不問, Japanese: Not required), and a line about languages in general (必要言語・レベル
//                        特になし, 語学力:不問) is none; either needs a line that names Japanese as one of the languages that will do, with English (日本語または英語). ja_level is then NULL, as for any unspecified.
//                        An either is a statement about both languages: the English either that goes with a Japanese either that is set back is set back too, en_requirement is then unspecified and en_level NULL, and
//                        en_from and en_level of the JSON are the model's values (they are not there when the English was left as it was: always for a not_required, whose general language line does mean that no English is needed).
//                        `from` is the model's value, `level` the model's ja_level, `line` the line about languages in general that the model most likely read (or, for an either, the first line that asks for a language;
//                        NULL when there is none), `where` why ('only a line about languages in general', 'no line about Japanese', 'no line names Japanese as one of the languages that will do'),
//                        llm_at the answer of the model that it is a correction of; NULL otherwise. The model's own answer is in job_llm_raw, and the build reads `from` (and en_from) back when the text no longer needs the guard
//                          SELECT ... WHERE ja_fix IS NOT NULL
//
// and the side table job_prefectures (hojin_bango, final_url, prefecture): one row per posting and prefecture, the key is all three columns, indexed by prefecture. It says what
// the prefectures column says and is written in the same transaction; a filter by prefecture joins it, because json_each cannot use an index.
//
// Nothing in the loaders of the main database touches the table, so loading Layer 3 again keeps it; the field build runs afterwards to cover the new postings.
export const EMPLOYMENT_COLUMNS = [
  ['employment_types', 'TEXT'],
  ['employment_source', 'TEXT'],
  ['employment_evidence', 'TEXT'],
  ['part_time_only', 'INTEGER NOT NULL DEFAULT 0'],
];
export const LOCATION_COLUMNS = [
  ['prefectures', 'TEXT'],
  ['location_scope', 'TEXT'],
  ['location_source', 'TEXT'],
  ['estimated_prefecture', 'TEXT'],
];
export const OVERTIME_COLUMNS = [['monthly_overtime_hours', 'INTEGER'], ['monthly_overtime_scope', 'TEXT']];
export const REMOTE_COLUMNS = [['remote_fix', 'TEXT']];
export const LANGUAGE_COLUMNS = [['ja_fix', 'TEXT']]; // the model's japanese that no line of the text stands behind (the field build's reading of the languages)
export const SALARY_COLUMNS = [['salary_fix', 'TEXT'], ['salary_source', 'TEXT']]; // the model's day rate that the text shows to be pay per visit (the field build's reading of the salary); where a salary written alone comes from (the extraction's salary-only pass)

// Adds the columns [[name, definition], ...] that the table lacks (ALTER TABLE cannot add a NOT NULL column without a default). A column that is there is left as it is.
export function addColumns(db, columns) {
  const have = new Set(db.prepare("SELECT name FROM pragma_table_info('job_fields')").all().map((c) => c.name));
  for (const [name, definition] of columns) if (!have.has(name)) db.exec(`ALTER TABLE job_fields ADD COLUMN ${name} ${definition}`);
}

export function createJobFieldsTable(db) {
  db.exec('CREATE TABLE IF NOT EXISTS job_fields (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url))');
  addColumns(db, EMPLOYMENT_COLUMNS);
  addColumns(db, LOCATION_COLUMNS);
  addColumns(db, OVERTIME_COLUMNS);
  addColumns(db, REMOTE_COLUMNS);
  addColumns(db, SALARY_COLUMNS);
  addColumns(db, LANGUAGE_COLUMNS);
  db.exec(`CREATE TABLE IF NOT EXISTS job_prefectures (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, prefecture TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url, prefecture)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS job_prefectures_prefecture ON job_prefectures (prefecture)`);
}

// The statement that writes the columns `names` of one row, (hojin_bango, final_url, ...values), and nothing else: a row that is there keeps its other columns, so every
// family of fields writes its own through this and the families do not meet.
export function upsertColumns(db, names) {
  return db.prepare(`INSERT INTO job_fields (hojin_bango, final_url, ${names.join(', ')}) VALUES (?, ?, ${names.map(() => '?').join(', ')})
    ON CONFLICT (hojin_bango, final_url) DO UPDATE SET ${names.map((n) => `${n} = excluded.${n}`).join(', ')}`);
}
export const employmentUpsert = (db) => upsertColumns(db, EMPLOYMENT_COLUMNS.map(([name]) => name));

// (hojin_bango, final_url, prefectures) replaces the job_prefectures rows of one posting by one row per prefecture: the side table stays in step with job_fields.prefectures.
export function prefectureWriter(db) {
  const drop = db.prepare('DELETE FROM job_prefectures WHERE hojin_bango = ? AND final_url = ?');
  const add = db.prepare('INSERT INTO job_prefectures (hojin_bango, final_url, prefecture) VALUES (?, ?, ?)');
  return (hojin_bango, final_url, prefectures) => {
    drop.run(hojin_bango, final_url);
    for (const prefecture of prefectures) add.run(hojin_bango, final_url, prefecture);
  };
}
