import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeFetch, fixture, tmpHome } from './helpers/env.mjs';

tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const ing = await import('../../skills/job-search/scripts/lib/ingest.mjs');
const dedupe = await import('../../skills/job-search/scripts/lib/dedupe.mjs');
const sweep = await import('../../skills/job-search/scripts/lib/sweep.mjs');
const work = await import('../../skills/job-search/scripts/lib/work.mjs');
const report = await import('../../skills/job-search/scripts/lib/report.mjs');
const { runJobs } = await import('./helpers/env.mjs');
const NOW = Date.parse('2026-11-23T10:00:00Z');
const empty = { rules: [], lessons: [] };
const profile = { places: ['Berlin'], includeOld: true, search: { role: 'software engineer', place: 'Berlin' } };
const board = fixture('greenhouse-figma.json');
const liveId = board.jobs[0].id;
const doc = () => JSON.parse(JSON.stringify(fixture('ingest-job-postings.json')).replace('__JOBID__', String(liveId)));
const run = (obj, extra = {}) => ing.ingest({ obj, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({ 'https://boards-api.greenhouse.io/': board }), now: NOW, ...extra });
const reset = () => store.updateState((s) => { Object.assign(s, store.emptyState(), { money: { answer: 'pick', features: ['sources'] } }); });

test('a valid file: the Greenhouse posting is verified on its board and queued; the rest are kept as unresolved jobs for review', async () => {
  reset();
  const r = await run(doc());
  assert.equal(r.added, 3);
  assert.equal(r.applyYourself, 2, 'two postings have no employer posting yet (including Paris for review to judge)');
  assert.equal(r.closedOnBoard, 1, 'a board that no longer lists the job means closed');
  assert.equal(r.dropped, 0, 'place is judged by review, not dropped or hinted in code');
  const s = store.loadState();
  const jobs = Object.values(s.jobs);
  const job = jobs.find((j) => j.employerPosting);
  assert.equal(job.url, `https://boards.greenhouse.io/figma/jobs/${liveId}`);
  assert.equal(job.board, 'greenhouse:figma');
  assert.equal(job.employerPosting.confidence, 'exact');
  assert.equal(job.employerPosting.source, 'apply_link');
  const open = jobs.find((j) => !j.employerPosting && j.company === 'Globex');
  assert.equal(open.company, 'Globex');
  assert.equal(open.unresolved, 'unconfirmed_board', 'a board answered under the guessed name, but it is Figma, not Globex');
  assert.equal(open.status, 'new');
  const paris = jobs.find((j) => j.company === 'Initech');
  assert.ok(paris, 'Paris posting reaches review');
  assert.equal(paris.warnings.includes('place may not match'), false, 'no heuristic place warning hint');
  assert.equal(s.routed.lastCost, '$0.01');
  assert.ok(s.routed.lastSearchAt);
});

test('only an apply link on Greenhouse, Lever or Ashby with a token and an id reaches the queue', () => {
  assert.equal(ing.boardTarget([{ url: 'https://careers.globex.test/1', publisher: '' }]), null);
  assert.equal(ing.boardTarget([{ url: 'https://acme.test/careers?gh_jid=5', publisher: '' }]), null, 'no token');
  assert.equal(ing.boardTarget([{ url: 'https://boards.greenhouse.io/acme', publisher: '' }]), null, 'no job id');
  assert.equal(ing.boardTarget([{ url: 'https://jobs.lever.co/acme/abc/apply', publisher: '' }]).url, 'https://jobs.lever.co/acme/abc');
  assert.equal(ing.boardTarget([{ url: 'https://x.test', publisher: '' }, { url: 'https://jobs.ashbyhq.com/Acme/uuid-1/application', publisher: '' }]).token, 'Acme');
});

test('a second ingest of the same file adds nothing: dedupe across runs', async () => {
  const again = await run(doc());
  assert.equal(again.added, 0);
  assert.equal(Object.keys(store.loadState().jobs).length, 3);
});

