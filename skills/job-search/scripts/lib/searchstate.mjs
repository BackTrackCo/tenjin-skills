import { graph } from './graph.mjs';
import { noteOf } from './prefs.mjs';
import { periodLimit } from './apply.mjs';
import { ruleValue } from './overlay.mjs';
import { frequencyOf, periodStart } from './schedule.mjs';
import { searchCostCents, toolCents } from './prices.mjs';
import { sweepLimit } from './boardsearch.mjs';
import { awaitsKeep, pickLapsed, pickPending } from './store.mjs';

// The search state and its plain counts. The parent session plans each search round and sizes it from what the round needs; nothing
// here plans, repeats or caps a search. Code counts, the model decides. The state lives in `state.search`:
//   history: [{id, kind, input, at, found, new, ...}]  one entry for each search that ran (an information list, never replayed)
//   seq: the last number of a search id
// A job records the search that found it (`foundBy`: a search id such as `s4`, or a free source: `sweep`, `hn`, `yc`).
export const searchOf = (state) => {
  const se = (state.search ||= {});
  se.boards ||= [];
  se.history ||= [];
  se.rounds ||= [];
  se.seq ||= 0;
  return se;
};
export const KINDS = ['sweep', 'boards', 'hn', 'yc', 'paid', 'web'];
const live = (j) => !['skipped', 'closed'].includes(j.status);
const WAITING = ['reviewed', 'shortlisted', 'prepared', 'apply_ready'];

// Starts the entry of a search and returns its id. `found` and `new` are filled when the search ends (`finishSearch`).
export function startSearch(state, { kind, input, now = Date.now(), ...extra }) {
  if (!KINDS.includes(kind)) throw new Error(`a search kind is one of ${KINDS.join(', ')}`);
  const se = searchOf(state);
  const id = `s${++se.seq}`;
  se.history.push({ id, kind, input, at: new Date(now).toISOString(), found: 0, new: 0, ...extra });
  return id;
}
// The end of a round is a record that the parent writes when its waves are done. The plan item and the first-period rule read it, and
// never a single history entry.
export function endRound(state, { waves = null, now = Date.now(), frequency = 'daily' } = {}) {
  const se = searchOf(state);
  const prevEnd = lastRoundAt(state) || 0;
  // The period of a round is the one in which its plan item was claimed (`J work --commit`), after the last round; with no claim, the period of its end.
  // Entries written between two rounds do not change it.
  const claim = Date.parse(se.planClaimAt) || 0;
  const period = periodStart(claim > prevEnd ? claim : now, frequency);
  const r = { at: new Date(now).toISOString(), period: new Date(period).toISOString(), ...(Number.isInteger(waves) && waves >= 0 ? { waves } : {}), searches: se.history.length };
  se.rounds.push(r);
  // a held line of a paid search ends with a later round: it is named in the report of its own period only
  state.held = (state.held || []).filter((h) => !(h.search && h.at && Date.parse(h.at) < period));
  return r;
}
export const roundOfPeriod = (state, start) => searchOf(state).rounds.find((r) => Date.parse(r.period || r.at) === start) || null;
// Takes back the entry of a search that was refused before it stored anything.
export function dropSearch(state, id) {
  const se = searchOf(state);
  se.history = se.history.filter((h) => h.id !== id);
  // the id is never used again: seq stays
}
export const lastRoundAt = (state) => searchOf(state).rounds.reduce((m, r) => Math.max(m, Date.parse(r.at)), 0) || null;
// `endAt`: when the search ended. The board shows a source as still reading while one of its searches has none.
export function finishSearch(state, id, patch) {
  const e = searchOf(state).history.find((x) => x.id === id);
  if (e) Object.assign(e, patch, { endAt: new Date().toISOString() });
  return e || null;
}

