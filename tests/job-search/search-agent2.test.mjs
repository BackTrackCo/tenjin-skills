import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeFetch, fixture, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

// The agent path, fix round 1: the end of a round, the other sources, the paid searches in detail, the hand-in refusals and the facts.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const work = await import(`${S}work.mjs`);
const ss = await import(`${S}searchstate.mjs`);
const paid = await import(`${S}paid.mjs`);
const router = await import(`${S}router.mjs`);
const ing = await import(`${S}ingest.mjs`);
const bs = await import(`${S}boardsearch.mjs`);
const report = await import(`${S}report.mjs`);

const NOW = Date.parse('2026-12-01T10:00:00Z');
const DAY = 86400000;
const empty = { rules: [], lessons: [] };
const profile = { places: ['Toronto'], includeOld: true, hn: false, yc: false, sweepHour: 0, search: { role: 'backend engineer', place: 'Toronto' } };
const FAKE = path.join(import.meta.dirname, 'helpers', 'fake-tenjin.mjs');
const JS = fixture('router/job-postings.json');
const reset = (jobs = []) => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search'), { recursive: true, force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState(), { money: { answer: 'pick', features: ['sources'] } }); for (const j of jobs) s.jobs[j.key] = j; });
};
function fake(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faketenjin-'));
  const sf = path.join(dir, 'script.json');
  const lf = path.join(dir, 'log.jsonl');
  fs.writeFileSync(sf, JSON.stringify({ continueAcross: true, ...script }));
  const bin = path.join(dir, 'tenjin');
  fs.writeFileSync(bin, `#!/bin/sh\nFAKE_SCRIPT="${sf}" FAKE_LOG="${lf}" exec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const log = () => (fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { bin, calls: () => log().filter((l) => l.call).map((l) => l.call) };
}
const client = (f) => new router.RouterClient({ bin: f.bin, timeouts: { ...router.TIMEOUTS, shutdown: 300, contentionRetry: 5 } });
const spec = (id, host) => ({ status: 'spec', id, nextStep: `Call request({id: "${id}"})`, cost: ['provider price 0 USD'], __text: `Tool\nRequest: POST https://${host}/x\nInputs:\n- query (string, required); the query\n` });
const jsearchRun = () => ({ ...JS.step2.envelope, result: JSON.stringify(JS.step2.envelope.result) });
const jsearchSpec = (id) => ({ ...JS.step1.json, id, __text: JS.step1.text });
const entry = (tool, query, extra = {}) => ({ tool, input: { query, ...extra } });
const E = (list) => paid.validatePaidFile(list).entries;
const job = (over = {}) => mkJob({ status: 'new', hash: 'h', ...over });
const rule = (value) => ({ rules: [{ id: 'r1', effect: 'period_max', value }], lessons: [] });
const posting = (n, over = {}) => ({ title: `Backend Engineer ${n}`, employer: `Co ${n}`, city: 'Toronto', region: '', country: 'CA', employmentType: '', remote: false, postedAt: null, salary: null, applyLinks: [{ url: `https://example-jobs.test/${n}`, publisher: 'x' }], description: 'Go services.', sourceUrl: `https://example-jobs.test/${n}`, ...over });
const doc = (postings, over = {}) => ({ need: 'job_postings', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, postings, ...over });

// ---- A1: the end of a round is a record the parent writes ---------------------------------------------------------------
test('J yc, J boards read and J hn --words do not close the plan item; J search round --done does, and the first period reads that record', () => {
  const h = tmpHome();
  store.updateState((s) => { s.money = { answer: 'pick', features: ['sources'] }; });
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' }, yc: false })]);
  const item = () => runJobs(h, ['work'], { offline: true }).json.items.find((i) => i.reason === 'search_due');
  assert.equal(item().title, 'Plan the search round');
  runJobs(h, ['yc', '--budget', '1'], { offline: true });
  runJobs(h, ['hn', '--words', 'go'], { offline: true });
  assert.equal(item().need, 20, 'single searches leave the item due and the need as it was');
  assert.equal(runJobs(h, ['search', 'round']).code, 2, 'the end of a round needs --done');
  const r = runJobs(h, ['search', 'round', '--done', '--waves', '3']);
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json.round.waves, 3);
  assert.equal(item(), undefined, 'the round ended in this period');
  assert.equal(runJobs(h, ['search', 'round', '--done', '--waves', 'x']).code, 2);
});

test('the lines of J start status and J tenjin no longer send the parent to J route as a search', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'scripts', 'jobs.mjs'), 'utf8');
  assert.doesNotMatch(src, /routed search \(J route|Run routed searches \(J route/);
  assert.match(src, /plan the search round \(J search facts\)/);
});

// ---- A3 and B2: the facts, the backlog, J search jobs -------------------------------------------------------------------------
test('the facts count the jobs that wait by the finder\'s number, show one short line for the same search in a period, and J search jobs lists a part of one search', () => {
  reset();
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const mk = (n, over) => job({ key: `https://example-jobs.test/${n}`, title: `Job ${n}`, foundBy: 's1', slice: true, ...over });
  const jobs = [mk(1, { finder: { fit: 90, why: 'x', at: 'x' } }), mk(2, { finder: { fit: 85, why: 'x', at: 'x' } }), mk(3, { finder: { fit: 50, why: 'x', at: 'x' } }), mk(4, { finder: { fit: 10, why: 'x', at: 'x' } }), mk(5), mk(6, { foundBy: undefined, slice: undefined })];
  const file = path.join(h, '.tenjin-skills', 'job-search', 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const j of jobs) st.jobs[j.key] = j;
  st.search.history = [{ id: 's1', kind: 'sweep', input: { words: { title: ['engineer'], place: ['toronto'] } }, at: new Date().toISOString(), found: 5, new: 5 }, { id: 's2', kind: 'sweep', input: { words: { title: ['engineer'], place: ['toronto'] } }, at: new Date().toISOString(), found: 0, new: 0 }];
  fs.writeFileSync(file, JSON.stringify(st));
  const f = runJobs(h, ['search', 'facts']).json;
  assert.deepEqual(f.counts.awaitingCheck, { atLeast80: 2, from70to79: 0, from40to69: 1, under40: 1, noNumberSlice: 1, noNumberOther: 1 });
  assert.equal(f.history.length, 1, 'the same search in one period is one line');
  assert.deepEqual([f.history[0].runs, f.history[0].found, f.history[0].marked], [2, 5, 4]);
  assert.equal(typeof f.history[0].input, 'string');
  assert.match(f.paid.price['exa-search'], /¢$/);
  const all = runJobs(h, ['search', 'jobs', '--search', 's1']).json;
  assert.deepEqual([all.total, all.marked, all.lines.length], [5, 4, 5]);
  assert.match(all.lines[0], / \| https:\/\/example-jobs\.test\/\d$/, 'the key is the last field of a line');
  const part = runJobs(h, ['search', 'jobs', '--search', 's1', '--unmarked']).json;
  assert.deepEqual([part.listed, part.lines.length], [1, 1]);
  const page = runJobs(h, ['search', 'jobs', '--search', 's1', '--offset', '1', '--limit', '2']).json;
  assert.equal(page.lines.length, 2);
  assert.equal(runJobs(h, ['search', 'jobs', '--search', 's9']).code, 2);
  assert.equal(runJobs(h, ['search', 'jobs']).code, 2);
});

