import fs from 'node:fs';
import path from 'node:path';
import { graph } from './graph.mjs';
import { isYc } from './platforms.mjs';
import { ensureDir, readJson, stateDir, writeJsonAtomic } from './paths.mjs';
import { LATEST_NOTE } from './notes.mjs';
import { checkMessage, recordOf } from './message.mjs';
import { frequencyOf, periodStart } from './schedule.mjs';

export const SCHEMA_VERSION = 1;
// A job's version changes only on real news about it: new data, a re-verify result, a status change. The watcher and the
// "leave it" record compare versions, never clocks.
export const bump = (job) => { job.v = (job.v || 0) + 1; };
const CHANNELS = ['x', 'linkedin', 'email', 'other'];
// The check marks a job it keeps `fit` (the person would apply) or `possible` (one real doubt or two small ones are left, named in the line). A job it
// does not keep goes to `skipped` with a reason. The score orders jobs inside a mark: every list shows fit jobs, then possible ones.
export const MARKS = ['fit', 'possible'];
const markOrder = (j) => (j.mark === 'possible' ? 1 : 0);
export const byMarkThenScore = (a, b) => markOrder(a) - markOrder(b) || (b.fit ?? -1) - (a.fit ?? -1);
// A job that passed the check: it was reviewed (or went on) and the check kept it as fit or possible. Intros and emails go only to
// the contacts of such a job; the contacts of a new job wait for its check.
// Left out: new (not checked), skipped and closed (dropped or gone), rejected and withdrawn (over). `stopped` is in: the browser stopped a job that
// passed the check, and the person applies by hand. confirmed, interview and offer follow `submitted`. The slot holds (parked, referral hold, opened,
// filled, waiting for a yes) are not statuses: those jobs stay shortlisted, prepared or apply_ready.
const CHECKED_STATUSES = ['reviewed', 'shortlisted', 'prepared', 'apply_ready', 'submitted', 'confirmed', 'interview', 'offer', 'stopped'];
export const passedCheck = (j) => Boolean(j) && CHECKED_STATUSES.includes(j.status) && MARKS.includes(j.mark);
// The first-run pick (`state.start.pick`, set by the first `J start record` only): the first search stops at the list, and only the
// jobs the person keeps (`J keep`) are worked on. While the pick is pending every job waits for it. After it, a job the person could
// see in it (checked at or before `doneAt`) and did not keep stays out; a job checked later follows the normal rules. With no pick (an
// existing person) nothing waits. One predicate for every gate: the planned jobs, the shortlist, the page and contact work.
export const pickPending = (state) => ((state.start || {}).pick || {}).status === 'pending';
// A pending pick the person saw (`shownAt`) and did not answer before a new period began: the next committed round ends it with no answer
// (`J work --commit`), and until then the search counts its jobs as left out, so that round's search is due.
export const pickLapsed = (state, profile = {}, now = Date.now()) => {
  const pick = (state.start || {}).pick || {};
  return pick.status === 'pending' && Boolean(pick.shownAt) && periodStart(now, frequencyOf(profile)) > Date.parse(pick.shownAt);
};
export function awaitsKeep(state, job) {
  const pick = (state.start || {}).pick;
  if (!pick || !job || job.kept) return false;
  if (pick.status === 'pending') return true;
  const checked = Date.parse(job.checkedAt || '');
  return Number.isFinite(checked) && checked <= Date.parse(pick.doneAt);
}
const CONTACT_TITLES_MAX = 4;

