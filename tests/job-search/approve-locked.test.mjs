import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

// The locked approval commands, run as the chat runs them: a yes bound to the sheet hash, "Not for me" as one locked take-back and
// skip, the employer route at the last submit check, and "I applied" and an offer recorded once.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const { answersFile, loadAnswers } = await import(`${S}answers.mjs`);
const work = await import(`${S}work.mjs`);

const J = (...a) => runJobs(home, a);
const DAY = 86400000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const QUESTIONS = [
  { label: 'First Name', required: true, type: 'input_text' },
  { label: 'Resume/CV', required: true, type: 'input_file' },
  { label: 'Why do you want to work here?', required: true, type: 'textarea', maxLength: 400 },
];
const DRAFT = { 'Why do you want to work here?': 'I build the developer tools this team makes.' };
const INDEED = [{ site: 'Indeed', url: 'https://www.indeed.com/viewjob?jk=abc' }];
const EMPLOYER_FIRST = { apply: { where: 'employer', source: 'person' } };
const SENDING = (hash) => ({ at: ago(0), host: 'boards.greenhouse.io', mode: 'attended', submit: true, sheetHash: hash });
const EMAIL_FIELD = { label: 'Email', value: 'ada@example.test', tag: 'fact', required: true };
const readyJob = (i, over = {}) => mkJob({ key: `https://boards.greenhouse.io/co${i}/jobs/${i}`, company: `Co${i}`, status: 'apply_ready', fit: 80, sheet: { hash: `h${i}`, passed: true, fields: [EMAIL_FIELD] }, ...over });
const stateOf = (jobs, more = {}) => ({ ...store.emptyState(), jobs: Object.fromEntries(jobs.map((j) => [j.key, j])), ...more });
const edits = (obj) => { const f = path.join(home, 'edits.json'); fs.writeFileSync(f, JSON.stringify(obj)); return f; };

// A person with a saved profile and one job whose checked sheet waits for a yes. The sheet carries one new answer.
function setup(extra = [], { job: over = {}, profile = {}, questions = QUESTIONS, drafts = DRAFT } = {}) {
  J('profile', 'set', JSON.stringify({ eeoText: 'Decline every voluntary demographic question.', referralList: { answeredAt: ago(DAY), words: 'none' }, resumePath: '/r.pdf', facts: { first_name: 'Ada', email: 'ada@example.test' }, applyMode: 'attended', ...profile }));
  const job = mkJob({ key: 'https://boards.greenhouse.io/quill/jobs/1', company: 'Quill', status: 'apply_ready', fit: 91, drafts, ...over });
  store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of [job, ...extra]) s.jobs[j.key] = j; });
  fs.rmSync(answersFile(), { force: true });
  const qf = path.join(home, 'q.json');
  fs.writeFileSync(qf, JSON.stringify(questions));
  assert.equal(J('sheet', 'build', job.key, '--questions', qf).code, 0);
  assert.equal(J('sheet', 'check', job.key).code, 0);
  return store.loadState().jobs[job.key];
}

test('a yes for a sheet that changed since it was shown is refused, and nothing is approved', () => {
  const job = setup();
  const r = J('approve', job.key, '--hash', 'stale');
  assert.deepEqual([r.code, r.json.why], [4, 'changed']);
  const s = store.loadState();
  assert.equal(s.approvals[job.key], undefined);
  assert.equal(s.jobs[job.key].approvalShown, undefined);
});

test('a yes with an edited new answer approves the edited text, and an edit to any other field is refused', () => {
  const job = setup();
  const label = 'Why do you want to work here?';
  assert.deepEqual(J('approve', job.key, '--hash', job.sheet.hash, '--edits', edits({ 'First Name': 'Eve' })).json.why, 'bad_edit');
  assert.equal(store.loadState().approvals[job.key], undefined);
  const r = J('approve', job.key, '--hash', job.sheet.hash, '--edits', edits({ [label]: 'I use your product every day.' }));
  assert.equal(r.code, 0, r.stdout);
  const s = store.loadState();
  const j = s.jobs[job.key];
  assert.equal(j.sheet.fields.find((f) => f.label === label).value, 'I use your product every day.');
  assert.ok(s.approvals[job.key], 'the job is approved');
  assert.equal(j.approvalShown.hash, j.sheet.hash, 'the yes is bound to the edited sheet');
});