test('the full report names the jobs that wait for the check; the short report names the paid searches of the period with their cost', () => {
  reset([job({ key: 'https://example-jobs.test/1', finder: { fit: 90, why: 'x', at: 'x' }, foundBy: 's1' })]);
  store.updateState((s) => { s.search.history.push({ id: 's1', kind: 'paid', input: { tool: 'exa-search', query: 'a' }, tool: 'exa-search', at: new Date(NOW).toISOString(), found: 1, new: 1, paid: true, status: 'ok' }); });
  const text = report.renderReport(store.loadState(), empty, { now: NOW, profile, short: true });
  const full = report.renderReport(store.loadState(), empty, { now: NOW, profile });
  assert.match(full, /1 job waits for the check \(1 with a finder's number of 80 or more\)/);
  assert.doesNotMatch(text, /the check/, 'the check is the skill\'s own work: not in the person\'s report');
  assert.match(text, /1 paid search in this period, about 0\.4¢/);
});

// ---- B4: a sweep of named companies reads those boards only --------------------------------------------------------------------
test('a sweep with only: the boards of the named companies, no index read, no other board', async () => {
  reset();
  const gh = fixture('greenhouse-figma.json');
  const f = fakeFetch({ 'https://boards-api.greenhouse.io/v1/boards/figma/jobs': gh });
  const words = { title: ['account executive'], place: [], remote: false };
  const part = [];
  const p = await bs.runBoxSweep({ state: store.loadState(), profile, overlay: empty, words, fetch: f, only: [{ ats: 'greenhouse', token: 'figma', region: 'us', name: 'Figma', from: 'model' }], onBatch: (x) => { part.push(x); } });
  assert.equal(p.boardsAsked, 1);
  assert.equal(p.boardsRead, 1);
  assert.ok(p.jobs.length > 0);
  assert.ok(f.calls.every((u) => u.includes('/boards/figma/')), `only the named board was read: ${f.calls.join(' ')}`);
});

// ---- A4, A5, A7, A11: the paid searches --------------------------------------------------------------------------------------
test('a paid 404 holds the rest of that kind as not run, with nothing paid, and spentThisPeriod counts only what was sent', async () => {
  reset();
  const no404 = { status: 'failed', reason: 'the seller answered 404 on a search', cost: ['provider price 0.004 USD'] };
  const f = fake({ answers: [spec('00000000-0000-4000-8000-0000000000d1', 'api.exa.ai'), no404] });
  const res = await paid.runPaid({ entries: E([entry('exa-search', 'a'), entry('exa-search', 'b'), entry('exa-search', 'c')]), profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.deepEqual(res.map((r) => r.status), ['held', 'not_run', 'not_run']);
  assert.equal(f.calls().filter((c) => c.id).length, 1, 'one run was sent');
  const h = store.loadState().search.history;
  assert.deepEqual(h.map((e) => e.paid), [true, false, false]);
  assert.equal(ss.searchFacts(store.loadState(), profile, empty, NOW).paid.spentThisPeriod.searches, 1);
});

test('a held paid search stays in the report after a good run of another search of the same kind, and a good run of the same search clears it', async () => {
  reset();
  const bad = { status: 'failed', reason: 'upstream answered http 502', cost: ['provider price 0.003 USD'] };
  const q1 = [entry('openwebninja-jsearch', 'backend engineer jobs in toronto')];
  const f1 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000e1'), bad] });
  await paid.runPaid({ entries: E(q1), profile, fetch: fakeFetch({}), client: client(f1), now: NOW });
  const f2 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000e2'), jsearchRun()] });
  await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'backend engineer jobs in ottawa')]), profile, fetch: fakeFetch({}), client: client(f2), now: NOW });
  assert.equal(store.loadState().held.filter((h) => h.search === 's1').length, 1, 'another search does not clear it');
  const f3 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000e3'), jsearchRun()] });
  await paid.runPaid({ entries: E(q1), profile, fetch: fakeFetch({}), client: client(f3), now: NOW + 1000 });
  assert.equal(store.loadState().held.filter((h) => h.search === 's1').length, 0, 'the same search, run well, clears it');
});

test('a repeated paid search reads only what is new: its look-back starts at its last good run, one day at least; a given days is kept', async () => {
  reset();
  const f1 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000f1'), jsearchRun()] });
  await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'backend engineer jobs in toronto')]), profile, fetch: fakeFetch({}), client: client(f1), now: NOW - 3 * DAY });
  assert.equal(store.loadState().search.history[0].input.days, 30, 'the first run looks back a month');
  const f2 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000f2'), jsearchRun()] });
  await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'Backend Engineer jobs in Toronto')]), profile, fetch: fakeFetch({}), client: client(f2), now: NOW });
  assert.equal(store.loadState().search.history[1].input.days, 4, 'from one day before the last good run');
  assert.equal(f2.calls().filter((c) => c.id)[0].input.date_posted, 'week');
  const f3 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000f3'), jsearchRun()] });
  await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'backend engineer jobs in toronto', { days: 20 })]), profile, fetch: fakeFetch({}), client: client(f3), now: NOW + 1000 });
  assert.equal(store.loadState().search.history[2].input.days, 20);
});

