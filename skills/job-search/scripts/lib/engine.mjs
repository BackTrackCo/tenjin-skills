import { graph } from './graph.mjs';
import { sha } from './dedupe.mjs';
import { cleanWords } from './hn.mjs';
import { parseWords } from './boardsearch.mjs';
import { periodLimit } from './apply.mjs';
import { noteOf } from './prefs.mjs';
import { frequencyOf, periodStart, searchIsDue } from './schedule.mjs';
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
const FILE_KEYS = ['rows', 'companies', 'words', 'hnWords', 'why', 'last'];
const ROW_KEYS = ['tool', 'query', 'host', 'remote', 'country', 'why'];
const HOST_RE = /^[a-z0-9][a-z0-9.-]*(\/[^\s]*)?$/i;

// ---- the writer's file ---------------------------------------------------------------------------------------------------------
// Checks the shape and says each fault by name. Returns {faults} or {plan}. No rows and no companies is a stop.
export function validateRowsFile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { faults: ['the file is one JSON object: {"rows": [...], "companies": [...], "words": {...}, "hnWords": [...], "why": "...", "last": true}'] };
  const faults = [];
  for (const k of Object.keys(raw)) if (!FILE_KEYS.includes(k)) faults.push(`${k} is not a field of the file (the fields are ${FILE_KEYS.join(', ')})`);
  if (!isStr(raw.why) || raw.why.trim().length > WHY_MAX) faults.push(`why is one short line (at most ${WHY_MAX} characters) that says why these rows`);
  if (raw.last !== undefined && typeof raw.last !== 'boolean') faults.push('last must be true or false');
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
    rows.push({ tool: r.tool, query, hosts, remote: r.remote === true, country, why: String(r.why || '').trim() });
  }
  const companies = [];
  if (raw.companies !== undefined && !Array.isArray(raw.companies)) faults.push('companies must be a list of company names, or {"name", "board"}');
  for (const [i, c] of (Array.isArray(raw.companies) ? raw.companies : []).entries()) {
    const name = typeof c === 'string' ? c.trim() : c && typeof c === 'object' && !Array.isArray(c) ? String(c.name || '').trim() : '';
    if (!name || name.length > 120 || (c && typeof c === 'object' && c.board !== undefined && typeof c.board !== 'string')) faults.push(`companies[${i}] must be a company name, or {"name", "board"} with a text guess`);
    else companies.push(typeof c === 'string' ? name : { name, ...(c.board ? { board: c.board.trim() } : {}) });
  }
  let words = null;
  if (raw.words !== undefined) {
    try { words = parseWords(raw.words); } catch (e) { faults.push(`words: ${e.message}`); }
  }
  let hnWords = null;
  if (raw.hnWords !== undefined) {
    if (!Array.isArray(raw.hnWords) || !raw.hnWords.every(isStr)) faults.push('hnWords must be a list of search words');
    else if (!cleanWords(raw.hnWords).length) faults.push('hnWords holds no search word');
    else hnWords = cleanWords(raw.hnWords);
  }
  if (faults.length) return { faults };
  return { plan: { rows, companies, words: words ? raw.words : null, hnWords, why: raw.why.trim(), last: raw.last === true, stop: !rows.length && !companies.length } };
}

const rowSig = (r) => sha([r.tool, r.query.toLowerCase(), [...r.hosts].sort().join(','), r.remote, r.country || ''].join('|')).slice(0, 16);

// Stores a checked file. A row that is already there is not added again. Words and hnWords replace the earlier ones when given.
export function applyRowsFile(state, plan, { now, noteHash, frequency }) {
  const se = searchOf(state);
  const at = new Date(now).toISOString();
  const prev = se.plan || { seq: 0, batches: 0, history: [], companies: [], words: null, hnWords: null };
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
  se.plan = {
    at, period: periodStart(now, frequency), firstPeriod: prev.firstPeriod || periodStart(now, frequency), noteHash, why: plan.why, stopped: plan.stop || plan.last, batches: prev.batches + 1, seq,
    words: plan.words || prev.words, hnWords: plan.hnWords || prev.hnWords, companies,
    history: [...prev.history, { at, why: plan.why, rows: added.length, companies: fresh.length, stop: plan.stop || plan.last }].slice(-HISTORY),
  };
  return { added: added.length, duplicates, companies: fresh.length, words: Boolean(plan.words), hnWords: plan.hnWords ? plan.hnWords.length : 0, stopped: se.plan.stopped, rows: se.rows.length };
}

// ---- counts --------------------------------------------------------------------------------------------------------------------
const live = (j) => !['skipped', 'closed'].includes(j.status);
export const countsBy = (state, by) => {
  const n = { found: 0, fit: 0, possible: 0 };
  for (const j of Object.values(state.jobs)) {
    if (j.foundBy !== by) continue;
    n.found++;
    if (live(j) && j.mark === 'fit') n.fit++;
    else if (live(j) && j.mark === 'possible') n.possible++;
  }
  return n;
};
// The fit jobs first seen in a stretch of time. A possible job never counts toward the person's number.
export const fitCount = (state, from, to = Infinity) => Object.values(state.jobs).filter((j) => live(j) && j.mark === 'fit' && Date.parse(j.firstSeen) >= from && Date.parse(j.firstSeen) < to).length;
const awaitingCheck = (state) => Object.values(state.jobs).filter((j) => j.status === 'new' && !(j.reviewedHash && j.reviewedHash === j.hash)).length + (state.posts || []).filter((p) => p.status === 'new').length;
const key = (v) => sha(JSON.stringify(v || null)).slice(0, 12);

