import { graph } from './graph.mjs';
import { installerHasNoRouter } from './tenjin.mjs';
import { dollars, fmt, monthlyEstimate, searchCostCents, contactsCents, featureMonths, featureDays, withContacts, WEEKLY_CONTACTS, writerJobCents } from './prices.mjs';
import { needOf } from './searchstate.mjs';
import { ruleValue } from './overlay.mjs';
import { writingWeek } from './store.mjs';
import { frequencyOf, periodStart } from './schedule.mjs';

// Money: the paid extras question at setup, the asks on the free path, the report lines and the runway. One tested place decides every
// money ask and every money line, from the ask ledger in `state.money`. Nothing here installs or funds anything: the install is a
// command the parent runs in an attended turn after the person's yes, and no function in scripts/ starts it.
//
// Counts come from the person's own data (fit jobs only, never the raw pile) or from a rate measured in their own search history.
// An estimate says "about". When no number is known the line leaves the count out; no number is ever made up.
export const DAY = 86400000;
// The money pick is a list of features. Each runs on its own, has its own month and its own stop.
export const FEATURES = ['sources', 'contacts', 'writing'];
const FEATURE_NAMES = { sources: 'more job sources', contacts: 'hiring managers', writing: 'better writing' };
export const AMOUNT_MONTHS = 3;
export const MIN_FUND = 5;
// A test machine from before the features keeps its meaning: add5 is sources, add10 is sources and hiring managers, free is none.
const LEGACY = { add5: ['sources'], add10: ['sources', 'contacts'], free: [] };
export const NOT_READY = ['missing', 'outdated', 'unfunded'];
const MAX_ASKS = 2;
const GAP_DAYS = 7;
const RUNWAY_DAYS = 14;
const MEASURED_AFTER_DAYS = 7;