test('after a needs_approval the rest of the file is not sent; a 429 after a payment is not sent again', async () => {
  reset();
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000101'), { status: 'needs_approval', reason: 'the limit of the person is reached' }] });
  const res = await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'a jobs'), entry('openwebninja-jsearch', 'b jobs'), entry('exa-search', 'c')]), profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.deepEqual(res.map((r) => r.status), ['needs_approval', 'not_run', 'not_run']);
  assert.equal(f.calls().length, 2, 'one spec and one run, nothing more');
  reset();
  const paid429 = { status: 'failed', reason: 'the provider answered 429: too many requests; the signed payment already left the wallet', settlement: 'unknown' };
  const g = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000102'), paid429, jsearchSpec('00000000-0000-4000-8000-000000000103'), jsearchRun()] });
  const [r] = await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'a jobs')]), profile, fetch: fakeFetch({}), client: client(g), now: NOW });
  assert.equal(r.status, 'held');
  assert.equal(g.calls().filter((c) => c.id).length, 1, 'no second payment');
});

test('the router lock is released before the ingest: the payments are done when the ingest starts', async () => {
  reset();
  const lockFile = path.join(home, 'order.lock');
  fs.rmSync(lockFile, { force: true });
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000111'), jsearchRun()] });
  let lockedDuringFetch = null;
  const spyFetch = async (u) => { if (lockedDuringFetch === null) lockedDuringFetch = fs.existsSync(lockFile); return { ok: false, status: 404, url: u, text: async () => '', json: async () => ({}) }; };
  await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'a jobs')]), profile, fetch: spyFetch, client: client(f), now: NOW, lock: { lockFile, timeoutMs: 500, pollMs: 10, staleMs: 600000 } });
  assert.equal(lockedDuringFetch === true, false, 'no lock file while the ingest reads boards');
});

test('a state write that fails after a payment: the answer is ingested one time, the side file is cleared, and the next run ingests nothing and keeps `new`', async () => {
  reset();
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000121'), jsearchRun()] });
  const side = path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'paid-kept.json');
  fs.rmSync(side, { force: true });
  const failing = () => { throw new Error('state lock timeout'); };
  const res = await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'a jobs')]), profile, fetch: fakeFetch({}), client: client(f), now: NOW, update: failing });
  assert.equal(res[0].status, 'ok', 'the run itself went on');
  assert.ok(res[0].new > 0);
  const jobs = Object.keys(store.loadState().jobs).length;
  assert.equal(fs.existsSync(side), false, 'its own ingest cleared the mark beside the state');
  const done = await paid.recoverPaid({ profile, fetch: fakeFetch({}), now: NOW });
  assert.deepEqual(done, [], 'nothing is ingested a second time');
  assert.equal(store.loadState().search.history[0].new, res[0].new, 'the history keeps its new count');
  assert.equal(Object.keys(store.loadState().jobs).length, jobs);
});

test('a mark that a crashed run left beside the state is ingested one time at the next start, and a second start finds nothing', async () => {
  reset();
  const read = (await import(`${S}reader.mjs`)).readResult('job_postings', JS.step2.envelope.result, {});
  const id = store.updateState((st) => ss.startSearch(st, { kind: 'paid', input: { tool: 'openwebninja-jsearch', query: 'a' }, now: NOW }));
  const kept = path.join(home, 'raw.json');
  fs.writeFileSync(kept, '{}');
  const side = path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'paid-kept.json');
  fs.mkdirSync(path.dirname(side), { recursive: true });
  fs.writeFileSync(side, JSON.stringify([{ at: new Date(NOW).toISOString(), kind: 'job_postings', searchId: id, windowDays: 30, ingest: { need: 'job_postings', query: { role: 'b', place: '', remote: false, since: null }, status: 'fulfilled', fullResultPath: kept, cost: null, ...read.ingest } }]));
  const first = await paid.recoverPaid({ profile, fetch: fakeFetch({}), now: NOW });
  assert.deepEqual(first.map((d) => d.status), ['recovered']);
  const n = Object.keys(store.loadState().jobs).length;
  assert.ok(n > 0);
  assert.deepEqual(await paid.recoverPaid({ profile, fetch: fakeFetch({}), now: NOW }), []);
  assert.equal(Object.keys(store.loadState().jobs).length, n);
  assert.equal(fs.existsSync(side), false);
});

