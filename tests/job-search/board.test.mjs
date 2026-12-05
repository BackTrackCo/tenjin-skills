import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JOBS, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const board = await import(`${S}board.mjs`);
const { readProfile } = await import(`${S}watcher.mjs`);

const J = (...a) => runJobs(home, a);
const DAY = 86400000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const real = board.actionRunner((args) => board.runJ(JOBS, args));
const QUESTIONS = [
  { label: 'First Name', required: true, type: 'input_text' },
  { label: 'Resume/CV', required: true, type: 'input_file' },
  { label: 'Why do you want to work here?', required: true, type: 'textarea', maxLength: 400 },
];
const DRAFT = { 'Why do you want to work here?': 'I build the developer tools this team makes.' };

// A person with a saved profile and one job whose checked sheet waits for a yes. The sheet carries one new answer.
function setup(extra = []) {
  J('profile', 'set', JSON.stringify({ eeoText: 'Decline every voluntary demographic question.', referralList: { answeredAt: ago(DAY), words: 'none' }, resumePath: '/r.pdf', facts: { first_name: 'Ada', email: 'ada@example.test' }, applyMode: 'attended' }));
  const job = mkJob({ key: 'https://boards.greenhouse.io/quill/jobs/1', company: 'Quill', status: 'apply_ready', fit: 91, drafts: DRAFT });
  store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of [job, ...extra]) s.jobs[j.key] = j; });
  const qf = path.join(home, 'q.json');
  fs.writeFileSync(qf, JSON.stringify(QUESTIONS));
  assert.equal(J('sheet', 'build', job.key, '--questions', qf).code, 0);
  assert.equal(J('sheet', 'check', job.key).code, 0);
  return store.loadState().jobs[job.key];
}

test('the board lists what waits on the person in a fixed order, with a paused search first', () => {
  const late = mkJob({ key: 'https://boards.greenhouse.io/tide/jobs/2', company: 'Tidewater', status: 'submitted', statusAt: ago(20 * DAY), fit: 80 });
  const recent = mkJob({ key: 'https://boards.greenhouse.io/pebble/jobs/3', company: 'Pebble', status: 'submitted', statusAt: ago(3 * DAY), fit: 80 });
  const quill = setup([late, recent]);
  assert.ok(quill.status === 'apply_ready' && quill.sheet.passed, 'a checked sheet waits for a yes');
  store.updateState((s) => { s.held = [{ reason: 'chrome_disconnected', at: ago(0) }]; });
  const asks = board.asksOf(store.loadState(), readProfile());
  assert.deepEqual(asks.map((a) => a.kind), ['paused', 'approve', 'follow']);
  assert.deepEqual(asks.find((a) => a.kind === 'approve').jobs.map((j) => j.key), [quill.key]);
  assert.equal(asks.find((a) => a.kind === 'follow').key, late.key, 'a follow-up only after two weeks with no news');
});

test('a yes for a sheet that changed after the board showed it is refused, and nothing is approved', async () => {
  const job = setup();
  const r = await real({ action: 'approve', key: job.key, hash: 'stale' });
  assert.equal(r.code, 4);
  const s = store.loadState();
  assert.equal(s.approvals[job.key], undefined);
  assert.equal(s.jobs[job.key].approvalShown, undefined);
});

test('a yes with an edited new answer approves the text the person saw', async () => {
  const job = setup();
  const label = 'Why do you want to work here?';
  const r = await real({ action: 'approve', key: job.key, hash: job.sheet.hash, edits: { [label]: 'I use your product every day.' } });
  assert.equal(r.code, 0, JSON.stringify(r.json));
  const s = store.loadState();
  const j = s.jobs[job.key];
  assert.equal(j.sheet.fields.find((f) => f.label === label).value, 'I use your product every day.');
  assert.ok(s.approvals[job.key], 'the job is approved');
  assert.equal(j.approvalShown.hash, j.sheet.hash, 'the yes is bound to the edited sheet');
});

test('the board edits only new answers', async () => {
  const job = setup();
  const r = await real({ action: 'approve', key: job.key, hash: job.sheet.hash, edits: { 'First Name': 'Eve' } });
  assert.equal(r.code, 4);
  assert.equal(r.json.why, 'bad_edit');
  assert.equal(store.loadState().approvals[job.key], undefined);
});

