// The board: a local page for the person, beside the chat. It reads the state through these libs and runs every change as a J
// command, so a click passes the same checks, locks and batch refusals as the same words in chat. Only an approval writes here, and
// only to bind the yes to the application the page showed (approvalShown); `J approve` records the yes itself.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { graph } from './graph.mjs';
import { SKILL_DIR, ensureDir, readJson, stateDir, writeJsonAtomic } from './paths.mjs';
import { byMarkThenScore, loadState, updateState } from './store.mjs';
import { readProfile } from './watcher.mjs';
import { watcherStatus } from './lease.mjs';
import { applyPathOf, unattendedNeedsYes } from './apply.mjs';
import { openUrlOf } from './open.mjs';
import { itemVersion, markShown } from './work.mjs';
import { liveRules, loadOverlay } from './overlay.mjs';
import { frequencyOf, intervalWords } from './schedule.mjs';
import { loadPrefs } from './prefs.mjs';

const DAY = 86400000;
const OPEN = ['new', 'reviewed', 'shortlisted', 'prepared', 'apply_ready'];
const SENT = ['submitted', 'confirmed', 'interview', 'offer', 'rejected', 'withdrawn'];
const PERSON_HELD = ['chrome_disconnected', 'no_chrome_tools', 'stopped'];
export const PAGE = path.join(SKILL_DIR, 'board', 'board.html');
const seenFile = () => path.join(stateDir(), 'board.json');

// The reason words a skip starts with (references/review.md), keyed by the page's chips.
export const SKIP_REASONS = { work: 'work', level: 'level', place: 'place', pay: 'pay', company: 'company', closed: 'closed', notjob: 'not a job' };
const OUTCOMES = ['reply', 'interview', 'rejected', 'offer', 'no_reply', 'withdrawn'];
const MODES = { attended: 'ask', fill_only: 'fill', open_only: 'open', auto_no_new: 'auto', auto_write: 'auto' };
const FREQUENCIES = ['every 3 hours', 'twice_daily', 'daily', 'weekly'];

const modeOf = (profile) => MODES[profile.applyMode] || 'ask';
const placeOf = (j) => {
  const at = [j.city, j.region].filter(Boolean).join(', ') || j.country || '';
  return j.remote ? (at ? `${at}, or remote` : 'Remote') : at;
};
const srcOf = (tag) => (tag === 'new_writing' ? 'me' : tag === 'answer' ? 'you' : 'saved');
const valueOf = (f) => (f.tag === 'upload' ? 'Your resume' : f.tag === 'ack' ? 'Checked' : String(f.value ?? ''));
const fieldsOf = (j) => ((j.sheet && j.sheet.fields) || []).map((f) => ({ label: f.label, value: valueOf(f), src: srcOf(f.tag) }));
const siteOf = (j) => ((j.siteLinks || [])[0] || {}).site || null;
const live = (j) => !graph().terminal.includes(j.status);
// The same test as the report: a yes is needed only when the mode asks for one.
const yesNeeded = (state, profile, j) => !state.approvals[j.key] && !j.fillOnly && !['fill_only', 'open_only'].includes(profile.applyMode) && (!String(profile.applyMode || '').startsWith('auto') || unattendedNeedsYes(j));
const isReady = (state, profile, j) => ((j.status === 'apply_ready' && j.sheet) || (j.status === 'prepared' && j.awaitingApproval && j.sheet)) && j.employerPosting && live(j) && yesNeeded(state, profile, j);

function card(j) {
  return {
    key: j.key, company: j.company, title: j.title, mark: j.mark || null, fitLine: j.fitLine || '', hash: j.sheet.hash,
    fresh: (j.sheet.fields || []).filter((f) => f.tag === 'new_writing').map((f) => ({ label: f.label, value: String(f.value ?? '') })),
    fields: fieldsOf(j),
  };
}