// ---- A6, A8, B5, B6: the hand-in -----------------------------------------------------------------------------------------------
test('the expanded links of an X post are kept on the post', async () => {
  reset();
  const out = await ing.ingest({ obj: { need: 'web_search', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, results: [{ url: 'https://x.com/acme/status/1', title: '', snippet: 'We are hiring, apply: https://t.co/abc', author: 'acme', links: ['https://jobs.lever.co/acme/abc-1'] }] }, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  assert.equal(out.posts, 1);
  assert.deepEqual(store.loadState().posts[0].links, ['https://jobs.lever.co/acme/abc-1']);
});

test('a refused hand-in names each fault; post_review and a missing query are accepted; remote null is false; a refused slice leaves no history entry', async () => {
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const bad = path.join(h, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify(doc([posting(1, { title: '', remote: 'x' }), posting(2, { city: 5 })])));
  const r = runJobs(h, ['ingest', bad, '--slice', 'x'], { offline: true });
  const text = JSON.stringify(r.json);
  assert.match(text, /posting 0: title and employer are required/);
  assert.match(text, /posting 0: remote must be true or false/);
  assert.match(text, /posting 1: city must be a string/, 'the second posting is named too');
  assert.equal(runJobs(h, ['search', 'facts']).json.history.length, 0, 'a refused slice adds no entry');
  const ok = path.join(h, 'ok.json');
  fs.writeFileSync(ok, JSON.stringify({ need: 'job_postings', status: 'fulfilled', postings: [posting(3, { remote: null })] }));
  const r2 = runJobs(h, ['ingest', ok, '--slice', 'null remote and no query'], { offline: true });
  assert.equal(r2.code, 0, r2.stdout);
  assert.equal(r2.json.added, 1);
  const other = path.join(h, 'other.json');
  fs.writeFileSync(other, JSON.stringify({ need: 'careers_page', jobKey: 'k', careersUrl: 'https://x.test', status: 'fulfilled', boardLinks: [], otherLinks: [], listings: [], signIn: false }));
  const r3 = runJobs(h, ['ingest', other, '--slice', 'x'], { offline: true });
  assert.equal(r3.code, 2);
  assert.match(r3.json.error, /--slice goes with a hand-in of postings/);
});

test('a posting that is not added gets its reason in the output', async () => {
  reset();
  const out = await ing.ingest({ obj: doc([posting(4, { applyLinks: [{ url: 'https://boards.greenhouse.io/acme/jobs/999', publisher: 'greenhouse' }], sourceUrl: 'https://boards.greenhouse.io/acme/jobs/999' })]), state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({ 'https://boards-api.greenhouse.io/v1/boards/acme/jobs': fixture('greenhouse-figma.json') }), now: NOW });
  assert.equal(out.added, 0);
  assert.equal(out.refused.length, 1);
  assert.match(out.refused[0].why, /not on its board greenhouse:acme any more/);
});

test('a job from a post keeps the search id of its post', async () => {
  reset();
  const url = 'hn:900';
  store.updateState((s) => { s.posts = [{ url, source: 'hn', status: 'new', text: 'Acme is hiring a backend engineer in Toronto', author: 'a', postedAt: null, foundBy: 's7' }]; });
  await ing.ingest({ obj: { need: 'hn_hiring_posts', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, batch: [url], outcomes: [{ url, outcome: 'job' }], postings: [posting(5, { sourceUrl: url, applyLinks: [{ url: 'https://example-jobs.test/5', publisher: '' }] })] }, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  const j = Object.values(store.loadState().jobs).find((x) => x.company === 'Co 5');
  assert.equal(j.foundBy, 's7');
});

test('J review show takes the keys as arguments, a JSON list or a file', () => {
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const file = path.join(h, '.tenjin-skills', 'job-search', 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  const a = job({ key: 'https://example-jobs.test/a' });
  st.jobs[a.key] = a;
  fs.writeFileSync(file, JSON.stringify(st));
  const kf = path.join(h, 'keys.json');
  fs.writeFileSync(kf, JSON.stringify([a.key]));
  for (const args of [[a.key], [JSON.stringify([a.key])], ['--file', kf]]) {
    const r = runJobs(h, ['review', 'show', ...args]);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.json.jobs[0].key, a.key);
  }
  const text = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'references', 'review.md'), 'utf8');
  assert.match(text, /`J ops <file>`|J ops/);
  assert.match(text, /A warning never changes the mark/);
});

test('a Hacker News run of a slice does not replace the words or the cursor of the watcher\'s later reads', async () => {
  reset();
  const hn = await import(`${S}hn.mjs`);
  store.updateState((s) => { s.hn = { ...s.hn, words: ['go'], wordsFrom: 'caller', roleKey: hn.roleKeyOf(profile), lastRead: 123, thread: '100' }; });
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const f = async (url) => (url.includes('query=%22who%20is%20hiring%22') ? ok({ hits: [{ objectID: '100', title: 'Ask HN: Who is hiring? (December 2026)', created_at_i: 1795000000 }] }) : url.includes('jobstories') ? ok([]) : ok({ hits: [] }));
  await hn.runHn({ fetch: f, profile, state: store.loadState(), now: NOW, words: ['contract designer'], foundBy: 's4' });
  const st = store.loadState().hn;
  assert.deepEqual([st.words, st.wordsFrom, st.lastRead], [['go'], 'caller', 123]);
});

// ---- fix round 2 ------------------------------------------------------------------------------------------------------------------
test('the watched-board sweep leaves the held line of a paid search; a round that ends in a later period clears it', async () => {
  reset();
  store.updateState((s) => { s.held.push({ reason: 'source_empty', detail: 'paid search s1: failed: 502', search: 's1', sig: 'x', at: new Date(NOW).toISOString() }, { reason: 'source_empty', detail: 'watch: a board failed' }); });
  const sweep = await import(`${S}sweep.mjs`);
  sweep.persist({ at: new Date(NOW).toISOString(), jobs: [], sources: {}, queries: {}, held: [] });
  assert.ok(store.loadState().held.some((h) => h.search === 's1'), 'the sweep leaves the line of a paid search');
  assert.equal(store.loadState().held.some((h) => h.detail === 'watch: a board failed'), false, 'and clears its own');
  store.updateState((s) => ss.endRound(s, { now: NOW, frequency: 'daily' }));
  assert.ok(store.loadState().held.some((h) => h.search === 's1'), 'a round of the same period leaves it');
  store.updateState((s) => ss.endRound(s, { now: NOW + 2 * DAY, frequency: 'daily' }));
  assert.equal(store.loadState().held.some((h) => h.search === 's1'), false, 'a round of a later period clears it');
});

test('a paid search with another country or remote flag is not a repeat of an earlier one', async () => {
  reset();
  const f1 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000201'), jsearchRun()] });
  await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'backend engineer', { country: 'ca' })]), profile, fetch: fakeFetch({}), client: client(f1), now: NOW - 2 * DAY });
  const f2 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000202'), jsearchRun()] });
  await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'backend engineer', { country: 'us', remote: true })]), profile, fetch: fakeFetch({}), client: client(f2), now: NOW });
  assert.equal(store.loadState().search.history[1].input.days, 30, 'a first search of its own kind looks back a month');
});

test('two sweeps with the same titles for different places are two lines, and each line keeps its ids; an --only sweep has its names in the key', () => {
  reset();
  const w = (place, only) => ({ words: { title: ['engineer'], place: [place] }, ...(only ? { only } : {}) });
  store.updateState((s) => {
    for (const [id, input] of [['s1', w('toronto')], ['s2', w('ottawa')], ['s3', w('toronto', ['Figma'])], ['s4', w('toronto', ['Ramp'])], ['s5', w('toronto')]]) s.search.history.push({ id, kind: 'sweep', input, at: new Date(NOW).toISOString(), found: 1, new: 1, posts: id === 's2' ? 3 : 0 });
  });
  const h = ss.searchFacts(store.loadState(), profile, empty, NOW).history;
  assert.equal(h.length, 4);
  const toronto = h.find((x) => x.runs === 2);
  assert.deepEqual(toronto.ids, ['s1', 's5']);
  assert.equal(h.find((x) => x.ids[0] === 's2').posts, 3);
});

test('a sweep with only does not skip a board that an earlier sweep with the same words read in this period', async () => {
  reset();
  const gh = fixture('greenhouse-figma.json');
  const f = fakeFetch({ 'https://boards-api.greenhouse.io/v1/boards/figma/jobs': gh });
  const words = { title: ['account executive'], place: [], remote: false };
  const only = [{ ats: 'greenhouse', token: 'figma', region: 'us', name: 'Figma', from: 'model' }];
  const parts = [];
  await bs.runBoxSweep({ state: store.loadState(), profile, overlay: empty, words, fetch: f, only, now: NOW, onBatch: (x) => { parts.push(x); store.updateState((st) => bs.persistBox(st, { ...x, foundBy: 's1' })); } });
  const again = await bs.runBoxSweep({ state: store.loadState(), profile, overlay: empty, words, fetch: f, only, now: NOW, skipReadSince: null });
  assert.equal(again.boardsRead, 1);
  assert.ok(again.jobs.length > 0, 'the jobs that are stored already are in the answer, so a slice can mark them');
  const jobs = Object.values(store.loadState().jobs);
  assert.ok(jobs.length > 0 && jobs.every((j) => j.slice === true), 'a box sweep stores its jobs as lines of a slice');
});

