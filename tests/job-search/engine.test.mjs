import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeFetch, fixture, mkJob, runJobs, seedPlan, tmpHome } from './helpers/env.mjs';

// Engine B, part 1: the rows file, the writer's hand-out, the rows with their own look-back and remote flag, the posts, the daily rerun.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const work = await import(`${S}work.mjs`);
const eng = await import(`${S}engine.mjs`);
const router = await import(`${S}router.mjs`);
const routed = await import(`${S}routed.mjs`);
const ing = await import(`${S}ingest.mjs`);
const report = await import(`${S}report.mjs`);
const prefs = await import(`${S}prefs.mjs`);

const NOW = Date.parse('2026-12-01T10:00:00Z');
const MIN = 60000;
const DAY = 86400000;
const empty = { rules: [], lessons: [] };
const profile = { places: ['Toronto'], includeOld: true, hn: false, yc: false, sweepHour: 0, search: { role: 'backend engineer', place: 'Toronto' } };
const FAKE = path.join(import.meta.dirname, 'helpers', 'fake-tenjin.mjs');
const FX = Object.fromEntries(['job-postings', 'exa-search'].map((n) => [n, fixture(`router/${n}.json`)]));
const reset = (jobs = []) => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search'), { recursive: true, force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of jobs) s.jobs[j.key] = j; });
};
function fake(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faketenjin-'));
  const sf = path.join(dir, 'script.json');
  const lf = path.join(dir, 'log.jsonl');
  fs.writeFileSync(sf, JSON.stringify(script));
  const bin = path.join(dir, 'tenjin');
  fs.writeFileSync(bin, `#!/bin/sh\nFAKE_SCRIPT="${sf}" FAKE_LOG="${lf}" exec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const log = () => (fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { bin, log, calls: () => log().filter((l) => l.call).map((l) => l.call) };
}
const client = (f) => new router.RouterClient({ bin: f.bin, timeouts: { ...router.TIMEOUTS, shutdown: 300, contentionRetry: 5 } });
// A recorded answer as two steps: the spec, and the run envelope with its result as a string.
const spec = (id, host, name = 'job-postings') => ({ status: 'spec', id, nextStep: `Call request({id: "${id}"})`, cost: ['provider price 0 USD'], __text: `Tool\nRequest: POST https://${host}/x\nInputs:\n- query (string, required); the query\n` });
const run = (supplier, result) => ({ status: 'fulfilled', supplier, cost: ['provider price 0.003 USD'], result: JSON.stringify(result) });
const jsearchRun = () => ({ ...FX['job-postings'].step2.envelope, result: JSON.stringify(FX['job-postings'].step2.envelope.result) });
const jsearchSpec = (id) => ({ ...FX['job-postings'].step1.json, id, __text: FX['job-postings'].step1.text });
const ROW = (over = {}) => ({ tool: 'openwebninja-jsearch', query: 'backend engineer jobs in toronto', remote: false, why: 'job listings', ...over });
const plan = (rows, extra = {}, now = NOW) => seedPlan({ rows, ...extra }, { now, profile });
const ctx = (now = NOW, p = profile, o = empty) => eng.contextOf(p, o, now);

// ---- the rows file ----------------------------------------------------------------------------------------------------------
test('rows file: a bad shape is refused with the fault named, and a good file stores its rows', () => {
  const bad = (file, re) => { const v = eng.validateRowsFile(file); assert.ok(v.faults, JSON.stringify(file)); assert.match(v.faults.join('; '), re); };
  bad([], /one JSON object/);
  bad({ rows: [] }, /why is one short line/);
  bad({ why: 'x', surprise: 1 }, /surprise is not a field of the file/);
  bad({ why: 'x', rows: [{ tool: 'google', query: 'a', why: 'w' }] }, /rows\[0\]\.tool must be one of exa-search, openwebninja-jsearch, anyapi-x-search, anyapi-linkedin-search-posts/);
  bad({ why: 'x', rows: [ROW({ query: '  ' })] }, /rows\[0\]\.query is the words/);
  bad({ why: 'x', rows: [ROW({ query: 'a'.repeat(301) })] }, /most for openwebninja-jsearch is 300/);
  bad({ why: 'x', rows: [ROW({ host: 'jobs.lever.co' })] }, /host only goes with exa-search/);
  bad({ why: 'x', rows: [{ tool: 'exa-search', query: 'a', host: [], why: 'w' }] }, /host is one host name/);
  bad({ why: 'x', rows: [{ tool: 'exa-search', query: 'a', host: Array.from({ length: 21 }, (_, i) => `h${i}.test`), why: 'w' }] }, /more than 20 hosts/);
  bad({ why: 'x', rows: [{ tool: 'exa-search', query: 'a', host: ['boards', ...Array.from({ length: 17 }, (_, i) => `h${i}.test`)], why: 'w' }] }, /more than 20 hosts/);
  bad({ why: 'x', rows: [ROW({ remote: 'yes' })] }, /remote must be true or false/);
  bad({ why: 'x', rows: [ROW({ country: 'canada' })] }, /two-letter country code/);
  bad({ why: 'x', rows: [{ tool: 'exa-search', query: 'a', country: 'ca', why: 'w' }] }, /country only goes with openwebninja-jsearch/);
  bad({ why: 'x', rows: [ROW({ why: '' })] }, /rows\[0\]\.why is one short line/);
  bad({ why: 'x', rows: [ROW({ budget: 5 })] }, /budget is not a field of a row/);
  bad({ why: 'x', companies: [{ name: '' }] }, /companies\[0\] must be a company name/);
  bad({ why: 'x', words: { place: ['x'] } }, /words: the words file needs at least one title word/);
  bad({ why: 'x', hnWords: [] }, /hnWords holds no search word/);
  bad({ why: 'x', last: 'yes' }, /last must be true or false/);
  const ok = eng.validateRowsFile({ why: 'first batch', rows: [ROW({ remote: true, country: 'CA' }), { tool: 'exa-search', query: 'go engineer', host: ['boards', 'myworkdayjobs.com'], why: 'two host groups' }], companies: ['Clio', { name: 'Faire', board: 'greenhouse:faire' }], words: { title: ['Backend'], place: ['toronto'] }, hnWords: ['golang, kubernetes'] });
  assert.equal(ok.faults, undefined, JSON.stringify(ok));
  assert.deepEqual(ok.plan.rows.map((r) => [r.tool, r.remote, r.country, r.hosts]), [['openwebninja-jsearch', true, 'ca', []], ['exa-search', false, null, ['boards', 'myworkdayjobs.com']]]);
  assert.deepEqual(ok.plan.hnWords, ['golang', 'kubernetes']);
  assert.equal(ok.plan.stop, false);
  assert.equal(eng.validateRowsFile({ why: 'enough' }).plan.stop, true, 'no rows and no companies is a stop');
  assert.equal(eng.validateRowsFile({ why: 'enough', rows: [], companies: [] }).plan.stop, true);
  assert.equal(eng.validateRowsFile({ why: 'x', companies: ['Clio'] }).plan.stop, false, 'a company alone is a plan');
});

test('J search rows: a bad file changes nothing and exits 2; a good file is stored; a repeated row is not stored again', () => {
  reset();
  runJobs(home, ['profile', 'set', JSON.stringify(profile)]);
  const f = path.join(home, 'rows.json');
  fs.writeFileSync(f, JSON.stringify({ why: 'x', rows: [ROW({ tool: 'nope' })] }));
  const r = runJobs(home, ['search', 'rows', '--file', f]);
  assert.equal(r.code, 2);
  assert.match(r.json.error, /not stored: rows\[0\]\.tool must be one of/);
  assert.equal(store.loadState().search.plan, null);
  assert.equal(runJobs(home, ['search', 'rows']).code, 2);
  fs.writeFileSync(f, '{ not json');
  assert.match(runJobs(home, ['search', 'rows', '--file', f]).json.error, /not JSON/);
  fs.writeFileSync(f, JSON.stringify({ why: 'first batch', rows: [ROW(), ROW({ query: 'backend engineer Toronto go', tool: 'exa-search', host: 'boards' })], companies: ['Clio'] }));
  const ok = runJobs(home, ['search', 'rows', '--file', f]);
  assert.equal(ok.code, 0, ok.stdout);
  assert.deepEqual([ok.json.added, ok.json.duplicates, ok.json.companies, ok.json.rows, ok.json.stopped], [2, 0, 1, 2, false]);
  const again = runJobs(home, ['search', 'rows', '--file', f]);
  assert.deepEqual([again.json.added, again.json.duplicates, again.json.rows], [0, 2, 2]);
  const st = store.loadState();
  assert.deepEqual(st.search.rows.map((x) => [x.id, x.tool, x.lastRun]), [['r1', 'openwebninja-jsearch', null], ['r2', 'exa-search', null]]);
  assert.equal(st.search.plan.batches, 2);
  assert.ok(st.runs.some((x) => x.kind === 'search_writer'), 'the writer step is logged');
  fs.writeFileSync(f, JSON.stringify({ why: 'enough' }));
  const stop = runJobs(home, ['search', 'rows', '--file', f]);
  assert.equal(stop.json.stopped, true);
  assert.match(stop.json.next, /stop recorded/);
});

// ---- the facts ----------------------------------------------------------------------------------------------------------------
test('J search facts: the note, the number, the places, the jobs seen, and each row and source with its counts', async () => {
  reset();
  runJobs(home, ['profile', 'set', JSON.stringify(profile)]);
  prefs.setNote('Go backend, Toronto or remote Canada. Never fintech.');
  runJobs(home, ['rules', 'add', '--effect', 'period_max', '--value', '3', '--words', 'three a day']);
  await plan([ROW(), ROW({ query: 'backend engineer go', tool: 'exa-search', host: 'boards' })]);
  const job = (key, by, over = {}) => mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${key}`, foundBy: by, status: 'reviewed', ...over });
  store.updateState((s) => {
    for (const j of [job(1, 'r1', { fit: 90, mark: 'fit' }), job(2, 'r1', { fit: 70, mark: 'possible' }), job(3, 'r2', { fit: 95, mark: 'fit' }), job(4, 'sweep', { fit: 80, mark: 'fit' }), job(5, 'hn', { status: 'skipped' }), job(6, 'r2', { status: 'new' })]) s.jobs[j.key] = j;
    s.search.rows[0].lastRun = { at: new Date(NOW).toISOString(), status: 'ok', found: 18, new: 12, posts: 0 };
    s.search.rows[0].runs = 1;
  });
  const r = runJobs(home, ['search', 'facts']);
  assert.equal(r.code, 0, r.stdout);
  const f = r.json;
  assert.equal(f.note, 'Go backend, Toronto or remote Canada. Never fintech.');
  assert.equal(f.number.daily, 3);
  assert.deepEqual([f.person.role, f.person.places, f.jobsSeen], ['backend engineer', ['Toronto'], 6]);
  assert.deepEqual(f.counts, { fit: 3, possible: 1, awaitingCheck: 1, fitThisPeriod: f.counts.fitThisPeriod });
  const [a, b] = f.rows;
  assert.deepEqual([a.id, a.found, a.fit, a.possible, a.lastRun.found, a.lastRun.new], ['r1', 2, 1, 1, 18, 12]);
  assert.deepEqual([b.id, b.host, b.found, b.fit, b.possible, b.lastRun], ['r2', ['boards'], 2, 1, 0, null]);
  assert.deepEqual([f.sweep.found, f.sweep.fit, f.hn.found, f.hn.fit], [1, 1, 1, 0]);
  assert.equal(f.writer.why, 'running', 'the rows have not run: the writer is not called again');
  assert.equal(runJobs(home, ['search', 'facts']).code, 0);
  store.updateState((s) => { s.profile = undefined; });
});

// ---- the writer's hand-out ---------------------------------------------------------------------------------------------------
const items = (st, now = NOW, p = profile) => work.buildWorkList(st, empty, now, p).items.filter((i) => i.reason === 'search_due');
const markRun = (at = NOW) => store.updateState((s) => { for (const r of s.search.rows) { r.lastRun = { at: new Date(at).toISOString(), status: 'ok', found: 5, new: 5 }; r.lastOkAt = r.lastRun.at; r.runs = (r.runs || 0) + 1; } s.search.engine.lastRunAt = new Date(at).toISOString(); });

test('search_due is the writer: one sonnet step at medium effort, due first, after the check of a batch, and not before', async () => {
  reset();
  const [first] = items(store.loadState());
  assert.equal(first.title, 'Search writer');
  assert.equal(first.why, 'first');
  assert.match(first.gate, /one Agent with `model: "sonnet"` and effort `medium`/);
  assert.match(first.gate, /J search facts/);
  assert.match(first.gate, /J search rows --file/);
  const skill = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'SKILL.md'), 'utf8');
  assert.match(skill, /search writer `sonnet` \(effort `medium`\)/, 'gate 10 pins the writer like it pins the check');
  assert.ok(skill.length < 10000, `SKILL.md is ${skill.length} characters`);
  await plan([ROW()]);
  assert.equal(items(store.loadState()).length, 0, 'the rows have not run: nothing to hand out');
  markRun();
  store.updateState((s) => { s.jobs['https://boards.greenhouse.io/acme/jobs/7'] = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/7', status: 'new', foundBy: 'r1' }); });
  assert.equal(items(store.loadState()).length, 0, 'a job waits for the check: not yet');
  store.updateState((s) => { s.jobs['https://boards.greenhouse.io/acme/jobs/7'].status = 'reviewed'; s.jobs['https://boards.greenhouse.io/acme/jobs/7'].mark = 'fit'; });
  const [again] = items(store.loadState());
  assert.equal(again.why, 'batch', 'after the check the writer comes again with the counts');
  assert.notEqual(again.rv, first.rv, 'a new version for the watcher: it wakes once more');
  // the writer says stop: nothing more in this period
  await seedPlan({ why: 'enough' }, { now: NOW + 2 * MIN, profile });
  assert.equal(items(store.loadState(), NOW + 3 * MIN).length, 0);
  assert.equal(store.loadState().search.plan.stopped, true);
});

test('the writer plans again when the note changes, and on a day that ended short of the number; not when the number was met', async () => {
  reset();
  prefs.setNote('Backend in Toronto.');
  const overlay = { rules: [{ id: 'r', effect: 'period_max', value: 2, words: 'two a day', date: '2026-11-30' }], lessons: [] };
  const wl = (st, now) => work.buildWorkList(st, overlay, now, profile).items.filter((i) => i.reason === 'search_due');
  await seedPlan({ rows: [ROW()], why: 'first' }, { now: NOW, profile, overlay });
  markRun();
  store.updateState((s) => { s.jobs['https://boards.greenhouse.io/acme/jobs/1'] = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/1', status: 'reviewed', mark: 'fit', fit: 90, foundBy: 'r1', firstSeen: new Date(NOW).toISOString() }); });
  await seedPlan({ why: 'enough' }, { now: NOW, profile, overlay });
  // the next day: the day ended with 1 fit job and the number is 2: short, so the writer plans again
  assert.equal(wl(store.loadState(), NOW + 26 * 3600000)[0].why, 'short');
  store.updateState((s) => { s.jobs['https://boards.greenhouse.io/acme/jobs/2'] = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/2', status: 'reviewed', mark: 'fit', fit: 80, foundBy: 'r1', firstSeen: new Date(NOW + MIN).toISOString() }); });
  assert.equal(wl(store.loadState(), NOW + 26 * 3600000).length, 0, 'the number was met: no writer call, the saved rows run again');
  // a possible job does not count toward the number
  store.updateState((s) => { s.jobs['https://boards.greenhouse.io/acme/jobs/2'].mark = 'possible'; });
  assert.equal(wl(store.loadState(), NOW + 26 * 3600000).length, 1);
  // the note changed: due, even on a day that met the number
  store.updateState((s) => { s.jobs['https://boards.greenhouse.io/acme/jobs/2'].mark = 'fit'; });
  prefs.setNote('Backend in Toronto, and platform roles.');
  assert.equal(wl(store.loadState(), NOW + 26 * 3600000)[0].why, 'note');
  // in a later period, after the writer ran there, the next batch is skipped once the day's fit jobs meet the number
  const later = NOW + 26 * 3600000;
  await seedPlan({ rows: [ROW({ query: 'platform engineer toronto' })], why: 'note changed' }, { now: later, profile, overlay });
  markRun(later);
  store.updateState((s) => { for (const k of [3, 4]) s.jobs[`https://boards.greenhouse.io/acme/jobs/${k}`] = mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${k}`, status: 'reviewed', mark: 'fit', fit: 80, foundBy: 'r2', firstSeen: new Date(later + 1000).toISOString() }); });
  assert.equal(wl(store.loadState(), later + 10 * MIN).length, 0, 'the day already has the number');
  prefs.setNote('Backend in Toronto.');
});

// ---- each row has its own look-back and its own remote flag ----------------------------------------------------------------
test('each row runs with its own since and remote flag: a month first, then from its last good run, and the search clock is not reset by an ingest', async () => {
  reset();
  await plan([ROW({ remote: true, query: 'backend engineer go remote canada', country: 'ca' }), ROW({ remote: false }), { tool: 'anyapi-x-search', query: 'hiring golang toronto', why: 'posts' }]);
  const f1 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000a1'), jsearchRun(), jsearchSpec('00000000-0000-4000-8000-0000000000a2'), jsearchRun(), spec('00000000-0000-4000-8000-0000000000a3', 'api.getanyapi.com'), run('api.getanyapi.com', { output: { found: true, data: { items: [] } } })] });
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f1), now: NOW });
  const inputs = f1.calls().filter((c) => c.id).map((c) => c.input);
  assert.deepEqual(inputs[0], { query: 'backend engineer go remote canada', num_pages: 3, date_posted: 'month', work_from_home: true, country: 'ca' }, 'the remote row asks for remote jobs, with its country');
  assert.deepEqual(inputs[1], { query: 'backend engineer jobs in toronto', num_pages: 3, date_posted: 'month' }, 'the city row does not: its jobs are not hidden');
  assert.deepEqual(inputs[2], { query: 'hiring golang toronto since:2026-11-01', queryType: 'Latest' }, 'a month back on the first run');
  const s1 = store.loadState();
  assert.ok(log.filter((l) => l.row).every((l) => l.ok), JSON.stringify(log));
  assert.deepEqual(s1.search.rows.map((r) => [r.runs, r.lastRun.status, r.lastOkAt]), [[1, 'ok', new Date(NOW).toISOString()], [1, 'ok', new Date(NOW).toISOString()], [1, 'ok', new Date(NOW).toISOString()]]);
  assert.equal(s1.routed.lastSearchAt, new Date(NOW).toISOString(), 'one stamp at the end of the run');
  // the next day each row runs again, from its own last good run
  const f2 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000b1'), jsearchRun(), jsearchSpec('00000000-0000-4000-8000-0000000000b2'), jsearchRun(), spec('00000000-0000-4000-8000-0000000000b3', 'api.getanyapi.com'), run('api.getanyapi.com', { output: { found: true, data: { items: [] } } })] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f2), now: NOW + 26 * 3600000 });
  const next = f2.calls().filter((c) => c.id).map((c) => c.input);
  assert.equal(next[0].date_posted, '3days', 'two days at most since the last good run, not a month');
  assert.equal(next[2].query, 'hiring golang toronto since:2026-12-01');
  assert.equal(store.loadState().search.rows[0].runs, 2);
  // an ingest that carries noClock leaves the search clock where it is
  const before = store.loadState().routed.lastSearchAt;
  await ing.ingest({ obj: { need: 'web_search', status: 'fulfilled', query: { role: 'a', place: '', remote: false, since: null }, results: [{ url: 'https://x.com/a/status/1', snippet: 'we are hiring a backend engineer in Toronto', author: 'a' }] }, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW + 40 * 3600000, noClock: true });
  assert.equal(store.loadState().routed.lastSearchAt, before);
});

