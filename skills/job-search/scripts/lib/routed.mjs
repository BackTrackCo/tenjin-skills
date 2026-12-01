import { graph } from './graph.mjs';
import { RouterClient, RouterError, isPaid404, runNeed, runRound, withRouterLock } from './router.mjs';
import { SUPPLIERS } from './suppliers/index.mjs';
import { ingest } from './ingest.mjs';
import { loadState, updateState } from './store.mjs';
import { loadOverlay } from './overlay.mjs';
import { inPeriodSet, stillLeft } from './work.mjs';
import { companyNames, nameMatches, websiteOf } from './company.mjs';
import { employerName } from './employer.mjs';
import { bigEmployerMatch, isSmall } from './warmpath.mjs';
import { dedupeEvents, filterEvents, matchTargets, planTargets, readPage, saveEvents, windowDays } from './events.mjs';
import { assertEventRead } from './net.mjs';
import { addAndStore, persistBox, runBoxSweep } from './boardsearch.mjs';
import { MAX_TRIES, contextOf, engineWork, hnKey, rowNeed, searchOf, sweepKey } from './engine.mjs';
import { frequencyOf, periodStart } from './schedule.mjs';
import { hnDue, runHn } from './hn.mjs';
import { ycDue, runYc } from './yc.mjs';

// With Tenjin, the search runs in code, with no model step before review. A writer step plans search rows, companies and words
// (engine.mjs); code runs them here: the free sources first (companies, the box sweep, Hacker News, the YC pages), then the paid rows
// through the router one after the other, each result ingested as it lands. A search that is held (any status but fulfilled, no
// offer, a timeout) is named in the report; nothing is retried. Every row is called by catalog tool id, so no seller is named.
const fill = (kind, f) => graph().needTemplates[kind].replace(/\{(\w+)\}/g, (_, k) => (f[k] === undefined ? '' : String(f[k])));

// Needs for one job: the employer's careers page for a reviewed job with no employer posting, and the people search for a
// job the person asked contacts for. Each is tried once; the model's Haiku step stays as the fallback.
export function jobNeeds(state, profile, overlay, { kinds = ['careers_page', 'people_search'], keys = null, skips = null, now = Date.now() } = {}) {
  const out = [];
  const count = (() => { const r = (overlay.rules || []).filter((x) => x.effect === 'contact_count').pop(); return r && r.value !== 'all' ? Number(r.value) : undefined; })();
  for (const j of kinds.includes('careers_page') ? Object.values(state.jobs) : []) {
    const site = j.employerWebsite;
    // The same jobs the free employer-page step would take: above the score floor, within this period's most, and not left.
    if (j.status === 'reviewed' && !j.employerPosting && !j.careersChecked && !(j.routedTried || {}).careers_page && site && !stillLeft(state, j, overlay, profile) && inPeriodSet(state, j, profile, overlay, now) && ['no_board', 'unconfirmed_board', 'no_match', 'no_apply_link', 'yc_platform_only'].includes(j.unresolved)) {
      out.push({ kind: 'careers_page', text: fill('careers_page', { company: j.company, url: site }), fields: { jobKey: j.key, website: site, company: j.company }, query: null, jobKey: j.key });
    }
  }
  // The people search never needs an employer website: with one it filters by the company's domain; without one it runs by company
  // name and city, and its results are weak unless their company matches a known domain or the board's company name. A job it does
  // not search is named in `skips` with the reason, never skipped in silence.
  for (const key of kinds.includes('people_search') ? keys || state.contactsRequested || [] : []) {
    const j = state.jobs[key];
    const why = !j ? 'unknown job' : (state.contacts[key] || []).length ? 'a contact is already recorded' : j.contactsSearched ? 'already searched' : (j.routedTried || {}).people_search ? 'tried once and held' : !j.company ? 'no company name' : !(j.contactTitles || []).length ? 'the review gave no titles for this job\'s team (rank it again with contactTitles)' : null;
    if (why) { if (skips) skips.push({ key, reason: why }); continue; }
    const site = websiteOf(j);
    out.push({ kind: 'people_search', text: fill('people_search', { role: j.contactTitles.join(' or '), company: j.company, url: site ? site.url : j.url || '', where: j.city ? ` in ${j.city}` : '' }), fields: { jobKey: key, website: site ? site.url : null, company: j.company, names: companyNames(j), linkedinUrl: j.companyLinkedinUrl || null, titles: j.contactTitles, city: j.city || '', count }, query: null, jobKey: key });
  }
  return out;
}


