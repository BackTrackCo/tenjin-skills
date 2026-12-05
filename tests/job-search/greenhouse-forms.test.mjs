import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FIX, fixture, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

// Real Greenhouse forms (questions=true, trimmed) through the sheet: what a live form needs the person for, and what it does not.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const sheet = await import(`${S}sheet.mjs`);
const prep = await import(`${S}prepare.mjs`);
const J = (...a) => runJobs(home, a);
const FORM = path.join(FIX, 'greenhouse-real-forms.json');
const questions = () => sheet.parseGreenhouseQuestions(fixture('greenhouse-real-forms.json'));
const reset = () => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'profile.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
  J('profile', 'set', JSON.stringify({ places: ['Toronto'], eeoText: 'I am a woman. Decline anything else.', facts: { first_name: 'Pat', last_name: 'Example', email: 'pat@example.test' } }));
};

test('a demographic question keeps its own options, so an answer that is not one of them is refused', () => {
  reset();
  const sex = questions().find((q) => q.label === 'Please identify your sex.');
  assert.deepEqual(sex.options, ['Female', 'Male', 'Other', 'I don\'t wish to answer']);
  const j = mkJob({ key: 'https://boards.greenhouse.io/asana/jobs/1', status: 'prepared', company: 'Asana', city: 'Vancouver', region: 'BC' });
  store.updateState((s) => { s.jobs[j.key] = j; });
  assert.equal(J('sheet', 'build', j.key, '--questions', FORM).code, 0);
  assert.equal(J('eeo', 'answer', j.key, 'Please identify your sex.', 'Woman').code, 2, 'not one of the form\'s options');
  assert.equal(J('eeo', 'answer', j.key, 'Please identify your sex.', 'Female').code, 0);
  assert.equal(store.loadState().jobs[j.key].eeoAnswers['please identify your sex'], 'Female');
});

test('a hidden field (a place\'s longitude and latitude) is not a question, so a writer that leaves it empty does not stop the job', () => {
  reset();
  const form = fixture('greenhouse-real-forms.json');
  const qs = sheet.parseGreenhouseQuestions({ questions: form.questions.slice(0, 3), location_questions: form.location_questions });
  assert.deepEqual(qs.map((q) => q.label), ['First Name', 'Last Name', 'Email', 'Location']);
  const j = mkJob({ key: 'https://boards.greenhouse.io/stripe/jobs/2', status: 'shortlisted', company: 'Stripe', city: 'Toronto', questions: qs, fieldMap: undefined, mappedAt: undefined });
  const state = { ...store.emptyState(), jobs: { [j.key]: j } };
  // the audit's writer: the hidden fields mapped to none, with no answer
  const res = prep.applyRoundDrafts(state, { [j.key]: { Longitude: null, Latitude: null } }, { places: ['Toronto'], facts: { first_name: 'Pat', last_name: 'Example', email: 'pat@example.test', location: 'Toronto, Ontario, Canada' } }, { [j.key]: { Longitude: 'none', Latitude: 'none', Location: 'location' } });
  assert.equal(res.written, 1);
  assert.notEqual(state.jobs[j.key].status, 'stopped');
  assert.equal(state.jobs[j.key].sheet.fields.find((f) => f.label === 'Location').value, 'Toronto, Ontario, Canada');
  assert.equal(state.jobs[j.key].sheet.passed, true);
});

// The audit's writer marked every legal and demographic question "sensitive"; code routes them by group and label before that mark.
const { normLabel } = store;
const PROFILE = { places: ['Toronto'], eeoText: 'I am a woman. Decline anything else.', facts: { first_name: 'Pat', last_name: 'Example', email: 'pat@example.test', location: 'Toronto, Ontario, Canada' } };
const mapAll = (qs, source) => Object.fromEntries(qs.map((q) => [normLabel(q.label), { source }]));
const built = (qs, over = {}) => sheet.buildSheet({ job: mkJob({ key: 'https://boards.greenhouse.io/x/jobs/9', status: 'prepared', mappedAt: 'x', city: 'Toronto', fieldMap: mapAll(qs, 'sensitive'), ...over }), questions: qs, profile: PROFILE });

