import { graph } from './graph.mjs';
import { sha } from './dedupe.mjs';
import { cleanWords } from './hn.mjs';
import { parseWords } from './boardsearch.mjs';
import { periodLimit } from './apply.mjs';
import { rowsCostCents } from './prices.mjs';
import { noteOf } from './prefs.mjs';
import { frequencyOf, periodStart } from './schedule.mjs';
import { hostsOf } from './suppliers/rows.mjs';

// The search engine's state and its plain checks. A writer (one model step) plans search rows, companies and words from the person's
// note; code stores them (`J search rows`), runs them (routed.mjs) and counts what they found. Code counts, the model decides: no
// fixed number of rows and no score arithmetic here. The state lives in `state.search`:
//   rows: [{id, sig, tool, query, hosts, remote, country, why, addedAt, lastRun, lastOkAt, runs}]
//   plan: {at, period, noteHash, why, stopped, batches, seq, words, hnWords, companies, history}
//   engine: {lastRunAt, sweepKey, hnKey, companiesDone}
// A job records the row or source that found it (`foundBy`: a row id, `sweep`, `hn` or `yc`).
export const searchOf = (state) => {
  const se = (state.search ||= {});
  se.rows ||= [];
  se.boards ||= [];
  se.engine ||= {};
  return se;
};
const DAY = 86400000;
const HISTORY = 20;
const WHY_MAX = 300;
const isStr = (v) => typeof v === 'string' && v.trim() !== '';
const toolOf = (id) => graph().rows.tools[id];
export const TOOL_IDS = () => Object.keys(graph().rows.tools);
const FILE_KEYS = ['rows', 'companies', 'words', 'hnWords', 'drop', 'why', 'last'];
export const RETRY_MS = 10 * 60000;
// A row whose last run failed after the payment is held: code never pays it again by itself.
// After the run request was sent, every result that is not a good run and not empty holds the row; so does a gone tool.
export const MAX_TRIES = 3; // tries of a row that did not run (nothing paid) in one period
const ROW_KEYS = ['tool', 'query', 'host', 'remote', 'country', 'why'];
const HOST_RE = /^[a-z0-9][a-z0-9.-]*(\/[^\s]*)?$/i;