test('the first period of the recommended size is the period of the start; a round that ends after midnight keeps the period of its first search', () => {
  reset();
  const st = store.loadState();
  st.start = { positionsAt: new Date(NOW - 5 * DAY).toISOString() };
  assert.equal(ss.needOf(st, profile, empty, NOW).number, 5, 'five days after the start, with no round record at all');
  st.start = { positionsAt: new Date(NOW - 3600000).toISOString() };
  assert.equal(ss.needOf(st, profile, empty, NOW).number, 20);
  const day = Date.parse('2026-12-01T22:00:00');
  st.search.history.push({ id: 's1', kind: 'sweep', input: {}, at: new Date(day).toISOString(), found: 0, new: 0 });
  st.search.planClaimAt = new Date(day - 3600000).toISOString(); // the plan item was claimed on the evening of 1 December
  const r = ss.endRound(st, { now: day + 3 * 3600000, frequency: 'daily' });
  assert.equal(Date.parse(r.period), new Date('2026-12-01T00:00:00').getTime(), 'the period of its claim, not of its end');
  const items = (now) => work.buildWorkList(st, empty, now, profile).items.filter((i) => i.reason === 'search_due');
  assert.ok(ss.roundOfPeriod(st, new Date('2026-12-01T00:00:00').getTime()), 'the record belongs to 1 December');
  assert.equal(ss.roundOfPeriod(st, new Date('2026-12-02T00:00:00').getTime()), null, 'and not to 2 December');
  assert.equal(items(Date.parse('2026-12-02T08:00:00')).length, 1, 'the next period has its own plan item at once, not 20 hours after the end');
});

test('--slice refuses the post review batch; a file that only has known jobs keeps its history entry; the known keys and the merged postings are named; post_review is accepted by J ingest', async () => {
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const batch = path.join(h, 'batch.json');
  fs.writeFileSync(batch, JSON.stringify({ need: 'hn_hiring_posts', status: 'fulfilled', batch: ['hn:1'], outcomes: [{ url: 'hn:1', outcome: 'not_hiring' }], postings: [] }));
  const r0 = runJobs(h, ['ingest', batch, '--slice', 'x'], { offline: true });
  assert.equal(r0.code, 2);
  assert.match(r0.json.error, /not with the post review/);
  const f = path.join(h, 'd.json');
  fs.writeFileSync(f, JSON.stringify(doc([posting(1), posting(2)])));
  assert.equal(runJobs(h, ['ingest', f, '--slice', 'first'], { offline: true }).json.added, 2);
  const again = runJobs(h, ['ingest', f, '--slice', 'again'], { offline: true });
  assert.deepEqual([again.json.added, again.json.knownKeys.length], [0, 2], 'the keys of the known jobs are printed apart from the new ones');
  assert.equal(runJobs(h, ['search', 'facts']).json.history.length, 2, 'the second hand-in ran: its entry stays');
  const twin = path.join(h, 'twin.json');
  fs.writeFileSync(twin, JSON.stringify(doc([posting(9, { title: 'Backend Engineer 1', employer: 'Co 1' })])));
  const t = runJobs(h, ['ingest', twin], { offline: true });
  assert.match(JSON.stringify(t.json.refused || []), /same job as one already known/);
  const pr = path.join(h, 'pr.json');
  fs.writeFileSync(pr, JSON.stringify({ need: 'post_review', status: 'fulfilled', batch: [], outcomes: [], postings: [], leads: [] }));
  assert.equal(runJobs(h, ['ingest', pr], { offline: true }).code, 0);
});

test('J search paid prints the keys of the jobs it stored, and the posts that went to the post review', async () => {
  reset();
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000301'), jsearchRun()] });
  const [r] = await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'a jobs')]), profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.ok(r.keys.length > 0 && r.keys.length === r.new);
  assert.ok(Array.isArray(r.knownKeys));
  const e = store.loadState().search.history[0];
  assert.equal(typeof e.posts === 'number' || e.posts === undefined, true);
});

// ---- fix round 3 ------------------------------------------------------------------------------------------------------------------
test('the mark of a saved paid answer is kept when the answer arrives, before the router process closes', async () => {
  reset();
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000501'), jsearchRun()] });
  const c = client(f);
  const close = c.close.bind(c);
  let markAtClose = null;
  c.close = async () => { markAtClose = (store.loadState().routed.pendingIngest || []).length; return close(); };
  await paid.runPaid({ entries: E([entry('openwebninja-jsearch', 'a jobs')]), profile, fetch: fakeFetch({}), client: c, now: NOW });
  assert.equal(markAtClose, 1, 'the mark was in the state when the close began');
  assert.equal(store.loadState().routed.pendingIngest.length, 0, 'and it is gone after the ingest');
});

test('a later J start record does not start a new first period', () => {
  reset();
  const st = store.loadState();
  st.start = { firstAt: new Date(NOW - 10 * DAY).toISOString(), positionsAt: new Date(NOW - 1000).toISOString() };
  assert.equal(ss.needOf(st, profile, empty, NOW).number, 5);
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  runJobs(h, ['start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer']);
  const file = path.join(h, '.tenjin-skills', 'job-search', 'state.json');
  const a = JSON.parse(fs.readFileSync(file, 'utf8')).start.firstAt;
  assert.ok(a);
  runJobs(h, ['start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer']);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).start.firstAt, a, 'the first start record time stays');
});

