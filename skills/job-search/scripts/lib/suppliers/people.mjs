// The people search (recorded 2026-11-24). Input: `query` with filters, each {include: [...]}, and `pagination.size`.
// Result: {total, success, leads[], pagination}; a lead has firstname, lastname, headline, profileUrl, lastJobTitle,
// lastCompanyName and address (a place as free text). The skill never opens profileUrl: it only shows it to the person.
import { nameMatches } from '../company.mjs';
export const HOST = 'x402.orthogonal.com';
export const KIND = 'people_search';

// With no website known, the search runs by company name and city (RECORDED 2026-11-25: the name filter works); its results are weak unless their company matches a known domain or the board's company name (see `adapter`).
export function mapper({ website, company, titles, city, count, pastCompany }) {
  const domain = String(website || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0];
  if (!domain && !company) throw new Error('no employer website or company name for the people search');
  const query = { ...(domain ? { currentCompanyWebsite: { include: [domain] } } : { currentCompanyName: { include: [company] } }), ...(Array.isArray(titles) && titles.length ? { currentJobTitle: { include: titles } } : {}), ...(pastCompany ? { pastCompanyName: { include: [pastCompany] } } : {}) };
  if (city) query.location = { include: [city] };
  return { query, pagination: { size: Number.isInteger(count) && count > 0 ? Math.min(count, 25) : 5 } };
}

const str = (v) => (typeof v === 'string' ? v : '');
// A normal empty answer ({total: 0}) is not an error: nobody was found. A person found this way is a likely contact, not
// a confirmed hiring manager, so the contact is marked not confirmed.
const hostOfUrl = (u) => {
  try {
    return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};
const liPath = (u) => str(u).toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');

// `known`: the company's names (the posting's and the board's), a domain (`website`) and the company's LinkedIn page (`linkedinUrl`,
// from a company lookup). A person whose company host, LinkedIn page or name shows another company is never recorded. One found
// without a website whose company nothing confirms is weak. Whether a title fits, a headline is out of date, or a place is near the job
// is the model's and the person's call: the lead's place is kept on the contact for it.
export function adapter(res, { jobKey, city, names = [], website = null, linkedinUrl = null }) {
  if (!res || typeof res.success !== 'boolean' || !Array.isArray(res.leads)) throw new Error('the result has no leads list');
  const known = (names || []).filter(Boolean);
  const domain = website ? hostOfUrl(website) : '';
  // true: the lead's company is the one; false: it is another company; null: nothing on the lead to tell
  const sameCompany = (l) => {
    const c = str(l && l.lastCompanyName);
    const host = hostOfUrl(l && l.lastCompanyWebsite);
    if (domain && host) return host === domain || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`); // the host, never the path
    if (linkedinUrl && str(l && l.lastCompanyUrl) && liPath(l.lastCompanyUrl) === liPath(linkedinUrl)) return true;
    if (domain) return null; // a domain is known and the lead shows none: the search filter did the matching
    if (c && known.length) return known.some((n) => nameMatches(n, c));
    return null;
  };
  const kept = res.leads.filter((l) => sameCompany(l) !== false);
  const contacts = kept.map((l) => {
    const name = `${str(l.firstname)} ${str(l.lastname)}`.trim();
    if (!name || !str(l.profileUrl)) throw new Error('a lead has no name or profile link');
    const title = str(l.lastJobTitle);
    const weak = !website && sameCompany(l) !== true;
    return { name, title, sourceUrl: l.profileUrl, how: 'LinkedIn profile (write from your own account; the skill never opens LinkedIn)', cares: str(l.headline) || title || `engineering at ${str(l.lastCompanyName) || 'the company'}`, channel: 'linkedin', basis: 'likely', notConfirmed: true, ...(str(l.address) ? { place: str(l.address) } : {}), ...(weak ? { weak: true } : {}) };
  });
  return { jobKey, contacts, total: res.total === undefined ? contacts.length : res.total, found: res.leads.length, city: str(city) };
}
