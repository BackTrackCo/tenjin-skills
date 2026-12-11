import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { JOBS, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const board = await import(`${S}board.mjs`);
const watcher = await import(`${S}watcher.mjs`);
const { readProfile } = watcher;
const lease = await import(`${S}lease.mjs`);
const { answersFile, loadAnswers } = await import(`${S}answers.mjs`);
const ap = await import(`${S}apply.mjs`);
const work = await import(`${S}work.mjs`);
const referral = await import(`${S}referral.mjs`);
const ss = await import(`${S}searchstate.mjs`);
const bs = await import(`${S}boardsearch.mjs`);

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
function setup(extra = [], { job: over = {}, profile = {}, questions = QUESTIONS, drafts = DRAFT, passes = true } = {}) {
  J('profile', 'set', JSON.stringify({ eeoText: 'Decline every voluntary demographic question.', referralList: { answeredAt: ago(DAY), words: 'none' }, resumePath: '/r.pdf', facts: { first_name: 'Ada', email: 'ada@example.test' }, applyMode: 'attended', ...profile }));
  const job = mkJob({ key: 'https://boards.greenhouse.io/quill/jobs/1', company: 'Quill', status: 'apply_ready', fit: 91, drafts, ...over });
  store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of [job, ...extra]) s.jobs[j.key] = j; });
  fs.rmSync(answersFile(), { force: true });
  const qf = path.join(home, 'q.json');
  fs.writeFileSync(qf, JSON.stringify(questions));
  assert.equal(J('sheet', 'build', job.key, '--questions', qf).code, 0);
  assert.equal(J('sheet', 'check', job.key).code, passes ? 0 : 4);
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
    { action: 'siteApplied', key: job.key, answer: 'skip' },
    { action: 'approve', key: job.key, hash: '' },
    { action: 'referral', step: 'remove', company: 'quill' },
    { action: 'referral', step: 'in', company: 'not listed' },
    { action: 'referral', step: 'in', company: 'toString' },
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

// ---- the review's findings at 1ec60a2 ----------------------------------------------------------------------------------------
const NO_RULES = { rules: [] };
// A referral list answered (none): Today shows the question until it is.
const LISTED = { referralList: { answeredAt: '2026-01-01T00:00:00.000Z', words: 'none' } };
const EMAIL_FIELD = { label: 'Email', value: 'ada@example.test', tag: 'fact', required: true };
const stateOf = (jobs, more = {}) => ({ ...store.emptyState(), jobs: Object.fromEntries(jobs.map((j) => [j.key, j])), ...more });
const readyJob = (i, over = {}) => mkJob({ key: `https://boards.greenhouse.io/co${i}/jobs/${i}`, company: `Co${i}`, status: 'apply_ready', fit: 80, sheet: { hash: `h${i}`, passed: true, fields: [EMAIL_FIELD] }, ...over });
const INDEED = [{ site: 'Indeed', url: 'https://www.indeed.com/viewjob?jk=abc' }];
const SENDING = (hash) => ({ at: ago(0), host: 'boards.greenhouse.io', mode: 'attended', submit: true, sheetHash: hash });

test('"Its own site" saves the choice alone: the job then waits for its own yes, with its application shown', async () => {
  const job = setup([], { job: { siteLinks: INDEED }, profile: { apply: { where: 'ask', source: 'person' } } });
  assert.equal(board.asksOf(store.loadState(), readProfile()).find((a) => a.key === job.key).kind, 'where');
  const r = await real({ action: 'where', key: job.key, via: 'employer' });
  assert.equal(r.code, 0, JSON.stringify(r.json));
  const s = store.loadState();
  assert.equal(s.approvals[job.key], undefined, 'the choice is not a yes');
  assert.deepEqual(board.asksOf(s, readProfile()).find((a) => a.kind === 'approve').jobs.map((c) => c.key), [job.key]);
});

const EMPLOYER_FIRST = { apply: { where: 'employer', source: 'person' } };
test('a switch to the job site after an employer yes drops that yes, and job detail shows the person\'s own steps', async () => {
  const job = setup([], { job: { siteLinks: INDEED }, profile: EMPLOYER_FIRST });
  assert.equal((await real({ action: 'approve', key: job.key, hash: job.sheet.hash })).code, 0);
  assert.equal(J('approve', job.key, '--via', 'site').code, 0, 'the switch, in chat');
  const st = store.loadState();
  assert.equal(st.approvals[job.key], undefined);
  assert.notEqual(board.boardView({ state: st, profile: readProfile() }).jobs.find((j) => j.key === job.key).stage, 'approved', 'Today does not say it goes out next round');
  const pg = await openPage(st, readProfile());
  await pg.click({ job: job.key });
  assert.ok(pg.button('Open on Indeed'));
});

test('a sheet rebuilt while the yes is on its way is refused, even when the rebuild cleared what the board showed', async () => {
  const job = setup();
  // A referral update rebuilds the sheet between the click and the command, as the review found.
  const run = board.actionRunner((args) => {
    if (args[0] === 'approve') store.updateState((s) => { const j = s.jobs[job.key]; j.sheet = { ...j.sheet, hash: 'rebuilt', fields: j.sheet.fields.map((f) => (f.label === 'First Name' ? { ...f, value: 'Eve' } : f)) }; delete j.approvalShown; });
    return board.runJ(JOBS, args);
  });
  const r = await run({ action: 'approve', key: job.key, hash: job.sheet.hash });
  assert.equal(r.code, 4, JSON.stringify(r.json));
  assert.equal(store.loadState().approvals[job.key], undefined);
  assert.deepEqual(loadAnswers().entries, [], 'no answer of the changed sheet was saved');
});

test('"Not for me" and a submit check that passes after the click never both win: the job stays where its result can be recorded', async () => {
  const job = setup();
  // Between the click and the skip, another tab gives the yes, the round hands the job to Chrome, and Chrome passes its last check.
  let check = null;
  const run = board.actionRunner((args) => {
    if (!check) {
      assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
      assert.equal(J('batch', 'open').code, 0);
      assert.equal(J('apply', 'next').code, 0);
      check = J('may-submit', job.key, job.sheet.hash);
    }
    return board.runJ(JOBS, args);
  });
  const r = await run({ action: 'skip', key: job.key, reason: 'pay' });
  assert.equal(check.code, 0, 'the submit check passed');
  assert.equal(store.loadState().jobs[job.key].status, 'apply_ready', 'the application Chrome may send can still be recorded');
  assert.deepEqual([r.code, r.json.why], [4, 'sending']);
});

test('under an auto mode Today lists every step that waits on the person, and sends the ones it cannot take to the chat', () => {
  const sheet = (over = {}) => ({ hash: 'h', passed: true, fields: [EMAIL_FIELD], unanswered: [], ...over });
  const fact = readyJob(11, { company: 'Quill', fit: 95, parked: { key: 'k', reasons: ['needs_facts'] }, sheet: sheet({ passed: false, unanswered: [{ label: 'Notice period', factKey: 'notice_period' }] }) });
  const writing = readyJob(12, { company: 'Pebble', fit: 95, placeFit: 'yes', placeFitFor: ['Berlin'], sheet: sheet({ fields: [EMAIL_FIELD, { label: 'Why us?', value: 'I use your tools every day.', tag: 'new_writing', required: true }] }) });
  const strong = readyJob(13, { company: 'Tidewater', fit: 95, firstSeen: ago(10 * DAY), sheet: sheet() });
  const state = stateOf([fact, writing, strong], { leads: [{ key: 'l1', channel: 'email', email: 'hi@pebble.test', emailFromPost: true, intro: { subject: 'Hello', text: 'Hi there.' }, status: 'new' }] });
  const profile = { applyMode: 'auto_no_new', facts: {}, referrals: { tidewater: { company: 'Tidewater', status: 'pending' } }, unattended: { hosts: ['*'], roles: ['engineer'], places: ['Berlin'], minScore: 80 } };
  // The hold a round puts on a new answer under "only saved answers", from the gate itself.
  const why = ap.jobFailure({ job: writing, state, profile, overlay: { rules: [], lessons: [] }, mode: 'unattended', now: Date.now() });
  assert.equal(why, 'new_answer_needs_yes');
  work.park(writing, [why]);
  const asks = board.asksOf(state, profile, Date.now(), NO_RULES);
  assert.equal(asks.find((a) => a.kind === 'approve'), undefined, 'nothing here takes a yes on the board');
  assert.deepEqual(asks.filter((a) => a.kind === 'fact').map((a) => [a.key, a.facts.map((f) => f.name)]), [[fact.key, ['notice_period']]]);
  assert.deepEqual(asks.filter((a) => a.kind === 'chat').map((a) => a.step).sort(), ['email_due', 'no_consent', 'referral_list', 'writing_needs_yes']);
  assert.deepEqual(asks.filter((a) => a.kind === 'referral').map((a) => [a.company, a.step]), [['Tidewater', 'ask']], 'the referral is a row of its own');
});

test('a held job’s referral is on Today with its message: Copy records the ask, the follow-up comes due, and It’s in releases the job', async (t) => {
  t.after(() => J('profile', 'set', JSON.stringify({ referrals: {} })));
  const job = readyJob(91, { company: 'Acme', title: 'Senior Backend Engineer', mark: 'fit', fit: 95, salary: '$150,000' });
  store.updateState((s) => { Object.assign(s, stateOf([job])); });
  assert.equal(J('profile', 'set', JSON.stringify({ applyMode: 'attended', ...LISTED, referrals: {} })).code, 0);
  assert.equal(J('referral', 'add', 'Acme', '--referrer', 'Jo Park', '--words', 'Jo Park can refer me at Acme').code, 0);
  // The page reads an auto mode; the referral steps run as J commands on the saved profile.
  const auto = () => ({ ...readProfile(), applyMode: 'auto_write', unattended: { hosts: ['*'], roles: ['engineer'], places: ['Berlin'], minScore: 70 } });
  let pg = null;
  pg = await openPage(store.loadState(), auto(), { act: async (body) => { const r = await real(body); pg.profile = auto(); pg.state = store.loadState(); return { code: r.code, result: r.json }; } });
  const text = J('referral', 'message', 'Acme').json.text;
  const refs = () => JSON.parse(JSON.stringify(pg.P.view().asks.filter((a) => a.kind === 'referral')));
  assert.deepEqual(refs().map((a) => [a.company, a.step, a.referrer, a.text]), [['Acme', 'ask', 'Jo Park', text]]);
  assert.ok(pg.html().includes('Ask Jo Park for a referral'));
  await pg.click({ go: 'jobs' });
  assert.ok(pg.html().includes('Waiting for your referral · Jo Park'), 'the row says what the job waits for');
  await pg.click({ job: job.key });
  assert.ok(pg.html().includes('Jo Park can refer you at Acme.') && pg.button('Copy message'));
  await pg.click({ go: 'settings' });
  assert.ok(pg.html().includes('Acme · Jo Park · waiting'));
  await pg.click({ go: 'today' });
  await pg.press('Copy message');
  assert.equal(pg.copied, text, 'the message is on the clipboard');
  assert.deepEqual(pg.sent.at(-1), { action: 'referral', step: 'asked', company: 'acme' });
  assert.ok(readProfile().referrals.acme.askedAt, 'the ask is recorded, so the follow-up clock starts');
  assert.match(pg.toast(), /Copied\. Send it to Jo however you like\./);
  assert.deepEqual(refs(), [], 'nothing to ask until the follow-up is due');
  // Nine days later the follow-up is due.
  const rec = readProfile().referrals.acme;
  assert.equal(J('profile', 'set', JSON.stringify({ referrals: { acme: { ...rec, askedAt: ago(9 * DAY), pendingAt: ago(9 * DAY) } } })).code, 0);
  pg.profile = auto();
  await pg.P.reload();
  assert.ok(pg.html().includes('Is your referral in?') && pg.html().includes('You asked Jo Park 9 days ago.'));
  await pg.press('It’s in');
  assert.deepEqual(pg.sent.at(-1), { action: 'referral', step: 'in', company: 'acme' });
  assert.equal(readProfile().referrals.acme.status, 'in');
  assert.notEqual(pg.P.view().jobs.find((j) => j.key === job.key).stage, 'referral', 'the job no longer waits for the referral');
});

test('a held job shows its referral at the step Today shows: the message until the ask, then It’s in, with Not yet once the follow-up is due; a second ask keeps the first time', async (t) => {
  t.after(() => J('profile', 'set', JSON.stringify({ referrals: {} })));
  // The person's own follow-up delay: Not yet says the days the server uses.
  const delay = J('rules', 'add', '--effect', 'referral_delay_days', '--value', '3', '--words', 'ask me again in 3 days').json.id;
  t.after(() => J('rules', 'remove', delay));
  const job = readyJob(92, { company: 'Acme', title: 'Senior Backend Engineer', mark: 'fit', fit: 95 });
  store.updateState((s) => { Object.assign(s, stateOf([job])); });
  assert.equal(J('profile', 'set', JSON.stringify({ applyMode: 'attended', ...LISTED, referrals: {} })).code, 0);
  assert.equal(J('referral', 'add', 'Acme', '--referrer', 'Jo Park', '--words', 'Jo Park can refer me at Acme').code, 0);
  let pg = null;
  pg = await openPage(store.loadState(), readProfile(), { act: async (body) => { const r = await real(body); pg.profile = readProfile(); pg.state = store.loadState(); return { code: r.code, result: r.json }; } });
  const WITHOUT = 'Apply without a referral for all Acme jobs';
  const buttons = () => ['Copy message', 'It’s in', 'Not yet', WITHOUT].filter((b) => pg.button(b));
  await pg.click({ job: job.key });
  assert.deepEqual(buttons(), ['Copy message', WITHOUT], 'not asked yet: the message to copy');
  await pg.press('Copy message');
  assert.deepEqual(pg.sent.at(-1), { action: 'referral', step: 'asked', company: 'acme' });
  const first = readProfile().referrals.acme;
  assert.ok(first.askedAt);
  assert.deepEqual(buttons(), ['It’s in', WITHOUT], 'asked: no second copy, and no follow-up before the delay');
  assert.ok(pg.html().includes('You asked Jo Park today.'));
  assert.equal(J('referral', 'asked', 'Acme').code, 0);
  const again = readProfile().referrals.acme;
  assert.deepEqual([again.askedAt, again.pendingAt], [first.askedAt, first.pendingAt], 'a second ask does not start the clock again');
  assert.equal(J('profile', 'set', JSON.stringify({ referrals: { acme: { ...again, askedAt: ago(9 * DAY), pendingAt: ago(9 * DAY) } } })).code, 0);
  pg.profile = readProfile();
  await pg.P.reload();
  await pg.click({ job: job.key });
  assert.deepEqual(buttons(), ['It’s in', 'Not yet', WITHOUT], 'the follow-up is due');
  assert.ok(pg.html().includes('You asked Jo Park 9 days ago.'));
  await pg.press('Not yet');
  assert.deepEqual(pg.sent.at(-1), { action: 'referral', step: 'notyet', company: 'acme' });
  assert.match(pg.toast(), /\b3 days\b/, 'the next follow-up in the person\'s own delay');
  assert.deepEqual(buttons(), ['It’s in', WITHOUT], 'Not yet waits for the next delay');
});
test('in an auto mode a job held for a yes says "Waits for your yes" in its row, in Applications and in its steps; an attended mode says "Needs your approval"', async () => {
  const auto = { applyMode: 'auto_write', ...LISTED, unattended: { hosts: ['*'], roles: ['engineer'], places: ['Berlin'], minScore: 70 } };
  const j = readyJob(87, { mark: 'possible', fit: 95 });
  const lines = async (profile) => {
    const pg = await openPage(stateOf([j]), profile);
    await pg.click({ go: 'jobs' });
    const row = unesc(/<span class="st attn">([^<]*)<\/span>/.exec(pg.html())[1]);
    await pg.click({ go: 'apps' });
    const app = unesc(/<button class="wrow [^"]*" data-job="[^"]*"><span>Co87<\/span><span>([^<]*)<\/span>/.exec(pg.html())[1]);
    await pg.click({ job: j.key });
    const step = unesc(/<li class="now"><span>([^<]*)<\/span>/.exec(pg.html())[1]);
    return [row, app, step];
  };
  assert.deepEqual(await lines(auto), ['Waits for your yes', 'Waits for your yes', 'Waits for your yes']);
  assert.deepEqual(await lines({ applyMode: 'attended', ...LISTED }), ['Needs your approval', 'Needs your approval', 'Needs your approval']);
});

