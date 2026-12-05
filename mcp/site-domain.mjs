// The domain a website belongs to. registrableDomain: the registrable domain of a host, which tells "the same site" from "another one". domainOf: that domain for a URL, but
// only when its host can name a company; a host of an ATS or of a recruiting service that many companies share (../jobs/recruiting-hosts.mjs) is the vendor's, whichever company
// the page is about. build-aliases.mjs makes the names of the companies' websites with domainOf, and a step of the operator's pipeline (not in this repository) uses the same
// domainOf to flag the postings that sit on another company's site, so the two agree on what a site is.
import { fleetKey, isAtsHost } from '../jobs/recruiting-hosts.mjs';

// Registrable domain: the last two labels, three when the second-level label is a generic one under a country code
// (example.co.jp, example.com.au). Not a public-suffix list, which is enough to tell "same company site" from "other".
export function registrableDomain(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (/^\d+(\.\d+){3}$/.test(h) || h.includes(':')) return h;
  const l = h.split('.');
  if (l.length <= 2) return h;
  const generic = /^(co|com|or|ne|ac|ed|go|gr|lg|ad|org|net|gov|edu)$/;
  return l.slice(generic.test(l.at(-2)) && l.at(-1).length === 2 ? -3 : -2).join('.');
}

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };

// Services that give many companies a page of their own without being an ATS (one host, the company in the path): a page there names no owner either.
//   job-gear.net  job-gear.net/<company>/: a company's registered URL can be such a page, and the postings of every other company on the service would then seem to sit on its site
export const SHARED_SERVICE_DOMAINS = Object.freeze(['job-gear.net']);

// The domain a URL's site belongs to, or null (not a URL, or a host of an ATS or of a recruiting service: isAtsHost, fleetKey, SHARED_SERVICE_DOMAINS).
export const domainOf = (u) => {
  const h = u && hostOf(u);
  if (!h || isAtsHost(h) || fleetKey(h)) return null;
  const domain = registrableDomain(h);
  return SHARED_SERVICE_DOMAINS.includes(domain) ? null : domain;
};
