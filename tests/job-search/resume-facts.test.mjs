import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const paths = await import('../../skills/job-search/scripts/lib/paths.mjs');
const J = (...a) => runJobs(home, a);

// ---- contact facts are taken from the saved resume before the person is asked ------------------------------------------------
const resumeFx = await import('../../skills/job-search/scripts/lib/personal.mjs');
const sheetFx = await import('../../skills/job-search/scripts/lib/sheet.mjs');
const FORM = [{ label: 'First Name', required: true, type: 'input_text' }, { label: 'Email', required: true, type: 'input_text' }];
test('a resume with one email and no saved email fact fills the email and asks nothing about it', () => {
  const profile = { resumeText: 'Ana Rivera\nana@example.com | 555 123 4567\nlinkedin.com/in/anarivera\n', facts: { first_name: 'Ana' } };
  assert.equal(resumeFx.resumeFacts(profile).email, 'ana@example.com');
  assert.equal(resumeFx.resumeFacts(profile).linkedin, 'https://www.linkedin.com/in/anarivera');
  const sheet = sheetFx.buildSheet({ job: mkJob({ status: 'prepared' }), questions: FORM, profile, answers: [], drafts: {} });
  assert.deepEqual(sheet.unanswered.map((u) => u.factKey), [], 'no needs_facts for the email');
  assert.equal(sheet.fields.find((f) => /email/i.test(f.label)).value, 'ana@example.com');
});

test('a resume with two emails keeps the ask, and a saved fact always wins', () => {
  const two = { resumeText: 'a@example.com and b@example.org', facts: { first_name: 'Ana' } };
  assert.equal(resumeFx.resumeFacts(two).email, undefined);
  const sheet = sheetFx.buildSheet({ job: mkJob({ status: 'prepared' }), questions: FORM, profile: two, answers: [], drafts: {} });
  assert.deepEqual(sheet.unanswered.map((u) => u.factKey), ['email']);
  const saved = { resumeText: 'a@example.com', facts: { first_name: 'Ana', email: 'mine@example.net' } };
  assert.deepEqual(resumeFx.missingFromResume(saved), {});
});

test('sheet build saves the one email from the resume as a fact and says so, and J resume show prints the text', () => {
  store.updateState((s) => { Object.assign(s, store.emptyState()); s.upkeepStamp = paths.codeHash(); }); // no update pending: upkeep stays quiet
  J('profile', 'set', JSON.stringify({ resumeText: 'Ana Rivera\nana@example.com\n', search: { role: 'pm', place: 'Berlin' } }));
  const live = FORM;
  const job = mkJob({ status: 'prepared', title: 'PM', company: 'Acme' });
  store.updateState((s) => { s.jobs = { [job.key]: job }; });
  const qf = path.join(home, 'q.json');
  fs.writeFileSync(qf, JSON.stringify(live));
  const built = J('sheet', 'build', job.key, '--questions', qf);
  assert.equal(built.json.resumeFacts.taken.email, 'ana@example.com');
  assert.match(built.json.resumeFacts.say, /^I use the email from your resume: ana@example\.com\.$/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.tenjin-skills', 'job-search', 'profile.json'), 'utf8')).facts.email, 'ana@example.com', 'saved as the fact');
  const show = J('resume', 'show').json;
  assert.match(show.resume, /Ana Rivera/);
});

test('with first_name missing, the approval facts step tells the agent to read the name from the resume first', async () => {
  const qs = await import('../../skills/job-search/scripts/lib/questions.mjs');
  const job = mkJob({ status: 'prepared', questions: FORM, sheet: { hash: 'h', fields: [], unanswered: [{ label: 'First Name', factKey: 'first_name' }], unmapped: [], forbidden: [] } });
  const r = qs.approvalQuestions(job, 'employer', {});
  assert.equal(r.step, 'facts first');
  assert.match(r.first, /The name is missing: read it from the saved resume first \(J resume show\)/);
  assert.match(r.first, /only when the resume has none/);
  const noName = qs.approvalQuestions(mkJob({ status: 'prepared', questions: FORM, sheet: { hash: 'h', fields: [], unanswered: [{ label: 'Email', factKey: 'email' }], unmapped: [], forbidden: [] } }), 'employer', {});
  assert.equal(noName.first, undefined, 'another fact does not send the agent to the resume');
});