test('dedupe across routed postings and watched boards: one job, same key', async () => {
  reset();
  const payload = await sweep.runSweep({ state: store.loadState(), profile: { includeOld: true, watch: [{ url: 'https://boards.greenhouse.io/figma' }] }, overlay: empty, fetch: fakeFetch({ 'https://boards-api.greenhouse.io/': board }), now: NOW });
  sweep.persist(payload);
  const before = Object.values(store.loadState().jobs).filter((j) => j.employerPosting).length;
  await run(doc());
  assert.equal(Object.values(store.loadState().jobs).filter((j) => j.employerPosting).length, before, 'the routed posting is already a watched job');
});

test('a schema failure holds the source, with the reason, and invents nothing', async () => {
  reset();
  const bad = doc();
  delete bad.postings[0].employer;
  const r = await run(bad);
  assert.equal(r.added, 0);
  assert.match(r.held[0], /routed:job_postings: posting 0: title and employer are required/);
  const long = doc();
  long.postings[0].description = 'x'.repeat(20001);
  assert.match((await run(long)).held[0], /at most 20,000 characters/);
  const noLinks = doc();
  noLinks.postings[0].applyLinks = [{ url: 'u' }];
  assert.match((await run(noLinks)).held[0], /apply link/);
  assert.match((await run(null)).held[0], /not an object/);
  assert.ok(store.loadState().held.some((h) => h.reason === 'source_empty' && h.detail.startsWith('routed:')));
});

test('only the envelope status fulfilled is delivered; every other word holds the source and shows in the report line', async () => {
  reset();
  assert.deepEqual(ing.DELIVERED, ['fulfilled']);
  for (const status of ['ok', 'completed', 'unverified', 'running', 'needs_approval', 'needs_input', 'unpaid', 'failed', 'native', 'Fulfilled', '']) {
    const d = doc();
    d.status = status;
    const r = await run(d);
    assert.equal(r.added, 0, status);
    assert.match(r.held[0], status ? new RegExp(`status "${status}" is not a delivered result`) : /status is missing/, status);
  }
});

test('unverified and running are held on their own, with the word in the state', async () => {
  reset();
  for (const status of ['unverified', 'running']) {
    const d = doc();
    d.status = status;
    await run(d);
    assert.ok(store.loadState().held.some((h) => h.detail.includes(`status "${status}"`)), status);
    assert.equal(Object.keys(store.loadState().jobs).length, 0);
  }
});

test('an empty list holds the source', async () => {
  reset();
  const d = doc();
  d.postings = [];
  assert.match((await run(d)).held[0], /the list is empty/);
  assert.match((await run({ need: 'x_hiring_posts', status: 'fulfilled', posts: [] })).held[0], /need must be one of/, 'the hiring search on X is gone: its answer is refused');
});

test('a board that cannot be read holds that board, not the whole source', async () => {
  reset();
  const r = await run(doc(), { fetch: fakeFetch({ 'https://boards-api.greenhouse.io/': 429 }) });
  assert.match(r.held[0], /board greenhouse:figma unavailable \(rate limited \(429\)\)/);
});

test('a web search link to a demo board stores no job, and the demo board does not join the board list', async () => {
  reset();
  const fake = fixture('fake-boards.json');
  const fetch = fakeFetch({ 'https://api.lever.co/v0/postings/leverdemo-8': fake['lever:leverdemo-8'], 'https://boards-api.greenhouse.io/v1/boards/olympicagency': fake['greenhouse:olympicagency'], 'https://boards-api.greenhouse.io/v1/boards/figma': board });
  const results = ['https://jobs.lever.co/leverdemo-8/d1df8559-76bb-4c89-ae0b-c9ab0f2a6846', 'https://job-boards.greenhouse.io/olympicagency/jobs/4754922004', `https://boards.greenhouse.io/figma/jobs/${liveId}`].map((url) => ({ url }));
  const r = await run({ need: 'web_search', status: 'fulfilled', query: { role: 'software engineer', place: '', remote: false, since: null }, results }, { fetch });
  assert.equal(r.added, 1, 'only the real Figma job');
  assert.deepEqual(Object.keys(store.loadState().jobs), [`https://boards.greenhouse.io/figma/jobs/${liveId}`]);
  assert.equal(r.refused.length, 2);
  assert.deepEqual(store.loadState().search.boards.map((b) => b.token), ['figma']);
});

test('an X post found by a web search is stored for review, once, and becomes a post_review item', async () => {
  reset();
  assert.equal((await run(fixture('ingest-x-posts.json'))).posts, 1);
  assert.equal((await run(fixture('ingest-x-posts.json'))).posts, 0);
  const wl = work.workList({ now: NOW });
  assert.ok(wl.items.some((i) => i.reason === 'post_review'));
});

