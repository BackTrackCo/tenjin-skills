import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const work = await import('../../skills/job-search/scripts/lib/work.mjs');
const lease = await import('../../skills/job-search/scripts/lib/lease.mjs');
const watcher = await import('../../skills/job-search/scripts/lib/watcher.mjs');
const report = await import('../../skills/job-search/scripts/lib/report.mjs');
const q = await import('../../skills/job-search/scripts/lib/questions.mjs');

const NOW = Date.parse('2026-11-24T12:00:00Z');
const empty = { rules: [], lessons: [] };
const rule = (effect, value) => ({ rules: [{ id: effect, effect, value, words: 'w', date: '2026-11-24' }], lessons: [] });
const reset = (jobs = []) => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'rules.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of jobs) s.jobs[j.key] = j; });
};
const noPosting = (i, fit) => mkJob({ key: `https://www.example-jobs.test/view/${i}`, status: 'reviewed', employerPosting: null, openConfirmed: false, unresolved: 'no_board', company: `Co${i}`, fit, employerWebsite: `co${i}.test`, v: 1 });

test('reverify_due is not an item and never wakes: the watcher\'s sweep re-verifies', async () => {
  const j = mkJob({ status: 'reviewed', verifiedAt: new Date(NOW - 3 * 86400000).toISOString() });
  reset([j]);
  const wl = work.workList({ now: NOW });
  assert.equal(wl.items.some((i) => i.reason === 'reverify_due'), false);
  await lease.claimLease({ holder: 'w', now: NOW });
  assert.deepEqual((await watcher.tick({ holder: 'w', now: NOW + 1000, seen: { sig: null } })).lines, []);
});

test('a release line goes to the report and the notify set, never a wake of its own', async () => {
  reset();
  store.updateState((s) => { s.updateLines = ['Updated Job Search to v0.1.1: a fix.']; });
  const n = work.notifyLine(store.loadState(), empty, NOW);
  assert.match(n.line, /1 update for the report/);
  assert.match(report.renderReport(store.loadState(), empty, { now: NOW }), /Updated Job Search to v0\.1\.1/);
  await lease.claimLease({ holder: 'w', now: NOW });
  const lines = (await watcher.tick({ holder: 'w', now: NOW + 1000, seen: { sig: null } })).lines;
  assert.ok(lines.every((l) => !/Updated Job Search/.test(l)), 'the release line is not the wake');
});

test('employer_page only for the jobs this period can use: best fit within the positions rule, above the score floor', () => {
  const jobs = [noPosting(1, 90), noPosting(2, 80), noPosting(3, 70), noPosting(4, 20)];
  reset(jobs);
  const items = (o, profile = {}) => work.buildWorkList(store.loadState(), o, NOW, profile).items.filter((i) => i.reason === 'employer_page').map((i) => i.company).sort();
  assert.deepEqual(items(empty), ['Co1', 'Co2', 'Co3', 'Co4'], 'no limit and no floor: all');
  assert.deepEqual(items(rule('period_max', 2)), ['Co1', 'Co2'], 'within the positions rule, best fit first');
  assert.deepEqual(items(empty, { unattended: { minScore: 75 } }), ['Co1', 'Co2'], 'above the floor');
  assert.deepEqual(items(rule('period_max', 1), { unattended: { minScore: 75 } }), ['Co1']);
  assert.deepEqual(items(rule('period_max', 'none')), ['Co1', 'Co2', 'Co3', 'Co4']);
});

test('follow_up_due never wakes; the question tool asks what happened and J outcome records it', async () => {
  const j = mkJob({ status: 'submitted', statusAt: new Date(NOW - 20 * 86400000).toISOString(), company: 'Initech', v: 1 });
  reset([j]);
  const item = work.workList({ now: NOW }).items.find((i) => i.reason === 'follow_up_due');
  assert.equal(item.waitsForPerson, true);
  await lease.claimLease({ holder: 'w', now: NOW });
  const first = (await watcher.tick({ holder: 'w', now: NOW + 1000, seen: { sig: null } })).lines;
  assert.ok(first.every((l) => !/follow_up_due/.test(l)), 'not a wake item');
  const p = runJobs(home, ['ask', 'follow_up', '--json', JSON.stringify({ company: 'Initech', title: 'Engineer' })]).json;
  assert.deepEqual(q.validateAsk(p), []);
  assert.ok(p.questions[0].options.every((o) => !/\(Recommended\)/.test(o.label)), 'only the person knows what happened: no option is marked');
  assert.equal(runJobs(home, ['outcome', j.key, '--status', 'interview']).json.status, 'interview');
  assert.ok(store.loadState().jobs[j.key].followUpAsked);
  assert.equal(store.loadState().signals.counts.interview, 1);
  assert.equal(runJobs(home, ['outcome', j.key, '--status', 'sideways']).code, 2);
  assert.equal(runJobs(home, ['outcome', 'nope', '--status', 'reply']).code, 2);
});