test('a failed row is marked run and held with its reason: it is not sent again in the same day, and its look-back stays from the last good run', async () => {
  reset();
  await plan([ROW()]);
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000c1'), { status: 'failed', reason: 'the seller answered 503' }] });
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.deepEqual(log.filter((l) => l.row).map((l) => [l.ok, l.status]), [[false, 'failed']]);
  const row = store.loadState().search.rows[0];
  assert.deepEqual([row.lastRun.status, row.lastOkAt, row.runs], ['failed', null, 1]);
  assert.ok(store.loadState().held.some((h) => /routed:job_postings: failed/.test(h.detail)));
  const g = fake({ answers: [] });
  assert.equal((await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(g), now: NOW + 10 * MIN })).some((l) => l.row), false);
  assert.equal(g.calls().length, 0);
});

test('one retry on a 429 answer, with a fresh spec; no retry on another status', async () => {
  const need = { kind: 'job_postings', tool: 'openwebninja-jsearch', text: null, fields: { query: 'backend engineer jobs in toronto', days: 3 }, query: { role: 'b', place: '', remote: false, since: null } };
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000d1'), { status: 'failed', reason: 'the provider answered 429: too many requests' }, jsearchSpec('00000000-0000-4000-8000-0000000000d2'), jsearchRun()] });
  const [r] = await router.runRound([need], { client: client(f) });
  assert.equal(r.ok, true, JSON.stringify(r));
  const calls = f.calls();
  assert.deepEqual(calls.map((c) => (c.tool ? 'spec' : 'run')), ['spec', 'run', 'spec', 'run']);
  assert.notEqual(calls[1].id, calls[3].id, 'an offer pays once: the second run has its own');
  const twice = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000d3'), { status: 'failed', reason: '429' }, jsearchSpec('00000000-0000-4000-8000-0000000000d4'), { status: 'failed', reason: 'again 429' }] });
  const [r2] = await router.runRound([need], { client: client(twice) });
  assert.equal(r2.ok, false);
  assert.equal(twice.calls().length, 4, 'one retry and no more');
  const other = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000d5'), { status: 'failed', reason: 'upstream answered http 500' }] });
  await router.runRound([need], { client: client(other) });
  assert.equal(other.calls().length, 2, 'a 500 is not retried');
});

