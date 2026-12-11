// The board: a local page for the person, beside the chat. It reads the state through these libs and runs every change as a J
// command, so a click passes the same checks, locks and batch refusals as the same words in chat. It never writes the state itself:
// a yes is one `J approve <key> --hash`, which binds it to the application the page showed under the state lock.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { graph } from './graph.mjs';
import { SKILL_DIR, ensureDir, readJson, stateDir, writeJsonAtomic } from './paths.mjs';
import { byMarkThenScore, loadState } from './store.mjs';
import { readProfile } from './watcher.mjs';
import { pidAlive, watcherStatus } from './lease.mjs';
import { WRITING_HOLDS, applyPathOf, consentStatus, inFlight, parkReasons, referralHeld, unattendedNeedsYes } from './apply.mjs';
import { openUrlOf } from './open.mjs';
import { awaitsKeep, itemStillLeft, itemVersion, periodOffer, pickList, pickPending, plainReason, plannedJobs, waitsForPerson } from './work.mjs';
import { yesNeeded as reportYesNeeded } from './report.mjs';
import { isFillOnly } from './fillonly.mjs';
import { messageOf, referralEntry, referralListAnswered, referralListWaiting, referralWaiting } from './referral.mjs';
import { due as pendingEmails } from './email.mjs';
import { liveRules, loadOverlay } from './overlay.mjs';
import { frequencyOf, intervalWords } from './schedule.mjs';
import { loadPrefs } from './prefs.mjs';
import { collectFacts } from './facts.mjs';
import { importMatcher } from './dedupe.mjs';
import { sweepEstimate } from './boardsearch.mjs';

const DAY = 86400000;
const OPEN = ['new', 'reviewed', 'shortlisted', 'prepared', 'apply_ready'];
const SENT = ['submitted', 'confirmed', 'interview', 'offer', 'rejected', 'withdrawn'];
// A paused search: Chrome is gone. The other held reason that waits on the person, `stopped`, is a job whose answer writing failed.
const CHROME_HELD = ['chrome_disconnected', 'no_chrome_tools'];
// A hold another row covers: the facts form, the new answer read in chat, the referral row, the referral question in chat.
const COVERED = ['needs_facts', ...WRITING_HOLDS, 'referral_pending', 'referral_list_unanswered'];
export const PAGE = path.join(SKILL_DIR, 'board', 'board.html');
const seenFile = () => path.join(stateDir(), 'board.json');

// The reason words a skip starts with (references/review.md), keyed by the page's chips.
export const SKIP_REASONS = { work: 'work', level: 'level', place: 'place', pay: 'pay', company: 'company', closed: 'closed', notjob: 'not a job' };
const OUTCOMES = ['reply', 'interview', 'rejected', 'offer', 'no_reply', 'withdrawn'];
const MODES = { attended: 'ask', fill_only: 'fill', open_only: 'open', auto_no_new: 'auto', auto_write: 'auto' };
const FREQUENCIES = ['every 3 hours', 'twice_daily', 'daily', 'weekly'];

const modeOf = (profile) => MODES[profile.applyMode] || 'ask';
// Each place once, whatever its case: a city of "Remote" or "Remote - US" on a remote job says it already, with no ", or remote".
const placeOf = (j) => {
  const at = [];
  for (const p of [j.city, j.region].filter(Boolean).map(String)) if (!at.some((x) => x.toLowerCase() === p.toLowerCase())) at.push(p);
  if (!at.length && j.country) at.push(j.country);
  if (!j.remote || at.some((p) => /\bremote\b/i.test(p))) return at.join(', ');
  return at.length ? `${at.join(', ')}, or remote` : 'Remote';
};
const srcOf = (tag) => (tag === 'new_writing' ? 'me' : tag === 'answer' ? 'you' : 'saved');
// A ticked box shows "Checked"; a consent's dropdown choice shows the choice itself, so a decline ("No") never reads as a yes.
const valueOf = (f) => (f.tag === 'upload' ? 'Your resume' : f.tag === 'ack' && f.value === 'checked' ? 'Checked' : String(f.value ?? ''));
const fieldsOf = (j) => ((j.sheet && j.sheet.fields) || []).map((f) => ({ label: f.label, value: valueOf(f), src: srcOf(f.tag) }));
const siteOf = (j) => ((j.siteLinks || [])[0] || {}).site || null;
const live = (j) => !graph().terminal.includes(j.status);
// A job as the board reads it: a stored stop keeps only the reasons that still count (apply.mjs parkReasons), so a referral hold the
// job's route now lets go shows nowhere before `J apply next` clears it.
const liveJob = (j, profile, overlay) => {
  if (!j.parked) return j;
  const reasons = parkReasons(j, profile, overlay);
  return reasons.length === (j.parked.reasons || []).length ? j : { ...j, parked: reasons.length ? { ...j.parked, reasons } : null };
};
// A yes counts only for the sheet it was given to, as the submit gate reads it: a sheet rebuilt after the yes needs a new one.
const approvedNow = (state, j) => { const a = state.approvals[j.key]; return Boolean(a && j.sheet && j.sheet.passed === true && a.sheetHash === j.sheet.hash); };
// The report's test (a yes is needed only when the mode asks for one, and never while the job waits for a referral), with the yes bound
// to the sheet it was given to.
const yesNeeded = (state, profile, j, overlay) => !approvedNow(state, j) && reportYesNeeded({ approvals: {} }, profile, j, overlay);
// A job past its last submit check (`mayAt`) may be going out now, so it gets no new yes until its result is in.
const isReady = (state, profile, j, overlay) => ((j.status === 'apply_ready' && j.sheet) || (j.status === 'prepared' && j.awaitingApproval && j.sheet)) && j.employerPosting && !j.parked && !j.mayAt && live(j) && yesNeeded(state, profile, j, overlay);
const factItem = (j, base) => {
  const open = (j.sheet && j.sheet.unanswered) || [];
  return { id: `fact:${j.key}`, kind: 'fact', ...base, facts: open.filter((u) => u.factKey).map((u) => ({ name: u.factKey, label: u.label, options: u.options || [] })), inChat: open.filter((u) => !u.factKey).map((u) => u.label) };
};

