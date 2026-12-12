import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeFetch, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const msg = await import('../../skills/job-search/scripts/lib/message.mjs');
const writing = await import('../../skills/job-search/scripts/lib/writing.mjs');
const ing = await import('../../skills/job-search/scripts/lib/ingest.mjs');

const profile = { facts: { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com' } };
const email = (body, name = 'Ada') => `${body}\n\nBest,\n${name}`;
const check = (text, record, channel = 'email') => msg.checkMessage(text, { channel, profile, record: msg.recordOf(record) });
const reset = () => store.updateState((s) => { Object.assign(s, store.emptyState()); });

test('checkMessage: a greeting names only a person whose name is in the record', () => {
  const rec = { text: 'Acme is hiring a product manager. Reach out to Jane Roe at jane@acme.test.', handles: ['hn_user42'] };
  assert.deepEqual(check(email('Hi Jane,\n\nI fit the role.'), rec), []);
  assert.deepEqual(check(email('Hi,\n\nI fit the role.'), rec), []);
  assert.deepEqual(check(email('Hi Acme team,\n\nI fit the role.'), rec), []);
  assert.match(check(email('Hi Maria,\n\nI fit the role.'), rec).join(), /"maria" is not in the record/);
  assert.match(check(email('Hi hn_user42,\n\nI fit the role.'), rec).join(), /handle/);
  assert.match(check(email('Hi @jane,\n\nI fit the role.'), rec).join(), /handle/);
  const userOnly = { text: 'We are hiring.', handles: ['dang'] };
  assert.match(check(email('Hi dang,\n\nI fit the role.'), userOnly).join(), /handle/);
});

test('checkMessage: a contact from a people search is greeted by name, a contact made from a post is not', () => {
  assert.deepEqual(check(email('Hello Grace,\n\nA note.'), { name: 'Grace Hopper' }), []);
  assert.match(check(email('Hello Hopper2,\n\nA note.'), { name: 'Grace Hopper' }).join(), /handle/);
  assert.match(check(email('Hi dang,\n\nA note.'), { name: '', handles: ['dang'] }).join(), /handle/);
});

test('checkMessage: an email ends with the first name, a DM needs no sign-off, and the draft checks still apply', () => {
  assert.match(check('Hi,\n\nI fit the role.', {}).join(), /ends with the first name/);
  assert.match(check(email('Hi,\n\nA note.', 'Ada Lovelace'), {}).join(), /^$/);
  assert.deepEqual(check('Hi, I build compilers.', {}, 'x'), []);
  assert.match(check(email('Hi,\n\nSee https://example.com'), {}).join(), /link/);
  assert.match(check(email('Hi,\n\nMail me at bob@other.test'), {}).join(), /email not in the profile/);
  assert.match(check(email('Hi,\n\n[insert company]'), {}).join(), /placeholder/);
  // with no first name known, nothing can be required of the sign-off
  assert.deepEqual(msg.checkMessage('Hi,\n\nA note.', { channel: 'email', profile: { facts: {} }, record: msg.recordOf() }), []);
});

test('the intro op refuses a draft that breaks the check, and takes one that passes', () => {
  reset();
  const j = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/5' });
  store.updateState((s) => { s.jobs[j.key] = j; });
  store.applyOps([{ op: 'contact', key: j.key, name: 'Grace Hopper', sourceUrl: 'https://a.test/g', how: 'g@a.test', cares: 'y', channel: 'email' }, { op: 'contact', key: j.key, name: 'dang', sourceUrl: 'https://a.test/d', how: 'd@a.test', cares: 'y', channel: 'email' }]);
  store.updateState((s) => { s.contacts[j.key][1].fromPost = true; });
  const op = (name, text, extra = {}) => ({ op: 'intro', key: j.key, name, subject: 's', text, facts: profile.facts, ...extra });
  assert.throws(() => store.applyOps([op('Grace Hopper', 'Hi Maria,\n\nA note.\n\nAda')]), /not in the record/);
  assert.throws(() => store.applyOps([op('Grace Hopper', 'Hi Grace,\n\nA note.')]), /ends with the first name/);
  assert.throws(() => store.applyOps([op('dang', 'Hi dang,\n\nA note.\n\nAda')]), /handle/);
  store.applyOps([op('Grace Hopper', 'Hi Grace,\n\nA note.\n\nAda'), op('dang', 'Hi,\n\nA note.\n\nAda')]);
  assert.ok(store.loadState().contacts[j.key].every((c) => c.intro));
});

const lead = (over = {}) => ({ url: 'hn:900', key: 'hn:900', source: 'hn', channel: 'email', author: 'pm_poster', handle: null, email: 'jobs@acme.test', emailFromPost: true, employer: 'Acme', role: 'Product Manager', place: '', excerpt: 'Acme hiring a product manager.', status: 'new', intro: null, joinedJob: null, ...over });
const save = (url, text) => {
  const f = path.join(home, 'lead-result.json');
  fs.writeFileSync(f, JSON.stringify({ [url]: { subject: 'Product Manager', text } }));
  return runJobs(home, ['leads', 'save', '--result', f]);
};

test('saving a lead intro runs the same check, and a greeting name found past the 280th character passes', () => {
  reset();
  runJobs(home, ['profile', 'set', JSON.stringify({ facts: profile.facts, resumeText: 'Ada builds compilers.' })]);
  const post = `${'Acme is hiring a product manager. '.repeat(12)}Questions go to Jane Roe. Email jobs@acme.test.`;
  assert.ok(post.indexOf('Jane') > 280);
  store.updateState((s) => { s.leads = [lead({ postText: post, excerpt: post.slice(0, 280) })]; });
  assert.notEqual(save('hn:900', 'Hi Maria,\n\nA note.\n\nAda').code, 0, 'a name that is not in the post');
  assert.notEqual(save('hn:900', 'Hi pm_poster,\n\nA note.\n\nAda').code, 0, 'the username');
  assert.notEqual(save('hn:900', 'Hi,\n\nA note, no name at the end.').code, 0, 'no first name at the end');
  assert.equal(save('hn:900', 'Hi Jane,\n\nA note.\n\nAda').json.saved, 1);
  const l = store.loadState().leads[0];
  assert.match(l.intro.text, /^Hi Jane/);
  assert.equal('postText' in l, false, 'the whole post is dropped once the intro is saved');
});

test('the writer prompts of messages carry the fixed greeting and sign-off rule', () => {
  const rule = writing.MESSAGE_RULE;
  assert.match(rule, /A username or a handle is not a name/);
  const j = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/6' });
  const c = [{ name: 'Bo', channel: 'x', title: 't' }];
  const base = { profile: { ...profile, resumeText: 'r' }, rulesText: '' };
  assert.ok(writing.buildIntroRequest({ job: j, contacts: c, ...base }).prompt.includes(rule));
  assert.ok(writing.buildContactMessageRequest({ jobs: [j], contacts: c, ...base }).prompt.includes(rule));
  assert.ok(writing.buildLeadIntroRequest({ leads: [lead()], ...base }).prompt.includes(rule));
  assert.ok(writing.buildRoundRequest({ leads: [lead()], ...base }).prompt.includes(rule));
});

const NOW = Date.parse('2026-12-01T10:00:00Z');
const hnPost = (over = {}) => ({ url: 'hn:555', author: 'pm_poster', postedAt: null, text: 'Acme (Berlin) | Product Manager | email jobs@acme.test', status: 'new', source: 'hn', ...over });
const ingestPosts = (posts, outcomes) => {
  reset();
  store.updateState((s) => { s.posts = posts; });
  return ing.ingest({ obj: { need: 'hn_hiring_posts', query: { role: 'product manager', place: 'Berlin', remote: false, since: null }, status: 'fulfilled', batch: posts.map((p) => p.url), postings: [], outcomes, leads: [] }, state: store.loadState(), profile: { places: ['Berlin'], includeOld: true }, overlay: { rules: [], lessons: [] }, fetch: fakeFetch({}), now: NOW });
};

test('a lead keeps the whole post for the writer and the first 280 characters for the duplicate check', async () => {
  const body = `Acme (Berlin) | Product Manager | email jobs@acme.test\n${'We build tools for teams. '.repeat(40)}Ask for Jane Roe.`;
  const post = hnPost({ text: body.slice(0, 1000), body });
  await ingestPosts([post], [{ url: post.url, outcome: 'lead', role: 'Product Manager', employer: 'Acme' }]);
  const l = store.loadState().leads[0];
  assert.equal(l.postText, body, 'the whole post, from body');
  assert.equal(l.excerpt, post.text.slice(0, 280));
  // a short post has no body: postText is its text
  const short = hnPost({ url: 'hn:556' });
  await ingestPosts([short], [{ url: short.url, outcome: 'lead', role: 'PM', employer: 'Acme' }]);
  assert.equal(store.loadState().leads[0].postText, short.text);
});

test('the writer data carries the whole post and the username, an older lead still gets its excerpt, and a contact from a post is marked', async () => {
  const body = `${'x'.repeat(5990)} Jane`;
  const ld = { url: 'hn:557', channel: 'email', author: 'pm_poster', employer: 'Acme', role: 'PM', excerpt: 'short start', postText: body };
  const base = { profile: { ...profile, resumeText: 'r' }, rulesText: '' };
  const data = (req) => JSON.parse(req.prompt.split('<data>\n')[1].split('\n</data>')[0]);
  const one = data(writing.buildLeadIntroRequest({ leads: [ld], ...base }));
  assert.equal(one[0].post, body);
  assert.equal(one[0].username, 'pm_poster');
  assert.equal('author' in one[0], false);
  assert.equal(data(writing.buildRoundRequest({ leads: [ld], ...base })).leads[0].post, body);
  const old = { ...ld }; delete old.postText;
  assert.equal(data(writing.buildLeadIntroRequest({ leads: [old], ...base }))[0].post, 'short start');
  // a post author who becomes a contact is marked fromPost, and the writer sees the mark
  const j = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/9', title: 'Product Manager' });
  reset();
  store.updateState((s) => { s.jobs[j.key] = { ...j, company: 'Acme', title: 'Product Manager' }; s.leads = [lead({ role: 'Product Manager', employer: 'Acme', intro: { channel: 'email', subject: 's', text: 'Hi', writtenAt: 'x' } })]; ing.joinLeads(s); });
  assert.equal(store.loadState().contacts[j.key][0].fromPost, true, 'a lead that joins a job becomes a contact marked fromPost');
  const c = [{ name: 'pm_poster', channel: 'email', fromPost: true }];
  assert.equal(data(writing.buildIntroRequest({ job: j, contacts: c, ...base })).contacts[0].fromPost, true);
});

test('compactState drops the whole post from a lead that is no longer new', () => {
  const s = store.emptyState();
  s.leads = [lead({ postText: 'whole', status: 'new' }), lead({ url: 'hn:2', key: 'hn:2', postText: 'whole', status: 'done' })];
  store.compactState(s);
  assert.equal(s.leads[0].postText, 'whole');
  assert.equal('postText' in s.leads[1], false);
});

test('a two-word first name signs the email as it is, and a missing name is still refused', () => {
  const profile = (first) => ({ facts: { first_name: first } });
  const body = 'Hi Theo,\n\nI rebuilt the flow.\n\n';
  for (const first of ['Mary Jane', 'Juan Carlos']) {
    assert.deepEqual(msg.checkMessage(`${body}${first}`, { channel: 'email', profile: profile(first), record: msg.recordOf({ name: 'Theo Marsh' }) }), [], first);
    assert.ok(msg.checkMessage(`${body}${first.split(' ')[0]}`, { channel: 'email', profile: profile(first), record: msg.recordOf({ name: 'Theo Marsh' }) }).length, `${first}: one word of two is not the name`);
  }
  assert.ok(msg.checkMessage(`${body}Thanks`, { channel: 'email', profile: profile('Mary Jane'), record: msg.recordOf({ name: 'Theo Marsh' }) }).length);
});

test('greeting checks: Dear Hiring Manager passes, a year range is no phone number, and a team greeting checks the names before and', () => {
  const profile = { facts: { first_name: 'Ada' } };
  const check = (text, record) => msg.checkMessage(text, { channel: 'email', profile, record: record || msg.recordOf({ name: 'Theo Marsh' }) });
  assert.deepEqual(check('Dear Hiring Manager,\n\nI rebuilt the flow.\n\nAda'), []);
  assert.deepEqual(check('Hi Theo,\n\nAt Acme (2018-2022) I rebuilt the flow.\n\nAda'), []);
  assert.ok(check('Hi Theo,\n\nCall me on 415 555 0100.\n\nAda').some((p) => /phone/.test(p)), 'nine or more digits is a phone number');
  assert.deepEqual(check('Hi Maria and the Acme team,\n\nI rebuilt the flow.\n\nAda', msg.recordOf({ text: 'Maria runs product at Acme' })), []);
  assert.ok(check('Hi Maria and the Acme team,\n\nI rebuilt the flow.\n\nAda').some((p) => /"maria"/.test(p)), 'a name before and must be in the record');
  assert.ok(check('Hi Maria & the Acme team,\n\nI rebuilt the flow.\n\nAda').some((p) => /"maria"/.test(p)), 'a name before & must be in the record');
  assert.deepEqual(check('Hi Maria & the Acme team,\n\nI rebuilt the flow.\n\nAda', msg.recordOf({ text: 'Maria runs product at Acme' })), []);
  assert.deepEqual(check('Hi Acme team,\n\nI rebuilt the flow.\n\nAda'), []);
});
