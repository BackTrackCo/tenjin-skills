import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeFetch, fixture, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const sweep = await import('../../skills/job-search/scripts/lib/sweep.mjs');
const { normalizeUrl } = await import('../../skills/job-search/scripts/lib/dedupe.mjs');
const { screenJob } = await import('../../skills/job-search/scripts/lib/verify.mjs');
const work = await import('../../skills/job-search/scripts/lib/work.mjs');

const NOW = Date.parse('2026-11-23T10:00:00Z');
const empty = { rules: [], lessons: [] };
const gh = () => fixture('greenhouse-figma.json');
const profile = { watch: [{ name: 'Figma', ats: 'greenhouse', token: 'figma' }], includeOld: true };

test('a sweep reads the board, dedupes, and persists new jobs', async () => {
  const ff = fakeFetch({ 'https://boards-api.greenhouse.io/v1/boards/figma': gh() });
  const payload = await sweep.runSweep({ state: store.loadState(), profile, overlay: empty, fetch: ff, now: NOW });
  const r1 = sweep.persist(payload);
  assert.equal(r1.added, gh().jobs.length);
  assert.equal(ff.calls.length, 1);
  const payload2 = await sweep.runSweep({ state: store.loadState(), profile, overlay: empty, fetch: ff, now: NOW });
  assert.equal(sweep.persist(payload2).added, 0);
});

test('closed means absent from the board list', async () => {
  const board = gh();
  const gone = board.jobs.pop();
  const payload = await sweep.runSweep({ state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({ 'https://boards-api.greenhouse.io/': board }), now: NOW });
  assert.ok(payload.closedKeys.includes(normalizeUrl(`https://boards.greenhouse.io/figma/jobs/${gone.id}`)));
  sweep.persist(payload);
  assert.equal(store.loadState().jobs[normalizeUrl(`https://boards.greenhouse.io/figma/jobs/${gone.id}`)].status, 'closed');
});

test('a source that returns nothing is held for the run and named', async () => {
  const p = await sweep.runSweep({ state: store.loadState(), profile, overlay: empty, fetch: fakeFetch({ 'https://boards-api.greenhouse.io/': 429 }), now: NOW });
  assert.equal(p.held[0].reason, 'source_empty');
  assert.match(p.held[0].detail, /Figma.*429/);
  assert.equal(p.jobs.length, 0);
});

test('a city query warns on a remote-only job unless remote was said (never drops silently)', () => {
  const remoteOnly = mkJob({ city: '', region: '', country: '', remote: true });
  const berlin = mkJob({ city: 'Berlin' });
  const base = { places: ['Berlin'], includeOld: true };
  assert.deepEqual(screenJob(remoteOnly, base, empty, NOW).drop, []);
  assert.ok(screenJob(remoteOnly, base, empty, NOW).warnings.includes('place may not match'));
  assert.deepEqual(screenJob(berlin, base, empty, NOW).warnings, []);
  assert.deepEqual(screenJob(remoteOnly, { ...base, remote: true }, empty, NOW).warnings, []);
});

test('routed postings: the catch-up window is checked first, includeOld widens it, the 60-day warning only on a kept job', () => {
  const at = (days) => mkJob({ posted: new Date(NOW - days * 864e5).toISOString() });
  const screen = (days, profile) => screenJob(at(days), { windowDays: 14, ...profile }, empty, NOW);
  assert.deepEqual(screen(10, {}), { drop: [], warnings: [] });
  assert.deepEqual(screen(30, {}).drop, ['outside_date_window'], '15 to 60 days old is dropped');
  assert.deepEqual(screen(90, {}).drop, ['outside_date_window'], 'over 60 days is dropped too, with no warning');
  assert.deepEqual(screen(90, {}).warnings, []);
  assert.deepEqual(screen(30, { includeOld: true }), { drop: [], warnings: [] });
  assert.deepEqual(screen(90, { includeOld: true }), { drop: [], warnings: ['listed over 60 days'] });
  assert.deepEqual(screenJob(at(20), { windowDays: 30 }, empty, NOW).drop, [], 'a wider window keeps it');
});

test('watched boards: age never drops a job, a job over 60 days only warns', () => {
  const at = (days) => mkJob({ posted: new Date(NOW - days * 864e5).toISOString() });
  const screen = (days, profile) => screenJob(at(days), { windowDays: 14, ...profile }, empty, NOW, { source: 'watched' });
  for (const includeOld of [false, true]) {
    assert.deepEqual(screen(10, { includeOld }), { drop: [], warnings: [] });
    assert.deepEqual(screen(30, { includeOld }), { drop: [], warnings: [] });
    assert.deepEqual(screen(90, { includeOld }), { drop: [], warnings: ['listed over 60 days'] });
  }
});

test('contracts are a warning, not a drop', () => {
  assert.ok(screenJob(mkJob({ type: 'Contract' }), {}, empty, NOW).warnings.includes('contract'));
});