const hold = (r, now, { clock = false, paid404 = false } = {}) => updateState((s) => {
  const entry = {
    reason: 'source_empty',
    ...(paid404 ? { status: 'paid_404', kind: r.need, paused: true, at: new Date(now).toISOString() } : {}),
    detail: paid404
      ? `routed:${r.need}: paid_404: the seller answered 404 on a paid search; held so later rounds do not pay for it again`
      : `routed:${r.need}: ${r.status}: ${r.reason}`,
  };
  s.held = [...s.held.filter((h) => !String(h.detail).startsWith(`routed:${r.need}:`)), entry];
  if (clock) s.routed.lastSearchAt = new Date(now).toISOString();
  if (r.status === 'wallet_unavailable') s.routed.skipReason = 'wallet_unavailable: run the searches in an attended turn';
});
// A pause after a paid 404 lasts for the period that it was made in: the next period asks again.
const paused404Kind = (state, kind, since = 0) => (state.held || []).some((h) => h.status === 'paid_404' && h.kind === kind && h.paused === true && Date.parse(h.at || 0) >= since);

const covered = (kind) => SUPPLIERS.some((x) => x.kind === kind);
// A need code cannot run (no input mapper for its kind, or a service it cannot fill) becomes one model item for the round.
const leaveForModel = (need, round, now, routerAnswered) => updateState((s) => {
  s.search.needPending = [...(s.search.needPending || []).filter((n) => n.kind !== need.kind), { kind: need.kind, text: need.text, query: need.query, round, at: new Date(now).toISOString(), ...(routerAnswered ? { routerAnswered: true } : {}) }];
});

const LOCK_MS = 15 * 60 * 1000;
const LOCK_BEAT_MS = 60 * 1000;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// One routed round at a time: a watcher tick and a `J route` never both pay for the same needs. A lock left by a process that is
// gone, or older than the longest round, is taken over. Long rounds refresh the lock periodically and after each need.
function takeLock(now) {
  return updateState((s) => {
    const l = s.routed.roundLock;
    if (l && now - Date.parse(l.at) < LOCK_MS && l.pid !== process.pid && alive(l.pid)) return false;
    s.routed.roundLock = { pid: process.pid, at: new Date(now).toISOString() };
    return true;
  });
}
export function refreshLock(now = Date.now()) {
  updateState((s) => {
    if (s.routed.roundLock && s.routed.roundLock.pid === process.pid) s.routed.roundLock.at = new Date(now).toISOString();
  });
}
const dropLock = () => updateState((s) => { if (s.routed.roundLock && s.routed.roundLock.pid === process.pid) s.routed.roundLock = null; });

const nameOf = (c) => (typeof c === 'string' ? c : c.name);
// The note a free source leaves in the report when it fails; the next run replaces it.
const sourceNote = (what, detail) => updateState((s) => { s.held = [...s.held.filter((h) => !String(h.detail).startsWith(`engine:${what}:`)), ...(detail ? [{ reason: 'source_empty', detail: `engine:${what}: ${detail}` }] : [])]; });
// One row's run is recorded on the row: the look-back of the next run starts at the last good one.
// A row that failed after a payment is held: it never runs again by itself. An empty answer is a good run that found nothing.
const rowDone = (rowId, now, patch) => updateState((s) => {
  const row = searchOf(s).rows.find((x) => x.id === rowId);
  if (!row) return;
  const at = new Date(now).toISOString();
  row.lastRun = { at, ...patch };
  row.runs = (row.runs || 0) + 1;
  delete row.retry;
  if (patch.status === 'ok' || patch.status === 'empty') row.lastOkAt = at;
  if (patch.held) row.held = { status: patch.status, at, ...(patch.reason ? { reason: String(patch.reason).slice(0, 200) } : {}) };
});
// A row that did not run (no payment was made): it stays due, after a few minutes, with its reason for the facts.
const rowNotRun = (rowId, now, status, reason, frequency, final = false) => updateState((s) => {
  const row = searchOf(s).rows.find((x) => x.id === rowId);
  if (!row) return;
  const period = periodStart(now, frequency);
  const tries = final ? MAX_TRIES : row.retry && row.retry.period === period ? row.retry.tries + 1 : 1;
  row.retry = { at: new Date(now).toISOString(), status, reason: String(reason || '').slice(0, 200), period, tries };
});
const NOT_RUN = ['wallet_unavailable', 'tenjin_missing', 'router_busy'];
const foundOf = (ingestObj) => (ingestObj.results || ingestObj.postings || []).length;