test('the referral list shows on Today until it is answered: in an auto mode at once, in the other modes once the first report asked it, with no button', async () => {
  const asked = { start: { referralAskedAt: ago(0) } };
  for (const applyMode of ['attended', 'fill_only', 'open_only']) {
    assert.deepEqual(board.asksOf(stateOf([]), { applyMode }, Date.now(), NO_RULES), [], `${applyMode}: not before the first report`);
    assert.deepEqual(board.asksOf(stateOf([], asked), { applyMode }, Date.now(), NO_RULES).map((a) => a.id), ['chat:referral_list'], applyMode);
  }
  assert.deepEqual(board.asksOf(stateOf([]), { applyMode: 'auto_write' }, Date.now(), NO_RULES).map((a) => a.id).filter((id) => id === 'chat:referral_list'), ['chat:referral_list'], 'an auto mode waits for it at once');
  assert.deepEqual(board.asksOf(stateOf([], asked), { applyMode: 'attended', referralList: { answeredAt: ago(0), words: 'none' } }, Date.now(), NO_RULES), [], 'answered: gone');
  const first = await openPage(stateOf([]), { applyMode: 'attended' });
  assert.ok(first.html().includes('Looking for jobs') && !first.html().includes('Which companies can you get a referral at?'), 'a first run shows its steps');
  const pg = await openPage(stateOf([], asked), { applyMode: 'attended' });
  assert.ok(pg.html().includes('Which companies can you get a referral at?'));
  assert.equal(pg.button('Copy those words'), null, 'the answer is typed in chat');
});

test('in an attended mode a job whose referral is pending stays out of "Send these", takes no yes, and It’s in brings it back', async (t) => {
  t.after(() => J('profile', 'set', JSON.stringify({ referrals: {} })));
  const [held, other] = [readyJob(93, { company: 'Acme', firstSeen: ago(10 * DAY) }), readyJob(94, { company: 'Pebble' })];
  store.updateState((s) => { Object.assign(s, stateOf([held, other])); });
  assert.equal(J('profile', 'set', JSON.stringify({ applyMode: 'attended', ...LISTED, referrals: {} })).code, 0);
  assert.equal(J('referral', 'add', 'Acme', '--words', 'I can get a referral at Acme').code, 0);
  const rec = readProfile().referrals.acme;
  assert.equal(J('profile', 'set', JSON.stringify({ referrals: { acme: { ...rec, askedAt: ago(9 * DAY), pendingAt: ago(9 * DAY) } } })).code, 0);
  let pg = null;
  pg = await openPage(store.loadState(), readProfile(), { act: async (body) => { const r = await real(body); pg.profile = readProfile(); pg.state = store.loadState(); return { code: r.code, result: r.json }; } });
  const group = () => JSON.parse(JSON.stringify((pg.P.view().asks.find((a) => a.kind === 'approve') || { jobs: [] }).jobs.map((c) => c.key)));
  assert.deepEqual(group(), [other.key], 'only the job with no referral to wait for');
  assert.ok(pg.button('Send Pebble') && pg.html().includes('You asked for it 9 days ago.'));
  const stale = await real({ action: 'approve', key: held.key, hash: 'h93' });
  assert.deepEqual([stale.code, stale.json.why], [4, 'referral_pending'], 'a card drawn before the referral was listed takes no yes');
  await pg.press('It’s in');
  assert.deepEqual(pg.sent.at(-1), { action: 'referral', step: 'in', company: 'acme' });
  assert.deepEqual(group().sort(), [held.key, other.key].sort(), 'the job joins the approvals');
  assert.ok(pg.button('Send these 2'));
});

test('a held job whose referral follow-up is due asks on its row whether the referral is in, in the needs-you colour', async () => {
  const job = readyJob(98, { company: 'Acme', firstSeen: ago(10 * DAY) });
  const rec = { company: 'Acme', status: 'pending', referrer: 'Sam Lee', listedAt: ago(10 * DAY) };
  const row = async (r) => {
    const pg = await openPage(stateOf([job]), { applyMode: 'attended', ...LISTED, referrals: { acme: r } });
    await pg.click({ go: 'jobs' });
    const [, cls, t] = /<span class="st ([a-z]+)">([^<]*)<\/span>/.exec(pg.html());
    return [cls, unesc(t)];
  };
  assert.deepEqual(await row({ ...rec, askedAt: ago(9 * DAY), pendingAt: ago(9 * DAY) }), ['attn', 'Is your referral in?'], 'due');
  assert.deepEqual(await row({ ...rec, askedAt: ago(2 * DAY), pendingAt: ago(2 * DAY) }), ['mute', 'Waiting for your referral · Sam Lee'], 'not due yet');
});

test('Today asks whether a referral is in only after the person asked: with no ask on record the row keeps the message, and the chat follow-up still comes due', async () => {
  const job = readyJob(97, { company: 'Hooli', firstSeen: ago(10 * DAY) });
  const st = stateOf([job]);
  const rec = { company: 'Hooli', status: 'pending', listedAt: ago(10 * DAY) };
  const profile = (r) => ({ applyMode: 'attended', ...LISTED, referrals: { hooli: r } });
  const row = (r) => board.asksOf(st, profile(r), Date.now(), NO_RULES).find((a) => a.kind === 'referral');
  assert.equal(referral.referralWaiting(st, profile(rec), NO_RULES).due.length, 1, 'the chat follow-up comes due from the first planned job');
  assert.equal(row(rec).step, 'ask', 'the board keeps the message to copy');
  const pg = await openPage(st, profile(rec));
  assert.ok(pg.button('Copy message') && !pg.button('It’s in') && !pg.html().includes('Is your referral in?'));
  assert.equal(row({ ...rec, askedAt: ago(9 * DAY), pendingAt: ago(9 * DAY) }).step, 'due', 'asked 9 days ago: the follow-up');
});

test('a new answer held under "only saved answers" shows in the chat report, and its approval there ends the hold', () => {
  const job = setup([], { profile: { applyMode: 'auto_no_new' } });
  store.updateState((s) => { work.park(s.jobs[job.key], ['new_answer_needs_yes']); });
  assert.equal(board.asksOf(store.loadState(), readProfile()).find((a) => a.key === job.key).step, 'writing_needs_yes', 'Today sends the person to the chat');
  assert.match(J('report').stdout, new RegExp(DRAFT['Why do you want to work here?']), 'the chat shows the draft to approve');
  assert.equal(J('writing', 'approve', job.key).code, 0);
  const j = store.loadState().jobs[job.key];
  assert.equal(j.parked, null, 'nothing holds the job now');
  assert.ok(j.sheet.passed && !j.sheet.fields.some((f) => f.tag === 'new_writing'), 'the answer is a saved one, which this mode sends');
});

test('a form stopped at its read-back is not offered for a yes, and a failed answer writing is not a paused search', () => {
  const failed = mkJob({ key: 'https://boards.greenhouse.io/pebble/jobs/7', company: 'Pebble', status: 'stopped', fit: 70 });
  const job = setup([failed]);
  store.updateState((s) => { s.jobs[job.key].parked = { key: 'k', reasons: ['fill_problem'] }; s.held = [{ reason: 'stopped', detail: 'Pebble: writing failed' }]; });
  const asks = board.asksOf(store.loadState(), readProfile());
  assert.deepEqual(asks.map((a) => [a.kind, a.step || a.why, a.company]), [['chat', 'writing_failed', 'Pebble'], ['stop', 'fill_problem', 'Quill']]);
});

test('the row for a failed answer writing goes once its job is skipped', async () => {
  const failed = mkJob({ key: 'https://boards.greenhouse.io/pebble/jobs/7', company: 'Pebble', status: 'stopped', fit: 70 });
  setup([failed]);
  store.updateState((s) => { s.held = [{ reason: 'stopped', detail: 'Pebble: writing failed' }]; });
  assert.equal((await real({ action: 'skip', key: failed.key })).code, 0);
  assert.equal(board.asksOf(store.loadState(), readProfile()).find((a) => a.step === 'writing_failed'), undefined);
});

test('a fill-only form that asks a fact the profile lacks shows its question on Today, and the answer completes the form', async () => {
  const questions = [...QUESTIONS.slice(0, 2), { label: 'Notice period', required: true, type: 'input_text' }];
  const job = setup([], { job: { status: 'prepared' }, profile: { applyMode: 'fill_only' }, questions, drafts: {}, passes: false });
  const fact = board.asksOf(store.loadState(), readProfile()).find((a) => a.key === job.key);
  assert.deepEqual([fact && fact.kind, fact && fact.facts.map((f) => f.name)], ['fact', ['notice_period']]);
  assert.equal((await real({ action: 'facts', key: job.key, facts: { notice_period: '2 weeks' } })).code, 0);
  assert.equal(store.loadState().jobs[job.key].status, 'apply_ready');
});

test('in open-only mode a prepared form that still needs a fact is a page to open on Today, as in the work list', () => {
  const j = readyJob(83, { status: 'prepared', awaitingApproval: true, missingFacts: ['notice_period'], sheet: { hash: 'h83', passed: false, fields: [EMAIL_FIELD], unanswered: [{ label: 'Notice period', factKey: 'notice_period' }] } });
  const st = stateOf([j]);
  const profile = { applyMode: 'open_only' };
  assert.equal(work.buildWorkList(st, { rules: [], lessons: [] }, Date.now(), profile).items.find((i) => i.key === j.key).reason, 'open_ready');
  assert.deepEqual(board.asksOf(st, profile, Date.now(), NO_RULES).filter((a) => a.key === j.key).map((a) => [a.kind, a.step]), [['open', 1]]);
});

test('a round that held a job for the where choice shows the choice, and the choice lets the yes through', async () => {
  const job = setup([], { job: { siteLinks: INDEED }, profile: { apply: { where: 'ask', source: 'person' } } });
  assert.equal(J('batch', 'open').code, 0);
  J('apply', 'next');
  assert.equal(J('batch', 'close').code, 0);
  assert.deepEqual(store.loadState().jobs[job.key].parked.reasons, ['where_needs_answer']);
  assert.equal(board.asksOf(store.loadState(), readProfile()).find((a) => a.key === job.key).kind, 'where');
  assert.equal(board.boardView({ state: store.loadState(), profile: readProfile() }).jobs.find((j) => j.key === job.key).stage, 'where', 'the choice, not a yes');
  assert.equal((await real({ action: 'where', key: job.key, via: 'employer' })).code, 0);
  const s = store.loadState();
  assert.equal(s.jobs[job.key].parked, null, 'the choice ends the hold');
  assert.deepEqual(board.asksOf(s, readProfile()).find((a) => a.kind === 'approve').jobs.map((c) => c.key), [job.key]);
  const r = await real({ action: 'approve', key: job.key, hash: job.sheet.hash });
  assert.equal(r.code, 0, JSON.stringify(r.json));
});

const ONE_A_ROUND = { rules: [{ id: 'r', effect: 'period_max', value: 1, words: 'one a round', date: '2026-12-01' }], lessons: [] };
const offered = (st, profile) => ((board.asksOf(st, profile, Date.now(), ONE_A_ROUND).find((x) => x.kind === 'approve') || { jobs: [] }).jobs.map((c) => c.key));

test('under the positions rule Today offers the jobs the work list brings, and no more', () => {
  const [a, b] = [readyJob(51, { fit: 95 }), readyJob(52, { fit: 85 })];
  const st = stateOf([a, b]);
  const profile = { applyMode: 'attended' };
  assert.deepEqual(work.buildWorkList(st, ONE_A_ROUND, Date.now(), profile).bring, [a.key]);
  assert.deepEqual(offered(st, profile), [a.key]);
});

test('a yes on the board counts toward the positions rule, so the next job waits for the next round in the chat and on the board', async () => {
  const [a, b] = [readyJob(53, { fit: 95 }), readyJob(54, { fit: 85 })];
  store.updateState((s) => { Object.assign(s, stateOf([a, b])); });
  const profile = { applyMode: 'attended' };
  assert.equal((await real({ action: 'approve', key: a.key, hash: 'h53' })).code, 0);
  store.updateState((s) => { s.jobs[a.key].status = 'submitted'; }); // the round sent it
  const st = store.loadState();
  assert.equal(work.buildWorkList(st, ONE_A_ROUND, Date.now(), profile).items.some((i) => i.key === b.key), false);
  assert.deepEqual(offered(st, profile), []);
});

test('under the positions rule Today does not offer a job the work list sends to a careers-page recheck first', () => {
  const careers = { url: 'https://acme.test/careers/55', system: 'other', token: null, source: 'careers_page', confidence: 'confirmed' };
  const [a, b] = [readyJob(55, { fit: 95 }), readyJob(56, { fit: 85, employerPosting: careers, verifiedAt: ago(2 * DAY) })];
  const st = stateOf([a, b]);
  const profile = { applyMode: 'attended' };
  const wl = work.buildWorkList(st, ONE_A_ROUND, Date.now(), profile);
  assert.deepEqual([wl.bring, wl.items.find((i) => i.key === b.key).reason], [[a.key], 'employer_page']);
  assert.deepEqual(offered(st, profile), [a.key]);
});

test('under the positions rule a job on a job site and its own site whose form needs a fact shows the fact on Today', () => {
  const j = readyJob(59, { status: 'prepared', awaitingApproval: true, missingFacts: ['notice_period'], siteLinks: INDEED, sheet: { hash: 'h59', passed: false, fields: [EMAIL_FIELD], unanswered: [{ label: 'Notice period', factKey: 'notice_period' }] } });
  const st = stateOf([j]);
  const profile = { applyMode: 'attended', apply: { where: 'ask', source: 'person' } };
  assert.deepEqual(work.buildWorkList(st, ONE_A_ROUND, Date.now(), profile).bring, [], 'the incomplete sheet takes no place yet');
  assert.deepEqual(board.asksOf(st, profile, Date.now(), ONE_A_ROUND).filter((a) => a.key === j.key).map((a) => [a.kind, a.facts.map((f) => f.name)]), [['fact', ['notice_period']]]);
});