test('J work --check n --groups writes the check groups as files of 20 keys, and J search facts --person is short', () => {
  reset();
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const file = path.join(h, '.tenjin-skills', 'job-search', 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (let i = 0; i < 45; i++) { const j = job({ key: `https://example-jobs.test/g${i}`, title: `G ${i}`, foundBy: 's1', slice: true, finder: { fit: 50 + (i % 40), why: 'x', at: 'x' } }); st.jobs[j.key] = j; }
  fs.writeFileSync(file, JSON.stringify(st));
  const dir = path.join(h, 'groups');
  const r = runJobs(h, ['work', '--check', '45', '--groups', dir], { offline: true });
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(r.json.groups.map((g) => g.count), [20, 20, 5]);
  assert.equal(r.json.items.filter((i) => i.reason === 'new_job').length, 0, 'the grouped jobs are in the files, not printed again');
  const first = JSON.parse(fs.readFileSync(r.json.groups[0].path, 'utf8'));
  assert.equal(first.length, 20);
  const show = runJobs(h, ['review', 'show', '--file', r.json.groups[0].path]);
  assert.equal(show.code, 0, show.stdout);
  assert.equal(show.json.jobs.length, 20);
  const person = runJobs(h, ['search', 'facts', '--person']).json;
  assert.deepEqual(Object.keys(person).sort(), ['note', 'person']);
});

test('a pasted link and the post review clear the flag on a job that a sweep stored; marked counts under each search; a mark accepts a key in another case; J leads mark on a post with no lead is no error', async () => {
  reset();
  const k = 'https://boards.greenhouse.io/acme/jobs/777';
  const j = job({ key: k, title: 'Twice', foundBy: 's1', slice: true });
  store.updateState((st) => { st.jobs[k] = j; });
  store.updateState((st) => { bs.storeOne(st, { ...mkJob({ key: k, title: 'Twice', status: undefined }), foundBy: 's2' }, { profile, overlay: empty }); });
  assert.equal(store.loadState().jobs[k].slice, false, 'the person\'s own pasted link is read first');
  store.updateState((st) => { st.jobs[k].alsoFoundBy = ['s2']; st.jobs[k].finder = { fit: 80, why: 'x', at: 'x' }; });
  assert.equal(ss.countsBy(store.loadState(), 's2').marked, 1, 'a job marked counts under the search that found it again');
  const m = store.updateState((st) => ss.markFinder(st, [{ key: k.toUpperCase(), fit: 70, why: 'case' }]));
  assert.equal(m.stored, 1);
  const h = tmpHome();
  const r = runJobs(h, ['leads', 'mark', 'hn:123', 'done']);
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.json.note, /no lead/);
});

test('the board probes of one hand-in run at the same time, and the jobs keep the order of the file', async () => {
  reset();
  let inFlight = 0;
  let most = 0;
  const f = async (u) => { inFlight++; most = Math.max(most, inFlight); await new Promise((r) => setTimeout(r, 15)); inFlight--; return { ok: false, status: 404, url: u, text: async () => '', json: async () => ({}) }; };
  const list = Array.from({ length: 12 }, (_, i) => posting(100 + i, { applyLinks: [], employer: `Probe ${i}` }));
  const out = await ing.ingest({ obj: doc(list), state: store.loadState(), profile, overlay: empty, fetch: f, now: NOW });
  assert.equal(out.added, 12);
  assert.ok(most > 1, `requests ran at the same time (most ${most})`);
  assert.deepEqual(out.keys.map((k) => k.slice(-3)), list.map((p) => p.sourceUrl.slice(-3)), 'the order of the file');
});

// ---- the last look ----------------------------------------------------------------------------------------------------------------
test('the watcher\'s own reads (labels yc and hn) are read first; only the id of a slice search makes a line of a slice; J yc prints its keys', async () => {
  reset();
  const run = (n, foundBy) => ing.ingest({ obj: doc([posting(n)]), state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW, foundBy, noClock: true });
  await run(201, 'yc');
  await run(202, 'hn');
  await run(203, 's8');
  const flag = (n) => Object.values(store.loadState().jobs).find((j) => j.company === `Co ${n}`).slice;
  assert.deepEqual([flag(201), flag(202), flag(203)], [undefined, undefined, true]);
  const titles = work.buildWorkList(store.loadState(), rule(0), NOW, profile).items.filter((i) => i.reason === 'new_job').map((i) => i.title);
  assert.deepEqual(titles.sort(), ['Backend Engineer 201', 'Backend Engineer 202'], 'at need 0 the watcher\'s jobs are still handed out, the slice line is not');
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto', ycRole: 'none' } })]);
  const y = runJobs(h, ['yc'], { offline: true });
  assert.equal(y.code, 0, y.stdout);
  assert.ok(Array.isArray(y.json.keys) && y.json.search === 's1');
  assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'references', 'slice.md'), 'utf8'), /`J ingest`, `J search paid` and `J yc` print/);
});

test('a state with positionsAt and no firstAt keeps positionsAt as the first start at the next J start record', () => {
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const file = path.join(h, '.tenjin-skills', 'job-search', 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  const old = new Date(NOW - 12 * DAY).toISOString();
  st.start = { positionsAt: old };
  fs.writeFileSync(file, JSON.stringify(st));
  runJobs(h, ['start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer']);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).start.firstAt, old);
});

test('the claim of the plan item that starts a round stays until the round ends: a second claim after midnight does not move the period', () => {
  reset();
  const item = [{ key: 'search', reason: 'search_due', title: 'Plan the search round' }];
  const before = Date.parse('2026-12-01T22:00:00');
  const after = Date.parse('2026-12-02T01:00:00');
  store.updateState((s) => { work.claimItems(s, item, before); work.claimItems(s, item, after); });
  assert.equal(store.loadState().search.planClaimAt, new Date(before).toISOString(), 'the first claim stays');
  const r = store.updateState((s) => ss.endRound(s, { now: after + 3600000, frequency: 'daily' }));
  assert.equal(Date.parse(r.period), new Date('2026-12-01T00:00:00').getTime());
  store.updateState((s) => work.claimItems(s, item, after + 7200000));
  assert.equal(store.loadState().search.planClaimAt, new Date(after + 7200000).toISOString(), 'a claim after the round ended starts the next one');
});

