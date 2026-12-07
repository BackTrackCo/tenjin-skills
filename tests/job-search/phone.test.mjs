import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const sheet = await import(`${S}sheet.mjs`);
const ap = await import(`${S}apply.mjs`);
const approval = await import(`${S}approval.mjs`);
const report = await import(`${S}report.mjs`);
const qs = await import(`${S}questions.mjs`);
const J = (...a) => runJobs(home, a);
const empty = { rules: [], lessons: [] };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
const file = (v) => { const f = path.join(tmp(), 'x.json'); fs.writeFileSync(f, JSON.stringify(v)); return f; };
const PROFILE = { eeoText: 'Decline every voluntary demographic question (test placeholder).', facts: { email: 'ada@example.test', first_name: 'Ada', last_name: 'L', phone: '+49 1', github: 'https://github.com/ada', current_company: 'Initech' } };
const reset = (profile = {}) => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'rules.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
  J('profile', 'set', JSON.stringify({ ...PROFILE, ...profile }));
};
const withSheet = (questions, mode = null) => {
  const job = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/9', status: 'prepared', company: 'Acme', questions });
  store.updateState((s) => { s.jobs[job.key] = job; });
  return job;
};
const build = (job, qfile) => J('sheet', 'build', job.key, '--questions', qfile);
const Q = (label, extra = {}) => ({ label, required: true, type: 'input_text', options: [], maxLength: null, ...extra });

test('a required field with no answer is asked first and the job waits as needs_facts with no fill; unattended nobody is asked', () => {
  reset({ places: ['Berlin'] });
  const job = withSheet([Q('Email'), Q('First name')]);
  build(job, file([Q('Email'), Q('First name')]));
  const live = [Q('Email'), Q('First name'), Q('Earliest start date'), Q('Work authorization', { type: 'multi_value_single_select', options: ['Yes', 'No'] })];
  const r = J('sheet', 'check', job.key, '--live', file(live));
  assert.equal(r.code, 4, r.stdout);
  assert.equal(r.json.held, 'needs_facts');
  assert.equal(store.loadState().jobs[job.key].parked.reasons[0], 'needs_facts');
  assert.deepEqual(r.json.ask.plain.map((p) => p.label), ['Earliest start date'], 'a typed answer is a plain question');
  assert.deepEqual(r.json.ask.questions[0].options.map((o) => o.label), ['Yes', 'No', 'Skip this job'], 'a fixed answer uses the form\'s own options');
  assert.match(r.json.next, /nothing is filled before the sheet is complete/);
  // unattended: nobody is asked
  const u = J('sheet', 'check', job.key, '--live', file(live), '--unattended');
  assert.equal(u.json.ask, undefined);
  assert.match(u.json.next, /nobody is asked/);
  // the answer is saved, the sheet rebuilt from the live form and the check passes
  J('answer', 'add', '--label', 'Earliest start date', '--value', 'Next month');
  assert.equal(build(job, file(live)).code, 0);
  // the right to work is answered for this job: its answer holds for this job only
  J('answer', 'add', '--label', 'Work authorization', '--value', 'Yes', '--key', job.key);
  const ok = J('sheet', 'check', job.key, '--live', file(live));
  assert.equal(ok.code, 0, ok.stdout);
  assert.equal(store.loadState().jobs[job.key].parked, null);
});

test('a legal acknowledgment is asked before the fill and the fill ticks it; an attestation is covered by the approval, but asked in fill-only', () => {
  reset();
  const live = [Q('Email'), Q('I agree to the arbitration agreement', { type: 'checkbox' }), Q('I confirm the information is accurate and complete', { type: 'checkbox' })];
  const job = withSheet(live);
  build(job, file(live));
  const r = J('sheet', 'check', job.key, '--live', file(live));
  assert.equal(r.code, 4);
  const ack = r.json.ask.questions.find((q) => q.ack);
  assert.equal(ack.ack, 'I agree to the arbitration agreement');
  assert.deepEqual(ack.options.map((o) => o.label), ['Yes, I accept', 'Skip this job']);
  assert.equal(r.json.ask.questions.some((q) => /accurate/.test(q.question)), false, 'in a submit mode the attestation is covered by the approval');
  assert.equal(J('agree', job.key, 'I agree to the arbitration agreement').code, 0);
  build(job, file(live));
  const ok = J('sheet', 'check', job.key, '--live', file(live));
  assert.equal(ok.code, 0, ok.stdout);
  const fields = store.loadState().jobs[job.key].sheet.fields;
  assert.deepEqual(fields.filter((f) => f.tag === 'ack').map((f) => f.value), ['checked', 'checked'], 'the fill ticks both');
  // fill-only: the attestation is asked with the acknowledgments
  reset({ applyMode: 'fill_only' });
  const job2 = withSheet(live);
  build(job2, file(live));
  J('agree', job2.key, 'I agree to the arbitration agreement');
  build(job2, file(live));
  const r2 = J('sheet', 'check', job2.key, '--live', file(live));
  assert.equal(r2.code, 4, 'the fill-only attestation still needs a yes');
  assert.ok(r2.json.ask.questions.some((q) => q.ack === 'I confirm the information is accurate and complete'));
  J('agree', job2.key, 'I confirm the information is accurate and complete');
  build(job2, file(live));
  assert.equal(J('sheet', 'check', job2.key, '--live', file(live)).code, 0);
});

