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
const jobsSup = await import(`${S}suppliers/jobs.mjs`);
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

test('webPlan, routed roundNeeds, supplier mappers, Reddit ingest and report adapt cleanly to freelance off|also|only', async () => {
  const base = { search: { role: 'software engineer', place: 'Berlin', remote: true } };
  const s = store.emptyState();

  assert.equal(ws.webPlan(base, 0, null, NOW).queries.length, 5);
  const planAlso = ws.webPlan({ ...base, freelance: 'also' }, 0, null, NOW);
  assert.equal(planAlso.queries.length, 8);
  assert.ok(planAlso.queries.some((q) => q.includes('r/forhire')));
  assert.ok(planAlso.queries.some((q) => q.includes('upwork.com/freelance-jobs')));

  const planOnly = ws.webPlan({ ...base, freelance: 'only' }, 0, null, NOW);
  assert.equal(planOnly.queries.length, 4);
  assert.ok(planOnly.queries.every((q) => /freelance|contract|forhire/i.test(q)));

  assert.equal(routed.roundNeeds(base, s, NOW, 0).length, 2, 'the postings search and the board search');
  const needsAlso = routed.roundNeeds({ ...base, freelance: 'also' }, s, NOW, 0);
  assert.equal(needsAlso.length, 3);
  assert.equal(needsAlso.filter((n) => n.fields.freelance === true).length, 1);
  assert.equal(needsAlso.some((n) => n.kind === 'x_hiring_posts'), false, 'no hiring search on X');
  const needsOnly = routed.roundNeeds({ ...base, freelance: 'only' }, s, NOW, 0);
  assert.equal(needsOnly.length, 2);
  assert.match(jobsSup.mapper(needsOnly[0].fields).query, /freelance contract software engineer jobs in berlin/);
  assert.equal(needsOnly[1].kind, 'web_search');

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