// A job's warnings in words: a code the browser recorded reads as the chat's stop reason does.
const warningsOf = (j) => (j.warnings || []).map((w) => (w === 'injection_suspected' ? `Its page has ${plainReason(w)}` : w));

function card(j, profile) {
  return {
    key: j.key, company: j.company, title: j.title, mark: j.mark || null, fitLine: j.fitLine || '', hash: j.sheet.hash, pay: j.salary || null,
    // The warnings the chat shows with its approval (a layoff, a stealth company): the person reads them before the yes.
    warnings: warningsOf(j),
    fresh: (j.sheet.fields || []).filter((f) => f.tag === 'new_writing').map((f) => ({ label: f.label, value: String(f.value ?? '') })),
    fields: fieldsOf(j),
    // A page the skill opened for the person (open-only mode, before a switch): they may have applied there already.
    opened: Boolean(j.openedAt),
  };
}

// What waits on the person, in a fixed order: the paused loop, approvals, missing facts, referrals, questions for the chat, the where
// choice, filled forms, follow-ups, job-site applications, pages to open, and stopped jobs. Each item comes from the state and the skill's
// own waiting checks (work.mjs waitsForPerson, the referral and email lists); none is made up by the page. A step the board cannot take
// (an email batch, a new answer under an auto mode) is a row that sends the person to the chat.
export function asksOf(state, profile, now = Date.now(), overlay = loadOverlay()) {
  const items = [];
  const jobs = Object.values(state.jobs).map((j) => liveJob(j, profile, overlay)).sort(byMarkThenScore);
  const held = (state.held || []).filter((h) => CHROME_HELD.includes(h.reason));
  if (held.length) items.push({ id: 'paused', kind: 'paused', reason: held[0].reason, detail: held[0].detail || null });
  const approve = [];
  const later = { fact: [], referral: [], chat: [], where: [], filled: [], follow: [], site: [], open: [], stop: [] };
  const chat = (x) => { if (!later.chat.some((c) => c.id === x.id)) later.chat.push({ kind: 'chat', ...x }); };
  // A failed answer writing is held by company; its row is the stopped job's, so it goes when the job is skipped.
  const writingFailed = new Set((state.held || []).filter((h) => h.reason === 'stopped').map((h) => String(h.detail || '').replace(/: writing failed( for .*)?$/s, '')));
  const auto = String(profile.applyMode || '').startsWith('auto');
  const consent = auto ? consentStatus(state, profile, overlay) : { ok: true };
  // A form that asks a fact the profile lacks, in any mode: the shared fact check (facts.mjs), the approval's own missing facts, or a
  // hold for facts alone. It comes before the approval filter, which leaves out the modes that need no yes.
  const askFacts = new Set(collectFacts(state).flatMap((g) => g.jobs.map((x) => x.key)));
  const onlyHeldFor = (j, rs) => Boolean(j.parked && j.parked.reasons.every((r) => rs.includes(r)));
  const needsFacts = (j) => Boolean(j.sheet) && (onlyHeldFor(j, ['needs_facts']) || (!j.parked && ['prepared', 'apply_ready'].includes(j.status) && (askFacts.has(j.key) || (j.awaitingApproval && (j.missingFacts || []).length > 0))));
  // The positions rule: a job the work list holds for a later period waits on the board too, and a yes or a page is offered only for a
  // job the work list brought or brings now, so the chat and the board offer the same jobs.
  const period = periodOffer(state, profile, overlay, now);
  for (const j of jobs) {
    if (!live(j) || period.held.has(j.key)) {
      continue;
    }
    const offered = period.offered(j);
    const base = { key: j.key, company: j.company, title: j.title };
    const path = applyPathOf(j, profile);
    if (j.status === 'stopped' && writingFailed.has(j.company)) { chat({ id: `chat:writing_failed:${j.key}`, step: 'writing_failed', ...base }); continue; }
    // Where to apply: a job ready for its yes, or one a round held for that choice. A choice the positions rule withholds still lets a
    // fact the form needs show below: a fact takes no place in the round, and the work list brings the job only once its sheet is complete.
    if (path === 'ask' && (isReady(state, profile, j, overlay) || onlyHeldFor(j, ['where_needs_answer']))) {
      if (offered || j.parked) { later.where.push({ id: `where:${j.key}`, kind: 'where', ...base, site: siteOf(j) }); continue; }
      if (!needsFacts(j)) continue;
    }
    // A page the person applies on themselves ("Open the page, I apply myself", or a form the skill must not fill) needs no saved fact:
    // they complete the form there, so its Open comes first, as in the work list.
    if (path !== 'site' && needsFacts(j) && !(OPEN.includes(j.status) && openUrlOf(j, profile))) { later.fact.push(factItem(j, base)); continue; }
    if (isReady(state, profile, j, overlay) && path === 'employer') {
      if (j.sheet.passed && offered) approve.push(card(j, profile));
      continue;
    }
    // A new answer under an auto mode is read and approved in chat.
    if (j.parked && j.parked.reasons.some((r) => WRITING_HOLDS.includes(r)) && onlyHeldFor(j, COVERED)) { chat({ id: `chat:writing:${j.key}`, step: 'writing_needs_yes', ...base }); continue; }
    // An auto mode with no current consent sends nothing on its own, a job with a yes included: the jobs it would send wait for the
    // person in chat.
    if (!consent.ok && j.status === 'apply_ready' && path === 'employer' && !j.parked && (!unattendedNeedsYes(j, profile) || approvedNow(state, j)) && waitsForPerson(state, profile, { reason: 'apply_ready', key: j.key }, overlay)) chat({ id: 'chat:consent', step: consent.reason });
    if (j.fillReady) { later.filled.push({ id: `filled:${j.key}`, kind: 'filled', ...base }); continue; }
    if (j.status === 'submitted' && !j.followUpAsked && now - Date.parse(j.statusAt) > graph().followUpDays * DAY) {
      later.follow.push({ id: `follow:${j.key}`, kind: 'follow', ...base, at: j.statusAt });
      continue;
    }
    if ((j.siteLinks || []).length && path === 'site' && OPEN.includes(j.status)) {
      // "You opened it" only after the page opened; a page that failed to open keeps its Open button. "Not yet" holds until the job changes.
      const opened = Boolean(j.siteShownAt && j.siteOpenedAt);
      const notYet = Boolean(j.siteShownAt && j.siteAskedV === itemVersion(j));
      const site = { ...base, site: siteOf(j), both: Boolean(j.employerPosting) };
      if (!opened && !notYet && (j.sheet || !j.employerPosting) && offered) later.site.push({ id: `site:${j.key}`, kind: 'site', step: 1, ...site });
      else if (opened && !notYet) later.site.push({ id: `site:${j.key}`, kind: 'site', step: 2, ...site });
      continue;
    }
    if (OPEN.includes(j.status) && openUrlOf(j, profile)) {
      if (j.openedAt || offered) later.open.push({ id: `open:${j.key}`, kind: 'open', step: j.openedAt ? 2 : 1, ...base, mode: modeOf(profile), why: (j.parked && j.parked.reasons[0]) || null });
      continue;
    }
    if (j.parked && !j.parked.reasons.every((r) => COVERED.includes(r))) later.stop.push({ id: `stop:${j.key}`, kind: 'stop', ...base, why: j.parked.reasons[0] });
  }
  // One row for each listed company with a planned job and a pending referral: the message to copy until the person asked, then the
  // follow-up once it is due. With no ask on record the row keeps the message: the chat's follow-up still comes due from the first
  // planned job there, but the board does not ask whether a referral the person never asked for is in.
  { const due = new Set(referralWaiting(state, profile, overlay, now).due.map((g) => g.id));
    for (const [ref, r] of Object.entries(profile.referrals || {})) {
      if (!r || r.status !== 'pending') continue;
      const m = messageOf(state, profile, ref);
      const base = { id: `referral:${ref}`, kind: 'referral', ref, company: m.company, referrer: m.referrer };
      if (r.askedAt && due.has(ref)) later.referral.push({ ...base, step: 'due', askedAt: r.askedAt });
      else if (m.jobKey && !r.askedAt) later.referral.push({ ...base, step: 'ask', text: m.text });
    }
    // The referral list, while unanswered: in an auto mode at once, since every unattended submit waits for it; in the other modes only
    // once the chat asked it, right after the first report (start.referralAskedAt), so a first run shows its steps first.
    if (referralListWaiting(profile) || (!referralListAnswered(profile) && Boolean(state.start && state.start.referralAskedAt))) chat({ id: 'chat:referral_list', step: 'referral_list' }); }
  { const mail = pendingEmails(state, now);
    if (mail.length && !itemStillLeft(state, 'email', profile, now) && waitsForPerson(state, profile, { reason: 'email_due' }, overlay)) chat({ id: 'chat:email', step: 'email_due', count: mail.length }); }
  if (approve.length) items.push({ id: 'approve', kind: 'approve', jobs: approve });
  for (const k of ['fact', 'referral', 'chat', 'where', 'filled', 'follow', 'site', 'open', 'stop']) items.push(...later[k]);
  return items;
}

