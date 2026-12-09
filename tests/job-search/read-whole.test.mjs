import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fakeFetch, mkJob, reader, runJobs, tmpHome } from './helpers/env.mjs';

// No cut when a post is read: the whole post stays on the queue, the review reads all of it, and a batch closes by its count or by the
// size of its text, which packs and never cuts. Only a post longer than one subagent can read is read on its first READ_POST_MAX characters.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const ing = await import(`${S}ingest.mjs`);
const hn = await import(`${S}hn.mjs`);
const info = await import(`${S}postinfo.mjs`);
const work = await import(`${S}work.mjs`);
const dedupe = await import(`${S}dedupe.mjs`);
const { read } = await reader();

const NOW = Date.parse('2026-12-02T10:00:00Z');
const empty = { rules: [], lessons: [] };
const reset = () => store.updateState((s) => { Object.assign(s, store.emptyState()); });
const filler = (n, seed = 'Go services and Kubernetes. ') => seed.repeat(Math.ceil(n / seed.length)).slice(0, n);
const items = () => work.buildWorkList(store.loadState(), empty, NOW, {}).items.filter((i) => i.reason === 'post_review');

test('a 20,000-character HN comment, X post and web result keep every character in body, and text stays the first 1,000', async () => {
  const long = `Acme hires a product manager. ${filler(20000)}END`;
  // an HN comment, through the thread read
  const AL = 'https://hn.algolia.com/api/v1';
  const f = async (url) => {
    const ok = (v) => ({ ok: true, status: 200, json: async () => v });
    if (url.startsWith(`${AL}/search_by_date?`)) return ok({ hits: [{ objectID: '9002', title: 'Ask HN: Who is hiring? (December 2026)', created_at_i: 1 }] });
    if (url.startsWith(`${AL}/search?`)) return ok({ hits: [{ objectID: '77', parent_id: 9002, author: 'poster', created_at_i: 5, comment_text: `<p>${long}</p>` }] });
    return { ok: false, status: 404, json: async () => null };
  };
  const r = await hn.readThread({ fetch: f, words: ['product manager'] });
  assert.equal(r.kept.length, 1);
  assert.equal(r.kept[0].body.length, long.length, 'the comment keeps every character');
  assert.equal(r.kept[0].text, long.slice(0, 1000));
  // an X post, through the reader
  const x = read('event_posts_x', { page: { items: [{ permalink: 'https://x.com/a/status/1', body: long, screenName: 'a', timestamp: 1795567571 }] } }).posts[0];
  assert.equal(x.text.length, long.length);
  // a web result: the reader keeps the snippet, and the queue keeps the whole of it as body
  const web = read('web_search', { results: [{ url: 'https://example.test/careers/pm', title: 'Careers', text: long }] }).results[0];
  assert.equal(web.snippet.length, long.length);
  reset();
  const out = await ing.ingest({ obj: { need: 'web_search', status: 'fulfilled', query: { role: 'pm', place: '', remote: false, since: null }, results: [{ url: 'https://x.com/acme/status/9', title: '', snippet: long, author: 'acme' }] }, state: store.loadState(), profile: {}, overlay: empty, fetch: fakeFetch({}), now: NOW });
  assert.equal(out.posts, 1);
  const post = store.loadState().posts[0];
  assert.equal(post.body.length, long.length);
  assert.equal(post.text.length, 1000);
});

test('a record with a text field reads.json does not know keeps its whole JSON as the post text', () => {
  const words = filler(5000, 'hiring now ');
  const odd = read('event_posts_x', { results: [{ url: 'https://x.com/b/status/2', message: { words } }, { url: 'https://x.com/b/status/3', message: { words: 'short' } }] }).posts[0];
  assert.ok(odd.text.length > 5000);
  assert.ok(odd.text.includes(words), 'the whole record, not 600 characters of it');
});

test('text stays the key of the duplicate check: postHash of a long post is the same as before the change', () => {
  const long = `Acme hires. ${filler(8000)}`;
  const text = long.slice(0, 1000);
  reset();
  store.updateState((s) => { s.postsDone = { 'hn:5': dedupe.sha(text).slice(0, 12) }; });
  assert.equal(ing.postSeen(store.loadState(), { url: 'hn:5', text }), true, 'a hash made from the first 1,000 characters still matches');
  assert.equal(ing.postSeen(store.loadState(), { url: 'hn:5', text: `${text} changed` }), false);
});