// What the skill knows about the person that no search row holds: the name, the email and the phone from the profile facts, and from
// the resume text each email address, each phone number and the handle of a LinkedIn or GitHub link (5 characters or more). A name is
// not guessed from the resume.
export function personalOf(profile) {
  const f = (profile && profile.facts) || {};
  const resume = String((profile && profile.resumeText) || '');
  const first = String(f.first_name || '').trim();
  const last = String(f.last_name || '').trim();
  const name = String(f.full_name || f.name || `${first} ${last}`).trim();
  const out = [];
  if (name.split(/\s+/).length >= 2) out.push({ label: 'name', value: name.toLowerCase() });
  if (/@/.test(String(f.email || ''))) out.push({ label: 'email', value: String(f.email).trim().toLowerCase() });
  const digits = String(f.phone || '').replace(/\D/g, '');
  if (digits.length >= 7) out.push({ label: 'phone', digits: digits.slice(-10) });
  for (const e of resume.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) || []) out.push({ label: 'email', value: e.toLowerCase() });
  for (const m of resume.match(/\+?\d[\d\s().-]{5,}\d/g) || []) { const d = m.replace(/\D/g, ''); if (d.length >= 10 && d.length <= 15 && !/^(?:\d{4}[\s.-]+)+\d{4}$/.test(m.trim())) out.push({ label: 'phone', digits: d.slice(-10) }); }
  // a handle only from a profile link: linkedin.com/in/<h>, or github.com/<h> with nothing after the handle (a project link such as
  // github.com/kubernetes/kubernetes is not the person's). Punctuation after the handle is allowed (a full stop ends a sentence). An
  // organization page alone on a line (github.com/acme) looks like a profile link and is read as one: that case is left as it is.
  for (const m of resume.matchAll(/(?:linkedin\.com\/in|github\.com)\/([A-Za-z0-9_-]{5,})(?=\/?(?:[\s)\],;|?#.!:]|$))/gi)) out.push({ label: 'profile link', value: m[1].toLowerCase(), word: true });
  return out;
}
const personalIn = (text, personal) => {
  const t = String(text).toLowerCase();
  const d = t.replace(/\D/g, '');
  const hit = personal.find((x) => (x.word ? new RegExp(`(^|[^a-z0-9])${x.value.replace(/[^a-z0-9]/g, '\\$&')}($|[^a-z0-9])`).test(t) : x.value ? t.includes(x.value) : d.includes(x.digits)));
  return hit ? hit.label : null;
};

// ---- the writer's file ---------------------------------------------------------------------------------------------------------
// Checks the shape and says each fault by name. Returns {faults} or {plan}. No rows and no companies is a stop.
export function validateRowsFile(raw, personal = []) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { faults: ['the file is one JSON object: {"rows": [...], "companies": [...], "words": {...}, "hnWords": [...], "drop": ["r1"], "why": "...", "last": true}'] };
  const faults = [];
  for (const k of Object.keys(raw)) if (!FILE_KEYS.includes(k)) faults.push(`${k} is not a field of the file (the fields are ${FILE_KEYS.join(', ')})`);
  if (!isStr(raw.why) || raw.why.trim().length > WHY_MAX) faults.push(`why is one short line (at most ${WHY_MAX} characters) that says why these rows`);
  if (raw.last !== undefined && typeof raw.last !== 'boolean') faults.push('last must be true or false');
  const drop = [];
  if (raw.drop !== undefined && (!Array.isArray(raw.drop) || !raw.drop.every((x) => /^r\d+$/.test(String(x))))) faults.push('drop must be a list of row ids such as "r4"');
  else for (const x of raw.drop || []) if (!drop.includes(x)) drop.push(x);
  const rows = [];
  if (raw.rows !== undefined && !Array.isArray(raw.rows)) faults.push('rows must be a list');
  for (const [i, r] of (Array.isArray(raw.rows) ? raw.rows : []).entries()) {
    const at = `rows[${i}]`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) { faults.push(`${at} must be an object`); continue; }
    for (const k of Object.keys(r)) if (!ROW_KEYS.includes(k)) faults.push(`${at}.${k} is not a field of a row (the fields are ${ROW_KEYS.join(', ')})`);
    const t = toolOf(r.tool);
    if (!t) { faults.push(`${at}.tool must be one of ${TOOL_IDS().join(', ')}`); continue; }
    const query = isStr(r.query) ? r.query.replace(/\s+/g, ' ').trim() : '';
    if (!query) faults.push(`${at}.query is the words or the query of the search`);
    else if (query.length > t.maxQuery) faults.push(`${at}.query is ${query.length} characters and the most for ${r.tool} is ${t.maxQuery}`);
    let hosts = [];
    if (r.host !== undefined) {
      const list = Array.isArray(r.host) ? r.host : [r.host];
      if (r.tool !== 'exa-search') faults.push(`${at}.host only goes with exa-search`);
      else if (!list.length || !list.every((h) => isStr(h) && (h === 'boards' || HOST_RE.test(h.trim())))) faults.push(`${at}.host is one host name, or a list of host names, or "boards" for the three board hosts`);
      else if (hostsOf(list.map((h) => h.trim().toLowerCase())).length > t.maxHosts) faults.push(`${at}.host holds more than ${t.maxHosts} hosts`);
      else if (personalIn(list.join(' '), personal)) faults.push(`${at}.host holds the person's ${personalIn(list.join(' '), personal)}: a host is a host name`);
      else hosts = [...new Set(list.map((h) => h.trim().toLowerCase()))];
    }
    if (r.remote !== undefined && typeof r.remote !== 'boolean') faults.push(`${at}.remote must be true or false`);
    let country = null;
    if (r.country !== undefined) {
      if (r.tool !== 'openwebninja-jsearch') faults.push(`${at}.country only goes with openwebninja-jsearch`);
      else if (!/^[a-z]{2}$/i.test(String(r.country))) faults.push(`${at}.country is a two-letter country code`);
      else country = String(r.country).toLowerCase();
    }
    if (!isStr(r.why) || r.why.trim().length > WHY_MAX) faults.push(`${at}.why is one short line (at most ${WHY_MAX} characters)`);
    { const who = personalIn(query, personal); if (who) faults.push(`${at}.query holds the person's ${who}: a row names no one`); }
    rows.push({ tool: r.tool, query, hosts, remote: r.remote === true, country, why: String(r.why || '').trim() });
  }
  const companies = [];
  if (raw.companies !== undefined && !Array.isArray(raw.companies)) faults.push('companies must be a list of company names, or {"name", "board"}');
  for (const [i, c] of (Array.isArray(raw.companies) ? raw.companies : []).entries()) {
    const name = typeof c === 'string' ? c.trim() : c && typeof c === 'object' && !Array.isArray(c) ? String(c.name || '').trim() : '';
    if (!name || name.length > 120 || (c && typeof c === 'object' && c.board !== undefined && typeof c.board !== 'string')) faults.push(`companies[${i}] must be a company name, or {"name", "board"} with a text guess`);
    else if (personalIn(name, personal)) faults.push(`companies[${i}] holds the person's ${personalIn(name, personal)}: a company is a company name`);
    else companies.push(typeof c === 'string' ? name : { name, ...(c.board ? { board: c.board.trim() } : {}) });
  }
  let words = null;
  if (raw.words !== undefined) {
    try { words = parseWords(raw.words); } catch (e) { faults.push(`words: ${e.message}`); }
    if (words) { const who = personalIn(JSON.stringify([words.title, words.place, words.text, words.countries]), personal); if (who) faults.push(`words holds the person's ${who}: the words name no one`); }
  }
  let hnWords = null;
  if (raw.hnWords !== undefined) {
    if (!Array.isArray(raw.hnWords) || !raw.hnWords.every(isStr)) faults.push('hnWords must be a list of search words');
    else if (!cleanWords(raw.hnWords).length) faults.push('hnWords holds no search word');
    else if (personalIn(raw.hnWords.join(' '), personal)) faults.push(`hnWords holds the person's ${personalIn(raw.hnWords.join(' '), personal)}: the words name no one`);
    else hnWords = cleanWords(raw.hnWords);
  }
  if (faults.length) return { faults };
  return { plan: { rows, companies, words: words ? raw.words : null, hnWords, why: raw.why.trim(), last: raw.last === true, drop } };
}

