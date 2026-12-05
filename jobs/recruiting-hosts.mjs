// The hosts of the recruiting systems that many companies share: an ATS (applicant tracking system), or a recruiting service that gives each of its customers a host. A page on
// such a host is the vendor's page, whichever company it is about, so the host names no company. Data and the lookups over it, nothing else: no request is made here, and nothing
// here says how often a host may be asked. Every entry is a vendor's own domain, the end of a host name; no customer of a vendor is named here.

// ATS platforms that give every customer a host of its own (<customer>.wd5.myworkdayjobs.com, careers-<customer>.icims.com) or that answer on several hosts (greenhouse.io: boards,
// job-boards, boards-api). [name, host-suffix pattern]: every host that ends in the pattern belongs to the platform, and the name stands for all of its hosts.
export const PLATFORMS = [
  ['myworkdayjobs.com', 'myworkdayjobs\\.com|myworkdaysite\\.com'],
  ['greenhouse.io', 'greenhouse\\.io'],
  ['lever.co', 'lever\\.co'],
  ['ashbyhq.com', 'ashbyhq\\.com'],
  ['smartrecruiters.com', 'smartrecruiters\\.com'],
  ['successfactors.com', 'successfactors\\.(?:com|eu)|sapsf\\.(?:com|eu|cn)|jobs2web\\.com'],
  ['taleo.net', 'taleo\\.net'],
  ['icims.com', 'icims\\.com'],
  ['avature.net', 'avature\\.net'],
  ['csod.com', 'csod\\.com'],
  ['oraclecloud.com', 'fa(?:\\.[a-z0-9-]+)?\\.oraclecloud\\.com'], // Oracle Fusion hosts (candidate experience), with a region label (<customer>.fa.us2) or without (<customer>.fa); the rest of oraclecloud.com is not an ATS
  ['workable.com', 'workable\\.com'],
  ['jposting.net', 'jposting\\.net|jcareers\\.com'], // JPOSTING pages and the JobSuite list API behind them
  ['bamboohr.com', 'bamboohr\\.com'],
  ['recruitee.com', 'recruitee\\.com'],
  ['teamtailor.com', 'teamtailor\\.com'],
  ['personio.com', 'jobs\\.personio\\.(?:de|com)'],
  ['breezy.hr', 'breezy\\.hr'],
  ['applytojob.com', 'applytojob\\.com'], // JazzHR
  ['pinpointhq.com', 'pinpointhq\\.com'],
  ['eightfold.ai', 'eightfold\\.ai'],
  ['i-web.jpn.com', 'i-web\\.jpn\\.com'],
];
// ATS that serve every customer from one host, the customer in the path (hrmos.co/pages/<customer>/...): host-suffix patterns, as in PLATFORMS.
export const SINGLE_HOST_ATS = ['hrmos\\.co', 'herp\\.careers', 'talentio\\.com', 'jobcan\\.jp', 'arwrk\\.net', 'en-gage\\.net', 'jobvite\\.com', 'rippling\\.com'];
// Recruiting services that are no ATS and give every customer a host of its own (<customer>.snar.jp, mypage.<n>.i-webs.jp ...): such a host is the customer's recruiting site, a
// site like a company's own, but one service answers for all of them. job-gear.net is one of the other kind: ONE host that serves a page for each customer in its path
// (job-gear.net/<customer>/...). A customer's own domain on the same product is a host of its own and is not here. The domains themselves, every host that ends in one belongs to it.
export const FLEETS = ['snar.jp', 'saiyo-job.jp', 'i-webs.jp', 'i-myrefer.jp', 'hito-link.jp', 'official.career', 'recruitment.jp', 'bizpla.jp', 'recruitment-info.jp', 'saiyo.jp', 'recruitsite.net', 'persona-ats.com', 'talent-p.net', 'job-gear.net'];

const suffix = (src) => new RegExp(`(?:^|\\.)(?:${src})$`, 'i');
const COMPILED = PLATFORMS.map(([key, src]) => [key, suffix(src)]);
const SINGLE = suffix(SINGLE_HOST_ATS.join('|'));
const FLEET_RE = FLEETS.map((f) => [f, new RegExp(`(?:^|\\.)${f.replace(/\./g, '\\.')}$`, 'i')]);

// The name of the ATS platform a host belongs to, or null (a company site, an ATS of a single host, anything else).
export function platformKey(host) {
  const h = String(host).toLowerCase();
  for (const [key, re] of COMPILED) if (re.test(h)) return key;
  return null;
}

// Any host of an ATS: one of a platform's, or the host of an ATS of a single host.
export const isAtsHost = (host) => platformKey(host) !== null || SINGLE.test(String(host).toLowerCase());

// The recruiting service of FLEETS that a host belongs to, or null.
export const fleetKey = (host) => FLEET_RE.find(([, re]) => re.test(String(host)))?.[0] ?? null;
