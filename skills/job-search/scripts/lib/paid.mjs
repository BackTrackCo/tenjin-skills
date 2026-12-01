import fs from 'node:fs';
import path from 'node:path';
import { graph } from './graph.mjs';
import { ensureDir, stateDir } from './paths.mjs';
import { RouterClient, isPaid404, runRound } from './router.mjs';
import { ingest } from './ingest.mjs';
import { loadState, updateState, withLock } from './store.mjs';
import { loadOverlay } from './overlay.mjs';
import { personalIn } from './personal.mjs';
import { hostsOf } from './suppliers/rows.mjs';
import { finishSearch, searchOf, startSearch } from './searchstate.mjs';

// The paid searches of a round, called by catalog tool id through the router. The parent decides which searches run and how many; this
// file only checks each one (an allowed tool, a query with no personal data), runs the allowed ones one after the other under the
// router lock, ingests what comes back, and says for each what happened. A `needs_approval` answer goes back to the parent and is never
// sent again. Nothing here repeats a search by itself.
const DAY = 86400000;
const isStr = (v) => typeof v === 'string' && v.trim() !== '';
const ENTRY_KEYS = ['tool', 'input'];
const INPUT_KEYS = ['query', 'host', 'remote', 'country', 'days'];
const HOST_RE = /^[a-z0-9][a-z0-9.-]*(\/[^\s]*)?$/i;
const foundOf = (obj) => (obj.results || obj.postings || obj.posts || []).length;
export const TOOL_IDS = () => Object.keys(graph().rows.tools);

// Checks the shape and says each fault by name. Returns {faults} or {entries}.
export function validatePaidFile(raw, personal = []) {
  if (!Array.isArray(raw) || !raw.length) return { faults: ['the file is a JSON list: [{"tool": "<id>", "input": {"query": "...", "host": "boards", "remote": true, "country": "us", "days": 7}}]'] };
  const faults = [];
  const entries = [];
  for (const [i, e] of raw.entries()) {
    const at = `[${i}]`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) { faults.push(`${at} must be an object {tool, input}`); continue; }
    for (const k of Object.keys(e)) if (!ENTRY_KEYS.includes(k)) faults.push(`${at}.${k} is not a field of an entry (the fields are ${ENTRY_KEYS.join(', ')})`);
    const t = graph().rows.tools[e.tool];
    if (!t) { faults.push(`${at}.tool must be one of ${TOOL_IDS().join(', ')}`); continue; }
    const f = e.input;
    if (!f || typeof f !== 'object' || Array.isArray(f)) { faults.push(`${at}.input must be an object`); continue; }
    for (const k of Object.keys(f)) if (!INPUT_KEYS.includes(k)) faults.push(`${at}.input.${k} is not a field of the input (the fields are ${INPUT_KEYS.join(', ')})`);
    const query = isStr(f.query) ? f.query.replace(/\s+/g, ' ').trim() : '';
    if (!query) faults.push(`${at}.input.query is the words or the query of the search`);
    else if (query.length > t.maxQuery) faults.push(`${at}.input.query is ${query.length} characters and the most for ${e.tool} is ${t.maxQuery}`);
    else if (personalIn(query, personal)) faults.push(`${at}.input.query holds the person's ${personalIn(query, personal)}: a search names no one`);
    let hosts = [];
    if (f.host !== undefined) {
      const list = Array.isArray(f.host) ? f.host : [f.host];
      if (e.tool !== 'exa-search') faults.push(`${at}.input.host only goes with exa-search`);
      else if (!list.length || !list.every((h) => isStr(h) && (h === 'boards' || HOST_RE.test(h.trim())))) faults.push(`${at}.input.host is one host name, or a list of host names, or "boards" for the three board hosts`);
      else if (hostsOf(list.map((h) => h.trim().toLowerCase())).length > t.maxHosts) faults.push(`${at}.input.host holds more than ${t.maxHosts} hosts`);
      else if (personalIn(list.join(' '), personal)) faults.push(`${at}.input.host holds the person's ${personalIn(list.join(' '), personal)}: a host is a host name`);
      else hosts = [...new Set(list.map((h) => h.trim().toLowerCase()))];
    }
    if (f.remote !== undefined && typeof f.remote !== 'boolean') faults.push(`${at}.input.remote must be true or false`);
    let country = null;
    if (f.country !== undefined) {
      if (e.tool !== 'openwebninja-jsearch') faults.push(`${at}.input.country only goes with openwebninja-jsearch`);
      else if (!/^[a-z]{2}$/i.test(String(f.country))) faults.push(`${at}.input.country is a two-letter country code`);
      else country = String(f.country).toLowerCase();
    }
    if (f.days !== undefined && !(Number.isInteger(f.days) && f.days >= 1)) faults.push(`${at}.input.days is a whole number of days, 1 or more`);
    entries.push({ tool: e.tool, query, hosts, remote: f.remote === true, country, days: f.days || graph().rows.firstSinceDays, daysGiven: Number.isInteger(f.days) });
  }
  return faults.length ? { faults } : { entries };
}