const rowSig = (r) => sha([r.tool, r.query.toLowerCase(), [...r.hosts].sort().join(','), r.remote, r.country || ''].join('|')).slice(0, 16);

// Stores a checked file. A row that is already there is not added again; a dropped row leaves the daily run and its counts stay in the
// history. Words and hnWords replace the earlier ones when given. A file that adds nothing new (no row, no company, no new words, no
// drop) is a stop, and so is a file with `last`. A file of new words alone is not a stop: code runs them and the writer comes back.
export function applyRowsFile(state, plan, { now, noteHash, frequency }) {
  const se = searchOf(state);
  const at = new Date(now).toISOString();
  const prev = se.plan || { seq: 0, batches: 0, history: [], companies: [], words: null, hnWords: null };
  for (const id of plan.drop) if (!se.rows.some((r) => r.id === id)) throw new Error(`drop names ${id}, which is not a saved row (the saved rows are ${se.rows.map((r) => r.id).join(', ') || 'none'})`);
  const dropped = [];
  for (const id of plan.drop) {
    const r = se.rows.find((x) => x.id === id);
    (se.dropped ||= []).push({ id, tool: r.tool, query: r.query, why: r.why, runs: r.runs, lastRun: r.lastRun, ...countsBy(state, id), droppedAt: at });
    se.rows = se.rows.filter((x) => x.id !== id);
    dropped.push(id);
  }
  if (se.dropped && se.dropped.length > 100) se.dropped = se.dropped.slice(-100);
  let seq = prev.seq;
  let duplicates = 0;
  const added = [];
  for (const r of plan.rows) {
    const sig = rowSig(r);
    if (se.rows.some((x) => x.sig === sig)) { duplicates++; continue; }
    const row = { id: `r${++seq}`, sig, ...r, addedAt: at, lastRun: null, lastOkAt: null, runs: 0 };
    se.rows.push(row);
    added.push(row.id);
  }
  const names = new Set(prev.companies.map((c) => (typeof c === 'string' ? c : c.name).toLowerCase()));
  const companies = [...prev.companies];
  const fresh = [];
  for (const c of plan.companies) if (!names.has((typeof c === 'string' ? c : c.name).toLowerCase())) { companies.push(c); fresh.push(c); }
  const newWords = Boolean(plan.words) && key(plan.words) !== key(prev.words);
  const newHn = Boolean(plan.hnWords) && key(plan.hnWords) !== key(prev.hnWords);
  const nothingNew = !added.length && !fresh.length && !newWords && !newHn && !dropped.length;
  se.plan = {
    at, period: periodStart(now, frequency), firstPeriod: prev.firstPeriod || periodStart(now, frequency), noteHash, why: plan.why, stopped: plan.last || nothingNew, batches: prev.batches + 1, seq,
    words: plan.words || prev.words, hnWords: plan.hnWords || prev.hnWords, companies,
    history: [...prev.history, { at, why: plan.why, rows: added.length, companies: fresh.length, dropped: dropped.length, stop: plan.last || nothingNew }].slice(-HISTORY),
  };
  return { added: added.length, duplicates, companies: fresh.length, words: newWords, hnWords: newHn ? plan.hnWords.length : 0, dropped: dropped.length, stopped: se.plan.stopped, nothingNew, rows: se.rows.length };
}

