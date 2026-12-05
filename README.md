# jobContext

[日本語](README.ja.md)

jobContext is an MCP server that gives an AI assistant, such as Claude, the job postings of companies in Japan and public facts about those companies. A person looking for work asks the assistant in everyday words. The assistant searches with the tools of jobContext and answers with the postings it found, each with the address of its original page and the day it was collected.

This repository holds the server, the builders of the database file it serves, and a fictional sample to run it on. The real postings are not here: [What is not here, and why](#what-is-not-here-and-why) says what is missing and why.

## Try the hosted service

jobContext runs as a public beta at https://jobcontext.app. It is run by one person. No sign-up is needed, and it is currently free. As of 2026-11-30 it holds about 148,000 postings of about 7,700 companies.

To connect from Claude:

1. Open "Customize > Connectors".
2. Choose "+ Add", then "Add custom connector".
3. Enter a name (for example, jobContext) and the address `https://beta.jobcontext.app/mcp`, then click "Continue".
4. For authentication, choose "No sign in", then click "Add".

The operator has checked the service with Claude only. For another assistant, follow its own instructions for adding a remote MCP server. Connecting to the service and using it means agreeing to its terms of use and privacy policy (in Japanese), which are linked from https://jobcontext.app.

## Run it on your machine

You need Node.js 24 or later; the CI runs Node 24 and 26. In the top folder of a checkout:

```sh
npm run setup    # npm ci --prefix mcp: installs the server's packages
npm run sample   # node sample/build.mjs: builds the database of the fictional sample
npm run smoke    # node scripts/smoke.mjs: starts the server on the sample and calls every tool
```

Only `npm run setup` uses the network. Nothing needs a cloud account or a key.

When all went well, `npm run sample` prints a line that starts with

```
built /path/to/jobcontext/sample/out/jobcontext-sample.sqlite: 201 postings of 24 companies, all fictional, with offline vectors and the search index
```

and the last line of `npm run smoke` is

```
smoke: passed: 14 answers of 7 tools in 2 starts of the server, each with the notice that the data are fictional
```

Then start the server on the sample, with the two settings that shape the answers of the hosted service:

```sh
node mcp/server.mjs --db sample/out/jobcontext-sample.sqlite --source-text excerpt --match-resume off
```

It speaks MCP over its standard input and output, so it now waits for a client. Its log goes to standard error; once it has started, the log holds these lines, among others:

```
[jobcontext] serving 184 postings from 24 companies in sample/out/jobcontext-sample.sqlite; ai_restricted postings: served; ...
[jobcontext] All companies, job postings and figures on this server are invented: this is fictional sample data. ...
[jobcontext] embedding: the offline stand-in (fake-hash, 64 dimensions), as the vectors of the file were made: nothing is sent anywhere and nothing is paid; ...
```

The sample holds 201 postings. The server leaves 17 of them out by default (part-time-only postings, and postings taken out of service), so that each of these rules has something to show. Stop the server with Ctrl-C, or by closing its input. To use it from an MCP client, add the same command as a local (stdio) server, with absolute paths.

On the sample, the title of the server says "fictional sample data", and every answer that a tool gives begins with the sentence above: all companies, job postings and figures are invented. A request that is rejected before a tool runs, such as one with an argument of the wrong type, gets the protocol's own error instead. The meaning tools rank with an offline stand-in that compares characters, not meaning, so nothing leaves your machine.

## The tools

| Tool | What it does |
| --- | --- |
| `job_search_guide` | The usage guide for the assistant: how to ask, search, read the results and present them. Every other tool points to it. |
| `search_jobs` | Finds postings by keyword in their title and text. |
| `filter_jobs` | Counts and lists postings by conditions, such as the employment type, the prefecture, the pay, remote work and languages. A condition is offered only when the database has the data for it. |
| `search_by_meaning` | Ranks postings by how close their text is to one short request about the job to find. |
| `similar_jobs` | Finds postings like one to five postings the user liked, from the vectors the database holds. It sends nothing anywhere. |
| `get_job` | Reads one posting by its id: its fields, the lines of its requirements, its address and the day it was collected, and its text unless the server runs with `--source-text excerpt`. |
| `get_company` | Gives what the data says about one company, with the source of each fact, and counts its postings. |

With no flag, the server offers an eighth tool, `match_resume`, which ranks postings by their fit to a profile that the user chooses to send. `--match-resume off` leaves it out, as the hosted service does.

## Settings

| Setting | What it does |
| --- | --- |
| `--db <file>` | The SQLite file to serve. It is opened read-only. Required. [docs/serving-file.md](docs/serving-file.md) says what it must hold. |
| `--source-text full` or `excerpt` | `full` (the default): `get_job` gives the text of a posting, in pages. `excerpt`: it gives the facts, the requirement lines as short quotes, the address and the day, and no text; `get_company` cuts a company's own words to one sentence. |
| `--match-resume on` or `off` | Whether `match_resume` is one of the tools (on by default). |
| `--ai-restricted serve` or `exclude` | Whether the postings of sites that bar AI crawlers are served. Over stdio the default is `serve`. |
| `--part-time-only hide` or `show` | Whether postings that offer nothing but part-time work are found by the searches (hidden by default; `get_job` reads them either way). |
| `--leaders show` or `hide` | Whether `get_company` names the representative of a company (shown by default). |
| `--http <port>` | Serves the same tools over Streamable HTTP at `/mcp` instead of stdio, for clients on other machines. It listens on 127.0.0.1 unless `--http-host` says otherwise, and needs a secret of at least 32 characters in `JC_MCP_TOKEN`. `/mcp` answers only requests that carry the secret, unless `--access open`, which also needs both usage limits (`--daily-limit`, `--per-minute`) above 0. Unless `--ai-restricted` says otherwise, it does not serve the restricted postings. |
| Embedding | With no flag, a request is embedded with the model that the vectors of the file were made with: the offline stand-in for the sample, Vertex AI for real vectors. Vertex AI needs the Google Cloud project that pays for it, in `VECTORS_PROJECT` or `--project`; there is no default project, and without one the tools that embed refuse while `similar_jobs` still works. `--fake` always uses the stand-in. |

Most settings can also be given as environment variables (`JC_MCP_*`, and `VECTORS_*` for the embedding). `node mcp/server.mjs --help` lists every setting.

## What is here

```
mcp/       the server (stdio and HTTP), its tools, the builders of a serving file, the test fixture
vectors/   embeddings: chunks, the offline stand-in, the Vertex AI client, the vector search
fields/    the columns of the fields of a posting, and the rules for employment types and page kinds
jobs/      the quality gate of a posting and the recruiting platforms, which the builders use
sample/    the fictional sample: its sources, its generator, its data and the builder of its database
scripts/   the leak scan and the smoke test
docs/      what the server reads from its database, and the builders that make one
.github/   the CI and the template of a pull request
```

## What is not here, and why

- **The postings.** Their texts belong to the employers who wrote them, so the data are not redistributed. The fictional sample in [sample/](sample/README.md) takes their place.
- **The collectors**: the code that reads the career pages of companies, and the adapters for each recruiting system. They are planned to be opened later, once the public beta is stable. When a site or a recruiting system refuses the crawler, the service stops fetching it, and the postings it had answer with a notice that says why they were taken out of the service.
- **The extraction of fields with a language model, the rules that build the main database from the collected pages, and the operations** (deploying, the weekly refresh). Each is a later step, to be decided on its own.

These parts live in a private tree, from which this repository is exported. [CONTRIBUTING.md](CONTRIBUTING.md) says how changes flow between the two.

## Help

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up, the one hard rule, and what help is wanted. Issues labelled `good first issue` are small and self-contained. To report a security problem, see [SECURITY.md](SECURITY.md).

## Licences

| What | Licence |
| --- | --- |
| The code: every file that is not listed below | Apache License 2.0 ([LICENSE](LICENSE)) |
| The sample data: `sample/data/`, `sample/companies.json`, `sample/fragments/` | CC BY 4.0 ([LICENSE-CC-BY-4.0](LICENSE-CC-BY-4.0)); credit them as "jobContext sample data (fictional)" |
| The documents: the Markdown files (`*.md`) | CC BY 4.0 ([LICENSE-CC-BY-4.0](LICENSE-CC-BY-4.0)) |

[NOTICE](NOTICE) lists the packages that npm installs for the server, with their licences.

When its database holds data from gBizINFO (Ministry of Economy, Trade and Industry) or from しょくばらぼ (Ministry of Health, Labour and Welfare), the server shows the credit line that their terms of use ask for, wherever it shows a value from them:

```
出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成
出典：職場情報総合サイト（しょくばらぼ）（https://shokuba.mhlw.go.jp）を加工して作成
```

The sample holds none of their data. On a database marked as fictional, the server shows neither line and links to neither source.
