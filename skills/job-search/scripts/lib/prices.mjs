import { graph } from './graph.mjs';
import { intervalMsOf, intervalWords, frequencyOf } from './schedule.mjs';
import { periodLimit } from './apply.mjs';
import { ruleValue } from './overlay.mjs';

// What each Tenjin capability costs, as estimates: the recorded provider price, plus the routing fee (15%) for a routed query only,
// rounded up to a tenth of a cent, kept in graph.json under `prices` with the date they were checked and how each need goes (`via`:
// a routed query, or a catalog tool id, which carries no routing fee). Every figure in a hint or the ask is built from this data, so
// a price change flows into the text.
const price = (need) => graph().prices.needs[need].estimateCents;
const tenths = (cents) => Math.round(cents * 10);

export const fmt = (cents) => `${Number.isInteger(cents) ? cents : (Math.round(cents * 10) / 10).toString()}¢`;
const sumTenths = (...needs) => needs.reduce((n, k) => n + tenths(price(k)), 0);

// A paid search is one call of one tool (the board search, the job listing search, X posts or LinkedIn posts), so it costs between the
// cheapest and the dearest of these. The parent decides how many run: code adds no count and no budget.
const SEARCH_NEEDS = ['board_search', 'job_postings', 'job_posts_x', 'job_posts_linkedin'];
export const searchRange = () => [Math.min(...SEARCH_NEEDS.map(price)), Math.max(...SEARCH_NEEDS.map(price))];
export const searchText = () => { const [lo, hi] = searchRange(); return lo === hi ? fmt(lo) : `${fmt(lo)} to ${fmt(hi)}`; };
// What the paid searches of the history cost, from the prices in graph.json (a tool id has its price key).
const TOOL_PRICE = { 'exa-search': 'board_search', 'openwebninja-jsearch': 'job_postings', 'anyapi-x-search': 'job_posts_x', 'anyapi-linkedin-search-posts': 'job_posts_linkedin' };
export const toolCents = (tool) => price(TOOL_PRICE[tool] || 'board_search');
export const searchCostCents = (entries = []) => entries.reduce((n, e) => n + (e.paid ? tenths(toolCents(e.tool)) : 0), 0) / 10;
export const contactsCents = () => price('people_search');
export const contactsWithLookupCents = () => (tenths(price('people_search')) + tenths(price('company_lookup'))) / 10;

export function paceText(frequency = 'daily') {
  const again = intervalWords(frequency);
  return `Each paid search costs about ${searchText()}. A search round happens ${again}, and the number of paid searches in it depends on how many jobs you need`;
}

// The hint lines, one per moment, said once. Writing has no line until the Neon switch.
export function hintLines() {
  return {
    daily_search: `With Tenjin, each search can also cover job postings from LinkedIn, Indeed and other job boards, posts on X and LinkedIn, and company job boards directly. Your session plans the round and short helper runs do the searches, so they use some of your Claude usage, and so does the check of each new job. About ${searchText()} for each paid search.`,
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
    background: 'Planning the search and checking each new job use some of your Claude usage',
  };
}
export const searchRoundNote = () => `  These run as paid searches, for about ${searchText()} each.`;
export const pricesCheckedAt = () => graph().prices.checkedAt;

// ---- the month --------------------------------------------------------------------------------------------------
// What Tenjin's paid sources cost in a month for the person's plan: the prices above times the plan (the positions of a round, how
// often a round runs, the contact count, events on or off). The fixed numbers (paid searches for each size, the share of jobs that need
// an application page, the share of contact searches that need a company lookup) live in graph.json `prices.month` with their basis
// and date. It is an estimate, and `{cents, parts}` says what each part is. The count of positions for a round is read by
// `periodLimit`, as the search reads it; this function adds no rule of its own about it.
const model = () => graph().prices.month;
const searchAvgCents = () => SEARCH_NEEDS.reduce((n, k) => n + price(k), 0) / SEARCH_NEEDS.length;
const searchesFor = (jobs) => {
  const m = model().paidSearches;
  return jobs === null ? m.allPerRound : Math.max(m.minPerRound, Math.ceil(jobs * m.perJob));
};
const roundCents = (jobs) => {
  const m = model();
  const searches = searchesFor(jobs);
  const forJobs = jobs === null ? m.allJobsPerDay.value : jobs;
  return { searches, searchCents: searches * searchAvgCents(), pageCents: forJobs * m.applicationPageShare.value * price('careers_page'), jobs: forJobs };
};
// The overlay of a plan the person has not chosen yet ("recommended" and "all"), so the options of the plan question show their month.
export const planOverlay = (kind) => ({ rules: kind === 'all' ? [{ effect: 'period_max', value: 'none' }] : [] });

