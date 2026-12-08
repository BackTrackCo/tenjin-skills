import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldMapOf, fixture, mkJob, tmpHome } from './helpers/env.mjs';

tmpHome();
const s = await import('../../skills/job-search/scripts/lib/sheet.mjs');
const { answersWith, writingAnswers } = await import('../../skills/job-search/scripts/lib/answers.mjs');
const profile = { resumePath: '/r.pdf', places: ['San Francisco'], facts: { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com', phone: '+4915112345678', location: 'Berlin' }, eeoText: 'Decline every voluntary demographic question (test placeholder).' };
// the skill's per-job match of the person's own text to this form's own options (judgment in the skill, recorded by J eeo answer)
const matched = { gender: 'Female', 'veteran status': 'I am not a protected veteran' };
const mkJobM = (over = {}) => mkJob({ eeoAnswers: matched, ...over });
const questions = () => s.parseGreenhouseQuestions(fixture('greenhouse-questions.json'));
// The fixture's right-to-work question is a work field: the writer answers it for the job's place.
const WORK = 'Are you legally authorized to work in the US?';
const d = (why) => ({ 'Why do you want to work here?': why, [WORK]: 'Yes' });

test('a sheet comes from a Greenhouse questions=true response', () => {
  const qs = questions();
  assert.deepEqual(qs.map((q) => q.label), ['First Name', 'Last Name', 'Email', 'Resume/CV', 'Why do you want to work here?', 'Are you legally authorized to work in the US?', 'Location (City)', 'Gender', 'Veteran Status']);
  assert.equal(qs.find((q) => q.label.startsWith('Why')).maxLength, 400);
  const sheet = s.buildSheet({ job: mkJobM(), questions: qs, profile, drafts: d('I like building tools that people use every day.') });
  assert.deepEqual(sheet.unanswered, []);
  assert.deepEqual(sheet.fields.find((f) => f.label === WORK), { label: WORK, value: 'Yes', tag: 'new_writing', required: true }, 'the writer\'s answer for this job is a new answer the person sees');
  assert.equal(sheet.fields.find((f) => f.label === 'Email').value, 'ada@example.com');
  assert.equal(sheet.fields.find((f) => f.label === 'Gender').value, 'Female');
  assert.equal(sheet.fields.find((f) => f.label === 'Why do you want to work here?').tag, 'new_writing');
  assert.equal(s.checkSheet(sheet).ok, true);
  assert.match(sheet.hash, /^[0-9a-f]{16}$/);
});

test('an unknown required field stops the job; no fact is invented', () => {
  const sheet = s.buildSheet({ job: mkJobM(), questions: questions(), profile, drafts: {} });
  assert.deepEqual(sheet.unanswered.map((u) => u.label), ['Why do you want to work here?', WORK]);
  const c = s.checkSheet(sheet);
  assert.equal(c.ok, false);
  assert.match(c.problems[0], /Why do you want/);
});

test('a draft that fails the checks never enters the sheet', () => {
  const bad = ['see https://example.com', 'mail me at x@y.com', 'call 555 123 4567 89', 'I am [YOUR COMPANY] fan', 'x'.repeat(401)];
  for (const bad1 of bad) {
    const sheet = s.buildSheet({ job: mkJobM(), questions: questions(), profile, drafts: d(bad1) });
    assert.equal(sheet.unanswered.length, 1, bad1);
  }
  assert.deepEqual(s.checkDraft('Ada here, ada@example.com', { profile }), []);
  assert.ok(s.checkDraft('', {}).includes('empty'));
});

test('a required label asking for an ID, birth date or bank detail stops', () => {
  for (const label of ['Date of birth', 'Social Security Number', 'Passport number', 'Bank account number', 'Government ID', 'Password']) {
    const sheet = s.buildSheet({ job: mkJobM(), questions: [{ label, required: true, type: 'input_text' }], profile });
    assert.deepEqual(sheet.forbidden, [label]);
    assert.equal(s.checkSheet(sheet).ok, false);
  }
});

test('EEO is the person\'s own text: a form with the fields needs it, the match to the form\'s options is recorded per job, and nothing is guessed', () => {
  const drafts = d('Fine.');
  const none = s.buildSheet({ job: mkJob(), questions: questions(), profile: { ...profile, eeoText: undefined }, drafts });
  assert.equal(none.eeoMissing, true);
  assert.equal(none.eeoFields[0].noText, true, 'no saved text yet: the one plain question comes first');
  assert.match(s.checkSheet(none).problems.join(' '), /voluntary demographic/);
  const saved = { ...profile, eeoText: 'Gender: Female (test placeholder)' };
  const unmatched = s.buildSheet({ job: mkJob(), questions: questions(), profile: saved, drafts });
  assert.equal(unmatched.eeoMissing, true, 'text saved, but this form\'s field is not matched to its options yet: never guessed');
  assert.equal(unmatched.fields.some((f) => f.label === 'Gender'), false);
  assert.equal(unmatched.eeoFields[0].noText, false);
  const matched = s.buildSheet({ job: mkJob({ eeoAnswers: { gender: 'Female' } }), questions: questions(), profile: saved, drafts });
  assert.equal(matched.fields.find((f) => f.label === 'Gender').value, 'Female');
  assert.equal(matched.fields.find((f) => f.label === 'Gender').tag, 'fact');
});

test('a changed live form stops on a new required field or a required forbidden one; a new optional field stays empty', () => {
  const sheet = s.buildSheet({ job: mkJobM(), questions: questions(), profile, drafts: d('Fine.') });
  const live = questions().map((q) => ({ label: q.label, required: q.required }));
  assert.equal(s.checkSheet(sheet, live).ok, true);
  assert.match(s.checkSheet(sheet, [...live, { label: 'Expected salary in euros', required: true }]).problems[0], /required field the sheet lacks/);
  assert.equal(s.checkSheet(sheet, [...live, { label: 'Favourite colour', required: false }]).ok, true);
  assert.match(s.checkSheet(sheet, [...live, { label: 'Date of birth', required: true }]).problems[0], /asks for Date of birth/);
  assert.equal(s.checkSheet(sheet, [...live, { label: 'Date of birth', required: false }]).ok, true);
});

test('a read-back that does not match the sheet stops before submit', () => {
  const sheet = s.buildSheet({ job: mkJobM(), questions: questions(), profile, drafts: d('Fine.') });
  const read = sheet.fields.map((f) => ({ label: f.label, value: f.value }));
  assert.equal(s.checkReadBack(sheet, read).ok, true);
  const changed = read.map((r) => (r.label === 'Email' ? { ...r, value: 'other@example.com' } : r));
  assert.deepEqual(s.checkReadBack(sheet, changed).problems, ['read-back differs: Email']);
  assert.equal(s.checkReadBack(sheet, read.filter((r) => r.label !== 'Last Name')).ok, false);
});

test('a saved answer is reused for the same question; an answer to a work question only on its own job', async () => {
  const entries = [{ q: 'when can you start', answer: 'In May', how: 'typed', type: 'input_text', options: null, source: 'other' }];
  const start = [{ label: 'When can you start?', required: true, type: 'input_text' }];
  assert.equal(s.buildSheet({ job: mkJobM(), questions: start, profile: { ...profile, facts: {} }, answers: entries }).fields[0].tag, 'answer');
  // "No" to sponsorship, given for a job in Toronto, never fills the same question for a job in New York, and no draft fills it there
  const SPONSOR = 'Will you now or in the future require sponsorship?';
  const toronto = mkJobM({ key: 'toronto', status: 'prepared', city: 'Toronto', country: 'CA' });
  const newYork = mkJobM({ key: 'new-york', status: 'prepared', city: 'New York', country: 'US' });
  const said = [{ q: 'will you now or in the future require sponsorship', answer: 'No', how: 'typed', type: 'input_text', options: null, source: 'toronto', perJob: true }];
  const q = [{ label: SPONSOR, required: true, type: 'input_text' }];
  assert.deepEqual(s.buildSheet({ job: toronto, questions: q, profile, answers: said }).fields.map((f) => [f.value, f.tag]), [['No', 'answer']]);
  const ny = s.buildSheet({ job: newYork, questions: q, profile, answers: said });
  assert.deepEqual(ny.fields, []);
  assert.deepEqual(ny.unanswered.map((u) => [u.label, u.ask]), [[SPONSOR, true]], 'asked of the person for this job');
  assert.deepEqual(s.buildSheet({ job: newYork, questions: q, profile, answers: said, drafts: { [SPONSOR]: 'Yes' } }).fields.map((f) => [f.value, f.tag]), [['Yes', 'new_writing']], 'the writer\'s answer for New York');
  // the writer's answer the person approved on Toronto is kept for Toronto only: a new job's same question still waits for the writer
  const approved = { ...toronto, questions: q, sheet: { fields: [{ label: SPONSOR, value: 'No', tag: 'new_writing' }] } };
  const kept = answersWith(writingAnswers(approved, profile)).entries;
  assert.deepEqual(s.buildSheet({ job: toronto, questions: q, profile, answers: kept }).fields.map((f) => [f.value, f.tag]), [['No', 'answer']]);
  const fresh = s.buildSheet({ job: mkJobM({ key: 'fresh', fieldMap: {} }), questions: q, profile, answers: kept });
  assert.deepEqual([fresh.fields, fresh.unmapped], [[], [SPONSOR]]);
  // an answer saved for every job (an import, or `J answer add` with no job) waits for the writer's map too: it never fills a work field
  const imported = [{ q: 'will you now or in the future require sponsorship', answer: 'No', how: 'typed', type: 'input_text', options: null, source: null }];
  const unmappedJob = s.buildSheet({ job: mkJobM({ key: 'fresh', fieldMap: {} }), questions: q, profile, answers: imported });
  assert.deepEqual([unmappedJob.fields, unmappedJob.unmapped], [[], [SPONSOR]]);
  assert.deepEqual(s.buildSheet({ job: newYork, questions: q, profile, answers: imported }).fields, [], 'mapped as work: not from storage');
  // a choice takes only one of the form's own options
  const pick = [{ label: SPONSOR, required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] }];
  assert.deepEqual(s.buildSheet({ job: newYork, questions: pick, profile, drafts: { [SPONSOR]: 'yes' } }).fields.map((f) => f.value), ['Yes']);
  assert.deepEqual(s.buildSheet({ job: newYork, questions: pick, profile, drafts: { [SPONSOR]: 'Maybe later' } }).fields, []);
});

test('the sheet hash changes when a value changes', () => {
  const a = s.buildSheet({ job: mkJob({ key: 'k' }), questions: questions(), profile, drafts: { 'Why do you want to work here?': 'One.' } });
  const b = s.buildSheet({ job: mkJob({ key: 'k' }), questions: questions(), profile, drafts: { 'Why do you want to work here?': 'Two.' } });
  assert.notEqual(a.hash, b.hash);
});

// The audited forms: Twilio 8258581 asks the applicant to confirm they read its AI policy; Nextdoor 2080930 and Datadog 8053714 ask for a
// statement that the application is true.
const TWILIO_AI = 'By checking this box, I confirm I have read, reviewed and understood the guidelines outlined in the Candidate AI Responsible Use Policy. I affirm that all the information and materials I submit throughout my application and candidacy will reflect my own work and experience.';
const NEXTDOOR = 'I certify that all information provided in this application is true and accurate.';
const DATADOG = 'I certify that the information provided in this application is true and correct to the best of my knowledge. I understand that any false statements or omissions may result in disqualification from employment consideration or, if employed, in termination.';
const kinds = async (map) => { const { normLabel } = await import('../../skills/job-search/scripts/lib/store.mjs'); return { ...fieldMapOf(), ...Object.fromEntries(Object.entries(map).map(([l, v]) => [normLabel(l), { source: v }])) }; };
test('the writer says what kind each box is: an attestation is covered by the approval, legal terms and a box it did not name wait for the person, except in fully auto', async () => {
  const twilio = { label: TWILIO_AI, required: true, type: 'multi_value_multi_select', options: ['Acknowledge'] };
  const yesNo = (label) => ({ label, required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] });
  const auto = { ...profile, applyMode: 'auto_no_new' };
  const job = mkJobM({ status: 'prepared', fieldMap: await kinds({ [TWILIO_AI]: 'legal', [NEXTDOOR]: 'attest' }) });
  const sheet = s.buildSheet({ job, questions: [twilio, yesNo(NEXTDOOR), yesNo(DATADOG)], profile: auto });
  assert.equal(sheet.fields.some((f) => f.label === TWILIO_AI), false, 'auto apply with approved new answers never ticks the policy confirmation');
  assert.deepEqual(sheet.unanswered.map((u) => [u.label, u.ack]), [[TWILIO_AI, 'legal'], [DATADOG, 'legal']], 'a box the writer did not call an attestation is legal');
  assert.deepEqual(sheet.fields.map((f) => [f.label, f.value, f.src]), [[NEXTDOOR, 'Yes', 'attest']], 'the accuracy statement is covered by the approval');
  // while the job is prepared, a box that reads as an agreement waits for the writer's word, never filled from storage before it
  const fresh = s.buildSheet({ job: mkJobM({ fieldMap: fieldMapOf() }), questions: [yesNo(DATADOG)], profile: auto });
  assert.deepEqual([fresh.unmapped, fresh.fields], [[DATADOG], []]);
  // the live form adds the same field: it is asked, never ticked
  const live = mkJobM({ status: 'prepared', sheet: s.buildSheet({ job: mkJobM(), questions: [], profile: auto }) });
  assert.deepEqual(s.completeFromLive(live, [twilio], auto), [TWILIO_AI]);
  // fully auto agrees to legal terms for the person, on the prepared form and on the live form
  const full = { ...profile, applyMode: 'auto_write' };
  const agreed = s.buildSheet({ job, questions: [twilio, yesNo(NEXTDOOR), yesNo(DATADOG)], profile: full });
  assert.deepEqual([agreed.unanswered, agreed.fields.map((f) => [f.label, f.value, f.src])], [[], [[TWILIO_AI, 'Acknowledge', 'legal'], [NEXTDOOR, 'Yes', 'attest'], [DATADOG, 'Yes', 'legal']]]);
  const liveFull = mkJobM({ status: 'prepared', sheet: s.buildSheet({ job: mkJobM(), questions: [], profile: full }) });
  assert.deepEqual([s.completeFromLive(liveFull, [twilio], full), liveFull.sheet.fields.map((f) => [f.label, f.src])], [[], [[TWILIO_AI, 'legal']]]);
});