// The audited consents: Stripe 8301379 asks about BrightHire recordings (required, Yes or No); Okta 8237524 asks an optional consent with
// one option.
const STRIPE_REC = 'To ensure we can focus fully on our conversation, we use BrightHire to record and transcribe interviews. This helps us get to know you better without the distraction of note-taking. We also use BrightHire to help us analyze interview notes and for internal Stripe interview quality training and assurance purposes. After the recruitment process ends, recordings may be shared internally for recruiter and interviewer training to help us improve our interview processes. Please confirm if you consent to BrightHire being enabled for this interview and for your personal data to be collected and processed for the purposes mentioned above, by responding below';
const OKTA_DATA = 'By checking this box, you consent to Okta using your data to evaluate your candidacy for this role and any other current or future roles that may be a fit for your profile. You may request the removal of your data at any time by contacting greenhouse@okta.com.';
test('a consent question shows the whole terms and offers the form\'s own decline answer, required or not; only an optional one can be left blank', () => {
  reset();
  const OPT_YES_NO = 'Do you consent to receive marketing emails about future roles?';
  const live = [Q('Email'), Q(STRIPE_REC, { type: 'multi_value_single_select', options: ['Yes', 'No'] }), Q(OKTA_DATA, { required: false, type: 'multi_value_multi_select', options: ['Yes'] }), Q(OPT_YES_NO, { required: false, type: 'multi_value_single_select', options: ['Yes', 'No'] })];
  const job = withSheet(live);
  build(job, file(live));
  const r = J('sheet', 'check', job.key, '--live', file(live));
  assert.equal(r.code, 4, r.stdout);
  const ask = (label) => r.json.ask.questions.find((q) => q.ack === label);
  assert.ok(ask(STRIPE_REC).question.includes('recordings may be shared internally for recruiter and interviewer training'), 'the person sees every term');
  assert.deepEqual(ask(STRIPE_REC).options.map((o) => o.label), ['Yes, I accept', 'Answer "No"', 'Skip this job'], 'a required consent the form lets the person decline');
  assert.deepEqual(ask(OKTA_DATA).options.map((o) => o.label), ['Yes, I accept', 'Leave it blank', 'Skip this job']);
  assert.deepEqual(ask(OPT_YES_NO).options.map((o) => o.label), ['Yes, I accept', 'Answer "No"', 'Skip this job']);
  assert.deepEqual(qs.validateAsk({ questions: r.json.ask.questions }), []);
  assert.equal(J('agree', job.key, STRIPE_REC, '--decline').code, 0);
  assert.equal(J('agree', job.key, OKTA_DATA, '--decline').code, 0);
  assert.equal(J('agree', job.key, OPT_YES_NO, '--decline').code, 0);
  build(job, file(live));
  const ok = J('sheet', 'check', job.key, '--live', file(live));
  assert.equal(ok.code, 0, ok.stdout);
  const fields = store.loadState().jobs[job.key].sheet.fields;
  assert.equal(fields.some((f) => f.label === OKTA_DATA), false, 'the declined optional consent stays empty');
  assert.equal(fields.find((f) => f.label === OPT_YES_NO).value, 'No', 'the form\'s own decline option');
  assert.equal(fields.find((f) => f.label === STRIPE_REC).value, 'No', 'the required consent takes the form\'s No, and the job goes on');
  // A required consent with no decline option (a checkbox) is never left empty: a decline keeps it asked.
  const must = [Q('Email'), Q('I agree to the arbitration agreement', { type: 'checkbox' })];
  const job2 = withSheet(must);
  assert.equal(J('agree', job2.key, 'I agree to the arbitration agreement', '--decline').code, 0);
  build(job2, file(must));
  assert.deepEqual(store.loadState().jobs[job2.key].sheet.unanswered.map((u) => u.label), ['I agree to the arbitration agreement'], 'the sheet itself still lacks it');
  const held = J('sheet', 'check', job2.key, '--live', file(must));
  assert.deepEqual([held.code, held.json.ask.questions.find((q) => q.ack).options.map((o) => o.label)], [4, ['Yes, I accept', 'Skip this job']], held.stdout);
});

