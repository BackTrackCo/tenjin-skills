import crypto from 'node:crypto';
import path from 'node:path';
import { graph } from './graph.mjs';
import { readJson, stateDir, writeJsonAtomic } from './paths.mjs';
import { withLock } from './store.mjs';
import { companyExcludedBy } from './employer.mjs';

const DAY = 86400000;
export const rulesFile = () => path.join(stateDir(), 'rules.json');

export function loadOverlay() {
  return readJson(rulesFile(), { rules: [], lessons: [] });
}
function mutate(fn) {
  return withLock(() => {
    const o = loadOverlay();
    const out = fn(o);
    writeJsonAtomic(rulesFile(), o);
    return out;
  });
}

const normVal = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const SINGLE_EFFECTS = new Set(['remote', 'period_max', 'contact_count', 'notify_quiet_hours', 'notify_off', 'referral_delay_days', 'events_window_days']);
const TARGET_EFFECTS = new Set(['exclude_company', 'place', 'fill_only']);
function sameRuleSlot(a, b) {
  if (a.effect !== b.effect) return false;
  if (SINGLE_EFFECTS.has(a.effect)) return true;
  if (TARGET_EFFECTS.has(a.effect)) return normVal(a.value) === normVal(b.value);
  return false;
}

// The person's rules: their words verbatim, the date, and an effect from the vocabulary. Re-setting the same decision
// replaces the active rule and keeps prior wording in `history`, so preferences stay consolidated rather than append-only.
// The word rules that were code drops. They are gone: the person's words go into the note, and the check judges each job against it.
const MOVED_TO_NOTE = ['exclude_term', 'require_term', 'min_pay', 'employment_type', 'note'];
// A rule of an older version with one of those effects does nothing now. It is never shown as a live rule: one notice line tells
// what to do with it (its words go into the note, then the rule is removed). It still changes the consent hash, which fails closed.
export const isOldRule = (r) => Boolean(r) && MOVED_TO_NOTE.includes(r.effect);
export const liveRules = (overlay) => ((overlay && overlay.rules) || []).filter((r) => !isOldRule(r));
export function oldRulesNotice(overlay) {
  const old = ((overlay && overlay.rules) || []).filter(isOldRule);
  if (!old.length) return null;
  return `Old rules the skill no longer applies (it drops no job for them): ${old.map((r) => `"${r.words}" (${r.id})`).join('; ')}. Put their words into the note with J prefs set --file <file>, then remove each with J rules remove <id>. Until then a job can be marked fit against those words.`;
}
export function addRule({ effect, value = null, words, date }) {
  if (MOVED_TO_NOTE.includes(effect)) throw new Error(`${effect} is no longer a rule: code does not match words in a posting. Say it in the person's note (J prefs set --file <file>); the check reads the note with each job`);
  if (!graph().ruleEffects.includes(effect)) throw new Error(`rule effect not in the vocabulary: ${effect}`);
  if (!words || !String(words).trim()) throw new Error('a rule keeps the words the person said');
  if (effect === 'contact_count' && !(value === 'all' || (Number.isInteger(Number(value)) && Number(value) > 0))) throw new Error('contact_count is a whole number of jobs, or "all"');
  if (effect === 'period_max') {
    const whole = (n) => Number.isInteger(Number(n)) && Number(n) > 0;
    const ok = value === 'none' || whole(value) || (value && typeof value === 'object' && (value.catchUp === undefined || value.catchUp === null || whole(value.catchUp)) && ((value.perRound === undefined && value.perDay === undefined) || [value.perRound, value.perDay].every((x) => x === undefined || x === 'none' || whole(x))));
    if (!ok) throw new Error('period_max is a whole number of positions, "none" for no limit, or {catchUp, perRound}, the number for each round');
  }
  const today = date || new Date().toISOString().slice(0, 10);
  return mutate((o) => {
    const candidate = { effect, value, words: String(words) };
    const prior = [];
    const kept = [];
    for (const r of o.rules || []) {
      if (sameRuleSlot(r, candidate)) prior.push(r);
      else kept.push(r);
    }
    const history = prior.flatMap((p) => [
      ...(Array.isArray(p.history) ? p.history : []),
      { words: p.words, value: p.value, date: p.date, replacedAt: today },
    ]).slice(-20);
    const rule = {
      id: `r${Date.now().toString(36)}${kept.length}`,
      effect,
      value,
      words: String(words),
      date: today,
      ...(history.length ? { history } : {}),
    };
    kept.push(rule);
    o.rules = kept;
    return rule;
  });
}
export function removeRule(id) {
  return mutate((o) => {
    const n = o.rules.length;
    o.rules = o.rules.filter((r) => r.id !== id);
    o.lessons = o.lessons.filter((l) => l.id !== id);
    return n - o.rules.length;
  });
}