// What a search found, counted from the jobs that carry its id. Counts only: the check decides fit and possible.
const unchecked = (j) => j.status === 'new' && !j.parked && !j.left && !(j.reviewedHash && j.reviewedHash === j.hash);
export const countsBy = (state, by, match = (j) => j.foundBy === by) => {
  const n = { fit: 0, possible: 0, waiting: 0, marked: 0, fromPosts: 0 };
  for (const j of Object.values(state.jobs)) {
    const own = match(j);
    // Marks and jobs made from posts count every job, also one that the check skipped (a "no" leaves the live set but was marked and found).
    // A job marked counts under each search that found it (`marked` is the marks that the search's slices gave, not the jobs it found first).
    if (j.finder && (own || (j.alsoFoundBy || []).includes(by))) n.marked++;
    if (own && (j.postReview === true || (j.via === 'hn' && j.fromPost))) n.fromPosts++;
    if (!own || !live(j)) continue;
    if (j.mark === 'fit') n.fit++;
    else if (j.mark === 'possible') n.possible++;
    if (unchecked(j)) n.waiting++;
  }
  return n;
};
// A job with no finder's number from the search of a slice (a sweep, a boards command, a paid search or a web hand-in) counts as "no
// match" and is read last. A job with no number from another source (a watched board, a link from the person, the watcher's own reads,
// the post review) is read first.
export const isSliceFound = (j) => j.slice === true;
export const checkRank = (j) => (j.finder ? j.finder.fit : isSliceFound(j) ? -1 : Infinity);
// The jobs that wait for the check, by the finder's number.
export function checkBacklog(state) {
  const n = { atLeast80: 0, from70to79: 0, from40to69: 0, under40: 0, noNumberSlice: 0, noNumberOther: 0 };
  for (const j of Object.values(state.jobs)) {
    if (!unchecked(j) || !live(j)) continue;
    if (j.finder) { if (j.finder.fit >= 80) n.atLeast80++; else if (j.finder.fit >= 70) n.from70to79++; else if (j.finder.fit >= 40) n.from40to69++; else n.under40++; } else if (isSliceFound(j)) n.noNumberSlice++; else n.noNumberOther++;
  }
  return n;
}
// The fit jobs that wait for the person (checked, and not yet applied to).
// A fit job the first-run pick left out (not kept, once the pick is answered or lapsed) waits for nothing, so it does not count. While the
// pick is open its jobs count, so the first search is sized as before.
export const fitWaiting = (state, profile = {}, now = Date.now()) => {
  const leftOut = !pickPending(state) || pickLapsed(state, profile, now);
  return Object.values(state.jobs).filter((j) => live(j) && j.mark === 'fit' && WAITING.includes(j.status) && !(leftOut && awaitsKeep(state, j))).length;
};
// What waits for the check: new jobs that were not checked at their last text, and the posts of the post review.
export const awaitingCheck = (state) => Object.values(state.jobs).filter(unchecked).length + (state.posts || []).filter((p) => p.status === 'new').length;

// The size of the search when the person set no number: the size of the setup question's recommended answer, 20 in the first
// period and then 5 for each round (graph.json `search.recommended`), the same for any interval, as the person's own number is.
// The first period is the one with no search before it. It is a size for the search, never a cap on what is prepared or applied to.
export function recommendedNumber(state, profile, now) {
  const rec = graph().search.recommended;
  const start = periodStart(now, frequencyOf(profile));
  // The first period is the one in which the person's start was recorded (the catch-up rule of the person's own number), else the one of the
  // first search or round, else this one. It does not wait for a record that a parent may never write.
  const se = searchOf(state);
  const startAt = Date.parse((state.start || {}).firstAt || (state.start || {}).positionsAt) || Math.min(...[...se.history.map((h) => Date.parse(h.at)), ...se.rounds.map((r) => Date.parse(r.at)), now]);
  const first = periodStart(startAt, frequencyOf(profile)) >= start;
  if (first) return rec.first;
  return rec.perRound; // for each round, whatever the interval
}

// The need of a round: the person's number for the period (or the recommended size when there is none), less the fit jobs that wait.
// "As many as possible" (an explicit period_max of 'none', or a catch-up with no number for each round once the catch-up period is over) has no
// number: `sizeFrom: 'all'`, `number: null`, and the need is every job the sources have, so the search stops on the rule of
// references/search.md ("until new searches find nothing new"). A skipped question records nothing and keeps the recommended size.
export function needOf(state, profile, overlay, now) {
  const set = periodLimit(overlay, { profile, now });
  const waiting = fitWaiting(state, profile, now);
  if ((set === null || set === undefined) && ruleValue(overlay, 'period_max') !== undefined && ruleValue(overlay, 'period_max') !== null) {
    return { number: null, sizeFrom: 'all', fitWaiting: waiting, need: Number.POSITIVE_INFINITY };
  }
  const number = set === null || set === undefined ? recommendedNumber(state, profile, now) : set;
  return { number, sizeFrom: set === null || set === undefined ? 'recommended' : 'number', fitWaiting: waiting, need: Math.max(0, number - waiting) };
}

