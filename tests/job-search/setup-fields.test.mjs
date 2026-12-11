import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, noReferrals, runJobs, tmpHome } from './helpers/env.mjs';

// A first run asks only what the resume does not say, and a form never asks again for a fact the person gave: the full name, a contact
// field under a fixed label, a LinkedIn handle on the resume. Where the person can work is saved once, before the writer answers any
// work question, and each job's work question is still answered for its own place.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const sheet = await import(`${S}sheet.mjs`);
const store = await import(`${S}store.mjs`);
const prep = await import(`${S}prepare.mjs`);
const personal = await import(`${S}personal.mjs`);
const qs = await import(`${S}questions.mjs`);
const J = (...a) => runJobs(home, a);
const dir = () => path.join(process.env.TENJIN_SKILLS_DIR, 'job-search');
const text = (label, extra = {}) => ({ label, required: true, type: 'input_text', ...extra });
const FACTS = { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.test', phone: '+1 555 0100', linkedin: 'https://www.linkedin.com/in/ada-example', github: 'https://github.com/ada-example', website: 'https://ada.example.test', location: 'Toronto, ON, Canada' };
const preparing = (over = {}) => mkJob({ status: 'shortlisted', fieldMap: {}, ...over });
const filled = (sh) => Object.fromEntries(sh.fields.map((f) => [f.label, [f.value, f.tag]]));

test('a form\'s full name is the first and last name the person gave; a saved full name wins; a first name alone fills nothing', () => {
  const qs1 = [text('Your name')];
  const job = mkJob({ status: 'prepared', fieldMap: { 'your name': { source: 'full_name' } } });
  assert.deepEqual(filled(sheet.buildSheet({ job, questions: qs1, profile: { facts: FACTS } }))['Your name'], ['Ada Lovelace', 'fact']);
  assert.deepEqual(filled(sheet.buildSheet({ job, questions: qs1, profile: { facts: { ...FACTS, full_name: 'Augusta Ada King' } } }))['Your name'], ['Augusta Ada King', 'fact']);
  const half = sheet.buildSheet({ job, questions: qs1, profile: { facts: { first_name: 'Ada' } } });
  assert.deepEqual(half.unanswered.map((u) => [u.label, u.factKey]), [['Your name', 'full_name']]);
});

test('the fixed labels fill their fact before the writer maps anything; a near label, a field with options or a missing fact goes on as before', () => {
  const want = {
    Name: 'Ada Lovelace', 'Full Legal Name': 'Ada Lovelace', 'Legal first name': 'Ada', 'Given name': 'Ada', Surname: 'Lovelace', 'Family name': 'Lovelace',
    'E-mail': 'ada@example.test', 'Email Address': 'ada@example.test', 'Mobile Phone': '+1 555 0100', 'Phone number': '+1 555 0100',
    'LinkedIn Profile URL': FACTS.linkedin, 'GitHub URL': FACTS.github, 'Personal website': FACTS.website,
    'Current location': FACTS.location, 'Where are you currently located?': FACTS.location,
  };
  const sh = sheet.buildSheet({ job: preparing(), questions: Object.keys(want).map((l) => text(l)), profile: { facts: FACTS } });
  assert.deepEqual(sh.unmapped, [], 'nothing waits for the writer');
  assert.deepEqual(Object.fromEntries(sh.fields.map((f) => [f.label, f.value])), want);
  assert.ok(sh.fields.every((f) => f.tag === 'fact'));
  // whole labels only: a field about someone else, or two things in one field, is the writer's; so is a list of options
  const traps = [text('Referrer\'s email'), text('LinkedIn or Homepage'), text('Phone Number/WhatsApp Number'), { label: 'Location', required: true, type: 'multi_value_single_select', options: ['Toronto, ON, Canada', 'Berlin'] }];
  const t = sheet.buildSheet({ job: preparing(), questions: traps, profile: { facts: FACTS } });
  assert.deepEqual([t.fields, t.unmapped], [[], traps.map((q) => q.label)]);
  // no fact on file: the field waits for the writer while the job is prepared, and the writer's map decides after that, as before
  const noGithub = { facts: { ...FACTS, github: undefined } };
  assert.deepEqual(sheet.buildSheet({ job: preparing(), questions: [text('GitHub')], profile: noGithub }).unmapped, ['GitHub']);
  const mapped = sheet.buildSheet({ job: mkJob({ status: 'prepared', fieldMap: { github: { source: 'github' } } }), questions: [text('GitHub')], profile: noGithub });
  assert.deepEqual(mapped.unanswered.map((u) => u.factKey), ['github']);
  // the fixed label comes before the writer's map, and Greenhouse's own field name before both
  const order = sheet.buildSheet({ job: mkJob({ status: 'prepared', fieldMap: { name: { source: 'none' }, email: { source: 'none' } } }), questions: [text('Name'), { ...text('Email'), ghField: 'email' }], profile: { facts: FACTS } });
  assert.deepEqual(filled(order), { Name: ['Ada Lovelace', 'fact'], Email: ['ada@example.test', 'fact'] });
});

test('a resume line "LinkedIn: <handle>" gives the LinkedIn link; nothing else that looks like it does', () => {
  const li = (resumeText) => personal.resumeFacts({ resumeText }).linkedin;
  assert.equal(li('ada@example.test | (647) 555-0100 | ada.example.test | LinkedIn: ada-example | GitHub: ada-example'), 'https://www.linkedin.com/in/ada-example');
  assert.equal(li('Ada Lovelace\nLinkedIn: ada-example\n'), 'https://www.linkedin.com/in/ada-example');
  assert.equal(li('LinkedIn: https://www.linkedin.com/in/ada-example'), 'https://www.linkedin.com/in/ada-example', 'a link stays a link');
  assert.equal(li('LinkedIn or Homepage: ada-example'), undefined);
  assert.equal(li('Led the LinkedIn: integration work for the team'), undefined, 'a handle stands alone between separators');
  assert.equal(li('LinkedIn: ada-example\nlinkedin.com/in/someone-else'), undefined, 'two different handles: the person is asked');
  // the sheet takes it as it takes a link, and a saved fact still wins
  const sh = sheet.buildSheet({ job: preparing(), questions: [text('LinkedIn')], profile: { resumeText: 'LinkedIn: ada-example', facts: {} } });
  assert.equal(sh.fields[0].value, 'https://www.linkedin.com/in/ada-example');
});

test('the plan shows remote as the person said it: in person or hybrid only, remote too, or no line when nobody said', () => {
  const plan = (search, extra = {}) => qs.planFacts({ search: { role: 'ML engineer', ...search }, places: ['San Francisco Bay Area', 'Toronto'], ...extra });
  const work = (lines) => lines.filter((l) => /^Work:/.test(l));
  const inPerson = work(plan({ remote: false }));
  const remote = work(plan({ remote: true }));
  assert.equal(inPerson.length, 1);
  assert.match(inPerson[0], /in person or hybrid/i);
  assert.doesNotMatch(inPerson[0], /remote/i, 'false is not shown as remote');
  assert.match(remote[0], /remote/i);
  assert.deepEqual(work(plan({})), [], 'not said: no line');
  assert.deepEqual(work(plan({}, { remote: false })), inPerson, 'the profile\'s own remote counts too');
  // the plan question carries the line, and so does the saved plan shown at a later start
  assert.ok(qs.planQuestion({ profile: { search: { role: 'ML engineer', remote: false } } }).questions[0].question.includes(inPerson[0]));
  assert.ok(qs.savedPlanFacts({ search: { role: 'ML engineer', remote: false } }).includes(inPerson[0]));
});

// ---- where the person can work: saved once, then the writer answers each job for its own place -------------------------------------
const SPONSOR = 'Will you now or in the future require visa sponsorship?';
const sel = (label) => ({ label, required: true, type: 'multi_value_single_select', options: ['Yes', 'No'] });
const reset = (facts = {}) => {
  fs.rmSync(path.join(dir(), 'answers.json'), { force: true });
  fs.rmSync(path.join(dir(), 'profile.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
  noReferrals();
  J('profile', 'set', JSON.stringify({ eeoText: 'Decline every voluntary demographic question (test placeholder).', applyMode: 'attended', facts: { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.test', ...facts } }));
};
const profileNow = () => JSON.parse(fs.readFileSync(path.join(dir(), 'profile.json'), 'utf8'));
async function shortlisted(n, company, place, questions = [text('Email'), sel(SPONSOR)]) {
  const j = mkJob({ key: `https://boards.greenhouse.io/co${n}/jobs/${n}`, status: 'shortlisted', company, title: 'ML Engineer', questions, fieldMap: {}, ...place });
  store.updateState((s) => { s.jobs[j.key] = j; });
  await prep.prepareInCode({ fetch: null, profile: profileNow() });
  return j;
}
// The writer's work, as the round prompt hands it over: each job with the fields it maps and its own place.
const roundData = (r) => JSON.parse(r.prompt.match(/<data>\n([\s\S]*?)\n<\/data>\s*\n\nReturn only JSON/)[1]).answers;
const writeResult = (name, body) => { const f = path.join(home, name); fs.writeFileSync(f, JSON.stringify(body)); return J('write-result', '--round', '--result', f); };
const jobNow = (j) => store.loadState().jobs[j.key];
const sponsorField = (j) => (jobNow(j).sheet.fields || []).find((f) => f.label === SPONSOR);
const TORONTO = { city: 'Toronto', region: 'ON', country: 'CA' };
const NEW_YORK = { city: 'New York', region: 'NY', country: 'US' };

test('the writer waits for where the person can work: a sheet it still has to map holds until work_status is saved; other writing goes on', async () => {
  reset();
  const unmapped = await shortlisted(1, 'Maple Placeholder', TORONTO);
  assert.deepEqual(jobNow(unmapped).sheet.unmapped, [SPONSOR], 'the sponsorship field waits for the writer; the email is a fixed label');
  const held = J('write-prompt', '--round').json;
  assert.equal(held.nothing, true, 'no writer call carries the sheet');
  assert.equal(held.workHeld, 1);
  assert.match(held.next, /J fact set work_status/);
  // a sheet already mapped, with only free text to write, does not wait
  const why = text('Why this team?', { type: 'textarea' });
  const mapped = mkJob({ key: 'https://boards.greenhouse.io/co2/jobs/2', status: 'shortlisted', company: 'Hudson Placeholder', questions: [why], fieldMap: { 'why this team': { source: 'none' } }, mappedAt: '2026-12-01T00:00:00Z', ...NEW_YORK });
  store.updateState((s) => { s.jobs[mapped.key] = mapped; });
  await prep.prepareInCode({ fetch: null, profile: profileNow() });
  const part = J('write-prompt', '--round').json;
  assert.equal(part.writer, 'opus');
  assert.deepEqual(roundData(part).map((x) => x.job), [mapped.key]);
  assert.equal(part.workHeld, 1);
  // the person's words, saved once: every sheet goes to the writer
  assert.equal(J('fact', 'set', 'work_status', 'Canadian citizen, I need TN to work in the US').code, 0);
  const all = J('write-prompt', '--round').json;
  assert.deepEqual(roundData(all).map((x) => x.job).sort(), [unmapped.key, mapped.key].sort());
  assert.equal(all.workHeld, undefined);
});

test('a Toronto job and a US job each get their own work question in the writer\'s prompt, with their own place', async () => {
  reset({ work_status: 'Canadian citizen, I need TN to work in the US' });
  const ca = await shortlisted(11, 'Maple Placeholder', TORONTO);
  const us = await shortlisted(12, 'Hudson Placeholder', NEW_YORK);
  const r = J('write-prompt', '--round').json;
  assert.match(r.prompt, /Canadian citizen, I need TN to work in the US/, 'the writer reads the person\'s words');
  const data = roundData(r);
  const of = (j) => data.find((x) => x.job === j.key);
  assert.deepEqual([of(ca).place, of(us).place], ['Toronto, ON, CA', 'New York, NY, US']);
  for (const j of [ca, us]) assert.deepEqual(of(j).map.map((m) => m.field), [SPONSOR], 'each job asks its own question');
});

test('a work_status saved later sends the work answers the writer left null back to it; an answer the person gave for a job stays', async () => {
  reset({ work_status: 'Canadian citizen' });
  const ca = await shortlisted(21, 'Maple Placeholder', TORONTO);
  const us = await shortlisted(22, 'Hudson Placeholder', NEW_YORK);
  const us2 = await shortlisted(23, 'Gotham Placeholder', NEW_YORK, [text('Email'), sel(SPONSOR), sel('Shirt size')]); // a second question keeps it open
  J('write-prompt', '--round');
  const map = { [SPONSOR]: 'work' };
  const out = writeResult('first.json', { map: { [ca.key]: map, [us.key]: map, [us2.key]: { ...map, 'Shirt size': 'none' } }, answers: { [ca.key]: { [SPONSOR]: 'No' }, [us.key]: { [SPONSOR]: null }, [us2.key]: { [SPONSOR]: null } } });
  assert.equal(out.code, 0, out.stdout);
  assert.equal(sponsorField(ca).value, 'No');
  assert.equal(sponsorField(us), undefined, 'the words did not settle it for a US job');
  // the person answers one US job themselves
  const asked = J('ask', 'facts').json;
  const id = asked.calls.flatMap((c) => c.ids).find((x) => x.endsWith(`@${us2.key}`));
  assert.equal(J('facts', 'answer', id, 'Yes').code, 0);
  // then says where they can work: the other US job goes back to the writer, and nobody is asked for it meanwhile
  const set = J('fact', 'set', 'work_status', 'Canadian citizen, I need TN to work in the US').json;
  assert.equal(set.reopened, 1);
  assert.deepEqual([jobNow(us).status, jobNow(us).needsWriting, jobNow(us).sheet.unmapped], ['shortlisted', true, [SPONSOR]]);
  assert.equal(jobNow(us).awaitingApproval, false);
  assert.deepEqual([sponsorField(ca).value, sponsorField(us2).value], ['No', 'Yes'], 'answered jobs stay as they are');
  assert.ok(!J('ask', 'facts').json.calls.flatMap((c) => c.ids).some((x) => x.includes(us.key)), 'the reopened question is the writer\'s, not the person\'s');
  const r = J('write-prompt', '--round').json;
  assert.deepEqual(roundData(r).map((x) => [x.job, x.place]), [[us.key, 'New York, NY, US']]);
  assert.equal(writeResult('second.json', { map: { [us.key]: map }, answers: { [us.key]: { [SPONSOR]: 'Yes' } } }).code, 0);
  assert.deepEqual([sponsorField(us).value, sponsorField(us).tag], ['Yes', 'new_writing']);
  // the same words again reopen nothing
  assert.equal(J('fact', 'set', 'work_status', 'Canadian citizen, I need TN to work in the US').json.reopened, undefined);
});