// ---- counts --------------------------------------------------------------------------------------------------------------------
const live = (j) => !['skipped', 'closed'].includes(j.status);
export const countsBy = (state, by, match = (j) => j.foundBy === by) => {
  const n = { found: 0, fromPosts: 0, fit: 0, possible: 0 };
  for (const j of Object.values(state.jobs)) {
    if (!match(j)) continue;
    n.found++;
    if (j.via === 'hn') n.fromPosts++; // made by the post review from a post
    if (live(j) && j.mark === 'fit') n.fit++;
    else if (live(j) && j.mark === 'possible') n.possible++;
  }
  return n;
};
// The fit jobs first seen in a stretch of time. A possible job never counts toward the person's number.
export const fitCount = (state, from, to = Infinity) => Object.values(state.jobs).filter((j) => live(j) && j.mark === 'fit' && Date.parse(j.firstSeen) >= from && Date.parse(j.firstSeen) < to).length;
// What waits for the check: the review items (a parked or left job is none) and the posts of the post review.
const awaitingCheck = (state) => Object.values(state.jobs).filter((j) => j.status === 'new' && !j.parked && !j.left && !(j.reviewedHash && j.reviewedHash === j.hash)).length + (state.posts || []).filter((p) => p.status === 'new').length;
const key = (v) => sha(JSON.stringify(v || null)).slice(0, 12);

// The person's number for the period that holds `t`: the first period's number, then the daily one (null: the person set none).
export const numberAt = (overlay, profile, t) => periodLimit(overlay, { profile, now: t });
export const contextOf = (profile, overlay, now) => ({ hnOn: profile.hn !== false, frequency: frequencyOf(profile), hour: profile.sweepHour ?? graph().sweep.defaultHour, noteHash: sha(noteOf()).slice(0, 12), number: (t) => numberAt(overlay, profile, t), now });