// What waits on the person, in a fixed order: the paused loop, approvals, missing facts, the where choice, filled forms, follow-ups,
// job-site applications, pages to open, and stopped jobs. Each item comes from the state; none is made up by the page.
export function asksOf(state, profile, now = Date.now()) {
  const items = [];
  const jobs = Object.values(state.jobs).sort(byMarkThenScore);
  const held = (state.held || []).filter((h) => PERSON_HELD.includes(h.reason));
  if (held.length) items.push({ id: 'paused', kind: 'paused', reason: held[0].reason, detail: held[0].detail || null });
  const approve = [];
  const later = { fact: [], where: [], filled: [], follow: [], site: [], open: [], stop: [] };
  for (const j of jobs) {
    if (!live(j)) {
      continue;
    }
    const base = { key: j.key, company: j.company, title: j.title };
    const path = applyPathOf(j, profile);
    if (isReady(state, profile, j) && path !== 'site') {
      if (path === 'ask') later.where.push({ id: `where:${j.key}`, kind: 'where', ...base, site: siteOf(j) });
      else if (j.awaitingApproval && (j.missingFacts || []).length) {
        const open = (j.sheet.unanswered || []);
        later.fact.push({ id: `fact:${j.key}`, kind: 'fact', ...base, facts: open.filter((u) => u.factKey).map((u) => ({ name: u.factKey, label: u.label, options: u.options || [] })), inChat: open.filter((u) => !u.factKey).map((u) => u.label) });
      } else if (j.sheet.passed) approve.push(card(j));
      continue;
    }
    if (j.fillReady) { later.filled.push({ id: `filled:${j.key}`, kind: 'filled', ...base }); continue; }
    if (j.status === 'submitted' && !j.followUpAsked && now - Date.parse(j.statusAt) > graph().followUpDays * DAY) {
      later.follow.push({ id: `follow:${j.key}`, kind: 'follow', ...base, at: j.statusAt });
      continue;
    }
    if ((j.siteLinks || []).length && path === 'site' && OPEN.includes(j.status)) {
      if (!j.siteShownAt && (j.sheet || !j.employerPosting)) later.site.push({ id: `site:${j.key}`, kind: 'site', step: 1, ...base, site: siteOf(j) });
      else if (j.siteShownAt && j.siteAskedV !== itemVersion(j)) later.site.push({ id: `site:${j.key}`, kind: 'site', step: 2, ...base, site: siteOf(j) });
      continue;
    }
    if (OPEN.includes(j.status) && openUrlOf(j, profile)) {
      later.open.push({ id: `open:${j.key}`, kind: 'open', step: j.openedAt ? 2 : 1, ...base, mode: modeOf(profile), why: (j.parked && j.parked.reasons[0]) || null });
      continue;
    }
    if (j.parked && !j.parked.reasons.every((r) => ['writing_needs_yes', 'needs_facts'].includes(r))) later.stop.push({ id: `stop:${j.key}`, kind: 'stop', ...base, why: j.parked.reasons[0] });
  }
  if (approve.length) items.push({ id: 'approve', kind: 'approve', jobs: approve });
  for (const k of ['fact', 'where', 'filled', 'follow', 'site', 'open', 'stop']) items.push(...later[k]);
  return items;
}

// The jobs that wait for the person's yes or answer: the approvals, the missing facts and the where choices.
const waitingKeys = (asks) => new Set(asks.flatMap((x) => (x.kind === 'approve' ? x.jobs.map((c) => c.key) : ['fact', 'where'].includes(x.kind) ? [x.key] : [])));

// Where an application stands, as one word the page turns into a line.
function stageOf(state, profile, j, readyKeys) {
  if (j.status === 'skipped') return 'skipped';
  if (j.status === 'closed') return 'closed';
  if (SENT.includes(j.status)) return j.status;
  if (j.status === 'apply_ready' && state.approvals[j.key]) return 'approved';
  if (j.fillReady) return 'filled';
  if (readyKeys.has(j.key)) return 'waiting';
  if (['shortlisted', 'prepared', 'apply_ready'].includes(j.status)) return 'preparing';
  if (j.status === 'stopped' || j.parked) return 'stopped';
  return null;
}

function rowOf(state, profile, j, readyKeys, since) {
  return {
    key: j.key, title: j.title, company: j.company, place: placeOf(j), pay: j.salary || null, posted: j.posted || null,
    mark: j.mark || null, fitLine: j.fitLine || '', warnings: j.warnings || [], status: j.status, statusAt: j.statusAt || null,
    stage: stageOf(state, profile, j, readyKeys), skipReason: j.skipReason || null, site: applyPathOf(j, profile) === 'site' ? siteOf(j) : null,
    isNew: Boolean(since && j.firstSeen && Date.parse(j.firstSeen) >= Date.parse(since)),
  };
}

// Applications: each sent job once, newest first. An application whose job is gone keeps its company from the record.
function appsOf(state, profile) {
  const seen = new Map();
  for (const a of state.applications || []) seen.set(a.key, a);
  return [...seen.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).map((a) => {
    const j = state.jobs[a.key];
    const [co, ti] = String(a.companyKey || '|').split('|');
    return {
      key: a.key, company: j ? j.company : co, title: j ? j.title : ti, at: a.at, status: j ? j.status : 'submitted',
      via: j && j.applied && j.applied.via === 'site' ? j.applied.site || siteOf(j) : null, byPerson: a.source === 'person' || a.source === 'import',
    };
  });
}

