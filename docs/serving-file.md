# The database the server serves

The server answers from one SQLite file, which it opens read-only (`--db <file>`). This page is for anyone who wants to serve data of their own: the tables and columns the server reads, which tool needs which, what the server does when one is missing, how the sample's builder makes a file, and the builders in this repository. The module named beside each table says more.

## Two kinds of file

- A **main file** holds the postings and the tables made from them; the builders below read it and add to it. [sample/build.mjs](../sample/build.mjs) makes one, and the server serves it as it is.
- A **serving file** is a main file cut down to what the server reads, made by [mcp/build-serving.mjs](../mcp/build-serving.mjs). It has the table `serving_meta`, which says what it holds and what was left out.

The server reads both.

## The tables every file needs

The server does not start without these three tables and their columns, and its message names what is missing.

`jobs`, one row a posting, keyed by `(hojin_bango, final_url)`. `createJobsTables` in [mcp/jobs-table.mjs](../mcp/jobs-table.mjs) makes the table with its trigram index.

| Column | What it holds |
| --- | --- |
| `hojin_bango` | the company of the posting: in the data of jobContext, its 13-digit corporate number (法人番号). With `final_url` it makes the id of a posting: `<hojin_bango>-<the first 12 hex characters of the SHA-256 of final_url>` ([mcp/ids.mjs](../mcp/ids.mjs)) |
| `final_url` | the address of the posting, shown as its `url` |
| `source` | the collector the posting came from; the `sources` argument of the tools filters on it |
| `page_type` | `jd` for one posting; `jd_list` for a careers page that lists several openings, which is ranked last and labelled unless [fields/page-kind.mjs](../fields/page-kind.mjs) finds that it is one posting after all |
| `title`, `location`, `employment_type` | as the page writes them |
| `date_posted` | the day the page says the posting was posted (`YYYY-MM-DD`); `sort: newest` uses it unless it is later than `fetched_at` |
| `text` | the text of the posting: it is searched, quoted in snippets and given by `get_job` |
| `fetched_at` | when the posting was collected, as an ISO time; shown as its day (`fetched`) |
| `text_truncated` | 1 when the collector cut the text at its size limit |
| `ai_restricted` | 1 when the site bars AI crawlers, 0 when it does not. Where restricted postings are not served (`--ai-restricted exclude`), NULL counts as restricted |

`companies`, one row a company.

| Column | What it holds |
| --- | --- |
| `hojin_bango` | the key |
| `name` | shown with every result, and matched by the `company` argument |
| `employee_number` | shown with the company. The server takes it for a value of gBizINFO and shows that source's credit line with it (unless the file is marked as fictional): leave it NULL unless it comes from gBizINFO |
| `company_url` | the registered homepage: the first choice for the company's `site_url` |
| `shokuba_url` | the homepage しょくばらぼ gives: the second choice |

`careers`, one row a company: `hojin_bango`, and `site_url` and `site_final_url`, the careers site that was found for it, which is the company's `site_url` when it has no homepage.

A main file also needs `jobs_fts`, the trigram index over `jobs.title` and `jobs.text` that `createJobsTables` makes and its triggers keep up to date. A serving file has none: it is searched through the search index only.

## The optional tables

Every other table is optional. Without one, the server starts all the same, its log says what is missing, and the tools leave out what would need it: an argument is not offered, or a field is not shown. A table that is there but lacks a column it needs counts as missing, with two exceptions that stop the start instead: `job_exclusions`, whose postings would otherwise be served, and `dataset_meta`.

