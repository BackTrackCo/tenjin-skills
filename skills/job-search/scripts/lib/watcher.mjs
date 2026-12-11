import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ALIVE_MS, TICK_MS, beat, claimLease, heartbeat, leaseFresh, releaseLease } from './lease.mjs';
import { SKILL_DIR, codeHash, readJson, stateDir } from './paths.mjs';
import { compactState, loadState, stateFile, updateState } from './store.mjs';
import { pruneResults } from './router.mjs';
import { loadOverlay } from './overlay.mjs';
import { persist, runSweep, sweepDue } from './sweep.mjs';
import { claimActive, settleClaims, unclaimedDue, waitingSet, workList } from './work.mjs';
import { frequencyOf } from './schedule.mjs';
import { routedRounds } from './routed.mjs';
import { prepareInCode } from './prepare.mjs';
import { resolveBoardPosts } from './ingest.mjs';
import { logWake } from './runlog.mjs';
import { unattendedBatchOpen } from './work.mjs';
import { notesText, notesUnseen } from './notes.mjs';
import { stampChanged, upkeep } from './upkeep.mjs';
import { hnDue, runHn } from './hn.mjs';
import { ycDue, runYc } from './yc.mjs';

const DAY = 86400000;

export const readProfile = () => readJson(path.join(stateDir(), 'profile.json'), {});

// The hash of the code the watcher runs (lib/paths.mjs), one function for the watcher's restart and for upkeep's update stamp.
export const watcherCodeHash = codeHash;