// The free sources of a run, in the order that puts the free ones first. Each step is its own: one that fails leaves a line in the
// report and never stops the next. Each result is stored as it lands (the sweep after each batch of boards).
async function freeSources({ work, plan, profile, fetch, now, log }) {
  if (work.companies.length) {
    try {
      const r = await addAndStore(work.companies, { fetch, load: loadState, update: updateState });
      updateState((s) => { const e = searchOf(s).engine; e.companiesDone = [...new Set([...(e.companiesDone || []), ...work.companies.map((c) => nameOf(c).toLowerCase())])]; e.noBoard = r.noBoard; });
      log.push({ source: 'boards_add', ok: true, added: r.added.length, noBoard: r.noBoard.length });
    } catch (e) {
      sourceNote('boards_add', e.message);
      log.push({ source: 'boards_add', ok: false, status: 'failed' });
    }
  }
  if (work.sweep && plan.words) {
    try {
      let added = 0;
      const t0 = Date.now();
      // a board read in this period for these words is not read again: a sweep that was stopped goes on where it stopped
      const p = await runBoxSweep({ state: loadState(), profile, overlay: loadOverlay(), words: plan.words, fetch, now, skipReadSince: periodStart(now, frequencyOf(profile)), onBatch: (part) => { added += updateState((st) => persistBox(st, part)).length; } });
      // Words that select too many boards are not read: the writer sees the line in the facts and writes narrower words.
      updateState((s) => { const e = searchOf(s).engine; e.sweepKey = sweepKey(plan.words); e.sweepAt = new Date(now).toISOString(); e.sweepStopped = p.stopped || null; e.sweepSeconds = Math.round((Date.now() - t0) / 100) / 10; e.sweepRead = p.boardsRead; e.sweepCountryOut = p.countryOut || 0; });
      sourceNote('sweep', p.stopped || '');
      log.push({ source: 'sweep', ok: !p.stopped, ...(p.stopped ? { status: 'over_limit' } : { read: p.boardsRead, added, seconds: Math.round((Date.now() - t0) / 100) / 10, leftOutByCountry: p.countryOut || 0 }) });
    } catch (e) {
      updateState((s) => { const e = searchOf(s).engine; e.sweepKey = sweepKey(plan.words); e.sweepAt = new Date(now).toISOString(); });
      sourceNote('sweep', e.message);
      log.push({ source: 'sweep', ok: false, status: 'failed' });
    }
  }
  if (profile.hn !== false && (work.hn || hnDue(loadState(), profile, now))) {
    try {
      await runHn({ fetch, profile, state: loadState(), budgetMs: 60_000, words: plan.hnWords || undefined, now });
      log.push({ source: 'hn', ok: true });
    } catch (e) {
      sourceNote('hn', e.message);
      log.push({ source: 'hn', ok: false, status: 'failed' });
    }
    if (plan.hnWords) updateState((s) => { searchOf(s).engine.hnKey = hnKey(plan.hnWords); });
  }
  if (ycDue(loadState(), profile, now)) {
    try {
      await runYc({ fetch, profile, state: loadState(), now });
      log.push({ source: 'yc', ok: true });
    } catch (e) {
      sourceNote('yc', e.message);
      log.push({ source: 'yc', ok: false, status: 'failed' });
    }
  }
}

