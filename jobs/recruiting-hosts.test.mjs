// Run: node --test jobs/recruiting-hosts.test.mjs
// recruiting-hosts.mjs: which hosts belong to a recruiting system that many companies share (an ATS, or a recruiting service that gives each customer a host of its own), told by
// the end of the host name. The recruiting systems are real ones, because the rule names them; every company and tenant on them here is made up (the customer is always acme).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FLEETS, PLATFORMS, SINGLE_HOST_ATS, fleetKey, isAtsHost, platformKey } from './recruiting-hosts.mjs';

test('platformKey: every host of an ATS platform, a host per customer or one of several hosts of the vendor, gives the name of the platform, one name for each of the 22', () => {
  const hosts = {
    'myworkdayjobs.com': ['acme.wd5.myworkdayjobs.com', 'acme.wd103.myworkdayjobs.com', 'wd3.myworkdaysite.com'],
    'greenhouse.io': ['boards.greenhouse.io', 'job-boards.greenhouse.io', 'boards-api.greenhouse.io', 'job-boards.eu.greenhouse.io'],
    'lever.co': ['jobs.lever.co', 'api.lever.co', 'jobs.eu.lever.co'],
    'ashbyhq.com': ['jobs.ashbyhq.com', 'api.ashbyhq.com'],
    'smartrecruiters.com': ['jobs.smartrecruiters.com', 'careers.smartrecruiters.com', 'api.smartrecruiters.com'],
    'successfactors.com': ['career5.successfactors.com', 'career012.successfactors.eu', 'career2.sapsf.com', 'career4.sapsf.eu', 'career10.sapsf.cn', 'acme.jobs2web.com'],
    'taleo.net': ['acme.taleo.net', 'acme.tbe.taleo.net'],
    'icims.com': ['careers-acme.icims.com', 'jobs-acme.icims.com'],
    'avature.net': ['acme.avature.net'],
    'csod.com': ['acme.csod.com'],
    'oraclecloud.com': ['acme.fa.us2.oraclecloud.com', 'acme.fa.oraclecloud.com', 'fa-acme-saasfaprod1.fa.ocs.oraclecloud.com'],
    'workable.com': ['apply.workable.com', 'acme.workable.com'],
    'jposting.net': ['acme.jposting.net', 'js02.jposting.net', 'jsdp03.jcareers.com'],
    'bamboohr.com': ['acme.bamboohr.com'],
    'recruitee.com': ['acme.recruitee.com'],
    'teamtailor.com': ['acme.teamtailor.com'],
    'personio.com': ['acme.jobs.personio.de', 'acme.jobs.personio.com'],
    'breezy.hr': ['acme.breezy.hr'],
    'applytojob.com': ['acme.applytojob.com'],
    'pinpointhq.com': ['acme.pinpointhq.com'],
    'eightfold.ai': ['acme.eightfold.ai'],
    'i-web.jpn.com': ['mypage.1234.i-web.jpn.com'],
  };
  for (const [name, list] of Object.entries(hosts)) {
    for (const host of list) {
      assert.equal(platformKey(host), name, host);
      assert.equal(platformKey(host.toUpperCase()), name, `${host}: case does not matter`);
    }
  }
  assert.deepEqual(PLATFORMS.map(([name]) => name).sort(), Object.keys(hosts).sort(), 'the 22 platforms, each with a name of its own and a host above');
  for (const host of ['www.example.co.jp', 'recruit.example.com', 'notgreenhouse.io', 'greenhouse.io.example.com', 'myworkdayjobs.com.example.jp', 'oraclecloud.com', 'login.oraclecloud.com',
    'notfa.oraclecloud.com', 'acme.fa.oraclecloud.com.example.com', 'fa.example.com', 'personio.de', 'localhost', '']) assert.equal(platformKey(host), null, `${host}: a company site, a look-alike or a host of the vendor that is no ATS`);
});

test('isAtsHost: the hosts of the 22 platforms and of the 8 ATS that serve every customer from one host (the customer in the path) are ATS hosts; an ATS of one host has no platform name', () => {
  const single = ['hrmos.co', 'www.hrmos.co', 'herp.careers', 'open.talentio.com', 'recruit.jobcan.jp', 'arwrk.net', 'en-gage.net', 'jobs.jobvite.com', 'ats.rippling.com'];
  for (const host of single) {
    assert.equal(isAtsHost(host), true, host);
    assert.equal(isAtsHost(host.toUpperCase()), true, `${host}: case does not matter`);
    assert.equal(platformKey(host), null, `${host} is one host: it needs no name for all of its hosts`);
  }
  assert.equal(SINGLE_HOST_ATS.length, 8, 'hrmos.co, herp.careers, talentio.com, jobcan.jp, arwrk.net, en-gage.net, jobvite.com, rippling.com');
  for (const host of ['acme.wd5.myworkdayjobs.com', 'boards.greenhouse.io', 'acme.fa.us2.oraclecloud.com', 'mypage.1234.i-web.jpn.com']) assert.equal(isAtsHost(host), true, host);
  for (const host of ['www.example.co.jp', 'nothrmos.co', 'hrmos.co.example.com', 'login.oraclecloud.com', 'job.example.jp', 'acme.snar.jp', 'job-gear.net', '']) assert.equal(isAtsHost(host), false, host);
});

test('fleetKey: a host of one of the 14 recruiting services that give every customer a host (or, job-gear.net, a page in the path of one host) gives the service; such a host is no ATS host', () => {
  const fleets = {
    'snar.jp': 'acme.snar.jp', 'saiyo-job.jp': 'acme.saiyo-job.jp', 'i-webs.jp': 'mypage.1234.i-webs.jp', 'i-myrefer.jp': 'app.crm.i-myrefer.jp', 'hito-link.jp': 'ats-entry.hito-link.jp',
    'official.career': 'acme.official.career', 'recruitment.jp': 'acme.recruitment.jp', 'bizpla.jp': 'acme.bizpla.jp', 'recruitment-info.jp': 'acme.recruitment-info.jp', 'saiyo.jp': 'acme.saiyo.jp',
    'recruitsite.net': 'acme.recruitsite.net', 'persona-ats.com': 'acme.persona-ats.com', 'talent-p.net': 'recruit.talent-p.net', 'job-gear.net': 'job-gear.net',
  };
  for (const [fleet, host] of Object.entries(fleets)) {
    assert.equal(fleetKey(host), fleet, host);
    assert.equal(fleetKey(host.toUpperCase()), fleet, `${host}: case does not matter`);
    assert.equal(isAtsHost(host), false, `${host} is the customer's recruiting site on a service, not an ATS`);
    assert.equal(platformKey(host), null, host);
  }
  assert.equal(fleetKey('www.job-gear.net'), 'job-gear.net');
  assert.deepEqual([...FLEETS].sort(), Object.keys(fleets).sort(), 'the 14 services, each with a host above');
  for (const host of ['notsnar.jp', 'snar.jp.example.com', 'foo-saiyo.jp', 'recruitment.jp.example.com', 'persona-ats-grad.com', 'job-gear.network', 'www.example.co.jp', 'acme.wd5.myworkdayjobs.com', '']) {
    assert.equal(fleetKey(host), null, host);
  }
});

test('the module is the names of the hosts and the lookups over them, nothing more: it imports nothing and asks no host for anything', () => {
  const source = readFileSync(new URL('./recruiting-hosts.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*(?:import|export\s[^;]*\sfrom)\b|\bimport\(/m, 'no module of its own: no request, no file, no clock');
  assert.doesNotMatch(source, /\bfetch\s*\(/);
});
