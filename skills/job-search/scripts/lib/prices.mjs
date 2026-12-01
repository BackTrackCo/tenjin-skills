import { graph } from './graph.mjs';

// What each Tenjin capability costs, as estimates: the recorded provider price, plus the routing fee (15%) for a routed query only,
// rounded up to a tenth of a cent, kept in graph.json under `prices` with the date they were checked and how each need goes (`via`:
// a routed query, or a catalog tool id, which carries no routing fee). Every figure in a hint or the ask is built from this data, so
// a price change flows into the text.
const price = (need) => graph().prices.needs[need].estimateCents;
const tenths = (cents) => Math.round(cents * 10);

export const fmt = (cents) => `${Number.isInteger(cents) ? cents : (Math.round(cents * 10) / 10).toString()}¢`;
const sumTenths = (...needs) => needs.reduce((n, k) => n + tenths(price(k)), 0);

// A search row is one call of one tool (the board search, the job listing search, X posts or LinkedIn posts), so a row costs between
// the cheapest and the dearest of these. The writer decides how many rows there are: code adds no count and no budget.
const ROW_NEEDS = ['board_search', 'job_postings', 'job_posts_x', 'job_posts_linkedin'];
export const rowRange = () => [Math.min(...ROW_NEEDS.map(price)), Math.max(...ROW_NEEDS.map(price))];
export const rowText = () => { const [lo, hi] = rowRange(); return lo === hi ? fmt(lo) : `${fmt(lo)} to ${fmt(hi)}`; };
// What the saved rows cost for one run of all of them, from the rows and the prices in graph.json (a tool id has its price key).
const ROW_PRICE = { 'exa-search': 'board_search', 'openwebninja-jsearch': 'job_postings', 'anyapi-x-search': 'job_posts_x', 'anyapi-linkedin-search-posts': 'job_posts_linkedin' };
export const rowsCostCents = (rows = []) => rows.reduce((n, r) => n + tenths(price(ROW_PRICE[r.tool] || 'board_search')), 0) / 10;
export const contactsCents = () => price('people_search');
export const contactsWithLookupCents = () => (tenths(price('people_search')) + tenths(price('company_lookup'))) / 10;

export function paceText(frequency = 'daily', rows = []) {
  const again = frequency === 'twice_daily' ? 'twice a day' : frequency === 'weekly' ? 'once a week' : 'once a day';
  const live = rows.filter((r) => !r.held);
  if (live.length) return `The ${live.length} saved search row${live.length > 1 ? 's' : ''} run again ${again}, about ${fmt(rowsCostCents(live))} for each time`;
  return `The saved search rows run again ${again}, about ${rowText()} for each row each time`;
}

// The hint lines, one per moment, said once. Writing has no line until the Neon switch.
export function hintLines() {
  return {
    daily_search: `With Tenjin, each search can also cover job postings from LinkedIn, Indeed and other job boards, posts on X and LinkedIn, and company job boards directly. The searches run in code; a short planning step and the check of each new job use some of your Claude usage. About ${rowText()} for each search row.`,
    employer_posting: `With Tenjin, I can look up this company's careers page to find its own application page, for about ${fmt(price('careers_page'))}.`,
    contacts: `With Tenjin, I can search for a hiring manager or team lead for the jobs where I found nobody: about ${fmt(contactsCents())} a job, or about ${fmt(contactsWithLookupCents())} when I first need to look up the company's website.`,
    events: `With Tenjin, I can also search the web, public X posts and public LinkedIn posts (also your contacts' own posts) for events by these companies, for about ${fmt(price('board_search') + price('event_posts_x') + price('event_posts_linkedin'))} a company, and a little more for each contact.`,
    linkedin_resume: `With Tenjin, I can read your LinkedIn profile from this link, once, for about ${fmt(price('linkedin_profile'))}.`,
  };
}
export const outdatedLine = (version) => `Your Tenjin${version ? ` (${version})` : ''} is out of date. Update it to turn these on again.`;

// The list in the ask: each capability with its own price.
export function offerItems() {
  return {
    sources: 'More job sources: postings from LinkedIn, Indeed and other job boards across the web',
    boards: 'A direct search of company job boards (Greenhouse, Lever, Ashby)',
    posting: `The company's own application page for a job you saw on another site: about ${fmt(price('careers_page'))} a job`,
    contacts: `A hiring manager or team lead to contact when the free search finds nobody: about ${fmt(contactsCents())} a job, or about ${fmt(contactsWithLookupCents())} when the company's website must be looked up first`,
    linkedin: `Your LinkedIn profile link read as your resume: about ${fmt(price('linkedin_profile'))}, once`,
    background: 'These searches run in the background in code; a short planning step and the check of each new job use some of your Claude usage',
  };
}
export const searchRoundNote = () => `  These run as search rows, for about ${rowText()} each.`;
export const pricesCheckedAt = () => graph().prices.checkedAt;
