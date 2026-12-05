// The table of the postings and its full-text index, as the main database and the serving file hold them. Nothing here imports node:sqlite (the caller hands in the database handle), and
// nothing else either: a test fixture that makes the table loads no loader of postings, no reader of files and no rule of what a posting is. The loader that fills the table is a step of
// the operator's pipeline; it takes createJobsTables from here.
//   jobs        one row per posting, keyed by (hojin_bango, final_url), so that a posting loaded again, or a company collected twice, is never two rows
//   jobs_fts    FTS5 over jobs.title and jobs.text with the TRIGRAM tokenizer, which is what makes Japanese text (no spaces) searchable:
//                 SELECT j.* FROM jobs_fts JOIN jobs j ON j.rowid = jobs_fts.rowid WHERE jobs_fts MATCH '法人営業'
//               a MATCH term needs >= 3 characters (a 2-character word like 営業 finds nothing; use LIKE '%営業%', a full scan, or a longer
//               term); `title:経理担当` limits a term to one column. The index is external-content with triggers, so it follows every insert, update and delete.
// The trigger of an update fires for an update that names title or text (AFTER UPDATE OF title, text) and for no other: a refresh that moves fetched_at of every posting it sees again
// leaves their entries in the index alone.
//
// Filtering restricted data out is one clause: jobs.ai_restricted = 0 (ai_bots_blocked is the JSON list of crawler tokens, e.g. ["ClaudeBot"]).
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS jobs (
    hojin_bango TEXT NOT NULL, url TEXT, final_url TEXT NOT NULL, source TEXT, page_type TEXT, title TEXT, location TEXT, employment_type TEXT, date_posted TEXT,
    json_ld TEXT, text TEXT, text_chars INTEGER, fetched_at TEXT, http_status INTEGER, robots TEXT, redactions TEXT,
    ai_bots_blocked TEXT, ai_restricted INTEGER, meta_robots TEXT, text_truncated INTEGER,
    PRIMARY KEY (hojin_bango, final_url));
  CREATE INDEX IF NOT EXISTS jobs_source ON jobs (source);
  CREATE INDEX IF NOT EXISTS jobs_ai_restricted ON jobs (ai_restricted);
  CREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(title, text, content='jobs', content_rowid='rowid', tokenize='trigram');
  CREATE TRIGGER IF NOT EXISTS jobs_fts_ai AFTER INSERT ON jobs BEGIN
    INSERT INTO jobs_fts (rowid, title, text) VALUES (new.rowid, new.title, new.text);
  END;
  CREATE TRIGGER IF NOT EXISTS jobs_fts_ad AFTER DELETE ON jobs BEGIN
    INSERT INTO jobs_fts (jobs_fts, rowid, title, text) VALUES ('delete', old.rowid, old.title, old.text);
  END;
  CREATE TRIGGER IF NOT EXISTS jobs_fts_au AFTER UPDATE OF title, text ON jobs BEGIN
    INSERT INTO jobs_fts (jobs_fts, rowid, title, text) VALUES ('delete', old.rowid, old.title, old.text);
    INSERT INTO jobs_fts (rowid, title, text) VALUES (new.rowid, new.title, new.text);
  END;`;

export function createJobsTables(db) {
  db.exec(SCHEMA);
}