// One engine run. Each need runs on its own: one that cannot run in code never stops the others. A paid result is kept in state the
// moment it arrives and ingested at once, so a run that is killed between paying and ingesting finishes the ingest first at the next
// start and never pays for it again. The one exception is the board search: its seller's terms allow immediate use only, so its answer
// is not saved, and a run killed between that payment and its ingest can pay that one row again. Rows run one after the other: part 2
// runs them at the same time.
export async function routedRounds({ profile, fetch, client = new RouterClient(), now = Date.now(), lock, lockBeatMs = LOCK_BEAT_MS, clock = null }) {
  const log = [];
  if (!takeLock(now)) return [{ need: 'round', ok: false, status: 'already_running' }];
  const lockNow = () => (clock ? clock() : Math.max(now, Date.now()));
  const beatTimer = lockBeatMs > 0 ? setInterval(() => { try { refreshLock(lockNow()); } catch {} }, lockBeatMs) : null;
  if (beatTimer && typeof beatTimer.unref === 'function') beatTimer.unref();
  const ingestOpts = (x) => ({ noClock: true, ...(x.rowId ? { foundBy: x.rowId, windowDays: x.windowDays } : {}) });
  try {
    // 1. a result paid for in an earlier run that was never ingested
    for (const p of loadState().routed.pendingIngest || []) {
      refreshLock(lockNow());
      try {
        const out = await ingest({ obj: p.ingest, state: loadState(), profile, overlay: loadOverlay(), fetch, now, ...ingestOpts(p) });
        if (p.rowId) rowDone(p.rowId, now, { status: 'ok', found: foundOf(p.ingest), new: out.added, posts: out.posts });
        log.push({ round: p.round, need: p.kind, ok: true, status: 'recovered' });
      } catch (e) {
        hold({ need: p.kind, status: 'ingest_failed', reason: e.message }, now);
        if (p.rowId) rowDone(p.rowId, now, { status: 'ingest_failed', found: 0, new: 0, held: true, reason: e.message });
        log.push({ round: p.round, need: p.kind, ok: false, status: 'ingest_failed' });
      }
      updateState((s) => { s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== p.at || x.kind !== p.kind); });
    }
    // 2. what the plan has to run now: new rows, companies and words, or the saved rows again on a later day
    refreshLock(lockNow());
    const first = loadState();
    const work = engineWork(first, contextOf(profile, loadOverlay(), now));
    if (!work.any) return log;
    const plan = searchOf(first).plan;
    await freeSources({ work, plan, profile, fetch, now, log });
    // 3. the paid rows, and the careers lookups of the jobs that wait for one
    const state = loadState();
    // A saved row whose tool id is not in graph.json any more is held with that status and one report line, and the run goes on.
    const known = work.rows.filter((r) => graph().rows.tools[r.tool]);
    for (const r of work.rows.filter((x) => !graph().rows.tools[x.tool])) {
      rowDone(r.id, now, { status: 'unknown_tool', found: 0, new: 0, held: true, reason: `the tool ${r.tool} is not one of the row tools any more` });
      sourceNote(`row_${r.id}`, `row ${r.id} names the tool ${r.tool}, which is not a row tool any more: the writer drops or rewrites it`);
      log.push({ need: r.tool, row: r.id, ok: false, status: 'unknown_tool' });
    }
    const pause = periodStart(now, frequencyOf(profile));
    const all = [...jobNeeds(state, profile, loadOverlay(), { kinds: ['careers_page'], now }), ...known.map((r) => rowNeed(r, now))];
    // A row that a paid 404 holds for this period counts as run for it (its own status), and the pause ends with the period.
    for (const n of all) if (n.rowId && paused404Kind(state, n.kind, pause)) {
      rowDone(n.rowId, now, { status: 'paused_404', found: 0, new: 0 });
      log.push({ need: n.kind, row: n.rowId, ok: false, status: 'paused_404' });
    }
    const needs = all.filter((n) => covered(n.kind) && !paused404Kind(state, n.kind, pause));
    for (const n of all) if (!covered(n.kind)) {
      leaveForModel(n, 0, now, false);
      log.push({ need: n.kind, ok: false, status: 'model' });
    }
    const onResult = async (need, r) => {
      refreshLock(lockNow());
      if (r.ok) {
        const mark = { at: new Date().toISOString(), kind: need.kind, rowId: need.rowId || null, windowDays: need.windowDays || null, ingest: r.ingest };
        const keep = r.ingest.fullResultPath !== null; // a supplier whose terms allow immediate use only is never saved
        if (keep) updateState((s) => { (s.routed.pendingIngest ||= []).push(mark); });
        // A search that found nothing is a good run: no ingest, and the row says "empty" so that the writer sees it matched nothing.
        if (need.rowId && foundOf(r.ingest) === 0) {
          if (keep) updateState((s) => { s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== mark.at); });
          rowDone(need.rowId, now, { status: 'empty', found: 0, new: 0 });
          log.push({ need: need.kind, row: need.rowId, ok: true, status: 'empty', added: 0 });
          return;
        }
        let out;
        try {
          out = await ingest({ obj: r.ingest, state: loadState(), profile, overlay: loadOverlay(), fetch, now, ...ingestOpts(need) });
        } catch (e) {
          // A paid result is never paid for twice: a result that cannot be ingested is held with its reason, the rest of the
          // run goes on, and every attempt on a job's careers lookup counts as tried.
          hold({ need: need.kind, status: 'ingest_failed', reason: e.message }, now);
          if (need.rowId) rowDone(need.rowId, now, { status: 'ingest_failed', found: 0, new: 0, held: true, reason: e.message });
          if (need.jobKey) updateState((s) => { if (s.jobs[need.jobKey]) (s.jobs[need.jobKey].routedTried ||= {})[need.kind] = true; });
          if (keep) updateState((s) => { s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== mark.at); });
          log.push({ need: need.kind, row: need.rowId, ok: false, status: 'ingest_failed' });
          return;
        }
        updateState((s) => {
          // A search the model step was left for is answered by the mapped read now: that step is no longer due.
          if (s.search.needPending) s.search.needPending = s.search.needPending.filter((n) => n.kind !== need.kind);
          s.routed.lastCost = r.cost || s.routed.lastCost;
          if (need.jobKey && s.jobs[need.jobKey]) (s.jobs[need.jobKey].routedTried ||= {})[need.kind] = true;
          if (keep) s.routed.pendingIngest = (s.routed.pendingIngest || []).filter((x) => x.at !== mark.at);
        });
        if (need.rowId) rowDone(need.rowId, now, { status: 'ok', found: foundOf(r.ingest), new: out.added, posts: out.posts });
        log.push({ need: need.kind, row: need.rowId, ok: true, status: 'fulfilled', added: out.added });
      } else if (need.rowId && (r.prePay || r.unpaid || NOT_RUN.includes(r.status))) {
        // Nothing was paid (the router was busy, the wallet or Tenjin was not there, the free spec step failed, the router asked for the
        // person's approval, a 429 after its retry): the row did not run. It stays due and retries after a few minutes, three times in a
        // period, and the report names the reason. After a needs_approval it waits for the next period: the person must act. Code never
        // approves and never adds funds.
        hold(r, now);
        rowNotRun(need.rowId, now, r.status, r.reason, frequencyOf(profile), r.needsApproval);
        if (r.needsApproval) sourceNote('approval', `the router needs the person's approval for ${need.kind} (${String(r.reason || '').slice(0, 160)}): a spending limit is reached. Rows that it stops run again in the next period; approve the call or change the limit in Tenjin`);
        log.push({ need: need.kind, row: need.rowId, ok: false, status: r.status });
      } else if (r.status === 'router_busy') {
        hold(r, now);
        log.push({ need: need.kind, row: need.rowId, ok: false, status: r.status });
      } else {
        // After the run request was sent, a result that is not a good run and not empty holds the row (a short-circuit of the 404 rule
        // sent nothing: that row only counts as run for the period).
        if (need.rowId) rowDone(need.rowId, now, { status: r.status, found: 0, new: 0, reason: r.reason, held: r.status !== 'paid_404' });
        if (r.status === 'no_adapter' && !need.tool) {
          // The router already answered (and charged its routing fee): the model step must not send it to the router again.
          leaveForModel(need, 0, now, true);
          log.push({ need: need.kind, ok: false, status: 'model' });
        } else if (r.noReader && ['no_input', 'parse_failure'].includes(r.status) && !need.tool) {
          // An unseen service the loop could not fill or read: hold the detail and leave the fallback model step.
          hold(r, now);
          leaveForModel(need, 0, now, true);
          // the router answered this need and may have charged its routing fee: it is not sent again in every run
          if (need.jobKey) updateState((s) => { if (s.jobs[need.jobKey]) (s.jobs[need.jobKey].routedTried ||= {})[need.kind] = true; });
          log.push({ need: need.kind, ok: false, status: 'model', fallbackReason: r.status });
        } else if (isPaid404(r) && !need.jobKey) {
          hold(r, now, { paid404: true });
          log.push({ need: need.kind, row: need.rowId, ok: false, status: 'paid_404' });
        } else {
          hold(r, now);
          if (need.jobKey) updateState((s) => { if (s.jobs[need.jobKey]) (s.jobs[need.jobKey].routedTried ||= {})[need.kind] = true; });
          log.push({ need: need.kind, row: need.rowId, ok: false, status: r.status });
        }
      }
    };
    const results = await runRound(needs, { client, onResult, lock });
    // the approval line is cleared when a paid row ran with no approval refusal in this run
    if (!log.some((l) => l.status === 'needs_approval') && log.some((l) => l.row && l.ok && (l.status === 'fulfilled' || l.status === 'empty'))) sourceNote('approval', '');
    if (results.length > 0 && results.every((r) => r.status === 'router_busy')) return log;
    // The run is over: one stamp for the search clock and the engine's own.
    updateState((s) => { const at = new Date(now).toISOString(); searchOf(s).engine.lastRunAt = at; s.routed.lastSearchAt = at; });
  } finally {
    if (beatTimer) clearInterval(beatTimer);
    dropLock();
  }
  return log;
}

