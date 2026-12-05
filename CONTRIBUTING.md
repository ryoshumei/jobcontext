# Contributing

Thank you for helping jobContext. Issues and pull requests are welcome in English or in Japanese (日本語でもどうぞ).

## Set up

You need Node.js 24 or later. In the top folder of a checkout:

```sh
npm run setup          # npm ci --prefix mcp: installs the server's packages
```

## Check a change

```sh
npm test               # node --test: every test of the repository
npm run sample:check   # the sample data are exactly what their generator writes
npm run sample         # builds the sample database into sample/out/
npm run smoke          # starts the server on the sample, calls every tool and checks each answer
npm run scan           # the leak scan: looks for what must never be published
```

The CI runs the same scripts on Node 24 and 26 for every push and pull request, in this order: setup, scan, test, sample:check, sample, smoke. Please run them before you open a pull request; a pull request is merged only when all of them pass.

One test file runs alone with `node --test <file>`, for example `node --test mcp/fictional-data.test.mjs`.

When you change the sources of the sample (`sample/companies.json`, `sample/fragments/`) or its generator, write `sample/data/` again with `node sample/generate.mjs`, and commit what it writes: `npm run sample:check` compares them byte for byte.

The scan also checks the layout of the repository: only the kinds of file it knows may exist, each below a size. A file of a new kind needs a place in the layout of `scripts/scan.mjs`, with its reason, in the change that brings it. A web host that the scan does not know is fixed in the file that names it; a host that is fine goes into the scan's list, with its reason, in a change of its own.

## The one hard rule

No text copied from a real job posting, and no real company, person, street address or corporate number (法人番号), in code, tests, fixtures, sample data or issues. Write the text of a test from scratch, and use the invented companies of `sample/` and of `mcp/testdb.mjs`.

The rule does not forbid two kinds of real words. A rule may name the services and the public bodies it has to tell apart (recruiting systems, mailbox providers, social networks, brand top-level domains, the legal forms of organisations, ministries and prefectures with their sites), and it may quote, word for word, the labels and the notices of closed postings that recruiting systems print. And the name of a technology or a product, as a skill or as a service the code uses (a programming language, a cloud service, a tool), is not a company named in a test. An invented name can also match a real one by chance: if you find one, tell us, and we change it.

Why: the text of a job posting belongs to the employer who wrote it, and this repository does not redistribute such text. A real company's name or number in a test would also put invented figures under a real company.

How it is checked:

- `npm run scan` reports any 13-digit number that passes the check digit of a corporate number, and also e-mail addresses, paths of a particular machine, strings that look like keys, and web hosts it does not know. An invented corporate number is `0999`, five zeros and four digits (`0999000000000` to `0999000009999`): no real one starts with 0, and the scan reports a 13-digit number that starts with 0 and has another form. An invented web address is on a domain reserved for examples (`.example`, `.test`).
- Before a pull request is merged, the maintainer also checks it against the collected postings and against a list of real company names. Neither can be published, so this check runs on the maintainer's side; when it finds something, the maintainer tells you which lines to rewrite.

## The licence of a contribution

A contribution is under the licence of the files it changes: the Apache License 2.0 for code, CC BY 4.0 for the sample data and the documents ([README.md](README.md) has the table). There is no separate agreement to sign.

## How changes flow

This repository is exported from a private tree. The private tree also holds what is not published here: the collectors, the extraction of fields with a language model, the rules that build the main database, and the operations ([README.md](README.md) says why they are not here).

Pull requests are reviewed and merged here, with you as their author. When the first pull request from outside is merged, this repository becomes the source of the files it holds, and the private tree takes them from here.

## What help is wanted

- **Clients**: tested set-up notes for MCP clients other than Claude, for the hosted service and for a local server.
- **Embeddings**: a provider beside the offline stand-in and Vertex AI.
- **The sample**: more job families and more postings in English, written from scratch.
- **Tests**: the tests that need a database, run on the sample in CI.
- **Reports**: a tool that answers wrongly, or in words that a model misreads. Say which tool, the arguments and the answer, on the sample if you can.

Issues labelled `good first issue` are small and self-contained: a good place to start.

## Security

Please do not report a security problem in a public issue. [SECURITY.md](SECURITY.md) says how to report it.
