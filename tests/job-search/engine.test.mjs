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
const bs = await import(`${S}boardsearch.mjs`);
const boardsLib = await import(`${S}boards.mjs`);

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
  assert.deepEqual(ok.plan.drop, []);
  assert.equal(eng.validateRowsFile({ why: 'enough' }).faults, undefined, 'a file with no rows and no companies is a valid file: the stop rule is applied when it is stored');
  bad({ why: 'x', drop: ['4'] }, /drop must be a list of row ids/);
  // the person's own name, email and phone are never a search word
  const me = eng.personalOf({ facts: { first_name: 'Jane', last_name: 'Doe', email: 'Jane.Doe@mail.test', phone: '+1 (416) 555-0100' } });
  assert.deepEqual(me.map((x) => x.label), ['name', 'email', 'phone']);
  const refuse = (file, re) => { const v = eng.validateRowsFile(file, me); assert.ok(v.faults, JSON.stringify(file)); assert.match(v.faults.join('; '), re); };
  refuse({ why: 'x', rows: [ROW(), ROW({ query: 'jane doe backend engineer' })] }, /rows\[1\]\.query holds the person's name: a row names no one/);
  refuse({ why: 'x', rows: [ROW({ query: 'jane.doe@mail.test golang' })] }, /rows\[0\]\.query holds the person's email/);
  refuse({ why: 'x', rows: [ROW({ query: 'go 4165550100' })] }, /holds the person's phone/);
  refuse({ why: 'x', companies: ['Jane Doe Consulting'] }, /companies\[0\] holds the person's name/);
  refuse({ why: 'x', words: { title: ['jane doe'] } }, /words holds the person's name/);
  refuse({ why: 'x', hnWords: ['jane.doe@mail.test'] }, /hnWords holds the person's email/);
  assert.equal(eng.validateRowsFile({ why: 'x', rows: [ROW({ query: 'jane backend engineer' })] }, me).faults, undefined, 'a first name alone is not the person');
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
  assert.deepEqual([again.json.stopped, again.json.nothingNew], [true, true], 'a file that adds nothing new is a stop');
  assert.match(again.json.next, /adds nothing new, so it is a stop/);
  fs.writeFileSync(f, JSON.stringify({ why: 'words only', words: { title: ['backend'], place: ['toronto'] } }));
  const wordsOnly = runJobs(home, ['search', 'rows', '--file', f]);
  assert.deepEqual([wordsOnly.json.words, wordsOnly.json.stopped], [true, false], 'new words alone are not a stop: code runs them and the writer comes back');
  fs.writeFileSync(f, JSON.stringify({ why: 'enough' }));
  const stop = runJobs(home, ['search', 'rows', '--file', f]);
  assert.equal(stop.json.stopped, true);
  fs.writeFileSync(f, JSON.stringify({ why: 'drop the second', drop: ['r2', 'r9'] }));
  const bad = runJobs(home, ['search', 'rows', '--file', f]);
  assert.equal(bad.code, 2);
  assert.match(bad.json.error, /drop names r9, which is not a saved row/);
  assert.equal(store.loadState().search.rows.length, 2, 'nothing changed');
  fs.writeFileSync(f, JSON.stringify({ why: 'drop the second', drop: ['r2'] }));
  const dropped = runJobs(home, ['search', 'rows', '--file', f]);
  assert.deepEqual([dropped.json.dropped, dropped.json.stopped, dropped.json.rows], [1, false, 1], 'a drop is a change: the writer is not stopped');
  const after = store.loadState().search;
  assert.deepEqual(after.rows.map((x) => x.id), ['r1']);
  assert.equal(after.dropped[0].id, 'r2', 'the dropped row stays in the history with its counts');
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

const gj = (n, over = {}) => mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${n}`, status: 'reviewed', mark: 'fit', fit: 90, foundBy: 'r1', ...over });
const add = (...jobs) => store.updateState((s) => { for (const j of jobs) s.jobs[j.key] = j; });
const TWO = { rules: [{ id: 'r', effect: 'period_max', value: 2, words: 'two a day', date: '2026-11-30' }], lessons: [] };
const wlTwo = (now) => work.buildWorkList(store.loadState(), TWO, now, profile).items.filter((i) => i.reason === 'search_due');
const LATER = NOW + 26 * 3600000;

test('a day after a short day: the saved rows run first, the check reads the new jobs, and only then the writer is due', async () => {
  reset();
  prefs.setNote('Backend in Toronto.');
  await seedPlan({ rows: [ROW(), ROW({ query: 'backend engineer go', tool: 'exa-search', host: 'boards' })], why: 'first' }, { now: NOW, profile, overlay: TWO });
  markRun();
  add(gj(1, { firstSeen: new Date(NOW).toISOString() }));
  await seedPlan({ why: 'enough' }, { now: NOW + MIN, profile, overlay: TWO });
  // the next day the day before ended with one fit job against two: but the old rows run first, with no writer in the way
  assert.equal(wlTwo(LATER).length, 0, 'the writer waits for the rows of the day');
  const w = eng.engineWork(store.loadState(), ctx(LATER, profile, TWO));
  assert.deepEqual(w.rows.map((r) => r.id), ['r1', 'r2'], 'each saved row that is due runs, old as well as new');
  // the rows ran: the jobs they found wait for the check, and the writer still waits
  markRun(LATER + MIN);
  add(gj(2, { status: 'new', mark: undefined, fit: undefined, firstSeen: new Date(LATER + 2 * MIN).toISOString() }));
  assert.equal(wlTwo(LATER + 5 * MIN).length, 0, 'the new job is not checked yet');
  assert.equal(eng.engineWork(store.loadState(), ctx(LATER + 5 * MIN, profile, TWO)).any, false, 'no row is due twice in a day');
  // the check ran: one fit job today against two: short, so the writer is due now
  store.updateState((s) => { Object.assign(s.jobs['https://boards.greenhouse.io/acme/jobs/2'], { status: 'reviewed', mark: 'fit', fit: 85 }); });
  assert.equal(wlTwo(LATER + 6 * MIN)[0].why, 'short');
  // a second fit job: the number is met, no writer
  add(gj(3, { firstSeen: new Date(LATER + 3 * MIN).toISOString() }));
  assert.equal(wlTwo(LATER + 7 * MIN).length, 0);
  // a possible job does not count toward the number
  store.updateState((s) => { s.jobs['https://boards.greenhouse.io/acme/jobs/3'].mark = 'possible'; });
  assert.equal(wlTwo(LATER + 7 * MIN).length, 1);
  prefs.setNote('Backend in Toronto.');
});

test('with no number set the writer is not called on a later day; a changed note calls it first, before any row is paid again', async () => {
  reset();
  prefs.setNote('Backend in Toronto.');
  await plan([ROW()]);
  markRun();
  await seedPlan({ why: 'enough' }, { now: NOW + MIN, profile });
  assert.equal(items(store.loadState(), LATER).length, 0, 'no number: no writer on a later day');
  assert.equal(eng.engineWork(store.loadState(), ctx(LATER)).rows.length, 1, 'the saved row runs');
  prefs.setNote('Backend in Toronto, and platform roles.');
  assert.equal(items(store.loadState(), LATER)[0].why, 'note');
  assert.equal(eng.engineWork(store.loadState(), ctx(LATER)).any, false, 'the writer comes first: no row is paid before it can drop one');
  // the writer ran in a later period: the next batch is skipped once the day's fit jobs meet the number
  await seedPlan({ rows: [ROW({ query: 'platform engineer toronto' })], why: 'note changed' }, { now: LATER, profile, overlay: TWO });
  markRun(LATER);
  add(gj(3, { foundBy: 'r2', firstSeen: new Date(LATER + 1000).toISOString() }), gj(4, { foundBy: 'r2', firstSeen: new Date(LATER + 2000).toISOString() }));
  assert.equal(wlTwo(LATER + 10 * MIN).length, 0, 'the day already has the number');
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
  assert.deepEqual(s1.search.rows.map((r) => [r.runs, r.lastRun.status, r.lastOkAt]), [[1, 'ok', new Date(NOW).toISOString()], [1, 'ok', new Date(NOW).toISOString()], [1, 'empty', new Date(NOW).toISOString()]]);
  assert.equal(s1.routed.lastSearchAt, new Date(NOW).toISOString(), 'one stamp at the end of the run');
  // the next day each row runs again, from its own last good run
  const f2 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000b1'), jsearchRun(), jsearchSpec('00000000-0000-4000-8000-0000000000b2'), jsearchRun(), spec('00000000-0000-4000-8000-0000000000b3', 'api.getanyapi.com'), run('api.getanyapi.com', { output: { found: true, data: { items: [] } } })] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f2), now: NOW + 26 * 3600000 });
  const next = f2.calls().filter((c) => c.id).map((c) => c.input);
  assert.equal(next[0].date_posted, '3days', 'two days at most since the last good run, not a month');
  assert.equal(next[2].query, 'hiring golang toronto since:2026-11-30', 'one day before the last good run: the dedupe takes the repeats');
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
  store.updateState((s) => { s.search.engine.sweepKey = eng.sweepKey(s.search.plan.words); s.search.engine.sweepAt = new Date(NOW).toISOString(); });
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
  assert.equal(eng.dueNow(st, ctx()).any, false);
  assert.ok(st.search.engine.sweepAt);
  assert.equal(st.search.rows[0].runs, 1, 'the row ran although the hn read failed');
});

// ---- held rows, paused kinds, rows that did not run, the check of what waits -------------------------------------------------------
const cl = (script) => client(fake(script));
const exaSpec = (n) => ({ ...FX['exa-search'].step1.json, id: `00000000-0000-4000-8000-0000000001${n}`, __text: FX['exa-search'].step1.text });

test('a row that failed after a payment is held: it does not run again by itself, the facts show it, and a drop clears it', async () => {
  reset();
  await plan([ROW(), ROW({ query: 'backend engineer go jobs toronto' })]);
  const bad = { ...jsearchRun(), result: '{ not json' };
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000002a1'), bad, jsearchSpec('00000000-0000-4000-8000-0000000002a2'), jsearchRun()] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  const st = store.loadState();
  assert.deepEqual(st.search.rows.map((r) => [r.lastRun.status, r.held && r.held.status]), [['parse_failure', 'parse_failure'], ['ok', undefined]]);
  assert.equal(eng.dueNow(st, ctx(LATER_DAY)).rows.map((r) => r.id).join(), 'r2', 'the held row is not due by itself, not even on a later day');
  const facts = eng.searchFacts(st, profile, empty, LATER_DAY);
  assert.equal(facts.rows[0].held.status, 'parse_failure');
  assert.equal(facts.perPeriod.rows, 1, 'a held row is not in the count of rows that run');
  await seedPlan({ why: 'drop the held row', drop: ['r1'] }, { now: NOW + MIN, profile });
  assert.deepEqual(store.loadState().search.rows.map((r) => r.id), ['r2']);
  assert.equal(eng.searchFacts(store.loadState(), profile, empty, LATER_DAY).dropped[0].id, 'r1');
});
const LATER_DAY = NOW + 26 * 3600000;

test('a saved row with a tool that is gone is held with one report line, and the other rows still run', async () => {
  reset();
  await plan([ROW(), ROW({ query: 'another jobs query' })]);
  store.updateState((s) => { s.search.rows[0].tool = 'retired-tool'; });
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000003a1'), jsearchRun()] });
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.deepEqual(log.filter((l) => l.row).map((l) => [l.row, l.status]), [['r1', 'unknown_tool'], ['r2', 'fulfilled']]);
  const st = store.loadState();
  assert.equal(st.search.rows[0].held.status, 'unknown_tool');
  assert.ok(st.held.some((h) => /row r1 names the tool retired-tool/.test(h.detail)));
});

test('a paid 404 holds the later rows of that kind for the period, as their own status; the writer is not held in running, and the next period asks again', async () => {
  reset();
  await plan([{ tool: 'exa-search', query: 'one', host: 'boards', why: 'a' }, { tool: 'exa-search', query: 'two', host: 'boards', why: 'b' }, { tool: 'exa-search', query: 'three', why: 'c' }]);
  const f = fake({ answers: [exaSpec(1), { status: 'failed', reason: 'upstream answered http 404' }] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  let st = store.loadState();
  assert.deepEqual(st.search.rows.map((r) => r.lastRun.status), ['failed', 'paid_404', 'paid_404']);
  assert.equal(eng.dueNow(st, ctx(NOW + 5 * MIN)).rows.length, 0, 'nothing is left pending');
  assert.equal(eng.writerDue(st, ctx(NOW + 5 * MIN)).why, 'batch', 'the writer is not held in running');
  // the pause ends with the period: the next day each row asks again
  assert.equal(st.search.rows[0].held.status, 'failed', 'the row that got the 404 was paid: it is held');
  const g = fake({ answers: [exaSpec(2), run('api.exa.ai', { results: [] }), exaSpec(3), run('api.exa.ai', { results: [] })] });
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(g), now: LATER_DAY });
  assert.deepEqual(log.filter((l) => l.row).map((l) => l.status), ['empty', 'empty']);
});

test('a parked or left job is not waiting for the check, so it does not hold the writer in running', async () => {
  reset();
  await plan([ROW()]);
  markRun();
  add(gj(1, { status: 'new', mark: undefined, fit: undefined, parked: { key: 'k', reasons: ['injection_suspected'] } }), gj(2, { status: 'new', mark: undefined, fit: undefined, left: { reason: 'not_a_job' } }));
  assert.equal(eng.writerDue(store.loadState(), ctx(NOW + MIN)).why, 'batch');
  add(gj(3, { status: 'new', mark: undefined, fit: undefined }));
  assert.equal(eng.writerDue(store.loadState(), ctx(NOW + MIN)).why, 'running');
});

test('a row that failed before any payment did not run: it stays due after a few minutes, with its reason, and does not hold the writer', async () => {
  reset();
  await plan([ROW()]);
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: new router.RouterClient({ bin: null }), now: NOW });
  assert.deepEqual(log.filter((l) => l.row).map((l) => l.status), ['tenjin_missing']);
  let st = store.loadState();
  assert.equal(st.search.rows[0].lastRun, null);
  assert.equal(st.search.rows[0].retry.status, 'tenjin_missing');
  assert.equal(eng.searchFacts(st, profile, empty, NOW).rows[0].notRun.status, 'tenjin_missing', 'the facts show why');
  assert.ok(st.held.some((h) => /routed:job_postings: tenjin_missing/.test(h.detail)), 'one report line');
  assert.equal(eng.dueNow(st, ctx(NOW + 5 * MIN)).rows.length, 0, 'not before a few minutes');
  assert.equal(eng.dueNow(st, ctx(NOW + 11 * MIN)).rows.length, 1);
  assert.equal(eng.writerDue(st, ctx(NOW + 11 * MIN)).why, 'batch', 'the writer is not held');
  // a spec step that fails is the same: nothing was paid
  const f = fake({ answers: [{ status: 'failed', reason: 'the router is down' }] });
  const l2 = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW + 11 * MIN });
  assert.equal(l2.filter((l) => l.row)[0].ok, false);
  assert.equal(store.loadState().search.rows[0].lastRun, null);
});

// ---- the saved rows cost, shown from the real rows ----------------------------------------------------------------------------------
test('the pace line and the report show the saved rows that run in a period and what one period costs, from the real rows and prices', async () => {
  reset();
  await plan([ROW(), { tool: 'exa-search', query: 'q', host: 'boards', why: 'w' }, { tool: 'anyapi-x-search', query: 'hiring go', why: 'w' }, ROW({ query: 'held one' })]);
  store.updateState((s) => { s.search.rows[3].held = { status: 'parse_failure', at: 'x' }; });
  const st = store.loadState();
  assert.equal((await import(`${S}prices.mjs`)).rowsCostCents(st.search.rows.filter((r) => !r.held)), 0.9, '0.3 + 0.4 + 0.2');
  assert.equal(work.tenjinOffer('daily_search', { ...st, tenjin: { status: 'missing' } }).split('\n').at(-1).slice(0, 80), 'The 3 saved search rows run again once a day, about 0.9¢ for each time, plus any l'.slice(0, 80));
  assert.match(report.renderReport(st, empty, { now: NOW, profile, short: true }), /The 3 saved search rows run again once a day, about 0\.9¢ for each time\./);
  assert.equal(eng.searchFacts(st, profile, empty, NOW).perPeriod.cents, 0.9);
});

// ---- the sweep goes on where it stopped --------------------------------------------------------------------------------------------
test('a board read in this period for the same words is not read again: a stopped sweep goes on where it stopped', async () => {
  const bs = await import(`${S}boardsearch.mjs`);
  reset();
  const read = [];
  const ok = (name) => ({ ok: true, status: 200, json: async () => ({ jobs: [{ id: 1, title: 'Backend Engineer', company_name: name, location: { name: 'Toronto' }, first_published: '2026-11-28T00:00:00Z', content: 'text' }] }), text: async () => '' });
  const fetch = async (url) => { read.push(url); if (/boards-api/.test(url)) return ok('Acme'); return { ok: false, status: 404, json: async () => ({}), text: async () => '' }; };
  const words = { title: ['backend'], place: ['toronto'] };
  store.updateState((s) => { s.search.boards.push({ name: 'Acme', ats: 'greenhouse', token: 'acme', region: 'us', from: 'model', lastRead: null }, { name: 'Beta', ats: 'greenhouse', token: 'beta', region: 'us', from: 'model', lastRead: null }); });
  // the first run reads only the first board before it is stopped (one batch of one)
  const first = await bs.runBoxSweep({ state: store.loadState(), profile, overlay: empty, words, fetch, now: NOW, zstd: false, batchSize: 1, onBatch: (part) => { store.updateState((st) => bs.persistBox(st, part)); if (part.entries.length) throw new Error('stopped'); } }).catch((e) => e.message);
  assert.equal(first, 'stopped');
  const boardCalls = () => read.filter((u) => /boards-api/.test(u)).length;
  assert.equal(boardCalls(), 1);
  const since = NOW - 3600000;
  const second = await bs.runBoxSweep({ state: store.loadState(), profile, overlay: empty, words, fetch, now: NOW + MIN, zstd: false, skipReadSince: since, onBatch: (part) => store.updateState((st) => bs.persistBox(st, part)) });
  assert.deepEqual([second.skipped, second.boardsRead], [1, 1], 'the board that was read is skipped');
  assert.equal(boardCalls(), 2);
  // other words read it again
  const third = await bs.runBoxSweep({ state: store.loadState(), profile, overlay: empty, words: { title: ['platform'], place: ['toronto'] }, fetch, now: NOW + 2 * MIN, zstd: false, skipReadSince: since, onBatch: () => {} });
  assert.equal(third.skipped, 0);
});

// ---- a kept result is finished at the next start, and its row is marked run before the engine looks -------------------------------
test('a kept paid result with a row id is ingested at the next start, its row is marked run before the plan is read, and nothing is paid again', async () => {
  reset();
  await plan([ROW(), ROW({ query: 'second row jobs' })]);
  const posting = { title: 'Kept Engineer', employer: 'Keptco', employerWebsite: null, city: 'Toronto', region: '', country: 'CA', remote: false, employmentType: '', postedAt: null, salary: null, applyLinks: [{ url: 'https://www.example-jobs.test/kept', publisher: 'X' }], description: 'x', sourceUrl: 'https://www.example-jobs.test/kept' };
  store.updateState((s) => { s.routed.pendingIngest = [{ at: 'a1', kind: 'job_postings', rowId: 'r1', windowDays: 30, ingest: { need: 'job_postings', status: 'fulfilled', query: { role: 'x', place: '', remote: false, since: null }, fullResultPath: '/x', postings: [posting] } }]; });
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000004a1'), jsearchRun()] });
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.ok(log.some((l) => l.status === 'recovered' && l.need === 'job_postings'));
  const st = store.loadState();
  assert.equal(st.jobs['https://www.example-jobs.test/kept'].foundBy, 'r1');
  assert.deepEqual([st.search.rows[0].runs, st.search.rows[0].lastRun.status], [1, 'ok'], 'marked run by the recovery');
  assert.equal(f.calls().filter((c) => c.tool).length, 1, 'only the row that had not run was paid');
  assert.equal(st.routed.pendingIngest.length, 0, 'no mark is left for the next start');
  assert.equal(st.search.rows[1].runs, 1);
});

// ---- what a search that found nothing, and a job from a post, look like -------------------------------------------------------------
test('an X search with no match ("unverified", an empty list) and a LinkedIn search with no match (a 404 with no charge) are runs that found nothing; the LinkedIn 404 starts no pause', async () => {
  reset();
  await plan([{ tool: 'anyapi-x-search', query: 'hiring zzz', why: 'x' }, { tool: 'anyapi-linkedin-search-posts', query: 'hiring qqq', why: 'li' }, { tool: 'anyapi-linkedin-search-posts', query: 'hiring rrr', why: 'li2' }]);
  const emptyX = { status: 'unverified', supplier: 'api.getanyapi.com', cost: ['provider price 0.00146 USD'], result: JSON.stringify({ output: { data: { items: [], nextCursor: null }, found: true } }), reason: 'The result does not satisfy its success schema: /output/data/items must NOT have fewer than 1 items' };
  const no404 = { status: 'failed', reason: 'the seller answered 404: {"error":"the requested resource was not found (no charge)","code":"provider_rejected_request"}' };
  const f = fake({ answers: [spec('00000000-0000-4000-8000-0000000005a1', 'api.getanyapi.com'), emptyX, spec('00000000-0000-4000-8000-0000000005a2', 'api.getanyapi.com'), no404, spec('00000000-0000-4000-8000-0000000005a3', 'api.getanyapi.com'), no404] });
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.deepEqual(log.filter((l) => l.row).map((l) => [l.status, l.ok]), [['empty', true], ['empty', true], ['empty', true]]);
  const st = store.loadState();
  assert.deepEqual(st.search.rows.map((r) => [r.lastRun.status, r.lastRun.found, r.held]), [['empty', 0, undefined], ['empty', 0, undefined], ['empty', 0, undefined]]);
  assert.equal(st.held.some((h) => h.status === 'paid_404'), false, 'a 404 here is not a broken seller: no pause');
  assert.equal(f.calls().filter((c) => c.id).length, 3, 'the second LinkedIn row was still sent');
  assert.equal(eng.searchFacts(st, profile, empty, NOW).rows[0].lastRun.status, 'empty');
});

test('a job that the post review makes from a post carries the post\'s own text, the start and the end, with no model copy', async () => {
  reset();
  const long = `We are hiring a senior backend engineer. ${'Go services and Kubernetes. '.repeat(120)}Pay 180k to 220k, Toronto or remote Canada.`;
  const eres = { results: [{ title: 'Senior Backend Engineer - Acme', url: 'https://acme.wd1.myworkdayjobs.com/en-US/careers/job/R1', highlights: [long] }] };
  await plan([{ tool: 'exa-search', host: ['myworkdayjobs.com'], query: 'backend', why: 'w' }]);
  const f = fake({ answers: [spec('00000000-0000-4000-8000-0000000006a1', 'api.exa.ai'), run('api.exa.ai', eres)] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  const post = store.loadState().posts[0];
  assert.equal(post.text.length, 1000, 'the post review reads the first 1,000 characters');
  assert.ok(post.body.length > 3000 && post.body.length <= 6000, `the whole text stays on the post: ${post.body.length}`);
  const url = post.url;
  await ing.ingest({ obj: { need: 'hn_hiring_posts', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, batch: [url], outcomes: [{ url, outcome: 'job' }], postings: [{ title: 'Senior Backend Engineer', employer: 'Acme', city: 'Toronto', region: '', country: 'CA', employmentType: '', remote: false, postedAt: null, salary: null, applyLinks: [{ url, publisher: 'Workday' }], description: 'A short line from the model.', sourceUrl: url }] }, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  const job = Object.values(store.loadState().jobs).find((j) => j.company === 'Acme');
  assert.ok(job.desc.length > 1900 && job.desc.length <= 2010, `${job.desc.length}`);
  assert.match(job.desc, /^Senior Backend Engineer - Acme We are hiring/);
  assert.match(job.desc, / \.\.\. /, 'a gap between the start and the end');
  assert.match(job.desc, /Pay 180k to 220k, Toronto or remote Canada\.$/, 'the end, where the pay and the place terms are');
  assert.doesNotMatch(job.desc, /A short line from the model/);
});

test('the facts say what the Hacker News numbers count: the jobs made from comments, and the comments that wait for the post review', async () => {
  reset();
  await plan([ROW()]);
  store.updateState((s) => { s.posts = [{ url: 'hn:1', source: 'hn', status: 'new', text: 'a', foundBy: 'hn' }, { url: 'hn:2', source: 'hn', status: 'new', text: 'b', foundBy: 'hn' }]; });
  const f = eng.searchFacts(store.loadState(), profile, empty, NOW);
  assert.deepEqual([f.hn.found, f.hn.waiting], [0, 2]);
});

// ---- the second round of fixes ---------------------------------------------------------------------------------------------------
test('N2: only the exact LinkedIn "no match" answer is empty; a 400 with the same code, and an X answer that is "unverified" with items, hold the row', async () => {
  reset();
  await plan([{ tool: 'anyapi-linkedin-search-posts', query: 'hiring qqq', why: 'a' }, { tool: 'anyapi-x-search', query: 'hiring zzz', why: 'b' }]);
  const bad400 = { status: 'failed', reason: 'the seller answered 400: {"error":"bad input (no charge)","code":"provider_rejected_request"}' };
  const withItems = { status: 'unverified', supplier: 'api.getanyapi.com', cost: ['provider price 0.00146 USD'], result: JSON.stringify({ output: { data: { items: [{ url: 'https://x.com/a/status/1', text: 'hiring' }] }, found: true } }), reason: 'does not satisfy its schema' };
  const f = fake({ answers: [spec('00000000-0000-4000-8000-0000000007a1', 'api.getanyapi.com'), bad400, spec('00000000-0000-4000-8000-0000000007a2', 'api.getanyapi.com'), withItems] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  const st = store.loadState();
  // the 400 has no router field that says nothing was paid (the words "no charge" in its text decide nothing): the fields do not decide,
  // so the row counts as paid and is held; the X answer was paid, so that row is held too
  assert.deepEqual([st.search.rows[0].lastRun.status, st.search.rows[0].held.status], ['failed', 'failed']);
  assert.deepEqual([st.search.rows[1].lastRun.status, st.search.rows[1].held.status], ['unverified', 'unverified']);
  assert.equal(st.search.rows.some((r) => r.lastOkAt), false, 'lastOkAt did not move');
});

test('N4: after the run request was sent, a result that is not a good run holds the row (running with no job, an answer that cannot be read, a failure)', async () => {
  reset();
  await plan([ROW(), ROW({ query: 'second jobs' }), ROW({ query: 'third jobs' })]);
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000008a1'), { ...jsearchRun(), status: 'running' }, jsearchSpec('00000000-0000-4000-8000-0000000008a2'), { ...jsearchRun(), result: JSON.stringify({ data: { nope: 1 } }) }, jsearchSpec('00000000-0000-4000-8000-0000000008a3'), { status: 'failed', reason: 'upstream timeout' }] });
  const c = new router.RouterClient({ bin: f.bin, timeouts: { ...router.TIMEOUTS, shutdown: 300, collect: 20, poll: 5 } });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: c, now: NOW });
  const st = store.loadState();
  assert.ok(st.search.rows.every((r) => r.held), JSON.stringify(st.search.rows.map((r) => [r.lastRun.status, r.held])));
  assert.equal(eng.dueNow(st, ctx(LATER_DAY)).rows.length, 0, 'none is paid again by itself');
});

test('N3: with Hacker News off the words are kept and never due, the facts say so, and the writer is not held in running', async () => {
  reset();
  const p = { ...profile, hn: false };
  await seedPlan({ rows: [ROW()], hnWords: ['golang'], why: 'first' }, { now: NOW, profile: p });
  markRun();
  assert.equal(eng.dueNow(store.loadState(), ctx(NOW + MIN, p)).hn, false);
  assert.equal(eng.writerDue(store.loadState(), ctx(NOW + MIN, p)).why, 'batch');
  assert.match(eng.searchFacts(store.loadState(), p, empty, NOW).hn.off, /Hacker News is off/);
  assert.equal(eng.dueNow(store.loadState(), ctx(NOW + MIN, { ...p, hn: undefined })).hn, true, 'with it on, new words are due');
});

test('N5: a recovered paid result that fails to ingest marks its row ingest_failed and held, and the row is not paid again in the same run', async () => {
  reset();
  await plan([ROW()]);
  const posting = { title: 'K', employer: 'Kco', employerWebsite: null, city: 'Toronto', region: '', country: 'CA', remote: false, employmentType: '', postedAt: null, salary: null, applyLinks: [{ url: 'https://www.example-jobs.test/k', publisher: 'X' }], description: 'x', sourceUrl: 'https://www.example-jobs.test/k' };
  store.updateState((s) => { s.routed.pendingIngest = [{ at: 'a1', kind: 'job_postings', rowId: 'r1', windowDays: 30, ingest: { need: 'job_postings', status: 'fulfilled', query: { role: 'x', place: '', remote: false, since: null }, fullResultPath: '/x', postings: [posting] } }]; });
  const throwing = { ...profile }; Object.defineProperty(throwing, 'places', { get() { throw new Error('ingest broke'); }, enumerable: true });
  const f = fake({ answers: [] });
  const log = await routed.routedRounds({ profile: throwing, fetch: fakeFetch({}), client: client(f), now: NOW });
  const row = store.loadState().search.rows[0];
  assert.deepEqual([row.lastRun.status, row.held.status, row.held.reason], ['ingest_failed', 'ingest_failed', 'ingest broke']);
  assert.equal(f.calls().length, 0, 'nothing was paid again');
  assert.ok(log.some((l) => l.status === 'ingest_failed'));
});

test('N6: a row, the sweep and the words run at most one time in a period, however early in the day they first ran', async () => {
  reset();
  await plan([ROW()], { words: { title: ['backend engineer'], place: ['toronto'] } });
  const tick0 = Date.parse('2026-12-01T00:30:00');
  store.updateState((s) => { s.search.rows[0].lastRun = { at: new Date(tick0).toISOString(), status: 'ok' }; s.search.rows[0].runs = 1; s.search.engine.sweepKey = eng.sweepKey(s.search.plan.words); s.search.engine.sweepAt = new Date(tick0).toISOString(); });
  const late = Date.parse('2026-12-01T23:30:00'); // 23 hours later, the same local day
  assert.equal(eng.dueNow(store.loadState(), { ...ctx(late), now: late }).rows.length, 0);
  assert.equal(eng.dueNow(store.loadState(), { ...ctx(late), now: late }).sweep, false);
  const next = Date.parse('2026-12-02T00:10:00'); // a few minutes after the next local midnight
  assert.equal(eng.dueNow(store.loadState(), { ...ctx(next), now: next }).rows.length, 1);
  assert.equal(eng.dueNow(store.loadState(), { ...ctx(next), now: next }).sweep, true);
});

test('N7: a row that did not run is tried three times in a period, then it waits for the next period, with its reason in the facts', async () => {
  reset();
  await plan([ROW()]);
  let at = NOW;
  for (let i = 0; i < 4; i++) {
    const due = eng.dueNow(store.loadState(), ctx(at)).rows.length;
    if (!due) break;
    await routed.routedRounds({ profile, fetch: fakeFetch({}), client: new router.RouterClient({ bin: null }), now: at });
    at += 11 * MIN;
  }
  const row = store.loadState().search.rows[0];
  assert.equal(row.retry.tries, 3);
  assert.equal(eng.dueNow(store.loadState(), ctx(at)).rows.length, 0, 'three tries are used');
  assert.equal(eng.searchFacts(store.loadState(), profile, empty, at).rows[0].notRun.tries, 3);
  assert.equal(eng.dueNow(store.loadState(), ctx(LATER_DAY)).rows.length, 1, 'the next period tries again');
});

test('N8: a row may not hold an email address, a phone number or the handle of a link that the resume holds, nor a name from the facts; a host is checked too', () => {
  const resume = 'Jane Doe\njane.doe@mail.test | +1 416 555 0100\nhttps://www.linkedin.com/in/janedoe99 https://github.com/jdoe-codes\nBackend engineer. 2015-2019 Acme.';
  const me = eng.personalOf({ facts: { first_name: 'Jane', last_name: 'Doe' }, resumeText: resume });
  assert.deepEqual([...new Set(me.map((x) => x.label))].sort(), ['email', 'name', 'phone', 'profile link']);
  const refuse = (file, re) => { const v = eng.validateRowsFile(file, me); assert.ok(v.faults, JSON.stringify(file)); assert.match(v.faults.join('; '), re); };
  refuse({ why: 'x', rows: [ROW({ query: 'jane.doe@mail.test go' })] }, /holds the person's email/);
  refuse({ why: 'x', rows: [ROW({ query: '416-555-0100 jobs' })] }, /holds the person's phone/);
  refuse({ why: 'x', rows: [ROW({ query: 'janedoe99 backend' })] }, /holds the person's profile link/);
  refuse({ why: 'x', rows: [{ tool: 'exa-search', host: ['jdoe-codes.dev'], query: 'a', why: 'w' }] }, /host holds the person's profile link/);
  refuse({ why: 'x', rows: [ROW({ query: 'jane doe backend' })] }, /holds the person's name/);
  assert.equal(eng.validateRowsFile({ why: 'x', rows: [ROW({ query: 'backend engineer 2015 2019' })] }, me).faults, undefined, 'years are not a phone number');
  assert.equal(eng.validateRowsFile({ why: 'x', rows: [ROW({ query: 'jane backend engineer' })] }, me).faults, undefined, 'a first name alone is not the person');
});

test('N9: a posting gets the text of its own post only when that post has the outcome job', async () => {
  reset();
  const body = (n) => `Post ${n}. ${'Go and Kubernetes services. '.repeat(100)}`;
  store.updateState((s) => { s.posts = [{ url: 'https://x.com/a/status/1', source: 'x', status: 'new', text: 'Post 1.', body: body(1), foundBy: 'r1' }, { url: 'https://x.com/b/status/2', source: 'x', status: 'new', text: 'Post 2.', body: body(2), foundBy: 'r1' }]; });
  const posting = (url, link = url) => ({ title: 'Backend Engineer', employer: 'Acme', city: 'Toronto', region: '', country: 'CA', employmentType: '', remote: false, postedAt: null, salary: null, applyLinks: [{ url: link, publisher: 'X' }], description: 'short', sourceUrl: url });
  // the outcome is for post 1, but the posting names post 2
  await ing.ingest({ obj: { need: 'hn_hiring_posts', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, batch: ['https://x.com/a/status/1'], outcomes: [{ url: 'https://x.com/a/status/1', outcome: 'job' }], postings: [posting('https://x.com/a/status/1'), posting('https://x.com/a/status/1', 'https://example-jobs.test/other')].map((p, i) => (i ? { ...p, title: 'Platform Engineer', sourceUrl: 'https://x.com/b/status/2' } : p)) }, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  const jobs = Object.values(store.loadState().jobs);
  const mine = jobs.find((j) => j.sourceUrl === 'https://x.com/a/status/1');
  const other = jobs.find((j) => j.sourceUrl === 'https://x.com/b/status/2');
  assert.ok(other, JSON.stringify(jobs.map((j) => [j.title, j.sourceUrl])));
  assert.ok(mine && /^Post 1\./.test(mine.desc), 'the outcome post gives its text');
  assert.ok(other && other.desc === 'short', 'a posting that names a post with no job outcome gets none');
});

test('T2, T3: a new box is sized at the hand-in from the copy on disk (or says it is not known), and the sweep says its seconds and what the country rule left out', async () => {
  reset();
  runJobs(home, ['profile', 'set', JSON.stringify(profile)]);
  const f = path.join(home, 'rows-box.json');
  fs.writeFileSync(f, JSON.stringify({ why: 'a box', words: { title: ['backend engineer'], place: ['toronto'] } }));
  // in this process, with a fetch that finds nothing: no copy on disk and no index to read, and the hand-in does not fail
  const jobsCli = await import('../../skills/job-search/scripts/jobs.mjs');
  const realFetch = globalThis.fetch; const realWrite = process.stdout.write.bind(process.stdout);
  let text = '';
  globalThis.fetch = fakeFetch({}); process.stdout.write = (c) => { text += c; return true; };
  try { await jobsCli.commands.search(['rows'], { file: f }); } finally { globalThis.fetch = realFetch; process.stdout.write = realWrite; process.exitCode = 0; }
  const r = { code: 0, json: JSON.parse(text), stdout: text };
  assert.equal(r.json.box.known, false, 'no copy of the index: the hand-in does not fail');
  assert.match(r.json.box.line, /not known/);
  const eng2 = store.loadState().search.engine;
  eng2.sweepSeconds = 12.5; eng2.sweepRead = 900; eng2.sweepCountryOut = 40;
  store.updateState((s) => { Object.assign(s.search.engine, { sweepSeconds: 12.5, sweepRead: 900, sweepCountryOut: 40 }); });
  const facts = eng.searchFacts(store.loadState(), profile, empty, NOW);
  assert.deepEqual([facts.sweep.lastSeconds, facts.sweep.lastBoardsRead, facts.sweep.leftOutByCountry], [12.5, 900, 40]);
});

test('A1 through routedRounds: the day after a short day the old rows are sent again, one call for each due row; then the check; then the writer', async () => {
  reset();
  prefs.setNote('Backend in Toronto.');
  await seedPlan({ rows: [ROW(), ROW({ query: 'second row jobs' })], why: 'first' }, { now: NOW, profile, overlay: TWO });
  const f1 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000009a1'), jsearchRun(), jsearchSpec('00000000-0000-4000-8000-0000000009a2'), jsearchRun()] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f1), now: NOW });
  await seedPlan({ why: 'enough' }, { now: NOW + 20 * MIN, profile, overlay: TWO });
  store.updateState((s) => { for (const j of Object.values(s.jobs)) { j.status = 'reviewed'; j.reviewedHash = j.hash; j.mark = 'fit'; j.fit = 80; j.firstSeen = new Date(NOW).toISOString(); } });
  assert.equal(wlTwo(LATER_DAY).length, 0, 'the writer waits');
  const f2 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000009b1'), jsearchRun(), jsearchSpec('00000000-0000-4000-8000-0000000009b2'), jsearchRun()] });
  const log = await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f2), now: LATER_DAY });
  assert.equal(f2.calls().filter((c) => c.id).length, 2, 'one paid call for each due row');
  assert.deepEqual(log.filter((l) => l.row).map((l) => l.row), ['r1', 'r2']);
  // the check has not read the new jobs: still no writer
  const waiting = work.buildWorkList(store.loadState(), TWO, LATER_DAY + MIN, profile).items;
  add(gj(9, { status: 'new', mark: undefined, fit: undefined, firstSeen: new Date(LATER_DAY + 30000).toISOString() }));
  const waiting2 = work.buildWorkList(store.loadState(), TWO, LATER_DAY + MIN, profile).items;
  assert.ok(waiting2.some((i) => i.reason === 'new_job'), 'a new job waits for the check');
  assert.equal(waiting2.some((i) => i.reason === 'search_due'), false);
  store.updateState((s) => { for (const j of Object.values(s.jobs)) if (j.status === 'new') Object.assign(j, { status: 'reviewed', reviewedHash: j.hash, mark: 'possible', fit: 60 }); });
  assert.equal(wlTwo(LATER_DAY + 2 * MIN)[0].why, 'short', 'after the check, the day is short of 2 fit jobs: the writer');
  prefs.setNote('Backend in Toronto.');
});

test('T4: a refused post review file names each fault in one answer, and an empty postedAt is null', async () => {
  reset();
  store.updateState((s) => { s.posts = [{ url: 'https://x.com/a/status/1', source: 'x', status: 'new', text: 't' }]; });
  const good = { title: 'Backend Engineer', employer: 'Acme', city: 'Toronto', region: '', country: 'CA', employmentType: '', remote: false, postedAt: '', salary: null, applyLinks: [{ url: 'https://x.com/a/status/1', publisher: 'X' }], description: 'd', sourceUrl: 'https://x.com/a/status/1' };
  const file = (postings, outcomes) => ({ need: 'hn_hiring_posts', status: 'fulfilled', query: { role: 'b', place: '', remote: false, since: null }, batch: ['https://x.com/a/status/1'], outcomes, postings });
  const bad = await ing.ingest({ obj: file([{ ...good, employer: '', postedAt: 'tomorrow-ish' }, { ...good, remote: 'no' }], [{ url: 'https://x.com/a/status/1', outcome: 'job' }]), state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  assert.equal(bad.held.length, 1);
  assert.match(bad.held[0], /posting 0: title and employer are required; posting 0: postedAt must be a date or null; posting 1: remote must be true or false/);
  const noPosting = await ing.ingest({ obj: file([good], [{ url: 'https://x.com/a/status/1', outcome: 'job' }, { url: 'https://x.com/zzz/status/9', outcome: 'job' }]), state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  assert.match(noPosting.held[0], /outcome for a post that is not in the queue: https:\/\/x\.com\/zzz\/status\/9; post https:\/\/x\.com\/zzz\/status\/9 is marked job but has no posting/);
  const ok = await ing.ingest({ obj: file([good], [{ url: 'https://x.com/a/status/1', outcome: 'job' }]), state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  assert.equal(ok.held.length, 0, JSON.stringify(ok));
});

test('T7: J review show leaves minPay out when there is none', () => {
  reset();
  runJobs(home, ['profile', 'set', JSON.stringify(profile)]);
  add(gj(1, { status: 'new', mark: undefined, fit: undefined }));
  const r = runJobs(home, ['review', 'show', 'https://boards.greenhouse.io/acme/jobs/1']);
  assert.equal(r.code, 0, r.stdout);
  assert.equal('minPay' in r.json.person, false);
});

// ---- the third round --------------------------------------------------------------------------------------------------------------
test('P1: a row is held only when a payment was sent; needs_approval and a 429 after the retry did not pay, so those rows did not run', async () => {
  reset();
  await plan([ROW(), ROW({ query: 'second jobs' }), ROW({ query: 'third jobs' })]);
  const f = fake({ answers: [
    jsearchSpec('00000000-0000-4000-8000-000000000ba1'), { status: 'needs_approval', reason: 'the daily limit of the person is reached; nothing was paid' },
    jsearchSpec('00000000-0000-4000-8000-000000000ba2'), { status: 'failed', reason: 'the seller answered 429' },
    jsearchSpec('00000000-0000-4000-8000-000000000ba3'), { status: 'failed', reason: 'the seller answered 429 again' },
    jsearchSpec('00000000-0000-4000-8000-000000000ba4'), { status: 'failed', reason: 'upstream answered http 500 after the payment' },
  ] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  const st = store.loadState();
  const [a, b, c] = st.search.rows;
  assert.deepEqual([a.held, a.lastRun, a.retry.status, a.retry.tries], [undefined, null, 'needs_approval', eng.MAX_TRIES], 'needs_approval: not held, no more tries in this period');
  assert.deepEqual([b.held, b.lastRun, b.retry.status, b.retry.tries], [undefined, null, 'failed', 1], 'a 429 after the retry: not held');
  assert.equal(c.held.status, 'failed', 'the third row got a paid failure: it is held');
  assert.ok(st.held.some((h) => /needs the person's approval/.test(h.detail) && /spending limit/.test(h.detail)), 'one report line names the limit');
  assert.equal(eng.dueNow(st, ctx(NOW + 11 * MIN)).rows.map((r) => r.id).join(), 'r2', 'the 429 row tries again; the row that needs approval waits; the held row does not run');
  assert.equal(eng.dueNow(st, ctx(LATER_DAY)).rows.map((r) => r.id).join(), 'r1,r2', 'in the next period the rows that did not run try again, the held row does not');
  assert.deepEqual(eng.searchFacts(st, profile, empty, NOW).heldRows.map((h) => h.id), ['r3']);
});

test('P1: a paid failure is still held, and the facts list it with its reason in heldRows', async () => {
  reset();
  await plan([ROW()]);
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000bb1'), { status: 'failed', reason: 'upstream answered http 500 after the payment' }] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  const facts = eng.searchFacts(store.loadState(), profile, empty, NOW);
  assert.deepEqual(facts.heldRows.map((h) => [h.id, h.status]), [['r1', 'failed']]);
  assert.match(facts.heldRows[0].reason, /http 500/);
});

test('P6: a project link in the resume is not the person\'s handle; a profile link is, as a whole word', () => {
  const me = eng.personalOf({ resumeText: 'Built github.com/kubernetes/kubernetes tooling. Profile: github.com/janedoe and https://www.linkedin.com/in/janedoe99/' });
  const refuse = (q, re) => { const v = eng.validateRowsFile({ why: 'x', rows: [ROW({ query: q })] }, me); assert.ok(v.faults, q); assert.match(v.faults.join(), re); };
  refuse('janedoe backend', /profile link/);
  refuse('backend janedoe99', /profile link/);
  assert.equal(eng.validateRowsFile({ why: 'x', rows: [ROW({ query: 'backend engineer kubernetes' })] }, me).faults, undefined);
  assert.equal(eng.validateRowsFile({ why: 'x', rows: [ROW({ query: 'janedoes backend' })] }, me).faults, undefined, 'a handle is a whole word, not a part of one');
});

test('U3 to U5: review show takes keys as arguments, a JSON list or a file; J prefs alone prints its usage; the facts count jobs from posts; a lookup that the router could not fill is not sent again', async () => {
  reset();
  runJobs(home, ['profile', 'set', JSON.stringify(profile)]);
  add(gj(1, { status: 'new', mark: undefined, fit: undefined }), gj(2, { status: 'new', mark: undefined, fit: undefined }));
  const k1 = 'https://boards.greenhouse.io/acme/jobs/1'; const k2 = 'https://boards.greenhouse.io/acme/jobs/2';
  assert.equal(runJobs(home, ['review', 'show', k1, k2]).json.jobs.length, 2);
  assert.equal(runJobs(home, ['review', 'show', JSON.stringify([k1, k2])]).json.jobs.length, 2);
  const kf = path.join(home, 'keys.json'); fs.writeFileSync(kf, JSON.stringify([k1, k2]));
  assert.equal(runJobs(home, ['review', 'show', '--file', kf]).json.jobs.length, 2);
  assert.match(runJobs(home, ['review', 'show', '--file', path.join(home, 'none.json')]).json.error, /keys could not be read/);
  const pr = runJobs(home, ['prefs']);
  assert.equal(pr.code, 0);
  assert.match(pr.json.usage, /prefs show \| set --file/);
  assert.equal(runJobs(home, ['prefs', 'nope']).code, 2);
  // the facts: jobs that the post review made from a row's posts, and the Hacker News jobs by their post
  await plan([ROW()]);
  add(gj(3, { foundBy: 'r1', via: 'hn', fromPost: 'https://x.com/a/status/1' }), gj(4, { foundBy: 'r1', via: 'routed' }), gj(5, { foundBy: 'r9', via: 'hn', fromPost: 'hn:777' }));
  const f = eng.searchFacts(store.loadState(), profile, empty, NOW);
  assert.deepEqual([f.rows[0].found, f.rows[0].fromPosts], [4, 1], 'a row is judged by its found count, its posts and its fit jobs, not by new alone');
  assert.deepEqual([f.hn.found, f.hn.fromPosts], [1, 1], 'a job made from a Hacker News post is counted');
});

test('U6: a careers lookup that the router answered but code could not fill is marked tried: it is not sent again in each run', async () => {
  reset();
  await plan([ROW()]);
  const nj = mkJob({ key: 'https://www.example-jobs.test/view/6', status: 'reviewed', employerPosting: null, openConfirmed: false, unresolved: 'no_board', company: 'Co6', employerWebsite: 'co6.test', fit: 80, mark: 'fit' });
  add(nj);
  const unknown = { ...FX['job-postings'].step1.json, __text: 'Request: GET https://unknown-seller.example/search\n' };
  const f = fake({ answers: [unknown, jsearchSpec('00000000-0000-4000-8000-000000000bc1'), jsearchRun()] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
  assert.equal(store.loadState().jobs[nj.key].routedTried.careers_page, true);
  assert.equal(routed.jobNeeds(store.loadState(), profile, empty, { kinds: ['careers_page'], now: NOW }).length, 0, 'not asked again');
});

test('U4: the full example of the post review hand-in in search.md is accepted as written, with the query left out', async () => {
  reset();
  const ref = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'references', 'search.md'), 'utf8');
  const block = [...ref.matchAll(/```json\n(\{"need":"hn_hiring_posts"[\s\S]*?)\n```/g)].find((m) => !m[1].includes('"query"'))[1];
  const url = 'https://x.com/a/status/1';
  store.updateState((s) => { s.posts = [{ url, source: 'x', status: 'new', text: 't' }, { url: 'https://x.com/b/status/2', source: 'x', status: 'new', text: 't2' }]; });
  const file = JSON.parse(block.replaceAll('<every post link of the batch>', url).replaceAll('<post link>', url).replaceAll('<other link>', 'https://x.com/b/status/2').replaceAll('<apply link or the post link>', url).replace('"batch":["' + url + '"]', `"batch":["${url}","https://x.com/b/status/2"]`));
  const out = await ing.ingest({ obj: file, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  assert.deepEqual([out.held, out.added], [[], 1], JSON.stringify(out));
});

// ---- the fourth round --------------------------------------------------------------------------------------------------------------
test('Q1: whether a payment was sent is decided from the router\'s own fields, never from the provider\'s result', async () => {
  const careers = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'router', 'careers-page.json'), 'utf8'));
  const one = async (envelope, result) => {
    reset();
    await plan([ROW()]);
    const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000ca1'), envelope] });
    await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f), now: NOW });
    const row = store.loadState().search.rows[0];
    return { held: Boolean(row.held), notRun: Boolean(row.retry), lastRun: row.lastRun };
  };
  // paid and settled: an unverified answer with a settlementTxHash, whose result body says "no charge": held, never sent again
  const settled = { status: 'unverified', supplier: 'x402.openwebninja.com', cost: ['provider price 0.00146 USD'], settlementTxHash: '0x14e3abc', result: JSON.stringify({ jobs: [{ description: 'relocation at no charge' }], note: 'nothing was paid twice, not charged' }), resultCaveat: 'The result does not satisfy its success schema: x' };
  const sr = await one(settled);
  assert.deepEqual([sr.held, sr.notRun], [true, false]);
  // payment sent, settlement not known: counts as paid, whatever the text says
  const unknown = { status: 'failed', reason: 'The endpoint answered 404 on the paid request; whether it settled is unknown. The signed payment already left the wallet.', cost: ['provider price 0.0022 USD'], settlement: 'unknown', providerStatus: 404, providerError: JSON.stringify({ error: 'the requested resource was not found (no charge)', code: 'provider_rejected_request' }) };
  assert.equal((await one(unknown)).held, true);
  // not paid: the recorded refusal of the careers fixture (charged false, payment not accepted, before any payment, a cost of 0)
  const rejected = careers.step2_rejected.envelope;
  assert.deepEqual(await one(rejected), { held: false, notRun: true, lastRun: null });
  // the fields do not decide (no settlement field, a cost above 0, no words that say it): the row is held
  assert.equal((await one({ status: 'failed', reason: 'upstream answered http 502', cost: ['provider price 0.003 USD'] })).held, true);
  // a status that says no payment: not held
  assert.equal((await one({ status: 'needs_approval', reason: 'the limit of the person is reached' })).notRun, true);
});

test('Q2: the place words read the whole place text of the board, as the index check reads the whole location', () => {
  const box = bs.parseWords({ title: ['engineer'], place: ['toronto'] });
  const [j] = boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 1, title: 'Engineer', company_name: 'Co', location: { name: 'San Francisco, CA; Toronto, ON' } }] }, { token: 'x', region: 'us', name: 'Co', keepLocation: true });
  assert.equal(j.city, 'San Francisco', 'the stored fields are cut at the first place');
  assert.equal(bs.jobMatches(j, box), true, 'the second place is read');
  assert.equal(bs.jobMatches({ ...j, rawLocation: undefined }, box), false, 'a stored job has only the cut text');
  assert.equal(bs.rowMatches({ title: 'Engineer', company: 'C', location: 'San Francisco, CA; Toronto, ON', country: '', remote: false, stale: false }, box), true);
});

test('Q3: a three-letter country form (USA, CAN) matches in capital letters only', () => {
  const box = (countries) => bs.parseWords({ title: ['engineer'], remote: true, countries });
  const job = (loc) => ({ title: 'Engineer', city: loc, region: '', country: '', remote: true, rawLocation: loc });
  assert.equal(bs.jobMatches(job('Remote, we can hire anywhere in Europe'), box(['CA', 'Canada'])), false);
  assert.equal(bs.jobMatches(job('Remote - CAN'), box(['CA', 'Canada'])), true);
  assert.equal(bs.jobMatches(job('Remote - USA'), box(['US', 'United States'])), true);
  assert.equal(bs.jobMatches(job('Remote - usa'), box(['US', 'United States'])), false);
});

test('Q4: the approval line leaves the report when a paid row runs with no approval refusal', async () => {
  reset();
  await plan([ROW(), ROW({ query: 'second jobs' })]);
  const f1 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000da1'), { status: 'needs_approval', reason: 'the limit is reached' }, jsearchSpec('00000000-0000-4000-8000-000000000da2'), { status: 'needs_approval', reason: 'the limit is reached' }] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f1), now: NOW });
  assert.ok(store.loadState().held.some((h) => /engine:approval/.test(h.detail)));
  const f2 = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000db1'), jsearchRun(), jsearchSpec('00000000-0000-4000-8000-000000000db2'), jsearchRun()] });
  await routed.routedRounds({ profile, fetch: fakeFetch({}), client: client(f2), now: LATER_DAY });
  assert.equal(store.loadState().held.some((h) => /engine:approval/.test(h.detail)), false);
});

test('Q6: a profile link followed by a full stop is a handle; a project link is not', () => {
  const me = eng.personalOf({ resumeText: 'More at github.com/janedoe. And github.com/kubernetes/kubernetes.' });
  assert.deepEqual(me.map((x) => x.value), ['janedoe']);
});

test('L2 and L3: the post review file may name its need post_review, and the text says applyLinks is an empty list for a post with no link', async () => {
  reset();
  const url = 'hn:123';
  store.updateState((s) => { s.posts = [{ url, source: 'hn', status: 'new', text: 'Acme | Contract designer | Remote' }]; });
  const file = { need: 'post_review', status: 'fulfilled', batch: [url], outcomes: [{ url, outcome: 'job' }], postings: [{ title: 'Contract Designer', employer: 'Acme', city: '', region: '', country: '', employmentType: 'Contract', remote: true, postedAt: null, salary: null, applyLinks: [], description: 'd', sourceUrl: url }] };
  const out = await ing.ingest({ obj: file, state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({}), now: NOW });
  assert.deepEqual([out.held, out.added], [[], 1], JSON.stringify(out));
  const ref = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'references', 'search.md'), 'utf8');
  assert.match(ref, /`applyLinks` is an empty list when the post gives no link/);
  assert.match(ref, /the `need` is `hn_hiring_posts` for every post/);
});
