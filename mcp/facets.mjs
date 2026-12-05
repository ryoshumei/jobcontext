// The facets of filter_jobs: how the postings that match a call are spread over a few fields, counted from one snapshot of the file that is held in memory.
//
//   prefecture       the prefectures the postings name (a posting that names several counts in each); not_placed: names none and is not overseas
//   company_type     the kind of business of the employer (fields.mjs COMPANY_TAGS); not_tagged: the company is not judged
//   salary_band      the postings that state a pay per month or per year, by band of the bottom of the stated range: {month: {under_200000: n, 200000-249999: n, ...}, year: {...}}
//   employment       the employment types a posting offers (several count in each); not_stated: it says none
//   remote           the remote work a posting states (full, hybrid, onsite); not_stated
//   pay_stated       the period the pay is stated in (month, year, day, hour); not_stated
//   overtime_stated  what a posting states about overtime: fixed_only (hours the pay includes), average_only (the average that is worked), both, not_stated
//
// A count is the total that filter_jobs gives with that value as the condition (facets.test.mjs holds the two together): the same rules, written once more over arrays. A value nobody has
// is left out. not_stated includes the postings that the extraction never processed, as a condition that is left out for stating nothing does (fields.mjs); for those the average overtime,
// which rules read out of every text, is not counted, as a result does not show it.
//
// The snapshot is typed arrays indexed by the rowid of jobs (18 bytes a posting, about 2 MB for 123,000; one pass over jobs and job_fields, a few tenths of a second: the plan measured 0.35 to 0.6 s), made
// when the first call asks for facets or, in the HTTP mode, at start. It is not renewed while the server runs: restart it after the fields are built again. Counting is one pass over the rowids
// of the matches (4 ms for all seven facets over 123,000 rowids, measured with made-up arrays), so the counts come from the same list as the total and cannot disagree with it.
import { COMPANY_TAGS, EMPLOYMENT_TYPES, OVERTIME_COLUMN, REMOTE_CHOICES, SALARY_UNITS, processedColumn } from './fields.mjs';
import { NAMES as PREFECTURES } from './prefectures.mjs';

export const FACET_NAMES = Object.freeze(['prefecture', 'company_type', 'salary_band', 'employment', 'remote', 'pay_stated', 'overtime_stated']);
// The bands: the bottom of the stated range (what a salary condition compares by default), from the first edge up; below the first is `under_`, from the last `_or_more`.
export const SALARY_BANDS = Object.freeze({ month: Object.freeze([200_000, 250_000, 300_000, 400_000, 500_000]), year: Object.freeze([3_000_000, 4_000_000, 5_000_000, 6_000_000, 8_000_000, 10_000_000]) });
const PAY_PERIODS = ['month', 'year', 'day', 'hour']; // the order they are told in
const OVERTIME_KINDS = ['not_stated', 'fixed_only', 'average_only', 'both']; // the index is the bits: 1 the fixed overtime is stated, 2 the average is
const OVERTIME_ORDER = ['fixed_only', 'average_only', 'both', 'not_stated'];

const bandNames = (edges) => [`under_${edges[0]}`, ...edges.slice(1).map((edge, i) => `${edges[i]}-${edge - 1}`), `${edges.at(-1)}_or_more`];
const BAND_NAMES = Object.fromEntries(Object.entries(SALARY_BANDS).map(([period, edges]) => [period, bandNames(edges)]));
const bandOf = (edges, figure) => { let band = 0; while (band < edges.length && figure >= edges[band]) band++; return band; }; // how many edges the figure has reached
const PREFECTURE_AT = new Map(PREFECTURES.map((name, i) => [name, i]));
const TYPE_BIT = new Map(EMPLOYMENT_TYPES.map((type, i) => [type, 1 << i]));
const TAG_CODE = new Map(COMPANY_TAGS.map((tag, i) => [tag, i + 1]));
const REMOTE_CODE = new Map(REMOTE_CHOICES.map((choice, i) => [choice, i + 1]));
const PERIOD_CODE = new Map(SALARY_UNITS.map((period, i) => [period, i + 1]));

