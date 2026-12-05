// Fewer repeats in a list of postings (search_jobs, match_resume and filter_jobs): the same posting under several companies is one result, and so is one position of a company
// at several places.
//
// Things the model does not need twice are folded away, in the order the postings come (best first):
//   same text   a posting with the same title, location and text as one that is already in the list is not a result of its own: the result names it (tools.mjs same_text).
//               Sibling and group companies post one page under each of their names; in the data 6,155 of 113,588 postings are such copies. A copy is folded into the
//               result that is there, whichever company it is, and whether or not that company has used up its share.
//   same title  a posting of the same company with the same title (folded like the search folds) as a result that is already in the list is the same position at another place
//               or store (a care company posts one 正看護師 for each of its stores): the result lists it, by id and location (same_title). Different
//               positions of one company are different results: nothing hides them. A call that names one company asks for all of its postings, so it folds no titles.
//   Every posting that is folded is named, so that an id of it is in the answer and a page of a list can be followed by the next without a posting that no page names: a result names five
//   copies of each kind at most (MAX_NAMED), and the sixth is a result of its own that takes the next five (1,192 groups of the real serving file have more than six postings; counting the
//   postings beyond the fifth without naming them hid 31% of the matches of 販売スタッフ from every page).
//   company cap an operator who wants it can set a cap: a company that already has `perCompany` results in the list gets no more (0, the default, is no cap). The postings
//               left out are counted. A call that names one company has no cap (tools.mjs passes perCompany 0).
// The list ends at `limit` results; a further posting that would have been a result of its own is `more`. Folded postings that come after that point are not seen, so the counts
// are of what was read up to there. Only postings that were read and passed every test of the call are offered here (public mode, the filters), so a posting that may not be
// shown is never named or counted.
import { createHash } from 'node:crypto';
import { fold } from './fold.mjs';

export const MAX_NAMED = 5; // the most postings of each kind (same text, same title) that a result names; the next posting of that kind is a result of its own

// What makes two postings the same: the title, the location and the text, all of them as stored. A posting with no text is nothing that can be the same as another.
export function identityOf(row) {
  if (typeof row.text !== 'string' || row.text === '') return null;
  return createHash('sha1').update(row.title ?? '').update('\u0000').update(row.location ?? '').update('\u0000').update(row.text).digest('base64');
}

// What makes two postings of a company the position: its title as the search folds it. A posting with no title (or only blanks) is no position that another can be.
const positionOf = (row) => {
  const title = typeof row.title === 'string' ? fold(row.title).trim() : '';
  return title === '' ? null : `${row.hojin_bango}\u0000${title}`;
};

export function createCollector({ limit, perCompany = 0, sameTitle = true }) {
  const entries = []; // {row, result, same: [row], titled: [row]}
  const byIdentity = new Map();
  const byPosition = new Map();
  const perCo = new Map();
  const folded = { same_text: 0, same_title: 0, company_cap: 0 };
  let more = false;
  return {
    // row: a posting that passed every test; make(): its result, called only for a posting that becomes one. -> 'added' | 'same_text' | 'same_title' | 'company_cap' | 'more' (the
    // list is full and this one would have been a result of its own: the caller stops)
    offer(row, make) {
      const identity = identityOf(row);
      const twin = identity === null ? undefined : byIdentity.get(identity);
      if (twin && twin.same.length < MAX_NAMED) { twin.same.push(row); folded.same_text++; return 'same_text'; }
      const position = sameTitle ? positionOf(row) : null;
      const head = position === null ? undefined : byPosition.get(position);
      if (head && head.titled.length < MAX_NAMED) {
        head.titled.push(row);
        if (identity !== null) byIdentity.set(identity, head); // a copy of this one, at another company, is a copy of the result that lists it
        folded.same_title++;
        return 'same_title';
      }
      if (perCompany > 0 && (perCo.get(row.hojin_bango) ?? 0) >= perCompany) { folded.company_cap++; return 'company_cap'; }
      if (entries.length >= limit) { more = true; return 'more'; }
      const entry = { row, result: make(), same: [], titled: [] };
      entries.push(entry);
      if (identity !== null) byIdentity.set(identity, entry);
      if (position !== null) byPosition.set(position, entry);
      perCo.set(row.hojin_bango, (perCo.get(row.hojin_bango) ?? 0) + 1);
      return 'added';
    },
    // named(row, resultRow) -> how a posting folded as a copy is named in the result of the one it is a copy of; titled(row, resultRow) -> how one of the same position is listed
    finish(named, titled) {
      for (const { row, result, same, titled: others } of entries) {
        if (same.length) {
          result.same_text = same.map((other) => named(other, row));
        }
        if (others.length) {
          result.same_title = others.map((other) => titled(other, row));
        }
      }
      const counts = Object.fromEntries(Object.entries(folded).filter(([, n]) => n > 0));
      return { results: entries.map((entry) => entry.result), more, folded: Object.keys(counts).length ? counts : undefined };
    },
  };
}