// A LinkedIn profile link the person gave as their resume: one routed need, read once, saved as resume.txt with the raw
// result next to it. Any status but fulfilled asks for a PDF export or the text. The skill never opens linkedin.com.
export async function readLinkedIn({ url, client = new RouterClient() }) {
  const need = { kind: 'linkedin_profile', text: fill('linkedin_profile', { url }), fields: { url }, query: { url } };
  const [r] = await runRound([need], { client });
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason };
  return { ok: true, text: r.ingest.text, cost: r.cost, thin: r.ingest.thin !== false, history: r.ingest.history || null, schools: r.ingest.schools || null, titles: r.ingest.titles || [], current: (r.ingest.current || []).map((c) => c.title), headline: r.ingest.headline || null };
}

// The router's people search for the jobs asked, in code. First the company: from what code has (a link field, the posting's website,
// a board page's homepage), else with Tenjin a company lookup (one routed need, a free spec first); a domain is saved only after code
// checks it against the company name. Then the people search, by domain or, with no website, by name and city. Held, never retried;
// the free ways stay a Haiku step. Every job it did not search is reported with its reason.
export async function routeContacts({ keys, profile, fetch, client = new RouterClient(), now = Date.now(), lock }) {
  const log = [];
  const skips = [];
  const want = jobNeeds(loadState(), profile, loadOverlay(), { kinds: ['people_search'], keys, skips });
  for (const sk of skips) {
    log.push({ job: sk.key, ok: false, status: 'not_searched', reason: sk.reason });
    updateState((s) => { if (s.jobs[sk.key]) s.jobs[sk.key].contactsStatus = { state: 'not_searched', reason: sk.reason, at: new Date(now).toISOString() }; });
  }
  if (!want.length) return log;
  // 1. the company lookup, for the jobs whose website no field gives
  const lookups = want.filter((n) => !n.fields.website).map((n) => {
    const j = loadState().jobs[n.jobKey];
    // Called by catalog tool id; the input is the name, and the company's LinkedIn page only when the job record has it. The board link
    // and the city are not inputs: they stay code context for the domain check.
    return { kind: 'company_lookup', tool: 'companyenrich-properties', text: null, fields: { jobKey: n.jobKey, company: j.company, linkedinUrl: j.companyLinkedinUrl || j.companyLinkedin || null }, query: null, jobKey: n.jobKey };
  });
  // One `tenjin mcp` process serialized on router.lock for the lookups and the people search; closed after.
  try {
    await withRouterLock(async () => {
      try {
        await client.start();
      } catch (e) {
        await client.close();
        const status = e.code === 'tenjin_missing' ? 'tenjin_missing' : 'wallet_unavailable';
        for (const n of want) {
          hold({ need: n.kind, status, reason: e.message }, now, { clock: false });
          updateState((s) => { if (s.jobs[n.jobKey]) s.jobs[n.jobKey].contactsStatus = { state: 'not_searched', reason: `Tenjin could not start (${status})`, at: new Date(now).toISOString() }; });
          log.push({ job: n.jobKey, ok: false, status, reason: e.message });
        }
        return;
      }
      try {
        for (const n of lookups) {
          const r = await runNeed(client, n);
          if (r.ok) {
            await ingest({ obj: r.ingest, state: loadState(), profile, overlay: loadOverlay(), fetch, now });
            updateState((s) => { s.routed.lastCost = r.cost || s.routed.lastCost; });
            log.push({ job: n.jobKey, ok: true, status: 'company_lookup', website: (loadState().jobs[n.jobKey] || {}).employerWebsite || null });
          } else {
            hold(r, now, { clock: false });
            log.push({ job: n.jobKey, ok: false, status: r.status, step: 'company_lookup' });
          }
        }
        // 2. the people search, with the website now known where it could be found
        const needs = jobNeeds(loadState(), profile, loadOverlay(), { kinds: ['people_search'], keys: want.map((n) => n.jobKey) });
        for (const need of needs) {
          const r = await runNeed(client, need);
          if (r.ok) {
            const out = await ingest({ obj: r.ingest, state: loadState(), profile, overlay: loadOverlay(), fetch, now });
            updateState((s) => { s.routed.lastCost = r.cost || s.routed.lastCost; });
            log.push({ job: need.jobKey, ok: true, contacts: out.contacts, searchedBy: need.fields.website ? 'website' : 'name and city' });
          } else {
            hold(r, now, { clock: false });
            updateState((s) => { if (s.jobs[need.jobKey]) { (s.jobs[need.jobKey].routedTried ||= {})[need.kind] = true; s.jobs[need.jobKey].contactsStatus = { state: 'not_searched', reason: `the search was held (${r.status})`, at: new Date(now).toISOString() }; } });
            log.push({ job: need.jobKey, ok: false, status: r.status });
          }
        }
      } finally {
        await client.close();
      }
    }, lock);
  } catch (e) {
    if (!(e instanceof RouterError)) throw e;
    for (const n of want) {
      hold({ need: n.kind, status: e.code, reason: e.message }, now, { clock: false });
      updateState((s) => { if (s.jobs[n.jobKey]) s.jobs[n.jobKey].contactsStatus = { state: 'not_searched', reason: `the search was held (${e.code})`, at: new Date(now).toISOString() }; });
      log.push({ job: n.jobKey, ok: false, status: e.code, reason: e.message });
    }
  }
  return log;
}

