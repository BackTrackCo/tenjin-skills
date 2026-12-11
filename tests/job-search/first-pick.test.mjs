import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { JOBS, OFFLINE, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

// The first-run pick: the first search stops at the list, and only the jobs the person keeps are worked on. Later rounds and a person
// who started before the pick existed work as before.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const prep = await import(`${S}prepare.mjs`);
const work = await import(`${S}work.mjs`);
const ss = await import(`${S}searchstate.mjs`);
const lines = await import(`${S}joblines.mjs`);
const { REFERRAL_QUESTION } = await import(`${S}referral.mjs`);

const J = (...a) => runJobs(home, a, { offline: true });
const dir = () => path.join(process.env.TENJIN_SKILLS_DIR, 'job-search');
const empty = { rules: [], lessons: [] };
const PROFILE = { applyMode: 'attended', places: ['Berlin'], search: { role: 'software engineer', place: 'Berlin' }, facts: { first_name: 'Ada', email: 'ada@example.test' }, eeoText: 'Decline every voluntary demographic question (test placeholder).', resumeText: 'Ada builds compilers.', updates: false };
const plain = [{ label: 'First name', required: true, type: 'input_text' }, { label: 'Email', required: true, type: 'input_text' }, { label: 'Resume', required: true, type: 'input_file' }];
const key = (n) => `https://boards.greenhouse.io/acme/jobs/${n}`;
// A job the first search found and the check kept: reviewed, with an exact employer posting, ready to be prepared in code.
const checked = (n, over = {}) => mkJob({ key: key(n), status: 'reviewed', mark: 'fit', fit: 90 - n, company: `Co${n}`, title: `Engineer ${n}`, questions: plain, layoffCheckedAt: '2026-12-01T00:00:00Z', checkedAt: '2026-12-01T00:00:00Z', ...over });
// A new person: the first `J start record` opens the pick (none with `--no-pick` in `record`). `first: false` is a person who started before it existed.
function fresh(jobs = [], { first = true, profile = PROFILE, record = [] } = {}) {
  for (const f of ['rules.json', 'profile.json', 'board-server.json']) fs.rmSync(path.join(dir(), f), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of jobs) s.jobs[j.key] = j; });
  J('profile', 'set', JSON.stringify(profile));
  if (first) assert.equal(J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--where', 'employer', ...record).code, 0);
  else store.updateState((s) => { s.start = { firstAt: '2026-11-01T00:00:00.000Z', positionsAt: '2026-11-01T00:00:00.000Z' }; });
  return profile;
}
const status = (n) => store.loadState().jobs[key(n)].status;
const worked = () => Object.values(store.loadState().jobs).filter((j) => !['new', 'reviewed'].includes(j.status)).map((j) => j.key).sort();

test('the first start record opens the pick, a second one does not, and a person who started before has none', () => {
  fresh();
  assert.equal(store.loadState().start.pick.status, 'pending');
  store.updateState((s) => { s.start.pick = { status: 'done', doneAt: new Date().toISOString(), how: 'none' }; });
  J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--where', 'employer');
  assert.equal(store.loadState().start.pick.status, 'done', 'a second start record leaves the pick as it is');
  fresh([], { first: false });
  assert.equal(store.loadState().start.pick, undefined);
});

test('--no-pick: the first start record opens no pick, and the first search\'s jobs are worked on with no J keep', async () => {
  const profile = fresh([checked(1), checked(2)], { record: ['--no-pick'] });
  assert.equal(store.loadState().start.pick, undefined);
  assert.equal(store.loadState().start.moneyEligible, true, 'the paid extras question is still due');
  assert.deepEqual(work.plannedJobs(store.loadState(), profile, empty).map((j) => j.key), [key(1), key(2)]);
  await prep.prepareInCode({ fetch: null, profile });
  assert.deepEqual(worked(), [key(1), key(2)], 'prepared as in every later round');
  assert.ok(!J('report').stdout.split('\n').some((l) => /^\d+\. Co/.test(l)), 'no pick list in the report');
});

test('--later saves when to offer more; J report hands it to the agent after the pick and a finished round, until J start later done', () => {
  const laterOf = () => { const m = J('report').stdout.match(/^later \(for you, not the person\): (.*)$/m); return m ? JSON.parse(m[1]) : null; };
  const endRound = () => store.updateState((s) => { ss.endRound(s, {}); });
  fresh([checked(1)], { record: ['--no-pick', '--later', 'after the first round'] });
  assert.equal(store.loadState().start.later.words, 'after the first round');
  assert.equal(laterOf(), null, 'no round has finished yet');
  endRound();
  store.updateState((s) => { s.jobs[key(1)].status = 'submitted'; });
  assert.deepEqual(laterOf(), { words: 'after the first round', mode: 'attended', rounds: 1, sent: 1 });
  assert.equal(J('start', 'later', 'done').code, 0);
  assert.equal(laterOf(), null, 'offered: not again');
  J('start', 'later', 'after a few applications');
  assert.equal(laterOf().words, 'after a few applications', 'new words bring it back');
  // a pending pick comes first
  fresh([checked(1)], { record: ['--later', 'after the first round'] });
  endRound();
  assert.equal(laterOf(), null);
  J('keep', '--none');
  assert.equal(laterOf().rounds, 1);
  // no --later: never
  fresh([checked(1)], { record: ['--no-pick'] });
  endRound();
  assert.equal(laterOf(), null);
});