test('a required consent found only on the live form offers the form\'s own decline answer, as on a prepared form', () => {
  reset();
  const prepared = [Q('Email')];
  const live = [Q('Email'), Q(STRIPE_REC, { type: 'multi_value_single_select', options: ['Yes', 'No'] })];
  const job = withSheet(prepared);
  build(job, file(prepared));
  const r = J('sheet', 'check', job.key, '--live', file(live));
  assert.equal(r.code, 4, r.stdout);
  assert.deepEqual(r.json.ask.questions.find((q) => q.ack === STRIPE_REC).options.map((o) => o.label), ['Yes, I accept', 'Answer "No"', 'Skip this job']);
  assert.equal(J('agree', job.key, STRIPE_REC, '--decline').code, 0);
  build(job, file(live));
  const ok = J('sheet', 'check', job.key, '--live', file(live));
  assert.equal(ok.code, 0, ok.stdout);
  assert.equal(store.loadState().jobs[job.key].sheet.fields.find((f) => f.label === STRIPE_REC).value, 'No');
});

test('a declined consent reads back only as its own answer, and the board shows the answer; only a ticked box reads back and shows as checked', async () => {
  const board = await import(`${S}board.mjs`);
  const declined = { label: STRIPE_REC, value: 'No', tag: 'ack', required: true };
  const accepted = { label: 'Do you consent to receive marketing emails about future roles?', value: 'Yes', tag: 'ack', required: false };
  const ticked = { label: 'I agree to the arbitration agreement', value: 'checked', tag: 'ack', required: true };
  const sh = { fields: [declined, accepted, ticked] };
  const read = (no) => [{ label: declined.label, value: no }, { label: accepted.label, value: 'Yes' }, { label: ticked.label, value: 'true' }];
  assert.deepEqual(sheet.checkReadBack(sh, read('Yes')).fields, [{ label: STRIPE_REC, value: 'Yes' }], 'a live Yes is not the declined No');
  assert.equal(sheet.checkReadBack(sh, read('No')).ok, true);
  reset();
  const job = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/61', status: 'apply_ready', company: 'Acme', sheet: { hash: 'h61', passed: true, fields: [declined, accepted, ticked] } });
  store.updateState((s) => { s.jobs[job.key] = job; });
  assert.deepEqual(board.jobDetail(job.key, { state: store.loadState(), profile: {}, overlay: empty }).fields.map((f) => f.value), ['No', 'Yes', 'Checked']);
});

test('a changed consent choice rebuilds the sheet at once, so the yes given to the old sheet no longer lets Chrome submit', () => {
  reset();
  const live = [Q('Email'), Q(STRIPE_REC, { type: 'multi_value_single_select', options: ['Yes', 'No'] })];
  const job = withSheet(live);
  build(job, file(live));
  assert.equal(J('agree', job.key, STRIPE_REC).code, 0);
  build(job, file(live));
  assert.equal(J('sheet', 'check', job.key, '--live', file(live)).code, 0);
  const hash = store.loadState().jobs[job.key].sheet.hash;
  store.updateState((s) => { s.approvals[job.key] = { sheetHash: hash }; s.jobs[job.key].inFlight = { at: new Date().toISOString(), host: 'h', mode: 'attended', submit: true, sheetHash: hash }; });
  const may = () => approval.maySubmit(store.loadState(), PROFILE, empty, job.key, hash, true);
  assert.deepEqual(may(), { ok: true });
  assert.equal(J('agree', job.key, STRIPE_REC, '--decline').code, 0);
  assert.deepEqual(may(), { ok: false, why: 'sheet_changed' }, 'the declined consent is a new sheet, which needs its own yes');
  assert.equal(store.loadState().approvals[job.key], undefined, 'the old approval is cleared, so the report asks again');
});

test('optional fields the profile or resume answers are filled', () => {
  reset();
  const qsList = [Q('Email'), Q('GitHub', { required: false }), Q('Current company', { required: false }), Q('Cover letter', { required: false })];
  const s = sheet.buildSheet({ job: mkJob({}), questions: qsList, profile: { facts: PROFILE.facts, eeoText: 'Decline every voluntary demographic question (test placeholder).' } });
  assert.deepEqual(s.fields.map((f) => f.label), ['Email', 'GitHub', 'Current company'], 'answered optional fields are filled; one with no answer is left');
  assert.equal(s.unanswered.length, 0);
});