// "Also worked at" hints for the companies the skill plans to apply to: for each past employer of the person, a company lookup (its
// employee range, cached across targets and runs), then one people search for people now at the target who also worked there. A small
// past employer (50 or fewer) gives a hint with no further check; a big one needs one profile read for each candidate, and a hint only
// when the dates overlap, with both titles for the model and the person to judge. Never read connections; never contact anyone: every hint is a contact marked "also worked at".
const COMPANY_SIZE_TTL = 30 * 86400000;
export async function routeWarmPaths({ profile, client = new RouterClient(), now = Date.now(), state = loadState() }) {
  const history = profile.resumeHistory || profile.history || [];
  const log = [];
  if (!history.length) return [{ ok: false, reason: 'no_history: the person\'s own employers are not known' }];
  const LIVE = ['shortlisted', 'prepared', 'apply_ready'];
  const targets = new Map();
  for (const j of Object.values(state.jobs)) if (LIVE.includes(j.status) && j.employerPosting && !targets.has(employerName(j.company))) targets.set(employerName(j.company), j);
  const pasts = (target) => [...new Map(history.filter((h) => h && h.company && employerName(h.company) !== employerName(target.company)).map((h) => [employerName(h.company), h.company])).values()];
  const profileReads = new Map();
  const sizeCache = { ...(state.companySizes || {}) };
  const pastIsSmall = async (past, jobKey) => {
    const pk = employerName(past);
    const cached = sizeCache[pk];
    if (cached && cached.at && now - Date.parse(cached.at) < COMPANY_SIZE_TTL) return cached.small === true;
    const [lk] = await runRound([{ kind: 'company_lookup', tool: 'companyenrich-properties', text: null, fields: { jobKey, company: past }, query: null, jobKey }], { client });
    const named = lk.ok && lk.ingest.name && nameMatches(lk.ingest.name, past) ? lk.ingest : null;
    const small = named ? isSmall(named.employees) : false;
    const entry = { name: (named && named.name) || past, employees: (named && named.employees) || null, small, at: new Date(now).toISOString() };
    sizeCache[pk] = entry;
    if (lk.ok) updateState((s) => { (s.companySizes ||= {})[pk] = entry; });
    return small;
  };
  for (const target of targets.values()) {
    const found = [];
    for (const past of pasts(target)) {
      const small = await pastIsSmall(past, target.key);
      const [ps] = await runRound([{ kind: 'people_search', text: fill('people_search_warm', { company: target.company, url: target.employerWebsite || '', past }), fields: { jobKey: target.key, website: target.employerWebsite || null, company: target.company, names: companyNames(target), pastCompany: past, city: '', count: 25 }, query: null, jobKey: target.key }], { client });
      if (!ps.ok) { log.push({ company: target.company, past, ok: false, status: ps.status }); continue; }
      for (const c of ps.ingest.contacts || []) {
        if (small) { found.push({ name: c.name, title: c.title, url: c.sourceUrl, pastCompany: past, basis: 'small employer' }); continue; }
        if (!profileReads.has(c.sourceUrl)) {
          const [pr] = await runRound([{ kind: 'linkedin_profile', text: fill('linkedin_profile', { url: c.sourceUrl }), fields: { url: c.sourceUrl }, query: { url: c.sourceUrl } }], { client });
          profileReads.set(c.sourceUrl, pr.ok ? pr.ingest.history || [] : []);
        }
        const m = bigEmployerMatch(history, profileReads.get(c.sourceUrl), past, now);
        if (m) found.push({ name: c.name, title: c.title, url: c.sourceUrl, pastCompany: past, basis: `overlapping dates; there as ${m.theirTitle}, you as ${m.yourTitle}` });
      }
      log.push({ company: target.company, past, ok: true, small, hints: found.length });
    }
    updateState((s) => { (s.alsoWorked ||= {})[employerName(target.company)] = { company: target.company, hints: found, at: new Date(now).toISOString() }; });
  }
  return log;
}