test('a pending pick blocks the shortlist: through J work, through prepareInCode as the watcher calls it, and in the transition op', async () => {
  const profile = fresh([checked(1), checked(2), checked(3)]);
  assert.deepEqual(work.plannedJobs(store.loadState(), profile, empty), []);
  await prep.prepareInCode({ fetch: null, profile });
  assert.deepEqual(worked(), [], 'the watcher\'s prepare pass prepares nothing');
  assert.equal(J('work', '--commit').code, 0);
  assert.deepEqual(worked(), [], 'J work prepares nothing');
  assert.throws(() => store.applyOps([{ op: 'transition', key: key(1), to: 'shortlisted' }]), /keep/);
  assert.equal(status(1), 'reviewed');
  // the same jobs for a person with no pick are prepared as before
  fresh([checked(1), checked(2), checked(3)], { first: false });
  await prep.prepareInCode({ fetch: null, profile });
  assert.deepEqual(worked(), [key(1), key(2), key(3)]);
});

test('J keep of named jobs ends the pick: those jobs are prepared, the others stay out, and a kept possible job gets its layoff search', async () => {
  const profile = fresh([checked(1), checked(2), checked(3, { mark: 'possible', fitLine: 'level one step off', layoffCheckedAt: undefined })]);
  const r = J('keep', key(1), key(3));
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(r.json.kept.map((k) => k.key), [key(1), key(3)]);
  assert.deepEqual(r.json.pick, { status: 'done', how: 'picked' });
  assert.match(r.json.next, /J work --commit/);
  await prep.prepareInCode({ fetch: null, profile });
  assert.equal(status(1), 'apply_ready', 'kept: prepared in code');
  assert.equal(status(2), 'reviewed', 'not kept: left alone');
  assert.equal(status(3), 'shortlisted');
  assert.equal(store.loadState().jobs[key(3)].layoffDue, true, 'the keep is the yes a possible job waits for');
  // a key that did not pass the check is refused and lands nothing
  store.updateState((s) => { s.jobs[key(4)] = checked(4, { status: 'skipped' }); });
  assert.equal(J('keep', key(2), key(4)).code, 4);
  assert.ok(!store.loadState().jobs[key(2)].kept);
});

test('--all keeps exactly the jobs the pick shows, best first; --none keeps nothing', () => {
  const jobs = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => checked(n, n === 2 ? { mark: 'possible', fitLine: 'pay unclear' } : {}));
  const profile = fresh(jobs);
  const shown = work.pickList(store.loadState(), profile, empty).map((j) => j.key);
  assert.equal(shown.length, 6);
  assert.equal(shown[5], key(7), 'fit before possible: the possible job is not among the six');
  const r = J('keep', '--all');
  assert.deepEqual(r.json.kept.map((k) => k.key), shown);
  assert.equal(r.json.pick.how, 'all');
  assert.deepEqual(Object.values(store.loadState().jobs).filter((j) => j.kept).map((j) => j.key).sort(), [...shown].sort());

  fresh(jobs);
  const none = J('keep', '--none');
  assert.deepEqual([none.json.kept, none.json.pick.how], [[], 'none']);
  assert.deepEqual(work.plannedJobs(store.loadState(), profile, empty), []);
  fresh(jobs, { first: false });
  assert.equal(J('keep', '--all').code, 4, 'no pick: nothing to keep from');
});