test('a yes whose second new answer fails its check saves no answer and records nothing', () => {
  const questions = [...QUESTIONS, { label: 'Why us?', required: true, type: 'textarea', maxLength: 60 }];
  const job = setup([], { questions, drafts: { ...DRAFT, 'Why us?': 'Your tools save me an hour a day.' } });
  assert.equal(job.sheet.fields.filter((f) => f.tag === 'new_writing').length, 2);
  const r = J('approve', job.key, '--hash', job.sheet.hash, '--edits', edits({ 'Why us?': 'I have used your product every day for years and I want to help build what comes next.' }));
  // What was saved comes first: a refusal that already saved the first answer is the failure this test is for.
  const s = store.loadState();
  assert.deepEqual(loadAnswers().entries, [], 'the first answer is not saved alone');
  assert.equal(s.approvals[job.key], undefined);
  assert.equal(s.jobs[job.key].approvalShown, undefined);
  assert.deepEqual([r.code, r.json.why], [4, 'bad_edit'], r.stdout);
});

test('"Not for me" on an approved, ready job takes the yes back and ends at skipped with the reason', () => {
  const job = setup();
  assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
  const r = J('approve', job.key, '--withdraw', '--skip', 'pay: the person said not for me');
  assert.equal(r.code, 0, r.stdout);
  const s = store.loadState();
  assert.equal(s.jobs[job.key].status, 'skipped');
  assert.equal(s.jobs[job.key].skipReason, 'pay: the person said not for me');
  assert.equal(s.approvals[job.key], undefined);
  assert.equal(r.json.state, 'Skipped: Quill. I won\'t submit it.', 'the line the agent repeats says what happened');
});

test('"Not for me" on a job that waits for its yes says it is skipped and will not be submitted, not that a yes waits for a new approval', () => {
  const job = setup();
  const r = J('approve', job.key, '--withdraw', '--skip', 'location: the person said not for me');
  assert.equal(r.code, 0, r.stdout);
  assert.equal(store.loadState().jobs[job.key].status, 'skipped');
  assert.equal(r.json.state, 'Skipped: Quill. I won\'t submit it.');
});

test('taking back a yes says which jobs had already gone out, and leaves a sent job as it is', () => {
  const sent = mkJob({ key: 'https://boards.greenhouse.io/harbor/jobs/4', company: 'Harbor', status: 'submitted', statusAt: ago(0), fit: 88 });
  const busy = mkJob({ key: 'https://boards.greenhouse.io/pebble/jobs/5', company: 'Pebble', status: 'apply_ready', fit: 85, inFlight: SENDING('h') });
  const quill = setup([sent, busy]);
  assert.equal(J('approve', quill.key, '--hash', quill.sheet.hash).code, 0);
  store.updateState((s) => { for (const j of [sent, busy]) s.approvals[j.key] = { sheetHash: 'h', at: ago(0) }; });
  const r = J('approve', quill.key, sent.key, busy.key, '--withdraw');
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual([r.json.revoked, r.json.alreadySent, r.json.inFlight], [[quill.key], [sent.key], [busy.key]]);
  assert.doesNotMatch(r.json.state, /Submitted: none/);
  const s = store.loadState();
  assert.equal(s.jobs[sent.key].status, 'submitted');
  assert.equal(s.approvals[quill.key], undefined);
  assert.equal(s.approvals[busy.key], undefined, 'the job a browser has loses its yes, so its last check says no');
  assert.equal(s.jobs[busy.key].inFlight, null);
});