test('J work writes each post review batch to a file with its gate and prints only the file and the count (in the --groups folder when given); the text names the real skill path, the disk search ban and the countries rule', () => {
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const file = path.join(h, '.tenjin-skills', 'job-search', 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  const long = `Beta is hiring ${'backend engineers in Toronto '.repeat(150)}end`.trim(); // one post of about 4,000 characters
  st.posts = [{ url: 'hn:1', source: 'hn', status: 'new', text: 'Acme is hiring', author: 'a', postedAt: null }, { url: 'hn:2', source: 'hn', status: 'new', text: long, author: 'b', postedAt: null }];
  fs.writeFileSync(file, JSON.stringify(st));
  const first = runJobs(h, ['work', '--commit'], { offline: true });
  assert.equal(first.code, 0, first.stdout);
  const item = first.json.items.find((i) => i.reason === 'post_review');
  assert.equal(item.posts, undefined, 'the posts are not printed');
  assert.ok(!first.stdout.includes('Acme is hiring'), 'no post text in the output');
  assert.equal(item.count, 2);
  const body = fs.readFileSync(item.file, 'utf8');
  const batch = JSON.parse(body);
  assert.deepEqual(batch.posts.map((p) => p.text.join(' ')), ['Acme is hiring', long], 'each post whole, in lines');
  assert.ok(body.split('\n').every((l) => l.length <= 200 || /^\s*"(read|gate|freelanceCheck)":/.test(l)), 'post text in short lines: a large batch can be read in parts by lines');
  assert.equal(item.lines, body.split('\n').length, 'J work gives the line count');
  assert.match(batch.gate, /outcomes\[\]/);
  const r = runJobs(h, ['work', '--commit', '--groups', path.join(h, 'g')], { offline: true });
  assert.equal(r.code, 0, r.stdout);
  const again = r.json.items.find((i) => i.reason === 'post_review');
  assert.equal(path.dirname(again.file), path.join(h, 'g'));
  assert.equal(JSON.parse(fs.readFileSync(again.file, 'utf8')).posts.length, 2);
  const dir = path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'references');
  const search = fs.readFileSync(path.join(dir, 'search.md'), 'utf8');
  assert.match(search, /Write the real path of the skill folder in the prompt in place of `\$\{CLAUDE_SKILL_DIR\}`/);
  assert.match(search, /Read the post review batch <path>/);
  assert.match(search, /a need of 0 means stop: `J search round --done`/);
  assert.match(search, /`countries` only judges a job that stays because it is remote/);
  assert.match(search, /`--groups` may be added to a `J work --commit` that you already ran without it/);
  for (const f of ['slice.md', 'review.md']) assert.match(fs.readFileSync(path.join(dir, f), 'utf8'), /Never search the disk for a file: if a path in your prompt does not exist, stop and say so/);
});

// ---- freelance runs ---------------------------------------------------------------------------------------------------------------
test('with no --check J work hands out only the direct sources, before and after J search round --done; --check hands out the rest; the next period plan item is due', () => {
  reset();
  const mk = (n, extra) => job({ key: `https://example-jobs.test/r${n}`, title: `R ${n}`, ...extra });
  const jobs = [mk(1, { foundBy: 's1', slice: true, finder: { fit: 90, why: 'x', at: 'x' } }), mk(2, { foundBy: 's1', slice: true }), mk(3, { foundBy: 'hn' })];
  store.updateState((s) => { for (const j of jobs) s.jobs[j.key] = j; });
  const wl = (now, check) => work.buildWorkList(store.loadState(), empty, now, profile, check === undefined ? {} : { check });
  const titles = (now, check) => wl(now, check).items.filter((i) => i.reason === 'new_job').map((i) => i.title);
  assert.deepEqual(titles(NOW), ['R 3'], 'no count: the direct source only');
  assert.match(wl(NOW).checkHint, /1 job at 70 or more wait for the check: run J work --commit --check <n> --groups/);
  assert.equal(wl(NOW, 0).checkHint, undefined, 'a count was given: no hint');
  assert.deepEqual(titles(NOW, 5).sort(), ['R 1', 'R 2', 'R 3']);
  store.updateState((s) => ss.endRound(s, { now: NOW, frequency: 'daily' }));
  assert.deepEqual(titles(NOW), ['R 3'], 'after the end: the same');
  assert.equal(wl(NOW).checkWaits, 2);
  assert.match(wl(NOW).checkHint, /at 70 or more wait/, 'the hint does not depend on the state of the round');
  assert.deepEqual(titles(NOW, 5).sort(), ['R 1', 'R 2', 'R 3'], 'an explicit count still hands them out');
  assert.deepEqual(titles(NOW + 2 * DAY), ['R 3'], 'the next period has no default count either');
  const plan = wl(NOW + 2 * DAY).items.filter((i) => i.reason === 'search_due');
  assert.equal(plan.length, 1, 'and its plan item is due');
});

test('the counters are right: marks and jobs made from posts count also for a job that the check skipped, a Hacker News search counts its posts, and a paid search whose pages go through the post review counts them', async () => {
  reset();
  const eres = { results: [{ title: 'Contract Go Engineer - Upwork', url: 'https://www.upwork.com/jobs/1', highlights: ['Contract Go work for a client.'] }, { title: 'Contract Designer - Upwork', url: 'https://www.upwork.com/jobs/2', highlights: ['Contract design work.'] }] };
  const f = fake({ answers: [spec('00000000-0000-4000-8000-000000000601', 'api.exa.ai'), { status: 'fulfilled', supplier: 'api.exa.ai', cost: ['provider price 0.004 USD'], result: JSON.stringify(eres) }] });
  const [r] = await paid.runPaid({ entries: E([entry('exa-search', 'contract go upwork')]), profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.equal(r.posts, 2);
  const posts = store.loadState().posts;
  assert.equal(posts.length, 2);
  assert.ok(posts.every((p) => p.foundBy === r.search));
  const urls = posts.map((p) => p.url);
  const post = (u, n) => ({ title: `Contract ${n}`, employer: 'Upwork, client not named', city: '', region: '', country: '', employmentType: 'contract', remote: true, postedAt: null, salary: null, applyLinks: [{ url: u, publisher: '' }], description: 'd', sourceUrl: u });
  await ing.ingest({ obj: { need: 'post_review', status: 'fulfilled', batch: urls, outcomes: urls.map((u) => ({ url: u, outcome: 'job' })), postings: urls.map((u, i) => post(u, i)) }, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  const jobs = Object.values(store.loadState().jobs);
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every((j) => j.postReview === true && j.postSource && j.foundBy === r.search));
  // the check marks one and skips the other: both stay counted
  store.updateState((s) => { const [a, b] = Object.values(s.jobs); a.finder = { fit: 90, why: 'x', at: 'x' }; b.finder = { fit: 60, why: 'x', at: 'x' }; b.status = 'skipped'; });
  const c = ss.countsBy(store.loadState(), r.search);
  assert.deepEqual([c.fromPosts, c.marked], [2, 2]);
  const line = ss.searchFacts(store.loadState(), profile, empty, NOW).history.find((h) => h.ids.includes(r.search));
  assert.deepEqual([line.posts, line.fromPosts, line.marked], [2, 2, 2]);
  // a Hacker News search with words counts the posts that it kept
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'scripts', 'jobs.mjs'), 'utf8');
  assert.match(src, /finishSearch\(st, sid, \{ found: r\.kept, new: 0, posts: r\.kept \}\)/);
});

test('the post review gate defines the employer, the lead rule and the query; review.md names the unnamed company warning; search.md names --check order, the freelance check, X and the example of little new', () => {
  const dir = path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'references');
  const gate = work.buildWorkList((() => { reset(); store.updateState((s) => { s.posts = [{ url: 'hn:1', source: 'hn', status: 'new', text: 'x', author: 'a', postedAt: null }]; }); return store.loadState(); })(), empty, NOW, profile).items.find((i) => i.reason === 'post_review').gate;
  assert.match(gate, /Never make up an employer/);
  assert.match(gate, /`Upwork, client not named`/);
  assert.match(gate, /a post that asks for a direct message or an email is a lead/);
  assert.match(gate, /Copy `person\.role` into `query\.role`: `\{"role": "<person\.role>"/);
  assert.match(gate, /no_fit` with reason `other_role`/);
  const review = fs.readFileSync(path.join(dir, 'review.md'), 'utf8');
  assert.match(review, /`<Site>, client not named`[^\n]*warning `unnamed company`/);
  const search = fs.readFileSync(path.join(dir, 'search.md'), 'utf8');
  assert.match(search, /`--check <n>` is the count of numbered and unmarked slice jobs/);
  assert.match(search, /one check wave with the number of jobs the round found as n/);
  assert.match(search, /one or two searches per round are enough[^\n]*low yield for backend roles/);
  assert.match(search, /fewer new jobs than half of the wave before, and `counts.awaitingCheck` at 70 or more did not grow/);
});