// One tick: heartbeat, sweep when due, compaction, then say something only if work is due.
// Returns the lines to print. A quiet tick returns none.
export async function tick(ctx) {
  const { holder, now = Date.now(), fetchImpl, firstTick = false, seen = { sig: null }, startHash } = ctx;
  void ctx.routerClient;
  const lines = [];
  if (!heartbeat(holder, now)) return { lines: ['lease lost: run /job-search again to re-arm'], stop: true };
  if (startHash && startHash !== watcherCodeHash()) return { lines: [`restart: the watcher code changed, start J watch again`], stop: true };
  const profile = readProfile();
  const state = loadState();
  if ((profile.watch || []).length && sweepDue(state, now, { hour: profile.sweepHour, firstTick, frequency: frequencyOf(profile) })) {
    const payload = await runSweep({ state, profile, overlay: loadOverlay(), fetch: fetchImpl, now });
    persist(payload);
  }
  let hnPending = false;
  if (fetchImpl && hnDue(loadState(), profile, now)) {
    try {
      const r = await runHn({ fetch: fetchImpl, profile, state: loadState(), budgetMs: ctx.hnBudgetMs || 60_000, sleep: ctx.sleep, clock: ctx.clock, now });
      hnPending = r && r.remaining > 0; // the round is not over: code is still reading
    } catch (e) {
      updateState((st) => { st.held = [...st.held.filter((h) => !String(h.detail).startsWith('hn:')), { reason: 'source_empty', detail: `hn: ${e.message}` }]; st.hn = { ...(st.hn || {}), lastAt: new Date(now).toISOString() }; });
    }
  }
  let ycPending = false;
  if (fetchImpl && ycDue(loadState(), profile, now)) {
    try {
      const r = await runYc({ fetch: fetchImpl, profile, state: loadState(), sleep: ctx.sleep, clock: ctx.clock, now });
      ycPending = r && r.remaining > 0;
    } catch (e) {
      updateState((st) => { st.held = [...st.held.filter((h) => !String(h.detail).startsWith('yc:')), { reason: 'source_empty', detail: `yc: ${e.message}` }]; st.yc = { ...(st.yc || {}), lastAt: new Date(now).toISOString() }; });
    }
  }
  // With Tenjin ready, the careers lookups and the kept paid results run in code, never inside an open unattended batch.
  if (fetchImpl && profile.search && profile.search.role && (loadState().tenjin || {}).status === 'ready' && !unattendedBatchOpen()) {
    try {
      await routedRounds({ profile, fetch: fetchImpl, now, client: ctx.routerClient });
    } catch (e) {
      updateState((st) => { st.held = [...st.held.filter((h) => !String(h.detail).startsWith('routed:run')), { reason: 'source_empty', detail: `routed:run: ${e.message}` }]; });
    }
  }
  const s2 = loadState();
  if (!s2.lastCompactAt || now - Date.parse(s2.lastCompactAt) >= DAY) {
    try {
      const after = updateState((st) => { compactState(st, now); return st; });
      pruneResults(after, now);
    } catch {}
  }
  // Mechanics in code before the work list is read: a post with a board link becomes a posting, and a sheet with no new
  // writing goes straight to apply_ready. Only what is left needs a model.
  if (fetchImpl) {
    try {
      await resolveBoardPosts({ profile, overlay: loadOverlay(), fetch: fetchImpl, now });
      await prepareInCode({ fetch: fetchImpl, profile });
    } catch (e) {
      updateState((st) => { st.held = [...st.held.filter((h) => !String(h.detail).startsWith('code:')), { reason: 'source_empty', detail: `code: ${e.message}` }]; });
    }
  }
  // Claimed work is in flight: settle the claims (end the ones past their limit, drop the ones for items no longer due). A claim
  // that ended on the version it was made at counts as sent: the item wakes nobody until it changes.
  const token = (i) => `${i.key}:${i.reason}:${i.v}`;
  { const before = workList({ now, commit: false, unattended: true });
    updateState((st) => { const quiet = settleClaims(st, before.items, now); if (quiet.length) st.watcher = { ...(st.watcher || {}), sent: [...((st.watcher || {}).sent || []), ...quiet.map(token)] }; }); }
  const wl = workList({ now, commit: false, unattended: true });
  const claimState = loadState();
  // Wake the model only for due work it can act on now. What waits for the person never wakes it (its one notification
  // is the notify line). The fingerprint of what was last sent is kept in state, so a restart or a re-arm repeats nothing,
  // and nothing repeats on a timer: it wakes when the due set gains an item or an item's version changes.
  const actionable = wl.items.filter((i) => !i.waitsForPerson && !claimActive(claimState, i, now));
  const tokens = actionable.map(token).sort();
  const st = loadState().watcher || { sent: [], fingerprint: null, notify: null };
  const fresh = tokens.filter((t) => !st.sent.includes(t));
  const newNotify = Boolean(wl.notify && wl.notify !== st.notify);
  // One wake per round, at its end. While code is still reading (Hacker News in chunks) the round is open: nothing is sent,
  // and the fingerprint stays as it was, so the same items wake the model when the round ends. A notify line (at most one a day,
  // notifyLine) rides an actionable wake. A wake for the line alone comes at most once per round, only for a changed waiting set, and never
  // after a push that came back "not sent" (until the person's next turn): then the line waits for the next wake and the report.
  const s1 = loadState();
  const mark = `${s1.sweep.lastAt || ''}|${(s1.routed || {}).lastSearchAt || ''}|${(s1.hn || {}).lastAt || ''}|${(s1.yc || {}).lastAt || ''}`;
  const wsNow = waitingSet(s1);
  const wsPrev = st.waiting || {};
  // a set that only shrinks changes nothing, and an update line never wakes the session on its own (it rides on the next wake)
  const gained = Object.keys(wsNow).some((k) => !k.startsWith('update:') && wsPrev[k] !== wsNow[k]);
  // The push's own answer decides (J notify result): "not sent" stops notify-only wakes until the person's next turn; an
  // answer that cannot tell leaves them only for items that block work (a stop, a held item, a consent to give).
  const res = st.notifyResult || null;
  const blocking = Object.keys(wsNow).some((k) => wsPrev[k] !== wsNow[k] && /^(park|held|consent|facts|referral):/.test(k));
  const notifyOnly = !fresh.length && newNotify && gained && res !== 'not_sent' && (res !== 'unknown' || blocking) && (st.notifyMark || null) !== mark;
  if (hnPending || ycPending) return { lines, stop: false };
  if (fresh.length || notifyOnly) {
    const counts = {};
    for (const i of actionable.filter((x) => fresh.includes(`${x.key}:${x.reason}:${x.v}`))) counts[i.reason] = (counts[i.reason] || 0) + 1;
    updateState((state) => logWake(state, counts, newNotify, now));
    // One line: the round's steps first (so a woken model that has only this line knows the last one), then what is due.
    lines.push(`Job Search round: run J work --commit --unattended (J is node ${path.join(SKILL_DIR, 'scripts', 'jobs.mjs')}), handle each item, then start J watch last with run_in_background. Due: ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ') || 'waiting on you'}${newNotify ? `; notify: ${wl.notify.replace(/\.$/, '')}` : ''}.${counts.new_job ? ' The check takes a count: J work --check <n> (references/search.md).' : ''}`);
  }
  const sent = newNotify && (fresh.length || notifyOnly);
  updateState((state) => {
    state.watcher = { ...(state.watcher || {}), sent: tokens, fingerprint: tokens.join('|'), notify: wl.notify ? (sent ? wl.notify : st.notify || null) : null, notifyMark: sent ? mark : st.notifyMark || null, waiting: sent ? wsNow : wl.notifyQuiet ? wsPrev : !gained || !newNotify ? wsNow : wsPrev };
  });
  return { lines, stop: false };
}

// Between ticks the watcher waits in short steps. A yes on the board pokes it (`J poke` writes `state.poke`): a poke that changed after
// the tick began ends the wait, so the approved job wakes the session in seconds, not at the next tick. The tick itself decides, with
// the same wake rules: claimed work never wakes it, and a search that code is still reading wakes it only at its end. A step reads the
// state only when its file changed.
export const POKE_STEP_MS = 2000;
function pokeReader() {
  let mtime = null;
  let poke = null;
  return () => {
    let m;
    try { m = fs.statSync(stateFile()).mtimeMs; } catch { return poke; }
    if (m !== mtime) { mtime = m; poke = loadState().poke || null; }
    return poke;
  };
}