test('search_due: with Tenjin it is the plan of the round, due at the first run; without Tenjin it is the free search, once for each period', () => {
  reset();
  const s = store.loadState();
  const items = (st, now) => work.buildWorkList(st, empty, now, profile).items.filter((i) => i.reason === 'search_due');
  const [plan] = items(s, NOW);
  assert.equal(plan.title, 'Plan the search round');
  assert.match(plan.gate, /model: "haiku"/);
  s.held.push({ reason: 'tenjin_missing', detail: 'missing' });
  const [due] = items(s, NOW);
  assert.deepEqual(due.query, { role: 'software engineer', place: 'Berlin', remote: false, since: '2026-11-09' });
  assert.equal(due.routed, false, 'the free web searches run without Tenjin');
  s.routed.lastSearchAt = new Date(NOW - 3600000).toISOString();
  assert.equal(items(s, NOW).length, 0);
  assert.equal(items(s, NOW + 27 * 3600000).length, 1);
  assert.equal(work.buildWorkList(s, empty, NOW, {}).items.length, 0, 'no search settings, no item');
});

test('the report: new jobs with their board, apply yourself with a reason, held sources, watched boards, cost', async () => {
  reset();
  await run(doc());
  const s = store.loadState();
  s.held.push({ reason: 'source_empty', detail: 'Figma (greenhouse:figma): http 500' });
  s.watched = { checked: 2, ok: 1, at: 'x' };
  const text = report.renderReport(s, empty, { now: NOW, profile: { watch: [{ url: 'https://boards.greenhouse.io/figma' }] } });
  assert.match(text, /0 reviewed jobs have an employer posting ready to apply on \(no board yet\); 1 new job still waits for review\./);
  assert.match(text, /## Apply yourself \(2\)[\s\S]*Globex: only a board that may not be the employer's was found\. https:\/\/www\.example-jobs\.test\/view\/2/);
  assert.match(text, /## Sources held this run[\s\S]*http 500/);
  assert.match(text, /Watched boards checked: 1 of 2 answered/);
  assert.match(text, /Cost the router reported: \$0\.01/);
  assert.doesNotMatch(text, /did not run/);
});

test('the ready count: only reviewed jobs with an exact or confirmed employer posting', async () => {
  reset();
  await run(doc());
  assert.match(report.renderReport(store.loadState(), empty, { now: NOW }), /0 reviewed jobs have an employer posting ready/);
  store.updateState((st) => { for (const j of Object.values(st.jobs)) if (j.employerPosting) j.status = 'reviewed'; });
  assert.match(report.renderReport(store.loadState(), empty, { now: NOW }), /1 reviewed job has an employer posting ready to apply on \(greenhouse:figma\); 0 new jobs still wait/);
  store.updateState((st) => { for (const j of Object.values(st.jobs)) if (j.employerPosting) j.employerPosting.confidence = 'unconfirmed'; });
  assert.match(report.renderReport(store.loadState(), empty, { now: NOW }), /0 reviewed jobs have an employer posting ready/);
});

test('the "routed search did not run" row names the reason, and the watched boards still run', async () => {
  reset();
  store.updateState((s) => { s.held.push({ reason: 'tenjin_missing', detail: 'missing' }); });
  assert.match(report.renderReport(store.loadState(), empty, { now: NOW }), /## The routed search did not run\n- no Tenjin \(missing\)\. The watched boards still ran\./);
  reset();
  const home = process.env.HOME;
  assert.equal(runJobs(home, ['routed', 'skip', 'no Tenjin request tool until the next session']).code, 0);
  assert.match(report.renderReport(store.loadState(), empty, { now: NOW }), /request tool until the next session\. The watched boards still ran/);
  // a sweep of watched boards works with no Tenjin at all
  const payload = await sweep.runSweep({ state: store.loadState(), profile: { watch: [{ url: 'https://boards.greenhouse.io/figma' }], includeOld: true }, overlay: empty, fetch: fakeFetch({ 'https://boards-api.greenhouse.io/': board }), now: NOW });
  assert.ok(payload.jobs.length > 0);
});

test('the ingest command reads a file; a broken file holds, exits 4 and never throws', async () => {
  reset();
  const fs = await import('node:fs');
  const path = await import('node:path');
  const f = path.join(process.env.HOME, 'bad.json');
  fs.writeFileSync(f, '{ not json');
  const r = runJobs(process.env.HOME, ['ingest', f]);
  assert.equal(r.code, 4);
  assert.match(r.json.held[0], /not an object/);
});

test('search_due waits while an unattended batch is open, and is back when it closes', async () => {
  reset();
  const g = await import('../../skills/job-search/scripts/lib/batch.mjs');
  store.updateState((st) => { Object.assign(st, store.emptyState()); });
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.writeFileSync(path.join(process.env.HOME, '.tenjin-skills', 'job-search', 'profile.json'), JSON.stringify(profile));
  const has = () => work.workList({ now: NOW }).items.some((i) => i.reason === 'search_due');
  assert.equal(has(), true);
  g.openBatch({ mode: 'attended', uploadPath: '/r.pdf' });
  assert.equal(has(), true, 'an attended batch lets the search run');
  g.openBatch({ mode: 'unattended', uploadPath: '/r.pdf' });
  assert.equal(has(), false, 'the search runs in the next round: rounds run one at a time');
  g.closeBatch();
  assert.equal(has(), true);
});

test('an ingest file written as the references describe passes as it is: the exact HN batch shape, with the one status word', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const ref = fs.readFileSync(path.join(path.resolve(import.meta.dirname, '..', '..'), 'skills', 'job-search', 'references', 'search.md'), 'utf8');
  const shape = JSON.parse([...ref.matchAll(/```json\n(\{"need":"hn_hiring_posts"[\s\S]*?)\n```/g)].find((m) => m[1].includes('"query"'))[1].replace('<every post link in the batch>', 'hn:100').replace('"url":".."', '"url":"hn:100"').replace('"job|lead|not_hiring|no_fit"', '"not_hiring"'));
  assert.equal(shape.status, 'fulfilled', 'the reference names the one word');
  shape.query = { role: 'software engineer', place: 'Berlin', remote: false, since: null };
  assert.equal(ing.validateIngest(shape), null, 'the file as written passes, with no edit');
  const refused = ing.validateIngest({ ...shape, status: 'ok' });
  assert.match(refused, /status "ok" is not a delivered result: write "fulfilled"/, 'the refusal names the word to write');
  // the internal sub-ingests use the same word, so a post with a board link needs no second status
  assert.doesNotMatch(fs.readFileSync(path.join(path.resolve(import.meta.dirname, '..', '..'), 'skills', 'job-search', 'scripts', 'lib', 'ingest.mjs'), 'utf8'), /status: 'ok'/);
  for (const f of fs.readdirSync(path.join(path.resolve(import.meta.dirname, '..', '..'), 'skills', 'job-search', 'references'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(path.resolve(import.meta.dirname, '..', '..'), 'skills', 'job-search', 'references', f), 'utf8'), /"status":\s*"ok"|status `ok`|word `ok`/, f);
  }
});

test('a job-board copy does not bring back pay that the employer board removed; the board read wins', async () => {
  reset();
  const ashby = fixture('ashby-linear.json');
  const j0 = ashby.jobs[0];
  assert.equal(j0.compensation || null, null, 'the employer board shows no pay for this job');
  const obj = { need: 'job_postings', query: { role: 'software engineer', place: 'Berlin', remote: false, since: '2026-11-16' }, status: 'fulfilled', cost: '$0.01', postings: [{ title: j0.title, employer: 'Linear', city: '', region: '', country: '', remote: true, postedAt: '2026-11-20T09:00:00Z', employmentType: 'Full-time', salary: { min: 150000, max: 180000, currency: 'USD', period: 'year' }, applyLinks: [{ url: `https://jobs.ashbyhq.com/linear/${j0.id}`, publisher: 'Ashby' }], description: 'Build Linear.', sourceUrl: 'https://www.example-jobs.test/view/9' }] };
  // the job saved earlier from a copy, with its pay: the board's read through ingest clears it
  const url = `https://jobs.ashbyhq.com/linear/${j0.id}`;
  store.updateState((s) => { dedupe.mergeJobs(s, [{ url, title: j0.title, company: 'Linear', via: 'routed', salary: '150000-180000 USD' }], new Date(NOW).toISOString()); });
  assert.equal(store.loadState().jobs[url].salary, '150000-180000 USD');
  await run(obj, { fetch: fakeFetch({ 'https://api.ashbyhq.com/': ashby }) });
  const j = Object.values(store.loadState().jobs).find((x) => x.board === 'ashby:linear');
  assert.ok(j, 'the job is on its board');
  assert.deepEqual([j.salary || null, j.salaryFrom], [null, 'board'], 'the copy\'s old pay is not kept');
  // the post review's job from an HN hiring post, with its own range: the company's words stay when the board shows none; the
  // same range from a web page or an X post does not
  const fromPost = (source) => async () => {
    reset();
    const post = 'hn:4242';
    store.updateState((s) => { s.posts = [{ url: post, source, status: 'reviewed' }]; });
    await run({ ...obj, need: 'hn_hiring_posts', postings: obj.postings.map((p) => ({ ...p, sourceUrl: post })) }, { fetch: fakeFetch({ 'https://api.ashbyhq.com/': ashby }) });
    const x = Object.values(store.loadState().jobs).find((y) => y.board === 'ashby:linear');
    return [/^150000-180000 USD/.test(x && x.salary), x && x.salaryFrom, x && x.postPay];
  };
  assert.deepEqual(await fromPost('hn')(), [true, 'post', undefined]);
  assert.deepEqual(await fromPost('web')(), [false, 'board', undefined]);
  assert.deepEqual(await fromPost('x')(), [false, 'board', undefined], 'an X post can be a newsletter quoting a removed range');
});

test('an HN post\'s range on a board job with no pay never meets a pay floor without the person', async () => {
  reset();
  const ashby = fixture('ashby-linear.json');
  const j0 = ashby.jobs[0];
  const post = 'hn:4242';
  // the HN poll: the post gives a range, the employer board shows none
  store.updateState((s) => { s.posts = [{ url: post, source: 'hn', status: 'reviewed' }]; });
  await run({ need: 'hn_hiring_posts', query: { role: 'software engineer', place: 'Berlin', remote: false, since: '2026-11-16' }, status: 'fulfilled', cost: '$0.01', postings: [{ title: j0.title, employer: 'Linear', city: '', region: '', country: '', remote: true, postedAt: '2026-11-20T09:00:00Z', employmentType: 'Full-time', salary: { min: 150000, max: 180000, currency: 'USD', period: 'year' }, applyLinks: [{ url: `https://jobs.ashbyhq.com/linear/${j0.id}`, publisher: 'Ashby' }], description: 'Build Linear.', sourceUrl: post }] }, { fetch: fakeFetch({ 'https://api.ashbyhq.com/': ashby }) });
  // the board refresh: the watch sweep reads the board again, still with no pay; the HN range stays
  sweep.persist(await sweep.runSweep({ state: store.loadState(), profile: { includeOld: true, watch: [{ url: 'https://jobs.ashbyhq.com/linear' }] }, overlay: empty, fetch: fakeFetch({ 'https://api.ashbyhq.com/': ashby }), now: NOW }));
  const x = Object.values(store.loadState().jobs).find((y) => y.board === 'ashby:linear' && y.title === j0.title);
  assert.deepEqual([/^150000-180000 USD/.test(x.salary), x.salaryFrom], [true, 'post']);
  // the post may have lost its range since: with a $150k floor the job waits for the person; the board's own range would go
  const { unattendedRuleFailure, UNATTENDED_FIT_BAR } = await import('../../skills/job-search/scripts/lib/apply.mjs');
  const p = { unattended: { hosts: ['ashby'], roles: [''], places: ['Berlin'], minPay: 150000, minScore: 70 } };
  const ready = { ...x, placeFit: 'yes', placeFitFor: ['Berlin'], mark: 'fit', fit: UNATTENDED_FIT_BAR };
  assert.equal(unattendedRuleFailure(ready, p, empty, NOW), 'pay_only_in_hn_post');
  assert.equal(unattendedRuleFailure({ ...ready, salaryFrom: 'board' }, p, empty, NOW), null);
  assert.equal(unattendedRuleFailure(ready, { unattended: { ...p.unattended, minPay: undefined } }, empty, NOW), null, 'no floor, no hold');
});