test('after the pick a job checked later is prepared as today; an unkept first-run job gets no contacts, employer page, page open or slot', async () => {
  const lookup = { employerPosting: null, unresolved: 'no_board', careersChecked: false };
  const jobs = [checked(1), checked(2, lookup), checked(3, { otherSystem: { url: 'https://apply.workday.test/acme/3', system: 'workday' } })];
  const profile = fresh(jobs);
  const items = () => work.buildWorkList(store.loadState(), empty, Date.now(), profile).items.filter((i) => ['employer_page', 'open_ready'].includes(i.reason)).map((i) => `${i.reason}:${i.key}`);
  // with no pick, the same jobs get their lookups and pages: the gate is what holds them
  const pick = store.loadState().start.pick;
  store.updateState((s) => { delete s.start.pick; });
  assert.deepEqual(items().sort(), [`employer_page:${key(2)}`, `open_ready:${key(3)}`]);
  store.updateState((s) => { s.start.pick = pick; });
  assert.deepEqual(items(), []);

  J('keep', key(1));
  store.updateState((s) => { s.jobs[key(9)] = checked(9, { status: 'new', mark: undefined, fit: undefined, checkedAt: undefined }); });
  store.applyOps([{ op: 'rank', key: key(9), mark: 'fit', fit: 70, line: '' }, { op: 'transition', key: key(9), to: 'reviewed' }]);
  assert.equal(work.awaitsKeep(store.loadState(), store.loadState().jobs[key(9)]), false, 'checked after the pick: normal rules');
  assert.deepEqual(work.plannedJobs(store.loadState(), profile, empty).map((j) => j.key), [key(1), key(9)]);
  assert.deepEqual(items(), [], 'the unkept first-run jobs still get no lookup and no page');
  // the weekly contacts take the kept and the later jobs only
  store.updateState((s) => { s.money = { answer: 'contacts', features: ['contacts'] }; s.contactsPlan = { on: true, since: new Date().toISOString(), lastAt: null }; });
  store.updateState((s) => work.weeklyContacts(s, { rules: [{ effect: 'contact_count', value: 'all' }] }));
  assert.deepEqual([...store.loadState().contactsRequested].sort(), [key(1), key(9)]);
});

test('J report shows the pick in list form, best first, stamps when it was shown, and holds the referral question until after the pick', () => {
  const jobs = [checked(1, { city: 'San Francisco', salary: '$200,000 - $320,000' }), checked(2, { mark: 'possible', fitLine: 'pay unclear' }), checked(3)];
  fresh(jobs);
  const out = J('report').stdout;
  const listed = out.split('\n').filter((l) => /^\d+\. /.test(l));
  assert.deepEqual(listed.map((l) => l.match(/^\d+\. (Co\d)/)[1]), ['Co1', 'Co3', 'Co2'], 'fit before possible, then by score');
  assert.equal(listed[0], `1. ${lines.jobLine(jobs[0])}`);
  assert.ok(!out.includes(REFERRAL_QUESTION), 'the referral question waits for the pick');
  const shownAt = store.loadState().start.pick.shownAt;
  assert.ok(shownAt);
  J('report');
  assert.equal(store.loadState().start.pick.shownAt, shownAt, 'stamped once');
  J('keep', key(1));
  const after = J('report').stdout;
  assert.ok(after.includes(REFERRAL_QUESTION), 'the first report after the pick asks it');
  assert.ok(!after.split('\n').some((l) => /^\d+\. Co/.test(l)), 'no pick list after the pick');
});

test('the person answers with the numbers of the list the report showed, even after a later check changes the order', () => {
  fresh([checked(1), checked(2), checked(3)]);
  J('report');
  store.updateState((s) => { s.jobs[key(3)].fit = 99; }); // a later check moves Co3 to the top of the list
  assert.equal(J('keep', '9').code, 4, 'no line 9 on the list');
  const r = J('keep', '1', '3');
  assert.deepEqual(r.json.kept.map((k) => k.key), [key(1), key(3)], 'lines 1 and 3 of the list the person saw');
  assert.equal(store.loadState().start.pick.how, 'picked');
});

test('a pending pick holds the freelance question and the writing sample question', () => {
  fresh([checked(1)]);
  store.updateState((s) => { s.freelanceOfferAt = new Date().toISOString(); });
  assert.equal(J('work').json.askFreelance, undefined);
  assert.equal(J('write-prompt', '--round').json.askWritingSample, undefined);
  J('keep', '--none');
  assert.ok(J('work').json.askFreelance);
  assert.ok(J('write-prompt', '--round').json.askWritingSample);
});

test('a pick that was shown and not answered ends when the next period\'s search is handed out; its jobs stay out', () => {
  const day = (d, h) => new Date(2026, 11, d, h).getTime();
  const NOW = day(10, 15);
  const profile = fresh([checked(1), checked(2), checked(3)]);
  J('rules', 'add', '--effect', 'period_max', '--value', '2', '--words', 'two a round');
  store.updateState((s) => { s.money = { answer: 'sources', features: ['sources'] }; });
  const pickAt = (shownAt) => store.updateState((s) => { s.start.pick = { status: 'pending', at: new Date(day(9, 9)).toISOString(), ...(shownAt ? { shownAt: new Date(shownAt).toISOString() } : {}) }; });
  const search = (wl) => wl.items.some((i) => i.reason === 'search_due');
  // shown earlier today: still the first period, its three fits fill the need of two, no search and the pick stays
  pickAt(day(10, 9));
  assert.equal(search(work.workList({ now: NOW, commit: true })), false);
  assert.equal(store.loadState().start.pick.status, 'pending');
  // never shown: it stays pending
  pickAt(null);
  work.workList({ now: NOW, commit: true });
  assert.equal(store.loadState().start.pick.status, 'pending');
  // shown yesterday: today's search is due, as the jobs left out count for nothing, and handing it out ends the pick
  pickAt(day(9, 15));
  assert.equal(search(work.workList({ now: NOW, commit: false })), true, 'the watcher sees the search due');
  assert.equal(store.loadState().start.pick.status, 'pending', 'only a committed round ends it');
  assert.equal(search(work.workList({ now: NOW, commit: true })), true);
  const pick = store.loadState().start.pick;
  assert.deepEqual([pick.status, pick.how, pick.doneAt], ['done', 'no_answer', new Date(NOW).toISOString()]);
  assert.deepEqual(work.plannedJobs(store.loadState(), profile, empty, NOW), [], 'the first run\'s jobs stay out unless kept');
});