test('watched boards: title mismatch warns instead of dropping; explicit user rules drop with title and reason in report --all', async () => {
  const roleProfile = { search: { role: 'software engineer' } };
  const w = (title, extra = {}) => screenJob(mkJob({ title }), { ...roleProfile, ...extra }, empty, NOW, { source: 'watched' });
  for (const t of ['Account Executive, Enterprise', 'Executive Assistant, CEO', 'Member of Technical Staff', 'SWE II', 'Backend Developer', 'Full-Stack Developer']) {
    assert.deepEqual(w(t).drop, [], `${t} is not dropped in code`);
    assert.ok(w(t).warnings.includes('title has no role word'), `${t} carries warning for review`);
  }
  for (const t of ['Senior Software Engineer', 'Engineer, Platform']) assert.deepEqual(w(t).warnings, [], t);
  assert.deepEqual(w('Developer Advocate', { search: { role: 'software engineer', roleWords: ['developer', 'engineer'] } }).warnings, [], 'roleWords widens the hint');
  assert.deepEqual(screenJob(mkJob({ title: 'Account Executive' }), {}, empty, NOW, { source: 'watched' }).warnings, [], 'no role set, no warning');
  assert.deepEqual(screenJob(mkJob({ title: 'Account Executive' }), roleProfile, empty, NOW).warnings, [], 'routed postings are not warned by title');
  const board = { jobs: [{ id: 1, title: 'Member of Technical Staff' }, { id: 2, title: 'SWE II' }, { id: 3, title: 'Software Engineer' }].map((j) => ({ ...j, company_name: 'Figma', location: { name: 'Berlin' }, first_published: '2026-11-20T00:00:00Z', content: '' })) };
  const payload = await sweep.runSweep({ state: store.emptyState(), profile: { ...roleProfile, watch: [{ url: 'https://boards.greenhouse.io/figma' }] }, overlay: empty, fetch: fakeFetch({ 'https://boards-api.greenhouse.io/': board }), now: NOW });
  assert.equal(payload.jobs.length, 3, 'all 3 watched-board jobs reach Haiku review');
  // Explicit user rules still drop in code and report --all lists each dropped job with title and reason.
  const ruleOverlay = { rules: [{ id: 'r1', effect: 'exclude_term', value: 'executive' }], lessons: [] };
  const board2 = { jobs: [{ id: 1, title: 'Account Executive, Enterprise' }, { id: 3, title: 'Software Engineer' }].map((j) => ({ ...j, company_name: 'Figma', location: { name: 'Berlin' }, first_published: '2026-11-20T00:00:00Z', content: '' })) };
  const payload2 = await sweep.runSweep({ state: store.emptyState(), profile: { ...roleProfile, watch: [{ url: 'https://boards.greenhouse.io/figma' }] }, overlay: ruleOverlay, fetch: fakeFetch({ 'https://boards-api.greenhouse.io/': board2 }), now: NOW });
  assert.equal(payload2.jobs.length, 1);
  assert.deepEqual(payload2.dropCounts, { rule: 1 });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
  sweep.persist(payload2);
  const text = (await import('../../skills/job-search/scripts/lib/report.mjs')).renderReport(store.loadState(), ruleOverlay, { now: NOW });
  assert.match(text, /## Dropped by code \(1\)[\s\S]*Account Executive, Enterprise, Figma: rule:exclude_term:r1/);
});

test('cross-source merge keeps one job and records the other URL', () => {
  const a = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/1', url: 'https://boards.greenhouse.io/acme/jobs/1', title: 'Backend Engineer' });
  store.updateState((s) => { s.jobs = {}; s.jobs[a.key] = a; });
  const dupe = { ...a, url: 'https://jobs.lever.co/acme/abc', ats: 'lever' };
  store.updateState((s) => { return require_merge(s, [dupe]); });
  const s = store.loadState();
  assert.equal(Object.keys(s.jobs).length, 1);
  assert.deepEqual(s.jobs[a.key].alsoAt, ['https://jobs.lever.co/acme/abc']);
});
import { mergeJobs } from '../../skills/job-search/scripts/lib/dedupe.mjs';
function require_merge(s, jobs) { return mergeJobs(s, jobs, new Date().toISOString()); }

test('an unchanged content hash skips review; a changed one asks again', () => {
  const j = mkJob({ status: 'new', reviewedHash: 'h1', hash: 'h1' });
  store.updateState((s) => { s.jobs = { [j.key]: j }; });
  assert.deepEqual(work.workList({ now: NOW }).items.filter((i) => i.key === j.key), []);
  store.updateState((s) => { s.jobs[j.key].hash = 'h2'; });
  assert.equal(work.workList({ now: NOW }).items.find((i) => i.key === j.key).reason, 'review_due');
});

test('catch-up math: due after 20 hours on the first tick, capped at 14 days', () => {
  const s = store.emptyState();
  assert.equal(sweep.sweepDue(s, NOW), true);
  s.sweep.lastAt = new Date(NOW - 5 * 3600000).toISOString();
  assert.equal(sweep.sweepDue(s, NOW, { firstTick: true }), false);
  s.sweep.lastAt = new Date(NOW - 21 * 3600000).toISOString();
  assert.equal(sweep.sweepDue(s, NOW, { firstTick: true }), true);
  s.sweep.lastAt = new Date(NOW - 40 * 864e5).toISOString();
  assert.equal(sweep.catchUpDays(s, NOW), 14);
  s.sweep.lastAt = new Date(NOW - 3 * 864e5).toISOString();
  assert.equal(sweep.catchUpDays(s, NOW), 4);
});

test('an unreplaced [PATH TO RESUME] asks and reads nothing', () => {
  const r = runJobs(home, ['resume', 'set', '--file', '[PATH TO RESUME]']);
  assert.equal(r.json.read, false);
  assert.equal(fs.existsSync(path.join(home, '.tenjin-skills', 'job-search', 'profile.json')), false);
});