// the entries of a JSON list in a text of job_fields, or none for anything else (what fields.mjs typesOf and prefecturesOf read, without sorting the names out of a list of all of them)
function entries(value) {
  if (typeof value !== 'string' || value === '') return [];
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

// -> the facets a file can count: those that need the employment types, the prefectures, the types of the companies or the extracted fields are there when the file has them
export function facetsAvailable({ fields, layer4, places, companyTags }) {
  return FACET_NAMES.filter((name) => (name === 'prefecture' ? places.available : name === 'company_type' ? companyTags.available : name === 'employment' ? fields.available : layer4.available));
}

// -> the snapshot of the postings of `db` (every row of jobs: the call that is counted has already left out what is not served). tagOf: Map hojin_bango -> {tag}.
export function loadFacets(db, { fields, layer4, places, tagOf }) {
  const started = performance.now();
  const size = db.prepare('SELECT COALESCE(MAX(rowid), 0) AS n FROM jobs').get().n + 1;
  const processedBy = layer4.available ? processedColumn(layer4) : null;
  const columns = [...new Set([
    ...(fields.available ? ['employment_types'] : []),
    ...(places.available ? ['prefectures', 'location_scope'] : []),
    ...(layer4.available ? ['remote', 'salary_period', 'salary_min_jpy', 'salary_max_jpy', 'fixed_overtime_hours', processedBy, ...layer4.shown] : []),
  ])];
  const snapshot = {
    size,
    employment: fields.available ? new Uint8Array(size) : null, // bits of EMPLOYMENT_TYPES
    prefectureLow: places.available ? new Uint32Array(size) : null, // bit i of the prefectures 0 to 31 (JIS order) and, in prefectureHigh, 32 to 46
    prefectureHigh: places.available ? new Uint32Array(size) : null,
    overseas: places.available ? new Uint8Array(size) : null,
    tag: tagOf.size ? new Uint8Array(size) : null, // 0 no tag, else 1 + the place in COMPANY_TAGS
    remote: layer4.available ? new Uint8Array(size) : null, // 0 states none, else 1 + the place in REMOTE_CHOICES
    period: layer4.available ? new Uint8Array(size) : null, // 0 states none, else 1 + the place in SALARY_UNITS
    bottom: layer4.available ? new Uint32Array(size) : null, // the bottom of the stated range in yen, 0 where there is no figure
    overtime: layer4.available ? new Uint8Array(size) : null, // bit 0: fixed overtime stated; bit 1: average overtime stated (of a posting that was processed)
    rows: 0,
  };
  const statement = db.prepare(`SELECT j.rowid AS rid, j.hojin_bango AS company${columns.map((column) => `, f.${column} AS ${column}`).join('')} FROM jobs j${columns.length ? ' LEFT JOIN job_fields f ON f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url' : ''}`);
  for (const row of statement.iterate()) {
    const rid = row.rid;
    snapshot.rows++;
    if (snapshot.tag) snapshot.tag[rid] = TAG_CODE.get(tagOf.get(row.company)?.tag) ?? 0;
    if (snapshot.employment) { let bits = 0; for (const type of entries(row.employment_types)) bits |= TYPE_BIT.get(type) ?? 0; snapshot.employment[rid] = bits; }
    if (places.available) {
      let low = 0, high = 0;
      for (const name of entries(row.prefectures)) { const i = PREFECTURE_AT.get(name); if (i === undefined) continue; if (i < 32) low |= 1 << i; else high |= 1 << (i - 32); }
      snapshot.prefectureLow[rid] = low;
      snapshot.prefectureHigh[rid] = high;
      snapshot.overseas[rid] = entries(row.location_scope).includes('overseas') ? 1 : 0;
    }
    if (layer4.available) {
      const processed = row[processedBy] != null;
      snapshot.remote[rid] = REMOTE_CODE.get(row.remote) ?? 0;
      snapshot.period[rid] = PERIOD_CODE.get(row.salary_period) ?? 0;
      const figure = row.salary_min_jpy ?? row.salary_max_jpy;
      snapshot.bottom[rid] = Number.isInteger(figure) && figure > 0 ? figure : 0;
      snapshot.overtime[rid] = (Number.isInteger(row.fixed_overtime_hours) ? 1 : 0) | (processed && Number.isInteger(row[OVERTIME_COLUMN]) ? 2 : 0);
    }
  }
  snapshot.ms = performance.now() - started;
  snapshot.bytes = ['employment', 'prefectureLow', 'prefectureHigh', 'overseas', 'tag', 'remote', 'period', 'bottom', 'overtime'].reduce((sum, key) => sum + (snapshot[key]?.byteLength ?? 0), 0);
  return snapshot;
}

const without = (counts) => Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0)); // a value nobody has is left out

