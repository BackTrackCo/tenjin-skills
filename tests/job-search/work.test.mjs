import test from 'node:test';
import assert from 'node:assert/strict';
import { mkJob, runJobs, tmpHome, noReferrals } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const work = await import('../../skills/job-search/scripts/lib/work.mjs');
const lease = await import('../../skills/job-search/scripts/lib/lease.mjs');
const watcher = await import('../../skills/job-search/scripts/lib/watcher.mjs');
const overlay = await import('../../skills/job-search/scripts/lib/overlay.mjs');
const NOW = Date.parse('2026-11-23T12:00:00Z');
const reset = (jobs = []) => { store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of jobs) s.jobs[j.key] = j; }); noReferrals(); };

test('the work-list has items, held, inventory, rules, lessons; an empty one says so and still exits 0', () => {
  reset();
  const empty = work.workList({ now: NOW });
  assert.deepEqual(Object.keys(empty).sort(), ['bring', 'empty', 'held', 'heldForPeriod', 'inventory', 'items', 'lessons', 'notify', 'notifyQuiet', 'rules']);
  assert.equal(empty.empty, true);
  const r = runJobs(home, ['work']);
  assert.equal(r.code, 0, 'an empty list is not an error: a new user sees no failure');
  assert.equal(r.json.empty, true);
  reset([mkJob()]);
  assert.equal(work.workList({ now: NOW }).empty, false);
  assert.equal(runJobs(home, ['work']).code, 0);
});

test('J work --commit says to start the watcher last; J work without --commit does not, and J arm keeps its own text', () => {
  reset([mkJob()]);
  const plain = runJobs(home, ['work']);
  assert.equal(plain.json.then, undefined);
  const commit = runJobs(home, ['work', '--commit']);
  assert.equal(commit.code, 0);
  assert.match(commit.json.then, /start J watch last, with run_in_background, after every item is handed out or done/);
  assert.equal(runJobs(home, ['arm']).json.watch.startsWith('start J watch with the Bash tool, run_in_background true'), true, 'the arm text is unchanged');
});

test('every item carries its closed reason and gate text', () => {
  reset([mkJob(), mkJob({ status: 'shortlisted', needsWriting: true }), mkJob({ status: 'apply_ready' })]);
  const wl = work.workList({ now: NOW });
  const reasons = wl.items.map((i) => i.reason).sort();
  assert.deepEqual(reasons, ['apply_ready', 'new_job', 'prepare_due']);
  for (const i of wl.items) assert.ok(i.gate);
});

test('J work prints each gate text once: items name their gate, and the text of every named gate is in gates', () => {
  reset([mkJob(), mkJob(), mkJob(), mkJob({ status: 'apply_ready' })]);
  const lib = work.workList({ now: NOW });
  const printed = runJobs(home, ['work']).json;
  assert.equal(printed.items.filter((i) => i.reason === 'new_job').length, 3);
  assert.deepEqual(Object.keys(printed.gates).sort(), ['apply_ready', 'new_job']);
  const raw = runJobs(home, ['work']).stdout;
  assert.ok(raw.indexOf('"gates"') < raw.indexOf('"items"'), 'the gate texts come before the items, so a cut output still has them');
  for (const i of printed.items) {
    const own = lib.items.find((x) => x.key === i.key && x.reason === i.reason);
    assert.equal(printed.gates[i.gate], own.gate, `${i.reason}: the printed text is the item's own gate`);
  }
});

test('a parked item never wakes the model again until its key or reasons change', () => {
  const j = mkJob();
  reset([j]);
  store.updateState((s) => work.park(s.jobs[j.key], ['captcha']));
  assert.equal(work.workList({ now: NOW }).items.length, 0);
  assert.equal(work.workList({ now: NOW }).empty, true);
  assert.equal(work.workList({ now: NOW }).inventory.length, 1);
  // same key, same reasons: no change
  assert.equal(store.updateState((s) => work.park(s.jobs[j.key], ['captcha'])), false);
  // changed reasons: a change
  assert.equal(store.updateState((s) => work.park(s.jobs[j.key], ['captcha', 'login'])), true);
  // changed content (key includes the hash): a change
  store.updateState((s) => { s.jobs[j.key].hash = 'other'; });
  assert.equal(store.updateState((s) => work.park(s.jobs[j.key], ['captcha', 'login'])), true);
});

