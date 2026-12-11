import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, tmpHome } from './helpers/env.mjs';

// Sets of 10: prepare takes at most 10 planned jobs at a time, best first, and a freed slot fills at once. It paces the work and never
// lowers the total.
tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const prep = await import(`${S}prepare.mjs`);
const sets = await import(`${S}sets.mjs`);
const ov = await import(`${S}overlay.mjs`);
const report = await import(`${S}report.mjs`);
const { workList } = await import(`${S}work.mjs`);

const NOW = Date.parse('2026-12-02T10:00:00Z');
const empty = { rules: [], lessons: [] };
const profile = { applyMode: 'attended' };
const auto = { applyMode: 'auto_careful', unattended: { roles: ['engineer'], places: ['Berlin'], minScore: 70, hosts: ['greenhouse'] } };
const reset = () => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'rules.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
};
// n planned jobs, job 1 the best fit
const seed = (n) => store.updateState((s) => { for (let i = 1; i <= n; i++) { const j = mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${i}`, status: 'reviewed', mark: 'fit', fit: 100 - i, company: `Co${i}` }); s.jobs[j.key] = j; } });
const run = (p = profile) => prep.prepareInCode({ fetch: null, profile: p });
const inSet = () => Object.values(store.loadState().jobs).filter((j) => ['shortlisted', 'prepared', 'apply_ready'].includes(j.status));
const nums = (jobs) => jobs.map((j) => Number(j.key.split('/').pop())).sort((a, b) => a - b);
const setStatus = (num, over) => store.updateState((s) => { Object.assign(s.jobs[`https://boards.greenhouse.io/acme/jobs/${num}`], over); });

test('25 planned jobs: the 10 best are shortlisted, the next 10 as the first ones are submitted, then the last 5, and all 25 in the end', async () => {
  reset();
  seed(25);
  assert.equal(sets.setSize(), 10);
  await run();
  assert.deepEqual(nums(inSet()), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'the best ten, best first');
  await run();
  assert.equal(inSet().length, 10, 'two callers in a row never shortlist past 10');
  const everShortlisted = new Set(nums(inSet()));
  const sizes = [10];
  for (let round = 0; round < 5 && everShortlisted.size < 25; round++) {
    store.updateState((s) => { for (const j of Object.values(s.jobs)) if (j.status === 'shortlisted') j.status = 'submitted'; });
    await run();
    const now = inSet();
    sizes.push(now.length);
    for (const n of nums(now)) everShortlisted.add(n);
  }
  assert.deepEqual(sizes, [10, 10, 5]);
  assert.equal(everShortlisted.size, 25, 'every planned job was shortlisted');
});

test('a submitted job frees its slot one at a time', async () => {
  reset();
  seed(12);
  await run();
  setStatus(1, { status: 'submitted' });
  await run();
  assert.deepEqual(nums(inSet()), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 'one slot freed, job 11 enters, job 12 waits');
});

test('a parked job, a referral hold and an opened page free their slots', async () => {
  reset();
  seed(14);
  await run();
  setStatus(1, { parked: { key: 'k', reasons: ['needs_facts'] } });
  setStatus(2, { openedAt: new Date(NOW).toISOString() });
  setStatus(3, { siteShownAt: new Date(NOW).toISOString() });
  await run();
  assert.deepEqual(nums(inSet()).filter((n) => n > 10), [11, 12, 13], 'three slots refilled');
  assert.equal(nums(inSet()).length, 13);
  store.updateState((s) => { s.jobs['https://boards.greenhouse.io/acme/jobs/4'].parked = { key: 'k', reasons: ['stopped'] }; });
  await run();
  assert.ok(nums(inSet()).includes(14), 'a stop frees a slot too');
});

test('attended: a job that waits for a yes keeps its slot until the person was asked about it once', async () => {
  reset();
  seed(11);
  await run();
  store.updateState((s) => { for (const j of Object.values(s.jobs)) if (j.status === 'shortlisted') { j.status = 'apply_ready'; j.sheet = { hash: 'h', passed: true, fields: [] }; } });
  await run();
  assert.equal(inSet().length, 10, 'ten sheets wait for a yes nobody was asked about: nothing more is prepared');
  assert.ok(!nums(inSet()).includes(11));
  setStatus(1, { approvalShown: { hash: 'h', at: new Date(NOW).toISOString() } });
  await run();
  assert.ok(nums(inSet()).includes(11), 'once shown, its slot frees');
  // the list the board showed counts too
  reset();
  seed(11);
  await run();
  store.updateState((s) => { for (const j of Object.values(s.jobs)) if (j.status === 'shortlisted') { j.status = 'apply_ready'; j.sheet = { hash: 'h', passed: true, fields: [] }; } s.shownApprove = { at: new Date(NOW).toISOString(), sheets: { 'https://boards.greenhouse.io/acme/jobs/2': 'h' } }; });
  await run();
  assert.ok(nums(inSet()).includes(11));
});

test('an auto mode: a job that needs the yes frees its slot at once; a sure fit that does not holds it', async () => {
  reset();
  seed(12);
  await run(auto);
  store.updateState((s) => { for (const j of Object.values(s.jobs)) if (j.status === 'shortlisted') { j.status = 'apply_ready'; j.sheet = { hash: 'h', passed: true, fields: [] }; j.mark = Number(j.key.split('/').pop()) <= 8 ? 'fit' : 'possible'; } });
  await run(auto);
  const held = nums(inSet());
  assert.deepEqual(held.filter((n) => n <= 10), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(held.includes(11) && held.includes(12), 'the two jobs of the set that need the yes freed slots: 11 and 12 entered');
});

test('a positions rule of 5 keeps the set at 5', async () => {
  reset();
  seed(25);
  ov.addRule({ effect: 'period_max', value: 5, words: 'up to 5 per period', date: '2026-12-02' });
  await run();
  assert.equal(inSet().length, 5);
  await run();
  assert.equal(inSet().length, 5);
});

test('the report says a planned job that waits for a slot is waiting its turn', async () => {
  reset();
  seed(12);
  await run();
  const text = report.renderReport(store.loadState(), empty, { now: NOW, profile, short: true });
  assert.equal((text.match(/waiting its turn/g) || []).length, 2);
  assert.equal((text.match(/^\d+\. Co\d+, [^\n]*$/gm) || []).length, 12, 'the 10 being prepared and the 2 waiting, one list');
});

test('a job held for a referral frees its slot', async () => {
  reset();
  seed(11);
  const held = { ...profile, referrals: { co1: { status: 'pending', company: 'Co1' } } };
  await run(held);
  assert.equal(sets.holdsSlot(store.loadState(), store.loadState().jobs['https://boards.greenhouse.io/acme/jobs/1'], held, empty), false);
  await run(held);
  assert.ok(nums(inSet()).includes(11), 'the held job freed its slot');
});

test('a fit job that enters the set gets its layoff search before it is prepared, and a found layoff holds it', async () => {
  reset();
  seed(2);
  await run();
  const st = store.loadState();
  const [a, b] = ['1', '2'].map((n) => st.jobs[`https://boards.greenhouse.io/acme/jobs/${n}`]);
  assert.equal(a.status, 'shortlisted');
  assert.equal(a.layoffDue, true, 'it entered the set: its search is due');
  assert.equal(workList({ now: NOW }).items.filter((i) => i.reason === 'layoff_due').length, 2);
  assert.equal(workList({ now: NOW }).items.some((i) => i.reason === 'prepare_due'), false);
  store.updateState((s) => {
    store.applyOp(s, { op: 'layoff', key: a.key });
    store.applyOp(s, { op: 'layoff', key: b.key, warning: 'layoffs announced in November' });
  });
  const done = store.loadState();
  assert.equal(done.jobs[a.key].layoffDue, undefined);
  assert.deepEqual(done.jobs[a.key].holdWarnings || [], [], 'nothing found: no hold');
  assert.deepEqual(done.jobs[b.key].holdWarnings, ['layoffs announced in November'], 'a layoff holds the job');
  assert.equal(workList({ now: NOW }).items.some((i) => i.reason === 'layoff_due'), false);
  await run();
  assert.equal(store.loadState().jobs[a.key].layoffDue, undefined, 'a checked job is not asked again');
  assert.throws(() => store.applyOp(store.loadState(), { op: 'layoff', key: a.key, warning: '  ' }), /layoff warning/);
});

test('the wake line counts layoff_due items as layoff searches, not as layoffs', () => {
  assert.equal(report.itemWords('layoff_due', 3), '3 layoff searches');
  assert.doesNotMatch(report.itemWords('layoff_due', 3), /^3 layoffs$/);
  assert.match(report.itemWords('layoff_due', 1), /^1 layoff search/);
});