// The watcher host: a background command that exits when work is due (v0). It ticks as before, prints one line naming the due
// work only when an actionable wake is due under the wake rules, and the exit is what wakes the session. It never exits
// because of time, and it keeps ticking with no output on a quiet state. A restarted watcher reads the stored fingerprint, so
// it does not exit again for the same due set. A second watcher exits at once when another holds the lease.
export async function runWatcher({ holder = Math.random().toString(36).slice(2, 10), pid = process.pid, fetchImpl, write = (l) => process.stdout.write(`${l}\n`), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tickMs = Number(process.env.JOB_SEARCH_TICK_MS) || TICK_MS, maxTicks = Infinity, ctx = {}, clock = () => Date.now(), timer = (fn, ms) => { const t = setInterval(fn, ms); t.unref(); return () => clearInterval(t); }, tickImpl = tick } = {}) {
  // Code holds the restart rule: the watcher starts only as the last step of the turn. While any actionable due item is
  // unclaimed, it refuses with one line naming them, so a watcher started in the middle of a round cannot see the round's
  // own new items as new work.
  { const cur = loadState().lease;
    if (cur && leaseFresh(cur, clock()) && cur.holder !== holder) {
      write('another session holds the lease; work attended');
      return { exit: 0, reason: 'lease_held' };
    }
    const st = loadState(); const wl = workList({ now: clock(), commit: false }); const open = unclaimedDue(st, wl.items, clock());
    // After an update, the upkeep items that are still needed come first: they are work for the agent, so the watcher does not start.
    if (stampChanged()) {
      const u = upkeep();
      if (u && u.did && !u.todo) {
        write(`not started: Job Search was updated. Say these lines in the chat as printed, then start J watch again.\n${u.did.map((l) => `- ${l}`).join('\n')}`);
        return { exit: 0, reason: 'upkeep_did', did: u.did };
      }
      if (u && u.todo) {
        write(`not started: Job Search was updated and its setup needs ${u.todo.length} upkeep item${u.todo.length === 1 ? '' : 's'}. Run J start status, do the listed items, then start J watch again.${u.did ? `\nSay these lines in the chat as printed:\n${u.did.map((l) => `- ${l}`).join('\n')}` : ''}`);
        return { exit: 0, reason: 'upkeep', todo: u.todo.map((t) => t.id) };
      }
    }
    // After an update (a running watcher stops when the code changes): the chat says what changed, once, before watching again.
    if (notesUnseen(st)) {
      write(`not started: Job Search was updated. Say this list in the chat as printed, run J notes seen, then start J watch again.\n${notesText(st)}`);
      return { exit: 0, reason: 'notes_unseen' };
    }
    if (open.length) {
      const names = {};
      for (const i of open) names[i.reason] = (names[i.reason] || 0) + 1;
      write(`not started: ${Object.entries(names).map(([k, n]) => `${n} ${k}`).join(', ')} due; do them now (J work --commit hands them out), then start J watch last`);
      return { exit: 0, reason: 'unclaimed', open: open.map((i) => i.key) };
    } }
  const claim = await claimLease({ holder, pid, now: clock() });
  if (!claim.ok) {
    write('another session holds the lease; work attended');
    return { exit: 0, reason: 'lease_held' };
  }
  updateState((s) => { s.watcherEver = true; });
  write('watching; exits when work is due');
  // The liveness field is refreshed from a timer that keeps running through a long tick: the work is async, so the timer
  // fires while a tick waits on slow providers, and the watcher never looks stopped (and is never started twice).
  const stopTimer = timer(() => { try { beat(holder, clock()); } catch {} }, ALIVE_MS);
  try {
    const startHash = watcherCodeHash();
    const pokeNow = pokeReader();
    for (let i = 0, first = true; i < maxTicks; i++, first = false) {
      const poke = pokeNow();
      const r = await tickImpl({ holder, fetchImpl, firstTick: first, seen: { sig: null }, startHash, now: clock(), ...ctx });
      for (const l of r.lines) write(l);
      if (r.stop) return { exit: 0, reason: 'stop', lines: r.lines };
      if (r.lines.length) {
        releaseLease(holder); // the session restarts it after the round
        return { exit: 0, reason: 'due', lines: r.lines };
      }
      for (let left = tickMs; left > 0 && pokeNow() === poke; left -= POKE_STEP_MS) await sleep(Math.min(POKE_STEP_MS, left));
    }
    releaseLease(holder);
    return { exit: 0, reason: 'max_ticks' };
  } finally {
    stopTimer();
  }
}