export function boardView({ state = loadState(), profile = readProfile(), overlay = loadOverlay(), prefs = loadPrefs(), since = null, now = Date.now() } = {}) {
  const asks = asksOf(state, profile, now);
  const readyKeys = waitingKeys(asks);
  const jobs = Object.values(state.jobs).sort(byMarkThenScore).map((j) => rowOf(state, profile, j, readyKeys, since));
  const apps = appsOf(state, profile);
  const ws = watcherStatus(state, now);
  const freq = frequencyOf(profile);
  return {
    since,
    loop: { running: ws.running, everRan: Boolean(state.watcherEver) },
    mode: modeOf(profile),
    asks, jobs, apps,
    settings: {
      applyMode: profile.applyMode || 'attended',
      unattended: profile.unattended || null,
      frequency: typeof freq === 'string' ? freq : null, frequencyWords: intervalWords(freq),
      search: profile.search ? { role: profile.search.role, place: profile.search.place || '', remote: profile.search.remote === true } : null,
      note: prefs.note || '',
      facts: Object.entries(profile.facts || {}).filter(([, v]) => typeof v === 'string' || typeof v === 'number').map(([name, value]) => ({ name, value: String(value) })),
      watch: (profile.watch || []).map((w) => (typeof w === 'string' ? w : w.name || w.company || w.board || '')).filter(Boolean),
      never: liveRules(overlay).filter((r) => r.effect === 'exclude_company').map((r) => String(r.value || r.words)),
    },
  };
}

// One job in full: the row, the answers on its form, and the people the skill found for it.
export function jobDetail(key, { state = loadState(), profile = readProfile() } = {}) {
  const j = state.jobs[key];
  if (!j) return null;
  const asks = asksOf(state, profile);
  const readyKeys = waitingKeys(asks);
  const url = [j.employerPosting && j.employerPosting.url, j.url].find((u) => /^https?:\/\//.test(String(u || ''))) || null;
  return {
    ...rowOf(state, profile, j, readyKeys, null),
    url, hash: j.sheet ? j.sheet.hash : null,
    // No employer form: the facts the profile holds, as `J site show` prints them, so a job-site application has answers to copy.
    fields: j.sheet ? fieldsOf(j) : Object.entries(profile.facts || {}).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => ({ label: k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), value: v, src: 'saved' })), applied: j.applied || null, firstSeen: j.firstSeen || null,
    contacts: (state.contacts[key] || []).map((c) => ({ name: c.name, title: c.title || '', how: c.how || '', notConfirmed: c.notConfirmed === true, intro: c.intro ? c.intro.text : null })),
  };
}

// "Since your last visit" counts from the visit before this one. Opening the board again within the hour keeps the same start, so a
// reload never wipes the news.
const VISIT_GAP_MS = 3600000;
export function lastSeen({ touch = false, now = Date.now() } = {}) {
  const f = readJson(seenFile(), {});
  const fresh = f.seenAt && now - Date.parse(f.seenAt) < VISIT_GAP_MS;
  const since = fresh ? f.prevAt || null : f.seenAt || null;
  if (touch) { ensureDir(stateDir()); writeJsonAtomic(seenFile(), { seenAt: new Date(now).toISOString(), prevAt: since }); }
  return since;
}

// ---- actions: each one is a J command line, or a short fixed sequence of them --------------------------------------------------
const isKey = (k) => typeof k === 'string' && k.length < 2000 && Boolean(loadState().jobs[k]);
const isText = (s, max = 4000) => typeof s === 'string' && s.trim() !== '' && s.length <= max && !s.startsWith('--');
const refuse = (error, why = 'refused') => ({ code: 4, json: { error, why } });