// The person's number for the period that holds `t`: the first period's number, then the daily one (null: the person set none).
export const numberAt = (overlay, profile, t) => periodLimit(overlay, { profile, now: t });
export const contextOf = (profile, overlay, now) => ({ frequency: frequencyOf(profile), hour: profile.sweepHour ?? graph().sweep.defaultHour, noteHash: sha(noteOf()).slice(0, 12), number: (t) => numberAt(overlay, profile, t), now });

// What the engine still has to run for the plan as it stands: the rows with no run, the companies to add, words never swept, and
// Hacker News words never read.
export function pendingRun(state) {
  const se = searchOf(state);
  const plan = se.plan;
  if (!plan) return { rows: [], companies: [], sweep: false, hn: false, any: false };
  const rows = se.rows.filter((r) => !r.lastRun);
  const done = new Set((se.engine.companiesDone || []).map((c) => c.toLowerCase()));
  const companies = plan.companies.filter((c) => !done.has((typeof c === 'string' ? c : c.name).toLowerCase()));
  const sweep = Boolean(plan.words) && se.engine.sweepKey !== key(plan.words);
  const hn = Boolean(plan.hnWords) && se.engine.hnKey !== key(plan.hnWords);
  return { rows, companies, sweep, hn, any: Boolean(rows.length || companies.length || sweep || hn) };
}

// Is the writer due? First run, a changed note, a later period after one that ended short of the person's number, or the next batch
// after the last batch ran and was checked (unless the writer said stop). In the first period the writer always sees the counts and
// decides; in a later period it is skipped when the day's fit jobs already meet the number. Counts only.
export function writerDue(state, ctx) {
  const plan = searchOf(state).plan;
  if (!plan) return { due: true, why: 'first' };
  if (plan.noteHash !== ctx.noteHash) return { due: true, why: 'note' };
  const period = periodStart(ctx.now, ctx.frequency);
  if (plan.period !== period) {
    const prevStart = periodStart(period - 1, ctx.frequency);
    const n = ctx.number(prevStart);
    return n !== null && n !== undefined && fitCount(state, prevStart, period) < n ? { due: true, why: 'short' } : { due: false, why: 'replay' };
  }
  if (plan.stopped) return { due: false, why: 'stopped' };
  const n = ctx.number(ctx.now);
  if (period !== plan.firstPeriod && n !== null && n !== undefined && fitCount(state, period) >= n) return { due: false, why: 'enough' };
  if (pendingRun(state).any || awaitingCheck(state)) return { due: false, why: 'running' };
  return { due: true, why: 'batch' };
}

// What one engine run does. New rows, new companies and new words run at once. With nothing new, the saved rows and words run again
// when the person's search is due (a later day), unless the writer has to plan first.
export function engineWork(state, ctx) {
  const se = searchOf(state);
  const plan = se.plan;
  if (!plan) return { rows: [], companies: [], sweep: false, hn: false, replay: false, any: false };
  const p = pendingRun(state);
  if (p.any) return { ...p, replay: false };
  const last = se.engine.lastRunAt ? Date.parse(se.engine.lastRunAt) : null;
  if (writerDue(state, ctx).due || !searchIsDue({ lastAt: last, now: ctx.now, frequency: ctx.frequency, hour: ctx.hour })) return { rows: [], companies: [], sweep: false, hn: false, replay: false, any: false };
  return { rows: se.rows, companies: [], sweep: Boolean(plan.words), hn: false, replay: true, any: Boolean(se.rows.length || plan.words) };
}

export const sweepKey = (words) => key(words);
export const hnKey = (words) => key(words);

// A row as the router's need: its own look-back (a month on its first run, then from its last good run) and its own remote flag.
export function rowNeed(row, now) {
  const since = row.lastOkAt || new Date(now - graph().rows.firstSinceDays * DAY).toISOString();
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
  const sources = (by, extra = {}) => ({ ...extra, ...countsBy(state, by) });
  return {
    note: noteOf(),
    number: { thisPeriod: num(now), daily: periodLimit(overlay, { profile, now, ignoreCatchUp: true }) },
    person: { role: s.role || null, roleWords: s.roleWords || [], places: profile.places || (s.place ? [s.place] : []), remote: s.remote === true, freelance: profile.freelance || 'off' },
    jobsSeen: jobs.length,
    counts: { fit: jobs.filter((j) => live(j) && j.mark === 'fit').length, possible: jobs.filter((j) => live(j) && j.mark === 'possible').length, awaitingCheck: awaitingCheck(state), fitThisPeriod: fitCount(state, period) },
    writer: { due: w.due, why: w.why, batches: plan ? plan.batches : 0, stopped: plan ? plan.stopped : false, planned: plan ? plan.at : null, history: plan ? plan.history : [] },
    rows: se.rows.map((r) => ({ id: r.id, tool: r.tool, query: r.query, ...(r.hosts.length ? { host: r.hosts } : {}), remote: r.remote, ...(r.country ? { country: r.country } : {}), why: r.why, runs: r.runs, lastRun: r.lastRun, ...countsBy(state, r.id) })),
    sweep: sources('sweep', { words: plan ? plan.words : null, stopped: se.engine.sweepStopped || null, last: se.lastBox ? { at: se.lastBox.at, boardsRead: se.lastBox.boardsRead, kept: se.lastBox.kept, added: se.lastBox.added } : null, boards: (se.boards || []).length }),
    hn: sources('hn', { words: plan ? plan.hnWords : null, lastAt: (state.hn || {}).lastAt || null }),
    yc: sources('yc', { lastAt: (state.yc || {}).lastAt || null }),
    companies: plan ? plan.companies.map((c) => (typeof c === 'string' ? c : c.name)) : [],
  };
}
