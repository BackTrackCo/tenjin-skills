import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeFetch, fixture, mkJob, noReferrals, runJobs, tmpHome } from './helpers/env.mjs';

// What a form field means is the writer's call; code fills only the exact stored value for the key the writer named.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const sheet = await import(`${S}sheet.mjs`);
const store = await import(`${S}store.mjs`);
const prep = await import(`${S}prepare.mjs`);
const writing = await import(`${S}writing.mjs`);
const work = await import(`${S}work.mjs`);
const J = (...a) => runJobs(home, a);
const empty = { rules: [], lessons: [] };
const profile = { facts: { first_name: 'Ada', email: 'ada@example.test', phone: '+15550100', linkedin: 'https://www.linkedin.com/in/ada-example', school: 'Example University', location: 'Toronto' }, eeoText: 'Decline every voluntary demographic question (test placeholder).', resumeText: 'Ada builds compilers.' };
const text = (label, extra = {}) => ({ label, required: true, type: 'input_text', ...extra });
// The labels a word list used to fill with the person's own facts.
const TRAPS = [text('Referrer\'s email'), text('Emergency contact phone'), text('Hiring manager\'s LinkedIn'), text('What school district do you live in?'), { label: 'Are you willing to relocate to our New York location?', required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] }];
const values = (sh) => sh.fields.map((f) => f.value);

test('no label is filled by its words: an unmapped field waits for the writer, then is asked, never filled with the person\'s facts', () => {
  const preparing = sheet.buildSheet({ job: mkJob({ status: 'shortlisted', fieldMap: {} }), questions: TRAPS, profile });
  assert.deepEqual(preparing.fields, []);
  assert.deepEqual(preparing.unmapped, TRAPS.map((q) => q.label));
  assert.match(sheet.checkSheet(preparing).problems.join(' '), /wait for the writer/);
  // the writer mapped them as questions about someone else, or not about a stored fact
  const none = Object.fromEntries(TRAPS.map((q) => [store.normLabel(q.label), { source: 'none' }]));
  const mapped = sheet.buildSheet({ job: mkJob({ status: 'shortlisted', fieldMap: none, mappedAt: '2026-11-30T00:00:00Z' }), questions: TRAPS, profile });
  for (const v of ['ada@example.test', '+15550100', 'https://www.linkedin.com/in/ada-example', 'Example University', 'Toronto']) assert.ok(!values(mapped).includes(v), v);
  assert.deepEqual(prep.writableFields(mapped).map((u) => u.label), TRAPS.slice(0, 4).map((q) => q.label), 'free text goes to the writer');
  assert.deepEqual(mapped.unanswered.filter((u) => u.ask).map((u) => u.label), [TRAPS[4].label], 'a choice is the person\'s');
  // past the prepare step, a field nobody mapped is asked of the person (a required one) or left empty (an optional one)
  const late = sheet.buildSheet({ job: mkJob({ status: 'prepared', fieldMap: {} }), questions: [...TRAPS, text('Twitter handle', { required: false })], profile });
  assert.deepEqual(late.fields, []);
  assert.ok(late.unanswered.every((u) => u.ask));
  assert.equal(late.unanswered.length, TRAPS.length);
});

test('a mapped fact key fills the exact stored value; a key the profile lacks, or a value that is not one of the options, is asked', () => {
  const qs = [text('Legal first name'), text('Contact email'), text('Notice period'), { label: 'Do you live in Toronto?', required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] }];
  const job = mkJob({ status: 'shortlisted', fieldMap: { 'legal first name': { source: 'first_name' }, 'contact email': { source: 'email' }, 'notice period': { source: 'notice_period' }, 'do you live in toronto': { source: 'location' } } });
  const sh = sheet.buildSheet({ job, questions: qs, profile });
  assert.deepEqual(sh.fields.map((f) => [f.label, f.value, f.tag]), [['Legal first name', 'Ada', 'fact'], ['Contact email', 'ada@example.test', 'fact']]);
  assert.deepEqual(sh.unanswered.map((u) => [u.label, u.factKey || null, Boolean(u.ask)]), [['Notice period', 'notice_period', false], ['Do you live in Toronto?', null, true]]);
});

