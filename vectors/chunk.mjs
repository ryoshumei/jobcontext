// Chunking of a job posting (JD) for embedding. Pure functions, nothing here touches the database or the network.
// A chunk is text.slice(start, end) of the JD text (UTF-16 indices, as JavaScript slices; SQLite's substr counts code points instead).
import { createHash } from 'node:crypto';

// The model takes 2,048 tokens per text (title included) and a Japanese chunk costs about 1.8 characters per token, so a chunk of 4,000 characters is often
// too long. Exact token counts (:countTokens) of the 1,531 sample JDs cut at each size: over 2,048 tokens at 4,000 characters 4.9% of the chunks (6.4% of the
// Japanese ones), at 3,500 1.0%, at 3,000 none (the longest 1,987 tokens). The total number of tokens, which is what is billed, hardly changes with the size.
export const CHUNK_CHARS = 3000;
// Below this a text cannot be cut sensibly, and a size of 1 never returned (a surrogate pair is two units: no piece fits, the cut stays where it is).
export const MIN_CHUNK_CHARS = 200;

// The key of a stored vector: sha256 of title, a NUL and the chunk text (the title is sent with the chunk, so it is part of what is embedded).
export const chunkHash = (title, text) => createHash('sha256').update(`${title ?? ''}\u0000${text}`).digest('hex');

const trimmed = (text, start, end) => {
  const s = text.slice(start, end);
  return { start: start + (s.length - s.trimStart().length), end: start + s.trimEnd().length };
};
const SENTENCE_END = '。！？!?';
const CLOSERS = '」』）)"”\'’';

// A span cut into sentences (after 。！？!? and a . before a space; closing quotes and brackets stay with their sentence).
function sentenceSpans(text, start, end) {
  const spans = [];
  let from = start;
  for (let i = start; i < end; i++) {
    const ch = text[i];
    if (!SENTENCE_END.includes(ch) && !(ch === '.' && (i + 1 === end || /\s/.test(text[i + 1])))) continue;
    let to = i + 1;
    while (to < end && (SENTENCE_END.includes(text[to]) || CLOSERS.includes(text[to]))) to++;
    spans.push(trimmed(text, from, to));
    from = to;
    i = to - 1;
  }
  if (from < end) spans.push(trimmed(text, from, end));
  return spans.filter((s) => s.start < s.end);
}

// A span with no sentence end that is still too long: k even pieces, never cutting a surrogate pair in half. Cut at fixed places, so a piece may begin or end with
// a blank (a chunk made of whole lines or sentences never does); no other text is lost. Trimming them would change the cuts, and so the recipe version (recipe.mjs).
function evenPieces(text, start, end, maxChars) {
  const step = Math.ceil((end - start) / Math.ceil((end - start) / maxChars));
  const pieces = [];
  for (let from = start; from < end;) {
    let to = Math.min(end, from + step);
    if (to < end && text.charCodeAt(to - 1) >= 0xd800 && text.charCodeAt(to - 1) <= 0xdbff && text.charCodeAt(to) >= 0xdc00 && text.charCodeAt(to) <= 0xdfff) to--;
    pieces.push({ start: from, end: to });
    from = to;
  }
  return pieces;
}

// The pieces a text is packed from: its non-blank lines, a line longer than maxChars as its sentences, a sentence longer than that as even pieces.
function units(text, maxChars) {
  const out = [];
  for (const m of text.matchAll(/[^\n]+/g)) {
    const line = trimmed(text, m.index, m.index + m[0].length);
    if (line.start >= line.end) continue;
    if (line.end - line.start <= maxChars) { out.push(line); continue; }
    for (const s of sentenceSpans(text, line.start, line.end)) out.push(...(s.end - s.start <= maxChars ? [s] : evenPieces(text, s.start, s.end, maxChars)));
  }
  return out;
}

export function chunkText(text, { maxChars = CHUNK_CHARS } = {}) {
  if (!(maxChars >= MIN_CHUNK_CHARS)) throw new RangeError(`maxChars must be at least ${MIN_CHUNK_CHARS}, not ${maxChars}`);
  if (typeof text !== 'string' || !text.trim()) return [];
  const parts = units(text, maxChars);
  const textEnd = parts[parts.length - 1].end;
  const chunks = [];
  for (let i = 0; i < parts.length;) {
    const { start } = parts[i];
    const left = Math.ceil((textEnd - start) / maxChars); // chunks still needed for the rest of the text
    let j = parts.length - 1;
    if (left > 1) {
      // the cut that comes closest to an even split of the rest, without going over maxChars (so the last chunk is never a stub)
      const target = (textEnd - start) / left;
      let gap = Infinity;
      for (let k = i; k < parts.length && parts[k].end - start <= maxChars; k++) {
        const g = Math.abs(parts[k].end - start - target);
        if (g < gap) { gap = g; j = k; }
      }
    }
    const { end } = parts[j];
    chunks.push({ index: chunks.length, start, end, text: text.slice(start, end) });
    i = j + 1;
  }
  return chunks;
}

export function chunkJob({ title, text }, opts) {
  return chunkText(text, opts).map((c) => ({ ...c, title: title ?? null, hash: chunkHash(title, c.text) }));
}