// The jobs that wait for the person, each with its stage: an approval waits for a yes ('waiting'), a missing fact for an answer
// ('fact'), a where choice for a pick ('where'). The page words each stage as its Today row does.
const waitStages = (asks) => new Map(asks.flatMap((x) => (x.kind === 'approve' ? x.jobs.map((c) => [c.key, 'waiting']) : ['fact', 'where'].includes(x.kind) ? [[x.key, x.kind]] : [])));
// The listed companies whose referral follow-up Today asks now.
const dueRefs = (asks) => new Set(asks.filter((x) => x.kind === 'referral' && x.step === 'due').map((x) => x.ref));

// Where an application stands, as one word the page turns into a line.
function stageOf(state, profile, j, readyKeys, now, overlay, turn) {
  if (j.status === 'skipped' && j.appliedImport) return 'imported'; // an import's match: applied before, not skipped by the person
  if (j.status === 'skipped') return 'skipped';
  if (j.status === 'closed') return 'closed';
  if (SENT.includes(j.status)) return j.status;
  // Past its last submit check, a job may be going out now, with its yes or after a take-back: it is sent until its result is in.
  if (j.mayAt && ['prepared', 'apply_ready'].includes(j.status)) return 'sending';
  if (j.fillReady) return 'filled'; // a filled form waits for the person's submit, whatever yes is on file
  if (readyKeys.has(j.key)) return readyKeys.get(j.key); // a question on Today (a yes, a fact, the where choice) keeps its words
  // A job at a company listed for a referral waits for it, with or without a yes: no round sends it (apply.mjs referralHeld).
  if (['shortlisted', 'prepared', 'apply_ready'].includes(j.status) && referralHeld(j, profile, overlay)) return 'referral';
  // A recorded stop (a failed sheet check, a stop in Chrome, no Chrome tools) waits for the person, with or without a yes.
  if (j.status === 'stopped' || j.parked || j.noChromeTools) return 'stopped';
  // A yes on file, or in an auto mode a ready job that needs no yes (it goes out on its own). The work list hands either out on the same
  // check (work.mjs waitsForPerson): with the stops above, only an auto mode with no current consent holds it. A fill-only job is filled
  // and never sent; Chrome has a job for its submit; any other is queued.
  const yes = j.status === 'apply_ready' && approvedNow(state, j);
  const own = !yes && j.status === 'apply_ready' && j.sheet && j.sheet.passed === true && String(profile.applyMode || '').startsWith('auto') && applyPathOf(j, profile) === 'employer' && !yesNeeded(state, profile, j, overlay);
  if (yes || own) {
    if (waitsForPerson(state, profile, { reason: 'apply_ready', key: j.key }, overlay)) return 'consent';
    if (isFillOnly(j, overlay, profile)) return 'fill';
    if (inFlight(j, now) && j.inFlight.submit) return 'sending';
    return yes ? 'approved' : 'auto';
  }
  if (['shortlisted', 'prepared', 'apply_ready'].includes(j.status)) return 'preparing';
  // A planned job that waits for a place in the set of 10 (sets.mjs): the report says "waiting its turn".
  if (turn.has(j.key)) return 'turn';
  return null;
}
// The planned jobs that wait for a place in the set of 10, as the report lists them. A job the person applies to on a job site does not
// wait: Today offers its page now.
const turnOf = (state, profile, overlay, now) => new Set(plannedJobs(state, profile, overlay, now).filter((j) => j.status === 'reviewed' && applyPathOf(j, profile) !== 'site').map((j) => j.key));