test('the read-back refills a field once, then holds the job as fill_problem and shows the field and its value', () => {
  reset();
  const live = [Q('Email')];
  const job = withSheet(live);
  build(job, file(live));
  J('sheet', 'check', job.key, '--live', file(live));
  const bad = file([{ label: 'Email', value: 'wrong@x.test' }]);
  const first = J('sheet', 'readback', job.key, '--read', bad);
  assert.equal(first.code, 4);
  assert.deepEqual(first.json.refill, [{ label: 'Email', value: 'wrong@x.test' }]);
  assert.equal(store.loadState().jobs[job.key].parked, null, 'refilled once, not held yet');
  const second = J('sheet', 'readback', job.key, '--read', bad);
  assert.equal(second.json.held, 'fill_problem');
  assert.deepEqual(second.json.show, [{ label: 'Email', value: 'wrong@x.test' }]);
  assert.equal(store.loadState().jobs[job.key].parked.reasons[0], 'fill_problem');
  const waiting = (async () => (await import(`${S}work.mjs`)).notifyLine(store.loadState(), empty, Date.now()).line)();
  return waiting.then((line) => assert.match(line, /a field that did not fill right/));
});

test('a filled job offers Submit it now, I\'ll submit in Chrome and Not this one; Submit it now is checked by may-submit on the unchanged sheet', () => {
  reset({ applyMode: 'fill_only' });
  const job = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/50', status: 'apply_ready', company: 'Acme', verifiedAt: new Date().toISOString(), fillReady: { at: new Date().toISOString() }, sheet: { hash: 'h50', passed: true, eeoMissing: false, fields: [{ label: 'Email', value: 'a@b.test', tag: 'fact', required: true }] } });
  store.updateState((s) => { s.jobs[job.key] = job; });
  const q = J('ask', 'approval', '--key', job.key).json;
  assert.deepEqual(q.questions[0].options.map((o) => o.label), ['Submit it now (Recommended)', 'I\'ll submit in Chrome', 'Not this one']);
  assert.deepEqual(qs.validateAsk({ questions: q.questions }), []);
  const profile = { eeoText: 'Decline every voluntary demographic question (test placeholder).', applyMode: 'fill_only' };
  const may = () => { const s = store.loadState(); s.jobs[job.key].inFlight = { at: new Date().toISOString(), host: 'h', mode: 'attended', submit: true, sheetHash: s.jobs[job.key].sheet.hash }; return approval.maySubmit(s, profile, empty, job.key, 'h50', true); };
  assert.equal(may().why, 'fill_only', 'the fill-only mode never reaches a submit without that answer');
  const base = { overlay: empty, mode: 'attended', now: Date.now(), batchOpen: true, profile };
  assert.equal(ap.applyNext({ ...base, state: store.loadState() }).handouts.length, 0, 'a filled job is not handed out again');
  const r = J('approve', job.key, '--submit-now');
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.json.state, /^Submitted: none yet\. Submitting after one last check: Acme\./);
  assert.equal(may().ok, true, 'the unchanged sheet hash passes the last check');
  const h = ap.applyNext({ ...base, state: store.loadState() }).handouts[0];
  assert.deepEqual([h.key, h.submit, h.fillOnly, h.fromFilled], [job.key, true, false, true], 'handed out to submit, filling again first if the tab is gone');
  store.updateState((s) => { s.jobs[job.key].sheet.hash = 'changed'; });
  assert.equal(may().ok, false, 'a changed sheet needs a new answer');
  assert.equal(J('approve', 'nonexistent', '--submit-now').code, 4);
});

test('no report text says left for you or check when you review', () => {
  const job = mkJob({ status: 'apply_ready', fillReady: { at: new Date().toISOString() } });
  store.updateState((s) => { Object.assign(s, store.emptyState()); s.jobs[job.key] = job; });
  for (const short of [false, true]) {
    const text = report.renderReport(store.loadState(), empty, { now: Date.now(), profile: {}, short });
    assert.doesNotMatch(text, /left for you|check when you review|Check it/i);
    assert.match(text, /Submit it now/);
  }
  const root = path.join(import.meta.dirname, '..', '..', 'skills', 'job-search');
  for (const f of ['scripts/lib/report.mjs', 'scripts/lib/work.mjs', 'SKILL.md', 'references/apply.md']) assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /left for you|check when you review/i, f);
  const skill = fs.readFileSync(path.join(root, 'SKILL.md'), 'utf8');
  assert.ok(skill.length <= 10000, `${skill.length}`);
  assert.match(skill, /a complete sheet before any fill/);
});