const needOf = (e, now, searchId) => {
  const since = new Date(now - e.days * DAY).toISOString().slice(0, 10);
  const kind = graph().rows.tools[e.tool].kind;
  return { kind, tool: e.tool, text: null, searchId, windowDays: e.days, fields: { query: e.query, hosts: e.hosts, remote: e.remote, country: e.country, days: e.days, since }, query: { role: e.query, place: '', remote: e.remote, since } };
};
// The same search again (the same tool, query and hosts) reads only what is new: its look-back starts at its last good run, one day at least.
const sigOf = (tool, query, hosts = [], remote = false, country = null) => JSON.stringify([tool, String(query).toLowerCase(), [...hosts].sort(), remote === true, country || null]);
function lookBack(state, e, now) {
  if (e.daysGiven) return e.days;
  const want = sigOf(e.tool, e.query, e.hosts, e.remote, e.country);
  const last = searchOf(state).history.filter((h) => h.kind === 'paid' && ['ok', 'empty'].includes(h.status) && sigOf(h.input.tool, h.input.query, [].concat(h.input.host || []), h.input.remote, h.input.country) === want).map((h) => Date.parse(h.at)).sort().pop();
  return last ? Math.max(1, Math.ceil((now - last) / DAY) + 1) : e.days; // from one day before the last good run, so a daily repeat does not send "today"
}
// A held paid search names its search id and its own signature: only a later good run of the same search removes the line.
const heldLine = (id, sig, status, reason) => updateState((s) => { s.held = [...s.held.filter((h) => h.sig !== sig), { reason: 'source_empty', detail: `paid search ${id}: ${status}: ${reason}`, search: id, sig, at: new Date().toISOString() }]; });
const clearHeld = (sig) => updateState((s) => { s.held = s.held.filter((h) => h.sig !== sig); });

// A paid answer is kept the moment it arrives. If the state cannot be written (a lock timeout), the mark goes to a file beside it, and
// the next run ingests it: the raw answer is never lost and never paid for twice.
const sideFile = () => path.join(stateDir(), 'paid-kept.json');
const readSide = () => { try { return JSON.parse(fs.readFileSync(sideFile(), 'utf8')); } catch { return []; } };
const writeSide = (list) => { ensureDir(stateDir()); if (list.length) fs.writeFileSync(sideFile(), JSON.stringify(list), { mode: 0o600 }); else fs.rmSync(sideFile(), { force: true }); };
// Each change of the side file is under the state lock, so two processes never lose a mark of each other.
const sideChange = (fn) => { try { withLock(() => writeSide(fn(readSide()))); } catch { writeSide(fn(readSide())); } };
function keepMark(mark, update) {
  try { update((s) => { (s.routed.pendingIngest ||= []).push(mark); }); } catch { sideChange((l) => [...l, mark]); }
}
const dropMark = (mark) => {
  try { updateState((s) => { s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== mark.at); }); } catch {}
  sideChange((l) => l.filter((x) => x.at !== mark.at));
};

// Finishes the ingest of a paid result that an earlier run kept and never ingested, so it is never paid for twice.
export async function recoverPaid({ profile, fetch, now = Date.now() }) {
  const done = [];
  // into the state first, then out of the side file: a state write that fails loses nothing
  const side = readSide();
  if (side.length) {
    updateState((s) => { const have = new Set((s.routed.pendingIngest ||= []).map((x) => x.at)); for (const m of side) if (!have.has(m.at)) s.routed.pendingIngest.push(m); });
    sideChange((l) => l.filter((x) => !side.some((m) => m.at === x.at)));
  }
  for (const p of (loadState().routed.pendingIngest || []).filter((x) => x.searchId)) {
    try {
      const out = await ingest({ obj: p.ingest, state: loadState(), profile, overlay: loadOverlay(), fetch, now, noClock: true, foundBy: p.searchId, windowDays: p.windowDays });
      updateState((s) => finishSearch(s, p.searchId, { status: 'ok', found: foundOf(p.ingest), new: out.added, posts: out.posts }));
      done.push({ search: p.searchId, status: 'recovered' });
    } catch (e) {
      updateState((s) => finishSearch(s, p.searchId, { status: 'ingest_failed', reason: String(e.message).slice(0, 200) }));
      done.push({ search: p.searchId, status: 'ingest_failed' });
    }
    updateState((s) => { s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== p.at || x.kind !== p.kind); });
  }
  return done;
}

