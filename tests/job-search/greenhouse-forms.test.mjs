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
