import { graph } from './graph.mjs';
import { RouterClient, runRound } from './router.mjs';
import { ingest } from './ingest.mjs';
import { loadState, updateState } from './store.mjs';
import { loadOverlay } from './overlay.mjs';
import { personalIn } from './personal.mjs';
import { hostsOf } from './suppliers/rows.mjs';
import { finishSearch, startSearch } from './searchstate.mjs';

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
    entries.push({ tool: e.tool, query, hosts, remote: f.remote === true, country, days: f.days || graph().rows.firstSinceDays });
  }
  return faults.length ? { faults } : { entries };
}

const needOf = (e, now, searchId) => {
  const since = new Date(now - e.days * DAY).toISOString().slice(0, 10);
  const kind = graph().rows.tools[e.tool].kind;
  return { kind, tool: e.tool, text: null, searchId, windowDays: e.days, fields: { query: e.query, hosts: e.hosts, remote: e.remote, country: e.country, days: e.days, since }, query: { role: e.query, place: '', remote: e.remote, since } };
};
const heldLine = (kind, status, reason) => updateState((s) => { s.held = [...s.held.filter((h) => !String(h.detail).startsWith(`routed:${kind}:`)), { reason: 'source_empty', detail: `routed:${kind}: ${status}: ${reason}` }]; });

// Finishes the ingest of a paid result that an earlier run kept and never ingested, so it is never paid for twice.
export async function recoverPaid({ profile, fetch, now = Date.now() }) {
  const done = [];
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

// Runs checked entries. Returns one result for each entry: {index, tool, status, search, found, new, posts, cost, reason}.
// status: ok | empty | needs_approval | not_run (nothing was paid) | held (a payment was sent and the run failed)
export async function runPaid({ entries, profile, fetch, client = new RouterClient(), now = Date.now(), lock }) {
  const results = entries.map((e, i) => ({ index: i, tool: e.tool }));
  const needs = entries.map((e, i) => {
    const id = updateState((s) => startSearch(s, { kind: 'paid', input: { tool: e.tool, query: e.query, ...(e.hosts.length ? { host: e.hosts } : {}), ...(e.remote ? { remote: true } : {}), ...(e.country ? { country: e.country } : {}), days: e.days }, tool: e.tool, now }));
    results[i].search = id;
    return { ...needOf(e, now, id), index: i };
  });
  const settle = (i, patch) => {
    Object.assign(results[i], patch);
    updateState((s) => finishSearch(s, results[i].search, { status: patch.status, found: patch.found || 0, new: patch.new || 0, ...(patch.posts ? { posts: patch.posts } : {}), paid: patch.paid === true, ...(patch.reason ? { reason: String(patch.reason).slice(0, 200) } : {}) }));
  };
  const onResult = async (need, r) => {
    const i = need.index;
    if (r.ok) {
      const mark = { at: new Date().toISOString(), kind: need.kind, searchId: need.searchId, windowDays: need.windowDays, ingest: r.ingest };
      const keep = r.ingest.fullResultPath !== null; // a supplier whose terms allow immediate use only is never saved
      if (keep) updateState((s) => { (s.routed.pendingIngest ||= []).push(mark); });
      const paid = !r.empty;
      if (foundOf(r.ingest) === 0) {
        if (keep) updateState((s) => { s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== mark.at); });
        settle(i, { status: 'empty', found: 0, new: 0, paid, cost: r.cost || null });
        return;
      }
      let out;
      try {
        out = await ingest({ obj: r.ingest, state: loadState(), profile, overlay: loadOverlay(), fetch, now, noClock: true, foundBy: need.searchId, windowDays: need.windowDays });
      } catch (e) {
        // A paid result is never paid for twice: a result that cannot be ingested is held with its reason.
        heldLine(need.kind, 'ingest_failed', e.message);
        if (keep) updateState((s) => { s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== mark.at); });
        settle(i, { status: 'held', paid: true, reason: `the result could not be ingested: ${e.message}`, cost: r.cost || null });
        return;
      }
      updateState((s) => { s.routed.lastCost = r.cost || s.routed.lastCost; if (keep) s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== mark.at); });
      settle(i, { status: 'ok', found: foundOf(r.ingest), new: out.added, posts: out.posts, paid: true, cost: r.cost || null, ...(out.held && out.held.length ? { held: out.held } : {}) });
    } else if (r.needsApproval) {
      settle(i, { status: 'needs_approval', reason: r.reason });
    } else if (r.prePay || r.unpaid || ['wallet_unavailable', 'tenjin_missing', 'router_busy'].includes(r.status)) {
      settle(i, { status: 'not_run', reason: `${r.status}: ${r.reason}` });
    } else {
      heldLine(need.kind, r.status, r.reason);
      settle(i, { status: 'held', paid: true, reason: `${r.status}: ${r.reason}` });
    }
  };
  await runRound(needs, { client, onResult, lock });
  // an entry that no answer reached (it cannot happen unless the round ended early) is not run
  for (const r of results) if (!r.status) settle(r.index, { status: 'not_run', reason: 'the round ended before this search' });
  return results;
}