// Runs checked entries. Returns one result for each entry: {index, tool, status, search, found, new, keys, posts, cost, reason}.
// status: ok | empty | needs_approval | not_run (nothing was paid) | held (a payment was sent and the run failed)
// The router lock covers the payments only. The ingest (which probes boards) runs after the lock is released, so a second subagent's
// paid search is not kept waiting for it.
export async function runPaid({ entries: given, profile, fetch, client = new RouterClient(), now = Date.now(), lock, update = updateState }) {
  const entries = given.map((e) => ({ ...e, days: lookBack(loadState(), e, now) }));
  const results = entries.map((e, i) => ({ index: i, tool: e.tool }));
  const sigs = [];
  const needs = entries.map((e, i) => {
    sigs[i] = sigOf(e.tool, e.query, e.hosts, e.remote, e.country);
    const id = updateState((s) => startSearch(s, { kind: 'paid', input: { tool: e.tool, query: e.query, ...(e.hosts.length ? { host: e.hosts } : {}), ...(e.remote ? { remote: true } : {}), ...(e.country ? { country: e.country } : {}), days: e.days }, tool: e.tool, now }));
    results[i].search = id;
    return { ...needOf(e, now, id), index: i };
  });
  const settle = (i, patch) => {
    Object.assign(results[i], patch);
    updateState((s) => finishSearch(s, results[i].search, { status: patch.status, found: patch.found || 0, new: patch.new || 0, ...(patch.posts ? { posts: patch.posts } : {}), paid: patch.paid === true, ...(patch.reason ? { reason: String(patch.reason).slice(0, 200) } : {}) }));
  };
  // One payment at a time. Each answer is ingested right after its own payment and before the next payment of the file, with the router
  // lock released (the lock covers the payment only), so an answer that is not saved to disk (the seller's terms) never waits in memory.
  const paid404 = new Set();
  let stopped = false;
  const markOf = (need, r) => ({ at: new Date().toISOString(), kind: need.kind, searchId: need.searchId, windowDays: need.windowDays, ingest: r.ingest });
  const ingestOne = async (need, r, mark) => {
    const i = need.index;
    const keep = mark !== null; // a supplier whose terms allow immediate use only is never saved: no mark
    const paidNow = !r.empty;
    if (foundOf(r.ingest) === 0) { if (keep) dropMark(mark); clearHeld(sigs[i]); settle(i, { status: 'empty', found: 0, new: 0, paid: paidNow, cost: r.cost || null, keys: [] }); return; }
    let out;
    try {
      out = await ingest({ obj: r.ingest, state: loadState(), profile, overlay: loadOverlay(), fetch, now, noClock: true, foundBy: need.searchId, windowDays: need.windowDays });
    } catch (e) {
      // A paid result is never paid for twice: a result that cannot be ingested is held with its reason.
      heldLine(need.searchId, sigs[i], 'ingest_failed', e.message);
      if (keep) dropMark(mark);
      settle(i, { status: 'held', paid: true, reason: `the result could not be ingested: ${e.message}`, cost: r.cost || null });
      return;
    }
    updateState((s) => { s.routed.lastCost = r.cost || s.routed.lastCost; });
    if (keep) dropMark(mark);
    clearHeld(sigs[i]);
    settle(i, { status: 'ok', found: foundOf(r.ingest), new: out.added, keys: out.keys || [], knownKeys: out.knownKeys || [], posts: out.posts, paid: true, cost: r.cost || null, ...(out.held && out.held.length ? { held: out.held } : {}), ...(out.refused && out.refused.length ? { refused: out.refused } : {}) });
  };
  for (const need of needs) {
    const i = need.index;
    if (stopped) { settle(i, { status: 'not_run', reason: 'an earlier search of this file needs the person\'s approval; not sent' }); continue; }
    if (paid404.has(need.kind)) { settle(i, { status: 'not_run', reason: `${need.kind} already answered 404 in this file; not sent` }); continue; }
    // the mark of a saved answer is kept the moment the answer arrives, before the router process closes
    let mark = null;
    const onResult = async (n, rr) => { if (rr.ok && rr.ingest.fullResultPath !== null) { mark = markOf(n, rr); keepMark(mark, update); } };
    const [r] = await runRound([need], { client, lock, onResult });
    if (r.ok) { await ingestOne(need, r, mark); continue; }
    if (r.needsApproval) { stopped = true; settle(i, { status: 'needs_approval', reason: r.reason }); continue; }
    if (r.prePay || r.unpaid || ['wallet_unavailable', 'tenjin_missing', 'router_busy'].includes(r.status)) { settle(i, { status: 'not_run', reason: `${r.status}: ${r.reason}` }); continue; }
    if (isPaid404(r)) paid404.add(need.kind);
    heldLine(need.searchId, sigs[i], r.status, r.reason);
    settle(i, { status: 'held', paid: true, reason: `${r.status}: ${r.reason}` });
  }
  // an entry that no answer reached (it cannot happen unless the round ended early) is not run
  for (const r of results) if (!r.status) settle(r.index, { status: 'not_run', reason: 'the round ended before this search' });
  return results;
}