test('skipping an approved, ready job takes the yes back and ends at skipped with the reason', async () => {
  const job = setup();
  assert.equal((await real({ action: 'approve', key: job.key, hash: job.sheet.hash })).code, 0);
  const r = await real({ action: 'skip', key: job.key, reason: 'pay' });
  assert.equal(r.code, 0, JSON.stringify(r.json));
  const s = store.loadState();
  assert.equal(s.jobs[job.key].status, 'skipped');
  assert.match(s.jobs[job.key].skipReason, /not for me on the board/);
  assert.equal(s.approvals[job.key], undefined);
});

test('taking back a yes says which jobs had already gone out, and leaves a sent job as it is', async () => {
  const sent = mkJob({ key: 'https://boards.greenhouse.io/harbor/jobs/4', company: 'Harbor', status: 'submitted', statusAt: ago(0), fit: 88 });
  const busy = mkJob({ key: 'https://boards.greenhouse.io/pebble/jobs/5', company: 'Pebble', status: 'apply_ready', fit: 85, inFlight: { at: ago(0), host: 'boards.greenhouse.io', mode: 'attended', submit: true, sheetHash: 'h' } });
  const quill = setup([sent, busy]);
  assert.equal((await real({ action: 'approve', key: quill.key, hash: quill.sheet.hash })).code, 0);
  store.updateState((s) => { for (const j of [sent, busy]) s.approvals[j.key] = { sheetHash: 'h', at: ago(0) }; });
  const r = await real({ action: 'withdraw', keys: [quill.key, sent.key, busy.key] });
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.deepEqual([r.json.revoked, r.json.alreadySent, r.json.inFlight], [[quill.key], [sent.key], [busy.key]]);
  assert.doesNotMatch(r.json.state, /Submitted: none/);
  const s = store.loadState();
  assert.equal(s.jobs[sent.key].status, 'submitted');
  assert.equal(s.approvals[quill.key], undefined);
  assert.equal(s.approvals[busy.key], undefined, 'the job a browser has loses its yes, so its last check says no');
  assert.equal(s.jobs[busy.key].inFlight, null);
});

test('an unknown action or a bad field never reaches the skill', async () => {
  const job = setup();
  const calls = [];
  const run = board.actionRunner(async (args) => { calls.push(args); return { code: 0, json: {} }; });
  for (const body of [
    { action: 'delete', key: job.key },
    { action: 'toString' },
    { action: 'outcome', key: job.key, status: 'hired' },
    { action: 'outcome', key: 'https://not.a.saved/job', status: 'interview' },
    { action: 'factSet', name: 'first_name', value: '--profile' },
    { action: 'factSet', name: 'account', value: 'x' },
    { action: 'mode', mode: 'auto' },
    { action: 'frequency', value: 'hourly' },
    { action: 'skip', key: job.key, reason: 'boring' },
  ]) assert.equal((await run(body)).code, 2, JSON.stringify(body));
  assert.deepEqual(calls, []);
});

test('the server answers only its own page: the token, the host and the origin are checked', async () => {
  setup();
  const b = await board.startBoard({ jobsPath: JOBS, port: 0, J: async () => ({ code: 0, json: {} }) });
  try {
    const base = `http://127.0.0.1:${b.port}`;
    const get = (p, headers = {}) => fetch(base + p, { headers });
    assert.match(b.url, /#t=/);
    assert.equal((await get('/')).status, 200);
    assert.equal((await get('/api/view')).status, 401);
    assert.equal((await get('/api/view', { 'x-board-token': 'x'.repeat(b.token.length) })).status, 401);
    const ok = await get('/api/view', { 'x-board-token': b.token });
    assert.equal(ok.status, 200);
    const tag = ok.headers.get('etag');
    assert.ok((await ok.json()).asks.length);
    assert.equal((await get('/api/view', { 'x-board-token': b.token, 'if-none-match': tag })).status, 304, 'an unchanged view is not sent again');
    assert.equal((await get('/api/view', { 'x-board-token': b.token, origin: 'https://evil.example' })).status, 403);
    // A DNS-rebound name reaches 127.0.0.1 with its own Host header.
    const rebound = await new Promise((resolve) => {
      import('node:http').then(({ default: http }) => http.get({ host: '127.0.0.1', port: b.port, path: '/api/view', headers: { host: `evil.example:${b.port}`, 'x-board-token': b.token } }, (res) => { res.resume(); resolve(res.statusCode); }));
    });
    assert.equal(rebound, 403);
    const post = await fetch(`${base}/api/act`, { method: 'POST', headers: { 'x-board-token': b.token, 'content-type': 'text/plain' }, body: '{"action":"mode","mode":"attended"}' });
    assert.equal(post.status, 415, 'a form post from another page cannot send JSON');
  } finally {
    b.server.close();
    await b.closed;
  }
});
