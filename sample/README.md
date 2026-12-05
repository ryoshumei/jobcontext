# Sample data (fictional)

Everything in this folder is invented. The 24 companies, about 200 job postings, every name, corporate number, street, figure and sentence were written for this sample and describe no real company, posting or person. It lets anyone run the jobContext server and all of its tools without the real data, which cannot be published (each posting belongs to the company that wrote it).

- **Companies**: made-up names, readings and English names. Every corporate number (法人番号) is 0999, five zeros and a four-digit counter (0999000001001 to 0999000001024), because no real one starts with 0 (its first digit is a check digit from 1 to 9). The form was chosen so that such a number shares no long run of digits with a real one: measured against the numbers of the operator's data on 2026-12-01, at most eight digits in a row.
- **Places**: real prefectures and cities, invented streets and buildings.
- **Web addresses**: only on domains reserved for examples (`.example`).
- **Postings**: written from scratch in an employer's voice, in Japanese and, for about one in ten, in English; no line is taken from a real posting. The figures of the companies (employees, tenure, overtime and so on) are invented too, although they sit in blocks named after the public sources the server knows.
- **Certifications**: the programmes among the facts (くるみん, えるぼし, ユースエール, 健康経営優良法人 and others) are real, and so are the ministries and the prefecture named as running them; that these companies hold them is invented.
- **No person**: the sample names no representative or other person.

## What is in it

About 200 postings of 24 companies in 12 prefectures and 10 job families (software, IT support, sales, accounting, HR and general affairs, manufacturing, logistics, retail and hospitality, construction, marketing), with every kind of posting the server treats in its own way: careers pages that list several openings, postings of a site that bars AI crawlers, part-time-only postings, postings taken out of service, pages that say applications are closed, a JobPosting whose validThrough has passed, postings for new graduates and interns, and every optional table (company types, other names, facts, flags, places). `data/tables.json` (`meta`) has the exact counts.

| file | what it is |
| --- | --- |
| `companies.json` | the 24 company profiles, written by hand, and for each the openings to write postings for (one short line each) |
| `fragments/ja.json`, `fragments/en.json` | the short pieces of text the postings are made of |
| `generate.mjs` | the generator: seeded, so the same sources always give the same files, byte for byte |
| `data/postings.jsonl` | the postings, as a collector stores a page |
| `data/fields.jsonl` | what is known of each posting: employment types, place, and the fields a model would otherwise read from the text |
| `data/companies.jsonl`, `data/company-facts.jsonl`, `data/tables.json` | the companies, their facts, and the other tables (names, removals, deadlines, closed notices, flags) |
| `rows.mjs` | reads `data/` back as the rows of `insertFixture` (`mcp/testdb.mjs`) |
| `build.mjs` | builds the sample database from `data/` (below) |
| `out/` | where `build.mjs` writes the database; not committed |

## How it is made

```
node sample/generate.mjs            # writes data/ from companies.json and fragments/
node sample/generate.mjs --check    # exit 0 when data/ is what they make, 1 when it is not
```

Each posting is written from slots: its family, level, place, pay, overtime, remote work, languages, visa and years of experience. The same slots are its fields, so no model reads the text afterwards. The tests check that `data/` is what the sources make, byte for byte, that every company is invented and in the shape the generator reads, and that the database below holds what the server reads of it. Run them with `node --test` in this folder.

## The database

```
node sample/build.mjs                                               # writes out/jobcontext-sample.sqlite
node mcp/server.mjs --db sample/out/jobcontext-sample.sqlite   # serves it over stdio
```

`build.mjs` makes a SQLite file that the server serves as it is, from the committed files of `data/`, with no network, no cloud account and no paid call. The file holds:

- the tables the server reads, filled with the rows of `data/` through `insertFixture` (`rows.mjs` turns the files into its rows);
- the mark of invented data: the table `dataset_meta` with the row (`fictional`, `true`). The server then says in its title, its instructions, its log and every answer that the data are fictional, and writes "(fictional sample)" after every name of a public source;
- the vectors of every posting, made by the offline stand-in (model `fake-hash`, 64 dimensions), which the server finds in the file and uses with no flag. It ranks by the characters a request shares with a posting, not by meaning, and it sends nothing anywhere;
- the search index of `search_jobs`.

`--out <file>` writes the database somewhere else. The build replaces only a database marked as invented, such as one it made before, and leaves any other file alone. Serve this file rather than a serving file made from it: `mcp/build-serving.mjs` works the facts of the companies out again from raw tables of the public sources, which the sample does not hold.

## Licence

The data (`data/`), `companies.json`, `fragments/` and this README are under the Creative Commons Attribution 4.0 International licence (CC BY 4.0); credit them as "jobContext sample data (fictional)". The code (`generate.mjs`, `rows.mjs`, `build.mjs` and the tests) is under the Apache License 2.0.