// -> {facet: counts} for the facets `names` (those that the snapshot has) of the postings `rowids`, in the order of FACET_NAMES
export function countFacets(snapshot, rowids, names) {
  const wanted = FACET_NAMES.filter((name) => names.includes(name));
  const has = (name) => wanted.includes(name);
  const prefecture = has('prefecture') && snapshot.prefectureLow ? new Array(PREFECTURES.length).fill(0) : null;
  let notPlaced = 0;
  const company = has('company_type') && snapshot.tag ? new Array(COMPANY_TAGS.length + 1).fill(0) : null; // [not tagged, ...COMPANY_TAGS]
  const employment = has('employment') && snapshot.employment ? new Array(EMPLOYMENT_TYPES.length + 1).fill(0) : null; // [...EMPLOYMENT_TYPES, not stated]
  const remote = has('remote') && snapshot.remote ? new Array(REMOTE_CHOICES.length + 1).fill(0) : null; // [not stated, ...REMOTE_CHOICES]
  const pay = has('pay_stated') && snapshot.period ? new Array(SALARY_UNITS.length + 1).fill(0) : null; // [not stated, ...SALARY_UNITS]
  const bands = has('salary_band') && snapshot.period ? Object.fromEntries(Object.entries(SALARY_BANDS).map(([period, edges]) => [period, new Array(edges.length + 1).fill(0)])) : null;
  const overtime = has('overtime_stated') && snapshot.overtime ? [0, 0, 0, 0] : null;
  const payAt = (period) => SALARY_UNITS.indexOf(period) + 1;
  const bandedAt = bands && Object.fromEntries(Object.keys(SALARY_BANDS).map((period) => [payAt(period), period]));
  for (const rid of rowids) {
    if (rid >= snapshot.size) continue; // a posting added to the file since the snapshot was made (restart the server after the fields are built again)
    if (prefecture) {
      const low = snapshot.prefectureLow[rid], high = snapshot.prefectureHigh[rid];
      if (low === 0 && high === 0) { if (snapshot.overseas[rid] === 0) notPlaced++; } else {
        for (let bits = low; bits !== 0; bits &= bits - 1) prefecture[31 - Math.clz32(bits & -bits)]++;
        for (let bits = high; bits !== 0; bits &= bits - 1) prefecture[32 + 31 - Math.clz32(bits & -bits)]++;
      }
    }
    if (company) company[snapshot.tag[rid]]++;
    if (employment) { const bits = snapshot.employment[rid]; if (bits === 0) employment[EMPLOYMENT_TYPES.length]++; else for (let i = 0; i < EMPLOYMENT_TYPES.length; i++) if (bits & (1 << i)) employment[i]++; }
    if (remote) remote[snapshot.remote[rid]]++;
    if (pay) pay[snapshot.period[rid]]++;
    if (bands) { const period = bandedAt[snapshot.period[rid]]; if (period !== undefined && snapshot.bottom[rid] > 0) bands[period][bandOf(SALARY_BANDS[period], snapshot.bottom[rid])]++; }
    if (overtime) overtime[snapshot.overtime[rid]]++;
  }
  const out = {};
  for (const name of wanted) {
    if (name === 'prefecture' && prefecture) {
      const named = prefecture.map((n, i) => [PREFECTURES[i], n, i]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(([prefName, n]) => [prefName, n]);
      out.prefecture = { ...Object.fromEntries(named), ...(notPlaced > 0 ? { not_placed: notPlaced } : {}) };
    } else if (name === 'company_type' && company) {
      out.company_type = without({ ...Object.fromEntries(COMPANY_TAGS.map((tag, i) => [tag, company[i + 1]])), not_tagged: company[0] });
    } else if (name === 'salary_band' && bands) {
      out.salary_band = Object.fromEntries(Object.entries(bands).map(([period, counts]) => [period, without(Object.fromEntries(BAND_NAMES[period].map((band, i) => [band, counts[i]])))]).filter(([, counts]) => Object.keys(counts).length));
    } else if (name === 'employment' && employment) {
      out.employment = without({ ...Object.fromEntries(EMPLOYMENT_TYPES.map((type, i) => [type, employment[i]])), not_stated: employment[EMPLOYMENT_TYPES.length] });
    } else if (name === 'remote' && remote) {
      out.remote = without({ ...Object.fromEntries(REMOTE_CHOICES.map((choice, i) => [choice, remote[i + 1]])), not_stated: remote[0] });
    } else if (name === 'pay_stated' && pay) {
      out.pay_stated = without({ ...Object.fromEntries(PAY_PERIODS.map((period) => [period, pay[payAt(period)]])), not_stated: pay[0] });
    } else if (name === 'overtime_stated' && overtime) {
      out.overtime_stated = without(Object.fromEntries(OVERTIME_ORDER.map((kind) => [kind, overtime[OVERTIME_KINDS.indexOf(kind)]])));
    }
  }
  return out;
}