test('the notify line: a new item notifies once, an unchanged parked set does not, a changed reason does', () => {
  const j = mkJob({ company: 'Globex' });
  reset([j]);
  store.updateState((s) => work.park(s.jobs[j.key], ['captcha']));
  const round = () => work.workList({ now: NOW, commit: true, unattended: true });
  const first = round();
  assert.match(first.notify, /Globex/);
  assert.ok(first.notify.length < 200);
  assert.doesNotMatch(first.notify, /[*_`#\[\]]/);
  assert.equal(round().notify, null);
  store.updateState((s) => work.park(s.jobs[j.key], ['login']));
  assert.ok(round().notify);
  assert.equal(round().notify, null);
});

test('an attended turn gives no push line and marks nothing as pushed: the person is in the chat', () => {
  const j = mkJob({ status: 'apply_ready', company: 'Globex' });
  reset([j]);
  assert.equal(work.workList({ now: NOW, commit: true }).notify, null, 'J work --commit in the person\'s turn');
  assert.equal(runJobs(home, ['work', '--commit']).json.notify, null, 'the command line too');
  assert.match(work.workList({ now: NOW, commit: true, unattended: true }).notify, /Globex is ready for your yes/, 'a later woken round still pushes what the person was not shown');
  reset([mkJob({ status: 'apply_ready', company: 'Initech' })]);
  runJobs(home, ['report']);
  assert.equal(work.workList({ now: NOW, commit: true, unattended: true }).notify, null, 'the report showed it: no push');
});

test('at most one push a day: a later change that day is held and goes out with the next day\'s push', () => {
  const co = (n) => mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${n}`, status: 'apply_ready', company: `Co${n}` });
  reset([co(1)]);
  const round = (at) => work.workList({ now: at, commit: true, unattended: true });
  assert.match(round(Date.now()).notify, /Co1 is ready for your yes/);
  assert.equal(runJobs(home, ['notify', 'result', 'sent']).code, 0);
  const noon = new Date(); noon.setHours(12, 0, 0, 0);
  const today = noon.getTime();
  store.updateState((s) => { s.jobs[co(2).key] = co(2); });
  const held = round(today);
  assert.equal(held.notify, null, 'a second change the same day: no line');
  assert.equal(held.notifyQuiet, true, 'held, so the watcher keeps it as not yet pushed');
  store.updateState((s) => { s.jobs[co(3).key] = co(3); });
  assert.equal(round(today + 3600000).notify, null, 'still the same day');
  const next = round(today + 24 * 3600000).notify;
  assert.match(next, /2 jobs are ready for your yes/, 'the next day: one push carries both held changes');
  assert.equal(round(today + 24 * 3600000 + 60000).notify, null, 'once');
  runJobs(home, ['notify', 'result', 'unknown']);
  store.updateState((s) => { s.jobs[co(4).key] = co(4); });
  assert.equal(round(Date.now()).notify, null, 'an answer that cannot tell counts as a push');
});

test('applications waiting for a yes notify; notify_off and quiet hours silence it', () => {
  reset([mkJob({ status: 'apply_ready' }), mkJob({ status: 'apply_ready' })]);
  assert.match(work.workList({ now: NOW, unattended: true }).notify, /2 jobs are ready for your yes/);
  overlay.addRule({ effect: 'notify_off', value: true, words: 'stop notifying me' });
  assert.equal(work.workList({ now: NOW, unattended: true }).notify, null);
  overlay.removeRule(overlay.loadOverlay().rules[0].id);
  const h = new Date(NOW).getHours();
  overlay.addRule({ effect: 'notify_quiet_hours', value: `${h}-${(h + 2) % 24}`, words: 'no pushes at night' });
  assert.equal(work.workList({ now: NOW, commit: true, unattended: true }).notify, null);
  // not committed while quiet, so it still pushes after quiet hours
  overlay.removeRule(overlay.loadOverlay().rules[0].id);
  assert.ok(work.workList({ now: NOW, commit: true, unattended: true }).notify);
});

test('the lease is refused while fresh and reclaimed when stale', async () => {
  reset();
  assert.equal((await lease.claimLease({ holder: 'a', now: NOW })).ok, true);
  const refused = await lease.claimLease({ holder: 'b', now: NOW + 60000 });
  assert.equal(refused.ok, false);
  assert.equal(refused.heldBy, 'a');
  assert.equal((await lease.claimLease({ holder: 'b', now: NOW + 4 * 60000 })).ok, true);
  assert.equal(lease.heartbeat('a', NOW + 5 * 60000), false);
  assert.equal(lease.heartbeat('b', NOW + 5 * 60000), true);
});

test('a quiet watcher tick prints nothing; news prints once', async () => {
  reset();
  await lease.claimLease({ holder: 'w', now: NOW });
  const seen = { sig: null };
  assert.deepEqual((await watcher.tick({ holder: 'w', now: NOW + 1000, seen })).lines, []);
  store.updateState((s) => { const j = mkJob(); s.jobs[j.key] = j; });
  const t1 = await watcher.tick({ holder: 'w', now: NOW + 2000, seen });
  assert.equal(t1.lines.length, 1);
  assert.match(t1.lines[0], /1 new_job/);
  assert.deepEqual((await watcher.tick({ holder: 'w', now: NOW + 3000, seen })).lines, []);
});

test('a watcher that lost its lease says so and stops', async () => {
  reset();
  await lease.claimLease({ holder: 'x', now: NOW });
  const r = await watcher.tick({ holder: 'someone-else', now: NOW + 1000, seen: { sig: null } });
  assert.equal(r.stop, true);
});

test('arm arms once: a live watcher of another session holds the lease, and a stale lease or a dead process is reclaimed', () => {
  reset();
  const a = runJobs(home, ['arm']);
  assert.equal(a.json.armed, true);
  assert.match(a.json.watch, /J watch/);
  assert.equal(a.json.monitor, undefined, 'no Monitor command');
  const live = () => store.updateState((s) => { s.lease = { holder: 'w1', heartbeat: new Date().toISOString(), lastTick: new Date().toISOString(), pid: process.pid }; });
  live();
  assert.equal(runJobs(home, ['arm']).json.armed, false, 'a live watcher holds it');
  store.updateState((s) => { s.lease.lastTick = new Date(Date.now() - 3 * 60000).toISOString(); s.lease.heartbeat = s.lease.lastTick; });
  assert.equal(runJobs(home, ['arm']).json.armed, true, 'a lease older than twice the tick interval is reclaimed');
  store.updateState((s) => { s.lease = { holder: 'w2', heartbeat: new Date().toISOString(), lastTick: new Date().toISOString(), pid: 2147483000 }; });
  assert.equal(runJobs(home, ['arm']).json.armed, true, 'a dead process is reclaimed');
});