// ---- posts and pages with no company go to the post review ----------------------------------------------------------------
test('X posts, LinkedIn posts and pages that a search found with no company go to post_review, tagged with their row; board links are read on the board', async () => {
  reset();
  await plan([{ tool: 'anyapi-x-search', query: 'hiring golang toronto', why: 'posts' }, { tool: 'anyapi-linkedin-search-posts', query: 'hiring backend engineer toronto', why: 'posts' }, { tool: 'exa-search', host: ['myworkdayjobs.com'], query: 'backend engineer toronto', why: 'other hosts' }]);
  const xres = { output: { found: true, data: { items: [{ id: '1', text: 'We are hiring a backend engineer in Toronto. Apply: https://t.co/abc', url: 'https://x.com/founder/status/1', authorUsername: 'founder', createdUtc: 1795567571 }] } } };
  const lres = { output: { found: true, data: { posts: [{ id: '2', url: 'https://www.linkedin.com/posts/someone_activity-2', text: 'We are hiring a Go engineer, Toronto.', authorUrl: 'https://www.linkedin.com/in/someone/', createdUtc: 1795567571 }] } } };
  const eres = { results: [{ title: 'Senior Backend Engineer - Acme - Workday', url: 'https://acme.wd1.myworkdayjobs.com/en-US/careers/job/Toronto/Senior-Backend-Engineer_R1', publishedDate: '2026-11-28T00:00:00Z', highlights: ['Build services in Go.', 'Toronto'] }, { title: 'Backend Engineer', url: 'https://jobs.lever.co/acme/abc-9', highlights: [] }] };
  const f = fake({ answers: [spec('00000000-0000-4000-8000-0000000000e1', 'api.getanyapi.com'), run('api.getanyapi.com', xres), spec('00000000-0000-4000-8000-0000000000e2', 'api.getanyapi.com'), run('api.getanyapi.com', lres), spec('00000000-0000-4000-8000-0000000000e3', 'api.exa.ai'), run('api.exa.ai', eres)] });
  const lever = [{ id: 'abc-9', text: 'Backend Engineer', categories: { location: 'Toronto', commitment: 'Full-time' }, createdAt: NOW, workplaceType: 'onsite' }];
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({ 'https://api.lever.co/v0/postings/acme': lever }), client: client(f), now: NOW });
  assert.ok(log.filter((l) => l.row).every((l) => l.ok), JSON.stringify(log));
  const st = store.loadState();
  assert.deepEqual(st.posts.map((p) => [p.source, p.foundBy]).sort(), [['linkedin', 'r2'], ['web', 'r3'], ['x', 'r1']]);
  const web = st.posts.find((p) => p.source === 'web');
  assert.match(web.text, /Senior Backend Engineer - Acme - Workday\nBuild services in Go\. Toronto/);
  assert.deepEqual(st.posts.find((p) => p.source === 'x').links, ['https://t.co/abc'], 'the links of the post text are kept for the code that reads board links');
  assert.equal(Object.values(st.jobs).filter((j) => j.foundBy === 'r3').length, 1, 'the Lever link was read on its board');
  const wl = work.buildWorkList(st, empty, NOW, profile);
  assert.equal(wl.items.filter((i) => i.reason === 'post_review').length, 1, 'one batch for the three posts');
  assert.match(wl.items.find((i) => i.reason === 'post_review').gate, /X, LinkedIn, Hacker News, or a page a search row found/);
  // the check makes the job record from a post: the job keeps the row that found the post
  const postUrl = web.url;
  const out = await ing.ingest({ obj: { need: 'hn_hiring_posts', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, batch: [postUrl], outcomes: [{ url: postUrl, outcome: 'job' }], postings: [{ title: 'Senior Backend Engineer', employer: 'Acme', city: 'Toronto', region: '', country: 'CA', employmentType: '', remote: false, postedAt: null, salary: null, applyLinks: [{ url: postUrl, publisher: 'Workday' }], description: 'Build services in Go.', sourceUrl: postUrl }] }, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  assert.equal(out.added, 1);
  assert.equal(Object.values(store.loadState().jobs).find((j) => j.company === 'Acme' && j.title === 'Senior Backend Engineer').foundBy, 'r3');
});