test('a second take-back still reports a job that passed its last check and has no result yet', () => {
  const job = setup();
  assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
  store.updateState((s) => { Object.assign(s.jobs[job.key], { mayAt: ago(0), inFlight: SENDING(job.sheet.hash) }); });
  for (const n of [1, 2]) {
    const r = J('approve', job.key, '--withdraw');
    assert.deepEqual([r.json.inFlight, r.json.revoked], [[job.key], []], `take-back ${n}`);
  }
});

test('"Not for me" waits while a submit that passed its last check has no result yet', () => {
  const job = setup();
  assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
  store.updateState((s) => { Object.assign(s.jobs[job.key], { mayAt: ago(0), inFlight: SENDING(job.sheet.hash) }); });
  const r = J('approve', job.key, '--withdraw', '--skip', 'pay');
  assert.deepEqual([r.code, r.json.why], [4, 'sending'], r.stdout);
  assert.equal(store.loadState().jobs[job.key].status, 'apply_ready', 'the result can still be recorded');
});

test('"Not for me" after Chrome passed its last check refuses, so the job stays where its result can be recorded', () => {
  const job = setup();
  assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
  assert.equal(J('batch', 'open').code, 0);
  assert.equal(J('apply', 'next').code, 0);
  assert.equal(J('may-submit', job.key, job.sheet.hash).code, 0, 'the submit check passed');
  const r = J('approve', job.key, '--withdraw', '--skip', 'pay');
  assert.deepEqual([r.code, r.json.why], [4, 'sending']);
  assert.equal(store.loadState().jobs[job.key].status, 'apply_ready');
  J('batch', 'close');
});

test('"Not for me" after Chrome got the job stops it at its first step: no live check, no resume staged, and the last check says no', () => {
  const job = setup();
  assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
  assert.equal(J('batch', 'open').code, 0);
  assert.equal(J('apply', 'next').json.handout.key, job.key, 'Chrome has the job');
  assert.equal(J('approve', job.key, '--withdraw', '--skip', 'pay').code, 0);
  const live = path.join(home, 'live.json');
  fs.writeFileSync(live, JSON.stringify(QUESTIONS));
  const check = J('sheet', 'check', job.key, '--live', live);
  assert.deepEqual([check.code, check.json.why], [4, 'skipped'], 'the browser fills nothing');
  const stage = J('uploads', 'stage', job.key);
  assert.deepEqual([stage.code, stage.json.why], [4, 'skipped'], 'no resume goes into the form');
  assert.notEqual(J('may-submit', job.key, job.sheet.hash).code, 0);
  J('batch', 'close');
});

test('"Not for me" in an unattended round stops a job Chrome has not checked yet, and waits for one that passed its last check', () => {
  const [queued, checked] = [readyJob(71), readyJob(72)];
  store.updateState((s) => { Object.assign(s, stateOf([queued, checked])); s.jobs[queued.key].inFlight = SENDING('h71'); Object.assign(s.jobs[checked.key], { inFlight: SENDING('h72'), mayAt: ago(0) }); });
  assert.equal(J('batch', 'open', '--unattended').code, 0);
  const r = J('approve', queued.key, '--withdraw', '--skip', 'pay');
  assert.equal(r.code, 0, r.stdout);
  assert.equal(store.loadState().jobs[queued.key].status, 'skipped');
  assert.equal(r.json.state, 'Skipped: Co71. I won\'t submit it.', 'Chrome had it but had not passed its last check');
  assert.deepEqual(J('may-submit', queued.key, 'h71').json.why, 'already_applied', 'its last check says no');
  const busy = J('approve', checked.key, '--withdraw', '--skip', 'pay');
  assert.deepEqual([busy.code, busy.json.why], [4, 'sending']);
  assert.equal(store.loadState().jobs[checked.key].status, 'apply_ready', 'the result can still be recorded');
  assert.equal(J('approve', queued.key, '--withdraw').code, 4, 'a plain take-back still waits for the round');
  J('batch', 'close');
});

