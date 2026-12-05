// Shared SQLite helpers for the tests of the vectors that need a database with the Layer 3 jobs table and the vector tables.
// Not a test file (the name keeps `node --test` from running it). node:sqlite is missing or behind a flag on an old Node: without it
// `skip` says why and the tests that use it are skipped instead of failing to load.
import { saveJobChunks, saveVectors, createVectorTables } from './db.mjs';
import { createJobsTables } from '../mcp/jobs-table.mjs';
import { DEFAULT_RECIPE } from './recipe.mjs';

let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch { /* not available */ }
export const skip = sqlite ? false : 'node:sqlite is not available on this Node (this project needs Node 24 or later)';
export const DatabaseSync = sqlite?.DatabaseSync;

export const KEY = { model: 'm1', dim: 4, recipe: DEFAULT_RECIPE };

export function fresh(path = ':memory:') {
  const db = new DatabaseSync(path);
  createJobsTables(db);
  createVectorTables(db);
  return db;
}

export const unit4 = (v) => { const n = Math.hypot(...v); return Float32Array.from(v.map((x) => x / n)); };

// A job with the given chunks [{v, start, end, hash}] (v: any non-zero 4-vector, stored unit length). hash = `${id}/${n}` unless the chunk names one.
// key: the model, dimension and recipe the vectors and the map are stored under. The jobs row is only made when the job does not exist yet.
export function addJob(db, id, title, chunks, { url = `https://x.example/${id}`, source = 'hrmos', ai_restricted = 0, page_type = 'jd', key = KEY } = {}) {
  db.prepare('INSERT OR IGNORE INTO jobs (hojin_bango, url, final_url, title, text, source, ai_restricted, page_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, url, url, title, 'text of ' + title, source, ai_restricted, page_type);
  saveVectors(db, key, chunks.map((c, n) => ({ hash: c.hash ?? `${id}/${n}`, vector: unit4(c.v), tokens: 10 })));
  saveJobChunks(db, key.recipe, { hojin_bango: id, final_url: url }, chunks.map((c, n) => ({ index: n, start: c.start ?? 0, end: c.end ?? 100, hash: c.hash ?? `${id}/${n}` })));
  return { hojin_bango: id, final_url: url };
}