// Each saved row, the sweep words and the Hacker News words have their own due time by the person's search frequency: a row that never
// ran is due, a row that ran is due again when its own last run is a period old, and a row that failed before any payment is due again
// after a few minutes. A row held after a payment (it needs the writer) is never due by itself. No one clock decides for all.
// Due means: the last run is before the start of this period (a row runs at most one time in a period), and, for a daily search, the
// morning hour has come.
const periodDue = (lastAt, ctx) => {
  const ps = periodStart(ctx.now, ctx.frequency);
  if (lastAt >= ps) return false;
  return ctx.frequency === 'daily' ? new Date(ctx.now).getHours() >= ctx.hour : true;
};
const rowDue = (r, ctx) => {
  if (r.held) return false;
  if (r.retry) {
    // a row that did not run is tried again after a few minutes, three times in a period, then it waits for the next period
    if (r.retry.period === periodStart(ctx.now, ctx.frequency) && r.retry.tries >= MAX_TRIES) return false;
    return ctx.now - Date.parse(r.retry.at) >= RETRY_MS;
  }
  if (!r.lastRun) return true;
  return periodDue(Date.parse(r.lastRun.at), ctx);
};
export function dueNow(state, ctx, { forWriter = false } = {}) {
  const se = searchOf(state);
  const plan = se.plan;
  if (!plan) return { rows: [], companies: [], sweep: false, hn: false, any: false };
  const rows = se.rows.filter((r) => rowDue(r, ctx) && !(forWriter && r.retry));
  const done = new Set((se.engine.companiesDone || []).map((c) => c.toLowerCase()));
  const companies = plan.companies.filter((c) => !done.has((typeof c === 'string' ? c : c.name).toLowerCase()));
  const sweep = Boolean(plan.words) && (se.engine.sweepKey !== key(plan.words) || !se.engine.sweepAt || periodDue(Date.parse(se.engine.sweepAt), ctx));
  // With Hacker News off the words are kept and never due; the facts say so.
  const hn = ctx.hnOn !== false && Boolean(plan.hnWords) && se.engine.hnKey !== key(plan.hnWords);
  return { rows, companies, sweep, hn, any: Boolean(rows.length || companies.length || sweep || hn) };
}
// What has not run yet in this period: a saved row (not held, not waiting for a retry) with no run since the period began, or the sweep.
const notRunThisPeriod = (state, periodMs) => {
  const se = searchOf(state);
  const since = new Date(periodMs).toISOString();
  const rows = se.rows.filter((r) => !r.held && !r.retry && (!r.lastRun || r.lastRun.at < since));
  const sweep = Boolean(se.plan && se.plan.words) && (!se.engine.sweepAt || se.engine.sweepAt < since);
  return rows.length > 0 || sweep;
};

// Is the writer due? First run, or a changed note (it comes first, so that it can drop rows before they are paid again). In a later
// period: first code runs each row that is due and the check reads the new jobs; only then, if the period's fit jobs are below the
// person's number, the writer is due (`short`). With no number set, it is not called on a later day. In the period of the last plan,
// the writer comes after the check of each batch unless it said stop; after the first period it is skipped once the period's fit jobs
// meet the number. Counts only.
export function writerDue(state, ctx) {
  const plan = searchOf(state).plan;
  if (!plan) return { due: true, why: 'first' };
  if (plan.noteHash !== ctx.noteHash) return { due: true, why: 'note' };
  const period = periodStart(ctx.now, ctx.frequency);
  const n = ctx.number(ctx.now);
  const busy = dueNow(state, ctx, { forWriter: true }).any || awaitingCheck(state) > 0;
  if (plan.period !== period) {
    if (busy || notRunThisPeriod(state, period)) return { due: false, why: 'running' };
    return n !== null && n !== undefined && fitCount(state, period) < n ? { due: true, why: 'short' } : { due: false, why: 'replay' };
  }
  if (plan.stopped) return { due: false, why: 'stopped' };
  if (period !== plan.firstPeriod && n !== null && n !== undefined && fitCount(state, period) >= n) return { due: false, why: 'enough' };
  return busy ? { due: false, why: 'running' } : { due: true, why: 'batch' };
}

// What one engine run does: each row that is due, old or new, the companies, and the sweep and Hacker News words that are due. With a
// changed note it waits for the writer first.
export function engineWork(state, ctx) {
  const plan = searchOf(state).plan;
  if (!plan) return { rows: [], companies: [], sweep: false, hn: false, replay: false, any: false };
  const w = writerDue(state, ctx);
  if (w.due && w.why === 'note') return { rows: [], companies: [], sweep: false, hn: false, replay: false, any: false };
  const d = dueNow(state, ctx);
  return { ...d, replay: d.rows.some((r) => r.runs > 0) || (d.sweep && !!searchOf(state).engine.sweepAt) };
}

export const sweepKey = (words) => key(words);
export const hnKey = (words) => key(words);