test('a yes on the employer form after the person chose the job site saves no yes and no answer', () => {
  const job = setup([], { job: { siteLinks: INDEED }, profile: EMPLOYER_FIRST });
  assert.equal(J('approve', job.key, '--via', 'site').code, 0);
  const r = J('approve', job.key, '--hash', job.sheet.hash);
  assert.deepEqual([r.code, r.json.why], [4, 'site']);
  assert.equal(store.loadState().approvals[job.key], undefined);
  assert.deepEqual(loadAnswers().entries, []);
});

test('a switch to the job site drops the employer yes, and the last submit check then says no', () => {
  const job = setup([], { job: { siteLinks: INDEED }, profile: EMPLOYER_FIRST });
  assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
  assert.equal(J('batch', 'open').code, 0);
  assert.equal(J('apply', 'next').code, 0);
  assert.equal(J('approve', job.key, '--via', 'site').code, 0);
  assert.equal(store.loadState().approvals[job.key], undefined);
  const r = J('may-submit', job.key, job.sheet.hash);
  assert.deepEqual([r.code, r.json.why], [4, 'site_path']);
  J('batch', 'close');
});

test('the route stays while a submit that passed its last check has no result yet', () => {
  const job = setup([], { job: { siteLinks: INDEED }, profile: EMPLOYER_FIRST });
  assert.equal(J('approve', job.key, '--hash', job.sheet.hash).code, 0);
  store.updateState((s) => { Object.assign(s.jobs[job.key], { mayAt: ago(0), inFlight: SENDING(job.sheet.hash) }); });
  const r = J('approve', job.key, '--via', 'site');
  assert.deepEqual([r.code, r.json.why], [4, 'sending']);
  const s = store.loadState();
  assert.equal(s.jobs[job.key].applyVia, undefined);
  assert.ok(s.approvals[job.key], 'the yes stays with the application that may be going out');
});

test('a new answer held under "only saved answers" shows in the chat report, and its approval there ends the hold', () => {
  const job = setup([], { profile: { applyMode: 'auto_no_new' } });
  store.updateState((s) => { work.park(s.jobs[job.key], ['new_answer_needs_yes']); });
  assert.match(J('report').stdout, new RegExp(DRAFT['Why do you want to work here?']), 'the chat shows the draft to approve');
  assert.equal(J('writing', 'approve', job.key).code, 0);
  const j = store.loadState().jobs[job.key];
  assert.equal(j.parked, null, 'nothing holds the job now');
  assert.ok(j.sheet.passed && !j.sheet.fields.some((f) => f.tag === 'new_writing'), 'the answer is a saved one, which this mode sends');
});

test('"I applied" said twice records one application and keeps a later status', () => {
  const j = readyJob(22, { siteLinks: INDEED, siteShownAt: ago(0) });
  store.updateState((s) => { Object.assign(s, stateOf([j])); });
  assert.equal(J('site', 'applied', j.key, 'yes').code, 0);
  store.updateState((s) => { s.jobs[j.key].status = 'interview'; });
  const r = J('site', 'applied', j.key, 'yes');
  assert.equal(r.code, 0, r.stdout);
  const s = store.loadState();
  assert.equal(s.jobs[j.key].status, 'interview');
  assert.equal(s.applications.length, 1);
});

test('an offer can follow the application with no interview first', () => {
  const sent = readyJob(35, { status: 'submitted', statusAt: ago(DAY) });
  store.updateState((s) => { Object.assign(s, stateOf([sent], { applications: [{ key: sent.key, companyKey: 'co35|x', at: ago(DAY) }] })); });
  const r = J('outcome', sent.key, '--status', 'offer');
  assert.equal(r.code, 0, r.stdout);
  assert.equal(store.loadState().jobs[sent.key].status, 'offer');
});