// ---- a job from two rows is stored once ---------------------------------------------------------------------------------------
test('a job that two rows found is stored one time: it keeps the first row and names the other', async () => {
  reset();
  const gh = { jobs: [{ id: 5, title: 'Backend Engineer', company_name: 'Acme', location: { name: 'Toronto, ON' }, first_published: '2026-11-28T00:00:00Z', content: 'Build things in Go.' }] };
  const f = fakeFetch({ 'https://boards-api.greenhouse.io/v1/boards/acme': gh });
  const file = (row) => ({ need: 'web_search', status: 'fulfilled', query: { role: 'x', place: '', remote: false, since: null }, results: [{ url: 'https://boards.greenhouse.io/acme/jobs/5', title: 'Backend Engineer' }] });
  const a = await ing.ingest({ obj: file('r1'), state: store.loadState(), profile, overlay: empty, fetch: f, now: NOW, foundBy: 'r1', noClock: true });
  const b = await ing.ingest({ obj: file('r2'), state: store.loadState(), profile, overlay: empty, fetch: f, now: NOW + MIN, foundBy: 'r2', noClock: true });
  assert.deepEqual([a.added, b.added], [1, 0]);
  const jobs = Object.values(store.loadState().jobs);
  assert.equal(jobs.length, 1);
  assert.deepEqual([jobs[0].foundBy, jobs[0].alsoFoundBy], ['r1', ['r2']]);
});

