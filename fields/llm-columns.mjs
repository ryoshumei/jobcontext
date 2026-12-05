// The columns of job_fields that the answer of a model fills, the columns that say where it came from, and the words and the bounds of their values: what the server and the test fixtures
// need to read those columns, and nothing of how they are made. Data only: this module imports nothing and reads no file. The question that a model is asked about each posting, its prompt
// and the checks of its answers are a step of the operator's pipeline, not part of the server; that step takes these names from here.
//
// The words a column holds; 'unspecified': the posting does not say (NULL: the posting was not looked at).
export const SALARY_PERIODS = ['year', 'month', 'day', 'hour', 'unspecified'];
export const LANGUAGE_STATUS = ['required', 'not_required', 'either', 'unspecified'];
export const LANGUAGE_LEVELS = ['conversational', 'business', 'native'];
export const WORK_AUTH = ['existing_required', 'visa_provided', 'unspecified'];
export const REMOTE = ['full', 'hybrid', 'onsite', 'unspecified'];
// who the work is done for: the employer's own product or systems, the client's site (placed on client projects, SES, dispatch), projects delivered to clients without a statement that the person sits at the client
export const ENGAGEMENT = ['in_house', 'client_site', 'client_project', 'unspecified'];
// [lowest, highest] yen a salary of each period can be. Outside is a slip of units (月給32万円 written as 3,200,000: seen in production answers), not a salary. The edges are wide on purpose:
// a true figure must never be dropped for being unusual (a monthly pay of 20,000 to 60,000 yen is on a real posting), only a figure that cannot be a salary of that period.
export const SALARY_BOUNDS = { year: [1_000_000, 50_000_000], month: [10_000, 2_000_000], day: [1_500, 200_000], hour: [300, 50_000] };
// More hours of fixed overtime than this cannot be a month's (the legal limit is 100): a figure per year (a yearly count of fixed overtime hours beside an annual salary), or a slip.
export const MAX_FIXED_OVERTIME_HOURS = 100;
// More years of experience than this are not a working life's: a year of the calendar read as a number of years (2025), or a slip.
export const MAX_EXPERIENCE_YEARS = 40;

// [name, SQLite definition] of the job_fields columns of the answer (fields/db.mjs addColumns). NULL = the posting says nothing (or was not looked at).
export const LLM_COLUMNS = [
  ['salary_min_jpy', 'INTEGER'], ['salary_max_jpy', 'INTEGER'], ['salary_period', 'TEXT'],
  ['fixed_overtime_hours', 'INTEGER'],
  ['ja_requirement', 'TEXT'], ['ja_level', 'TEXT'], ['en_requirement', 'TEXT'], ['en_level', 'TEXT'],
  ['work_auth', 'TEXT'], ['work_location', 'TEXT'], ['remote', 'TEXT'], ['onsite_days_per_week', 'INTEGER'],
  ['required_experience_years', 'INTEGER'], ['engagement', 'TEXT'],
];
// [name, SQLite definition] of the columns that say where the values of a row came from: the model, the version of the question, and when (NULL: no model wrote the row).
export const PROVENANCE_COLUMNS = [['llm_model', 'TEXT'], ['llm_prompt_version', 'TEXT'], ['llm_at', 'TEXT']];