| Table | What the tools get from it | Made by |
| --- | --- | --- |
| `job_fields`: `hojin_bango`, `final_url`, `employment_types` (a JSON list of `regular`, `contract`, `part_time`, `dispatch`, `outsourcing`, `intern`, `other`), `part_time_only` (1 or 0) | the `employment` argument, the employment types of each result, and the rule that hides postings that offer nothing but part-time work (`--part-time-only`) | a step of the operator's pipeline, not in this repository. [fields/db.mjs](../fields/db.mjs) makes the table (`createJobFieldsTable`, `employmentUpsert`), and [fields/employment.mjs](../fields/employment.mjs) reads the types from a page (`classifyEmployment`) |
| the extracted columns of `job_fields`: `salary_min_jpy`, `salary_max_jpy`, `salary_period`, `fixed_overtime_hours`, `ja_requirement`, `ja_level`, `en_requirement`, `en_level`, `work_auth`, `work_location`, `remote`, `onsite_days_per_week`; and, when they are there, `required_experience_years`, `engagement`, `monthly_overtime_hours`, `monthly_overtime_scope` and `llm_at` | the conditions of `filter_jobs` on pay, overtime, languages, work authorisation, place and remote work (and on experience, on who the work is for and on the average overtime, where their columns are there), the `filter` argument of the other searches, `sort: salary`, and the `extracted` fields of each result. A posting with `llm_at` (or, without that column, a `salary_period`) was read; one with NULL in every column was not (`not_extracted`). [fields/llm-columns.mjs](../fields/llm-columns.mjs) has the words each column may hold | the extraction with a language model, not in this repository |
| `job_fields.prefectures` and `location_scope` (JSON lists), and the table `job_prefectures` (`hojin_bango`, `final_url`, `prefecture`), whose index starts with `hojin_bango`, `final_url`; optionally `location_source` and `estimated_prefecture` | the `prefecture` condition and the places of each result; with `estimated_prefecture`, the head office as an estimate for a posting that names no place | a step of the operator's pipeline; `createJobFieldsTable` makes the columns and the table |
| `company_tags`: `hojin_bango`, `tag` (`product`, `si_contract`, `staffing`, `other_industry`, `unknown`); optionally `secondary`, `evidence`, `model`, `tagged_at` | the `company_type` and `exclude_company_type` conditions, and the type of a company in the results and in `get_company` | a language model in the operator's pipeline, not in this repository |
| `job_flags` (`hojin_bango`, `final_url`, `new_grad`, `asks_experience`) and `job_flags_meta`, whose `version` must be that of the rules in [mcp/posting-rules.mjs](../mcp/posting-rules.mjs) or the one before | the `new_grad` condition, and `new_grad_kind` and `asks_experience` in the results | `mcp/build-serving.mjs`, by those rules: `writeFlags` in [mcp/flags.mjs](../mcp/flags.mjs) works them out for a file and writes the table |
| `job_valid_through` (`hojin_bango`, `final_url`, `valid_through` as `YYYY-MM-DD`) | the flag `valid_through_passed` on a posting whose own deadline has passed | `mcp/build-serving.mjs`, from the JobPosting data of each page (`jobs.json_ld`) |
| `job_closed_text` (`hojin_bango`, `final_url`, `notice`) | the label `closed_in_text` on a posting whose page says that applications are closed; such a posting is ranked after the others | `mcp/build-serving.mjs`, from the texts |
| `job_exclusions` (`hojin_bango`, `final_url`, `reason`, `added_at`), in a main file | postings taken out of service: they are in no answer, and `get_job` of their ids, and a list that names their company, answer a notice with the reason ([mcp/removals.mjs](../mcp/removals.mjs)) | [mcp/exclude-jobs.mjs](../mcp/exclude-jobs.mjs) |
| `job_removals` (`id`, `hojin_bango`, `reason`, `removed_at`), in a serving file | the same notices, for a file that holds none of those postings | `mcp/build-serving.mjs` |
| `company_aliases` (`hojin_bango`, `alias`, `kind`: `kana`, `name_en` or `site`) | the `company` argument also matches the reading of a name, the English name and the name of the website | [mcp/build-aliases.mjs](../mcp/build-aliases.mjs) |
| `company_facts` (`hojin_bango`, `source`, `as_of`, `updated`, `items` as JSON) and `company_facts_meta`, whose `version` must be the one [mcp/company-facts.mjs](../mcp/company-facts.mjs) reads | the facts of `get_company`, by source. Only the sources that module names are read (gBizINFO and しょくばらぼ, under five keys), each item by the ids it lists; a block of another source is left out. Each block carries the credit line and the page of its source, unless the file is marked as fictional | [mcp/build-company-facts.mjs](../mcp/build-company-facts.mjs) |
| `jobs_fold_fts` and `jobs_fold_meta`: the search index | `search_jobs`, and the keywords of `filter_jobs` and `search_by_meaning`, through an index that ignores width, case and the kinds of dash. Without it a main file is searched through `jobs_fts`, which may miss a word written in a mix of widths; a serving file does not start without an index that fits its postings | [mcp/build-index.mjs](../mcp/build-index.mjs) |
| `job_chunks` and `chunk_vectors` (and `vector_sets`): the vectors | `search_by_meaning`, `similar_jobs` and `match_resume`. Without vectors of the model the server embeds with, these three answer that the file has none, and the other tools work | [vectors/build.mjs](../vectors/build.mjs) |
| `serving_meta` | says that the file is a serving file, and what it holds | `mcp/build-serving.mjs` |
| `dataset_meta` | the mark of a file whose data are invented (below) | the builder of such a file |

## Which tool needs what