test('the writer\'s map is checked in code: an unknown key, or an option the form does not offer, is no mapping; sensitive stops the job', () => {
  const qs = [text('Hometown'), { label: 'Source', required: true, type: 'multi_value_single_select', options: ['Web', 'Friend'] }, text('Mother\'s maiden name')];
  const ctx = sheet.mapContext(mkJob(), profile);
  const m = sheet.normMap(qs, { Hometown: 'home_town', Source: { source: 'heard_about', option: 'Newspaper' }, 'Mother\'s maiden name': 'sensitive', Extra: 'email' }, ctx);
  assert.deepEqual(m, { 'mother s maiden name': { source: 'sensitive' } });
  const sh = sheet.buildSheet({ job: mkJob({ status: 'prepared', fieldMap: m }), questions: qs, profile });
  assert.deepEqual(sh.forbidden, ['Mother\'s maiden name']);
  assert.equal(sheet.checkSheet(sh).ok, false);
  // the label stops stay a layer under the map: a forbidden label stops even when the writer named a fact for it
  const dob = sheet.buildSheet({ job: mkJob({ status: 'prepared', fieldMap: { 'date of birth': { source: 'start_date' } } }), questions: [text('Date of birth')], profile: { facts: { start_date: '2027-01-01' } } });
  assert.deepEqual(dob.forbidden, ['Date of birth']);
});

test('a file field on a form read in the browser waits for the writer too; only a field mapped to the resume takes the file', () => {
  const live = [{ label: 'Resume', required: true, type: 'file' }, { label: 'Cover letter', required: false, type: 'file' }];
  const preparing = sheet.buildSheet({ job: mkJob({ status: 'shortlisted', fieldMap: {} }), questions: live, profile });
  assert.deepEqual(preparing.unmapped, ['Resume', 'Cover letter']);
  const mapped = sheet.buildSheet({ job: mkJob({ status: 'shortlisted', mappedAt: '2026-11-30T00:00:00Z', fieldMap: { resume: { source: 'resume' }, 'cover letter': { source: 'none' } } }), questions: live, profile });
  assert.deepEqual(mapped.fields.map((f) => [f.label, f.tag]), [['Resume', 'upload']]);
  assert.deepEqual(mapped.unanswered, [], 'an optional file field with no file stays empty');
  const req = sheet.buildSheet({ job: mkJob({ status: 'prepared', fieldMap: { 'cover letter': { source: 'none' } } }), questions: [{ label: 'Cover letter', required: true, type: 'file' }], profile });
  assert.equal(req.unanswered[0].file, true);
  assert.deepEqual(prep.writableFields(req), [], 'never written as text');
});

test('Greenhouse\'s own standard field names fill the fact exactly; its custom questions wait for the writer', () => {
  const qs = sheet.parseGreenhouseQuestions(fixture('greenhouse-questions.json'));
  assert.deepEqual(qs.filter((q) => q.ghField).map((q) => [q.label, q.ghField]), [['First Name', 'first_name'], ['Last Name', 'last_name'], ['Email', 'email'], ['Resume/CV', 'resume']]);
  const sh = sheet.buildSheet({ job: mkJob({ status: 'shortlisted', fieldMap: {}, eeoAnswers: { gender: 'Female', 'veteran status': 'I am not a protected veteran' } }), questions: qs, profile: { ...profile, facts: { ...profile.facts, last_name: 'Lovelace' }, resumePath: '/r.pdf' } });
  assert.deepEqual(sh.fields.filter((f) => ['fact', 'upload'].includes(f.tag)).map((f) => f.label), ['First Name', 'Last Name', 'Email', 'Resume/CV', 'Gender', 'Veteran Status']);
  assert.deepEqual(sh.unmapped, ['Why do you want to work here?', 'Are you legally authorized to work in the US?', 'Location (City)']);
});