export function emptyState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    notesSeen: LATEST_NOTE, // a new person has no update notes to catch up on
    jobs: {},
    sources: {},
    sweep: { lastAt: null },
    approvals: {},
    applications: [],
    imports: {},
    money: {},
    paidCalls: [],
    contacts: {},
    signals: { counts: {}, observations: [] },
    held: [],
    repairs: { seq: 0, requests: {}, replays: {} },
    lease: null,
    poke: null, // the last yes on the board (`J poke`): a running watcher ticks at once
    update: { lastCheckAt: null, status: null, installed: null, waiting: null },
    consent: { unattended: null, writing: null, dryRun: { records: [], confirmedAt: null } },
    notified: {},
    shown: {},
    chrome: null,
    uploadLines: [],
    events: { items: {}, shown: [], lastAt: null },
    staged: {},
    rc: 'unknown',
    pushSent: false,
    rcPushSaid: false,
    hostsReported: [],
    rounds: [],
    queryYield: {},
    stops: [],
    answerV: 0,
    watcher: { sent: [], fingerprint: null, notify: null },
    yc: { done: [], sites: {}, lastAt: null, remaining: 0 },
    wakes: [],
    updateLines: [],
    leads: [],
    postOutcomes: {},
    handouts: [],
    consentLog: [],
    batch: null,
    tenjin: { status: null, version: null, checkedAt: null, askedAt: null, declinedAt: null },
    start: null,
    contactsRequested: [],
    applyYourself: [],
    posts: [],
    routed: { skipReason: null, lastSearchAt: null, lastCost: null, pendingIngest: [], roundLock: null },
    watched: null,
    hn: { seen: [], thread: null, lastRead: 0, lastAt: null, remaining: 0 },
    search: { boards: [], history: [], seq: 0 },
    emails: null,
    watcherEver: false,
    tenjinSetup: null,
    claims: {},
    claimEpochs: {},
    companySizes: {},
    lastCompactAt: null,
  };
}

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
function sleep(ms) {
  Atomics.wait(sleepBuf, 0, 0, ms);
}
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

export function withLock(fn, { timeoutMs = 15000 } = {}) {
  const dir = ensureDir(stateDir());
  const lockFile = path.join(dir, 'state.lock');
  const start = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lockFile, 'wx', 0o600);
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let text;
      try {
        text = fs.readFileSync(lockFile, 'utf8');
      } catch (er) {
        if (er.code === 'ENOENT') continue; // released between our attempt and our read
        throw er;
      }
      const holder = Number(text);
      let stale = false;
      if (text.trim() && Number.isInteger(holder) && holder > 0) stale = !pidAlive(holder);
      else {
        // empty or garbage: a holder may be mid-write, so only an old file counts as stale
        try {
          stale = Date.now() - fs.statSync(lockFile).mtimeMs > 2000;
        } catch {}
      }
      if (stale) {
        try {
          if (fs.readFileSync(lockFile, 'utf8') === text) fs.unlinkSync(lockFile);
        } catch {}
        continue;
      }
      if (Date.now() - start > timeoutMs) throw new Error('state lock timeout');
      sleep(5);
    }
  }
  try {
    return fn();
  } finally {
    try {
      fs.unlinkSync(lockFile);
    } catch {}
  }
}

export function stateFile() {
  return path.join(stateDir(), 'state.json');
}

export function loadState() {
  const s = readJson(stateFile(), null);
  if (!s) return emptyState();
  if (s.schemaVersion > SCHEMA_VERSION) throw new Error(`state.json is schema ${s.schemaVersion}, newer than this code (${SCHEMA_VERSION})`);
  return { ...emptyState(), ...s, notesSeen: s.notesSeen || 0 }; // a state saved before the notes has seen none
}

// Every read-modify-write goes through here.
export function updateState(fn) {
  return withLock(() => {
    const state = loadState();
    const out = fn(state);
    writeJsonAtomic(stateFile(), state);
    return out;
  });
}

// A job whose posting changed after its review, until a rank of the current text.
export const reviewStale = (j) => j.reviewAgain === true || (Boolean(j.reviewedHash) && j.reviewedHash !== j.hash);