export function monthlyEstimate(profile = {}, overlay = { rules: [] }, now = Date.now()) {
  const m = model();
  const freq = frequencyOf(profile);
  const roundsInMonth = Math.max(1, Math.round((m.daysInMonth * 24 * 3600000) / intervalMsOf(freq)));
  const rule = ruleValue(overlay, 'period_max');
  const perRound = periodLimit(overlay, { profile, now, ignoreCatchUp: true });
  const all = rule !== undefined && rule !== null && perRound === null;
  const rec = graph().search.recommended;
  // The first round can be bigger than the rest: the person's catch-up, or the recommended first size when no number was set.
  const firstNumber = all ? null : rule && typeof rule === 'object' && Number.isInteger(rule.catchUp) ? rule.catchUp : rule === undefined || rule === null ? rec.first : perRound;
  const later = all ? null : perRound === null || perRound === undefined ? periodLimit({ rules: [{ effect: 'period_max', value: rec.perRound }] }, { profile, now }) : perRound;
  const first = roundCents(firstNumber);
  const next = roundCents(later);
  const searchesCents = first.searchCents + (roundsInMonth - 1) * next.searchCents;
  const pagesCents = first.pageCents + (roundsInMonth - 1) * next.pageCents;
  const jobsInMonth = first.jobs + (roundsInMonth - 1) * next.jobs;
  const contactRule = ruleValue(overlay, 'contact_count');
  const contactJobs = contactRule === 'all' ? jobsInMonth : Math.min(jobsInMonth, Number.isInteger(Number(contactRule)) && Number(contactRule) > 0 ? Number(contactRule) : m.defaultContactJobs);
  const contactsTotal = contactJobs * (price('people_search') + m.companyLookupShare.value * price('company_lookup'));
  const eventsTotal = profile.events === true ? jobsInMonth * m.eventsCompaniesShare.value * (price('board_search') + price('event_posts_x') + price('event_posts_linkedin')) : 0;
  const tenth = (c) => Math.round(c * 10) / 10;
  const parts = { searches: tenth(searchesCents), applicationPages: tenth(pagesCents), contacts: tenth(contactsTotal), events: tenth(eventsTotal) };
  const cents = tenth(searchesCents + pagesCents + contactsTotal + eventsTotal);
  return { cents, parts, rounds: roundsInMonth, jobs: Math.round(jobsInMonth), frequency: freq, checkedAt: m.checkedAt, estimate: true };
}
// The busiest day of a plan: the first run plus that day's paid work (the rounds that fit in a day, with the people and events work of their jobs), from the same rates as monthlyEstimate. Used to size a daily budget.
export function busiestDay(profile = {}, overlay = { rules: [] }, now = Date.now()) {
  const m = model();
  const freq = frequencyOf(profile);
  const perDay = Math.max(1, Math.round(86400000 / intervalMsOf(freq)));
  const rule = ruleValue(overlay, 'period_max');
  const perRound = periodLimit(overlay, { profile, now, ignoreCatchUp: true });
  const all = rule !== undefined && rule !== null && perRound === null;
  const rec = graph().search.recommended;
  const firstNumber = all ? null : rule && typeof rule === 'object' && Number.isInteger(rule.catchUp) ? rule.catchUp : rule === undefined || rule === null ? rec.first : perRound;
  const later = all ? null : perRound === null || perRound === undefined ? periodLimit({ rules: [{ effect: 'period_max', value: rec.perRound }] }, { profile, now }) : perRound;
  // With no number set the first run is at least the recommended first size.
  const first = roundCents(all ? Math.max(rec.first, m.allJobsPerDay.value) : firstNumber);
  const next = roundCents(later);
  const searches = first.searchCents + (perDay - 1) * next.searchCents;
  const pages = first.pageCents + (perDay - 1) * next.pageCents;
  const jobs = first.jobs + (perDay - 1) * next.jobs;
  const contactRule = ruleValue(overlay, 'contact_count');
  const contactJobs = contactRule === 'all' ? jobs : Math.min(jobs, Number.isInteger(Number(contactRule)) && Number(contactRule) > 0 ? Number(contactRule) : m.defaultContactJobs);
  const contacts = contactJobs * (price('people_search') + m.companyLookupShare.value * price('company_lookup'));
  const events = profile.events === true ? jobs * m.eventsCompaniesShare.value * (price('board_search') + price('event_posts_x') + price('event_posts_linkedin')) : 0;
  return { cents: Math.round((searches + pages + contacts + events) * 10) / 10, rounds: perDay, jobs: Math.round(jobs) };
}
// A daily budget in whole dollars: about 2 times the busiest day, rounded up, and at least 1.
export const dailyBudgetUsd = (profile, overlay, now) => Math.max(1, Math.ceil((2 * busiestDay(profile, overlay, now).cents) / 100));
export const dollars = (cents) => `$${(Math.round(cents) / 100).toFixed(2)}`;
export const monthText = (est) => `about ${dollars(est.cents)} a month with Tenjin`;
