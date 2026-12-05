// Run: node --test mcp/site-domain.test.mjs
// site-domain.mjs: the domain a website belongs to. registrableDomain tells "the same site" from "another one" by the end of a host name; domainOf gives that domain for a URL
// only when the host can name a company (not the host of an ATS or of a recruiting service that many companies share). The recruiting systems named here are real ones, because the
// rule names them; every company and tenant is made up.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SHARED_SERVICE_DOMAINS, domainOf, registrableDomain } from './site-domain.mjs';

test('registrableDomain: the last two labels of a host, three when the label before a two-letter country code is a generic one (co, ne, or, com ...)', () => {
  const cases = [
    ['www.example.com', 'example.com'], ['example.com', 'example.com'], ['recruit.example.co.jp', 'example.co.jp'], ['example.or.jp', 'example.or.jp'], ['careers.example.jp', 'example.jp'],
    ['a.b.example.com.au', 'example.com.au'], ['jobs.example.com', 'example.com'], ['shop.example.co.uk', 'example.co.uk'], ['city.example.lg.jp', 'example.lg.jp'], ['www.example.ne.jp', 'example.ne.jp'],
    ['WWW.Example.CO.JP.', 'example.co.jp'], // case and a trailing dot do not matter
    ['localhost', 'localhost'], ['127.0.0.1', '127.0.0.1'], ['192.168.0.1', '192.168.0.1'], ['[::1]', '[::1]'], // a host that is no domain comes back as it is
  ];
  for (const [host, want] of cases) assert.equal(registrableDomain(host), want, host);
});

test('domainOf: the registrable domain of a URL on a company\'s own site, a subdomain being the same site; nothing for a URL that names no company', () => {
  assert.equal(domainOf('https://www.example.co.jp/'), 'example.co.jp'); // the three labels of a Japanese company's domain, on example.co.jp, which JPRS keeps for examples
  assert.equal(domainOf('https://recruit.example.co.jp/jobs/1?page=2#top'), 'example.co.jp', 'a subdomain, a path, a query and a fragment are the same site');
  assert.equal(domainOf('HTTPS://WWW.Example.COM/Path'), 'example.com', 'case does not matter');
  assert.equal(domainOf('https://kakuu-recruit.example/'), 'kakuu-recruit.example', 'a recruiting site with a domain of its own is a site of its own');
  for (const url of [
    'https://hrmos.co/pages/acme/jobs/1', 'https://open.talentio.com/r/1/c/acme/', // an ATS of a single host: the customer is in the path
    'https://acme.wd5.myworkdayjobs.com/jobs', 'https://boards.greenhouse.io/acme', 'https://acme.fa.us2.oraclecloud.com/hcmUI/CandidateExperience', // the host of a customer on an ATS platform
    'https://acme.snar.jp/', 'https://mypage.1234.i-webs.jp/', // the host of a customer on a recruiting service
    'https://job-gear.net/acme/', 'https://www.job-gear.net/acme/jobs/1', // one host of a recruiting service, the customer in the path
  ]) assert.equal(domainOf(url), null, `${url}: the vendor's host, whichever company the page is about`);
  for (const value of ['not a url', 'www.example.co.jp', 'file:///tmp/careers.html', '', null, undefined]) assert.equal(domainOf(value), null, `${value}: no URL with a host`);
  // a host that is no domain comes back as it is: the caller decides (build-aliases.mjs takes no name from a host without a dot or from a numeric one)
  assert.equal(domainOf('http://localhost/'), 'localhost');
  assert.equal(domainOf('http://192.168.0.1/careers'), '192.168.0.1');
  assert.ok(SHARED_SERVICE_DOMAINS.includes('job-gear.net'), 'job-gear.net gives many companies a page of their own: it is nobody\'s site');
});

test('site-domain.mjs loads one module besides itself, the hosts of the recruiting systems, and that one loads none: what build-aliases.mjs needs of it is published with it', () => {
  const imports = (file) => [...readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm)].map((m) => m[1] ?? m[2]);
  assert.deepEqual(imports('./site-domain.mjs'), ['../jobs/recruiting-hosts.mjs']);
  assert.deepEqual(imports('../jobs/recruiting-hosts.mjs'), []);
});
