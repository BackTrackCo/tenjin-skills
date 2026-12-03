import { graph } from './graph.mjs';
import { dollars, fmt, monthlyEstimate, planOverlay, searchCostCents, contactsCents, dailyBudgetUsd } from './prices.mjs';
import { needOf } from './searchstate.mjs';
import { ruleValue } from './overlay.mjs';
import { frequencyOf, periodStart } from './schedule.mjs';

// Money: the one money choice at setup, the asks on the free path, the report lines and the runway. One tested place decides every
// money ask and every money line, from the ask ledger in `state.money`. Nothing here installs or funds anything: the install is a
// command the parent runs in an attended turn after the person's yes, and no function in scripts/ starts it.
//
// Counts come from the person's own data (fit jobs only, never the raw pile) or from a rate measured in their own search history.
// An estimate says "about". When no number is known the line leaves the count out; no number is ever made up.
export const DAY = 86400000;
export const AMOUNTS = { add5: 5, add10: 10 };
export const NOT_READY = ['missing', 'outdated', 'unfunded'];
const MAX_ASKS = 2;
const GAP_DAYS = 7;
const RUNWAY_DAYS = 14;
const MEASURED_AFTER_DAYS = 7;

export const moneyOf = (state) => ({ answer: null, answeredAt: null, noDay: null, asks: [], notNow: 0, dontAsk: false, weeklyAt: null, monthlyAt: null, runwayAskedAt: null, runwayLow: false, ...((state && state.money) || {}) });
export const dayOf = (now) => { const d = new Date(now); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const statusOf = (state) => (state.tenjin || {}).status || null;
const fitLive = (j) => j.mark === 'fit' && !['skipped', 'closed'].includes(j.status);

// ---- what Tenjin's paid sources would add, from the person's own data -------------------------------------------------------
const paidIds = (state) => new Set(((state.search || {}).history || []).filter((h) => h.paid).map((h) => h.id));
export function paidRate(state) {
  const ids = paidIds(state);
  if (ids.size < 3) return null; // too few paid searches to call it a rate
  const fit = Object.values(state.jobs || {}).filter((j) => fitLive(j) && ids.has(j.foundBy)).length;
  return { fitPerSearch: fit / ids.size, searches: ids.size };
}
export function moneyCounts(state, profile = {}, overlay = { rules: [] }, now = Date.now()) {
  const jobs = Object.values(state.jobs || {}).filter(fitLive);
  const noPage = jobs.filter((j) => !j.employerPosting).length;
  const requested = new Set(state.contactsRequested || []);
  const noContact = jobs.filter((j) => requested.has(j.key) && !((state.contacts || {})[j.key] || []).length).length;
  let shortfall = null;
  {
    // What the free sources found in the previous round (the period before this one, for a free path that writes no round record): fit
    // jobs only, submitted ones included, found in that round and not after it. Nothing found in it means no round ran, so no claim.
    const freq = frequencyOf(profile);
    const thisStart = periodStart(now, freq);
    const prevStart = periodStart(thisStart - 1, freq);
    const ids = paidIds(state);
    const inRound = jobs.filter((j) => { const t = Date.parse(j.firstSeen || 0); return t >= prevStart && t < thisStart && !ids.has(j.foundBy); });
    if (inRound.length) {
      const n = needOf(state, profile, overlay, now);
      if (n.number !== null && n.number > inRound.length) shortfall = { number: n.number, have: inRound.length, missing: n.number - inRound.length };
    }
  }
  return { fit: jobs.length, noPage, noContact, shortfall, rate: paidRate(state) };
}
// One line for each kind that has a number. Each says how many more jobs Tenjin's paid sources would search or find.
export function countLines(counts) {
  const out = [];
  const p = graph().prices.needs;
  if (counts.noPage > 0) out.push({ kind: 'noPage', count: counts.noPage, text: `${counts.noPage} of your ${counts.fit} fit job${counts.fit === 1 ? '' : 's'} ${counts.noPage === 1 ? 'has' : 'have'} no application page of the employer yet. Tenjin would look up ${counts.noPage === 1 ? 'its' : 'their'} page for about ${fmt(p.careers_page.estimateCents)}${counts.noPage === 1 ? '' : ' each'}.` });
  if (counts.noContact > 0) out.push({ kind: 'noContact', count: counts.noContact, text: `${counts.noContact} of your ${counts.fit} fit job${counts.fit === 1 ? '' : 's'} ${counts.noContact === 1 ? 'has' : 'have'} no contact yet. Tenjin would search for a hiring manager for about ${fmt(contactsCents())} a job.` });
  if (counts.shortfall) {
    const s = counts.shortfall;
    const base = `The free sources found ${s.have} of the ${s.number} fit jobs you set for a round.`;
    if (counts.rate && counts.rate.fitPerSearch > 0) {
      const more = Math.min(s.missing, Math.max(1, Math.round(counts.rate.fitPerSearch * Math.ceil(s.missing * graph().prices.month.paidSearches.perJob))));
      out.push({ kind: 'shortfall', count: more, estimate: true, text: `${base} Tenjin's paid searches would find about ${more} more (your own searches so far found about ${Math.round(counts.rate.fitPerSearch * 10) / 10} fit jobs for each paid search).` });
    } else out.push({ kind: 'shortfall', count: null, text: base });
  }
  return out;
}
const KIND_OF_MOMENT = { daily_search: 'shortfall', employer_posting: 'noPage', contacts: 'noContact' };

// ---- the figures: the month, the balance and the runway --------------------------------------------------------------
export function spendCents(state, now, windowMs = 30 * DAY) {
  const since = now - windowMs;
  const hist = ((state.search || {}).history || []).filter((h) => Date.parse(h.at) >= since);
  const calls = (state.paidCalls || []).filter((c) => Date.parse(c.at) >= since);
  const first = [...hist.filter((h) => h.paid).map((h) => Date.parse(h.at)), ...calls.map((c) => Date.parse(c.at))];
  return { cents: searchCostCents(hist) + calls.reduce((n, c) => n + (c.cents || 0), 0), firstAt: first.length ? Math.min(...first) : null };
}
// After 7 days of use the measured 30-day figure replaces the estimate.
export function monthCents(state, profile, overlay, now = Date.now()) {
  const s = spendCents(state, now);
  if (s.firstAt !== null && (now - s.firstAt) / DAY >= MEASURED_AFTER_DAYS) {
    const days = Math.min(30, (now - s.firstAt) / DAY);
    return { cents: Math.round((s.cents / days) * 30 * 10) / 10, measured: true };
  }
  return { cents: monthlyEstimate(profile, overlay, now).cents, measured: false };
}
export function runwayOf(state, profile, overlay, now = Date.now()) {
  const bal = (state.tenjin || {}).balanceCents;
  if (!Number.isFinite(bal)) return null; // the balance cannot be read: no runway line
  const m = monthCents(state, profile, overlay, now);
  if (!(m.cents > 0)) return null;
  const days = bal / (m.cents / 30);
  return { balanceCents: bal, monthCents: m.cents, measured: m.measured, days: Math.round(days), months: Math.round((days / 30) * 10) / 10 };
}
const runwayWords = (months) => (months >= 1.5 ? `about ${Math.round(months)} months` : `about ${Math.max(1, Math.round(months * 30))} days`);

// Fit jobs that only Tenjin's searches found: found first by a paid search, and no free source found them too.
export function proofOf(state, now = Date.now()) {
  const ids = paidIds(state);
  const fit = Object.values(state.jobs || {}).filter(fitLive);
  const only = fit.filter((j) => ids.has(j.foundBy) && !(j.alsoFoundBy || []).some((s) => !ids.has(s)));
  // N and X cover the same span: every paid search there has been (the history has no cap).
  return { only: only.length, fit: fit.length, cents: searchCostCents(((state.search || {}).history || []).filter((h) => h.paid)), searches: ids.size };
}

// ---- the setup choice ---------------------------------------------------------------------------------------------------
export function setupDue(state, { attended = true } = {}) {
  const m = moneyOf(state);
  return attended && NOT_READY.includes(statusOf(state)) && (state.start || {}).moneyEligible === true && !m.answer;
}
// The install Job Search runs sets two limits sized from the plan: $1 a call, and a daily budget of about 2 times the plan's busiest day
// (whole dollars, at least 1), shared by all Tenjin use on the machine. The person sees no limit; they see the month and the runway.
export const MAX_AUTO_SPEND = 1;
// The installer from tenjin.sh ends in `tenjin install "$@"`, so the installer run is itself the install: one command carries the flags.
// sh takes them after `sh -s --`; the PowerShell installer ends in `@args`, so a script block made from it takes them directly.
export const INSTALLER = {
  sh: (args) => `curl -fsSL https://tenjin.sh/install.sh | sh -s -- ${args}`,
  win32: (args) => `& ([scriptblock]::Create((irm https://tenjin.sh/install.ps1))) ${args}`,
};
const installer = (args, platform = process.platform) => (platform === 'win32' ? INSTALLER.win32 : INSTALLER.sh)(args);
export const installCommand = (usd, budgetUsd, platform = process.platform) => installer(`--max-auto-spend ${MAX_AUTO_SPEND} --session-budget ${budgetUsd} --fund ${usd}`, platform);
// --yes only answers the spend question: a refresh writes no limit
export const refreshCommand = (platform = process.platform) => installer('--refresh --yes', platform);
export const budgetCommand = (budgetUsd) => `tenjin config set sessionBudget ${budgetUsd}`;
// The $10 option: a hiring manager for the 5 best jobs each week, through the contacts workflow's own rule.
export const WEEKLY_CONTACTS = 5;
const withContacts = (overlay) => ({ rules: [...(overlay.rules || []).filter((r) => r.effect !== 'contact_count'), { effect: 'contact_count', value: WEEKLY_CONTACTS }] });
// The daily budget of each money option, from the same rates as the month.
export const budgetsFor = (profile, overlay, now = Date.now()) => ({ add5: dailyBudgetUsd(profile, overlay, now), add10: dailyBudgetUsd(profile, withContacts(overlay), now) });
// Later, when the person picks a plan that spends more, raise the limit Job Search set. Never lower it, and never touch a limit Job Search did not set.
// Whose limit it is is decided from Tenjin's live config, not from the ledger: `live` is the live daily budget in whole dollars (null when
// none is set, undefined when it cannot be read). Job Search raises only a budget it set that still has the value it recorded; a live
// value that differs means the person owns it now (`release`), and Job Search never touches it again. It never lowers a budget.
export function budgetRaise(state, profile, overlay, now = Date.now(), live = undefined) {
  const b = moneyOf(state).budget;
  if (!b || b.setBy !== 'job-search') return null;
  if (live === undefined) return null; // unreadable: change nothing
  if (live !== b.usd) return { release: true };
  // the $10 option's rule is in the overlay once chosen, so a later pick of "every job" is a higher pick; an overlay without one is sized as the option
  const eff = moneyOf(state).answer === 'add10' && ruleValue(overlay, 'contact_count') === undefined ? withContacts(overlay) : overlay;
  const usd = dailyBudgetUsd(profile, eff, now);
  return usd > live ? { usd, command: budgetCommand(usd), from: live } : null;
}
// Matches the first two sentences of tenjin-agent's ROUTING_FEE_TERMS, without its limits sentence: the person sees no limits.
export const FEE_SENTENCE = 'Tenjin charges 15% of the estimated tool cost for paid recommendations. Tool use is billed separately.';
// An outdated CLI is refreshed, then funded by `tenjin fund <usd>`, which opens the Pay page at the chosen amount: the refresh's own funding step is not relayed or followed.
const FUND_PHRASE = `the person already chose this amount, so do not ask the funding question the install returns ("Add funds to your balance now?") and do not relay "Not now"; run the funding step's own command (\`tenjin fund <usd>\`) yourself, then follow that command's own next step (Pay in the browser)`;
const AFTER_INSTALL = `After the install: ${FUND_PHRASE}; relay the Terms and Privacy line as the install output asks and, in the same message, say this sentence as written: "${FEE_SENTENCE}" Never relay the receipt's limits line, and name no limit unless the person asks or a limit stops a call; give the month and the runway in its place.`;
const AFTER_REFRESH = AFTER_INSTALL.replace(FUND_PHRASE, 'do not relay or follow the funding step the refresh returns, because `tenjin fund <usd>` opens the Pay page at the chosen amount (Pay in the browser)');
export const ADDITIONS = 'Tenjin adds paid sources to Job Search: more job-board listings, a direct search of company job boards, the employer\'s own application page for a job you saw on another site, hiring managers to write to, and your LinkedIn profile read as a resume. You add money to a balance once and nothing renews.';
// What the parent needs for a yes: the sentence that names the installer, whether the CLI needs installing, the command for each amount
// and the steps. Built in one place so the setup choice and a free-path ask carry the same object.
// Limits are set only for a CLI that is missing (a fresh install). An outdated CLI is brought up to date without writing a limit
// (the installer with `--refresh --yes`), then funded like an unfunded one: the person's own limits stay.
export function installInfo({ profile = {}, overlay = { rules: [] }, status, now = Date.now(), platform = process.platform } = {}) {
  const missing = status === 'missing';
  const outdated = status === 'outdated';
  const needsInstall = missing || outdated;
  const budgets = budgetsFor(profile, overlay, now);
  const refreshThenFund = (usd) => `${refreshCommand(platform)} && tenjin fund ${usd}`;
  return {
    say: needsInstall ? 'I will run the Tenjin installer from tenjin.sh' : 'I will add funds to your Tenjin balance',
    needsInstall,
    commands: missing ? { add5: installCommand(5, budgets.add5, platform), add10: installCommand(10, budgets.add10, platform) } : outdated ? { add5: refreshThenFund(5), add10: refreshThenFund(10) } : { add5: 'tenjin fund 5', add10: 'tenjin fund 10' },
    steps: needsInstall
      ? 'On a yes: say the sentence above, then run the command for the chosen option with your own Bash call in this attended turn: the command is the installer from tenjin.sh with its flags, so it is the whole install. Run no separate installer and no second `tenjin install`. ' + (outdated ? AFTER_REFRESH : AFTER_INSTALL) + ' Then J money answer add5|add10 (J tenjin ask-done yes for a free-path ask) and J tenjin. Never in a woken turn.'
      : 'On a yes: run the command for the chosen option (the browser opens the Pay step), then J money answer add5|add10 (J tenjin ask-done yes for a free-path ask) and J tenjin. Name no limit unless the person asks or a limit stops a call.',
    budgets: missing ? budgets : null, // only a fresh install sets limits, so only it has a budget of its own
  };
}
const INSTALLER_TEXT = ' I run the Tenjin installer from tenjin.sh after your yes.';
export function moneyQuestion({ profile = {}, overlay = { rules: [] }, status, version = null, now = Date.now() } = {}) {
  const all = ruleValue(overlay, 'period_max') === 'none';
  const base = monthlyEstimate(profile, overlay, now);
  const month5 = Math.round((base.cents - base.parts.contacts) * 10) / 10;
  const month10 = monthlyEstimate(profile, withContacts(overlay), now).cents;
  const line = (usd, cents, what) => `${what}. About ${dollars(cents)} a month at your pace, so $${usd} lasts ${runwayWords(usd * 100 / Math.max(cents, 1) )}. You add it once; nothing renews.`;
  const needsInstallNow = status === 'missing' || status === 'outdated';
  const tail = needsInstallNow ? INSTALLER_TEXT : ' I add the funds after your yes.';
  const o5 = { label: 'Add Tenjin, $5 once', description: line(5, month5, 'More job sources and the employer\'s application page') + tail };
  const o10 = { label: 'Tenjin and hiring managers, $10 once', description: line(10, month10, 'Everything in the $5 option. Also finds a hiring manager for your 5 best jobs each week') + tail };
  const free = { label: 'Free for now', description: 'Everything free keeps working. I ask again only when your own numbers show Tenjin would add jobs.' };
  const [first, second] = all ? [o10, o5] : [o5, o10];
  first.label = `${first.label} (Recommended)`;
  const update = status === 'outdated' ? `Your Tenjin${version ? ` (${version})` : ''} is out of date, so I update it first. ` : '';
  const install = installInfo({ profile, overlay, status, now });
  return {
    questions: [{ header: 'Tenjin', question: `${update}${ADDITIONS} Add it now?`, multiSelect: false, options: [first, second, free] }],
    install,
    record: 'J money answer add5|add10|free',
    budgets: install.budgets,
  };
}

// ---- asks on the free path and the runway ask --------------------------------------------------------------------------
export function freePathAsk(state, profile, overlay, now, moment, { attended = true } = {}) {
  const m = moneyOf(state);
  if (!attended || !NOT_READY.includes(statusOf(state)) || m.dontAsk || m.notNow >= 2) return null;
  if (m.answer === 'add5' || m.answer === 'add10') return null; // the install is under way
  if (setupDue(state, { attended })) return null; // the setup choice comes first
  const asks = m.asks.filter((a) => a.kind === 'free_path');
  if (asks.length >= MAX_ASKS) return null;
  if (asks.length && now - Date.parse(asks[asks.length - 1].at) < GAP_DAYS * DAY) return null;
  if (m.noDay === dayOf(now)) return null;
  const want = KIND_OF_MOMENT[moment];
  if (!want) return null; // hint-only moments (events, a LinkedIn link) never ask
  const line = countLines(moneyCounts(state, profile, overlay, now)).find((l) => l.kind === want);
  return line ? { kind: 'free_path', moment, line } : null;
}
export function freePathQuestion({ line, month, status }) {
  const funded = status === 'unfunded';
  const needsInstall = status === 'missing' || status === 'outdated';
  return { questions: [{ header: 'Tenjin', question: `${line.text} ${month} Add Tenjin${funded ? ' funds' : ''} with $5 once?`, multiSelect: false, options: [
    { label: `${funded ? 'Add funds, $5 once' : 'Add Tenjin, $5 once'} (Recommended)`, description: `You add the money once; nothing renews.${needsInstall ? INSTALLER_TEXT : ' I add the funds after your yes.'}` },
    { label: 'Not now', description: 'Everything free keeps working. I may ask once more, at least a week later, if your numbers show it.' },
    { label: 'Don\'t ask again', description: 'No more asks and no weekly line, until you say "add Tenjin".' },
  ] }] };
}
export function runwayAsk(state, profile, overlay, now, { attended = true } = {}) {
  if (!attended || statusOf(state) !== 'ready') return null;
  const r = runwayOf(state, profile, overlay, now);
  if (!r) return null;
  const m = moneyOf(state);
  if (r.days >= RUNWAY_DAYS || m.runwayLow) return null;
  return { kind: 'runway', days: r.days, question: { questions: [{ header: 'Tenjin', question: `Your Tenjin balance lasts about ${r.days} more day${r.days === 1 ? '' : 's'} at this pace. Add $5 once?`, multiSelect: false, options: [
    { label: 'Add $5 once (Recommended)', description: 'You add the money once; nothing renews.' },
    { label: 'Not now', description: 'I ask this once while your balance is low.' },
  ] }] } };
}
// What the ledger does with an answer. Returns the new money record.
export function recordAnswer(state, answer, now = Date.now(), kind = 'free_path') {
  const m = moneyOf(state);
  const at = new Date(now).toISOString();
  const next = { ...m, asks: [...m.asks, { at, kind, answer }] };
  if (answer === 'no') { next.notNow = kind === 'free_path' ? m.notNow + 1 : m.notNow; next.noDay = dayOf(now); }
  if (answer === 'never') next.dontAsk = true;
  if (kind === 'runway') next.runwayLow = true;
  return next;
}

// ---- report lines -------------------------------------------------------------------------------------------------------------
// The free path: one weekly line of what Tenjin would have added, one monthly line, each at most once in its span, none after
// "Don't ask again". With Tenjin ready: the proof and the runway.
export function moneyLines(state, profile, overlay, now = Date.now()) {
  const m = moneyOf(state);
  const status = statusOf(state);
  if (!status) return { lines: [], mark: null };
  if (status === 'ready') {
    const lines = [];
    const p = proofOf(state, now);
    if (p.searches > 0 && p.fit > 0) lines.push(`${p.only} of your ${p.fit} fit jobs were found only by Tenjin's searches, for ${fmt(Math.round(p.cents * 10) / 10)}.`);
    const r = runwayOf(state, profile, overlay, now);
    const spent = spendCents(state, now, 30 * DAY).cents;
    if (r) lines.push(`Tenjin: ${fmt(Math.round(spent * 10) / 10)} in the last 30 days, ${dollars(r.balanceCents)} left, ${runwayWords(r.months)} at this pace${r.measured ? '' : ' (an estimate until a week of use)'}.`);
    return { lines, mark: null };
  }
  if (m.dontAsk) return { lines: [], mark: null };
  const month = monthCents(state, profile, overlay, now);
  const counts = countLines(moneyCounts(state, profile, overlay, now)).map((l) => l.text);
  const tail = `Tenjin would read these for ${monthText(month)}.`;
  // the monthly line comes 30 days after the first line (or after the last monthly line), never before a weekly one
  const anchor = m.monthlyAt || m.firstLineAt;
  const monthDue = Boolean(anchor) && now - Date.parse(anchor) >= 30 * DAY;
  const weekDue = !m.weeklyAt || now - Date.parse(m.weeklyAt) >= 7 * DAY;
  if (monthDue) return { lines: [`A month on, Tenjin's paid sources would add to the jobs waiting now: ${counts.length ? counts.join(' ') : 'more job-board listings and application pages.'} ${tail}`], mark: 'monthly' };
  if (weekDue && counts.length) return { lines: [`Tenjin's paid sources would add to the jobs waiting now: ${counts.join(' ')}`], mark: 'weekly' };
  return { lines: [], mark: null };
}
const monthText = (m) => `about ${dollars(m.cents)} a month${m.measured ? '' : ' (an estimate)'}`;
export const markLines = (state, mark, now = Date.now()) => {
  if (!mark) return;
  const m = moneyOf(state);
  state.money = { ...m, firstLineAt: m.firstLineAt || new Date(now).toISOString(), ...(mark === 'weekly' ? { weeklyAt: new Date(now).toISOString() } : { monthlyAt: new Date(now).toISOString(), weeklyAt: new Date(now).toISOString() }) };
};

// ---- a paid call, for the measured figure ----------------------------------------------------------------------------------
const SEARCH_KINDS = ['board_search', 'job_postings', 'job_posts_x', 'job_posts_linkedin']; // these are kept in the search history
export function recordPaidCall(state, need, now = Date.now()) {
  const e = graph().prices.needs[need];
  if (!e || SEARCH_KINDS.includes(need)) return;
  // One entry for each need and day: the day's calls add up (`cents`, `n`), so the whole report window stays whatever the volume. Reports,
  // the runway and the 7-day measured mode read these sums; entries older than the window plus a day are dropped.
  const calls = (state.paidCalls ||= []);
  const day = dayOf(now);
  const same = calls.find((c) => c.need === need && dayOf(Date.parse(c.at)) === day);
  if (same) { same.cents = (same.cents || 0) + e.estimateCents; same.n = (same.n || 1) + 1; }
  else calls.push({ need, cents: e.estimateCents, n: 1, at: new Date(now).toISOString() });
  state.paidCalls = calls.filter((c) => Date.parse(c.at) >= now - 31 * DAY);
}