| Tool | Needs | Uses besides, when the file has them |
| --- | --- | --- |
| `job_search_guide` | the three tables | the counts of the file |
| `search_jobs` | the three tables, and `jobs_fts` or the search index | `job_fields`, `job_prefectures`, `company_tags`, `job_flags`, `company_aliases`, the removals, the flags of closed and expired postings |
| `filter_jobs` | the three tables (a keyword also needs `jobs_fts` or the search index) | the same |
| `search_by_meaning` | vectors of the model the server embeds with, and an embedder that can embed the request | the search index or `jobs_fts`, for its keywords |
| `similar_jobs` | the vectors of every chunk of the postings it starts from, made from their text as it is now; it embeds nothing | — |
| `get_job` | `jobs`, and `companies` for the company | `job_fields`, `job_valid_through`, `job_closed_text`, and the removals for an id that was taken out of service |
| `get_company` | `companies` and `careers` | `company_facts`, `company_aliases`, `company_tags` |

The meaning tools embed with the model the vectors of the file were made with, unless a flag names another: the offline stand-in for a model whose name starts with `fake-`, Vertex AI for any other ([mcp/embedder.mjs](../mcp/embedder.mjs)).

## The mark of invented data

A file whose companies, postings and figures are invented must say so. The mark is a table:

```sql
CREATE TABLE dataset_meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
INSERT INTO dataset_meta (key, value) VALUES ('fictional', 'true');
```

The row (`'fictional'`, `'false'`) says that a file is not marked, and so does a file without the table. Other keys are the builder's own, and the server does not read them. A table that is there and says neither `'true'` nor `'false'` for `fictional` stops the start: a mark that cannot be read is no reason to serve invented data as real ([mcp/store.mjs](../mcp/store.mjs), `readDataset`).

The server serves a marked file like any other, but says so: in its title ("jobContext (fictional sample data)"), in the last sentence of its instructions, in a line of its log at start, and at the start of every answer of a tool. It shows no credit line and no page of gBizINFO or しょくばらぼ, and it writes "(fictional sample)" after every name of a public source, so that no invented figure stands under the name of a real source. `mcp/build-serving.mjs` copies the table into a serving file.

## How the sample's builder makes a file

[sample/build.mjs](../sample/build.mjs) makes the sample database in five steps:

1. [sample/rows.mjs](../sample/rows.mjs) reads the files of `sample/data/` and turns them into the rows that `insertFixture` takes.
2. `insertFixture` in [mcp/testdb.mjs](../mcp/testdb.mjs) makes the tables and fills them.
3. The mark of invented data, with the name and the licence of the data beside it.
4. The vectors of every posting, made by the offline stand-in ([vectors/fake.mjs](../vectors/fake.mjs): model `fake-hash`, 64 dimensions), the restricted postings included, as nothing is sent anywhere.
5. The search index (`buildIndex` of `mcp/build-index.mjs`).

The file is written under a name of its own and renamed when it is whole.

`insertFixture(db, rows)` takes these rows. Each is optional, but `companies` and `jobs` stand in for the test fixture when they are left out, and `layer4` and `places` need `fields`.

| Row | Shape | Table |
| --- | --- | --- |
| `companies` | `[hojin_bango, name, employees, company_url, shokuba_url, careers site_url, careers site_final_url]` | `companies`, `careers` |
| `jobs` | `[hojin_bango, url, source, title, location, employment_type, date_posted, text, extra]`; `extra` may set `page_type`, `ai_restricted`, `fetched_at`, `text_truncated`, `json_ld` | `jobs`, and `jobs_fts` through its triggers |
| `fields` | `{url: [employment types]}`; a posting not listed gets none | `job_fields`, with `part_time_only` by the rule of `fields/employment.mjs` |
| `layer4` | `{url: {column: value}}` | the extracted columns of `job_fields` |
| `places` | `{url: {prefectures, scope, source, estimated}}` | the place columns of `job_fields`, and `job_prefectures` |
| `companyTags` | `{hojin_bango: [tag, secondary]}` | `company_tags` |
| `flags` | `{url: {new_grad, asks_experience}}` | `job_flags` |
| `gbiz` | `{hojin_bango: {kana, name_en}}` | `gbiz_raw`, which `mcp/build-aliases.mjs` reads |
| `aliases` | `[[hojin_bango, alias, kind]]` | `company_aliases` |
| `exclusions` | `[[hojin_bango, final_url, reason]]` | `job_exclusions` |
| `companyFacts` | `[{hojin_bango, source, as_of, updated, items}]` | `company_facts`, `company_facts_meta` |
| `validThrough` | `[[hojin_bango, final_url, 'YYYY-MM-DD']]` | `job_valid_through` |
| `closedText` | `[[hojin_bango, final_url, notice]]` | `job_closed_text` |