test('the first committed round opens the board once, with a pick or none; with the board turned off, or for a person with search history, it opens none', async () => {
  const exec = promisify(execFile);
  const { JOB_SEARCH_BOARD, ...rest } = process.env;
  const env = { ...rest, HOME: home, TENJIN_SKILLS_DIR: process.env.TENJIN_SKILLS_DIR, PATH: '/usr/bin:/bin', NODE_OPTIONS: OFFLINE };
  const work1 = async (extra = {}) => JSON.parse((await exec(process.execPath, [JOBS, 'work', '--commit'], { env: { ...env, ...extra } })).stdout);
  // A stand-in for a running board: the report and J work reuse a live one, so no real server starts in this test.
  const token = 'firstpicktesttokenfirstpicktestx';
  const server = http.createServer((req, res) => { res.writeHead(req.headers['x-board-token'] === token ? 200 : 403); res.end('{}'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const record = path.join(dir(), 'board-server.json');
  const started = () => { try { return JSON.parse(fs.readFileSync(record, 'utf8')).pid; } catch { return null; } };
  try {
    fresh();
    fs.writeFileSync(record, JSON.stringify({ port, token, pid: process.pid, at: new Date().toISOString() }));
    const first = await work1();
    assert.ok(first.items.some((i) => i.reason === 'search_due'));
    assert.deepEqual([first.board.url, first.board.open], [`http://127.0.0.1:${port}/#t=${token}`, true]);
    assert.match(first.board.next, /Browser pane/);
    assert.ok(store.loadState().start.boardOpenedAt);
    assert.equal((await work1()).board, undefined, 'once');

    fresh();
    fs.writeFileSync(record, JSON.stringify({ port, token, pid: process.pid, at: new Date().toISOString() }));
    assert.equal((await work1({ JOB_SEARCH_BOARD: 'off' })).board, undefined);
    assert.equal(store.loadState().start.boardOpenedAt, undefined);

    // no pick: the first search opens it too
    fresh([], { record: ['--no-pick'] });
    fs.writeFileSync(record, JSON.stringify({ port, token, pid: process.pid, at: new Date().toISOString() }));
    assert.equal((await work1()).board.open, true);
    // a person who set up before has search history: their board does not open by itself
    fresh([], { first: false });
    store.updateState((s) => { ss.startSearch(s, { kind: 'sweep', input: {}, now: Date.parse('2026-11-01T00:00:00Z') }); });
    fs.writeFileSync(record, JSON.stringify({ port, token, pid: process.pid, at: new Date().toISOString() }));
    const old = await work1();
    assert.ok(old.items.some((i) => i.reason === 'search_due'), 'control: a search is handed out');
    assert.equal(old.board, undefined);
  } finally {
    server.close();
    const pid = started();
    if (pid && pid !== process.pid) try { process.kill(pid); } catch {}
  }
});

test('a job line: company, title, place and a short pay; a pay it cannot shorten safely is left out', () => {
  assert.equal(lines.jobLine({ company: 'Build AI', title: 'ML Engineer, Inference Optimization', city: 'San Francisco', salary: '$200,000 - $320,000' }), 'Build AI, ML Engineer, Inference Optimization · San Francisco · $200K–$320K');
  assert.equal(lines.jobLine({ company: 'Acme', title: 'Engineer', remote: true }), 'Acme, Engineer · Remote');
  assert.equal(lines.payShort('150000-200000 USD/year'), '$150K–$200K');
  assert.equal(lines.payShort('$180k – $220k'), '$180K–$220K');
  assert.equal(lines.payShort('€60.000 - €80.000'), '€60K–€80K');
  for (const t of ['$200,000', '$149,500 \u2014 $187,000 CAD', 'CA$136,800 - CA$150,000', '$40 - $60 per hour', '$5,000–$8,000 per month', null]) assert.equal(lines.payShort(t), null, String(t));
});