function rowOf(state, profile, j, readyKeys, since, now, overlay, due, turn) {
  const stage = stageOf(state, profile, j, readyKeys, now, overlay, turn);
  const ref = stage === 'referral' ? referralEntry(profile, j.company, { loose: true }) : null;
  return {
    key: j.key, title: j.title, company: j.company, place: placeOf(j), pay: j.salary || null, posted: j.posted || null,
    mark: j.mark || null, fitLine: j.fitLine || '', warnings: warningsOf(j), status: j.status, statusAt: j.statusAt || null,
    stage, skipReason: j.skipReason || null, site: applyPathOf(j, profile) === 'site' ? siteOf(j) : null, employer: Boolean(j.employerPosting),
    isNew: Boolean(since && j.firstSeen && Date.parse(j.firstSeen) >= Date.parse(since)),
    // A job that waits for a referral whose follow-up Today asks now says so on its row.
    referrer: ref ? ref.record.referrer || null : null, referralDue: Boolean(ref && due.has(ref.key)),
    // The first-run pick: a job the person kept, and one that waits for their keep (nothing is done for it until then).
    kept: Boolean(j.kept), keep: awaitsKeep(state, j),
  };
}
const postingUrl = (j) => [j.employerPosting && j.employerPosting.url, j.url].find((u) => /^https?:\/\//.test(String(u || ''))) || null;

// The first run, for a person with a pick on record (none for a person who started before it existed): while the first search runs, how
// far it got; once the chat showed the list, the jobs to keep, in the chat's order (`pick.shown`, as `J keep` numbers them).
// The sources the page names, each with the search kinds and the free source names (`foundBy`) that count for it.
const SOURCES = [['boards', ['sweep', 'boards']], ['hn', ['hn']], ['yc', ['yc']], ['sites', ['paid', 'web']]];
function firstRun(state, profile, overlay) {
  const pick = (state.start || {}).pick;
  if (!pick) return null;
  if (!pickPending(state)) return { pick: 'done' };
  if (pick.shownAt) {
    const listed = (pick.shown || []).length ? pick.shown.map((k) => state.jobs[k]).filter(Boolean) : pickList(state, profile, overlay);
    return { pick: 'pending', shown: true, list: listed.filter((j) => live(j)).map((j) => ({ key: j.key, url: postingUrl(j) })) };
  }
  return { pick: 'pending', shown: false, search: searchProgress(state, Date.parse(pick.at)) };
}
// The searches from the pick on: a source reads while one of its searches has no end time, and is done once it has a search or a job.
// After the round ended, a source that never ran is left out. The bar counts the done sources, and a sweep that reads by its share of the
// boards it selected; the time left comes only from the sweep's own estimate.
function searchProgress(state, from) {
  const se = state.search || {};
  const runs = (se.history || []).filter((e) => Date.parse(e.at) >= from);
  const ended = (se.rounds || []).some((r) => Date.parse(r.at) >= from);
  const mine = (kinds) => { const ids = new Set(runs.filter((e) => kinds.includes(e.kind)).map((e) => e.id)); return (j) => ids.has(j.foundBy) || (kinds.includes(j.foundBy) && Date.parse(j.firstSeen) >= from); };
  const sources = SOURCES.map(([id, kinds]) => {
    const own = runs.filter((e) => kinds.includes(e.kind));
    const found = Object.values(state.jobs).filter(mine(kinds)).length;
    return { id, state: !ended && own.some((e) => !e.endAt) ? 'reading' : own.length || found ? 'done' : 'next', found };
  }).filter((x) => !ended || x.state !== 'next');
  const sweep = ended ? null : runs.find((e) => e.kind === 'sweep' && !e.endAt && e.selected > 0);
  const read = sweep ? Math.min(sweep.boardsRead || 0, sweep.selected) : 0;
  return { sources, found: sources.reduce((n, x) => n + x.found, 0), part: sweep ? read / sweep.selected : 0, minutesLeft: sweep ? sweepEstimate(sweep.selected - read).minutes[1] || null : null };
}

// Where an application stands, from the ledger and the job record while it is kept. An import's match to a saved job marks that job
// skipped (applied before): the marker is not the import's outcome, which stays sent. A job record is pruned only once it is closed,
// so an application whose record is gone is closed, with the last status the prune kept on its ledger entry when there is one.
function appStatus(a, j) {
  if (a.source === 'import') return j && SENT.includes(j.status) ? j.status : 'submitted';
  if (j) return SENT.includes(j.status) || j.status === 'closed' ? j.status : 'submitted';
  return a.status || 'closed';
}

// Applications: each sent job once, newest first. An application whose job is gone keeps its company from the record. Imports for
// different roles at one careers link are each their own row, and one takes a saved job's title only when that job matches it.
function appsOf(state) {
  const importedMatch = importMatcher(state);
  const seen = new Map();
  for (const a of state.applications || []) seen.set(a.source === 'import' ? `${a.key}|${a.companyKey}` : a.key, a);
  return [...seen.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).map((a) => {
    const saved = state.jobs[a.key];
    const j = saved && (a.source !== 'import' || importedMatch(saved) === a) ? saved : null;
    const [co, ti] = String(a.companyKey || '|').split('|');
    return {
      key: saved && !j ? null : a.key, company: j ? j.company : co, title: j ? j.title : ti, at: a.at, status: appStatus(a, j),
      via: j && j.applied && j.applied.via === 'site' ? j.applied.site || siteOf(j) : null, byPerson: a.source === 'person' || a.source === 'import',
    };
  });
}

export function boardView({ state = loadState(), profile = readProfile(), overlay = loadOverlay(), prefs = loadPrefs(), since = null, now = Date.now() } = {}) {
  const asks = asksOf(state, profile, now, overlay);
  const readyKeys = waitStages(asks);
  const due = dueRefs(asks);
  const turn = turnOf(state, profile, overlay, now);
  const jobs = Object.values(state.jobs).map((j) => liveJob(j, profile, overlay)).sort(byMarkThenScore).map((j) => rowOf(state, profile, j, readyKeys, since, now, overlay, due, turn));
  const apps = appsOf(state);
  const freq = frequencyOf(profile);
  return {
    since,
    // The loop runs while a watcher lives: its lease is fresh and its process is alive. A record of handed-out work is no sign of it,
    // as it lasts 20 minutes after the session stopped.
    loop: { running: watcherStatus(state, now).running, everRan: Boolean(state.watcherEver) },
    mode: modeOf(profile),
    asks, jobs, apps, first: firstRun(state, profile, overlay),
    // The status changes `J outcome` accepts (graph.json), so the page offers only those.
    transitions: graph().transitions,
    settings: {
      applyMode: profile.applyMode || 'attended',
      unattended: profile.unattended || null,
      frequency: typeof freq === 'string' ? freq : null, frequencyWords: intervalWords(freq),
      search: profile.search ? { role: profile.search.role, place: profile.search.place || '', remote: profile.search.remote === true } : null,
      note: prefs.note || '',
      // The account hosts are a list each `J fact set account` adds to, so the page shows them and never edits them.
      facts: Object.entries(profile.facts || {}).filter(([, v]) => typeof v === 'string' || typeof v === 'number').map(([name, value]) => ({ name, value: String(value), ...(name === 'account' ? { readOnly: true } : {}) })),
      watch: (profile.watch || []).map((w) => (typeof w === 'string' ? w : w.name || w.company || w.board || '')).filter(Boolean),
      never: liveRules(overlay).filter((r) => r.effect === 'exclude_company').map((r) => String(r.value || r.words)),
      referrals: Object.values(profile.referrals || {}).filter(Boolean).map((r) => ({ company: r.company, referrer: r.referrer || null, status: r.status })),
    },
  };
}

// One job in full: the row, the answers on its form, and the people the skill found for it.
export function jobDetail(key, { state = loadState(), profile = readProfile(), overlay = loadOverlay() } = {}) {
  if (!state.jobs[key]) return null;
  const j = liveJob(state.jobs[key], profile, overlay);
  const now = Date.now();
  const asks = asksOf(state, profile, now, overlay);
  const readyKeys = waitStages(asks);
  const url = postingUrl(j);
  const row = rowOf(state, profile, j, readyKeys, null, now, overlay, dueRefs(asks), turnOf(state, profile, overlay, now));
  const ref = row.stage === 'referral' ? referralEntry(profile, j.company, { loose: true }).key : null;
  const open = OPEN.includes(j.status) && Boolean(openUrlOf(j, profile));
  return {
    ...row,
    // The sheet passed its check: only then are its answers ready.
    url, hash: j.sheet ? j.sheet.hash : null, passed: Boolean(j.sheet && j.sheet.passed === true),
    // The question this job waits for, from the same asks as its stage, so the page names it even before Today's next poll has it.
    ask: asks.find((a) => a.key === key && a.kind === row.stage) || null,
    // No employer form: the facts the profile holds, as `J site show` prints them, only on a job site or a page the skill opens, where
    // the person applies themselves, so they have answers to copy. Any other job has none until its sheet: after a person applied on an
    // employer page on their own, the skill sent nothing.
    fields: j.sheet ? fieldsOf(j) : row.site || open ? Object.entries(profile.facts || {}).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => ({ label: k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), value: v, src: 'saved' })) : [], applied: j.applied || null, firstSeen: j.firstSeen || null,
    // The person applies on the page themselves: a page the skill opens for them (open), or the job site it showed (siteShown).
    // A filled form waits for their submit. Each keeps "I applied" in the job, whatever they said on Today.
    open, opened: Boolean(j.openedAt), siteShown: Boolean(j.siteShownAt), filled: Boolean(j.fillReady),
    // A yes on file for this sheet, so a stopped form keeps its take-back.
    yes: approvedNow(state, j),
    contacts: (state.contacts[key] || []).map((c) => ({ name: c.name, title: c.title || '', how: c.how || '', notConfirmed: c.notConfirmed === true, intro: c.intro ? c.intro.text : null })),
    // The referral this job waits for, at the step Today shows: the message to copy until the person asked, then when they asked, and
    // whether the follow-up is due.
    referral: ref ? { ref, ...messageOf(state, profile, ref), askedAt: profile.referrals[ref].askedAt || null, due: dueRefs(asks).has(ref) } : null,
  };
}