`sample/rows.mjs` fills every one of them from the sample's files. A posting without `fetched_at` in `extra` gets the fixture's fixed time.

## A file of your own, step by step

This makes a file with one invented company and one invented posting, marks it, and serves it. Save it as `my-data.mjs` in the top folder of a checkout, after `npm run setup`:

```js
import { DatabaseSync, insertFixture } from './mcp/testdb.mjs';

const url = 'https://www.pevlo-kensetsu.example/jobs/1';
const db = new DatabaseSync('my.sqlite');
insertFixture(db, {
  companies: [['0999000009001', '架空建設株式会社', null, 'https://www.pevlo-kensetsu.example/', null, null, null]],
  jobs: [['0999000009001', url, 'html', '経理スタッフ（月次決算）', '東京都 練馬区', '正社員', '2026-09-01',
    '【仕事内容】\n月次決算と年次決算、税務申告の補助を担当していただきます。\n', { fetched_at: '2026-11-02T09:00:00.000Z' }]],
  fields: { [url]: ['regular'] },
});
db.exec("CREATE TABLE dataset_meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID; INSERT INTO dataset_meta (key, value) VALUES ('fictional', 'true')");
db.close();
```

Then:

```sh
node my-data.mjs
node vectors/build.mjs --db my.sqlite --fake
node mcp/build-index.mjs --db my.sqlite
node mcp/server.mjs --db my.sqlite
```

The second command makes the vectors with the offline stand-in, which sends nothing anywhere; the third makes the search index. The server then says `serving 1 postings from 1 companies in my.sqlite` in its log, and waits for a client. `my-data.mjs` and `my.sqlite` are yours, not the repository's: delete them, or keep them out of a pull request (`npm run scan` reports files it does not know).

The corporate number of an invented company is `0999`, five zeros and four digits, a form that no real one has (a real number does not start with 0), and its web addresses are on a domain reserved for examples (`.example`).

## The builders in this repository

Each takes the file with `--db <file>` and changes only the tables it makes (`mcp/build-serving.mjs` writes a new file instead); `--help` says the rest. The builders of the other names and of the facts, and `mcp/build-serving.mjs`, which does what both do, read the raw tables of the public sources (`gbiz_raw`, `shokuba_raw`, `company_leaders`) where a file has them. The loader of those tables is a step of the operator's pipeline, not in this repository.

| Builder | Makes | From |
| --- | --- | --- |
| [mcp/build-index.mjs](../mcp/build-index.mjs) | the search index: `jobs_fold_fts`, `jobs_fold_meta` | the title and text of every posting, and the fields the tools filter on (restricted or not, company, source, and the employment types of `job_fields`). Run it again when the postings change: a running server notices a new index and uses it if it fits the postings |
| [vectors/build.mjs](../vectors/build.mjs) | the vectors: `job_chunks`, `chunk_vectors`, `vector_sets` | the title and text of every posting, cut into chunks. `--fake` uses the offline stand-in; otherwise Vertex AI, paid by the Google Cloud project given with `--project` or `VECTORS_PROJECT`, with a cap on the cost (`--max-usd`). It does not embed the postings of restricted sites unless `--include-ai-restricted`, nor ever the postings taken out of service |
| [mcp/build-aliases.mjs](../mcp/build-aliases.mjs) | `company_aliases` | the readings and English names in `gbiz_raw`, and the web addresses of `companies` and `careers` |
| [mcp/build-company-facts.mjs](../mcp/build-company-facts.mjs) | `company_facts`, `company_facts_meta` | `gbiz_raw`, `shokuba_raw` and `company_leaders`; a file without them gets no facts |
| [mcp/exclude-jobs.mjs](../mcp/exclude-jobs.mjs) | rows of `job_exclusions` | the hosts, addresses or reasons it is given; `--screen` takes out the pages that the quality gate of [jobs/quality.mjs](../jobs/quality.mjs) finds are no postings |
| [mcp/build-serving.mjs](../mcp/build-serving.mjs) | a serving file, at `--out` | a main file, which it only reads: the postings served by default (`--keep-restricted` and `--keep-hidden` keep more), the columns the server reads, the companies, the places, the types and the vectors; it works out again the other names of the companies, their facts (from the raw tables), the removals, the flags, the deadlines and the closed notices, and builds the search index |

The sample holds its facts as finished rows, not as raw tables, so `mcp/build-serving.mjs` would lose most of them: serve the file that `sample/build.mjs` makes.
