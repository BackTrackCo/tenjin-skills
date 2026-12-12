import { graph } from './graph.mjs';
import { intervalMsOf, intervalWords, frequencyOf } from './schedule.mjs';
import { periodLimit } from './apply.mjs';
import { ruleValue } from './overlay.mjs';
import { promptExtraTokens } from './writing.mjs';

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

// The hint lines, one per moment, said once.
export function hintLines() {
  return {
    daily_search: `With Tenjin, each search can also cover job postings from LinkedIn, Indeed and other job boards, posts on X and LinkedIn, and company job boards directly. Your session plans the round and short helper runs do the searches, so they use some of your Claude usage, and so does the check of each new job. About ${searchText()} for each paid search.`,
    employer_posting: `With Tenjin, I can look up this company's careers page to find its own application page, for about ${fmt(price('careers_page'))}.`,
    contacts: `With Tenjin, I can search for a hiring manager or team lead for the jobs where I found nobody: about ${fmt(contactsCents())} a job, or about ${fmt(contactsWithLookupCents())} when I first need to look up the company's website.`,
    events: `With Tenjin, I can also search the web, public X posts and public LinkedIn posts (also your contacts' own posts) for events by these companies, for about ${fmt(price('board_search') + price('event_posts_x') + price('event_posts_linkedin'))} a company, and a little more for each contact.`,
    linkedin_resume: `With Tenjin, I can read your LinkedIn profile from this link, once, for about ${fmt(price('linkedin_profile'))}.`,
    writing: `With Tenjin, a better writing model can write these answers with your own writing rules, for about ${fmt(Math.round(writerJobCents({ applications: 3, intros: 1 }) / 3))} an application at the default pace. More of your Claude plan stays free.`,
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

// One model of a plan, shared by the month and the busiest day: the cost of its first round (the person's catch-up, the recommended first
// size when no number was set, or at least that size when there is no number at all) and of each later round, with the people and events
// work that follows from the jobs of a span of rounds.
function planModel(profile, overlay, now) {
  const m = model();
  const rule = ruleValue(overlay, 'period_max');
  const perRound = periodLimit(overlay, { profile, now, ignoreCatchUp: true });
  const all = rule !== undefined && rule !== null && perRound === null;
  const rec = graph().search.recommended;
  const firstNumber = all ? null : rule && typeof rule === 'object' && Number.isInteger(rule.catchUp) ? rule.catchUp : rule === undefined || rule === null ? rec.first : perRound;
  const later = all ? null : perRound === null || perRound === undefined ? periodLimit({ rules: [{ effect: 'period_max', value: rec.perRound }] }, { profile, now }) : perRound;
  const first = roundCents(all ? Math.max(rec.first, m.allJobsPerDay.value) : firstNumber);
  const next = roundCents(later);
  return { m, first, next };
}
const tenth = (c) => Math.round(c * 10) / 10;
// The cost of `rounds` rounds, the first one the plan's first round.
function costOf(profile, overlay, now, rounds, spanDays) {
  const { m, first, next } = planModel(profile, overlay, now);
  const searchesCents = first.searchCents + (rounds - 1) * next.searchCents;
  const pagesCents = first.pageCents + (rounds - 1) * next.pageCents;
  const jobs = first.jobs + (rounds - 1) * next.jobs;
  const contactRule = ruleValue(overlay, 'contact_count');
  // a number the person set is the best jobs for each week, so a span of days carries that many weeks of it; with none set, the default is a one-time five
  const weekly = Number.isInteger(Number(contactRule)) && Number(contactRule) > 0 ? Number(contactRule) * Math.max(1, spanDays / 7) : null;
  const contactJobs = contactRule === 'all' ? jobs : Math.min(jobs, weekly !== null ? weekly : m.defaultContactJobs);
  const contactsTotal = contactJobs * (price('people_search') + m.companyLookupShare.value * price('company_lookup'));
  const eventsTotal = profile.events === true ? jobs * m.eventsCompaniesShare.value * (price('board_search') + price('event_posts_x') + price('event_posts_linkedin')) : 0;
  const parts = { searches: tenth(searchesCents), applicationPages: tenth(pagesCents), contacts: tenth(contactsTotal), events: tenth(eventsTotal) };
  return { cents: tenth(searchesCents + pagesCents + contactsTotal + eventsTotal), parts, jobs: Math.round(jobs) };
}
export function monthlyEstimate(profile = {}, overlay = { rules: [] }, now = Date.now()) {
  const m = model();
  const freq = frequencyOf(profile);
  const roundsInMonth = Math.max(1, Math.round((m.daysInMonth * 24 * 3600000) / intervalMsOf(freq)));
  const c = costOf(profile, overlay, now, roundsInMonth, m.daysInMonth);
  return { cents: c.cents, parts: c.parts, rounds: roundsInMonth, jobs: c.jobs, frequency: freq, checkedAt: m.checkedAt, estimate: true };
}
// The busiest day of a plan: the first run plus that day's paid work (the rounds that fit in a day), from the same model as the month.
// Used to size a daily budget.
export function busiestDay(profile = {}, overlay = { rules: [] }, now = Date.now()) {
  const perDay = Math.max(1, Math.round(86400000 / intervalMsOf(frequencyOf(profile))));
  const c = costOf(profile, overlay, now, perDay, 7); // the busiest day can carry a whole week's contacts
  return { cents: c.cents, rounds: perDay, jobs: c.jobs, parts: c.parts };
}
// A daily budget in whole dollars: about 2 times the busiest day, rounded up, and at least 1.
export const dailyBudgetUsd = (profile, overlay, now) => Math.max(1, Math.ceil((2 * busiestDay(profile, overlay, now).cents) / 100));
// ---- the features: what each one costs in a month and on the busiest day -------------------------------------------------------------
// A money pick is a list of features: `sources` (paid searches, the employer's application page, and events when they are on), `contacts`
// (a hiring manager for the best jobs each week) and `writing` (the round's writer on a paid model). Each has its own month from the person's
// plan, and the amount and the daily budget of a pick are sums over the picked features only.
export const WEEKLY_CONTACTS = 5;
// The person's own contact count stays theirs; with none set, the weekly five.
export const withContacts = (overlay) => ((overlay.rules || []).some((r) => r.effect === 'contact_count') ? overlay : { ...overlay, rules: [...(overlay.rules || []), { effect: 'contact_count', value: WEEKLY_CONTACTS }] });
const writer = () => graph().prices.writing;
const tokenCents = (inTokens, outTokens) => ((inTokens * writer().inPerMillionUsd) + (outTokens * writer().outPerMillionUsd)) / 1e4;
// One writer job is one round: a fixed part for the job, a part for each application that needs new writing and a part for each intro. The model's
// reasoning is a fixed part plus one term for each text it writes (an application or an intro).
// `extraInTokens`: input tokens of prompt text that the measured fixed part holds none of (the person's writing rules and the default rules).
export const writerJobCents = ({ applications = 0, intros = 0, extraInTokens = 0 } = {}) => {
  const w = writer();
  return tenth(tokenCents(w.job.inTokens + extraInTokens, w.job.reasoningTokens + (applications + intros) * w.job.reasoningPerItem) + applications * tokenCents(w.application.inTokens, w.application.outTokens) + intros * tokenCents(w.intro.inTokens, w.intro.outTokens));
};
// The hiring-manager intros ride in the round's writer call (the round carries the contacts that can be messaged), at the person's weekly
// contact count spread over the rounds of a week; a referral request is its own writer job with the fixed part.
const weeklyIntros = (overlay, jobsPerRound, rounds, days) => {
  const v = ruleValue(overlay, 'contact_count');
  if (v === undefined || v === null) return 0;
  const perWeek = v === 'all' ? jobsPerRound * ((rounds * 7) / days) : Number(v);
  return Number.isFinite(perWeek) && perWeek > 0 ? (perWeek * writer().introsPerContactJob.value * days) / 7 / rounds : 0;
};
const writingRound = (jobs, extraIntros = 0) => writerJobCents({ applications: jobs * writer().newWritingShare.value, intros: writer().introsPerRound.value + extraIntros, extraInTokens: promptExtraTokens() });
export function featureMonths(profile = {}, overlay = { rules: [] }, now = Date.now()) {
  const m = model();
  const rounds = Math.max(1, Math.round((m.daysInMonth * 24 * 3600000) / intervalMsOf(frequencyOf(profile))));
  const base = monthlyEstimate(profile, overlay, now);
  const contacts = monthlyEstimate(profile, withContacts(overlay), now).parts.contacts;
  const { next } = planModel(profile, overlay, now);
  const intros = weeklyIntros(overlay, next.jobs, rounds, m.daysInMonth);
  return { sources: tenth(base.cents - base.parts.contacts), contacts, writing: tenth(rounds * writingRound(next.jobs, intros)) };
}
export function featureDays(profile = {}, overlay = { rules: [] }, now = Date.now()) {
  const day = busiestDay(profile, overlay, now);
  const withC = busiestDay(profile, withContacts(overlay), now);
  const { first, next } = planModel(profile, overlay, now);
  const intros = weeklyIntros(overlay, next.jobs, day.rounds, 1);
  return { sources: tenth(day.parts.searches + day.parts.applicationPages + day.parts.events), contacts: withC.parts.contacts, writing: tenth(writingRound(first.jobs, 0) + (day.rounds - 1) * writingRound(next.jobs, intros) + writerJobCents({ intros: 1, extraInTokens: promptExtraTokens() })) };
}
export const dollars = (cents) => `$${(Math.round(cents) / 100).toFixed(2)}`;
export const monthText = (est) => `about ${dollars(est.cents)} a month with Tenjin`;
