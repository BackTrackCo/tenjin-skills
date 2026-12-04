import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeFetch, tmpHome } from './helpers/env.mjs';

// A job made from a post carries the post's own text, and a person who offers their own services is no job offer.
tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const ing = await import(`${S}ingest.mjs`);
const info = await import(`${S}postinfo.mjs`);

const NOW = Date.parse('2026-12-01T10:00:00Z');
const empty = { rules: [], lessons: [] };
const profile = { places: ['Toronto'], includeOld: true, hn: false, yc: false, search: { role: 'backend engineer', place: 'Toronto' } };
const reset = () => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search'), { recursive: true, force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
};
const file = (url, postings, outcomes) => ({ need: 'hn_hiring_posts', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, batch: outcomes.map((o) => o.url), outcomes, postings });
const posting = (url, over = {}) => ({ title: 'Backend Engineer', employer: 'Acme', city: 'Toronto', region: '', country: 'CA', employmentType: '', remote: false, postedAt: null, salary: null, applyLinks: [{ url, publisher: 'X' }], description: 'A short line from the model.', sourceUrl: url, ...over });
const run = (obj) => ing.ingest({ obj, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });

test('a job that the post review makes from a post carries the post\'s own text, the start and the end, with no model copy', async () => {
  reset();
  const long = `We are hiring a senior backend engineer. ${'Go services and Kubernetes. '.repeat(120)}Pay 180k to 220k, Toronto or remote Canada.`;
  const url = 'https://x.com/acme/status/1';
  const out = await run({ need: 'web_search', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, results: [{ url, title: '', snippet: long, author: 'acme' }] });
  assert.equal(out.posts, 1);
  const post = store.loadState().posts[0];
  assert.equal(post.text.length, 1000, 'the post review reads the first 1,000 characters');
  assert.ok(post.body.length > 3000 && post.body.length <= 6000, `the whole text stays on the post: ${post.body.length}`);
  await run(file(url, [posting(url)], [{ url, outcome: 'job' }]));
  const job = Object.values(store.loadState().jobs).find((j) => j.company === 'Acme');
  assert.ok(job.desc.length > 1900 && job.desc.length <= 2010, `${job.desc.length}`);
  assert.match(job.desc, /^We are hiring a senior backend engineer/);
  assert.match(job.desc, / \.\.\. /, 'a gap between the start and the end');
  assert.match(job.desc, /Pay 180k to 220k, Toronto or remote Canada\.$/, 'the end, where the pay and the place terms are');
  assert.doesNotMatch(job.desc, /A short line from the model/);
});

test('a posting gets the text of its own post only when that post has the outcome job', async () => {
  reset();
  const body = (n) => `Post ${n}. ${'Go and Kubernetes services. '.repeat(100)}`;
  store.updateState((s) => { s.posts = [{ url: 'https://x.com/a/status/1', source: 'x', status: 'new', text: 'Post 1.', body: body(1) }, { url: 'https://x.com/b/status/2', source: 'x', status: 'new', text: 'Post 2.', body: body(2) }]; });
  const one = 'https://x.com/a/status/1';
  const two = 'https://x.com/b/status/2';
  // the outcome is for post 1, but the second posting names post 2
  await run({ ...file(one, [posting(one), posting(one, { title: 'Platform Engineer', sourceUrl: two, applyLinks: [{ url: 'https://example-jobs.test/other', publisher: 'X' }] })], [{ url: one, outcome: 'job' }]) });
  const jobs = Object.values(store.loadState().jobs);
  const mine = jobs.find((j) => j.sourceUrl === one);
  const other = jobs.find((j) => j.sourceUrl === two);
  assert.ok(mine && /^Post 1\./.test(mine.desc), 'the outcome post gives its text');
  assert.ok(other && other.desc === 'A short line from the model.', 'a posting that names a post with no job outcome gets none');
});

test('a post where a person offers their own services is removed before the post review; a client post is kept', async () => {
  for (const t of ['[FOR HIRE] Freelance 3D Design Generalist Hey! I am a 3D generalist', 'Hire a Golang Developer: Senior Go Engineer. I write Go for the parts of a system', '@jayesh Hi Jayesh, freelance product designer here, 15+ yrs UX/UI', 'I am a freelance software developer and I open my DMs', 'Hi everyone! I am currently looking for new opportunities as a Visual Designer', 'Available for new projects. My portfolio: example.test']) assert.equal(info.isOwnServices(t), true, t);
  for (const t of ['We are hiring a freelance product designer for 3 months', 'Looking for a freelance Go developer, contract, remote. DM me', 'Our client needs a contractor. [For hire] was in the last post of this thread, and we are hiring', 'Senior backend engineer, contract role, apply at https://jobs.example.test/1']) assert.equal(info.isOwnServices(t), false, t);
  reset();
  const out = await run({ need: 'web_search', status: 'fulfilled', query: { role: 'x', place: '', remote: true, since: null }, results: [
    { url: 'https://x.com/jane/status/1', title: '', snippet: 'I\'m a freelance product designer. My portfolio and rates.', author: 'jane' },
    { url: 'https://x.com/acme/status/2', title: '', snippet: 'We are hiring a contract product designer for a fintech app.', author: 'acme' },
  ] });
  assert.equal(out.posts, 1, 'only the client post is queued');
  assert.equal(store.loadState().posts[0].url, 'https://x.com/acme/status/2');
});
