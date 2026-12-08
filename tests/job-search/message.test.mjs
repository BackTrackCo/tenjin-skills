import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const msg = await import('../../skills/job-search/scripts/lib/message.mjs');
const writing = await import('../../skills/job-search/scripts/lib/writing.mjs');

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