// A row as the router's need: its own look-back (a month on its first run, then from its last good run) and its own remote flag.
export function rowNeed(row, now) {
  // A month on the first run, then from one day before the last good run (the dedupe takes the repeats).
  const since = row.lastOkAt ? new Date(Date.parse(row.lastOkAt) - DAY).toISOString() : new Date(now - graph().rows.firstSinceDays * DAY).toISOString();
  const days = Math.max(1, Math.ceil((now - Date.parse(since)) / DAY));
  const kind = toolOf(row.tool).kind;
  return { kind, tool: row.tool, text: null, rowId: row.id, windowDays: days, fields: { query: row.query, hosts: row.hosts, remote: row.remote, country: row.country, days, since: since.slice(0, 10) }, query: { role: row.query, place: '', remote: row.remote, since: since.slice(0, 10) } };
}

// ---- what the writer reads -----------------------------------------------------------------------------------------------------
export function searchFacts(state, profile, overlay, now) {
  const se = searchOf(state);
  const plan = se.plan;
  const ctx = contextOf(profile, overlay, now);
  const jobs = Object.values(state.jobs);
  const period = periodStart(now, ctx.frequency);
  const s = profile.search || {};
  const num = (t) => { const v = ctx.number(t); return v === undefined ? null : v; };
  const w = writerDue(state, ctx);
  const sources = (by, extra = {}, match) => ({ ...extra, ...countsBy(state, by, match) });
  return {
    note: noteOf(),
    number: { thisPeriod: num(now), daily: periodLimit(overlay, { profile, now, ignoreCatchUp: true }) },
    person: { role: s.role || null, roleWords: s.roleWords || [], places: profile.places || (s.place ? [s.place] : []), remote: s.remote === true, freelance: profile.freelance || 'off' },
    jobsSeen: jobs.length,
    counts: { fit: jobs.filter((j) => live(j) && j.mark === 'fit').length, possible: jobs.filter((j) => live(j) && j.mark === 'possible').length, awaitingCheck: awaitingCheck(state), fitThisPeriod: fitCount(state, period) },
    writer: { due: w.due, why: w.why, batches: plan ? plan.batches : 0, stopped: plan ? plan.stopped : false, planned: plan ? plan.at : null, history: plan ? plan.history : [] },
    rows: se.rows.map((r) => ({ id: r.id, tool: r.tool, query: r.query, ...(r.hosts.length ? { host: r.hosts } : {}), remote: r.remote, ...(r.country ? { country: r.country } : {}), why: r.why, runs: r.runs, lastRun: r.lastRun, ...(r.held ? { held: r.held } : {}), ...(r.retry ? { notRun: { status: r.retry.status, reason: r.retry.reason, tries: r.retry.tries } } : {}), ...countsBy(state, r.id) })),
    // rows that code holds (a payment was sent and the run failed): the writer drops them or writes them again in a new form
    heldRows: se.rows.filter((r) => r.held).map((r) => ({ id: r.id, status: r.held.status, reason: r.held.reason || null, at: r.held.at })),
    dropped: (se.dropped || []).slice(-20),
    perPeriod: { rows: se.rows.filter((r) => !r.held).length, cents: rowsCostCents(se.rows.filter((r) => !r.held)) },
    sweep: sources('sweep', { words: plan ? plan.words : null, stopped: se.engine.sweepStopped || null, lastSeconds: se.engine.sweepSeconds ?? null, lastBoardsRead: se.engine.sweepRead ?? null, leftOutByCountry: se.engine.sweepCountryOut ?? null, last: se.lastBox ? { at: se.lastBox.at, boardsRead: se.lastBox.boardsRead, kept: se.lastBox.kept, added: se.lastBox.added } : null, boards: (se.boards || []).length }),
    // `found` counts the jobs made from Hacker News comments after the post review; `waiting` is the comments that the review has not read yet.
    hn: sources('hn', { off: profile.hn === false ? 'Hacker News is off for this person: write no hnWords' : undefined, words: plan ? plan.hnWords : null, lastAt: (state.hn || {}).lastAt || null, freelancerThread: (state.hn || {}).freelancerInfo || null, waiting: (state.posts || []).filter((p) => p.source === 'hn' && p.status === 'new').length }, (j) => j.foundBy === 'hn' || String(j.fromPost || '').startsWith('hn:')),
    yc: sources('yc', { lastAt: (state.yc || {}).lastAt || null }),
    companies: plan ? plan.companies.map((c) => (typeof c === 'string' ? c : c.name)) : [],
  };
}