test('the watcher logs each wake with its reason counts, and the report shows the day\'s wakes', async () => {
  reset([noPosting(1, 90), noPosting(2, 80)]);
  await lease.claimLease({ holder: 'w', now: NOW });
  const lines = (await watcher.tick({ holder: 'w', now: NOW + 1000, seen: { sig: null } })).lines;
  assert.equal(lines.length, 1);
  assert.deepEqual(store.loadState().wakes.map((w) => w.counts), [{ employer_page: 2 }]);
  assert.deepEqual((await watcher.tick({ holder: 'w', now: NOW + 2000, seen: { sig: null } })).lines, []);
  assert.equal(store.loadState().wakes.length, 1, 'no wake, no log entry');
  assert.match(report.renderReport(store.loadState(), empty, { now: NOW + 3000 }), /Model wakes in the last day: 1 \(items handled: 2 employer pages\)/);
  assert.doesNotMatch(report.renderReport(store.loadState(), empty, { now: NOW + 3 * 86400000 }), /Model wakes in the last day/);
});

test('no script starts claude: the orchestrator and the Monitor stay, and no model step is a headless process', () => {
  const dir = path.join(import.meta.dirname, '..', '..', 'skills', 'job-search');
  const files = [path.join(dir, 'scripts', 'jobs.mjs'), ...fs.readdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true }).filter((f) => f.endsWith('.mjs')).map((f) => path.join(dir, 'scripts', 'lib', f))];
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    if (path.basename(f) === 'move.mjs') {
      // The one exception: the move reads Claude Code's version and its plugin list, which start no model. Both go through one function, and its
      // only callers pass exactly these two argument lists.
      assert.equal((t.match(/spawn(Sync)?\(/g) || []).length, 1, 'move.mjs has one spawn, inside claude()');
      assert.match(t, /function claude\(args, [^)]*\) \{\n\s+try \{\n\s+const r = spawnSync\('claude', args,/);
      const callers = [...t.matchAll(/\bclaude\((\[[^\]]*\])/g)].map((m) => m[1]).sort();
      assert.deepEqual(callers, ["['--version']", "['plugin', 'list', '--json']"], 'the only claude calls of move.mjs');
    } else assert.doesNotMatch(t, /spawn(Sync)?\([^)]*['"`]claude['"`]/, path.basename(f));
    assert.doesNotMatch(t, /exec(Sync|File)?\([^)]*claude/, path.basename(f));
    assert.doesNotMatch(t, /claude\s+-p\b|--print|headless/i, path.basename(f));
  }
  const refs = [path.join(dir, 'SKILL.md'), ...fs.readdirSync(path.join(dir, 'references')).map((f) => path.join(dir, 'references', f))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.doesNotMatch(refs, /claude -p\b/);
});

test('the report shows the object form of period_max in words, and wakes apart from the items handled', () => {
  const rule = (value) => ({ rules: [{ id: 'r1', effect: 'period_max', value, words: 'my numbers', date: '2026-11-24' }], lessons: [] });
  const text = (v) => report.renderReport(store.loadState(), rule(v), { now: NOW });
  reset();
  assert.match(text({ catchUp: 100, perRound: 10, at: 'x' }), /\(period_max: 100 now, then 10 each round\) id r1/);
  assert.match(text({ catchUp: null, perRound: 10 }), /\(period_max: 10 each round\) id r1/);
  assert.match(text({ catchUp: 50, perRound: 'none' }), /\(period_max: 50 now, then no limit for each round\) id r1/);
  assert.match(text(5), /\(period_max 5\) id r1/, 'the older number form is unchanged');
  assert.doesNotMatch(text({ catchUp: 100, perDay: 10 }), /\[object Object\]/);
  store.updateState((s) => { s.wakes = [{ at: new Date(NOW - 1000).toISOString(), counts: { search_due: 1, post_review: 1, new_job: 13, employer_page: 3 }, notify: false }, { at: new Date(NOW - 2000).toISOString(), counts: {}, notify: true }, { at: new Date(NOW - 3000).toISOString(), counts: {}, notify: false }]; });
  assert.match(report.renderReport(store.loadState(), empty, { now: NOW }), /Model wakes in the last day: 3 \(items handled: 1 search, 1 post review, 13 new jobs, 3 employer pages\)\./);
});
