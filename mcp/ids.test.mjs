// Run: node --test mcp/ids.test.mjs
// Job ids are a contract with every conversation that has seen one: the same posting must always get the same id, on every machine and after every reload. The expected
// values were worked out outside this code base (Python: sha256 of the UTF-8 URL, first 6 bytes as 12 lower-case hex characters).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jobId, parseJobId, urlHash } from './ids.mjs';

test('an id is the 法人番号, a hyphen and 12 hex characters of the URL hash, the same for ASCII and non-ASCII URLs', () => {
  assert.equal(jobId('0999000002001', 'https://example.test/jobs/1'), '0999000002001-dd671a3c2e34');
  assert.equal(jobId('0999000002001', 'https://recruit.example.com/jd?id=7&lang=ja#top'), '0999000002001-a345f8fca377');
  assert.equal(jobId('0999000002001', 'https://例え.example/求人?職種=経理&x=1#top'), '0999000002001-feaf106d759f');
  assert.equal(jobId('jp-it-04', 'https://careers.example.com/jobs/apply/?gh_jid=4810275'), 'jp-it-04-8463910dbafb');
  assert.match(urlHash('x'), /^[0-9a-f]{12}$/);
});

test('parseJobId splits at the last hyphen, so a 法人番号 that holds hyphens parses, and refuses what is not an id', () => {
  assert.deepEqual(parseJobId('0999000002001-dd671a3c2e34'), { hojin_bango: '0999000002001', hash: 'dd671a3c2e34' });
  assert.deepEqual(parseJobId(' jp-it-04-dd671a3c2e34 '), { hojin_bango: 'jp-it-04', hash: 'dd671a3c2e34' }, 'blanks around an id are the model\'s copy-paste, not part of it');
  for (const bad of ['', 'abc', '0999000002001-dd671a3c2e3', '0999000002001-dd671a3c2e345', '0999000002001-dd671a3c2e3g', '0999000002001-DD671A3C2E34', '-dd671a3c2e34', '0999000002001-3vtrupbo', null, undefined, 42, {}]) {
    assert.equal(parseJobId(bad), null, String(bad));
  }
});