// ---- the list ------------------------------------------------------------------------------------------------------------------
test('possible jobs show after the fit jobs, and the report says they do not count toward the number', () => {
  reset();
  const j = (n, mark, fit) => mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${n}`, status: 'reviewed', mark, fit, title: `Role ${n}` });
  store.updateState((s) => { for (const x of [j(1, 'possible', 99), j(2, 'fit', 80), j(3, 'fit', 91)]) s.jobs[x.key] = x; });
  const st = store.loadState();
  assert.deepEqual(Object.values(st.jobs).sort(store.byMarkThenScore).map((x) => x.title), ['Role 3', 'Role 2', 'Role 1']);
  assert.equal(eng.fitCount(st, 0), 2, 'a possible job is not counted');
  assert.match(report.renderReport(st, empty, { now: NOW, profile, short: true }), /2 fit and 1 possible job: possible jobs come after the fit jobs and do not count toward your number\./);
});

// ---- the daily rerun ------------------------------------------------------------------------------------------------------------
test('a later day: the saved rows and words run again with no writer, and a posting that was seen is not checked again', async () => {
  reset();
  await plan([ROW()], { words: { title: ['backend'], place: ['toronto'] } });
  markRun();
  store.updateState((s) => { s.search.engine.sweepKey = eng.sweepKey(s.search.plan.words); });
  const later = NOW + 26 * 3600000;
  assert.equal(items(store.loadState(), later).length, 0, 'no writer: the note is the same and the number is not set');
  const w = eng.engineWork(store.loadState(), ctx(later));
  assert.deepEqual([w.replay, w.rows.length, w.sweep, w.companies.length], [true, 1, true, 0]);
  assert.equal(eng.engineWork(store.loadState(), ctx(NOW + 10 * MIN)).any, false, 'not the same day');
  // the run: the row runs with its own look-back and the posting is the one that is stored already
  const lever = [{ id: 'abc-9', text: 'Backend Engineer', categories: { location: 'Toronto', commitment: 'Full-time' }, createdAt: NOW, workplaceType: 'onsite' }];
  const result = { status: 'OK', data: { jobs: [{ job_id: 'j1', job_title: 'Backend Engineer', employer_name: 'Acme', job_apply_link: 'https://jobs.lever.co/acme/abc-9', job_city: 'Toronto', job_country: 'CA', job_is_remote: false, job_posted_at_datetime_utc: '2026-11-30T10:00:00Z', job_description: 'Go services', apply_options: [{ publisher: 'Lever', apply_link: 'https://jobs.lever.co/acme/abc-9' }] }] } };
  const answers = () => [jsearchSpec(`00000000-0000-4000-8000-00000000${Math.floor(Math.random() * 9000 + 1000)}`), { ...jsearchRun(), result: JSON.stringify(result) }];
  const fetch = fakeFetch({ 'https://api.lever.co/v0/postings/acme': lever, 'https://raw.githubusercontent.com': 404, 'https://storage.stapply.ai': 404 });
  const first = await routed.routedRounds({ profile, fetch, client: client(fake({ answers: answers() })), now: later });
  assert.ok(first.some((l) => l.row && l.ok && l.added === 1), JSON.stringify(first));
  const newJobs = () => work.buildWorkList(store.loadState(), empty, later, profile).items.filter((i) => i.reason === 'new_job').length;
  assert.equal(newJobs(), 1);
  assert.equal(store.loadState().search.rows[0].runs, 2);
  assert.ok(store.loadState().search.engine.sweepKey);
  // the day after that: the same posting comes back and is not a new job to check
  store.updateState((s) => { for (const j of Object.values(s.jobs)) { j.status = 'reviewed'; j.reviewedHash = j.hash; j.mark = 'fit'; j.fit = 80; } });
  const next = later + 26 * 3600000;
  const second = await routed.routedRounds({ profile, fetch, client: client(fake({ answers: answers() })), now: next });
  assert.ok(second.some((l) => l.row && l.ok && l.added === 0), JSON.stringify(second));
  assert.equal(work.buildWorkList(store.loadState(), empty, next, profile).items.filter((i) => i.reason === 'new_job').length, 0, 'only new postings go to the check');
  assert.equal(Object.keys(store.loadState().jobs).length, 1);
});

// ---- the free sources first -------------------------------------------------------------------------------------------------------
test('the run goes in the order that puts the free sources first, and a source that fails does not stop the next', async () => {
  reset();
  await plan([ROW()], { companies: ['Nowhere Inc'], words: { title: ['backend'], place: ['toronto'] }, hnWords: ['golang'] });
  const p = { ...profile, hn: undefined };
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000f1'), jsearchRun()] });
  const log = await routed.routedRounds({ profile: p, fetch: fakeFetch({}), client: client(f), now: NOW });
  const order = log.map((l) => l.source || (l.row ? 'row' : l.need));
  assert.deepEqual(order.slice(0, 3), ['boards_add', 'sweep', 'hn'], JSON.stringify(log));
  assert.equal(order.at(-1), 'row', 'the paid rows come last');
  const st = store.loadState();
  assert.deepEqual(st.search.engine.companiesDone, ['nowhere inc']);
  assert.equal(st.search.engine.noBoard.length, 1, 'a name with no board is listed, not retried');
  assert.ok(st.search.engine.sweepKey && st.search.engine.hnKey);
  assert.equal(eng.pendingRun(st).any, false);
  assert.equal(st.search.rows[0].runs, 1, 'the row ran although the hn read failed');
});