// "Since your last visit" counts from the visit before this one. Opening the board again within the hour keeps the same start, so a
// reload never wipes the news. With no visit before, the first view counts the last day, as the page counts it, so it already has its
// news. That start is saved with the visit, so the polls after it get the same view (and the same ETag).
const VISIT_GAP_MS = 3600000;
export function lastSeen({ touch = false, now = Date.now() } = {}) {
  const f = readJson(seenFile(), {});
  const fresh = f.seenAt && now - Date.parse(f.seenAt) < VISIT_GAP_MS;
  const since = (fresh ? f.prevAt : f.seenAt) || (touch ? new Date(now - DAY).toISOString() : null);
  if (touch) { ensureDir(stateDir()); writeJsonAtomic(seenFile(), { seenAt: new Date(now).toISOString(), prevAt: since }); }
  return since;
}

// ---- actions: each one is a J command line, or a short fixed sequence of them --------------------------------------------------
const isKey = (k) => typeof k === 'string' && k.length < 2000 && Boolean(loadState().jobs[k]);
const isText = (s, max = 4000) => typeof s === 'string' && s.trim() !== '' && s.length <= max && !s.startsWith('--');

// The yes is for the application the page showed: one `J approve <key> --hash`, which checks the hash and the person's edits to the
// new answers, saves those answers and records the yes under one state lock, or refuses and writes nothing.
async function approveFlow(b, J) {
  const edits = b.edits || {};
  if (!Object.keys(edits).length) return J(['approve', b.key, '--hash', b.hash]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-board-'));
  const file = path.join(dir, 'edits.json');
  fs.writeFileSync(file, JSON.stringify(edits), { mode: 0o600 });
  try {
    return await J(['approve', b.key, '--hash', b.hash, '--edits', file]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// "Not for me" is one `J approve <key> --withdraw --skip`: under one state lock it refuses a job past its last submit check (`mayAt`,
// it may be going out now), else takes back the yes and the handout and skips the job. A submit check cannot pass in between.
const skipFlow = (b, J) => J(['approve', b.key, '--withdraw', '--skip', b.reason ? `${SKIP_REASONS[b.reason]}: the person said not for me on the board` : 'the person skipped it on the board']);

export const ACTIONS = {
  approve: { ok: (b) => isKey(b.key) && isText(b.hash, 200) && (b.edits === undefined || (b.edits && typeof b.edits === 'object' && !Array.isArray(b.edits) && Object.values(b.edits).every((v) => isText(v)))), run: approveFlow },
  withdraw: { ok: (b) => Array.isArray(b.keys) && b.keys.length > 0 && b.keys.length <= 200 && b.keys.every(isKey), run: (b, J) => J(['approve', ...b.keys, '--withdraw']) },
  skip: { ok: (b) => isKey(b.key) && (b.reason === undefined || Object.hasOwn(SKIP_REASONS, b.reason)), run: skipFlow },
  outcome: { ok: (b) => isKey(b.key) && OUTCOMES.includes(b.status), run: (b, J) => J(['outcome', b.key, '--status', b.status]) },
  open: { ok: (b) => isKey(b.key), run: (b, J) => J(['open', b.key]) },
  siteShow: { ok: (b) => isKey(b.key), run: (b, J) => J(['site', 'show', b.key]) },
  // A skip from a job-site row goes through the guarded skip above, never `site applied skip`.
  siteApplied: { ok: (b) => isKey(b.key) && ['yes', 'not_yet'].includes(b.answer), run: (b, J) => J(['site', 'applied', b.key, b.answer]) },
  submitted: { ok: (b) => isKey(b.key), run: (b, J) => J(['submitted', b.key]) },
  // The choice alone: an employer-site job then shows its application for the yes as any other.
  where: { ok: (b) => isKey(b.key) && ['employer', 'site'].includes(b.via), run: (b, J) => J(['approve', b.key, '--via', b.via, '--choice-only']) },
  facts: { ok: (b) => isKey(b.key) && b.facts && typeof b.facts === 'object' && Object.keys(b.facts).length > 0 && Object.entries(b.facts).every(([k, v]) => /^[a-z][a-z0-9_]{0,59}$/.test(k) && isText(v, 500)), run: (b, J) => J(['approve', b.key, '--facts', JSON.stringify(b.facts)]) },
  retry: { ok: (b) => isKey(b.key), run: (b, J) => J(['unpark', b.key]) },
  factSet: { ok: (b) => typeof b.name === 'string' && /^[a-z][a-z0-9_]{0,59}$/.test(b.name) && b.name !== 'account' && isText(b.value, 500), run: (b, J) => J(['fact', 'set', b.name, b.value]) },
  mode: { ok: (b) => ['attended', 'fill_only', 'open_only'].includes(b.mode), run: (b, J) => J(['profile', 'set', JSON.stringify({ applyMode: b.mode })]) },
  frequency: { ok: (b) => FREQUENCIES.includes(b.value), run: (b, J) => J(['frequency', 'set', ...b.value.split(' ')]) },
  // A step on a listed company's referral, by its key: the person asked (they copied the message), it is in, not yet, or apply without it.
  referral: { ok: (b) => ['asked', 'in', 'notyet', 'without'].includes(b.step) && isText(b.company, 300) && Object.hasOwn(readProfile().referrals || {}, b.company), run: (b, J) => J(['referral', b.step, b.company]) },
  // The first-run pick's Start, or one more job kept after it: `J keep <key...>`.
  keep: { ok: (b) => Array.isArray(b.keys) && b.keys.length > 0 && b.keys.length <= 200 && b.keys.every(isKey), run: (b, J) => J(['keep', ...b.keys]) },
  // After the yeses of one click, once: a running watcher ticks now (`J poke`).
  poke: { ok: () => true, run: (b, J) => J(['poke']) },
};

// A command the board runs for a click says so (`JOB_SEARCH_FROM_BOARD`): its output goes to the page, never to the chat, so it must not
// take a line meant for the person in the chat. The upkeep block of `out()` after an update reads it (BackTrackCo/tenjin-skills#28).
export function runJ(jobsPath, args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [jobsPath, ...args], { env: { ...process.env, JOB_SEARCH_FROM_BOARD: '1' }, timeout: 120000, maxBuffer: 16 << 20 }, (err, stdout) => {
      let json = null;
      try { json = JSON.parse(stdout); } catch {}
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 2) : 0, json });
    });
  });
}