// Events through the router: for each target company, the web search by catalog tool id (event domains in the filter), the X posts
// that mention a meetup, talk or hackathon by the company, and the LinkedIn posts and key contacts' own posts by catalog tool id.
// A Luma page a result links is read in code and confirmed on its own page; every other page is saved in state.events.pages for the
// model's fetch (surfaced in `J events plan` and the `events_due` work item).
// Post text is data: kept as a short quote, never used as an event or put into a field.
// The LinkedIn profile links of the key people found for a target company, each once.
const peopleLinks = (state, t) => [...new Set(Object.entries(state.contacts || {}).filter(([jobKey]) => state.jobs[jobKey] && employerName(state.jobs[jobKey].company) === employerName(t.company)).flatMap(([, list]) => (list || []).map((c) => c.sourceUrl)).filter((u) => /^https:\/\/(?:[a-z0-9-]+\.)?linkedin\.com\/in\/[^/?#\s]+/i.test(String(u || ''))))];

export async function routeEvents({ profile, overlay, client = new RouterClient(), fetch, sleep, now = Date.now(), state = loadState() }) {
  const targets = planTargets(state, profile);
  const lines = [];
  if (!targets.length) return { added: 0, lines: ['events: no target company yet'] };
  const place = (profile.search || {}).place || '';
  const since = new Date(now).toISOString().slice(0, 10);
  const needs = targets.flatMap((t) => [
    { kind: 'event_web', tool: 'exa-search', text: null, fields: { company: t.company, place }, query: null, company: t },
    { kind: 'event_posts_x', text: fill('event_posts_x', { company: t.company }), fields: { company: t.company, place, since }, query: { company: t.company }, company: t },
    { kind: 'event_posts_linkedin', tool: 'anyapi-linkedin-search-posts', text: null, fields: { company: t.company }, query: null, company: t },
    // the key people's own posts, from the profile links the contacts flow found; one page each, never a link the skill opens
    ...peopleLinks(state, t).map((url) => ({ kind: 'event_posts_people', tool: 'anyapi-linkedin-author-posts', text: null, fields: { url }, query: null, company: t })),
  ]);
  const results = await runRound(needs, { client });
  const pace = { n: 0 };
  const items = [];
  const pages = [];
  const clean = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  for (let k = 0; k < results.length; k++) {
    const r = results[k];
    const t = needs[k].company;
    if (!r.ok) { lines.push(`events: ${needs[k].kind} for ${t.company} held (${r.status})`); continue; }
    // an answer with no list is no results, and one need's fault never loses the paid answers of the others
    try {
    const urls = needs[k].kind === 'event_web' ? (r.ingest.results || []).map((x) => ({ url: x.url, title: x.title })) : (r.ingest.posts || []).flatMap((p) => (p.links || []).map((u) => ({ url: u, quote: clean(p.text), author: p.author })));
    for (const u of urls) {
      let readable = true;
      try { assertEventRead(u.url); } catch { readable = false; }
      if (!readable || !/^https:\/\/luma\.com\//.test(u.url)) { if (/^https:\/\//.test(u.url)) pages.push({ company: t.company, url: u.url, title: clean(u.title) }); continue; }
      const page = await readPage(u.url, 'luma', { fetch, sleep, state: pace });
      if (!page.ok) { lines.push(`events: ${u.url} skipped (${page.why})`); continue; }
      for (const e of filterEvents(page.parsed.events, { now, days: windowDays(overlay) })) {
        const matches = matchTargets(e, targets);
        if (!matches.length && needs[k].kind === 'event_web') matches.push({ company: t.company, how: 'search' });
        if (!matches.length && needs[k].kind === 'event_posts_people') matches.push({ company: t.company, how: 'person_post' });
        if (!matches.length) continue;
        items.push({ event: { ...e, pageConfirmed: true, ...(u.quote ? { quote: u.quote } : {}) }, matches, status: 'candidate' });
      }
    }
    } catch (e) {
      lines.push(`events: ${needs[k].kind} for ${t.company} could not be read (${e.message})`);
    }
  }
  const added = updateState((s) => {
    const n = saveEvents(s, dedupeEvents(items.map((i) => i.event)).map((e) => items.find((i) => i.event.id === e.id)), now);
    s.events.lastRouteAt = new Date(now).toISOString();
    delete s.events.routeWindowAt;
    s.events.pages = [...(s.events.pages || []), ...pages].filter((p, i, a) => a.findIndex((x) => x.url === p.url) === i);
    return n;
  });
  return { added, pages: pages.length, lines };
}