// ---- the last fix list --------------------------------------------------------------------------------------------------------------
test('J search input prints the full stored entry; a held search shows its status in the facts; an HN search counts posts and no new job', () => {
  reset();
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const file = path.join(h, '.tenjin-skills', 'job-search', 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  const longWords = { title: Array.from({ length: 40 }, (_, i) => `title word ${i}`), place: ['toronto'] };
  st.search.history = [{ id: 's1', kind: 'sweep', input: { words: longWords, only: ['Acme', 'Beta'] }, at: new Date().toISOString(), found: 1, new: 1 }, { id: 's2', kind: 'paid', input: { tool: 'openwebninja-jsearch', query: 'a jobs' }, at: new Date().toISOString(), found: 0, new: 0, paid: true, status: 'held', reason: 'failed: 503' }];
  st.search.seq = 2;
  fs.writeFileSync(file, JSON.stringify(st));
  const r = runJobs(h, ['search', 'input', 's1']);
  assert.deepEqual(r.json.input.words.title.length, 40, 'the full box, not the cut line');
  assert.deepEqual(r.json.input.only, ['Acme', 'Beta']);
  assert.equal(runJobs(h, ['search', 'input', 's9']).code, 2);
  const facts = runJobs(h, ['search', 'facts']).json;
  assert.equal(facts.history.find((x) => x.ids.includes('s2')).status, 'held');
});

test('--groups shares a last group of fewer than 5 jobs with the group before it, none above 20', () => {
  reset();
  const h = tmpHome();
  runJobs(h, ['profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Toronto' } })]);
  const file = path.join(h, '.tenjin-skills', 'job-search', 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (let i = 0; i < 41; i++) { const j = job({ key: `https://example-jobs.test/q${i}`, title: `Q ${i}`, foundBy: 's1', slice: true, finder: { fit: 70 + (i % 20), why: 'x', at: 'x' } }); st.jobs[j.key] = j; }
  fs.writeFileSync(file, JSON.stringify(st));
  const r = runJobs(h, ['work', '--check', '41', '--groups', path.join(h, 'g')], { offline: true });
  assert.deepEqual(r.json.groups.map((g) => g.count), [20, 11, 10]);
  const none = runJobs(h, ['work', '--groups', path.join(h, 'g2')], { offline: true });
  assert.deepEqual(none.json.groups, [], 'no count: no group of numbered jobs');
});

test('a link in a post that is cut (an ellipsis, a cut id) is no board link', async () => {
  const info = await import(`${S}postinfo.mjs`);
  const boards = await import(`${S}boards.mjs`);
  const post = (text) => ({ url: 'hn:1', text, source: 'hn' });
  assert.deepEqual(info.boardLinksOf(post('Acme hiring https://boards.greenhouse.io/acme/jobs/8935004002 apply')), ['https://boards.greenhouse.io/acme/jobs/8935004002']);
  assert.deepEqual(info.boardLinksOf(post('Acme hiring https://boards.greenhouse.io/acme/jobs/8935...')), []);
  assert.deepEqual(info.boardLinksOf(post('Acme hiring https://boards.greenhouse.io/acme/jobs/8935…')), []);
  assert.deepEqual(info.boardLinksOf(post('Acme https://jobs.lever.co/acme/1a2b3c4d-5e6f')), [], 'a cut UUID');
  assert.deepEqual(info.boardLinksOf(post('Acme https://jobs.lever.co/acme/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d')), ['https://jobs.lever.co/acme/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d']);
  assert.equal(boards.parseBoardUrl('https://boards.greenhouse.io/acme/jobs/12x'), null);
});

test('references/review.md has the two sections of the measured text word for word, and the check hint, slice reading and gate form are in place', () => {
  const dir = path.join(import.meta.dirname, '..', '..', 'skills', 'job-search');
  const review = fs.readFileSync(path.join(dir, 'references', 'review.md'), 'utf8');
  assert.match(review, /A main tool that the shown text does not name is "not shown", and that alone is not a doubt/);
  assert.match(review, /## The decision: fit, possible or no/);
  assert.match(review, /## The score \(0 to 100\)/);
  assert.match(fs.readFileSync(path.join(dir, 'references', 'slice.md'), 'utf8'), /J search jobs --search <id> --offset <n> --limit <n>/);
  const md = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  assert.match(md, /never your own/);
  assert.match(md, /every Y Combinator site \(news\.ycombinator\.com and workatastartup\.com included\)/);
  assert.match(md, /its paid searches go only through `J search paid`/);
  assert.ok(md.length <= 10000);
  const gate = work.buildWorkList((() => { reset(); store.updateState((s) => { s.posts = [{ url: 'hn:1', source: 'hn', status: 'new', text: 'x', author: 'a', postedAt: null }]; }); return store.loadState(); })(), empty, NOW, profile).items.find((i) => i.reason === 'post_review').gate;
  assert.match(gate, /"status": "fulfilled"/);
});