const TEMPLATES = {
  host_attended: (l) => `Two bot checks stopped applications on ${l.subject} within 7 days, so jobs there wait for the person. Evidence: ${l.evidence.join(', ')}.`,
  host_last: (l) => `Jobs on ${l.subject} go last. Evidence: ${l.evidence.join(', ')}.`,
  company_attended: (l) => `A form at ${l.subject} broke the fill, so its jobs wait for the person. Evidence: ${l.evidence.join(', ')}.`,
  fewer_queries: (l) => `A step ran over its time, so the next run uses fewer queries. Evidence: ${l.evidence.join(', ')}.`,
};

// Lessons only tighten. Text comes from a template over evidence ids, never from page text.
export function addLesson({ effect, subject, evidence = [], now = Date.now() }) {
  if (!graph().lessonEffects.includes(effect)) throw new Error(`lesson effect refused (not tighten-only): ${effect}`);
  return mutate((o) => {
    const prior = o.lessons.filter((l) => l.effect === effect && l.subject === subject);
    const live = prior.find((l) => Date.parse(l.expires) > now);
    if (live) return live;
    const days = graph().lessonDays;
    const level = Math.min(prior.length, days.length - 1);
    const lesson = { id: `l${now.toString(36)}${o.lessons.length}`, effect, subject, evidence: evidence.slice(0, 5), created: new Date(now).toISOString(), expires: new Date(now + days[level] * DAY).toISOString(), days: days[level] };
    lesson.text = TEMPLATES[effect](lesson);
    o.lessons.push(lesson);
    return lesson;
  });
}
export function activeLessons(o, now = Date.now()) {
  return o.lessons.filter((l) => Date.parse(l.expires) > now);
}

// Lessons from the graph's triggers, evidence ids only.
export function deriveLessons(state, now = Date.now()) {
  const t = graph().lessonTriggers;
  const made = [];
  const win = t.captcha_stops_on_host.windowDays * DAY;
  const byHost = {};
  for (const s of state.stops || []) {
    if (s.kind === 'captcha' && now - Date.parse(s.at) <= win) (byHost[s.host] ||= []).push(s.key);
    if (s.kind === 'form_broke') made.push(addLesson({ effect: t.form_broke_fill.effect, subject: s.company || s.host, evidence: [s.key], now }));
    if (s.kind === 'timeout') made.push(addLesson({ effect: t.step_over_time.effect, subject: 'sweep', evidence: [s.key], now }));
  }
  for (const [host, keys] of Object.entries(byHost)) {
    if (keys.length >= t.captcha_stops_on_host.count) {
      made.push(addLesson({ effect: 'host_attended', subject: host, evidence: keys, now }));
      made.push(addLesson({ effect: 'host_last', subject: host, evidence: keys, now }));
    }
  }
  // Query yield is shown in J report --all so the person decides whether to drop a query; code does not auto-pause queries.
  return made;
}

// Rules take effect on a job. Returns drops (code removes) and warnings. The one drop is a company the person named (companyExcludedBy:
// whole words of the normalized name, so "Acme Inc" matches "Acme" and "Acmetron" does not). Words in a posting, pay and job type are judged by the check.
export function applyRulesToJob(job, overlay, now = Date.now()) {
  const drops = [];
  const warnings = [];
  for (const r of (overlay && overlay.rules) || []) {
    if (r.effect === 'exclude_company' && companyExcludedBy(job.company, r.value)) drops.push(`rule:exclude_company:${r.id}`);
  }
  return { drops, warnings };
}