test('a voluntary demographic question goes to the person\'s own words whatever its label, and never stops the job', () => {
  const qs = questions().filter((q) => q.group === 'eeo' || /^Pronouns/.test(q.label));
  const labels = ['VeteranStatus', 'Race', 'Gender', 'Please identify your sex.', 'Do you identify as a member of the 2SLGBTQIA+ community?', 'Do you identify as a Person of Colour?', 'What is your military status?', 'Pronouns\n'];
  assert.deepEqual(qs.map((q) => q.label).sort(), [...labels].sort());
  const s = built(qs);
  assert.deepEqual(s.eeoFields.map((f) => f.label).sort(), [...labels].sort());
  assert.deepEqual([s.forbidden, s.unanswered], [[], []]);
  // the same real labels asked as plain application questions are demographic by their label
  const asApp = qs.filter((q) => q.group === 'eeo').map((q) => ({ ...q, group: 'application' }));
  assert.deepEqual(built(asApp).eeoFields.map((f) => f.label).sort(), asApp.map((q) => q.label).sort());
});

test('a legal consent in a dropdown waits for the person\'s yes, then takes the form\'s own agreeing option', () => {
  const legal = questions().find((q) => /Arbitration Agreement/.test(q.label));
  assert.deepEqual(legal.options, ['Confirmed']);
  const before = built([legal]);
  assert.deepEqual(before.forbidden, []);
  assert.deepEqual(before.unanswered.map((u) => [u.label, u.ack]), [[legal.label, 'legal']]);
  const after = built([legal], { acks: { [normLabel(legal.label)]: '2026-12-05T00:00:00.000Z' } });
  assert.deepEqual(after.fields.map((f) => [f.label, f.value, f.tag]), [[legal.label, 'Confirmed', 'ack']]);
  assert.equal(sheet.checkSheet(after).ok, true);
});

test('a question that names a bank is not a bank detail; a bank account number still stops', () => {
  const capitalOne = questions().find((q) => /Capital One Bank/.test(q.label));
  const s = built([capitalOne], { fieldMap: mapAll([capitalOne], 'none') });
  assert.deepEqual(s.forbidden, []);
  assert.deepEqual(s.unanswered.map((u) => [u.ask, u.options]), [[true, ['Yes', 'No']]], 'asked as a choice');
  assert.deepEqual(built([{ label: 'Bank account number', required: true, type: 'input_text' }]).forbidden, ['Bank account number']);
});

test('an optional field the skill never fills is left empty and does not stop the job; a required one stops', () => {
  const accommodation = questions().find((q) => /reasonable accommodation/.test(q.label));
  assert.equal(accommodation.required, false);
  const s = built([accommodation]);
  assert.deepEqual([s.forbidden, s.unanswered, s.fields], [[], [], []]);
  assert.equal(sheet.checkSheet(s).ok, true);
  assert.equal(sheet.checkSheet(built([{ label: 'Date of birth', required: false, type: 'input_text' }])).ok, true);
  assert.equal(sheet.checkSheet(built([{ ...accommodation, required: true }])).ok, false);
  assert.equal(sheet.checkSheet(built([{ label: 'Date of birth', required: true, type: 'input_text' }])).ok, false);
});

test('at the live check an optional field the sheet leaves empty, or an optional bank or ID field, stays empty; a required one stops', () => {
  const qs = questions().filter((q) => /^(First Name|Last Name|Email)$/.test(q.label) || /reasonable accommodation/.test(q.label));
  const s = built(qs);
  assert.equal(s.fields.some((f) => /reasonable accommodation/.test(f.label)), false, 'left empty');
  const live = [...qs, { label: 'Additional Information', required: false }, { label: 'Passport number', required: false }].map((q) => ({ label: q.label, required: q.required }));
  assert.deepEqual(sheet.checkSheet(s, live), { ok: true, problems: [] });
  const base = live.filter((f) => f.required);
  assert.match(sheet.checkSheet(s, [...base, { label: 'Additional Information', required: true }]).problems.join(), /required field the sheet lacks: Additional Information/);
  assert.match(sheet.checkSheet(s, [...base, { label: 'Passport number', required: true }]).problems.join(), /asks for Passport number/);
});

// The writer returns null for a required field that needs a fact the profile lacks. The person is asked; the job does not stop.
const { asksOf } = await import(`${S}board.mjs`);
const { readProfile } = await import(`${S}watcher.mjs`);
const ZIP = 'What is the zip code of your primary residence?';
function zipJob() {
  reset();
  const form = fixture('greenhouse-real-forms.json');
  const qs = sheet.parseGreenhouseQuestions({ questions: form.questions.filter((q) => /^(First Name|Last Name|Email)$/.test(q.label) || q.label === ZIP) });
  const j = mkJob({ key: 'https://boards.greenhouse.io/samsara/jobs/3', status: 'shortlisted', company: 'Samsara', city: 'Toronto', region: 'ON', questions: qs, fieldMap: undefined, mappedAt: undefined });
  store.updateState((s) => { s.jobs[j.key] = j; });
  return j;
}