// The yes is for the application the page showed. The hash must match; the board's own edits go in with the new answers' approval;
// then the values must be what the person saw, and only then is approvalShown set and `J approve` run.
async function approveFlow(b, J) {
  const job = loadState().jobs[b.key];
  if (!job || !job.sheet) return refuse('This application is not ready any more.', 'gone');
  if (job.sheet.hash !== b.hash) return refuse('This application changed after the board showed it. Look at it again.', 'changed');
  const edits = b.edits || {};
  const fresh = new Set(job.sheet.fields.filter((f) => f.tag === 'new_writing').map((f) => f.label));
  for (const l of Object.keys(edits)) if (!fresh.has(l)) return refuse(`Only a new answer can be edited here: ${l}`, 'bad_edit');
  const want = new Map(job.sheet.fields.map((f) => [f.label, Object.hasOwn(edits, f.label) ? edits[f.label] : f.value]));
  if (fresh.size) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-board-'));
    const file = path.join(dir, 'edits.json');
    fs.writeFileSync(file, JSON.stringify(edits), { mode: 0o600 });
    try {
      const w = await J(['writing', 'approve', b.key, '--edits', file]);
      if (w.code) return w;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const bound = updateState((s) => {
    const j = s.jobs[b.key];
    const same = j && j.sheet && j.sheet.fields.length === want.size && j.sheet.fields.every((f) => want.has(f.label) && String(want.get(f.label)) === String(f.value));
    if (!same) return false;
    j.approvalShown = { hash: j.sheet.hash, at: new Date().toISOString() };
    markShown(s, [`yes:${b.key}`]);
    return true;
  });
  if (!bound) return refuse('This application changed after the board showed it. Look at it again.', 'changed');
  return J(['approve', b.key]);
}

async function skipFlow(b, J) {
  const st = loadState();
  const job = st.jobs[b.key];
  if (!job || !['new', 'reviewed', 'shortlisted', 'prepared', 'apply_ready', 'stopped'].includes(job.status)) return refuse('This job can no longer be skipped.', 'status');
  if (st.approvals[b.key]) { const w = await J(['approve', b.key, '--withdraw']); if (w.code) return w; }
  const reason = b.reason ? `${SKIP_REASONS[b.reason]}: the person said not for me on the board` : 'the person skipped it on the board';
  // A ready job goes back to prepared first: the graph has no step from apply_ready to skipped.
  const ops = [...(job.status === 'apply_ready' ? [{ op: 'transition', key: b.key, to: 'prepared' }] : []), { op: 'transition', key: b.key, to: 'skipped', reason }];
  return J(['ops', JSON.stringify(ops)]);
}

export const ACTIONS = {
  approve: { ok: (b) => isKey(b.key) && typeof b.hash === 'string' && (b.edits === undefined || (b.edits && typeof b.edits === 'object' && !Array.isArray(b.edits) && Object.values(b.edits).every((v) => isText(v)))), run: approveFlow },
  withdraw: { ok: (b) => Array.isArray(b.keys) && b.keys.length > 0 && b.keys.length <= 200 && b.keys.every(isKey), run: (b, J) => J(['approve', ...b.keys, '--withdraw']) },
  skip: { ok: (b) => isKey(b.key) && (b.reason === undefined || Object.hasOwn(SKIP_REASONS, b.reason)), run: skipFlow },
  outcome: { ok: (b) => isKey(b.key) && OUTCOMES.includes(b.status), run: (b, J) => J(['outcome', b.key, '--status', b.status]) },
  open: { ok: (b) => isKey(b.key), run: (b, J) => J(['open', b.key]) },
  siteShow: { ok: (b) => isKey(b.key), run: (b, J) => J(['site', 'show', b.key]) },
  siteApplied: { ok: (b) => isKey(b.key) && ['yes', 'not_yet', 'skip'].includes(b.answer), run: (b, J) => J(['site', 'applied', b.key, b.answer]) },
  submitted: { ok: (b) => isKey(b.key), run: (b, J) => J(['submitted', b.key]) },
  where: { ok: (b) => isKey(b.key) && ['employer', 'site'].includes(b.via), run: (b, J) => J(['approve', b.key, '--via', b.via]) },
  facts: { ok: (b) => isKey(b.key) && b.facts && typeof b.facts === 'object' && Object.keys(b.facts).length > 0 && Object.entries(b.facts).every(([k, v]) => /^[a-z][a-z0-9_]{0,59}$/.test(k) && isText(v, 500)), run: (b, J) => J(['approve', b.key, '--facts', JSON.stringify(b.facts)]) },
  retry: { ok: (b) => isKey(b.key), run: (b, J) => J(['unpark', b.key]) },
  factSet: { ok: (b) => typeof b.name === 'string' && /^[a-z][a-z0-9_]{0,59}$/.test(b.name) && b.name !== 'account' && isText(b.value, 500), run: (b, J) => J(['fact', 'set', b.name, b.value]) },
  mode: { ok: (b) => ['attended', 'fill_only', 'open_only'].includes(b.mode), run: (b, J) => J(['profile', 'set', JSON.stringify({ applyMode: b.mode })]) },
  frequency: { ok: (b) => FREQUENCIES.includes(b.value), run: (b, J) => J(['frequency', 'set', ...b.value.split(' ')]) },
};

export function runJ(jobsPath, args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [jobsPath, ...args], { env: process.env, timeout: 120000, maxBuffer: 16 << 20 }, (err, stdout) => {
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
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 65536) return send(res, 413, { error: 'too large' }); }
      let body;
      try { body = JSON.parse(raw); } catch { return send(res, 400, { error: 'not JSON' }); }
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
