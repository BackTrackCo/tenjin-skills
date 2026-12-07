import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fieldMapOf, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

// An answer about the right to work, sponsorship or citizenship is true for one country: it never fills a job in another country.
const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const { buildSheet } = await import('../../skills/job-search/scripts/lib/sheet.mjs');
const { normalizeGreenhouse } = await import('../../skills/job-search/scripts/lib/boards.mjs');
const { jobCountry } = await import('../../skills/job-search/scripts/lib/country.mjs');
const { answersFile, normalizeQuestion } = await import('../../skills/job-search/scripts/lib/answers.mjs');
const J = (...a) => runJobs(home, a);
const dir = () => path.join(process.env.TENJIN_SKILLS_DIR, 'job-search');
const SPONSOR = 'Will you now or in the future require sponsorship?'; // the test writer's map: requires_sponsorship
const sel = (label) => ({ label, required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] });
const TORONTO = { city: 'Toronto', region: 'ON' };
const VANCOUVER = { city: 'Vancouver', region: 'BC' };
const NEW_YORK = { city: 'New York', region: 'NY' };
const reset = (profile) => {
  fs.rmSync(path.join(dir(), 'answers.json'), { force: true });
  fs.rmSync(path.join(dir(), 'profile.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
  J('profile', 'set', JSON.stringify({ eeoText: 'Decline every voluntary demographic question (test placeholder).', applyMode: 'attended', ...profile, facts: { first_name: 'Pat', last_name: 'Example', email: 'pat@example.test', ...(profile.facts || {}) } }));
};
function prepared(n, company, place) {
  const j = mkJob({ key: `https://boards.greenhouse.io/co${n}/jobs/${n}`, status: 'prepared', company, title: 'Backend Engineer', ...place });
  store.updateState((s) => { s.jobs[j.key] = j; });
  const file = path.join(home, `q${n}.json`);
  fs.writeFileSync(file, JSON.stringify([{ label: 'Email', required: true, type: 'input_text' }, sel(SPONSOR)]));
  assert.equal(J('sheet', 'build', j.key, '--questions', file).code, 0);
  J('sheet', 'check', j.key);
  return j;
}
const field = (j) => store.loadState().jobs[j.key].sheet.fields.find((f) => f.label === SPONSOR);
const asked = (r) => r.json.calls.flatMap((c) => c.questions.map((q, i) => ({ id: c.ids[i], text: q.question })));
const profileFacts = () => JSON.parse(fs.readFileSync(path.join(dir(), 'profile.json'), 'utf8')).facts;

test('a person who searches two countries is asked the sponsorship question per country, and the answer is reused only in its country', () => {
  reset({ places: ['Toronto', 'New York'] });
  const ca = prepared(1, 'Maple Placeholder', TORONTO);
  const us = prepared(2, 'Hudson Placeholder', NEW_YORK);
  const r = J('ask', 'facts');
  assert.equal(r.code, 0, r.stdout);
  const qs = asked(r);
  assert.equal(qs.length, 2, 'one question per country, never one answer for both');
  const caQ = qs.find((q) => /Maple Placeholder, Backend Engineer, Toronto/.test(q.text));
  assert.ok(caQ, 'each question names the job title and place');
  assert.doesNotMatch(caQ.text, /Hudson/);
  assert.equal(J('facts', 'answer', caQ.id, 'No').code, 0);
  assert.equal(field(ca).value, 'No');
  assert.equal(store.loadState().jobs[ca.key].sheet.passed, true);
  assert.equal(field(us), undefined, 'the US job is not filled with the Canada answer');
  const left = asked(J('ask', 'facts'));
  assert.equal(left.length, 1);
  assert.match(left[0].text, /Hudson Placeholder, Backend Engineer, New York/);
  assert.equal(profileFacts().requires_sponsorship, undefined, 'not saved as one fact for every country');
  // a later Canada job takes the Canada answer
  const ca2 = prepared(3, 'Cedar Placeholder', VANCOUVER);
  assert.deepEqual([field(ca2).value, field(ca2).tag], ['No', 'answer']);
  assert.equal(store.loadState().jobs[ca2.key].sheet.passed, true);
});

test('a person who searches one country keeps one question and one fact for it; a job in another country is asked on its own', () => {
  reset({ places: ['Toronto'] });
  const a = prepared(4, 'Maple Placeholder', TORONTO);
  const b = prepared(5, 'Birch Placeholder', VANCOUVER);
  const qs = asked(J('ask', 'facts'));
  assert.equal(qs.length, 1, 'today\'s single question');
  assert.match(qs[0].text, /Maple Placeholder, Backend Engineer, Toronto, ON; Birch Placeholder, Backend Engineer, Vancouver, BC/);
  assert.equal(J('facts', 'answer', qs[0].id, 'No').code, 0);
  assert.deepEqual([field(a).value, field(b).value], ['No', 'No']);
  assert.equal(profileFacts().requires_sponsorship, 'No', 'saved as the profile fact, as before');
  // the stored fact is for Canada: a US job is asked, never filled with it
  const us = prepared(6, 'Hudson Placeholder', NEW_YORK);
  assert.equal(field(us), undefined);
  const left = asked(J('ask', 'facts'));
  assert.equal(left.length, 1);
  assert.match(left[0].text, /Hudson Placeholder/);
  assert.equal(J('facts', 'answer', left[0].id, 'Yes').code, 0);
  assert.equal(field(us).value, 'Yes');
  assert.equal(profileFacts().requires_sponsorship, 'No', 'the US answer does not replace the Canada fact');
  assert.equal(field(a).value, 'No');
});

test('two jobs whose country is not known are never merged, and an answer for one does not fill the other', () => {
  reset({ places: ['Toronto'] });
  const a = prepared(7, 'Remote One Placeholder', { city: 'Remote' });
  const b = prepared(8, 'Remote Two Placeholder', { city: 'Remote' });
  const qs = asked(J('ask', 'facts'));
  assert.equal(qs.length, 2);
  assert.equal(J('facts', 'answer', qs.find((q) => /Remote One/.test(q.text)).id, 'No').code, 0);
  assert.equal(field(a).value, 'No');
  assert.equal(field(b), undefined);
  assert.equal(asked(J('ask', 'facts')).length, 1);
});

// A stored fact keeps the country it was given for: a person who moves their search to another country is asked again there.
const rebuild = (j) => { assert.equal(J('sheet', 'build', j.key, '--questions', path.join(home, `q${j.key.split('/').pop()}.json`)).code, 0); return field(j); };
test('a fact answered while searching Canada never fills a US form after the search moves to the US; the Canada sheet still holds', () => {
  reset({ places: ['Toronto'] });
  const ca = prepared(10, 'Maple Placeholder', TORONTO);
  assert.equal(J('facts', 'answer', asked(J('ask', 'facts'))[0].id, 'No').code, 0);
  assert.equal(field(ca).value, 'No');
  assert.equal(J('profile', 'set', JSON.stringify({ places: ['New York'] })).code, 0);
  const us = prepared(11, 'Hudson Placeholder', NEW_YORK);
  assert.equal(field(us), undefined, 'the Canada answer does not fill the US form');
  assert.equal(rebuild(ca).value, 'No', 'the Canada sheet is the same when it is built again');
  const left = asked(J('ask', 'facts'));
  assert.equal(left.length, 1);
  assert.equal(J('facts', 'answer', left[0].id, 'Yes').code, 0);
  assert.equal(profileFacts().requires_sponsorship, 'Yes', 'the US answer is the fact now');
  assert.equal(field(prepared(12, 'Liberty Placeholder', NEW_YORK)).value, 'Yes', 'and fills the next US form');
  assert.equal(rebuild(ca).value, 'No', 'the Canada job keeps its own answer');
});

test('a fact saved with no country fills only the one country searched: J fact set records it, and a search change pins it to the old country', () => {
  // given while no other country was known: today's single-country fill
  reset({ places: ['Toronto'], facts: { requires_sponsorship: 'No' } });
  assert.equal(field(prepared(13, 'Maple Placeholder', TORONTO)).value, 'No');
  J('profile', 'set', JSON.stringify({ places: ['New York'] }));
  assert.equal(field(prepared(14, 'Hudson Placeholder', NEW_YORK)), undefined, 'pinned to Canada when the search moved');
  // J fact set while searching the US: the fact holds for the US
  assert.equal(J('fact', 'set', 'requires_sponsorship', 'Yes').code, 0);
  assert.equal(field(prepared(15, 'Liberty Placeholder', NEW_YORK)).value, 'Yes');
  // set while the search named two countries: it fills neither, before or after the search narrows to one
  reset({ places: ['Toronto', 'New York'] });
  assert.equal(J('fact', 'set', 'requires_sponsorship', 'No').code, 0);
  J('profile', 'set', JSON.stringify({ places: ['New York'] }));
  assert.equal(field(prepared(16, 'Hudson Placeholder', NEW_YORK)), undefined);
});

test('the same answer saved again keeps its country: the board\'s Settings saving the shown answer back does not move it to the new search', () => {
  reset({ places: ['Toronto'], facts: { requires_sponsorship: 'No' } });
  J('profile', 'set', JSON.stringify({ places: ['New York'] }));
  assert.equal(J('fact', 'set', 'requires_sponsorship', 'No').code, 0);
  assert.equal(field(prepared(30, 'Hudson Placeholder', NEW_YORK)), undefined, 'the Canadian answer does not fill the US form');
  assert.equal(field(prepared(31, 'Maple Placeholder', TORONTO)).value, 'No', 'and still fills the Canadian form');
});

test('a fact given in one job\'s approval holds for that job\'s country only', () => {
  reset({ places: ['Toronto'], facts: { requires_sponsorship: 'No' } });
  const us = prepared(17, 'Hudson Placeholder', NEW_YORK);
  const r = J('approve', us.key, '--facts', JSON.stringify({ requires_sponsorship: 'Yes' }));
  assert.equal(r.code, 0, r.stdout);
  assert.equal(field(us).value, 'Yes');
  assert.equal(field(prepared(18, 'Maple Placeholder', TORONTO)), undefined, 'the US answer never fills a Canada form');
});

// The audited postings, as their boards list them: Robinhood 8255842 names Toronto and two US offices; Stripe 8301379 names Toronto and its
// Canada office group. Stripe's form also asks about "the location(s) you selected" in its own country question.
const board = (id, company, location, offices) => normalizeGreenhouse({ jobs: [{ id, title: 'Backend Engineer', company_name: company, location: { name: location }, offices: offices.map((name) => ({ name })), content: '' }] }, { token: company.toLowerCase(), name: company })[0];
const ROBINHOOD = board(8255842, 'Robinhood', 'Toronto, Canada', ['Menlo Park, CA', 'New York, NY', 'Toronto, Canada']);
const STRIPE = board(8301379, 'Stripe', 'Toronto', ['Canada Locations']);
const STRIPE_SPONSOR = 'Will you require Stripe to sponsor you for a work permit now or in the future for the location(s) you selected in in your previous response?\n';
test('a posting listed in two countries has no country, and a field about a place picked on the form is asked for that job alone', () => {
  assert.equal(jobCountry(ROBINHOOD), null, 'Toronto and the US offices: two countries');
  assert.equal(jobCountry(STRIPE), 'ca', 'Toronto and the Canada offices: one country');
  assert.equal(jobCountry({ rawLocation: 'Toronto, ON, CA' }), 'ca', 'Pinterest: CA after a province is Canada');
  assert.equal(jobCountry({ rawLocation: 'Ontario, CAN | Ontario, CA' }), 'ca', 'Anthropic: CA after a province is Canada');
  assert.equal(jobCountry({ rawLocation: 'San Francisco, CA | Toronto, ON, CA' }), null, 'California and Toronto: two countries');
  const profile = { places: ['Toronto'], facts: { requires_sponsorship: 'No' } };
  const fill = (job, label) => buildSheet({ job: { ...mkJob({ status: 'prepared' }), ...job, fieldMap: fieldMapOf({ [label]: 'requires_sponsorship' }) }, questions: [sel(label)], profile }).fields.find((f) => f.label === label);
  assert.equal(fill(ROBINHOOD, SPONSOR), undefined, 'the Canada fact never fills a form that may be for the US');
  assert.equal(fill(STRIPE, STRIPE_SPONSOR), undefined, 'the answer depends on the country the person picks on the form');
  assert.equal(fill(STRIPE, SPONSOR).value, 'No', 'a single-country job still takes the fact');
});

test('a posting that moved from Canada to the US is never filled with the Canada answer given on it, and the US answer wins', () => {
  const key = 'https://boards.greenhouse.io/co50/jobs/50';
  const ca = { q: normalizeQuestion(SPONSOR), answer: 'No', how: 'typed', type: sel(SPONSOR).type, source: key, country: 'ca' };
  const fill = (answers) => buildSheet({ job: { ...mkJob({ key, status: 'prepared' }), ...NEW_YORK }, questions: [sel(SPONSOR)], profile: { places: ['Toronto', 'New York'] }, answers }).fields.find((f) => f.label === SPONSOR);
  assert.equal(fill([ca]), undefined, 'the same job, now in New York: its Canada answer does not fill it');
  assert.equal(fill([ca, { ...ca, answer: 'Yes', country: 'us' }]).value, 'Yes', 'the US answer the person gave later wins');
});

test('a search with a place of two countries has no one country: a fact saved with no country fills nothing', () => {
  const fill = (places) => buildSheet({ job: { ...mkJob({ status: 'prepared' }), ...TORONTO }, questions: [sel(SPONSOR)], profile: { places, facts: { requires_sponsorship: 'No' } } }).fields.find((f) => f.label === SPONSOR);
  assert.equal(fill(['Toronto']).value, 'No', 'one country searched: the fact fills its form, as before');
  assert.equal(fill(['Toronto', 'Remote']).value, 'No', 'a place that names no country leaves the one country');
  assert.equal(fill(['Toronto', 'Remote in the US or Canada']), undefined, 'a place that names two countries: no one country');
});

test('a ready sheet whose sponsorship answer no longer holds is built again at the handout, so its old yes sends nothing', () => {
  reset({ places: ['Toronto', 'New York'] });
  const a = prepared(40, 'Hudson Placeholder', NEW_YORK);
  const b = prepared(41, 'Liberty Placeholder', NEW_YORK);
  assert.equal(J('facts', 'answer', asked(J('ask', 'facts'))[0].id, 'No').code, 0);
  const handout = () => { assert.equal(J('batch', 'open').code, 0); const r = J('apply', 'next'); J('batch', 'close'); return r.json; };
  // the person changes the US answer on another job: the approved sheet is built again at once, so no approval shows the old one
  assert.equal(J('approve', a.key).code, 0);
  assert.equal(J('answer', 'add', '--label', SPONSOR, '--value', 'Yes', '--key', b.key).code, 0);
  assert.equal(field(a).value, 'Yes', 'the other ready sheet holds the new answer');
  assert.equal(store.loadState().approvals[a.key], undefined, 'the new answer needs a new yes');
  assert.equal(handout().handout, null, 'the old answer is not sent');
  // a sheet built from an answer saved with no country, as answers were saved before they kept one: asked again for its country
  assert.equal(J('approve', a.key).code, 0);
  const saved = JSON.parse(fs.readFileSync(answersFile(), 'utf8'));
  fs.writeFileSync(answersFile(), JSON.stringify({ entries: saved.entries.map(({ country, ...e }) => e) }));
  const r = handout();
  assert.equal(r.handout, null);
  assert.deepEqual(r.rebuilt.keys.sort(), [a.key, b.key].sort(), 'the handout says which sheets were built again (both held the answer with no country), and why');
  assert.match(r.rebuilt.why, /need a new yes/);
  assert.equal(field(a), undefined);
});

test('fill-only set for a job or its company after its sheet was built: the attestation the sheet ticked waits for the person', () => {
  const CERTIFY = 'I certify the information in this application is true and complete';
  reset({ places: ['Toronto'], applyMode: 'auto_write' });
  const build = (n, company) => {
    const j = mkJob({ key: `https://boards.greenhouse.io/co${n}/jobs/${n}`, status: 'prepared', company, title: 'Backend Engineer', ...TORONTO });
    store.updateState((s) => { s.jobs[j.key] = j; });
    const file = path.join(home, `q${n}.json`);
    fs.writeFileSync(file, JSON.stringify([{ label: 'Email', required: true, type: 'input_text' }, sel(CERTIFY)]));
    assert.equal(J('sheet', 'build', j.key, '--questions', file).code, 0);
    return j;
  };
  const waits = (j) => (store.loadState().jobs[j.key].sheet.unanswered || []).some((u) => u.label === CERTIFY && u.ack === 'attest');
  const a = build(60, 'Initech Placeholder');
  const b = build(61, 'Globex');
  assert.equal(waits(a) || waits(b), false, 'an auto mode covers the attestation');
  assert.equal(J('fillonly', a.key, 'on').code, 0);
  assert.equal(waits(a), true, 'J fillonly on: the job\'s attestation waits');
  assert.equal(J('rules', 'add', '--effect', 'fill_only', '--value', 'Globex', '--words', 'I submit Globex myself').code, 0);
  assert.equal(waits(b), true, 'a fill_only rule for the company: its attestation waits');
  // the fill_only mode has no approval for each job: a switch to it builds every ready sheet again
  const c = build(62, 'Hooli Placeholder');
  assert.equal(waits(c), false);
  assert.equal(J('profile', 'set', JSON.stringify({ applyMode: 'fill_only' })).code, 0);
  assert.equal(waits(c), true, 'the fill_only mode: the attestation the sheet ticked waits');
});

test('a browser stop stays when a changed answer builds the sheet again', () => {
  for (const [n, applyMode] of [[70, 'attended'], [71, 'auto_write']]) {
    reset({ places: ['Toronto', 'New York'], applyMode });
    const a = prepared(n, 'Stopgap Placeholder', NEW_YORK);
    assert.equal(J('answer', 'add', '--label', SPONSOR, '--value', 'No', '--key', a.key).code, 0);
    assert.equal(field(a).value, 'No');
    assert.equal(J('stop', a.key, '--kind', 'login').code, 0);
    // the answer loses its country, as answers were saved before they kept one: the next recheck builds the sheet again, with the field open
    const saved = JSON.parse(fs.readFileSync(answersFile(), 'utf8'));
    fs.writeFileSync(answersFile(), JSON.stringify({ entries: saved.entries.map(({ country, ...e }) => e) }));
    assert.equal(J('profile', 'set', '{}').code, 0);
    assert.equal(field(a), undefined, `${applyMode}: the sheet was built again`);
    const parked = store.loadState().jobs[a.key].parked;
    assert.ok(parked && parked.reasons.includes('login'), `${applyMode}: the sign-in stop stays until the person lifts it`);
    // the person answers again: the sheet passes, the hold for the answer goes and the stop stays
    assert.equal(J('answer', 'add', '--label', SPONSOR, '--value', 'No', '--key', a.key).code, 0);
    assert.equal(field(a).value, 'No');
    assert.deepEqual(store.loadState().jobs[a.key].parked.reasons, ['login'], `${applyMode}: only the stop is left`);
  }
});

test('the report shows the attestation that a yes ticks, so a yes for many sheets at once never covers one the person did not see', () => {
  const CERTIFY = 'I certify the information in this application is true and complete';
  reset({ places: ['Toronto'] });
  const j = mkJob({ key: 'https://boards.greenhouse.io/co80/jobs/80', status: 'prepared', company: 'Initrode Placeholder', title: 'Backend Engineer', ...TORONTO });
  store.updateState((s) => { s.jobs[j.key] = j; });
  const file = path.join(home, 'q80.json');
  fs.writeFileSync(file, JSON.stringify([{ label: 'Email', required: true, type: 'input_text' }, sel(CERTIFY)]));
  assert.equal(J('sheet', 'build', j.key, '--questions', file).code, 0);
  J('sheet', 'check', j.key);
  const line = `attestation, "${CERTIFY}": Yes`;
  assert.ok(J('report').stdout.includes(line), 'the short report');
  assert.ok(J('report', '--all').stdout.includes(line), 'the full report');
});
