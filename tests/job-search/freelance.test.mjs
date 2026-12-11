import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeFetch, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const graph = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'graph.json'), 'utf8'));
const store = await import(`${S}store.mjs`);
const qs = await import(`${S}questions.mjs`);
const platforms = await import(`${S}platforms.mjs`);
const hn = await import(`${S}hn.mjs`);
const ws = await import(`${S}websearch.mjs`);
const rowsSup = await import(`${S}suppliers/rows.mjs`);
const ingest = await import(`${S}ingest.mjs`);
const apply = await import(`${S}apply.mjs`);
const report = await import(`${S}report.mjs`);
const work = await import(`${S}work.mjs`);

const NOW = Date.parse('2026-11-28T12:00:00Z');
const J = (...a) => runJobs(home, a);
const dir = () => path.join(process.env.TENJIN_SKILLS_DIR, 'job-search');
const reset = () => {
  fs.rmSync(path.join(dir(), 'profile.json'), { force: true });
  fs.rmSync(path.join(dir(), 'rules.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
};

// The post reviewer hands in a reviewed batch: every post no_fit, with or without a freelance offer.
const reviewPosts = (urls, freelanceOffer) => ingest.ingest({ obj: { need: 'hn_hiring_posts', status: 'fulfilled', query: { role: 'e', place: '', remote: false, since: null }, postings: [], batch: urls, outcomes: urls.map((url) => ({ url, outcome: 'no_fit' })), ...(freelanceOffer === undefined ? {} : { freelanceOffer }) }, state: store.loadState(), profile: {}, overlay: { rules: [] }, fetch: fakeFetch({}), now: NOW });

test('optional freelance track: J ask freelance, J freelance set, and J start record prompt once when unset', async () => {
  reset();
  const ask = J('ask', 'freelance');
  assert.equal(ask.code, 0);
  assert.deepEqual(qs.validateAsk(ask.json), []);
  assert.equal(ask.json.questions.length, 1);
  assert.equal(ask.json.questions[0].header, 'Freelance');
  assert.equal(ask.json.questions[0].options[0].label, 'Regular roles only (Recommended)');
  assert.equal(ask.json.questions[0].options.length, 3);

  J('resume', 'set', '--text', 'Senior Full-Stack Engineer in New York');
  J('profile', 'set', JSON.stringify({ search: { role: 'software engineer', place: 'New York', remote: true } }));

  const rec = J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer');
  assert.equal(rec.code, 0);
  assert.equal(rec.json.askFreelance, undefined, 'not asked at setup');
  assert.equal(J('keep', '--none').code, 0, 'the first-run pick is answered: the later questions may come');
  // it comes after a post review reports an offer, and stays until the person answers
  const post = { url: 'https://news.ycombinator.com/item?id=1', status: 'new', source: 'hn', text: 'Hiring a contract backend engineer' };
  store.updateState((s) => { s.posts = [post]; });
  const w = J('work', '--unattended').json;
  assert.equal(w.askFreelance, undefined, 'not asked before the review');
  assert.match(JSON.parse(fs.readFileSync(w.items.find((i) => i.reason === 'post_review').file, 'utf8')).freelanceCheck, /"freelanceOffer": true/, 'the post reviewer is asked to report an offer');
  await reviewPosts([post.url], true);
  const asks = J('work', '--unattended').json;
  assert.equal(asks.askFreelance.question, 'J ask freelance', 'asked after the review reports an offer');
  assert.equal(Object.keys(asks)[0], 'askFreelance', 'the question comes first, before a long list');

  assert.equal(J('freelance', 'set', 'bogus').code, 2);
  assert.equal(J('profile', 'set', JSON.stringify({ freelance: 'bogus' })).code, 2);

  const setAlso = J('freelance', 'set', 'also');
  assert.equal(setAlso.code, 0);
  assert.equal(setAlso.json.freelance, 'also');
  assert.equal(J('freelance').json.freelance, 'also');

  // Once set (or passed via --freelance), start record does not ask again
  const rec2 = J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer');
  assert.equal(rec2.json.askFreelance, undefined);
  store.updateState((s) => { s.posts = [{ ...post, url: 'https://news.ycombinator.com/item?id=3' }]; });
  const w2 = J('work', '--unattended').json;
  assert.equal(w2.askFreelance, undefined, 'answered: not carried again');
  assert.equal(JSON.parse(fs.readFileSync(w2.items.find((i) => i.reason === 'post_review').file, 'utf8')).freelanceCheck, undefined, 'answered: the reviewer is not asked');
  assert.equal(rec2.json.recorded.freelance, 'also');

  const recOnly = J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer', '--freelance', 'only');
  assert.equal(recOnly.json.recorded.freelance, 'only');
  assert.equal(J('freelance').json.freelance, 'only');
});

test('ban-risk freelance marketplaces and Reddit stay on neverHosts and never auto-apply', () => {
  const denied = ['reddit.com', 'upwork.com', 'fiverr.com', 'freelancer.com', 'toptal.com', 'contra.com', 'guru.com', 'peopleperhour.com'];
  for (const h of denied) {
    assert.ok(graph.neverHosts.includes(h), `${h} is in neverHosts`);
    assert.equal(platforms.isNeverAutomated(`https://www.${h}/jobs/123`), true, `${h} is never automated`);
  }
  assert.equal(platforms.jobSiteOf('https://www.upwork.com/freelance-jobs/apply/foo'), 'Upwork');
  assert.equal(platforms.jobSiteOf('https://contra.com/opportunity/123'), 'Contra');
  assert.equal(platforms.jobSiteOf('https://www.fiverr.com/briefs/1'), 'Fiverr');

  const st = store.emptyState();
  const job = mkJob({
    key: 'https://www.upwork.com/freelance-jobs/apply/abc',
    status: 'apply_ready',
    employerPosting: { url: 'https://www.upwork.com/freelance-jobs/apply/abc', system: 'other', confidence: 'confirmed' },
    sheet: { hash: 'h1', passed: true, fields: [] },
  });
  st.jobs[job.key] = job;
  st.approvals[job.key] = { sheetHash: 'h1', at: new Date(NOW).toISOString() };
  const next = apply.applyNext({ state: st, profile: { applyMode: 'attended' }, overlay: { rules: [], lessons: [] }, mode: 'attended', batchOpen: true, now: NOW });
  assert.deepEqual(next.handouts, [], 'never hands out a freelance marketplace job to the browser');
  assert.equal(next.queue[0].reason, 'platform_url');
});

test('HN in the freelance setting reads only the hiring thread: no freelancer thread, a SEEKING WORK comment is dropped, and only mode skips the full-time job stories', async () => {
  reset();
  const profile = { search: { role: 'software engineer', roleWords: ['engineer', 'react'], place: 'New York', remote: true }, freelance: 'also' };
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const queries = [];
  const f = async (url) => {
    if (url.includes('query=%22who%20is%20hiring%22')) return ok({ hits: [{ objectID: '100', title: 'Ask HN: Who is hiring? (November 2026)', created_at_i: 1795000000 }] });
    if (url.includes('seeking%20freelancer')) throw new Error('the freelancer thread is not read any more');
    if (url.includes('story_100')) { queries.push(decodeURIComponent((/query=([^&]*)/.exec(url) || [])[1] || '')); return ok({ hits: [
      { objectID: '101', parent_id: 100, author: 'ft_co', created_at_i: 1795001000, comment_text: 'Acme | Senior React Engineer | Remote | Full-time' },
      { objectID: '102', parent_id: 100, author: 'ct_co', created_at_i: 1795002000, comment_text: 'Beta | Contract React Engineer | Remote | 3-month contract' },
      { objectID: '103', parent_id: 100, author: 'dev1', created_at_i: 1795003000, comment_text: 'SEEKING WORK | Remote | Senior React engineer available for freelance' },
    ] }); }
    if (url.includes('jobstories.json')) return ok([]);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const rAlso = await hn.runHn({ fetch: f, profile, state: store.loadState(), now: NOW, words: ['contract designer', 'contractor go'] });
  assert.equal(rAlso.thread, '100');
  assert.equal(rAlso.freelancerThread, undefined);
  assert.deepEqual(queries, ['contract designer', 'contractor go'], 'an entry of two words is one query, with both words');
  assert.deepEqual(store.loadState().posts.map((p) => p.url).sort(), ['hn:101', 'hn:102'], 'a SEEKING WORK comment is dropped');
  assert.equal(hn.cleanWords(Array.from({ length: 14 }, (_, i) => `contract w${i}`)).length, 10, 'the limit on the count of entries holds');
  assert.deepEqual(hn.cleanWords(['contract designer, part-time go']), ['contract designer', 'part-time go']);

  reset();
  const rOnly = await hn.runHn({ fetch: f, profile: { ...profile, freelance: 'only' }, state: store.loadState(), now: NOW });
  assert.deepEqual(store.loadState().posts.map((p) => p.url).sort(), ['hn:101', 'hn:102'], 'only mode reads the hiring thread (review judges contract fit)');
  assert.equal(rOnly.remaining, 0);
  assert.equal(rOnly.done, true);
});

test('H1: a state with the old freelancer fields does not make a command fail, and the fields are dropped at the next write', async () => {
  reset();
  store.updateState((st) => { st.hn = { ...st.hn, freelancerThread: '200', freelancerInfo: { title: 'x' }, freelancerLastRead: 5 }; });
  const r = await hn.runHn({ fetch: async (url) => ({ ok: true, status: 200, json: async () => (url.includes('jobstories') ? [] : { hits: [] }) }), profile: { search: { role: 'engineer' } }, state: store.loadState(), now: NOW });
  assert.equal(r.done, true);
  const st = store.loadState();
  assert.equal(st.hn.freelancerThread, undefined);
  assert.equal(st.hn.freelancerInfo, undefined);
  assert.equal(hn.latestFreelancerThread, undefined);
  assert.equal(hn.readFreelancerThread, undefined);
});

test('webPlan, row mappers, Reddit ingest and report adapt cleanly to freelance off|also|only', async () => {
  const base = { search: { role: 'software engineer', place: 'Berlin', remote: true } };
  const s = store.emptyState();

  assert.equal(ws.webPlan(base, null, NOW).queries.length, 5);
  const planAlso = ws.webPlan({ ...base, freelance: 'also' }, null, NOW);
  assert.equal(planAlso.queries.length, 8);
  assert.ok(planAlso.queries.some((q) => q.includes('r/forhire')));
  assert.ok(planAlso.queries.some((q) => q.includes('upwork.com/freelance-jobs')));

  const planOnly = ws.webPlan({ ...base, freelance: 'only' }, null, NOW);
  assert.equal(planOnly.queries.length, 4);
  assert.ok(planOnly.queries.every((q) => /freelance|contract|forhire/i.test(q)));

  // A freelance search is a row like any other: the writer puts the words in the query, and the row's own remote flag decides the call.
  assert.deepEqual(rowsSup.jsearch.mapper({ query: 'freelance contract software engineer jobs in berlin', remote: false, days: 30 }), { query: 'freelance contract software engineer jobs in berlin', num_pages: 3, date_posted: 'month' });
  assert.equal(rowsSup.jsearch.mapper({ query: 'freelance contract software engineer jobs', remote: true, days: 2, country: 'DE' }).work_from_home, true);

  // Reddit freelance post ingests cleanly as a post without requiring a company field
  const rawObj = {
    need: 'web_search',
    status: 'fulfilled',
    query: { role: 'software engineer', place: 'Berlin', remote: true, since: '2026-11-14', round: 0 },
    raw: [{
      query: 'reddit',
      results: [{ url: 'https://www.reddit.com/r/forhire/comments/abc123/hiring_react_dev/', title: '[Hiring] Freelance React developer ($80/hr)', snippet: 'Looking for a remote React dev for 4 weeks' }],
    }],
  };
  const norm = ingest.normalizeWeb(rawObj);
  assert.equal(ingest.validateIngest(norm), null);
  assert.equal(norm.results.length, 1);

  assert.doesNotMatch(report.renderReport(s, { rules: [], lessons: [] }, { now: NOW, profile: base, short: true }), /freelance/i);
  assert.match(report.renderReport(s, { rules: [], lessons: [] }, { now: NOW, profile: { ...base, freelance: 'also' }, short: true }), /including freelance and contract work/);
  assert.match(report.renderReport(s, { rules: [], lessons: [] }, { now: NOW, profile: { ...base, freelance: 'only' }, short: true }), /freelance and contract only/);
});

// ---- fix list 5: the freelancer thread, the post review of a person's own services, the freelance setting in the check ------------
test('F3: J review show prints the freelance setting, off by default, and the check text gives the rule for each setting', () => {
  reset();
  const k = 'https://boards.greenhouse.io/acme/jobs/77';
  store.updateState((s) => { s.jobs[k] = mkJob({ key: k, status: 'new' }); });
  for (const [set, want] of [[undefined, 'off'], ['also', 'also'], ['only', 'only'], ['off', 'off']]) {
    J('profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' }, ...(set ? { freelance: set } : {}) }));
    assert.equal(JSON.parse(fs.readFileSync(J('review', 'show', k).json.file, 'utf8')).person.freelance, want, String(set));
  }
  const md = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'references', 'review.md'), 'utf8');
  assert.match(md, /With `only`, a job that states permanent full-time work and no contract option is `no` with the reason `work: permanent`/);
  assert.match(md, /With `also`, contract and permanent jobs are both fine/);
  assert.match(md, /With `off`, the contract warning below stays as it is/);
});