export function applyOp(state, op) {
  const g = graph();
  if (!op || !g.ops.includes(op.op)) throw new Error(`unknown op: ${op && op.op}`);
  const job = op.key ? state.jobs[op.key] : null;
  if (op.key && !job && op.op !== 'contact') throw new Error(`unknown job: ${op.key}`);
  switch (op.op) {
    case 'rank':
      if (typeof op.fit !== 'number' || op.fit < 0 || op.fit > 100) throw new Error('rank needs fit 0..100');
      if (!MARKS.includes(op.mark)) throw new Error('rank needs mark "fit" or "possible" (a job that does not fit is a transition to skipped with a reason)');
      if (op.mark === 'possible' && !String(op.line || '').trim()) throw new Error('a possible job names its doubts in line');
      // The titles of the people on this job's own team, for the contact search: the check judges them from the posting.
      if (op.contactTitles !== undefined && !(Array.isArray(op.contactTitles) && op.contactTitles.length >= 1 && op.contactTitles.length <= CONTACT_TITLES_MAX && op.contactTitles.every((x) => typeof x === 'string' && x.trim() && x.trim().length <= 60))) throw new Error(`rank contactTitles is 1 to ${CONTACT_TITLES_MAX} job titles of up to 60 characters`);
      job.fit = op.fit;
      job.mark = op.mark;
      job.fitLine = String(op.line || '').slice(0, 200);
      job.contactTitles = op.contactTitles ? [...new Set(op.contactTitles.map((x) => x.trim()))] : null;
      // The place verdict and the exact place list it was judged against; a new rank replaces both, so an old verdict never outlives it.
      if (op.placeFit !== undefined && !['yes', 'no', 'unsure'].includes(op.placeFit)) throw new Error('rank placeFit must be yes, no or unsure');
      if (op.placeFitFor !== undefined && !(Array.isArray(op.placeFitFor) && op.placeFitFor.every((x) => typeof x === 'string'))) throw new Error('rank placeFitFor must be the list of places the verdict was judged against');
      job.placeFit = op.placeFit || null;
      job.placeFitFor = op.placeFitFor || null;
      // The review covers the text it read: the `rev` that `J review show` gave with the job (applyOps drops a rank of an older
      // text). A job due again takes a rank only with its `rev`.
      if (op.rev !== undefined && !(typeof op.rev === 'string' && op.rev.trim())) throw new Error('rank rev must be the rev that J review show gave');
      if (op.rev === undefined && reviewStale(job)) throw new Error(`rank of ${op.key} needs the rev that J review show gave with it: its posting changed since its last review`);
      job.reviewedHash = job.hash;
      delete job.reviewAgain;
      // The time of the first check, kept through any later review: the first-run pick reads it to tell a job the person could see in
      // the pick from one a later search found.
      job.checkedAt ||= new Date().toISOString();
      break;
    case 'titles':
      // The contact lookup's titles for a job's own team: nothing else changes, so a review that is due stays due.
      if (!(Array.isArray(op.contactTitles) && op.contactTitles.length >= 1 && op.contactTitles.length <= CONTACT_TITLES_MAX && op.contactTitles.every((x) => typeof x === 'string' && x.trim() && x.trim().length <= 60))) throw new Error(`titles needs contactTitles: 1 to ${CONTACT_TITLES_MAX} titles of at most 60 characters`);
      job.contactTitles = [...new Set(op.contactTitles.map((x) => x.trim()))];
      break;
    case 'warn':
      if (op.hold !== undefined && typeof op.hold !== 'boolean') throw new Error('warn hold must be true or false');
      job.warnings = [...new Set([...(job.warnings || []), String(op.warning).slice(0, 120)])];
      // hold: the review judged this warning one the person sees before any unattended submit
      if (op.hold === true) job.holdWarnings = [...new Set([...(job.holdWarnings || []), String(op.warning).slice(0, 120)])];
      break;
    case 'layoff': {
      // The layoff search of a job in a set of 10 is done. A found layoff or freeze is a warning with hold, so the job never goes unattended.
      if (op.warning !== undefined && !String(op.warning).trim()) throw new Error('layoff warning must be text, or left out when nothing was found');
      if (op.warning) applyOp(state, { op: 'warn', key: op.key, warning: op.warning, hold: true });
      delete job.layoffDue;
      job.layoffCheckedAt = new Date().toISOString();
      break;
    }
    case 'transition': {
      const allowed = g.transitions[job.status] || [];
      if (!g.statuses.includes(op.to) || !allowed.includes(op.to)) throw new Error(`illegal transition ${job.status} -> ${op.to} for ${op.key}${job.status === 'new' ? '' : ': a job that is already reviewed or further gets a rank op and any warn op it needs, never a transition (mark it possible and name the reason in line)'}`);
      if (op.to === 'shortlisted' && awaitsKeep(state, job)) throw new Error(`${job.company}, ${job.title} waits for the person to keep it (J keep ${op.key}); nothing is prepared before that`);
      job.status = op.to;
      bump(job);
      job.statusAt = op.at || new Date().toISOString();
      // A fit job that enters a set of 10 gets its layoff search before it is prepared (a `layoff` op ends it). So does a possible job
      // the person kept: their keep is the yes that references/review.md waits for.
      if (op.to === 'shortlisted' && (job.mark === 'fit' || job.kept) && !job.layoffCheckedAt) job.layoffDue = true;
      if (op.to === 'submitted') { job.fillReady = null; job.submitNow = null; job.inFlight = null; }
      if (op.to === 'skipped') job.skipReason = String(op.reason || 'no reason given').slice(0, 160);
      if (op.to === 'submitted') {
        state.applications.push({ key: job.key, companyKey: companyTitleKey(job), at: job.statusAt });
      }
      break;
    }
    case 'contact':
      // A contact needs a source link, how to reach them and one thing they care about. A likely person is shown only
      // when marked not confirmed. Never a guess, and never the YC company page or a fetched LinkedIn page.
      if (!op.sourceUrl || !/^https?:\/\//.test(op.sourceUrl)) throw new Error('a contact needs a source link');
      if (isYc(op.sourceUrl) && !/news\.ycombinator\.com\/user|hn:/.test(op.sourceUrl)) throw new Error('a Y Combinator page is not a contact source');
      if (!String(op.how || '').trim()) throw new Error('a contact needs how to reach them');
      if (!String(op.cares || '').trim()) throw new Error('a contact needs one thing they care about');
      if (op.basis === 'likely' && op.notConfirmed !== true) throw new Error('a likely person is shown only when marked not confirmed');
      if (op.channel !== undefined && !CHANNELS.includes(op.channel)) throw new Error(`a contact's channel is one of ${CHANNELS.join(', ')}`);
      (state.contacts[op.key] ||= []).push({ name: op.name, title: op.title, sourceUrl: op.sourceUrl, how: op.how, cares: op.cares, channel: op.channel || null, notConfirmed: op.notConfirmed === true, ...(typeof op.place === 'string' && op.place.trim() ? { place: op.place.trim().slice(0, 120) } : {}), ...(op.weak === true ? { weak: true } : {}) });
      break;
    case 'intro': {
      // An example intro for a contact who can be messaged. A draft, never sent. It fits its channel.
      const c = (state.contacts[op.key] || []).find((x) => x.name === op.name);
      if (!c) throw new Error('no such contact');
      if (!c.channel) throw new Error('a contact with no channel gets no intro');
      const text = String(op.text || '').trim();
      if (!text) throw new Error('an intro needs text');
      if (c.channel === 'email') {
        if (!String(op.subject || '').trim()) throw new Error('an email intro needs a subject line');
        if (text.split(/\s+/).length > 120) throw new Error('an email intro is about 120 words at most');
      } else if (text.length > 300) throw new Error('an X or LinkedIn intro is under 300 characters');
      // The draft check: `op.facts` is the profile's facts, set by the callers that have the profile. A contact made from a post has only a
      // username, so its greeting names no one.
      const bad = checkMessage(text, { channel: c.channel, profile: { facts: op.facts || {} }, record: recordOf({ name: c.fromPost ? '' : c.name, handles: c.fromPost ? [c.name] : [] }) });
      if (bad.length) throw new Error(`the intro is refused: ${bad.join('; ')}`);
      c.intro = { channel: c.channel, subject: c.channel === 'email' ? String(op.subject) : null, text, writtenAt: op.at || new Date().toISOString(), sources: [c.sourceUrl] };
      break;
    }
    case 'draft':
      job.drafts = { ...(job.drafts || {}), [op.field]: String(op.text) };
      break;
    case 'approve':
      if (!job.sheet || job.sheet.hash !== op.sheetHash) throw new Error('the yes must name this job and its current sheet hash');
      if (job.sheet.passed !== true) throw new Error('the yes needs a complete sheet that passed its check');
      state.approvals[op.key] = { sheetHash: op.sheetHash, at: op.at || new Date().toISOString() };
      break;
    case 'signal': {
      const k = op.kind + (op.reason ? `:${op.reason}` : '');
      state.signals.counts[k] = (state.signals.counts[k] || 0) + 1;
      break;
    }
  }
}


export function normLabel(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
export function companyTitleKey(job) {
  return `${normLabel(job.company)}|${normLabel(job.title)}`;
}

export function applyOps(ops) {
  return updateState((state) => {
    // A review of text that changed since it was read is superseded: none of that job's ops in the hand-in land (its rank, its
    // warnings, its transition), so a newer review stays and a job due for review stays due.
    const superseded = [...new Set((Array.isArray(ops) ? ops : []).filter((o) => o && o.op === 'rank' && typeof o.rev === 'string' && o.rev.trim() && state.jobs[o.key] && o.rev !== state.jobs[o.key].hash).map((o) => o.key))];
    const live = superseded.length ? ops.filter((o) => !(o && superseded.includes(o.key))) : ops;
    // validate the whole batch on a copy first, so a bad op lands nothing
    const copy = JSON.parse(JSON.stringify(state));
    for (const op of live) applyOp(copy, op);
    for (const op of live) applyOp(state, op);
    return { applied: live.length, ...(superseded.length ? { superseded, next: 'these jobs changed after the review read them: nothing of theirs was saved; J work lists any of them that still needs a review' } : {}) };
  });
}

export function view(state, { keys, limit = 30 } = {}) {
  const counts = {};
  for (const j of Object.values(state.jobs)) counts[j.status] = (counts[j.status] || 0) + 1;
  const pick = (j) => ({ key: j.key, title: j.title, company: j.company, status: j.status, mark: j.mark ?? null, fit: j.fit ?? null, parked: j.parked ? j.parked.reasons : null });
  let jobs = Object.values(state.jobs).filter((j) => !graph().terminal.includes(j.status));
  if (keys) jobs = keys.map((k) => state.jobs[k]).filter(Boolean);
  return {
    counts,
    jobs: jobs.slice(0, limit).map(pick),
    truncated: Math.max(0, jobs.length - limit),
    held: state.held,
    lease: state.lease,
    update: { status: state.update.status, waiting: state.update.waiting },
  };
}

// Keep state.json bounded over long runs without dropping a ledger entry, live jobs, or active offers/interviews. A pruned job's last
// status stays on its ledger entries, so an old application keeps its outcome after its job record is gone.
const PRUNE_STATUSES = new Set(['skipped', 'closed', 'rejected', 'withdrawn']);
const PRUNE_JOB_MS = 90 * 86400000;
// An ended job keeps the start and the end of its posting, 2,000 characters, until it is pruned: only a live job needs the whole text.
// Its hash stays, so a read of the same posting later is not a change.
const ENDED_TEXT_KEEP = 2000;
// Each side, so that the two sides and the " ... " between them fit the cap and a later compaction leaves the text alone.
const ENDED_SIDE = Math.floor((ENDED_TEXT_KEEP - 5) / 2);
const PRUNE_POST_MS = 30 * 86400000;
const MAX_HN_SEEN = 2000;
const MAX_LOG_ENTRIES = 500;
export function compactState(state, now = Date.now()) {
  let jobsPruned = 0;
  let postsPruned = 0;
  let hnTrimmed = 0;
  const prunedKeys = new Set();
  // A lead keeps the whole post only while it waits for its intro.
  for (const l of state.leads || []) if (l && l.status !== 'new' && 'postText' in l) delete l.postText;
  for (const [key, j] of Object.entries(state.jobs || {})) {
    if (!j || !PRUNE_STATUSES.has(j.status)) continue;
    if (!j.appliedImport && typeof j.desc === 'string' && j.desc.length > ENDED_TEXT_KEEP) j.desc = `${j.desc.slice(0, ENDED_SIDE).trimEnd()} ... ${j.desc.slice(-ENDED_SIDE).trimStart()}`;
    const ts = Date.parse(j.statusAt || j.lastSeen || j.firstSeen || '');
    if (!Number.isFinite(ts) || now - ts <= PRUNE_JOB_MS) continue;
    for (const a of state.applications || []) if (a.key === key && a.source !== 'import') a.status = j.status;
    delete state.jobs[key];
    prunedKeys.add(key);
    jobsPruned++;
  }
  if (prunedKeys.size) {
    for (const key of prunedKeys) {
      if (state.approvals) delete state.approvals[key];
      if (state.contacts) delete state.contacts[key];
      for (const map of [state.shown, state.notified]) {
        if (!map) continue;
        for (const prefix of ['park:', 'yes:', 'fill:']) delete map[`${prefix}${key}`];
      }
    }
    if (Array.isArray(state.contactsRequested)) {
      state.contactsRequested = state.contactsRequested.filter((k) => !prunedKeys.has(k));
    }
  }
  if (Array.isArray(state.posts)) {
    const before = state.posts.length;
    state.posts = state.posts.filter((p) => {
      if (!p || p.status === 'new') return true;
      const ts = Date.parse(p.reviewedAt || p.seenAt || p.at || p.postedAt || '');
      return !Number.isFinite(ts) || now - ts <= PRUNE_POST_MS;
    });
    postsPruned = before - state.posts.length;
  }
  if (state.hn && Array.isArray(state.hn.seen) && state.hn.seen.length > MAX_HN_SEEN) {
    hnTrimmed = state.hn.seen.length - MAX_HN_SEEN;
    state.hn.seen = state.hn.seen.slice(-MAX_HN_SEEN);
  }
  for (const k of ['wakes', 'runs', 'handouts']) {
    if (Array.isArray(state[k]) && state[k].length > MAX_LOG_ENTRIES) state[k] = state[k].slice(-MAX_LOG_ENTRIES);
  }
  state.lastCompactAt = new Date(now).toISOString();
  return { jobsPruned, postsPruned, hnTrimmed };
}


// ---- the writing ledger -------------------------------------------------------------------------------------------------------------
// One entry for each writer round: who wrote it (`neon` or `opus`), the counts of answers and intros, the settled cost of a Neon round in cents
// (null when it was not read), and the cause when Opus wrote a round that the paid writer was meant to. The money asks and the report read it.
const WRITING_KEEP_MS = 60 * 86400000;
const WRITING_MAX = 300;
export function recordWriting(state, { writer, answers = 0, applications = 0, intros = 0, cents = null, fallback = null }, now = Date.now()) {
  const w = (state.writing ||= { rounds: [] });
  w.rounds.push({ at: new Date(now).toISOString(), writer, answers, applications, intros, cents, fallback, reported: false });
  w.rounds = w.rounds.filter((r) => now - Date.parse(r.at) <= WRITING_KEEP_MS).slice(-WRITING_MAX);
  return w.rounds[w.rounds.length - 1];
}
export function writingWeek(state, now = Date.now()) {
  const sum = { opus: { rounds: 0, answers: 0, applications: 0, intros: 0 }, neon: { rounds: 0, answers: 0, applications: 0, intros: 0, cents: 0 } };
  for (const r of ((state.writing || {}).rounds || [])) {
    if (now - Date.parse(r.at) > 7 * 86400000 || !sum[r.writer]) continue;
    sum[r.writer].rounds += 1;
    sum[r.writer].answers += r.answers || 0;
    sum[r.writer].applications += r.applications || 0;
    sum[r.writer].intros += r.intros || 0;
    if (r.writer === 'neon') sum.neon.cents += r.cents || 0;
  }
  return sum;
}
