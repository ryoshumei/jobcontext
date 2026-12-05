// An estimate of the tokens gemini-embedding-001 counts for a text, from the characters alone (the real count needs the API: :countTokens, free but
// one request per text). A flat chars-per-token ratio does not work: Japanese is about 1.8 chars per token, English 5 or more. Tokens per character
// by class, least-squares fitted to the exact counts of 4,063 chunk-sized texts of the 1,531 sample JDs (2026-10-10): over those texts the sum of the
// estimates is 0.1% off the sum of the counts, the median text 4%, the 90th percentile 10%, the 99th 16%. A text with long runs of ASCII and no
// spaces (URLs, codes) is under-estimated by a third; the sample has too few of them to matter for a sum.
const KANJI = 1.054, KANA = 0.283, ASCII = 0.181, OTHER = 0.733; // OTHER: full-width forms, CJK punctuation, symbols, other scripts

export function estimateTokens(text) {
  if (typeof text !== 'string') return 0;
  let tokens = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 128) tokens += ASCII;
    else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) tokens += KANJI;
    else if ((c >= 0x3040 && c <= 0x30ff) || (c >= 0xff66 && c <= 0xff9f)) tokens += KANA;
    else tokens += OTHER;
  }
  return Math.round(tokens);
}