// One action at a time, in the order the clicks came.
export function actionRunner(J) {
  let chain = Promise.resolve();
  return (body) => {
    const a = body && Object.hasOwn(ACTIONS, body.action) ? ACTIONS[body.action] : null;
    if (!a) return Promise.resolve({ code: 2, json: { error: 'unknown action' } });
    const next = chain.then(() => (a.ok(body) ? a.run(body, J) : { code: 2, json: { error: 'the action is missing a field or has a wrong one' } }));
    chain = next.catch(() => {});
    return next;
  };
}

// `J board --open`: the system's own opener shows the full link, token included, in the person's default browser. It runs once the
// server listens, in its own process group, so a stop of the board never stops a browser it started. A failed or missing opener is not
// an error: the link is printed either way. The link holds only URL-safe characters, so `start` in cmd reads it as one argument.
// JOB_SEARCH_OPEN_BIN replaces the command in tests, so no test opens a real browser.
export function boardOpener(url, platform = process.platform) {
  if (platform === 'darwin') return { bin: 'open', args: [url] };
  if (platform === 'win32') return { bin: 'cmd', args: ['/c', 'start', '', url] };
  return { bin: 'xdg-open', args: [url] };
}
export function openBoard(url, { run = spawn, platform = process.platform, env = process.env } = {}) {
  const { bin, args } = env.JOB_SEARCH_OPEN_BIN ? { bin: env.JOB_SEARCH_OPEN_BIN, args: [url] } : boardOpener(url, platform);
  try {
    const child = run(bin, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {}
}

// ---- one board at a time: the running server records its link, and `J board` and `J report` reuse it -------------------------
const serverFile = () => path.join(stateDir(), 'board-server.json');
export function recordBoard(b) { writeJsonAtomic(serverFile(), { port: b.port, token: b.token, pid: process.pid, at: new Date().toISOString() }); }
export function forgetBoard(b) {
  try {
    const l = readJson(serverFile(), null);
    if (l && l.port === b.port && l.pid === process.pid) fs.rmSync(serverFile(), { force: true });
  } catch {}
}
// A board counts as running only when the process that recorded it still runs and the board answers to its own token. A record left
// by a killed server is not used, so its token never goes to a program that took the port later.
export function liveBoard({ timeoutMs = 1000 } = {}) {
  let l;
  try { l = readJson(serverFile(), null); } catch { return Promise.resolve(null); }
  if (!l || !Number.isInteger(l.port) || typeof l.token !== 'string' || !/^[\w-]+$/.test(l.token) || !pidAlive(l.pid)) return Promise.resolve(null);
  const url = `http://127.0.0.1:${l.port}/#t=${l.token}`;
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: l.port, path: '/api/ping', headers: { 'x-board-token': l.token }, timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200 ? { url, port: l.port, pid: l.pid } : null);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}
// The report starts a board when none runs: a detached `J board` that outlives the report and stops after its quiet half hour.
export async function ensureBoard(jobsPath, { run = spawn, waitMs = 5000 } = {}) {
  const live = await liveBoard();
  if (live) return live;
  try {
    const child = run(process.execPath, [jobsPath, 'board'], { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch { return null; }
  for (const end = Date.now() + waitMs; Date.now() < end;) {
    await new Promise((r) => setTimeout(r, 100));
    const b = await liveBoard();
    if (b) return b;
  }
  return null;
}

// ---- the server: 127.0.0.1 only, a token in the page's fragment for every API call, and an exit after a quiet half hour ----------
export function startBoard({ jobsPath, port = 0, idleMs = 30 * 60000, J = (args) => runJ(jobsPath, args) } = {}) {
  const token = crypto.randomBytes(24).toString('base64url');
  const act = actionRunner(J);
  let timer;
  let done;
  const closed = new Promise((r) => { done = r; });
  const server = http.createServer((req, res) => {
    clearTimeout(timer);
    timer = setTimeout(() => server.close(), idleMs);
    handle(req, res).catch(() => send(res, 500, { error: 'the board failed on this request' }));
  });
  const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => {
    res.writeHead(code, { ...extra, 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      ...(type.startsWith('text/html') ? { 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'" } : {}) });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const hosts = () => { const p = server.address().port; return [`127.0.0.1:${p}`, `localhost:${p}`]; };
  const authed = (req) => {
    const got = Buffer.from(String(req.headers['x-board-token'] || ''));
    const want = Buffer.from(token);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  };
  async function handle(req, res) {
    // A page on another site cannot reach this server through a name it controls, or post to it from its own origin.
    if (!hosts().includes(req.headers.host)) return send(res, 403, { error: 'wrong host' });
    if (req.headers.origin && !hosts().map((h) => `http://${h}`).includes(req.headers.origin)) return send(res, 403, { error: 'wrong origin' });
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, fs.readFileSync(PAGE, 'utf8'), 'text/html; charset=utf-8');
    if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    if (!authed(req)) return send(res, 401, { error: 'the board link is out of date: run J board again' });
    if (req.method === 'GET' && url.pathname === '/api/ping') return send(res, 200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/api/view') {
      const first = url.searchParams.get('first') === '1';
      const since = lastSeen({ touch: first });
      // The page polls every few seconds; an unchanged view answers 304, so a long job list costs nothing to send again.
      const text = JSON.stringify(boardView({ since: first ? since : url.searchParams.get('since') || since }));
      const tag = `"${crypto.createHash('sha1').update(text).digest('base64url')}"`;
      if (req.headers['if-none-match'] === tag) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-store' }); return res.end(); }
      return send(res, 200, text, undefined, { ETag: tag });
    }
    if (req.method === 'GET' && url.pathname === '/api/job') {
      const d = jobDetail(url.searchParams.get('key') || '');
      return d ? send(res, 200, d) : send(res, 404, { error: 'no such job' });
    }
    if (req.method === 'POST' && url.pathname === '/api/act') {
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'send JSON' });
      // Bytes, counted as they come and decoded once: a character split across two chunks stays whole.
      const chunks = [];
      let size = 0;
      for await (const c of req) { size += c.length; if (size > 65536) return send(res, 413, { error: 'too large' }); chunks.push(c); }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'not JSON' }); }
      const r = await act(body);
      return send(res, r.code === 0 ? 200 : r.code === 4 ? 409 : 400, { code: r.code, result: r.json });
    }
    return send(res, 404, { error: 'not found' });
  }
  server.on('close', () => { clearTimeout(timer); done(); });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      timer = setTimeout(() => server.close(), idleMs);
      const p = server.address().port;
      resolve({ url: `http://127.0.0.1:${p}/#t=${token}`, port: p, token, server, closed });
    });
  });
}