test('the freelance question comes only after the post reviewer reports an offer: "no contractors" alone does not ask', async () => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'profile.json'), { force: true }); // not answered yet
  J('profile', 'set', JSON.stringify({ search: { role: 'software engineer', place: 'New York', remote: true } }));
  const urls = ['https://news.ycombinator.com/item?id=3000', 'https://news.ycombinator.com/item?id=3001'];
  store.updateState((s) => {
    delete s.freelanceOfferAt;
    s.posts = [{ url: urls[0], status: 'new', source: 'hn', text: 'Hiring a backend engineer. Permanent only, no contractors.' }];
  });
  assert.equal(J('work', '--unattended').json.askFreelance, undefined, 'a word in a post does not ask');
  const refused = await reviewPosts([urls[0]], 'yes');
  assert.match(refused.held.join(' '), /freelanceOffer must be true or false/, 'a flag that is not true or false refuses the file');
  await reviewPosts([urls[0]], false);
  assert.equal(J('work', '--unattended').json.askFreelance, undefined, 'no offer reported: not asked');
  const pushed = () => String(work.notifyLine(store.loadState(), { rules: [] }, NOW).line);
  assert.doesNotMatch(pushed(), /freelance/, 'no offer reported: the watcher has nothing to ask');
  store.updateState((s) => { s.posts = [{ url: urls[1], status: 'new', source: 'hn', text: 'Independent consultant, six-month engagement, 1099 only' }]; });
  await reviewPosts([urls[1]], true);
  assert.equal(J('work', '--unattended').json.askFreelance.question, 'J ask freelance', 'an offer the reviewer reports asks, with no keyword in the post');
  assert.match(pushed(), /freelance and contract work/, 'the watcher tells the person too, so an unattended round never leaves the question unseen');
  assert.match(J('report').stdout, /One question waits for your answer: whether to look for freelance and contract work too/, 'the report shows it, as it marks it shown');
});