test('a yes given to an earlier version of the sheet shows the job as waiting for a new yes', () => {
  const job = setup();
  store.updateState((s) => { s.approvals[job.key] = { sheetHash: 'earlier', at: ago(DAY) }; });
  const v = board.boardView({ state: store.loadState(), profile: readProfile() });
  assert.deepEqual(v.asks.find((a) => a.kind === 'approve').jobs.map((c) => c.key), [job.key]);
  assert.equal(v.jobs.find((j) => j.key === job.key).stage, 'waiting');
});

test('a job-site page that did not open keeps its Open step, and a job also on its own site says where to apply', () => {
  const j = readyJob(21, { siteLinks: INDEED, siteShownAt: ago(0) });
  const profile = { applyMode: 'attended', apply: { where: 'site' } };
  const site = () => board.asksOf(stateOf([j]), profile, Date.now(), NO_RULES).find((a) => a.kind === 'site');
  assert.deepEqual([site().step, site().both], [1, true], 'no "Did you apply?" for a page that never opened');
  j.openedAt = j.siteOpenedAt = ago(0); // as J site show records a page that opened
  assert.equal(site().step, 2);
});

test('Applications keep an import matched to a saved job, and an old application keeps its outcome after its record is pruned', () => {
  const matched = readyJob(23, { status: 'skipped', appliedImport: { importId: 'i1', prevStatus: 'reviewed' } });
  const old = readyJob(24, { status: 'rejected', statusAt: ago(120 * DAY) });
  const state = stateOf([matched, old], { applications: [{ key: matched.key, companyKey: 'co23|software engineer', at: ago(30 * DAY), source: 'import' }, { key: old.key, companyKey: 'co24|software engineer', at: ago(150 * DAY) }] });
  store.compactState(state);
  assert.equal(state.jobs[old.key], undefined, 'the old record is pruned');
  const v = board.boardView({ state, profile: {}, overlay: NO_RULES, prefs: {} });
  assert.deepEqual(v.apps.map((a) => [a.key, a.status]), [[matched.key, 'submitted'], [old.key, 'rejected']]);
  assert.equal(v.jobs.find((x) => x.key === matched.key).stage, 'imported');
});

test('Settings shows the account hosts and does not offer to edit them', () => {
  const v = board.boardView({ state: store.emptyState(), profile: { facts: { account: 'boards.greenhouse.io', notice_period: '2 weeks' } }, overlay: NO_RULES, prefs: {} });
  assert.deepEqual(v.settings.facts.map((f) => [f.name, f.readOnly === true]), [['account', true], ['notice_period', false]]);
});

test('an answer with a character split across two request chunks reaches the skill whole', async () => {
  setup();
  const calls = [];
  const b = await board.startBoard({ jobsPath: JOBS, port: 0, J: async (args) => { calls.push(args); return { code: 0, json: {} }; } });
  try {
    const body = Buffer.from(JSON.stringify({ action: 'factSet', name: 'city', value: 'Zoë café' }));
    const cut = body.indexOf(Buffer.from('ë')) + 1;
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: b.port, path: '/api/act', method: 'POST', headers: { 'x-board-token': b.token, 'content-type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.write(body.subarray(0, cut));
      setTimeout(() => req.end(body.subarray(cut)), 50);
    });
    assert.equal(status, 200);
    assert.deepEqual(calls, [['fact', 'set', 'city', 'Zoë café']]);
  } finally {
    b.server.close();
    await b.closed;
  }
});