test('the batch file gives the whole post, and an email past the 1,000th character reaches emails and passes the lead check', async () => {
  const body = `Acme hires a product manager. ${filler(3000)} Send your resume to hire@acme-late.test`;
  const post = { url: 'hn:88', author: 'poster', source: 'hn', status: 'new', text: body.slice(0, 1000), body };
  const facts = info.postFacts(post);
  assert.equal(facts.text.length, body.length);
  assert.deepEqual(facts.emails, ['hire@acme-late.test']);
  reset();
  store.updateState((s) => { s.posts = [post]; });
  const run = (obj) => ing.ingest({ obj, state: store.loadState(), profile: {}, overlay: empty, fetch: fakeFetch({}), now: NOW });
  const base = { need: 'hn_hiring_posts', status: 'fulfilled', query: { role: 'product manager', place: '', remote: false, since: null }, postings: [], batch: ['hn:88'], outcomes: [{ url: 'hn:88', outcome: 'lead', role: 'Product Manager' }] };
  const bad = await run({ ...base, leads: [{ url: 'hn:88', email: 'someone@elsewhere.test' }] });
  assert.match(bad.held[0], /not word for word in the post/);
  const ok = await run({ ...base, leads: [] });
  assert.deepEqual(ok.held, []);
  assert.equal(store.loadState().leads[0].email, 'hire@acme-late.test', 'the one address in the whole post, found by code');
});

test('100 short posts make one batch; three posts of 150,000 characters make three; a 250,000-character post goes alone; no post is cut', () => {
  const mk = (n, chars) => ({ url: `hn:${n}`, author: 'a', source: 'hn', status: 'new', text: filler(Math.min(chars, 1000)), ...(chars > 1000 ? { body: filler(chars) } : {}) });
  reset();
  store.updateState((s) => { s.posts = Array.from({ length: 100 }, (_, i) => mk(i, 800)); });
  assert.deepEqual(items().map((i) => i.posts.length), [100]);
  store.updateState((s) => { s.posts = Array.from({ length: 101 }, (_, i) => mk(i, 800)); });
  assert.deepEqual(items().map((i) => i.posts.length), [100, 1], 'the count still closes a batch at 100');
  store.updateState((s) => { s.posts = [0, 1, 2].map((i) => mk(i, 150000)); });
  assert.deepEqual(items().map((i) => i.posts.length), [1, 1, 1]);
  store.updateState((s) => { s.posts = [mk(1, 800), mk(2, 250000), mk(3, 800), mk(4, 800)]; });
  const got = items();
  assert.deepEqual(got.map((i) => i.posts.length), [1, 1, 2], 'the long post is alone, the short ones share');
  assert.equal(got[1].posts[0].text.length, 250000, 'the whole post is in the batch');
  assert.equal(new Set(got.flatMap((i) => i.posts.map((p) => p.url))).size, 4, 'no post is left out');
  assert.equal(got[1].key, 'posts:hn:2');
});

test('a post past READ_POST_MAX is read on its first 400,000 characters and says so; the state keeps all of it', () => {
  const huge = filler(450000);
  const post = { url: 'hn:9', author: 'a', source: 'hn', status: 'new', text: huge.slice(0, 1000), body: `${huge} tail@acme.test` };
  const facts = info.postFacts(post);
  assert.equal(info.READ_POST_MAX, 400000);
  assert.equal(facts.text.length, 400000);
  assert.equal(facts.textCutAt, 400000);
  assert.equal(facts.textChars, post.body.length);
  assert.deepEqual(facts.emails, ['tail@acme.test'], 'links and emails come from the whole post');
  assert.equal(info.postTextOf(post).length, post.body.length);
  assert.equal(info.postFacts({ ...post, body: 'short body' }).textCutAt, undefined);
});

test('check groups close at 20 jobs or at READ_BATCH_CHARS, and the small last group is still shared', () => {
  reset();
  const mkj = (i, chars) => mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${i}`, status: 'new', desc: filler(chars), title: `Role ${i}`, company: `Co ${i}` });
  const put = (jobs) => store.updateState((s) => { s.jobs = Object.fromEntries(jobs.map((j) => [j.key, j])); });
  const groupsOf = () => {
    const wl = runJobs(home, ['work', '--check', '200', '--groups']).json;
    return wl.groups.map((g) => JSON.parse(fs.readFileSync(g.path, 'utf8')).length);
  };
  // short jobs: 43 make 20, 20 and 3, and the last is shared with the one before it
  put(Array.from({ length: 43 }, (_, i) => mkj(i, 3000)));
  assert.deepEqual(groupsOf(), [20, 12, 11]);
  // long jobs: three of 150,000 characters never share a group
  put(Array.from({ length: 3 }, (_, i) => mkj(i, 150000)));
  assert.deepEqual(groupsOf(), [1, 1, 1]);
  // 23 jobs of 9,000 characters: 20 and 3, shared as 12 and 11, each half under READ_BATCH_CHARS
  put(Array.from({ length: 23 }, (_, i) => mkj(i, 9000)));
  assert.deepEqual(groupsOf(), [12, 11]);
});

test('packGroups never cuts or drops an item', () => {
  const sizes = [10, 190000, 20000, 260000, 5, 5, 400000, 3];
  const groups = info.packGroups(sizes, (n) => n, 20);
  assert.deepEqual(groups.flat(), sizes);
  assert.deepEqual(groups, [[10, 190000], [20000], [260000], [5, 5], [400000], [3]]);
});