test('a required field the writer cannot answer (a zip code) is asked of the person, and the answer fills it; the job never stops', () => {
  const j = zipJob();
  const res = store.updateState((s) => prep.applyRoundDrafts(s, { [j.key]: { [ZIP]: null } }, readProfile(), { [j.key]: { [ZIP]: 'none' } }));
  assert.equal(res.written, 1);
  const st = store.loadState();
  assert.equal(st.jobs[j.key].status, 'prepared');
  assert.deepEqual(st.held, []);
  assert.deepEqual(st.jobs[j.key].sheet.unanswered.map((u) => [u.label, u.ask]), [[ZIP, true]]);
  assert.equal(prep.needsWriter(st.jobs[j.key].sheet), false, 'not sent back to the writer');
  const asked = J('ask', 'facts').json;
  assert.equal(asked.count, 1);
  assert.match(asked.plain.message, /zip code of your primary residence\? \(For: Samsara/);
  assert.equal(J('facts', 'answer', asked.plain.ids[0], 'M5V 2T6').code, 0);
  const after = store.loadState().jobs[j.key].sheet;
  assert.equal(after.fields.find((f) => f.label === ZIP).value, 'M5V 2T6');
  assert.equal(after.passed, true);
});

test('a single-job writer result that is not JSON stops the job, and the stop names the fields left without an answer', () => {
  const j = zipJob();
  const qf = path.join(home, 'zip-qs.json');
  const bad = path.join(home, 'zip-bad.txt');
  fs.writeFileSync(qf, JSON.stringify(j.questions));
  fs.writeFileSync(bad, 'I cannot answer this.');
  assert.equal(J('write-result', j.key, '--questions', qf, '--result', bad).code, 4);
  const st = store.loadState();
  assert.equal(st.jobs[j.key].status, 'stopped');
  assert.match(st.held[0].detail, /^Samsara: writing failed for .*"What is the zip code of your primary residence\?"/);
  assert.ok(asksOf(st, readProfile()).some((a) => a.step === 'writing_failed' && a.key === j.key), 'the board still offers the stopped job to the person');
  // a null for the field is a question for the person, not a failure
  const j2 = zipJob();
  const none = path.join(home, 'zip-null.json');
  fs.writeFileSync(none, JSON.stringify({ [ZIP]: null }));
  const r = J('write-result', j2.key, '--questions', qf, '--result', none);
  assert.deepEqual([r.code, r.json.ok], [0, true]);
  assert.equal(store.loadState().jobs[j2.key].status, 'shortlisted');
  assert.equal(store.loadState().jobs[j2.key].drafts[ZIP], null);
});

test('the writer\'s draft for an optional free-text field is kept and filled; one that fails its checks stays empty and asks nothing', () => {
  reset();
  const form = fixture('greenhouse-real-forms.json');
  const ADD = 'Additional Information';
  const qs = sheet.parseGreenhouseQuestions({ questions: form.questions.filter((q) => /^(First Name|Last Name|Email)$/.test(q.label) || q.label === ADD) });
  assert.equal(qs.find((q) => q.label === ADD).required, false);
  const run = (n, text) => {
    const j = mkJob({ key: `https://boards.greenhouse.io/figma/jobs/${n}`, status: 'shortlisted', company: 'Figma', city: 'Toronto', questions: qs, fieldMap: undefined, mappedAt: undefined });
    store.updateState((s) => { s.jobs[j.key] = j; prep.applyRoundDrafts(s, { [j.key]: { [ADD]: text } }, readProfile(), { [j.key]: { [ADD]: 'none' } }); });
    return store.loadState().jobs[j.key].sheet;
  };
  const kept = run(4, 'I have shipped design tools used by large teams.');
  assert.deepEqual(kept.fields.filter((f) => f.label === ADD).map((f) => [f.value, f.tag]), [['I have shipped design tools used by large teams.', 'new_writing']]);
  assert.equal(kept.passed, true);
  const bad = run(5, 'See https://example.test/me');
  assert.deepEqual([bad.fields.filter((f) => f.label === ADD), bad.unanswered], [[], []]);
  assert.equal(bad.passed, true);
});