// What the parent reads to plan one round.
const short = (v, n = 110) => { const t = typeof v === 'string' ? v : JSON.stringify(v); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
const inputText = (h) => {
  const i = h.input || {};
  if (h.kind === 'sweep') return short({ ...(i.only ? { only: i.only } : {}), title: (i.words || {}).title, place: (i.words || {}).place, remote: (i.words || {}).remote, countries: (i.words || {}).countries, perCompany: (i.words || {}).perCompany });
  if (h.kind === 'paid') return short(`${i.tool}: ${i.query}${i.host ? ` @ ${[].concat(i.host).join(',')}` : ''}${i.country ? ` (${i.country})` : ''}`);
  if (h.kind === 'web') return short(i.slice || '');
  if (h.kind === 'hn') return short(i.words || []);
  return short(i);
};
// One short line for each search; searches of the same kind and input in one period are one line with a count. The state keeps the full entries.
function compactHistory(state, entries, freq) {
  const out = new Map();
  for (const h of entries) {
    const per = periodStart(Date.parse(h.at), freq);
    const key = `${h.kind}|${JSON.stringify(h.input)}|${per}`; // the full input: two searches with the same short text stay two lines
    const c = countsBy(state, h.id);
    const line = out.get(key) || { id: h.id, kind: h.kind, input: inputText(h), at: h.at, ids: [], runs: 0, found: 0, new: 0, posts: 0, fromPosts: 0, fit: 0, possible: 0, marked: 0, waiting: 0 };
    line.id = h.id; line.ids.push(h.id); line.at = h.at; line.runs++; line.found += h.found || 0; line.new += h.new || 0; line.posts += h.posts || 0;
    for (const k of ['fit', 'possible', 'marked', 'waiting', 'fromPosts']) line[k] += c[k];
    if (h.status) line.status = h.status;
    if (h.reason && h.status !== 'ok') line.reason = short(h.reason, 80);
    out.set(key, line);
  }
  return [...out.values()];
}
export function searchFacts(state, profile, overlay, now) {
  const se = searchOf(state);
  const freq = frequencyOf(profile);
  const start = periodStart(now, freq);
  const jobs = Object.values(state.jobs);
  const s = profile.search || {};
  const need = needOf(state, profile, overlay, now);
  const entries = se.history;
  const tools = graph().rows.tools;
  const recent = compactHistory(state, entries.filter((h) => now - Date.parse(h.at) <= 30 * 86400000), freq);
  const sources = (by) => ({ ...countsBy(state, by), found: jobs.filter((j) => j.foundBy === by).length });
  return {
    note: noteOf(),
    person: { role: s.role || null, roleWords: s.roleWords || [], places: profile.places || (s.place ? [s.place] : []), remote: s.remote === true, freelance: profile.freelance || 'off' },
    need: { ...need, need: Number.isFinite(need.need) ? need.need : null, ...(need.sizeFrom === 'all' ? { until: 'new searches find nothing new (references/search.md)' } : {}), period: { start: new Date(start).toISOString(), frequency: freq }, rule: 'the number for the period (or the recommended size when the person set none, or no number at all for "As many as possible"), less the fit jobs that wait' },
    counts: { jobsSeen: jobs.length, fit: jobs.filter((j) => live(j) && j.mark === 'fit').length, possible: jobs.filter((j) => live(j) && j.mark === 'possible').length, awaitingCheck: checkBacklog(state), withFinderNumber: jobs.filter((j) => live(j) && j.status === 'new' && j.finder).length },
    paid: { tools: Object.entries(tools).map(([id, t]) => ({ id, kind: t.kind, ...(id === 'exa-search' ? { host: `a host name, a list, or "boards" for the Greenhouse, Lever and Ashby hosts` } : {}) })), spentThisPeriod: { searches: entries.filter((h) => h.paid && Date.parse(h.at) >= start).length, cents: searchCostCents(entries.filter((h) => Date.parse(h.at) >= start)) }, price: Object.fromEntries(Object.keys(tools).map((id) => [id, `${toolCents(id)}¢`])) },
    free: { boards: se.boards.length, sweepLimit: sweepLimit(), hn: { off: profile.hn === false ? 'Hacker News is off for this person' : undefined, lastAt: (state.hn || {}).lastAt || null, waiting: (state.posts || []).filter((p) => p.source === 'hn' && p.status === 'new').length }, yc: { lastAt: (state.yc || {}).lastAt || null } },
    sources: { hn: sources('hn'), yc: sources('yc') },
    harness: graph().search.harness,
    history: recent,
  };
}

// The finder's number: a subagent that finds a job gives it a fit number from 0 to 100 and a reason. It sorts the list for the check and
// never sets the check's mark or score (`mark`, `fit`), and unattended apply never reads it.
const WHY_MAX = 200;
export function markFinder(state, list, now = Date.now()) {
  const refused = [];
  let stored = 0;
  for (const [i, m] of list.entries()) {
    const at = `[${i}]`;
    if (!m || typeof m !== 'object' || Array.isArray(m)) { refused.push({ at, why: 'an entry is {key, fit, why}' }); continue; }
    const extra = Object.keys(m).filter((k) => !['key', 'fit', 'why'].includes(k));
    if (extra.length) { refused.push({ at, key: m.key, why: `${extra.join(', ')} is not a field (the fields are key, fit, why)` }); continue; }
    let job = typeof m.key === 'string' ? state.jobs[m.key] : null;
    if (!job && typeof m.key === 'string') { const hit = Object.keys(state.jobs).filter((k) => k.toLowerCase() === m.key.toLowerCase()); if (hit.length === 1) job = state.jobs[hit[0]]; }
    if (!job) { refused.push({ at, key: m.key, why: 'no job has this key' }); continue; }
    if (!Number.isInteger(m.fit) || m.fit < 0 || m.fit > 100) { refused.push({ at, key: m.key, why: 'fit is a whole number from 0 to 100' }); continue; }
    if (typeof m.why !== 'string' || !m.why.trim() || m.why.trim().length > WHY_MAX) { refused.push({ at, key: m.key, why: `why is one short line (at most ${WHY_MAX} characters)` }); continue; }
    job.finder = { fit: m.fit, why: m.why.trim(), at: new Date(now).toISOString() };
    stored++;
  }
  return { stored, refused };
}