export const moneyOf = (state) => ({ answer: null, features: null, featuresAt: {}, sourcesOff: false, answeredAt: null, noDay: null, asks: [], notNow: 0, dontAsk: false, weeklyAt: null, monthlyAt: null, runwayAskedAt: null, runwayLow: false, ...((state && state.money) || {}) });
// The picked features, in the order of FEATURES.
export function featuresOf(state) {
  const m = moneyOf(state);
  const list = Array.isArray(m.features) ? m.features : LEGACY[m.answer] || [];
  return FEATURES.filter((f) => list.includes(f));
}
// Whether the person has made a choice about the features: a money pick (also none), or any feature switch. Funding Tenjin elsewhere is not one.
export const hasChoice = (state) => Boolean(moneyOf(state).answer) || Array.isArray(moneyOf(state).features);
// Paid sources are off whenever 'sources' is not in runningFeatures (no choice yet, none, writing/contacts only, or J sources off).
export const sourcesOff = (state) => !runningFeatures(state).includes('sources');
// Whether paid job sources can run: Tenjin is funded and ready, and the person has 'sources' running.
export const paidSourcesReady = (state) => statusOf(state) === 'ready' && !sourcesOff(state);
// What the parent passes for the money answer: feature IDs, comma or space separated; nothing, "none" or "free" is the free path.
// Free text is never guessed: "Just job sources, no hiring managers" names two features and declines one. Each word that is not an ID
// comes back in `unrecognized`, and the pick refuses it.
export function parseFeatures(words) {
  const text = (Array.isArray(words) ? words : [words]).filter((w) => w !== undefined && w !== true).join(' ').toLowerCase().trim();
  if (!text || /^\W*(none|free|no|nothing|free for now)\W*$/.test(text)) return { features: [], unrecognized: [] };
  const tokens = text.split(/[\s,]+/).filter(Boolean);
  return { features: FEATURES.filter((f) => tokens.includes(f)), unrecognized: tokens.filter((t) => !FEATURES.includes(t)) };
}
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
  // projected from the features that run; with none on, nothing is projected
  return { cents: Math.round(runningMonth(state, profile, overlay, now) * 10) / 10, measured: false };
}
export function runwayOf(state, profile, overlay, now = Date.now()) {
  const bal = (state.tenjin || {}).balanceCents;
  if (!Number.isFinite(bal)) return null; // the balance cannot be read: no runway line
  if (!runningFeatures(state).length) return null; // no paid feature on: no spend to run out of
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
  return attended && !hasChoice(state);
}
// The amount a pick adds: about 3 months of the picked features, rounded up to a whole dollar, never below $5 (Apple Pay and Google Pay
// take $5 at least). Any whole-dollar amount works on the Pay page and in the CLI, so nothing rounds to a chip.
export function fundAmount(profile, overlay, features, now = Date.now()) {
  const months = featureMonths(profile, features.includes('contacts') ? withContacts(overlay) : overlay, now);
  const sum = features.reduce((n, f) => n + (months[f] || 0), 0);
  return Math.max(MIN_FUND, Math.ceil(Math.round(sum * AMOUNT_MONTHS * 10) / 10 / 100));
}
// What a fund ask adds. `target` is fundAmount (about 3 months of the picked features, never below $5). With a known balance below the target the
// ask is for the difference, in whole dollars and never below $5; a balance at or above the target adds nothing; an unknown balance adds the target.
export function topUp(target, balanceCents) {
  if (!Number.isFinite(balanceCents)) return { target, add: target, known: false, covered: false };
  if (balanceCents >= target * 100) return { target, add: 0, known: true, covered: true };
  return { target, add: Math.max(MIN_FUND, Math.ceil(target - balanceCents / 100)), known: true, covered: false };
}
// The sentence of a fund ask: the balance and what it buys, then the amount to add. An unreadable balance says so and does not pretend.
// `monthCents` is the picked features' month; with none the "lasts" part is left out.
export function fundSentence({ top, balanceCents, monthCents: month, status }) {
  const tail = `add $${top.add} once; nothing renews.`;
  if (status === 'missing' || status === 'outdated') return `You add $${top.add} once; nothing renews.`;
  if (!top.known) return `I could not read your Tenjin balance, so this amount does not count what is already in it. You add $${top.add} once; nothing renews.`;
  if (!(balanceCents > 0)) return `You add $${top.add} once; nothing renews.`; // nothing in it: no balance to count
  const lasts = month > 0 ? ` At about ${dollars(month)} a month, that lasts ${runwayWords((balanceCents / (month / 30)) / 30)}.` : '';
  return `Your Tenjin balance is ${dollars(balanceCents)}.${lasts} To make it last about ${AMOUNT_MONTHS} months, ${tail}`;
}
// The install Job Search runs sets two limits sized from the picked features: $1 a call, and a daily budget of about 2 times the busiest
// day of those features (whole dollars, at least 1), shared by all Tenjin use on the machine. The person sees no limit; they see the month
// and the runway. A pick of none sets nothing.
export const MAX_AUTO_SPEND = 1;
export function budgetFor(profile, overlay, features, now = Date.now()) {
  if (!features.length) return null;
  const days = featureDays(profile, features.includes('contacts') ? withContacts(overlay) : overlay, now);
  return Math.max(1, Math.ceil((2 * features.reduce((n, f) => n + (days[f] || 0), 0)) / 100));
}
// The installer from tenjin.sh ends in `tenjin install "$@"`, so the installer run is itself the install: one command carries the flags.
// sh takes them after `sh -s --`; the PowerShell installer ends in `@args`, so a script block made from it takes them directly.
export const INSTALLER = {
  sh: (args) => `curl -fsSL https://tenjin.sh/install.sh | sh -s -- ${args}`,
  win32: (args) => `& ([scriptblock]::Create((irm https://tenjin.sh/install.ps1))) ${args}`,
};
const installer = (args, platform = process.platform) => (platform === 'win32' ? INSTALLER.win32 : INSTALLER.sh)(args);
// A fresh install by a CLI release that has it also carries `--no-router` (writes `router.enabled false`: the hooks' offers stop, the request tool
// keeps working). A refresh takes no such flag and changes no setting.
export const installCommand = (usd, budgetUsd, platform = process.platform, noRouter = installerHasNoRouter()) => installer(`--max-auto-spend ${MAX_AUTO_SPEND} --session-budget ${budgetUsd} --fund ${usd}${noRouter ? ' --no-router' : ''}`, platform);
// --yes only answers the spend question: a refresh writes no limit
export const refreshCommand = (platform = process.platform) => installer('--refresh --yes', platform);
export const budgetCommand = (budgetUsd) => `tenjin config set sessionBudget ${budgetUsd}`;
// Later, when the person picks a feature that spends more, raise the limit Job Search set. Never lower it, and never touch a limit Job Search did not set.
// Whose limit it is is decided from Tenjin's live config, not from the ledger: `live` is the live daily budget in whole dollars (null when
// none is set, undefined when it cannot be read). Job Search raises only a budget it set that still has the value it recorded; a live
// value that differs means the person owns it now (`release`), and Job Search never touches it again. It never lowers a budget.
export function budgetRaise(state, profile, overlay, now = Date.now(), live = undefined) {
  const b = moneyOf(state).budget;
  if (!b || b.setBy !== 'job-search') return null;
  if (live === undefined) return null; // unreadable: change nothing
  if (live !== b.usd) return { release: true };
  const usd = budgetFor(profile, overlay, neededFeatures(state, overlay), now);
  return usd !== null && usd > live ? { usd, command: budgetCommand(usd), from: live } : null;
}
// The features whose spend the limits must cover: the running ones, and hiring managers when the person set a contact count (a spend of
// that kind whether or not the weekly plan is on).
// The features the recurring estimates (the month, the runway, the top-up and the budget asks) are about: the ones that run. A saved contact
// count that is not running (stopped with J contacts count 0) stays for manual lookups and costs nothing here.
function neededFeatures(state) {
  return runningFeatures(state);
}
// What the running paid features cost in a month at the person's pace (cents, an estimate); 0 when none runs.
export function runningMonth(state, profile, overlay, now = Date.now()) {
  const needed = neededFeatures(state, overlay);
  const m = featureMonths(profile, needed.includes('contacts') ? withContacts(overlay) : overlay, now);
  return needed.reduce((n, f) => n + (m[f] || 0), 0);
}
// One line for a change that moves that cost. `before` is runningMonth taken before the change. None when nothing paid runs or the cost
// did not move; a decrease gets the line too (`up` false), and the asks are only for an increase.
export function costChange(state, before, profile, overlay, now = Date.now()) {
  if (!Number.isFinite(before) || !neededFeatures(state, overlay).length) return null;
  const after = runningMonth(state, profile, overlay, now);
  if (Math.abs(after - before) < 0.5) return null;
  return { from: before, to: after, up: after > before, line: `With this change Tenjin's cost goes from about ${dollars(before)} to about ${dollars(after)} a month for what is running.` };
}
// The month of each option of a part question (frequency or positions) when paid features run, in the order of the options; null on the free path.
export function partMonths(part, state, profile, overlay, now = Date.now()) {
  if (!neededFeatures(state, overlay).length) return null;
  const month = (p, o) => runningMonth(state, p, o, now);
  const withPositions = (v) => ({ ...overlay, rules: [...(overlay.rules || []).filter((r) => r.effect !== 'period_max'), { id: 'part', effect: 'period_max', value: v, words: 'the option', date: new Date(now).toISOString().slice(0, 10) }] });
  if (part === 'frequency') return ['daily', 'every_180m', 'twice_daily', 'weekly'].map((f) => month({ ...profile, frequency: f }, overlay));
  if (part === 'contacts') return [5, 10, 'all'].map((v) => month(profile, { ...overlay, rules: [...(overlay.rules || []).filter((r) => r.effect !== 'contact_count'), { id: 'part', effect: 'contact_count', value: v, words: 'the option', date: new Date(now).toISOString().slice(0, 10) }] }));
  if (part === 'events') return [true, false].map((v) => month({ ...profile, events: v }, overlay));
  if (part === 'positions') return [{ catchUp: 20, perRound: 5 }, { catchUp: 40, perRound: 10 }, { catchUp: 80, perRound: 20 }, 'none'].map((v) => month(profile, withPositions(v)));
  return null;
}
export const perCallCommand = (usd) => `tenjin config set maxAutoSpend ${usd}`;
// The per-call limit the largest single call needs: a writer round, sized to fit 80% of the limit. At least the default, $1.
export function perCallNeed(state, overlay) {
  if (!neededFeatures(state, overlay).includes('writing')) return null;
  const w = graph().prices.writing;
  return Math.max(1, Math.ceil(writerJobCents({ applications: 3, intros: 1 }) / w.perCallLimitShare / 100));
}
// A person whose limits are their own (Tenjin was ready before setup, or they changed a limit Job Search set) is asked and never changed: the
// ask names the limit that is too low and what the running features need. Job Search's own unchanged budget is raised by budgetRaise instead.
// `live` and `livePerCall` are Tenjin's live values (a number, null when none, undefined when unreadable). The rules of the other asks: attended
// turns only, none after "Don't ask again", none on the day of a no, at least 7 days apart, two at most. Code never lowers a limit.
export function limitAsk(state, profile, overlay, now, { attended = true, live, livePerCall } = {}) {
  if (!attended || statusOf(state) !== 'ready') return null;
  const m = moneyOf(state);
  if (m.dontAsk || m.noDay === dayOf(now)) return null;
  const asks = m.asks.filter((a) => a.kind === 'limit');
  if (asks.length >= 2 || (asks.length && now - Date.parse(asks[asks.length - 1].at) < 7 * DAY)) return null;
  const mine = m.budget && m.budget.setBy === 'job-search' && live === m.budget.usd;
  const needBudget = budgetFor(profile, overlay, neededFeatures(state, overlay), now);
  const needCall = perCallNeed(state, overlay);
  const budgetLow = !mine && needBudget !== null && Number.isFinite(live) && live < needBudget;
  const callLow = needCall !== null && Number.isFinite(livePerCall) && livePerCall < needCall;
  if (!budgetLow && !callLow) return null;
  const parts = [];
  const commands = [];
  if (budgetLow) { parts.push(`your daily Tenjin limit is $${live} and these features need about $${needBudget}`); commands.push(budgetCommand(needBudget)); }
  if (callLow) { parts.push(`your limit for one call is $${livePerCall} and a writer round needs about $${needCall}`); commands.push(perCallCommand(needCall)); }
  const what = budgetLow && callLow ? 'both limits' : budgetLow ? 'the daily limit' : 'the limit for one call';
  const text = parts.join(', and ');
  const limited = { budget: budgetLow ? { from: live, usd: needBudget } : null, perCall: callLow ? { from: livePerCall, usd: needCall } : null };
  return { kind: 'limit', ...limited, commands, limited, question: { questions: [{ header: 'Tenjin limit', question: `${text[0].toUpperCase()}${text.slice(1)}. Raise ${what}?`, multiSelect: false, options: [
    { label: `Raise ${what} (Recommended)`, description: 'I change only the limit named above; nothing is added to your balance.' },
    { label: 'Not now', description: 'The features run inside your limit, and the report says when it held them back.' },
  ] }] } };
}
// Matches the first two sentences of tenjin-agent's ROUTING_FEE_TERMS, without its limits sentence: the person sees no limits.
export const FEE_SENTENCE = 'Tenjin charges 15% of the estimated tool cost for paid recommendations. Tool use is billed separately.';
// An outdated CLI is refreshed, then funded by `tenjin fund <usd>`, which opens the Pay page at the chosen amount: the refresh's own funding step is not relayed or followed.
const FUND_PHRASE = `the person already chose this amount, so do not ask the funding question the install returns ("Add funds to your balance now?") and do not relay "Not now"; run the funding step's own command (\`tenjin fund <usd>\`) yourself, then follow that command's own next step (Pay in the browser)`;
const AFTER_INSTALL = `After the install: ${FUND_PHRASE}; relay the Terms and Privacy line as the install output asks and, in the same message, say this sentence as written: "${FEE_SENTENCE}" Never relay the receipt's limits line, and name no limit unless the person asks or a limit stops a call; give the month and the runway in its place.`;
const AFTER_REFRESH = AFTER_INSTALL.replace(FUND_PHRASE, 'do not relay or follow the funding step the refresh returns, because `tenjin fund <usd>` opens the Pay page at the chosen amount (Pay in the browser)');
export const ADDITIONS = 'Tenjin adds paid sources to Job Search: more job-board listings, a direct search of company job boards, the employer\'s own application page for a job you saw on another site, hiring managers to write to, a better writing model for your answers and intros, and your LinkedIn profile read as a resume. You add money to a balance once and nothing renews.';
// What the parent needs for a pick: the sentence that names the installer, whether the CLI needs installing, the amount, the one command and
// the steps. Built in one place so the money pick, a later ask and the on commands carry the same object. The amount is computed from the
// features, never typed by hand.
// Limits are set only for a CLI that is missing (a fresh install). An outdated CLI is brought up to date without writing a limit
// (the installer with `--refresh --yes`), then funded like an unfunded one: the person's own limits stay.
export function installInfo({ profile = {}, overlay = { rules: [] }, features = [], budgetFeatures = features, status, balanceCents = null, now = Date.now(), platform = process.platform } = {}) {
  const missing = status === 'missing';
  const outdated = status === 'outdated';
  const needsInstall = missing || outdated;
  const target = fundAmount(profile, overlay, features, now);
  const budget = missing ? budgetFor(profile, overlay, budgetFeatures, now) : null; // only a fresh install sets limits, so only it has a budget of its own
  // A person whose Tenjin is ready keeps it as it is: no install, and a fund step only for what the balance lacks (the difference, never below $5).
  // A missing Tenjin has no balance to count.
  const known = status === 'missing' ? null : status === 'unfunded' && !Number.isFinite(balanceCents) ? 0 : balanceCents; // an unfunded Tenjin holds nothing
  const top = topUp(target, known);
  const amount = top.add;
  const monthSum = features.reduce((n, f) => n + (featureMonths(profile, features.includes('contacts') ? withContacts(overlay) : overlay, now)[f] || 0), 0);
  // A ready Tenjin is covered when its balance reaches the target, or when it is above $0 and lasts at least a month of the picked features.
  const lastsMonth = status === 'ready' && known > 0 && known >= monthSum;
  const covered = status === 'ready' && (top.covered || lastsMonth);
  const command = covered ? null : missing ? installCommand(amount, budget === null ? 1 : budget, platform) : outdated ? `${refreshCommand(platform)} && tenjin fund ${amount}` : `tenjin fund ${amount}`;
  return {
    say: needsInstall ? 'I will run the Tenjin installer from tenjin.sh' : covered ? 'Your Tenjin balance already covers this' : 'I will add funds to your Tenjin balance',
    amount: covered ? 0 : amount, // a covered balance adds nothing
    target,
    amountLine: covered ? `Your Tenjin balance is ${dollars(known)}.${monthSum > 0 ? ` At about ${dollars(monthSum)} a month, that lasts ${runwayWords((known / (monthSum / 30)) / 30)}.` : ''}` : fundSentence({ top, balanceCents: known, monthCents: monthSum, status }),
    needsInstall,
    covered,
    command,
    steps: covered ? 'Say the sentence above. Run no command: Tenjin and its balance stay as they are.' : needsInstall
      ? 'Say the sentence above and the amount line, then run the command with your own Bash call in this attended turn: the command is the installer from tenjin.sh with its flags, so it is the whole install. Run no separate installer and no second `tenjin install`. ' + (outdated ? AFTER_REFRESH : AFTER_INSTALL) + ' Then J tenjin' + '' + '. Never in a woken turn.'
      : 'Say the sentence above and the amount line, run the command (the browser opens the Pay step), then J tenjin. Name no limit unless the person asks or a limit stops a call.',
    budget,
  };
}
export const installerText = ' I run the Tenjin installer from tenjin.sh after your pick.';
// The question: a multi-select of features, each with its own month from the person's plan and nothing else about money: no amount, no total, no tier.
// No feature picked is the free path, so there is no Free option.
export const PICK_NONE_SENTENCE = 'Pick what to add. Pick none to keep everything free.';
export function moneyQuestion({ profile = {}, overlay = { rules: [] }, status, version = null, now = Date.now() } = {}) {
  const months = featureMonths(profile, overlay, now);
  const month = (f) => `About ${dollars(months[f])} a month at your pace.`;
  const needsInstallNow = status === 'missing' || status === 'outdated';
  const update = status === 'outdated' ? `Your Tenjin${version ? ` (${version})` : ''} is out of date, so I update it first. ` : '';
  const options = [
    { label: 'More job sources (Recommended)', description: `More job-board listings, a direct search of company job boards and the employer's own application page. ${month('sources')}` },
    { label: 'Hiring managers', description: `A hiring manager for your 5 best jobs each week. ${month('contacts')}` },
    { label: 'Better writing', description: `Your application answers and intros, written by a better writing model with your own writing rules. More of your Claude plan stays free. ${month('writing')}` },
  ];
  return {
    questions: [{ header: 'Paid extras', question: `${update}${ADDITIONS} ${PICK_NONE_SENTENCE}${needsInstallNow ? installerText : ''}`, multiSelect: true, options }],
    record: 'J money pick <features>: the IDs of the picked features comma separated (sources, contacts, writing); an empty answer, "none" or "free" typed in Other is `J money pick none`',
  };
}

