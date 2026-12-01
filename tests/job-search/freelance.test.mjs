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
const routed = await import(`${S}routed.mjs`);
const rowsSup = await import(`${S}suppliers/rows.mjs`);
const ingest = await import(`${S}ingest.mjs`);
const apply = await import(`${S}apply.mjs`);
const report = await import(`${S}report.mjs`);

const NOW = Date.parse('2026-11-28T12:00:00Z');
const J = (...a) => runJobs(home, a);
const dir = () => path.join(process.env.TENJIN_SKILLS_DIR, 'job-search');
const reset = () => {
  fs.rmSync(path.join(dir(), 'profile.json'), { force: true });
  fs.rmSync(path.join(dir(), 'rules.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
};

test('optional freelance track: J ask freelance, J freelance set, and J start record prompt once when unset', () => {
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
  assert.ok(rec.json.askFreelance, 'prompts freelance track when not yet chosen');
  assert.match(rec.json.next, /J ask freelance/);

  assert.equal(J('freelance', 'set', 'bogus').code, 2);
  assert.equal(J('profile', 'set', JSON.stringify({ freelance: 'bogus' })).code, 2);

  const setAlso = J('freelance', 'set', 'also');
  assert.equal(setAlso.code, 0);
  assert.equal(setAlso.json.freelance, 'also');
  assert.equal(J('freelance').json.freelance, 'also');

  // Once set (or passed via --freelance), start record does not ask again
  const rec2 = J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer');
  assert.equal(rec2.json.askFreelance, undefined);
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

test('HN freelance track reads Seeking freelancer thread, drops SEEKING WORK, and skips full-time job stories in only mode', async () => {
  reset();
  const profile = { search: { role: 'software engineer', roleWords: ['engineer', 'react'], place: 'New York', remote: true }, freelance: 'also' };
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const f = async (url) => {
    if (url.includes('query=%22who%20is%20hiring%22')) return ok({ hits: [{ objectID: '100', title: 'Ask HN: Who is hiring? (November 2026)', created_at_i: 1795000000 }] });
    if (url.includes('query=%22seeking%20freelancer%22')) return ok({ hits: [{ objectID: '200', title: 'Ask HN: Freelancer? Seeking freelancer? (November 2026)', created_at_i: 1795000000 }] });
    if (url.includes('story_100')) return ok({ hits: [
      { objectID: '101', parent_id: 100, author: 'ft_co', created_at_i: 1795001000, comment_text: 'Acme | Senior React Engineer | Remote | Full-time' },
      { objectID: '102', parent_id: 100, author: 'ct_co', created_at_i: 1795002000, comment_text: 'Beta | Contract React Engineer | Remote | 3-month contract' },
    ] });
    if (url.includes('story_200')) return ok({ hits: [
      { objectID: '201', parent_id: 200, author: 'client1', created_at_i: 1795003000, comment_text: 'SEEKING FREELANCER | Remote | Need a React engineer for a 6-week MVP' },
      { objectID: '202', parent_id: 200, author: 'dev1', created_at_i: 1795004000, comment_text: 'SEEKING WORK | Remote | Senior React engineer available for freelance' },
    ] });
    if (url.includes('jobstories.json')) return ok([]);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const rAlso = await hn.runHn({ fetch: f, profile, state: store.loadState(), now: NOW });
  assert.equal(rAlso.thread, '100');
  assert.equal(rAlso.freelancerThread, '200');
  const urlsAlso = store.loadState().posts.map((p) => p.url).sort();
  assert.deepEqual(urlsAlso, ['hn:101', 'hn:102', 'hn:201'], 'keeps both hiring comments and SEEKING FREELANCER, drops SEEKING WORK');

  reset();
  const rOnly = await hn.runHn({ fetch: f, profile: { ...profile, freelance: 'only' }, state: store.loadState(), now: NOW });
  assert.equal(rOnly.freelancerThread, '200');
  const urlsOnly = store.loadState().posts.map((p) => p.url).sort();
  assert.deepEqual(urlsOnly, ['hn:101', 'hn:102', 'hn:201'], 'only mode reads the hiring thread whole (review judges contract fit) and the SEEKING FREELANCER post');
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
const algolia = (hits, comments = []) => async (url) => {
  const ok = (v) => ({ ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v) });
  if (url.includes('query=%22seeking%20freelancer%22')) return ok({ hits });
  if (url.includes('tags=comment,story_')) return ok({ hits: comments });
  return ok({ hits: [] });
};
const DAYS = 86400;
test('F4: the freelancer thread is the newest hit whose own title passes, and it is read only when it is from the last 45 days', async () => {
  const nowS = Math.floor(NOW / 1000);
  const hiring = { objectID: '1', title: 'Ask HN: Who is hiring? (November 2026)', created_at_i: nowS - 2 * DAYS };
  const comment = { objectID: 'c1', parent_id: 200, author: 'x', created_at_i: nowS - DAYS, comment_text: 'Looking for a Go freelancer, contract, remote' };
  // hits[0] is the "Who is hiring" story: the freelancer story behind it is taken
  const fresh = { objectID: '200', title: 'Ask HN: Freelancer? Seeking freelancer? (November 2026)', created_at_i: nowS - 3 * DAYS };
  assert.deepEqual(await hn.latestFreelancerThread(algolia([hiring, fresh])), { id: '200', title: fresh.title, createdAt: fresh.created_at_i });
  const r = await hn.readFreelancerThread({ fetch: algolia([hiring, fresh], [comment]), words: ['go'], now: NOW });
  assert.equal(r.thread, '200');
  assert.equal(r.kept.length, 1);
  assert.deepEqual(r.info, { title: fresh.title, date: new Date(fresh.created_at_i * 1000).toISOString().slice(0, 10) });
  // the newest freelancer story is 13 months old: it is not read, and the facts say so
  const old = { objectID: '45438502', title: 'Ask HN: Freelancer? Seeking freelancer? (October 2025)', created_at_i: nowS - 400 * DAYS };
  const o = await hn.readFreelancerThread({ fetch: algolia([hiring, old], [comment]), words: ['go'], now: NOW });
  assert.deepEqual([o.thread, o.kept.length], [null, 0]);
  assert.match(o.info.line, /no Freelancer thread of the last 45 days exists \(the newest is "Ask HN: Freelancer\? Seeking freelancer\? \(October 2025\)"/);
  assert.equal(hn.FREELANCER_THREAD_MAX_DAYS, 45);
  // no freelancer story at all
  assert.equal((await hn.readFreelancerThread({ fetch: algolia([hiring]), words: ['go'], now: NOW })).info.line, 'no Freelancer thread was found');
});

test('F2: a post or page where a person offers their own services is removed before the post review; a client post is kept', async () => {
  const { isOwnServices } = await import(`${S}postinfo.mjs`);
  for (const t of ['[FOR HIRE] Freelance 3D Design Generalist Hey! I am a 3D generalist', 'Hire a Golang Developer: Senior Go Engineer. I write Go for the parts of a system', '@jayesh Hi Jayesh, freelance product designer here, 15+ yrs UX/UI', 'I am a freelance software developer and I open my DMs', 'Hi everyone! I am currently looking for new opportunities as a Visual Designer', 'Available for new projects. My portfolio: example.test']) assert.equal(isOwnServices(t), true, t);
  for (const t of ['We are hiring a freelance product designer for 3 months', 'Looking for a freelance Go developer, contract, remote. DM me', 'Our client needs a contractor. [For hire] was in the last post of this thread, and we are hiring', 'Senior backend engineer, contract role, apply at https://jobs.example.test/1']) assert.equal(isOwnServices(t), false, t);
  const doc = (results) => ({ need: 'web_search', status: 'fulfilled', query: { role: 'x', place: '', remote: true, since: null }, results });
  reset();
  const out = await ingest.ingest({ obj: doc([{ url: 'https://example-portfolio.test/jane', title: 'Freelance Senior Product Designer | Jane', snippet: 'I\'m a freelance product designer. My portfolio and rates.' }, { url: 'https://example-board.test/gig/1', title: 'Looking for a freelance product designer', snippet: 'We are hiring a contract product designer for a fintech app.' }]), state: store.loadState(), profile: { search: { role: 'product designer' } }, overlay: { rules: [], lessons: [] }, fetch: fakeFetch({}), now: NOW });
  assert.equal(out.posts, 1, 'only the client post is queued');
  assert.equal(store.loadState().posts[0].url, 'https://example-board.test/gig/1');
});

test('F3: J review show prints the freelance setting, off by default, and the check text gives the rule for each setting', () => {
  reset();
  const k = 'https://boards.greenhouse.io/acme/jobs/77';
  store.updateState((s) => { s.jobs[k] = mkJob({ key: k, status: 'new' }); });
  for (const [set, want] of [[undefined, 'off'], ['also', 'also'], ['only', 'only'], ['off', 'off']]) {
    J('profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' }, ...(set ? { freelance: set } : {}) }));
    assert.equal(J('review', 'show', k).json.person.freelance, want, String(set));
  }
  const md = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'references', 'review.md'), 'utf8');
  assert.match(md, /With `only`, a job that states permanent full-time work and no contract option is `no` with the reason `work: permanent`/);
  assert.match(md, /With `also`, contract and permanent jobs are both fine/);
  assert.match(md, /With `off`, the contract warning below stays as it is/);
});
