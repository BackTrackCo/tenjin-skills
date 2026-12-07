import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, mkJob, tmpHome } from './helpers/env.mjs';

tmpHome();
const s = await import('../../skills/job-search/scripts/lib/sheet.mjs');
const profile = { resumePath: '/r.pdf', places: ['San Francisco'], facts: { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com', phone: '+4915112345678', location: 'Berlin', authorized_to_work: 'Yes' }, eeoText: 'Decline every voluntary demographic question (test placeholder).' };
// the skill's per-job match of the person's own text to this form's own options (judgment in the skill, recorded by J eeo answer)
const matched = { gender: 'Female', 'veteran status': 'I am not a protected veteran' };
const mkJobM = (over = {}) => mkJob({ eeoAnswers: matched, ...over });
const questions = () => s.parseGreenhouseQuestions(fixture('greenhouse-questions.json'));

test('a sheet comes from a Greenhouse questions=true response', () => {
  const qs = questions();
  assert.deepEqual(qs.map((q) => q.label), ['First Name', 'Last Name', 'Email', 'Resume/CV', 'Why do you want to work here?', 'Are you legally authorized to work in the US?', 'Location (City)', 'Gender', 'Veteran Status']);
  assert.equal(qs.find((q) => q.label.startsWith('Why')).maxLength, 400);
  const sheet = s.buildSheet({ job: mkJobM(), questions: qs, profile, drafts: { 'Why do you want to work here?': 'I like building tools that people use every day.' } });
  assert.deepEqual(sheet.unanswered, []);
  assert.equal(sheet.fields.find((f) => f.label === 'Email').value, 'ada@example.com');
  assert.equal(sheet.fields.find((f) => f.label === 'Gender').value, 'Female');
  assert.equal(sheet.fields.find((f) => f.label === 'Why do you want to work here?').tag, 'new_writing');
  assert.equal(s.checkSheet(sheet).ok, true);
  assert.match(sheet.hash, /^[0-9a-f]{16}$/);
});

test('an unknown required field stops the job; no fact is invented', () => {
  const sheet = s.buildSheet({ job: mkJobM(), questions: questions(), profile, drafts: {} });
  assert.deepEqual(sheet.unanswered.map((u) => u.label), ['Why do you want to work here?']);
  const c = s.checkSheet(sheet);
  assert.equal(c.ok, false);
  assert.match(c.problems[0], /Why do you want/);
});

test('a draft that fails the checks never enters the sheet', () => {
  const bad = ['see https://example.com', 'mail me at x@y.com', 'call 555 123 4567 89', 'I am [YOUR COMPANY] fan', 'x'.repeat(401)];
  for (const d of bad) {
    const sheet = s.buildSheet({ job: mkJobM(), questions: questions(), profile, drafts: { 'Why do you want to work here?': d } });
    assert.equal(sheet.unanswered.length, 1, d);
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
  const drafts = { 'Why do you want to work here?': 'Fine.' };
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
  const sheet = s.buildSheet({ job: mkJobM(), questions: questions(), profile, drafts: { 'Why do you want to work here?': 'Fine.' } });
  const live = questions().map((q) => ({ label: q.label, required: q.required }));
  assert.equal(s.checkSheet(sheet, live).ok, true);
  assert.match(s.checkSheet(sheet, [...live, { label: 'Expected salary in euros', required: true }]).problems[0], /required field the sheet lacks/);
  assert.equal(s.checkSheet(sheet, [...live, { label: 'Favourite colour', required: false }]).ok, true);
  assert.match(s.checkSheet(sheet, [...live, { label: 'Date of birth', required: true }]).problems[0], /asks for Date of birth/);
  assert.equal(s.checkSheet(sheet, [...live, { label: 'Date of birth', required: false }]).ok, true);
});

test('a read-back that does not match the sheet stops before submit', () => {
  const sheet = s.buildSheet({ job: mkJobM(), questions: questions(), profile, drafts: { 'Why do you want to work here?': 'Fine.' } });
  const read = sheet.fields.map((f) => ({ label: f.label, value: f.value }));
  assert.equal(s.checkReadBack(sheet, read).ok, true);
  const changed = read.map((r) => (r.label === 'Email' ? { ...r, value: 'other@example.com' } : r));
  assert.deepEqual(s.checkReadBack(sheet, changed).problems, ['read-back differs: Email']);
  assert.equal(s.checkReadBack(sheet, read.filter((r) => r.label !== 'Last Name')).ok, false);
});

test('a saved answer is reused for the same question', () => {
  const entries = [{ q: 'will you now or in the future require sponsorship', answer: 'No', how: 'typed', type: 'input_text', options: null, country: 'de' }];
  const qs = [{ label: 'Will you now or in the future require sponsorship?', required: true, type: 'input_text' }];
  const sheet = s.buildSheet({ job: mkJobM(), questions: qs, profile: { ...profile, facts: {} }, answers: entries });
  assert.equal(sheet.fields[0].tag, 'answer');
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
test('only a statement that the application is true is an attestation the approval covers; a confirmation of a policy waits for the person\'s own yes', () => {
  const twilio = { label: TWILIO_AI, required: true, type: 'multi_value_multi_select', options: ['Acknowledge'] };
  const yesNo = (label) => ({ label, required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] });
  assert.deepEqual([s.ackKind(TWILIO_AI), s.ackKind(NEXTDOOR), s.ackKind(DATADOG)], ['legal', 'attest', 'attest']);
  const auto = { ...profile, applyMode: 'auto_write' };
  const sheet = s.buildSheet({ job: mkJobM({ status: 'prepared' }), questions: [twilio, yesNo(NEXTDOOR), yesNo(DATADOG)], profile: auto });
  assert.equal(sheet.fields.some((f) => f.label === TWILIO_AI), false, 'auto mode never ticks the policy confirmation');
  assert.deepEqual(sheet.unanswered.map((u) => [u.label, u.ack]), [[TWILIO_AI, 'legal']]);
  assert.deepEqual(sheet.fields.map((f) => [f.label, f.value]), [[NEXTDOOR, 'Yes'], [DATADOG, 'Yes']], 'the accuracy statements are covered by the approval');
  // the live form adds the same field: it is asked, never ticked
  const job = mkJobM({ status: 'prepared', sheet: s.buildSheet({ job: mkJobM(), questions: [], profile: auto }) });
  assert.deepEqual(s.completeFromLive(job, [twilio], auto), [TWILIO_AI]);
});

// A required Yes/No that names an eligibility, or says "complete" about something other than the application, is no attestation: the
// approval never answers it.
const CERTIFY = 'I certify the information in this application is true and complete';
const yesNoQ = (label) => ({ label, required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] });
test('an eligibility question is never an attestation: it is asked, and only the accuracy statement is covered by the approval', () => {
  const SPONSOR = 'I confirm I can complete the internship without employer sponsorship';
  const WEEKS = 'I confirm I can complete the full 12-week internship';
  const auto = { ...profile, applyMode: 'auto_write' };
  const sheet = s.buildSheet({ job: mkJobM({ status: 'prepared' }), questions: [yesNoQ(SPONSOR), yesNoQ(WEEKS), yesNoQ(CERTIFY)], profile: auto });
  assert.deepEqual(sheet.fields.map((f) => [f.label, f.value]), [[CERTIFY, 'Yes']]);
  assert.deepEqual(sheet.unanswered.map((u) => [u.label, u.ack]), [[SPONSOR, undefined], [WEEKS, 'legal']], 'the sponsorship question takes the fact flow; the other confirmation waits for the person');
});

test('fill-only for this job or for its company makes the attestation wait for the person\'s own yes', async () => {
  const { addRule, removeRule } = await import('../../skills/job-search/scripts/lib/overlay.mjs');
  const auto = { ...profile, applyMode: 'auto_write' };
  const rule = addRule({ effect: 'fill_only', value: 'Globex', words: 'I submit Globex myself' });
  try {
    for (const job of [mkJobM({ status: 'prepared', fillOnly: true }), mkJobM({ status: 'prepared', company: 'Globex' })]) {
      const sheet = s.buildSheet({ job, questions: [yesNoQ(CERTIFY)], profile: auto });
      assert.deepEqual(sheet.unanswered.map((u) => [u.label, u.ack]), [[CERTIFY, 'attest']]);
      const live = { ...job, sheet: s.buildSheet({ job, questions: [], profile: auto }) };
      assert.deepEqual(s.completeFromLive(live, [yesNoQ(CERTIFY)], auto), [CERTIFY], 'the live form\'s attestation waits too');
    }
  } finally {
    removeRule(rule.id);
  }
  // any other company in the same mode: covered by the approval
  assert.deepEqual(s.buildSheet({ job: mkJobM({ status: 'prepared' }), questions: [yesNoQ(CERTIFY)], profile: auto }).fields.map((f) => f.value), ['Yes']);
});

test('a legal acknowledgment that names a place stays legal, and the usual wording about the application is an attestation', () => {
  for (const l of ['I acknowledge that I have read the Applicant Privacy Notice and consent to the transfer of my data to Acme offices outside my country', 'I agree to the arbitration agreement, which applies to all employees including those who relocate', 'I consent to Acme processing my personal data, including for visa and immigration purposes']) assert.equal(s.ackKind(l), 'legal', l);
  for (const l of ['I certify that all of the above is true and correct to the best of my knowledge', 'I certify that everything stated above is true and complete', 'I certify that all data provided is accurate']) assert.equal(s.ackKind(l), 'attest', l);
  assert.equal(s.ackKind('I confirm I can complete the internship without employer sponsorship'), null, 'an eligibility question is no acknowledgment');
});

test('a place-bound yes or text that no fact answers is the person\'s own answer, never the writer\'s draft', async () => {
  const { normLabel } = await import('../../skills/job-search/scripts/lib/store.mjs');
  const BOX = 'I confirm I can complete the internship without employer sponsorship';
  const job = mkJobM({ status: 'prepared', mappedAt: '2026-12-01T00:00:00Z', fieldMap: { [normLabel(BOX)]: 'none' } });
  const sheet = s.buildSheet({ job, questions: [{ label: BOX, required: true, type: 'checkbox' }], profile, drafts: { [BOX]: 'Yes' } });
  assert.deepEqual(sheet.fields, [], 'the draft "Yes" is not used');
  assert.deepEqual(sheet.unanswered.map((u) => [u.label, u.ask]), [[BOX, true]], 'asked of the person');
});