// ---- asks on the free path and the runway ask --------------------------------------------------------------------------
// Each later ask is about the one feature that its moment shows, with that feature's month and the amount computed for it.
const FEATURE_OF_MOMENT = { daily_search: 'sources', employer_posting: 'sources', contacts: 'contacts', writing: 'writing' };
export const featureOfMoment = (moment) => FEATURE_OF_MOMENT[moment] || null;
const KIND_OF_MOMENT = { daily_search: 'shortfall', employer_posting: 'noPage', contacts: 'noContact' };
const sameKind = (a, k) => a.filter((x) => x.kind === k);

// ---- the writing ledger's reading: what Opus wrote this week, and what the paid writer would have cost for it ---------------------
export function writingWeekFigures(state, now = Date.now()) {
  const w = writingWeek(state, now);
  if (!w.opus.rounds) return null;
  const answers = w.opus.answers;
  const intros = w.opus.intros;
  const items = answers + intros;
  if (!items) return null;
  const fixed = writerJobCents({});
  const cents = w.opus.rounds * fixed + (writerJobCents({ applications: w.opus.applications, intros }) - fixed);
  return { answers, intros, rounds: w.opus.rounds, cents: Math.round(cents * 10) / 10 };
}
export function writingAsk(state, profile, overlay, now, { attended = true } = {}) {
  const m = moneyOf(state);
  if (!attended || !statusOf(state) || m.dontAsk || featuresOf(state).includes('writing')) return null;
  if (setupDue(state, { attended })) return null; // the setup choice comes first
  const asks = sameKind(m.asks, 'writing');
  if (asks.length >= MAX_ASKS || asks.filter((a) => a.answer === 'no').length >= 2) return null;
  if (asks.length && now - Date.parse(asks[asks.length - 1].at) < GAP_DAYS * DAY) return null;
  if (m.noDay === dayOf(now)) return null;
  if (featuresOf(state).length && NOT_READY.includes(statusOf(state))) return null; // an install is under way
  const w = writingWeekFigures(state, now);
  if (!w) return null;
  const month = featureMonths(profile, overlay, now).writing;
  return { kind: 'writing', moment: 'writing', feature: 'writing', figures: w, line: { kind: 'writing', text: `This week I wrote ${w.answers} answer${w.answers === 1 ? '' : 's'} and ${w.intros} intro${w.intros === 1 ? '' : 's'} for you on your Claude plan. Better writing would cost about ${dollars(w.cents)} for them, about ${dollars(month)} a month.` } };
}
export function freePathAsk(state, profile, overlay, now, moment, { attended = true } = {}) {
  if (moment === 'writing') return writingAsk(state, profile, overlay, now, { attended });
  const m = moneyOf(state);
  if (!attended || !NOT_READY.includes(statusOf(state)) || m.dontAsk || m.notNow >= 2) return null;
  if (featuresOf(state).length) return null; // the install is under way
  if (setupDue(state, { attended })) return null; // the setup choice comes first
  const asks = sameKind(m.asks, 'free_path');
  if (asks.length >= MAX_ASKS) return null;
  if (asks.length && now - Date.parse(asks[asks.length - 1].at) < GAP_DAYS * DAY) return null;
  if (m.noDay === dayOf(now)) return null;
  const want = KIND_OF_MOMENT[moment];
  if (!want) return null; // hint-only moments (events, a LinkedIn link) never ask
  const line = countLines(moneyCounts(state, profile, overlay, now)).find((l) => l.kind === want);
  return line ? { kind: 'free_path', moment, feature: FEATURE_OF_MOMENT[moment], line } : null;
}
// The question of a later ask: the line of the moment, the month of its one feature, and the amount computed for that feature.
export function freePathQuestion({ line, month, status, feature = 'sources', amount = MIN_FUND }) {
  const funded = status === 'unfunded';
  const needsInstall = status === 'missing' || status === 'outdated';
  const what = feature === 'writing' ? 'better writing' : feature === 'contacts' ? 'hiring managers' : 'Tenjin';
  const verb = funded ? `Add funds for ${what}` : `Add ${what}`;
  return { questions: [{ header: 'Tenjin', question: `${line.text} ${month} ${verb} with $${amount} once?`, multiSelect: false, options: [
    { label: `${verb}, $${amount} once (Recommended)`, description: `You add the money once; nothing renews.${needsInstall ? installerText.replace('your pick', 'your yes') : ' I add the funds after your yes.'}` },
    { label: 'Not now', description: line.kind === 'writing' ? 'Opus keeps writing for you. I may ask once more, at least a week later, if your numbers show it.' : 'Everything free keeps working. I may ask once more, at least a week later, if your numbers show it.' },
    { label: 'Don\'t ask again', description: 'No more asks and no weekly line, until you say "add Tenjin".' },
  ] }] };
}
// The one list of the features that run. Dispatch, the month line, the runway, the top-up ask and the budget ask all read it. A saved choice wins
// (a pick, J sources on|off, another feature switch); with no choice at all nothing paid runs, whatever the state of Tenjin or the weekly plan,
// until the person answers the paid extras question.
export function runningFeatures(state) {
  if (hasChoice(state)) {
    const f = featuresOf(state);
    return moneyOf(state).sourcesOff === true ? f.filter((x) => x !== 'sources') : f;
  }
  return [];
}
export function runwayAsk(state, profile, overlay, now, { attended = true } = {}) {
  if (!attended || statusOf(state) !== 'ready' || !runningFeatures(state).length) return null;
  const r = runwayOf(state, profile, overlay, now);
  if (!r) return null;
  const m = moneyOf(state);
  if (r.days >= RUNWAY_DAYS || m.runwayLow) return null;
  const running = runningFeatures(state);
  // The target is 3 months at the pace the runway measured, never below the minimum, so the amount asked lasts about that long at this pace.
  const target = Math.max(MIN_FUND, Math.ceil((AMOUNT_MONTHS * r.monthCents) / 100));
  const amount = topUp(target, r.balanceCents).add;
  return { kind: 'runway', days: r.days, amount, question: { questions: [{ header: 'Tenjin', question: `Your Tenjin balance is ${dollars(r.balanceCents)} and lasts about ${r.days} more day${r.days === 1 ? '' : 's'} at this pace. Add $${amount} once so that it lasts about ${AMOUNT_MONTHS} months?`, multiSelect: false, options: [
    { label: `Add $${amount} once (Recommended)`, description: 'You add the money once; nothing renews.' },
    { label: 'Not now', description: 'I ask this once while your balance is low.' },
  ] }] } };
}
// What the ledger does with an answer. Returns the new money record.
export function recordAnswer(state, answer, now = Date.now(), kind = 'free_path') {
  const m = moneyOf(state);
  const at = new Date(now).toISOString();
  const next = { ...m, asks: [...m.asks, { at, kind, answer }] };
  if (answer === 'no') { next.notNow = kind === 'free_path' ? m.notNow + 1 : m.notNow; next.noDay = dayOf(now); }  // a writing ask counts its own Not now answers in its ledger entries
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
    if (m.limited && (m.limited.budget || m.limited.perCall)) {
      const b = m.limited.budget;
      const c = m.limited.perCall;
      lines.push(`Your Tenjin limit held some paid work back: ${[b && `the daily limit is $${b.from} and these features need about $${b.usd}`, c && `the limit for one call is $${c.from} and a writer round needs about $${c.usd}`].filter(Boolean).join(', and ')}. Ask me to raise it any time.`);
    }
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

// ---- the writer's fallback line ------------------------------------------------------------------------------------------------
// When the paid writer was meant to write a round and Opus wrote it, the report says so with the cause. A limit is named only when a limit stopped the call.
export const FALLBACK_REASONS = {
  not_ready: 'Tenjin is not set up and funded yet',
  refused: 'Tenjin could not start the writer',
  needs_approval: 'a limit stopped the writer call',
  stopped: 'the writer stopped before it finished',
  payment: 'the Tenjin balance ran out',
  parse: 'the writer\'s answer could not be read',
  other: 'the writer did not finish',
};
export const fallbackLine = (cause) => `Opus wrote this round's answers, because ${FALLBACK_REASONS[cause] || FALLBACK_REASONS.other}.`;
// The lines of the rounds that Opus wrote as a fallback and no report showed yet.
export const writingLines = (state) => [...new Set(((state.writing || {}).rounds || []).filter((r) => r.fallback && !r.reported).map((r) => fallbackLine(r.fallback)))];
export function markWritingLines(state, text) {
  for (const r of ((state.writing || {}).rounds || [])) if (r.fallback && !r.reported && text.includes(fallbackLine(r.fallback))) r.reported = true;
}

// What a paid writer round settled at (cents), kept with the other paid calls so the measured month and the runway read it.
export function recordSpend(state, need, cents, now = Date.now()) {
  if (!Number.isFinite(cents) || cents <= 0) return;
  const calls = (state.paidCalls ||= []);
  const day = dayOf(now);
  const same = calls.find((c) => c.need === need && dayOf(Date.parse(c.at)) === day);
  if (same) { same.cents = (same.cents || 0) + cents; same.n = (same.n || 1) + 1; }
  else calls.push({ need, cents, n: 1, at: new Date(now).toISOString() });
  state.paidCalls = calls.filter((c) => Date.parse(c.at) >= now - 31 * DAY);
}