// Anthropic's arbitration list and Airbnb's privacy notices (live forms, 2026-12-08): one option, so choosing it is the only answer. On
// 271 live Greenhouse forms, 36 of 97 agreement fields were such lists.
const ARBITRATION = 'Please read the arbitration agreement below';
test('a one-option agreement list is asked as a legal term and takes its option after the person\'s own yes', async () => {
  const { normLabel } = await import('../../skills/job-search/scripts/lib/store.mjs');
  const q = { label: ARBITRATION, required: true, type: 'multi_value_single_select', options: ['I will read the arbitration agreement below.'] };
  const fieldMap = await kinds({ [ARBITRATION]: 'legal' });
  const before = s.buildSheet({ job: mkJobM({ status: 'prepared', fieldMap }), questions: [q], profile });
  assert.deepEqual(before.unanswered.map((u) => [u.label, u.ack]), [[ARBITRATION, 'legal']]);
  const { approvalQuestions } = await import('../../skills/job-search/scripts/lib/questions.mjs');
  const asked = approvalQuestions(mkJobM({ status: 'prepared', fieldMap, questions: [q], sheet: before }), 'employer').questions.find((x) => x.ack === ARBITRATION);
  assert.match(asked.question, /Your yes picks the form's answer "I will read the arbitration agreement below\."/, 'the person sees the answer the yes ticks');
  const after = s.buildSheet({ job: mkJobM({ status: 'prepared', fieldMap, acks: { [normLabel(ARBITRATION)]: true } }), questions: [q], profile });
  assert.deepEqual(after.fields.map((f) => [f.label, f.value, f.tag]), [[ARBITRATION, 'I will read the arbitration agreement below.', 'ack']]);
});

// A required Yes/No that names an eligibility, or says "complete" about something other than the application, is no attestation: the
// approval never answers it.
const CERTIFY = 'I certify the information in this application is true and complete';
const yesNoQ = (label) => ({ label, required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] });
test('a box the writer calls a work question is answered for the job, never ticked by the approval', async () => {
  const SPONSOR = 'I confirm I can complete the internship without employer sponsorship';
  const WEEKS = 'I confirm I can complete the full 12-week internship';
  const auto = { ...profile, applyMode: 'auto_no_new' };
  const job = mkJobM({ status: 'prepared', fieldMap: await kinds({ [SPONSOR]: 'work', [WEEKS]: 'legal', [CERTIFY]: 'attest' }) });
  const sheet = s.buildSheet({ job, questions: [yesNoQ(SPONSOR), yesNoQ(WEEKS), yesNoQ(CERTIFY)], profile: auto });
  assert.deepEqual(sheet.fields.map((f) => [f.label, f.value]), [[CERTIFY, 'Yes']]);
  assert.deepEqual(sheet.unanswered.map((u) => [u.label, u.ack, u.ask]), [[SPONSOR, undefined, true], [WEEKS, 'legal', undefined]], 'the sponsorship box is asked for this job; the other confirmation waits for the person\'s yes');
  const drafted = s.buildSheet({ job, questions: [yesNoQ(SPONSOR)], profile: auto, drafts: { [SPONSOR]: 'No' } });
  assert.deepEqual(drafted.fields.map((f) => [f.value, f.tag]), [['No', 'new_writing']], 'the writer\'s answer for this job\'s place');
});