// The board by default: each report starts the board when none runs and ends with its link. `J board` and the next report reuse a
// running board; after it stops, the next report starts a new one. Every server this test starts is stopped before it ends.
test('a report starts the board and ends with its link; J board and the next report reuse it, and a stopped board starts again', async () => {
  // Its own state folder, and the default setting: the shared helper turns the board off for every other test.
  const own = fs.mkdtempSync(path.join(home, 'board-default-'));
  const { JOB_SEARCH_BOARD, ...rest } = process.env;
  const env = { ...rest, HOME: own, TENJIN_SKILLS_DIR: path.join(own, '.tenjin-skills'), PATH: '/usr/bin:/bin' };
  const run = (...a) => spawnSync(process.execPath, [JOBS, ...a], { encoding: 'utf8', env, timeout: 15000 });
  const record = path.join(own, '.tenjin-skills', 'job-search', 'board-server.json');
  const recorded = () => { try { return JSON.parse(fs.readFileSync(record, 'utf8')).pid; } catch { return null; } };
  const linkOf = (text) => (text.match(/^Your board: (http:\/\/127\.0\.0\.1:\d+\/#t=[\w-]{32})$/m) || [])[1];
  const answers = async (url) => (await fetch(url.replace(/#.*$/, 'api/view'), { headers: { 'x-board-token': url.split('#t=')[1] } })).status;
  const pids = new Set();
  const stop = async (pid) => {
    try { process.kill(pid); } catch {}
    for (let i = 0; i < 100 && lease.pidAlive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(!lease.pidAlive(pid), `board ${pid} stopped`);
  };
  try {
    const first = run('report');
    if (recorded()) pids.add(recorded());
    assert.equal(first.status, 0, first.stderr);
    const url = linkOf(first.stdout);
    assert.ok(url, `the report ends with the board link: ${first.stdout.slice(-300)}`);
    assert.equal(await answers(url), 200, 'the link opens a running board');
    assert.ok(!fs.readFileSync(path.join(own, '.tenjin-skills', 'job-search', 'reports', `${new Date().toISOString().slice(0, 10)}.md`), 'utf8').includes(url), 'the report file keeps no link');

    const again = run('board');
    assert.equal(again.status, 0, 'J board ends at once when a board runs');
    assert.deepEqual([JSON.parse(again.stdout).url, JSON.parse(again.stdout).reused], [url, true], 'the same link');
    assert.equal(linkOf(run('report').stdout), url, 'the next report reuses the board');

    await stop(recorded());
    const later = run('report');
    if (recorded()) pids.add(recorded());
    const next = linkOf(later.stdout);
    assert.ok(next && next !== url, 'a report after the board stopped starts a new one');
    assert.equal(await answers(next), 200);
  } finally {
    if (recorded()) pids.add(recorded());
    for (const pid of pids) await stop(pid);
  }
});

// `J board --open` with a stand-in opener: it records the link it got and whether the page answered at that moment. A missing opener and
// one that fails still leave the link printed and the board serving.
test('J board --open gives the opener the exact link with its token once the page answers, and a failed opener still prints the link', async () => {
  const { spawn } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(home, 'opener-'));
  const seen = path.join(dir, 'seen.json');
  const rec = path.join(dir, 'rec.mjs');
  fs.writeFileSync(rec, `import fs from 'node:fs';\nconst url = process.argv[2];\nlet status = 0;\ntry { status = (await fetch(url)).status; } catch {}\nfs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ url, args: process.argv.length - 2, status }));\n`);
  const opener = path.join(dir, 'open');
  fs.writeFileSync(opener, `#!/bin/sh\nexec "${process.execPath}" "${rec}" "$@"\n`, { mode: 0o755 });
  const failing = path.join(dir, 'fail');
  fs.writeFileSync(failing, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); return f(); };
  const serve = async (bin, check) => {
    const child = spawn(process.execPath, [JOBS, 'board', '--open'], { env: { ...process.env, HOME: home, PATH: '/usr/bin:/bin', JOB_SEARCH_OPEN_BIN: bin } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const exited = new Promise((r) => child.on('exit', r));
    try {
      assert.ok(await until(() => { try { return JSON.parse(out).url; } catch { return null; } }), `the link is printed (${bin})`);
      await check(JSON.parse(out).url);
    } finally { child.kill(); await exited; }
  };
  await serve(opener, async (url) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/#t=[\w-]{32}$/);
    assert.ok(await until(() => fs.existsSync(seen)), 'the opener ran');
    assert.deepEqual(JSON.parse(fs.readFileSync(seen, 'utf8')), { url, args: 1, status: 200 }, 'the full link as one argument, and the page answered');
  });
  for (const bin of [path.join(dir, 'missing'), failing]) {
    await serve(bin, async (url) => {
      await new Promise((r) => setTimeout(r, 300));
      assert.equal((await fetch(url)).status, 200, 'the board still serves');
    });
  }
});

// ---- the page: its own script in a bare VM, with a stub document, timers that never fire, and a fetch that answers from a state the
// test holds (through boardView and jobDetail, as the server does, with its ETag and 304). A press is the page's click handler, given the
// data attributes of a button the page drew. tick() runs the page's poll timer once; code sets the view's next status (401: the link
// expired); inputs holds the fields the page reads by id; rows holds the Today rows the page opens.
const idle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function buttonIn(html, text) {
  for (const m of html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)) {
    if (unesc(m[2].replace(/<[^>]+>/g, '')).trim() !== text) continue;
    return { data: Object.fromEntries([...m[1].matchAll(/data-([a-z]+)="([^"]*)"/g)].map((a) => [a[1], unesc(a[2])])), disabled: /\sdisabled\b/.test(m[1]) };
  }
  return null;
}
async function openPage(state, profile = { applyMode: 'attended', ...LISTED }, { act = () => ({ code: 0, result: {} }), since = null } = {}) {
  const html = fs.readFileSync(board.PAGE, 'utf8');
  const src = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
  const els = {};
  const el = (id) => (els[id] ||= { innerHTML: '', scrollTop: 0, focus() {}, scrollIntoView() {}, firstElementChild: { addEventListener() {} } });
  const on = {};
  const pg = { state, profile, fail: 0, code: 200, polls: 0, sent: [], inputs: {}, rows: {}, bodyClass: new Set() };
  const reply = (status, body, tag = null) => ({ status, headers: { get: (h) => (h.toLowerCase() === 'etag' ? tag : null) }, json: async () => body, text: async () => JSON.stringify(body) });
  const fetch = async (url, opts = {}) => {
    if (url.startsWith('/api/view')) {
      pg.polls++;
      if (pg.fail > 0) { pg.fail--; throw new TypeError('Failed to fetch'); }
      if (pg.code !== 200) return reply(pg.code, { error: 'the board link is out of date: run J board again' });
      const view = board.boardView({ state: pg.state, profile: pg.profile, overlay: NO_RULES, prefs: {}, since });
      const tag = JSON.stringify(view);
      return (opts.headers || {})['if-none-match'] === tag ? reply(304, {}, tag) : reply(200, view, tag);
    }
    if (url.startsWith('/api/job')) return reply(200, board.jobDetail(decodeURIComponent(url.split('key=')[1]), { state: pg.state, profile: pg.profile, overlay: NO_RULES }));
    const body = JSON.parse(opts.body);
    pg.sent.push(body);
    const r = await act(body);
    return reply(r.code === 0 ? 200 : 409, r);
  };
  const row = (id) => (pg.rows[id] ||= { classList: { add() {}, remove() {} }, querySelector: (q) => (q === '.nbody' ? (row(id).nbody ||= { inert: true }) : { setAttribute() {} }) });
  pg.document = { getElementById: (id) => (['pane', 'view', 'toast'].includes(id) ? el(id) : pg.inputs[id] || null), addEventListener: (t, f) => { on[t] = f; }, querySelectorAll: () => [], querySelector: (q) => { const m = /^\[data-row="(.*)"\]$/.exec(q); return m ? row(m[1]) : null; }, body: { classList: { add: (c) => pg.bodyClass.add(c), remove: (c) => pg.bodyClass.delete(c), toggle: (c, on) => (on ? pg.bodyClass.add(c) : pg.bodyClass.delete(c)) } }, activeElement: null, visibilityState: 'visible' };
  let poll = null;
  pg.tick = async () => { poll(); await idle(); };
  const ctx = vm.createContext({ document: pg.document, fetch, location: { hash: '#t=x' }, URLSearchParams, setTimeout: () => 0, clearTimeout() {}, setInterval: (f) => { poll = f; return 0; }, navigator: { clipboard: { writeText: async (t) => { pg.copied = t; } } }, CSS: { escape: (s) => s } });
  vm.runInContext(`${src}\nglobalThis.P = { S, picture, reload, view: () => V };`, ctx);
  pg.P = ctx.P;
  pg.html = () => el('view').innerHTML;
  pg.toast = () => el('toast').innerHTML;
  pg.button = (text) => buttonIn(pg.html(), text);
  pg.click = async (data) => { await on.click({ target: { closest: () => ({ dataset: data, closest: () => null }) } }); await idle(); };
  pg.press = async (text) => { const b = pg.button(text); assert.ok(b, `a button "${text}"`); await pg.click(b.data); };
  await idle();
  return pg;
}

// The page's style rules, each as [selector, body]. A rule inside a media or container query counts as its own rule.
const styleRules = () => { const css = fs.readFileSync(board.PAGE, 'utf8').split('<style>')[1].split('</style>')[0]; return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]); };

test('the referral block on a job page flows as a block: no rule makes it or its parts a grid or a row', () => {
  const ref = styleRules().filter(([sel]) => /\.ref\b/.test(sel));
  assert.ok(ref.length, 'the block has its own spacing');
  for (const [sel, body] of ref) assert.doesNotMatch(body, /display:\s*(grid|flex)|grid-template/, sel);
});

test('on a touch screen the toast\'s Undo, the frequency buttons, the way back from a job and the Settings sections are 44 px high too', () => {
  const css = fs.readFileSync(board.PAGE, 'utf8');
  const touch = /@media\s*\(pointer:\s*coarse\)\s*\{([^{}]*)\{([^{}]*)\}/.exec(css);
  assert.match(touch[2], /min-height:\s*44px/);
  const sels = touch[1].split(/,(?![^(]*\))/).map((x) => x.trim());
  for (const drawn of ['#toast button', '.seg button', '.back', '.snav button']) assert.ok(sels.includes(drawn), drawn);
});

test('the picture draws 1,000 applications with a flower for each of 92 interviews', async () => {
  const pg = await openPage(stateOf([]));
  assert.equal(pg.P.picture(1000, 0, 92).match(/class="ctr"/g).length, 92);
});

test('"Send these" sends the applications on the screen, never one a later view added while the person typed', async () => {
  const st = stateOf([readyJob(31), readyJob(32)]);
  const pg = await openPage(st);
  assert.ok(pg.button('Send these 2'));
  const late = readyJob(33);
  st.jobs[late.key] = late;
  pg.document.activeElement = { tagName: 'INPUT' };
  await pg.P.reload(); // the view has three now; the screen still shows two
  pg.document.activeElement = null;
  await pg.press('Send these 2');
  assert.deepEqual(pg.sent.filter((b) => b.action === 'approve').map((b) => [b.key, b.hash]).sort(), [[readyJob(31).key, 'h31'], [readyJob(32).key, 'h32']]);
});

test('a round limit lowered while Today shows two cards lets "Send these" approve only one, and says why the other waits', async () => {
  const [a, b] = [readyJob(57, { fit: 95 }), readyJob(58, { fit: 85 })];
  store.updateState((s) => { Object.assign(s, stateOf([a, b])); });
  const pg = await openPage(store.loadState(), { applyMode: 'attended' }, { act: async (body) => { const r = await real(body); return { code: r.code, result: r.json }; } });
  assert.ok(pg.button('Send these 2'));
  assert.equal(J('rules', 'add', '--effect', 'period_max', '--value', '1', '--words', 'one a round').code, 0); // in the chat, before the click
  try {
    await pg.press('Send these 2');
    assert.deepEqual(Object.keys(store.loadState().approvals), [a.key], 'one yes, within the limit');
    assert.match(pg.toast(), /waits for the next round/);
  } finally { J('rules', 'add', '--effect', 'period_max', '--value', 'none', '--words', 'no limit'); }
});

test('a round limit lowered in chat while a board yes waits for the state lock refuses the yes beyond it', (t) => {
  const brought = mkJob({ key: 'https://boards.greenhouse.io/harbor/jobs/9', company: 'Harbor', status: 'submitted', statusAt: ago(0), broughtAt: ago(0), fit: 88 });
  const job = setup([brought]);
  // The chat's rule change takes the lock first: the preload runs it at the yes's first try for the lock, after the command started.
  const dir = fs.mkdtempSync(path.join(home, 'lock-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); J('rules', 'add', '--effect', 'period_max', '--value', 'none', '--words', 'no limit'); });
  const preload = path.join(dir, 'rule-first.mjs');
  fs.writeFileSync(preload, `
    import fs from 'node:fs';
    import { spawnSync } from 'node:child_process';
    const open = fs.openSync;
    let ran = false;
    fs.openSync = (file, flags, ...rest) => {
      if (!ran && String(file).endsWith('state.lock')) {
        ran = true;
        spawnSync(process.execPath, [${JSON.stringify(JOBS)}, 'rules', 'add', '--effect', 'period_max', '--value', '1', '--words', 'one a round']);
      }
      return open(file, flags, ...rest);
    };
  `);
  const r = spawnSync(process.execPath, ['--import', preload, JOBS, 'approve', job.key, '--hash', job.sheet.hash], { encoding: 'utf8' });
  assert.deepEqual([r.status, JSON.parse(r.stdout).why], [4, 'limit'], r.stdout);
  assert.equal(store.loadState().approvals[job.key], undefined);
});

test('a job\'s send button waits while its new answer is being edited', async () => {
  const j = readyJob(34, { sheet: { hash: 'h34', passed: true, fields: [EMAIL_FIELD, { label: 'Why us?', value: 'I use it every day.', tag: 'new_writing' }] } });
  const pg = await openPage(stateOf([j]));
  await pg.click({ job: j.key });
  await pg.press('Edit');
  const send = pg.button('Approve and send');
  assert.equal(send.disabled, true);
  await pg.click(send.data);
  assert.deepEqual(pg.sent, []);
});

test('Undo after sending 250 takes the yes back in parts the server accepts, keeps Undo for the rest when a part fails, and counts every part at the end', async () => {
  const first = readyJob(1000).key;
  let withdraws = 0;
  const act = (b) => {
    if (b.action !== 'withdraw') return { code: 0, result: {} };
    if (++withdraws === 2) return { code: 4, result: { error: 'Try again.' } };
    return { code: 0, result: withdraws === 1 ? { revoked: b.keys.filter((k) => k !== first), alreadySent: [first] } : { revoked: b.keys } };
  };
  const pg = await openPage(stateOf(Array.from({ length: 250 }, (_, i) => readyJob(1000 + i))), undefined, { act });
  await pg.press('Send these 250');
  assert.equal(pg.sent.filter((b) => b.action === 'approve').length, 250);
  assert.match(pg.toast(), />Undo</);
  await pg.click({ a: 'undo' });
  assert.deepEqual(pg.sent.filter((b) => b.action === 'withdraw').map((b) => b.keys.length), [200, 50]);
  assert.match(pg.toast(), />Undo</, 'the 50 not taken back keep their Undo');
  assert.equal(pg.P.S.undo.keys.length, 50);
  await pg.click({ a: 'undo' });
  assert.deepEqual(pg.sent.filter((b) => b.action === 'withdraw').map((b) => b.keys.length), [200, 50, 50]);
  assert.match(pg.toast(), /Co1000 was already sent\./, 'the first part found one sent');
  assert.doesNotMatch(pg.toast(), /Nothing was sent/);
});

test('"I applied" keeps the Undo of a job sent just before, on Today and in job detail', async () => {
  const [sent, a, b, c] = [readyJob(91, { fit: 95 }), ...[92, 93, 94].map((i) => readyJob(i, { openedAt: ago(DAY), fit: 184 - i }))];
  const st = stateOf([sent, a, b, c]);
  const act = (body) => {
    if (body.action === 'approve') st.approvals[body.key] = { sheetHash: body.hash, at: ago(0) };
    if (body.action === 'submitted') Object.assign(st.jobs[body.key], { status: 'submitted', statusAt: ago(0) });
    return { code: 0, result: {} };
  };
  const pg = await openPage(st, { applyMode: 'attended' }, { act });
  const undo = () => [/>Undo</.test(pg.toast()), pg.P.S.undo && [...pg.P.S.undo.keys]];
  await pg.press('Send Co91');
  assert.deepEqual(undo(), [true, [sent.key]]);
  await pg.press('I applied'); // Co92, while two more cards wait
  assert.deepEqual(pg.sent.at(-1), { action: 'submitted', key: a.key });
  assert.deepEqual(undo(), [true, [sent.key]], 'on Today, with more cards left');
  await pg.click({ job: b.key });
  await pg.press('I applied');
  assert.deepEqual(pg.sent.at(-1), { action: 'submitted', key: b.key });
  assert.deepEqual(undo(), [true, [sent.key]], 'in job detail');
  await pg.click({ go: 'today' });
  await pg.press('I applied'); // Co94, the last card
  assert.deepEqual(pg.sent.at(-1), { action: 'submitted', key: c.key });
  assert.deepEqual(undo(), [true, [sent.key]], 'on Today, for the last card');
});

test('"I applied" on a job Chrome already sent says it was already sent, on Today and in job detail', async () => {
  const [a, b] = [readyJob(95, { openedAt: ago(DAY), fit: 90 }), readyJob(96, { openedAt: ago(DAY), fit: 80 })];
  const act = (body) => ({ code: 0, result: body.action === 'submitted' ? { submitted: body.key, already: true } : {} });
  const pg = await openPage(stateOf([a, b]), { applyMode: 'attended' }, { act });
  await pg.press('I applied'); // Co95's card on Today
  assert.deepEqual(pg.sent.at(-1), { action: 'submitted', key: a.key });
  assert.match(pg.toast(), /Co95 was already sent\./);
  assert.doesNotMatch(pg.toast(), /Added/);
  await pg.click({ job: b.key });
  await pg.press('I applied');
  assert.match(pg.toast(), /Co96 was already sent\./, 'in job detail');
});

test('a refused "I applied" on another job keeps the Undo of a job approved just before', async () => {
  const [sent, busy, other] = [readyJob(97, { fit: 95 }), readyJob(98, { openedAt: ago(DAY), fit: 90 }), readyJob(99, { openedAt: ago(DAY), fit: 85 })];
  const act = (body) => (body.action === 'submitted' ? { code: 4, result: { error: 'This application is being sent right now. Look again after the result is in.', why: 'sending' } } : { code: 0, result: {} });
  const pg = await openPage(stateOf([sent, busy, other]), { applyMode: 'attended' }, { act });
  await pg.press('Send Co97');
  assert.deepEqual([...pg.P.S.undo.keys], [sent.key]);
  await pg.press('I applied'); // Co98's old card, while Chrome sends it
  assert.deepEqual(pg.sent.at(-1), { action: 'submitted', key: busy.key });
  assert.match(pg.toast(), /being sent right now/);
  assert.match(pg.toast(), />Undo</, 'the Undo for Co97 stays');
  assert.deepEqual([...pg.P.S.undo.keys], [sent.key]);
});

test('a sent notice and a resume notice in one poll leave Undo for the job that has not gone out', async () => {
  const [a, b] = [readyJob(61), readyJob(62)];
  const st = stateOf([a, b], { held: [{ reason: 'chrome_disconnected', at: ago(0) }] });
  const pg = await openPage(st);
  await pg.press('Send these 2');
  // The round sent one, and the search runs again: the next poll carries both.
  Object.assign(st.jobs[a.key], { status: 'submitted', statusAt: ago(0) });
  st.applications.push({ key: a.key, companyKey: 'co61|software engineer', at: ago(0), source: 'skill' });
  st.held = [];
  await pg.tick();
  assert.match(pg.toast(), /resumed/);
  assert.match(pg.toast(), />Undo</);
  assert.deepEqual([...pg.P.S.undo.keys], [b.key]);
});

test('an offer straight after applying records from job detail, and a closed record takes no update', async () => {
  const sent = readyJob(35, { status: 'submitted', statusAt: ago(DAY) });
  const no = readyJob(36, { status: 'rejected', statusAt: ago(DAY) });
  const apps = [sent, no].map((j) => ({ key: j.key, companyKey: `${j.company}|x`, at: ago(DAY) }));
  store.updateState((s) => { Object.assign(s, stateOf([sent, no], { applications: apps })); });
  const pg = await openPage(store.loadState(), { applyMode: 'attended' }, { act: async (body) => { const r = await real(body); return { code: r.code, result: r.json }; } });
  await pg.click({ job: sent.key });
  await pg.press('An offer'); // no interview first: some employers make an offer from the application alone
  assert.equal(store.loadState().jobs[sent.key].status, 'offer');
  assert.match(pg.toast(), /made you an offer/);
  await pg.click({ job: no.key });
  assert.doesNotMatch(pg.html(), /Record an update/, 'a closed record takes no update');
});

test('Jobs lists the first saved jobs before any has a fit mark', async () => {
  const pg = await openPage(stateOf([mkJob({ key: 'https://boards.greenhouse.io/first/jobs/1', company: 'First' })]));
  await pg.click({ go: 'jobs' });
  assert.equal((pg.html().match(/class="jr"/g) || []).length, 1);
});

test('Jobs "All" holds every saved job, and the list pages past its first 40', async () => {
  const closed = Array.from({ length: 44 }, (_, i) => mkJob({ key: `https://boards.greenhouse.io/old${i}/jobs/${i}`, company: `Old${i}`, status: 'closed', statusAt: ago(DAY) }));
  const pg = await openPage(stateOf([readyJob(37), ...closed]));
  await pg.click({ go: 'jobs' });
  await pg.press('All 45'); // Jobs opens on the strong fits while there is one
  const rows = () => (pg.html().match(/class="jr"/g) || []).length;
  assert.equal(rows(), 40);
  await pg.press('Show 5 more');
  assert.equal(rows(), 45);
});

test('the poll timer goes on through lost polls and opens the board again; only an out-of-date link stops it', async () => {
  const pg = await openPage(stateOf([readyJob(38)]));
  pg.fail = 1;
  await pg.tick();
  assert.doesNotMatch(pg.html(), /The board stopped/);
  pg.fail = 3;
  for (let i = 0; i < 3; i++) await pg.tick();
  assert.match(pg.html(), /The board stopped/);
  assert.doesNotMatch(pg.html(), /<svg/, 'a stopped board shows no check mark: nothing is done');
  await pg.tick();
  assert.doesNotMatch(pg.html(), /The board stopped/, 'the timer polled again, and the poll worked');
  pg.code = 401;
  await pg.tick();
  assert.match(pg.html(), /The board stopped/);
  const polls = pg.polls;
  await pg.tick();
  assert.equal(pg.polls, polls, 'no poll after the link expired');
});

test('Save on a Today question that a later view removed draws the newest view and sends nothing', async () => {
  const j = readyJob(81, { parked: { key: 'k', reasons: ['needs_facts'] }, sheet: { hash: 'h81', passed: false, fields: [EMAIL_FIELD], unanswered: [{ label: 'Notice period', factKey: 'notice_period' }] } });
  const st = stateOf([j]);
  const pg = await openPage(st);
  const save = pg.button('Save the answers');
  assert.ok(save);
  pg.document.activeElement = { tagName: 'INPUT' };
  Object.assign(st.jobs[j.key], { status: 'skipped', parked: null }); // answered another way while the person typed
  await pg.P.reload();
  pg.document.activeElement = null;
  await pg.click(save.data);
  assert.deepEqual(pg.sent, []);
  assert.equal(pg.button('Save the answers'), null, 'the row is gone from the screen');
});

test('a job sent after Today drew its card shows what was sent, not the card\'s draft', async () => {
  const draft = (value, tag) => ({ hash: `h-${tag}`, passed: true, fields: [EMAIL_FIELD, { label: 'Why us?', value, tag }] });
  const j = readyJob(82, { sheet: draft('The first draft.', 'new_writing') });
  const st = stateOf([j]);
  const pg = await openPage(st);
  // In chat the person changed the answer and said yes, and the round sent it, before the next poll.
  Object.assign(st.jobs[j.key], { sheet: draft('The words I chose.', 'answer'), status: 'submitted', statusAt: ago(0) });
  st.applications.push({ key: j.key, companyKey: 'co82|software engineer', at: ago(0), source: 'skill' });
  await pg.click({ job: j.key });
  assert.match(pg.html(), /What I sent[\s\S]*The words I chose\./);
  assert.doesNotMatch(pg.html(), /The first draft\./);
});

test('an answer edited on the board shows only while the job waits for the sheet it was edited on', async () => {
  const draft = (hash, value) => ({ hash, passed: true, fields: [EMAIL_FIELD, { label: 'Why us?', value, tag: 'new_writing' }] });
  const j = readyJob(84, { sheet: draft('h84', 'The first draft.') });
  const st = stateOf([j]);
  const pg = await openPage(st);
  const edit = async (words) => { await pg.press('Edit'); pg.inputs.ed = { value: words, focus() {} }; await pg.press('Save'); delete pg.inputs.ed; };
  await pg.click({ job: j.key });
  await edit('My words on the board.');
  assert.match(pg.html(), /My words on the board\./);
  // In chat the sheet is rebuilt with a new draft: the board's edit was for the old sheet.
  st.jobs[j.key].sheet = draft('h84b', 'A second draft.');
  await pg.tick();
  assert.match(pg.html(), /A second draft\./);
  assert.doesNotMatch(pg.html(), /My words on the board\./);
  // An edit of the new draft, then in chat the person approves the draft as it is, and the round sends it.
  await edit('My second words.');
  assert.match(pg.html(), /My second words\./);
  Object.assign(st.jobs[j.key], { status: 'submitted', statusAt: ago(0) });
  st.applications.push({ key: j.key, companyKey: 'co84|software engineer', at: ago(0), source: 'skill' });
  await pg.tick();
  assert.match(pg.html(), /What I sent[\s\S]*A second draft\./);
  assert.doesNotMatch(pg.html(), /My second words\./);
});

test('a Settings editor open when three polls are lost does not keep the board closed after the polls work again', async () => {
  const pg = await openPage(stateOf([]), { applyMode: 'attended', facts: { city: 'Berlin' } });
  await pg.click({ go: 'settings' });
  await pg.click({ a: 'editfact', n: 'city' });
  pg.fail = 3;
  for (let i = 0; i < 3; i++) await pg.tick();
  assert.match(pg.html(), /The board stopped/);
  pg.profile = { ...pg.profile, facts: { city: 'Berlin', notice_period: '2 weeks' } }; // the next view is a changed one
  await pg.tick();
  await pg.tick(); // and the one after it is a 304
  assert.doesNotMatch(pg.html(), /The board stopped/);
});

test('a closed Today row keeps its buttons out of reach until it opens', async () => {
  const late = readyJob(40, { status: 'submitted', statusAt: ago(20 * DAY) });
  const pg = await openPage(stateOf([readyJob(39), late]));
  assert.deepEqual(pg.html().match(/<div class="nbody"[^>]*>/g).map((t) => /\binert\b/.test(t)), [false, true]);
  const id = `follow:${late.key}`;
  assert.match(pg.html(), new RegExp(`data-row="${id}"[^>]*><button class="nsum" data-open="${id}"[\\s\\S]*?<div class="nbody" inert>`));
  await pg.click({ open: id });
  assert.equal(pg.rows[id].nbody.inert, false, 'its buttons work once it is open');
});

test('Settings lists each referral once with who and where it stands, and says once how to change the list', async () => {
  const referrals = { acme: { company: 'Acme', status: 'pending', referrer: 'Jo Park' }, umbrella: { company: 'Umbrella', status: 'in', referrer: 'Kim Wu' }, globo: { company: 'Globo', status: 'without' }, hooli: { company: 'Hooli', status: 'pending' } };
  const pg = await openPage(stateOf([]), { applyMode: 'attended', ...LISTED, referrals });
  await pg.click({ go: 'settings' });
  const list = /<span>Referrals<\/span><\/div><div class="val">(.*?)<\/div>/.exec(pg.html())[1].split('<br>').map(unesc);
  assert.deepEqual(list, ['Acme · Jo Park · waiting', 'Umbrella · Kim Wu · referral in', 'Globo · applying without one', 'Hooli · waiting']);
  const companies = pg.html().slice(pg.html().indexOf('id="s-co"'));
  assert.equal(companies.match(/ask Claude Code/g).length, 1, 'one line says how to add or remove one');
});

test('Settings shows "Every 3 hours" as chosen when the profile stores it', async () => {
  const pg = await openPage(stateOf([readyJob(41)]), { applyMode: 'attended', frequency: 'every_180m' });
  await pg.click({ go: 'settings' });
  assert.match(pg.html(), /<button class="on" data-freq="every 3 hours">/);
});

test('Settings: the three ways the board can set are radios; sending on its own is plain text that says on or off', async () => {
  const radios = (pg) => [...pg.html().matchAll(/role="radio" aria-checked="(\w+)" data-mode="(\w+)"/g)].map((m) => `${m[2]}:${m[1]}`);
  const pg = await openPage(stateOf([]), { applyMode: 'attended' });
  await pg.click({ go: 'settings' });
  assert.deepEqual(radios(pg), ['ask:true', 'fill:false', 'open:false'], 'no radio the page cannot set');
  assert.match(pg.html(), /<span>Send on my own<\/span><\/div><div class="val">Off<\/div><div class="src">To turn it on, ask Claude Code\./);
  const auto = await openPage(stateOf([]), { applyMode: 'auto_no_new', unattended: { roles: ['engineer'], places: ['Berlin'], minScore: 90, hosts: ['*'] } });
  await auto.click({ go: 'settings' });
  assert.deepEqual(radios(auto), ['ask:false', 'fill:false', 'open:false'], 'each radio switches away from it');
  assert.match(auto.html(), /<span>Send on my own<\/span><\/div><div class="val">On<\/div>/);
});

test('"Open the page" goes on to the job, where its answers are ready to copy', async () => {
  const j = readyJob(42);
  const pg = await openPage(stateOf([j]), { applyMode: 'open_only' }, { act: (b) => ({ code: 0, result: b.action === 'open' ? { results: [{ key: b.key, opened: true }] } : {} }) });
  await pg.press('Open the page');
  assert.equal(pg.P.S.view, 'job');
  assert.ok(pg.button('Copy'), 'each answer has its Copy');
});

test('a page the person opened keeps "I applied" in its job, whatever they said on Today', async () => {
  const j = readyJob(43, { openedAt: ago(0) });
  const pg = await openPage(stateOf([j]), { applyMode: 'open_only' });
  await pg.press('Not yet');
  await pg.click({ job: j.key });
  await pg.press('I applied');
  assert.deepEqual(pg.sent, [{ action: 'submitted', key: j.key }]);
});

test('a page the person opened keeps "I applied" in its job after a switch to "Fill and send after your yes"', async () => {
  const j = readyJob(63, { openedAt: ago(0) });
  const pg = await openPage(stateOf([j]), { applyMode: 'open_only' });
  await pg.press('Not yet');
  pg.profile = { applyMode: 'attended' };
  await pg.P.reload();
  await pg.click({ job: j.key });
  assert.ok(pg.button('Send'), 'the job waits for a yes now');
  await pg.press('I applied');
  assert.deepEqual(pg.sent, [{ action: 'submitted', key: j.key }]);
});

test('Today offers "I applied" beside Send for a page the person opened before a switch to "Fill and send after your yes", and a group send leaves it out', async () => {
  const [opened, other] = [readyJob(71, { openedAt: ago(DAY), fit: 95 }), readyJob(72, { fit: 85 })];
  const pg = await openPage(stateOf([opened, other]), { applyMode: 'attended' });
  await pg.press('Send Co72');
  assert.deepEqual(pg.sent.filter((b) => b.action === 'approve').map((b) => b.key), [other.key], 'the group send is only the job whose page was never opened');
  pg.sent = [];
  await pg.press('I applied');
  assert.deepEqual(pg.sent, [{ action: 'submitted', key: opened.key }]);
});

test('"I applied" on an old Today card after Chrome passed its last submit check records nothing, and the board says why', async () => {
  const job = setup([], { job: { openedAt: ago(DAY) } });
  const pg = await openPage(store.loadState(), readProfile(), { act: async (body) => { const r = await real(body); return { code: r.code, result: r.json }; } });
  // After the card was drawn, the chat gives the yes, the round hands the job to Chrome, and Chrome passes its last check.
  assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
  assert.equal(J('batch', 'open').code, 0);
  try {
    assert.equal(J('apply', 'next').code, 0);
    assert.equal(J('may-submit', job.key, job.sheet.hash).code, 0);
    await pg.press('I applied');
    const s = store.loadState();
    assert.equal(s.jobs[job.key].status, 'apply_ready', 'Chrome\'s result can still be recorded');
    assert.deepEqual(s.applications, []);
    assert.match(pg.toast(), /being sent right now/);
  } finally { J('batch', 'close'); }
});

test('a job the chat recorded as applied offers no Send, even before the next poll', async () => {
  const j = readyJob(64);
  const st = stateOf([j]);
  const pg = await openPage(st);
  Object.assign(st.jobs[j.key], { status: 'submitted', statusAt: ago(0) });
  st.applications.push({ key: j.key, companyKey: 'co64|software engineer', at: ago(0), source: 'person' });
  await pg.click({ job: j.key }); // its record loads now; Today's list is from the last poll
  assert.equal(pg.button('Send'), null);
});

test('a view that came in while the person typed is drawn at the next poll, even when nothing else changed', async () => {
  const st = stateOf([readyJob(65)]);
  const pg = await openPage(st);
  const late = readyJob(66);
  st.jobs[late.key] = late;
  pg.document.activeElement = { tagName: 'INPUT' };
  await pg.P.reload(); // the answer comes in under typing: stored, not drawn
  assert.ok(pg.button('Send Co65'), 'the screen still shows one');
  pg.document.activeElement = null;
  await pg.tick(); // 304: nothing changed since
  assert.ok(pg.button('Send these 2'));
});

test('Settings saves the fact its editor showed, even when the fact list changed while the editor was open', async () => {
  const pg = await openPage(stateOf([]), { applyMode: 'attended', facts: { city: 'Berlin', notice_period: '2 weeks' } });
  await pg.click({ go: 'settings' });
  const edit = /<button class="link"([^>]*)aria-label="Edit Notice period">/.exec(pg.html());
  await pg.click(Object.fromEntries([...edit[1].matchAll(/data-([a-z]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])));
  pg.profile = { ...pg.profile, facts: { email: 'ada@example.test', city: 'Berlin', notice_period: '2 weeks' } };
  await pg.tick(); // the new list waits while the editor is open
  pg.inputs.fed = { value: '1 month', focus() {} };
  await pg.press('Save');
  assert.deepEqual(pg.sent, [{ action: 'factSet', name: 'notice_period', value: '1 month' }]);
});

test('a job-site page that failed to open keeps its Open step, even after the employer page opened', () => {
  const j = readyJob(46, { siteLinks: INDEED, openedAt: ago(DAY) }); // the employer page, opened before the choice
  store.updateState((s) => { Object.assign(s, stateOf([j])); });
  J('profile', 'set', JSON.stringify({ applyMode: 'attended', apply: { where: 'site', source: 'person' } }));
  const stepAfter = (bin) => {
    process.env.JOB_SEARCH_OPEN_BIN = bin;
    try { assert.equal(J('site', 'show', j.key).code, 0); } finally { delete process.env.JOB_SEARCH_OPEN_BIN; }
    return board.asksOf(store.loadState(), readProfile()).find((a) => a.key === j.key).step;
  };
  assert.equal(stepAfter('/usr/bin/false'), 1, 'the launch failed: no "You opened it"');
  assert.equal(stepAfter('/usr/bin/true'), 2);
});

test('two imported roles at one careers link are two applications, and a saved job lends its title only to the role it is', () => {
  const careers = 'https://acme.test/careers';
  const saved = mkJob({ key: careers, company: 'Acme', title: 'Platform Engineer', status: 'new', fit: 80 });
  store.updateState((s) => { Object.assign(s, stateOf([saved])); });
  const f = path.join(home, 'imports.json');
  fs.writeFileSync(f, JSON.stringify([{ company: 'Acme', title: 'Data Engineer', url: careers }, { company: 'Acme', title: 'Platform Engineer', url: careers }]));
  assert.equal(J('import', 'applied', '--file', f).json.added, 2);
  const apps = board.boardView({ state: store.loadState(), profile: readProfile() }).apps;
  assert.deepEqual(apps.map((a) => [a.title.toLowerCase(), a.key]).sort(), [['data engineer', null], ['platform engineer', careers]]);
});

test('two imported roles at one company are two rows in Applications that name their roles', async () => {
  const careers = 'https://acme.test/careers';
  const imp = (title, i) => ({ key: careers, companyKey: `acme|${title}`, at: ago(i * DAY), source: 'import', importId: 'i1' });
  const pg = await openPage(stateOf([], { applications: [imp('data engineer', 1), imp('platform engineer', 2)] }));
  await pg.click({ go: 'apps' });
  const rows = [...pg.html().matchAll(/<div class="wrow ">\s*<span>([^<]*)<\/span>/g)].map((m) => unesc(m[1]));
  assert.deepEqual(rows, ['acme · data engineer', 'acme · platform engineer']);
});

test('Skip on a job-site row is the guarded skip', async () => {
  const j = readyJob(44, { siteLinks: INDEED, siteShownAt: ago(0), openedAt: ago(0), siteOpenedAt: ago(0) });
  const pg = await openPage(stateOf([j]), { applyMode: 'attended', apply: { where: 'site' } });
  await pg.press('Not for me');
  assert.deepEqual(pg.sent, [{ action: 'skip', key: j.key }]);
});

test('an approved form that fails its read-back shows as stopped, not as going out next round, and keeps its take-back', async () => {
  const job = setup();
  assert.equal((await real({ action: 'approve', key: job.key, hash: job.sheet.hash })).code, 0);
  for (let i = 0; i < 2; i++) J('sheet', 'readback', job.key, '--read', '[]');
  const st = store.loadState();
  assert.deepEqual(st.jobs[job.key].parked.reasons, ['fill_problem']);
  const pg = await openPage(st, readProfile());
  assert.equal(pg.P.view().jobs.find((j) => j.key === job.key).stage, 'stopped');
  await pg.click({ job: job.key });
  await pg.press('Take back my yes');
  assert.deepEqual(pg.sent, [{ action: 'withdraw', keys: [job.key] }]);
});

test('a job row names each place once, whatever its case', () => {
  const place = (over) => board.boardView({ state: stateOf([mkJob({ key: 'https://boards.greenhouse.io/co78/jobs/78', status: 'reviewed', ...over })]), profile: { applyMode: 'attended' }, overlay: NO_RULES, prefs: {} }).jobs[0].place;
  assert.deepEqual([{ city: 'Remote', remote: true }, { city: 'Toronto', region: 'toronto' }, { city: 'Toronto', remote: true }, { city: '', remote: true }, { city: 'Toronto', region: 'ON' }, { city: 'Remote - US', remote: true }].map(place), ['Remote', 'Toronto', 'Toronto, or remote', 'Remote', 'Toronto, ON', 'Remote - US']);
});

test('a closed job ends its steps on the plain dot, as a skipped job does', async () => {
  const [closed, skipped] = [mkJob({ key: 'https://boards.greenhouse.io/co76/jobs/76', company: 'Co76', status: 'closed', statusAt: ago(3 * DAY), fit: 82 }), mkJob({ key: 'https://boards.greenhouse.io/co77/jobs/77', company: 'Co77', status: 'skipped', statusAt: ago(2 * DAY), skipReason: 'pay: below the floor', fit: 60 })];
  const pg = await openPage(stateOf([closed, skipped]));
  const last = async (j) => { await pg.click({ job: j.key }); return [...pg.html().matchAll(/<li class="([a-z]*)"><span>([^<]*)<\/span>/g)].map((m) => [m[1], m[2]]).at(-1); };
  assert.deepEqual(await last(closed), ['', 'Closed']);
  assert.equal((await last(skipped))[0], '');
});

test('a job with no sheet yet shows no answers, no step under way and no "What I\'ll send"; its current step is its row\'s line; a job the person applies to on a job site still has the facts to copy', async () => {
  const profile = { applyMode: 'attended', facts: { first_name: 'Ada', email: 'ada@example.test' } };
  const rev = mkJob({ key: 'https://boards.greenhouse.io/co70/jobs/70', company: 'Co70', status: 'reviewed', fit: 80 });
  const fresh = mkJob({ key: 'https://boards.greenhouse.io/co71/jobs/71', company: 'Co71', status: 'new' });
  const st = stateOf([rev, fresh]);
  // A reviewed job the report plans waits for its place in the set of 10.
  for (const [j, rowLine] of [[rev, 'Waiting its turn'], [fresh, 'Not checked yet']]) {
    const d = board.jobDetail(j.key, { state: st, profile, overlay: NO_RULES });
    assert.deepEqual([d.fields, d.hash], [[], null], `${j.status}: no answers before a sheet`);
    const pg = await openPage(st, profile);
    await pg.click({ go: 'jobs' });
    await pg.click({ filter: 'all' }); // Jobs opens on the strong fits, and the job not checked yet is not one
    const row = pg.html().split(`data-job="${j.key}">`)[1].split('</button>')[0];
    assert.equal((/<span class="st[^"]*">([^<]*)</.exec(row) || [])[1] || null, rowLine, `${j.status}: the row's line`);
    await pg.click({ job: j.key });
    assert.doesNotMatch(pg.html(), /class="ans/, 'no profile facts listed as what is sent');
    assert.doesNotMatch(pg.html(), /<li class="done"><span>Answers ready/);
    assert.deepEqual([...pg.html().matchAll(/<li class="now"><span>([^<]*)</g)].map((m) => m[1]), rowLine ? [rowLine] : [], `${j.status}: the current step is the row's line`);
    assert.doesNotMatch(pg.html(), /What I’ll send|class="empty"/, `${j.status}: nothing to send yet`);
  }
  const prep = mkJob({ key: 'https://boards.greenhouse.io/co79/jobs/79', company: 'Co79', status: 'shortlisted', fit: 80 });
  const pp = await openPage(stateOf([prep]), profile);
  await pp.click({ job: prep.key });
  assert.match(pp.html(), /<li class="now"><span>Preparing answers/, 'a planned job is being prepared');
  assert.match(pp.html(), /What I’ll send/);
  const site = mkJob({ key: 'https://boards.greenhouse.io/co72/jobs/72', company: 'Co72', status: 'reviewed', fit: 80, siteLinks: INDEED });
  const sd = board.jobDetail(site.key, { state: stateOf([site]), profile: { ...profile, apply: { where: 'site' } }, overlay: NO_RULES });
  assert.equal(sd.site, 'Indeed');
  assert.deepEqual(sd.fields.map((f) => f.value), ['Ada', 'ada@example.test'], 'the saved facts to copy on the job site');
});

test('a job that waits for a fact has its own stage, and the page says what its Today row says, not that it needs a yes', async () => {
  const j = readyJob(73, { status: 'prepared', awaitingApproval: true, missingFacts: ['notice_period'], sheet: { hash: 'h73', passed: false, fields: [EMAIL_FIELD], unanswered: [{ label: 'Notice period', factKey: 'notice_period' }] } });
  const st = stateOf([j]);
  const profile = { applyMode: 'attended', ...LISTED };
  assert.deepEqual(board.asksOf(st, profile, Date.now(), NO_RULES).map((a) => a.kind), ['fact']);
  assert.equal(board.boardView({ state: st, profile, overlay: NO_RULES, prefs: {} }).jobs[0].stage, 'fact');
  assert.equal(board.jobDetail(j.key, { state: st, profile, overlay: NO_RULES }).stage, 'fact');
  const pg = await openPage(st, profile);
  const todayLine = /<span class="st attn">([^<]*)<\/span>/;
  await pg.click({ go: 'jobs' });
  const line = unesc(todayLine.exec(pg.html())[1]);
  assert.notEqual(line, 'Needs your approval');
  await pg.click({ go: 'today' });
  assert.ok(unesc(pg.html()).includes(line), `Today says "${line}" too`);
  await pg.click({ job: j.key });
  assert.doesNotMatch(pg.html(), /Needs your approval/, 'the timeline says it too');
});

test('the first board visit counts the last day as new, so the first view already shows the news the next poll would', async () => {
  const { stateDir } = await import(`${S}paths.mjs`);
  fs.rmSync(path.join(stateDir(), 'board.json'), { force: true });
  const now = Date.now();
  const since = board.lastSeen({ touch: true, now });
  const j = mkJob({ key: 'https://boards.greenhouse.io/co74/jobs/74', company: 'Co74', status: 'reviewed', fit: 80, firstSeen: ago(3600000) });
  const old = mkJob({ key: 'https://boards.greenhouse.io/co75/jobs/75', company: 'Co75', status: 'reviewed', fit: 80, firstSeen: ago(3 * DAY) });
  const jobs = board.boardView({ state: stateOf([j, old]), profile: { applyMode: 'attended' }, overlay: NO_RULES, prefs: {}, since }).jobs;
  assert.deepEqual(jobs.map((x) => [x.company, x.isNew]), [['Co74', true], ['Co75', false]]);
  assert.equal(board.lastSeen({ touch: true, now: now + 60000 }), since, 'a reload within the hour keeps the same start');
  assert.equal(board.lastSeen({ now: now + 120000 }), since, 'a poll gets the same start, so an unchanged view keeps its ETag');
});

// ---- "Approve and send" starts the send at once ------------------------------------------------------------------------------------
const real2 = async (body) => { const r = await real(body); return { code: r.code, result: r.json }; };
const fresh = () => ({ holder: 'w', heartbeat: new Date().toISOString(), alive: new Date().toISOString(), pid: process.pid });

test('a yes on the board pokes once for the whole click, after its last yes', async () => {
  store.updateState((s) => { Object.assign(s, stateOf([readyJob(51), readyJob(52)])); });
  const pg = await openPage(store.loadState(), { applyMode: 'attended' }, { act: real2 });
  await pg.press('Send these 2');
  assert.deepEqual(pg.sent.map((b) => b.action), ['approve', 'approve', 'poke'], 'one poke, after both yeses');
  const s = store.loadState();
  assert.ok(s.approvals[readyJob(51).key] && s.approvals[readyJob(52).key]);
  assert.ok(Date.parse(s.poke) > Date.now() - 60000, 'the poke is in the state');
});

test('a running watcher wakes the session in seconds after a yes on the board, not at its next tick; a busy round takes the job when it ends', async () => {
  const job = setup();
  await watcher.runWatcher({ write: () => {}, sleep: async () => {}, maxTicks: 1 }); // its one notice that the job waits for a yes: the day is quiet after it
  let slept = 0, steps = 0;
  const lines = [];
  const sleep = async (ms) => {
    slept += ms;
    if (++steps === 2) { // the person says yes while the watcher waits
      assert.equal((await real({ action: 'approve', key: job.key, hash: job.sheet.hash })).code, 0);
      assert.equal((await real({ action: 'poke' })).code, 0);
    }
  };
  const r = await watcher.runWatcher({ write: (l) => lines.push(l), sleep, maxTicks: 5 });
  assert.equal(r.reason, 'due');
  assert.match(lines.at(-1), /Due: 1 apply_ready[.;]/);
  assert.ok(slept < lease.TICK_MS, `woken after ${slept} ms of waiting, not a full tick`);
  // While a round runs no watcher waits: the yes and its poke change nothing until the round ends, and then the watcher does not start
  // before the session hands the job out (J work --commit), so the round's end takes it.
  const next = setup();
  assert.equal((await real({ action: 'approve', key: next.key, hash: next.sheet.hash })).code, 0);
  assert.equal((await real({ action: 'poke' })).code, 0);
  const end = await watcher.runWatcher({ write: () => {}, sleep: async () => {}, maxTicks: 1 });
  assert.deepEqual([end.reason, end.open], ['unclaimed', [next.key]]);
});

test('an approved job reads Queued to send while the loop runs, Sending while Chrome has it, and says how to start the loop when none runs', async () => {
  const line = async (st) => {
    const pg = await openPage(st);
    await pg.click({ go: 'jobs' });
    return unesc(/<span class="st[^"]*">([^<]*)<\/span>/.exec(pg.html())[1]);
  };
  const approved = (more = {}, job = {}) => { const j = readyJob(53, job); return stateOf([j], { approvals: { [j.key]: { sheetHash: 'h53', at: ago(0) } }, ...more }); };
  const noLoop = 'Approved. Tell Claude Code “continue my job search” to send it.';
  assert.equal(await line(approved({ lease: fresh() })), 'Queued to send');
  assert.equal(await line(approved({ lease: fresh() }, { inFlight: SENDING('h53') })), 'Sending');
  assert.equal(await line(approved({}, { mayAt: ago(0) })), 'Sending', 'past its last submit check');
  assert.equal(await line(approved()), noLoop);
  assert.equal(await line(approved({ lease: { ...fresh(), alive: ago(10 * 60000), heartbeat: ago(10 * 60000) } })), noLoop, 'a stale lease is no loop');
  assert.equal(await line(approved({ claims: { 'x|employer_page': { at: ago(60000) } } })), noLoop, 'handed-out work is no sign of a loop: it outlives the session by 20 minutes');
  // The toast says the same.
  const say = async (more) => { const pg = await openPage(stateOf([readyJob(54)], more)); await pg.press('Send Co54'); return unesc(pg.toast()); };
  assert.match(await say({ lease: fresh() }), /Approved\. Co54 is queued to send\./);
  assert.match(await say({}), /Approved\. Tell Claude Code “continue my job search” to send it\./);
});

test('while the loop runs a chat question waits for the chat, and with no loop the board gives the words that start it', async () => {
  const lead = { key: 'l1', channel: 'email', email: 'hi@pebble.test', emailFromPost: true, intro: { subject: 'Hello', text: 'Hi there.' }, status: 'new' };
  const on = await openPage(stateOf([], { leads: [lead], lease: fresh() })), off = await openPage(stateOf([], { leads: [lead] }));
  assert.equal(on.button('Copy those words'), null, 'the running loop asks in chat on its own');
  assert.ok(off.button('Copy those words'));
  // The first run: with no loop the page says once how to start it, with no status line under it; the running loop keeps its status.
  assert.match(unesc(off.html()), /<p class="facts">Tell Claude Code “continue my job search”/);
  assert.doesNotMatch(off.html(), /class="status/);
  assert.match(on.html(), /class="status[^"]*"><i><\/i>Running/);
});

test('a decided job loses its Strong fit badge, a saved answer has no source line, and Applications shows only lists with rows', async () => {
  const badge = async (over) => { const j = readyJob(61, over); const pg = await openPage(stateOf([j])); await pg.click({ job: j.key }); return /badge ok/.test(pg.html()); };
  assert.equal(await badge({}), true, 'a job still to decide keeps it');
  for (const status of ['submitted', 'skipped', 'closed']) assert.equal(await badge({ status, statusAt: ago(DAY) }), false, status);
  // One answer from the profile, one from an earlier form: only the second says where it came from.
  const j = readyJob(62, { sheet: { hash: 'h62', passed: true, fields: [EMAIL_FIELD, { label: 'Notice period', value: '2 weeks', tag: 'answer' }] } });
  const pg = await openPage(stateOf([j]));
  await pg.click({ job: j.key });
  assert.deepEqual([...pg.html().matchAll(/<span>([^<]*)<\/span>(?:<button[^>]*>[^<]*<\/button>)?<\/div><div class="v">[^<]*<\/div>(<div class="s)?/g)].map((m) => [m[1], Boolean(m[2])]), [['Email', false], ['Notice period', true]]);
  // A follow-up row asks its question once, in its summary.
  const late = readyJob(63, { status: 'submitted', statusAt: ago(20 * DAY) });
  const fu = await openPage(stateOf([late], { applications: [{ key: late.key, companyKey: 'co63|software engineer', at: ago(20 * DAY) }] }));
  assert.match(fu.html(), /data-row="follow:[^"]*"[^]*?<div class="nin"><div><p class="sub">You applied/);
  // Applications: an interview, and a question that waits on Today. Only the Interviews list shows, and its row needs no label.
  const iv = readyJob(64, { status: 'interview', statusAt: ago(DAY) });
  const lead = { key: 'l1', channel: 'email', email: 'hi@pebble.test', emailFromPost: true, intro: { subject: 'Hello', text: 'Hi there.' }, status: 'new' };
  const ap = await openPage(stateOf([iv], { applications: [{ key: iv.key, companyKey: 'co64|software engineer', at: ago(5 * DAY) }], leads: [lead] }));
  assert.match(ap.html(), /data-row="chat:email"/, 'the question waits on Today');
  await ap.click({ go: 'apps' });
  assert.equal((ap.html().match(/<section class="sec">/g) || []).length, 1);
  assert.deepEqual([...ap.html().matchAll(/class="wrow [^"]*"[^>]*><span>([^<]*)<\/span><span>([^<]*)<\/span>/g)].map((m) => [unesc(m[1]), m[2]]), [['Co64 · Software Engineer', '']]);
});

// ---- An approved job's stage is the one the work list acts on ------------------------------------------------------------------------
const yesIn = (st) => (b) => { if (b.action === 'approve') st.approvals[b.key] = { sheetHash: b.hash, at: ago(0) }; return { code: 0, result: {} }; };
const AUTO = { applyMode: 'auto_no_new', facts: {}, unattended: { hosts: ['*'], roles: ['engineer'], places: ['Berlin'], minScore: 80 } };
const jobLine = async (pg) => { await pg.click({ go: 'jobs' }); return unesc(/<span class="st[^"]*">([^<]*)<\/span>/.exec(pg.html())[1]); };

test('an approved job the work list does not hand out never reads Queued to send: it shows what it waits for, as Today does', async () => {
  const j = readyJob(65, { mark: 'possible', fit: 70 });
  const st = stateOf([j], { approvals: { [j.key]: { sheetHash: 'h65', at: ago(0) } }, lease: fresh() });
  // One check: the board says queued only for a job the work list hands out (an auto mode with no consent holds even a job with a yes).
  for (const profile of [AUTO, { applyMode: 'attended' }]) {
    const stage = board.boardView({ state: st, profile, overlay: NO_RULES, prefs: {} }).jobs[0].stage;
    assert.equal(stage === 'approved', !work.waitsForPerson(st, profile, { reason: 'apply_ready', key: j.key }, NO_RULES), profile.applyMode);
  }
  const pg = await openPage(st, AUTO);
  const ask = unesc(/data-row="chat:consent"[^]*?<h3>([^<]*)<\/h3>/.exec(pg.html())[1]);
  assert.equal(await jobLine(pg), ask, 'the job says what its Today row asks');
  // The yes on the board says so too, not that it is queued.
  const st2 = stateOf([readyJob(66, { mark: 'possible', fit: 70 })], { lease: fresh() });
  const pg2 = await openPage(st2, AUTO, { act: yesIn(st2) });
  await pg2.press('Send Co66');
  assert.equal(unesc(pg2.toast()).replace(/<[^>]+>/g, '').replace(/Undo$/, ''), `Approved. ${ask}`);
});

test('a job past its last submit check stays Sending after its yes is taken back, and offers no new yes', async () => {
  const j = readyJob(67, { mayAt: ago(0) }); // the take-back removed its yes
  const pg = await openPage(stateOf([j], { lease: fresh() }));
  assert.equal(pg.button('Send Co67'), null, 'no new yes while it may be going out');
  assert.equal(await jobLine(pg), 'Sending');
  await pg.click({ job: j.key });
  assert.equal(pg.button('Send'), null);
  assert.equal(pg.button('Take back my yes'), null, 'its yes is gone already');
});

test('a recorded stop wins over Preparing answers and Queued to send, and a fact the person can answer keeps its question', () => {
  const stage = (j, more = {}) => board.boardView({ state: stateOf([j], { lease: fresh(), ...more }), profile: { applyMode: 'attended' }, overlay: NO_RULES, prefs: {} }).jobs[0].stage;
  const yes = (j) => ({ approvals: { [j.key]: { sheetHash: j.sheet.hash, at: ago(0) } } });
  const noTools = readyJob(68, { noChromeTools: true });
  assert.equal(stage(noTools, yes(noTools)), 'stopped', 'Chrome tools missing after the yes');
  assert.equal(stage(readyJob(69, { status: 'prepared', parked: { key: 'k', reasons: ['form_changed'] }, sheet: { hash: 'h69', passed: false, fields: [EMAIL_FIELD] } })), 'stopped', 'a failed sheet check');
  assert.equal(stage(readyJob(70, { parked: { key: 'k', reasons: ['needs_facts'] }, sheet: { hash: 'h70', passed: false, fields: [EMAIL_FIELD], unanswered: [{ label: 'Notice period', factKey: 'notice_period' }] } })), 'fact');
});

test('a job under a fill-only rule never reads as sent: after the fill the person submits, and "I applied" is there', async () => {
  const j = readyJob(71);
  const st = stateOf([j], { approvals: { [j.key]: { sheetHash: 'h71', at: ago(0) } }, lease: fresh() });
  const stage = (overlay) => board.boardView({ state: st, profile: { applyMode: 'attended' }, overlay, prefs: {} }).jobs[0].stage;
  assert.equal(stage(NO_RULES), 'approved');
  assert.equal(stage({ rules: [{ effect: 'fill_only', value: 'co71' }] }), 'fill', 'a company-wide rule');
  const filled = stateOf([{ ...j, fillOnly: true, fillReady: { at: ago(0) } }], { approvals: st.approvals, lease: fresh() });
  const pg = await openPage(filled);
  assert.equal(await jobLine(pg), 'Filled in, you submit');
  await pg.click({ job: j.key });
  assert.ok(pg.button('I applied'));
});

test('the checked Today row after a yes says what the person did, so it is still true after the job goes out', async () => {
  const j = readyJob(72);
  const st = stateOf([j], { lease: fresh() });
  const pg = await openPage(st, undefined, { act: yesIn(st) });
  await pg.press('Send Co72');
  Object.assign(st.jobs[j.key], { status: 'submitted', statusAt: ago(0) });
  st.applications.push({ key: j.key, companyKey: 'co72|software engineer', at: ago(0) });
  await pg.tick();
  const row = unesc(/<div class="nr done" data-row="approve">([^]*?)<\/div><\/div>/.exec(pg.html())[1]);
  assert.doesNotMatch(row, /queued|continue my job search/i);
});

test('the page stays busy from a yes until it is drawn again, so a second click sends no old card', async () => {
  const st = stateOf([readyJob(73)], { lease: fresh() });
  let release;
  const held = new Promise((r) => { release = r; });
  const pg = await openPage(st, undefined, { act: async (b) => { if (b.action === 'poke') await held; return yesIn(st)(b); } });
  const send = pg.button('Send Co73').data;
  const first = pg.click(send);
  while (!pg.sent.some((b) => b.action === 'poke')) await new Promise((r) => setImmediate(r));
  const second = pg.click(send); // the card is still on screen while the wake request runs
  release();
  await Promise.all([first, second]);
  assert.deepEqual(pg.sent.map((b) => b.action), ['approve', 'poke']);
});

test('the approve message counts the jobs, not the first letter of a name', async () => {
  const say = async (jobs) => { const st = stateOf(jobs, { lease: fresh() }); const pg = await openPage(st, undefined, { act: yesIn(st) }); await pg.press(jobs.length === 1 ? `Send ${jobs[0].company}` : `Send these ${jobs.length}`); return unesc(pg.toast()); };
  assert.match(await say([readyJob(74, { company: '1Password' })]), /1Password is queued to send\./);
  assert.match(await say([readyJob(75), readyJob(76)]), /Co75 and Co76 are queued to send\./);
});

// ---- The job page tells the truth about answers and who sent them ----------------------------------------------------------------
const stepsOf = (pg) => [...pg.html().matchAll(/<li class="([^"]*)"><span>([^<]*)<\/span>/g)].map((m) => [unesc(m[2]), m[1]]);

test('a form that failed its check is not "Answers ready", and a job loaded after Today\'s poll names its own question', async () => {
  const j = readyJob(81);
  const st = stateOf([j]);
  const pg = await openPage(st);
  // After Today's last poll, the form check finds a required answer missing: Today still has the old card.
  Object.assign(st.jobs[j.key], { status: 'prepared', awaitingApproval: true, missingFacts: ['notice_period'], sheet: { hash: 'h81b', passed: false, fields: [EMAIL_FIELD], unanswered: [{ label: 'Notice period', factKey: 'notice_period' }] } });
  await pg.click({ job: j.key });
  const steps = stepsOf(pg);
  assert.deepEqual(steps.slice(1, 3), [['A question on the form', 'now'], ['Sent', 'todo']]);
  assert.doesNotMatch(pg.html(), /Answers ready|Needs your approval/);
});

test('a toast shown before the person opens a job moves to the top there, clear of the job\'s buttons', async () => {
  const [ready, other] = [readyJob(82), mkJob({ key: 'https://boards.greenhouse.io/co83/jobs/83', company: 'Co83', status: 'reviewed', fit: 80 })];
  const st = stateOf([ready, other], { lease: fresh() });
  const pg = await openPage(st, undefined, { act: yesIn(st) });
  await pg.press('Send Co82');
  assert.match(pg.toast(), /Undo/);
  assert.equal(pg.bodyClass.has('onjob'), false);
  await pg.click({ job: other.key });
  assert.match(pg.toast(), /Undo/, 'the same toast');
  assert.equal(pg.bodyClass.has('onjob'), true);
  assert.match(fs.readFileSync(board.PAGE, 'utf8'), /\nbody\.onjob #toast \.toast\{[^}]*\btop:\s*\d/, 'the job view puts it at the top');
  await pg.click({ go: 'today' });
  assert.equal(pg.bodyClass.has('onjob'), false);
});

test('"Yes, I applied" on a job-site card already on the list says so, on Today and in job detail', async () => {
  const site = (i) => readyJob(i, { siteLinks: INDEED, siteShownAt: ago(DAY), openedAt: ago(DAY), siteOpenedAt: ago(DAY) });
  const [a, b] = [site(84), site(85)];
  const act = (body) => ({ code: 0, result: body.action === 'siteApplied' ? { key: body.key, recorded: 'yes', already: true } : {} });
  const pg = await openPage(stateOf([a, b]), { applyMode: 'attended', apply: { where: 'site' } }, { act });
  await pg.press('Yes, I applied');
  assert.equal(pg.sent.at(-1).action, 'siteApplied');
  assert.match(unesc(pg.toast()), /Already added: your Co\d+ application\./);
  await pg.click({ job: b.key });
  await pg.press('I applied');
  assert.match(unesc(pg.toast()), /Already added: your Co85 application\./, 'in job detail');
});

test('after a person applied on their own, the job page lists no profile facts as sent, and their copied answers stay theirs', async () => {
  const profile = { applyMode: 'attended', facts: { email: 'pat@example.test', notice_period: '2 weeks' } };
  const own = mkJob({ key: 'https://boards.greenhouse.io/co86/jobs/86', company: 'Co86', status: 'submitted', statusAt: ago(DAY), fit: 80, applied: { source: 'person', via: 'open', at: ago(DAY) } });
  const copied = readyJob(87, { status: 'submitted', statusAt: ago(DAY), applied: { source: 'person', via: 'open', at: ago(DAY) } });
  const st = stateOf([own, copied], { applications: [own, copied].map((j) => ({ key: j.key, companyKey: `${j.company.toLowerCase()}|software engineer`, at: ago(DAY), source: 'person' })) });
  const pg = await openPage(st, profile);
  await pg.click({ job: own.key });
  assert.doesNotMatch(pg.html(), /class="ans|What I sent/);
  assert.deepEqual(stepsOf(pg).map(([t]) => t).slice(0, 2), ['Found', 'You applied']);
  await pg.click({ job: copied.key });
  assert.doesNotMatch(pg.html(), /What I sent/);
  assert.match(pg.html(), /Answers I prepared/);
  assert.equal(pg.button('Copy'), null, 'no Copy buttons added');
});

test('a job stopped at its form before any yes shows the stop as the step under way, once', async () => {
  const j = readyJob(88, { status: 'stopped', statusAt: ago(0), parked: { key: 'k', reasons: ['form_changed'] }, sheet: { hash: 'h88', passed: false, fields: [EMAIL_FIELD] } });
  const pg = await openPage(stateOf([j]));
  await pg.click({ job: j.key });
  const steps = stepsOf(pg);
  assert.deepEqual(steps.slice(1, 3), [['Stopped, needs you', 'now'], ['Sent', 'todo']]);
  assert.equal(steps.filter(([t]) => t === 'Stopped, needs you').length, 1);
  assert.doesNotMatch(pg.html(), /<span>Stopped, needs you<\/span><span>Stopped, needs you/);
});

// ---- The sets of 10 and the layoff search (#26) on the board --------------------------------------------------------------------------
const LAYOFF = 'Laid off 12% of staff in October 2026';

test('the approve card shows a job’s warning, and a job with a warning gets its own yes, never a place in "Send these"', async () => {
  const warn = readyJob(91, { warnings: [LAYOFF], holdWarnings: [LAYOFF] });
  const st = stateOf([warn, readyJob(92), readyJob(93)]);
  const card = board.asksOf(st, { applyMode: 'attended', ...LISTED }, Date.now(), NO_RULES).find((a) => a.kind === 'approve').jobs.find((c) => c.key === warn.key);
  assert.deepEqual(card.warnings, [LAYOFF], 'the card carries the warning the chat shows with its approval');
  const pg = await openPage(st);
  assert.match(pg.html(), new RegExp(`<b>Co91</b> · Software Engineer</p><p class="d">${LAYOFF}</p>`), 'the warning is on its card');
  await pg.press('Send these 2');
  assert.deepEqual(pg.sent.filter((b) => b.action === 'approve').map((b) => b.key).sort(), [readyJob(92).key, readyJob(93).key], 'the group send leaves it out');
});

test('in an auto mode a ready job that needs no yes says it goes out on its own, never "Preparing answers", and can still be skipped', async () => {
  const profile = { ...AUTO, ...LISTED };
  const sendable = { fit: 95, placeFit: 'yes', placeFitFor: ['Berlin'] }; // a job the unattended rules take
  const st = stateOf([readyJob(94, sendable), readyJob(95, { fit: 85 })], { lease: fresh() });
  ap.recordConsent(st, profile, NO_RULES, Date.now(), 'skip');
  const stages = () => Object.fromEntries(board.boardView({ state: st, profile, overlay: NO_RULES, prefs: {} }).jobs.map((x) => [x.company, x.stage]));
  assert.deepEqual(stages(), { Co94: 'auto', Co95: 'waiting' }, 'a score under the unattended bar still waits for a yes');
  st.jobs[readyJob(94).key].inFlight = SENDING('h94');
  assert.equal(stages().Co94, 'sending', 'in Chrome now');
  delete st.jobs[readyJob(94).key].inFlight;
  const pg = await openPage(st, profile);
  assert.match(pg.html(), /Running · Co94 is queued to send/, 'the status line counts it as queued');
  assert.equal(await jobLine(pg), 'Queued to send');
  await pg.click({ job: readyJob(94).key });
  assert.deepEqual(stepsOf(pg).slice(1, 4), [['Answers ready', 'done'], ['Goes out on its own', 'done'], ['Queued to send', 'now']]);
  assert.ok(pg.button('Not for me'), 'the person can still stop it');
  assert.equal(pg.button('Take back my yes'), null, 'it has no yes to take back');
  const off = stateOf([readyJob(94, sendable)]);
  ap.recordConsent(off, profile, NO_RULES, Date.now(), 'skip');
  assert.equal(await jobLine(await openPage(off, profile)), 'Ready. Tell Claude Code “continue my job search” to send it.');
  // A fill-only job is filled for the person, so it has no step that says it goes out on its own.
  const fill = stateOf([readyJob(98, { ...sendable, fillOnly: true })], { lease: fresh() });
  ap.recordConsent(fill, profile, NO_RULES, Date.now(), 'skip');
  const fp = await openPage(fill, profile);
  await fp.click({ job: readyJob(98).key });
  assert.deepEqual(stepsOf(fp).slice(1, 3), [['Answers ready', 'done'], ['I’ll fill it in Chrome. You press Submit.', 'now']]);
});

test('a planned job that waits for its place in the set of 10 says "Waiting its turn", as the report does, with no step under way', async () => {
  const wait = mkJob({ key: 'https://boards.greenhouse.io/co96/jobs/96', company: 'Co96', status: 'reviewed', fit: 82 });
  const unplanned = mkJob({ key: 'https://boards.greenhouse.io/co97/jobs/97', company: 'Co97', status: 'reviewed', fit: 81, employerPosting: null });
  const profile = { applyMode: 'attended', ...LISTED };
  const site = mkJob({ key: 'https://boards.greenhouse.io/co99/jobs/99', company: 'Co99', status: 'reviewed', fit: 80, employerPosting: null, siteLinks: INDEED });
  const st = stateOf([wait, unplanned, site]);
  const stages = (prof) => Object.fromEntries(board.boardView({ state: st, profile: prof, overlay: NO_RULES, prefs: {} }).jobs.map((x) => [x.company, x.stage]));
  assert.deepEqual(stages(profile), { Co96: 'turn', Co97: null, Co99: null }, 'only a job the report plans waits its turn');
  // A job the person applies to on a job site waits for no place: Today offers its page now.
  assert.notEqual(stages({ ...profile, apply: { where: 'site', source: 'person' } }).Co99, 'turn');
  const pg = await openPage(st, profile);
  await pg.click({ job: wait.key });
  assert.deepEqual(stepsOf(pg).slice(1, 3), [['Waiting its turn', 'now'], ['Preparing answers', 'todo']]);
});

// ---- the first run: the first search, the pick, and the kept jobs until the first application -----------------------------------
const T0 = ago(2 * 3600000);
const pickAt = (over = {}) => ({ start: { firstAt: T0, pick: { status: 'pending', at: T0, ...over } } });
const PICKED = { start: { firstAt: T0, pick: { status: 'done', at: T0, doneAt: ago(3600000), how: 'picked' } } };
const SEARCHER = { applyMode: 'attended', ...LISTED, search: { role: 'ML engineer', place: 'Seattle', remote: false } };
// A job the first search found and the check kept, checked an hour and a half ago (before the pick ended).
const found = (i, by, over = {}) => mkJob({ key: `https://boards.greenhouse.io/f${i}/jobs/${i}`, company: `Found${i}`, title: `Engineer ${i}`, city: 'Seattle', status: 'reviewed', fit: 90 - i, foundBy: by, checkedAt: ago(5400000), ...over });
const sourceLines = (html) => [...html.matchAll(/<div class="step [^"]*"><span class="dot">[^<]*<\/span><div><b>([^<]*)<\/b><span>([^<]*)<\/span>/g)].map((m) => [m[1], m[2]]);

test('while the first search runs, Today shows how far it got from what the searches store, and never the line to continue', async () => {
  const st = stateOf([], pickAt());
  const sweep = ss.startSearch(st, { kind: 'sweep', input: {}, selected: 400 });
  bs.persistBox(st, { at: ago(0), words: bs.parseWords({ title: ['engineer'] }), jobs: [], entries: Array.from({ length: 100 }, (_, i) => ({ b: { name: `B${i}`, ats: 'greenhouse', token: `b${i}` }, ok: true })), foundBy: sweep });
  let html = unesc((await openPage(st, SEARCHER)).html());
  assert.match(html, /<h1>Finding your first jobs<\/h1><p class="facts">ML engineer roles in Seattle\. In person\.<\/p>/);
  assert.match(html, /Step 1 of 4 · about 2 minutes left/, 'the time left from the sweep’s own estimate: 300 boards to read');
  assert.match(html, /aria-valuenow="6"/, 'a quarter of the first of four sources');
  assert.doesNotMatch(html, /continue my job search/, 'no loop runs yet');
  // The sweep ends with its jobs, and Hacker News starts.
  for (const j of [found(1, sweep), found(2, sweep), found(3, sweep, { mark: 'possible', fitLine: 'level one step off' })]) st.jobs[j.key] = j;
  ss.finishSearch(st, sweep, { found: 3, new: 3 });
  ss.startSearch(st, { kind: 'hn', input: {} });
  html = unesc((await openPage(st, SEARCHER)).html());
  assert.match(html, /Step 2 of 4<\/span>/, 'no time left: only the sweep has an estimate');
  assert.deepEqual(sourceLines(html), [['Company job boards', '3 jobs found'], ['Hacker News “Who is hiring?”', 'Reading now'], ['YC startups', 'Next'], ['Job sites', 'Next']]);
  assert.match(html, /<h2>2 good fits so far<\/h2>/);
  assert.deepEqual([...html.matchAll(/<button class="at" data-job="[^"]*"><b>([^<]*)<\/b>/g)].map((m) => m[1]), ['Found1', 'Found2']);
  assert.match(html, /Nothing is sent\. When the search ends, you pick which jobs I work on\./);
  // The round ended: a source that never ran is left out, and a search left open counts as read.
  st.search.rounds.push({ at: ago(0) });
  html = unesc((await openPage(st, SEARCHER)).html());
  assert.match(html, /Checking the jobs I found/);
  assert.deepEqual(sourceLines(html).map((x) => x[0]), ['Company job boards', 'Hacker News “Who is hiring?”']);
});

test('a first search that ended with no good fit says so, and not that it is still checking', async () => {
  const st = stateOf([], pickAt());
  const hn = ss.startSearch(st, { kind: 'hn', input: {} });
  st.jobs[found(1, hn).key] = found(1, hn, { mark: 'possible', fitLine: 'level one step off' });
  ss.finishSearch(st, hn, { found: 1, new: 1 });
  st.search.rounds.push({ at: ago(0) });
  const html = unesc((await openPage(st, SEARCHER)).html());
  assert.match(html, /Search done/);
  assert.match(html, /<h2>No good fits yet<\/h2><\/div><p class="lead">I’ll look again at the next search\.<\/p>/);
  assert.doesNotMatch(html, /still checking/);
});

test('the pick shows the jobs the chat listed, in its order; Keep and Not for me stay on the page until Start, which keeps and then skips', async () => {
  const js = [found(1, 's1'), found(2, 's1'), found(3, 's1', { mark: 'possible', fitLine: 'level one step off' })];
  const pg = await openPage(stateOf(js, pickAt({ shownAt: ago(60000), shown: [js[2].key, js[0].key, js[1].key] })), SEARCHER);
  assert.deepEqual([...pg.html().matchAll(/<article class="card pk"><div class="m"><span><b>([^<]*)<\/b>/g)].map((m) => m[1]), ['Found3', 'Found1', 'Found2'], 'the chat’s order');
  assert.match(pg.html(), /<h1>3 jobs I like for you<\/h1>/);
  assert.match(pg.html(), /<span class="tag">Possible<\/span><\/div>\s*<h3>Engineer 3<\/h3><p class="w">level one step off<\/p>/, 'a possible job names its doubt');
  assert.equal(pg.button('Start').disabled, true, 'nothing kept: Start waits');
  await pg.click({ a: 'pick', k: js[2].key, v: 'keep' });
  await pg.click({ a: 'pick', k: js[0].key, v: 'keep' });
  await pg.click({ a: 'pick', k: js[1].key, v: 'skip' });
  await pg.click({ a: 'pick', k: js[1].key, v: 'skip' }); // Undo
  assert.doesNotMatch(pg.html(), /Skipped\./);
  await pg.click({ a: 'pick', k: js[1].key, v: 'skip' });
  assert.deepEqual(pg.sent, [], 'Keep and Not for me change only the page');
  assert.match(pg.html(), /<span>Skipped\.<\/span>/);
  assert.match(pg.html(), /2 jobs kept\. The rest stay in your Jobs tab\./);
  await pg.press('Start on these 2');
  assert.deepEqual(pg.sent, [{ action: 'keep', keys: [js[2].key, js[0].key] }, { action: 'skip', key: js[1].key }, { action: 'poke' }], 'one poke after the whole click');
});

test('the board’s keep runs J keep: the job is kept and the pick ends', async () => {
  const j = found(5, 's1');
  store.updateState((s) => { Object.assign(s, stateOf([j], pickAt())); });
  const r = await real({ action: 'keep', keys: [j.key] });
  assert.equal(r.code, 0, JSON.stringify(r.json));
  const s = store.loadState();
  assert.deepEqual([s.jobs[j.key].kept, s.start.pick.status], [true, 'done']);
  assert.equal((await real({ action: 'keep', keys: ['https://not.a.saved/job'] })).code, 2, 'a key the state does not hold never reaches the skill');
});

// A prepared form that asks one fact the profile lacks.
const asksFact = (i, name, label, over = {}) => readyJob(i, { status: 'prepared', awaitingApproval: true, missingFacts: [name], sheet: { hash: `h${i}`, passed: false, fields: [EMAIL_FIELD], unanswered: [{ label, factKey: name }] }, ...over });

test('after the pick Today asks the kept jobs’ form questions one at a time, leaves other questions in the list, and shows each kept job’s steps', async () => {
  const a = asksFact(91, 'notice_period', 'Notice period', { kept: true, fit: 95 });
  const b = asksFact(92, 'salary_expectation', 'Pay range', { kept: true, fit: 90 });
  const other = asksFact(93, 'start_date', 'Start date', { fit: 85 }); // found after the pick: not kept, and not waiting for a keep
  const ready = readyJob(94, { kept: true, fit: 84 });
  const left = found(6, 's1'); // in the pick and not kept
  const st = stateOf([a, b, other, ready, left], PICKED);
  const act = (body) => { if (body.action === 'facts') Object.assign(st.jobs[body.key], { status: 'apply_ready', awaitingApproval: false, missingFacts: [], sheet: { hash: 'h92b', passed: true, fields: [EMAIL_FIELD] } }); return { code: 0, result: {} }; };
  const pg = await openPage(st, undefined, { act });
  const html = () => unesc(pg.html());
  assert.match(html(), /<p class="facts">3 applications in progress\. Nothing is sent without your yes\.<\/p>/);
  assert.match(html(), /<h2>One question<\/h2><span class="aside">1 of 2<\/span>[^]*data-fact="notice_period"/);
  assert.deepEqual([...pg.html().matchAll(/class="nr[^"]*" data-row="([^"]*)"/g)].map((m) => m[1]), ['approve', `fact:${other.key}`], 'the other job’s question stays in the list');
  const tracks = Object.fromEntries([...pg.html().matchAll(/data-job="([^"]*)"><b>[^]*?<div class="track">(.*?)<\/div>/g)].map((m) => [m[1], /<b>([^<]*)<\/b>/.exec(m[2])[1]]));
  assert.deepEqual(tracks, { [a.key]: 'Answers', [b.key]: 'Answers', [ready.key]: 'Your yes' });
  assert.ok(buttonIn(pg.html(), 'Look and approve').data.job === ready.key);
  assert.match(html(), /1 more job is in your <button class="link" data-go="jobs">Jobs tab<\/button>\. Keep it to add it here\./);
  await pg.press('Skip it');
  assert.match(html(), /<span class="aside">2 of 2<\/span>[^]*data-fact="salary_expectation"/);
  pg.document.querySelectorAll = (q) => (q.includes(`fact:${b.key}`) ? [{ value: '$180K', dataset: { fact: 'salary_expectation' } }] : []);
  await pg.press('Save');
  assert.deepEqual(pg.sent, [{ action: 'facts', key: b.key, facts: { salary_expectation: '$180K' } }]);
  assert.doesNotMatch(pg.html(), /One question/, 'the skipped one stays hidden on this visit');
  assert.equal([...pg.html().matchAll(/>Look and approve</g)].length, 2, 'the answered form waits for its yes');
});

test('after the pick one question that several kept forms ask is asked once, naming each form', async () => {
  const a = asksFact(96, 'start_date', 'Earliest start date', { kept: true, fit: 95, company: 'Alpha' });
  const b = asksFact(97, 'start_date', 'Start date', { kept: true, fit: 90, company: 'Beta' });
  const pg = await openPage(stateOf([a, b], PICKED));
  const html = unesc(pg.html());
  assert.match(html, /<h2>One question<\/h2><span class="aside">1 of 1<\/span>/);
  assert.match(html, /The forms of Alpha and Beta ask\./);
});

test('Applications and the plant come with the first application; before it the view is still there for a link to it', async () => {
  const plant = /<svg viewBox="0 0 108 124"/;
  const pg = await openPage(stateOf([readyJob(95)]));
  assert.doesNotMatch(pg.html(), /data-go="apps"/, 'no tab and no plant to open it');
  assert.doesNotMatch(pg.html(), plant);
  await pg.click({ go: 'apps' });
  assert.match(pg.html(), /Your first applications will show up here\./);
  assert.doesNotMatch(pg.html(), plant);
  const sent = readyJob(96, { status: 'submitted', statusAt: ago(DAY) });
  const after = await openPage(stateOf([sent], { applications: [{ key: sent.key, companyKey: 'co96|software engineer', at: ago(DAY) }] }));
  assert.match(after.html(), /data-go="apps" data-label="Applications"/);
  assert.match(after.html(), /<button class="pic" data-go="apps"[^>]*>(?:(?!<\/button>)[^])*<svg viewBox="0 0 108 124"/);
});

test('Jobs opens on the strong fits while there is one, else on every job, and a list the person picks stays', async () => {
  const maybe = readyJob(98, { mark: 'possible' });
  const pg = await openPage(stateOf([readyJob(97), maybe]));
  await pg.click({ go: 'jobs' });
  assert.match(pg.html(), /<button class="chip on" data-filter="fit">/);
  assert.equal((pg.html().match(/class="jr"/g) || []).length, 1);
  await pg.click({ filter: 'all' });
  await pg.click({ go: 'today' });
  await pg.click({ go: 'jobs' });
  assert.match(pg.html(), /<button class="chip on" data-filter="all">/, 'the person’s own pick stays');
  const none = await openPage(stateOf([maybe]));
  await none.click({ go: 'jobs' });
  assert.match(none.html(), /<button class="chip on" data-filter="all">/);
});

test('after the first application New jobs has Keep only for a job that waits for a keep, and a ready card lists its answers with a Not for me', async () => {
  const left = found(7, 's1'); // in the pick and not kept
  const prep = found(8, 's1', { status: 'shortlisted', kept: true });
  const later = found(9, 's9', { checkedAt: ago(60000) }); // checked after the pick: worked on as for anyone
  const fields = [EMAIL_FIELD, { label: 'Notice period', value: '2 weeks', tag: 'answer' }, { label: 'Work authorization', value: 'Yes', tag: 'fact' }, { label: 'Pay range', value: '$180K', tag: 'fact' }];
  const ready = readyJob(99, { kept: true, sheet: { hash: 'h99', passed: true, fields } });
  const sent = readyJob(100, { status: 'submitted', statusAt: ago(DAY) });
  const st = stateOf([left, prep, later, ready, sent], { ...PICKED, applications: [{ key: sent.key, companyKey: 'co100|software engineer', at: ago(DAY) }] });
  const pg = await openPage(st, undefined, { since: ago(DAY) });
  const rows = Object.fromEntries([...pg.html().matchAll(/<div class="ar"><button class="at" data-job="([^"]*)">(?:(?!<\/button>)[^])*<\/button>((?:(?!<div class="ar">)[^])*?)<\/div>/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(rows, { [left.key]: `<button class="b" data-a="keep1" data-k="${left.key}">Keep</button>`, [prep.key]: '<span>Getting ready</span>', [later.key]: '<span>Waiting its turn</span>' });
  assert.match(unesc(pg.html()), /<span>Notice period<\/span><\/div><div class="v">2 weeks<\/div>[^]*Plus 1 more answer\./);
  await pg.click(buttonIn(pg.html(), 'Not for me').data);
  await pg.click({ a: 'keep1', k: left.key });
  assert.deepEqual(pg.sent, [{ action: 'skip', key: ready.key }, { action: 'keep', keys: [left.key] }, { action: 'poke' }]);
});

test('a person with no pick sees the board as before: no first-run screens, no Keep, and the ready card as it was', async () => {
  assert.equal(board.boardView({ state: stateOf([]), profile: { applyMode: 'attended' }, overlay: NO_RULES, prefs: {} }).first, null);
  const first = await openPage(stateOf([]), { applyMode: 'attended' });
  assert.ok(first.html().includes('Looking for jobs'), 'the first visit shows its steps');
  const ready = readyJob(101, { sheet: { hash: 'h101', passed: true, fields: [EMAIL_FIELD, { label: 'Notice period', value: '2 weeks', tag: 'answer' }] } });
  const pg = await openPage(stateOf([ready, found(10, 's1')]), undefined, { since: ago(DAY) });
  const html = unesc(pg.html());
  for (const t of ['Finding your first jobs', 'jobs I like for you', 'in progress. Nothing is sent', 'One question', 'data-a="keep1"', 'data-a="skipcard"', 'class="ar"', 'class="ans"']) assert.ok(!html.includes(t), t);
  assert.match(html, /<button class="jr" data-job="https:\/\/boards\.greenhouse\.io\/f10\/jobs\/10">/, 'New jobs keeps its full rows');
});