// The top of a posted yearly pay, to compare with the person's floor. Null when there is nothing to compare: no number, pay by the hour,
// day, week or month, or (when the floor names a currency) pay that does not name that one currency: in another currency, in more than
// one, such as the ranges of several areas ("US: $158,000 - $216,500; Europe: €90,000 - €160,000"), or in none that the code
// reads (a bare number). A sign the code does not know ("₩", "₪") is a currency too, never the floor's, so a range in it next to a
// range in the floor's currency also waits. A floor with no currency compares the numbers, as before.
// A code before or after an amount names its currency: a common code in any case, or any other ISO 4217 code in capitals ("300000-400000
// AED", as a Greenhouse pay box gives it; a word such as "OTE" is no code). Capitals count as a code only right before an amount or right
// after its number, never a word elsewhere in the line ("ALL US LOCATIONS: $150,000", "$120k, TOP performers"). A sign next to that code adds none ("CAD $181,000"). Capitals
// right before a sign name a currency of that sign ("CA$160,000", as Ashby posts Canadian pay, "HK$", "CN¥"); "$" with no dollar
// code reads as US dollars. Each range (the parts between ";", "|" and "/") names its own currency, so a bare "$" next to a "CA$" range
// still reads as US dollars ("US Remote: $190K - $230K; Canada Remote: CA$160K - CA$200K").
const CURRENCY_CODE = /\b(USD|EUR|GBP|CAD|AUD|NZD|CHF|SEK|NOK|DKK|PLN|CZK|HUF|INR|JPY|SGD|ILS|BRL|MXN)\b/gi;
const ISO_CODES = new Set(Intl.supportedValuesOf('currency'));
const CAPITALS = /\b([A-Z]{3})\s?(?=[$€£¥₹]?\s?\d)|\d(?:[\d,.]*\d)?\s?[kKmM]?\s?([A-Z]{3})\b/g;
const SIGN_PREFIX = /\b([A-Z]{1,3})([$£¥])/g;
const PREFIX_CODE = { 'CA$': 'CAD', 'C$': 'CAD', 'AU$': 'AUD', 'A$': 'AUD', 'NZ$': 'NZD', 'SG$': 'SGD', 'S$': 'SGD', 'US$': 'USD', 'R$': 'BRL', 'HK$': 'HKD', 'NT$': 'TWD', 'MX$': 'MXN', 'CN¥': 'CNY' };
const CURRENCY_SIGN = { '€': 'EUR', '£': 'GBP', '$': 'USD', '₹': 'INR', '¥': 'JPY' };
const DOLLAR_CODES = ['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'MXN'];
// Any period but the year: by the hour, day, week, two weeks or month, or once ("/hr", "/1 month" from Ashby, "per two weeks" from Lever).
const NOT_YEARLY = /\/\s*(?:\d+\s*)?(?:h|hr|hour|day|week|wk|mo|month)s?\b|\bper\s+(?:hour|day|week|two\s+weeks|month)\b|\b(?:hourly|daily|weekly|bi-?weekly|monthly|one[\s-]time)\b|\ban?\s+(?:hour|day|week|month)\b/i;
export function payCurrencies(salary) {
  return [...new Set(String(salary || '').split(/[;|/]/).flatMap((text) => {
    const codes = [
      ...[...text.matchAll(CURRENCY_CODE)].map((m) => m[1].toUpperCase()),
      ...[...text.matchAll(CAPITALS)].map((m) => m[1] || m[2]).filter((c) => ISO_CODES.has(c)),
      // A prefix that is no code the list knows stays as written ("Z$"): it is still a currency, and not the floor's.
      ...[...text.matchAll(SIGN_PREFIX)].map((m) => PREFIX_CODE[m[0]] || (ISO_CODES.has(m[1]) ? m[1] : m[0])),
    ];
    const bare = text.replace(SIGN_PREFIX, '');
    const signs = Object.keys(CURRENCY_SIGN).filter((c) => bare.includes(c)).map((c) => CURRENCY_SIGN[c]).filter((c) => !(c === 'USD' ? codes.some((x) => DOLLAR_CODES.includes(x)) : codes.includes(c)));
    const unknown = [...bare.matchAll(/\p{Sc}/gu)].map((m) => m[0]).filter((c) => !CURRENCY_SIGN[c]);
    return [...codes, ...signs, ...unknown];
  }))];
}
export function maxPay(salary, currency = null) {
  if (!salary || NOT_YEARLY.test(String(salary))) return null;
  if (currency) {
    const curs = payCurrencies(salary);
    if (curs.length !== 1 || curs[0] !== currency) return null;
  }
  const nums = String(salary).match(/\d[\d,]*(?:\.\d+)*k?/gi);
  if (!nums) return null;
  // Dots between groups of three digits are thousands ("€205.000", "1.250.000"); any other dot is a decimal point.
  const vals = nums.map((n) => (/k$/i.test(n) ? parseFloat(n) * 1000 : /^\d{1,3}(?:\.\d{3})+$/.test(n) ? Number(n.replace(/\./g, '')) : parseFloat(n.replace(/,/g, ''))));
  return Math.max(...vals);
}

export function effectiveProfile(profile, overlay) {
  const p = { ...profile, places: [...(profile.places || [])] };
  for (const r of overlay.rules || []) {
    if (r.effect === 'place' && r.value) p.places.push(String(r.value));
    if (r.effect === 'remote') p.remote = r.value !== false && r.value !== 'false';
  }
  return p;
}

export function ruleValue(overlay, effect) {
  const r = (overlay.rules || []).filter((x) => x.effect === effect).pop();
  return r ? r.value : undefined;
}

export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
// The hash an unattended consent is bound to: the person's confirmed settings and rules.
export function rulesHash(profile, overlay) {
  // Limits and notifications only tighten what a submit may do, so they do not change the hash the consent is bound to.
  const rules = (overlay.rules || []).filter((r) => !['period_max', 'notify_quiet_hours', 'notify_off', 'contact_count', 'fill_only', 'referral_delay_days', 'events_window_days'].includes(r.effect)).map((r) => [r.effect, r.value]).sort();
  return crypto.createHash('sha256').update(canonical({ unattended: profile.unattended || null, rules })).digest('hex');
}