test('fill-only for this job or for its company makes the attestation wait for the person\'s own yes', async () => {
  const { addRule, removeRule, loadOverlay } = await import('../../skills/job-search/scripts/lib/overlay.mjs');
  const auto = { ...profile, applyMode: 'auto_write' };
  const rule = addRule({ effect: 'fill_only', value: 'Globex', words: 'I submit Globex myself' });
  try {
    const fieldMap = await kinds({ [CERTIFY]: 'attest' });
    for (const job of [mkJobM({ status: 'prepared', fillOnly: true, fieldMap }), mkJobM({ status: 'prepared', company: 'Globex', fieldMap })]) {
      const sheet = s.buildSheet({ job, questions: [yesNoQ(CERTIFY)], profile: auto });
      assert.deepEqual(sheet.unanswered.map((u) => [u.label, u.ack]), [[CERTIFY, 'attest']]);
      const live = { ...job, sheet: s.buildSheet({ job, questions: [], profile: auto }) };
      assert.deepEqual(s.completeFromLive(live, [yesNoQ(CERTIFY)], auto, loadOverlay()), [CERTIFY], 'the live form\'s attestation waits too, also in fully auto');
    }
  } finally {
    removeRule(rule.id);
  }
  // any other company in the same mode: covered by the approval
  assert.deepEqual(s.buildSheet({ job: mkJobM({ status: 'prepared', fieldMap: await kinds({ [CERTIFY]: 'attest' }) }), questions: [yesNoQ(CERTIFY)], profile: auto }).fields.map((f) => f.value), ['Yes']);
});