test('prepare: a sheet with unmapped fields waits for the round\'s writer, which maps and writes in one call; code keeps the checked map', async () => {
  const qs = [text('First name'), text('Referrer\'s email'), text('Why this team?', { type: 'textarea', maxLength: 300 }), { label: 'How did you find us?', required: true, type: 'multi_value_single_select', options: ['LinkedIn', 'Job board', 'Other'] }];
  const j = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/91', status: 'shortlisted', questions: qs, fieldMap: { 'first name': { source: 'first_name' } } });
  store.updateState((s) => { Object.assign(s, store.emptyState()); s.jobs[j.key] = j; });
  noReferrals();
  J('profile', 'set', JSON.stringify({ ...profile, facts: { ...profile.facts, work_status: 'Fine in Canada.' } })); // saved at setup: the writer waits without it
  const r = await prep.prepareInCode({ fetch: null, profile });
  assert.deepEqual(r.needsWriting, [j.key]);
  assert.deepEqual(work.buildWorkList(store.loadState(), empty, Date.now(), profile).items.filter((i) => i.key === j.key).map((i) => i.reason), ['prepare_due']);
  // a sheet check before the writer ran keeps the job waiting for it, never held
  J('sheet', 'check', j.key);
  assert.equal(store.loadState().jobs[j.key].parked, null);
  assert.equal(store.loadState().jobs[j.key].needsWriting, true);
  const req = J('write-prompt', '--round').json;
  assert.match(req.prompt, /"map":\[/);
  assert.match(req.prompt, /"heardFrom":"Greenhouse job board"/);
  assert.match(req.prompt, /about the person themselves/);
  assert.deepEqual(store.loadState().jobs[j.key].mapContext, { heard: 'Greenhouse job board', referrer: null }, 'what the writer saw is kept');
  const result = path.join(home, 'round.json');
  fs.writeFileSync(result, JSON.stringify({ map: { [j.key]: { 'Referrer\'s email': 'none', 'Why this team?': 'none', 'How did you find us?': { source: 'heard_about', option: 'Job board' } } }, answers: { [j.key]: { 'Referrer\'s email': null, 'Why this team?': 'I like compilers.' } } }));
  const out = J('write-result', '--round', '--result', result);
  assert.equal(out.code, 0, out.stdout);
  const after = store.loadState().jobs[j.key];
  assert.notEqual(after.status, 'stopped');
  assert.equal(after.sheet.fields.find((f) => f.label === 'Referrer\'s email'), undefined, 'never filled with the person\'s own email');
  assert.deepEqual(after.sheet.unanswered.map((u) => [u.label, u.ask]), [['Referrer\'s email', true]], 'a required field the writer cannot answer is asked of the person');
  assert.ok(after.mappedAt);
  assert.deepEqual(after.fieldMap['how did you find us'], { source: 'heard_about', option: 'Job board', by: { heard: 'Greenhouse job board', referrer: null } });
  assert.equal(after.fieldMap['referrer s email'].source, 'none');
});

test('round: the writer answers a work question for the job\'s place from the person\'s note, and says what kind each box is', async () => {
  const SPONSOR = 'Do you NOT require visa sponsorship to work here?';
  const TRUE = 'I certify the information in this application is true and complete';
  const TERMS = 'I confirm I have read the candidate privacy notice';
  const qs = [text('First name'), { label: SPONSOR, required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] }, { label: TRUE, required: true, type: 'checkbox' }, { label: TERMS, required: true, type: 'checkbox' }];
  const j = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/93', status: 'shortlisted', city: 'Toronto', region: 'ON', country: 'CA', questions: qs, fieldMap: { 'first name': { source: 'first_name' } } });
  store.updateState((s) => { Object.assign(s, store.emptyState()); s.jobs[j.key] = j; });
  noReferrals();
  J('profile', 'set', JSON.stringify({ ...profile, applyMode: 'auto_no_new', facts: { ...profile.facts, work_status: 'Canadian citizen. Fine in Canada; needs sponsorship for the US.' } }));
  await prep.prepareInCode({ fetch: null, profile });
  assert.deepEqual(store.loadState().jobs[j.key].sheet.unmapped.sort(), [SPONSOR, TERMS, TRUE].sort(), 'the boxes wait for the writer\'s word too');
  const req = J('write-prompt', '--round').json;
  assert.match(req.prompt, /"place":"Toronto, ON, CA"/, 'the writer sees the job\'s place');
  assert.match(req.prompt, /Canadian citizen\. Fine in Canada/, 'and the person\'s own note');
  const result = path.join(home, 'round-work.json');
  fs.writeFileSync(result, JSON.stringify({ map: { [j.key]: { [SPONSOR]: 'work', [TRUE]: 'attest', [TERMS]: 'legal' } }, answers: { [j.key]: { [SPONSOR]: 'Yes' } } }));
  assert.equal(J('write-result', '--round', '--result', result).code, 0);
  const after = store.loadState().jobs[j.key].sheet;
  assert.deepEqual(after.fields.filter((f) => f.label !== 'First name').map((f) => [f.label, f.value, f.tag]), [[SPONSOR, 'Yes', 'new_writing'], [TRUE, 'checked', 'ack']], 'the writer\'s answer for this place, and the attestation the approval covers');
  assert.deepEqual(after.unanswered.map((u) => [u.label, u.ack]), [[TERMS, 'legal']], 'legal terms wait for the person\'s own yes');
});

test('the round request names every source the writer may use, and the result parser keeps the map', () => {
  const j = mkJob({ status: 'shortlisted' });
  const req = writing.buildRoundRequest({ sheets: [{ job: j, fields: [], map: [text('Pronouns', { required: false })], mapContext: { heard: 'LinkedIn', referrer: null } }], profile, rulesText: '' });
  for (const k of sheet.SOURCES) assert.ok(req.prompt.includes(k), k);
  assert.deepEqual(writing.parseRoundResult(JSON.stringify({ map: { a: { B: 'email' } } })).map, { a: { B: 'email' } });
  assert.deepEqual(writing.parseRoundResult(JSON.stringify({ answers: {} })).map, {});
});
