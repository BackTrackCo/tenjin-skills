import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const money = await import(`${S}money.mjs`);
const apply = await import(`${S}apply.mjs`);
const report = await import(`${S}report.mjs`);
const watcher = await import(`${S}watcher.mjs`);
const qs = await import(`${S}questions.mjs`);
const ov = await import(`${S}overlay.mjs`);
const paths = await import(`${S}paths.mjs`);
const J = (...a) => runJobs(home, a);
const dir = path.join(home, '.tenjin-skills', 'job-search');
const DAY = 86400000;
const NOW = Date.parse('2026-12-02T10:00:00');
const empty = { rules: [], lessons: [] };
const profile = { search: { role: 'backend engineer', place: 'Berlin' }, frequency: 'daily' };
const writeProfile = (p) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify(p)); };
const readProfile = () => JSON.parse(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8'));
const reset = () => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); store.updateState((s) => { Object.assign(s, store.emptyState()); }); };

// ---- 2: the old EEO answers object holds the person's own words --------------------------------------------------------------
test('an old eeo answers object is kept as text by the J eeo set path, with its own did line; an empty one is dropped', () => {
  reset();
  writeProfile({ facts: { first_name: 'Ada' }, eeo: { answers: { Gender: 'Woman', 'Veteran status': 'No', Race: '  ' } } });
  const r = J('start', 'status');
  assert.match(r.json.upkeep.did.join(' '), /I kept your saved EEO answers in the current format\./);
  const p = readProfile();
  assert.equal(p.eeo, undefined);
  assert.equal(p.eeoText, 'Gender: Woman; Veteran status: No');
  assert.equal(J('start', 'status').json.upkeep, undefined, 'not listed again');
  reset();
  writeProfile({ facts: { first_name: 'Ada' }, eeo: { answers: { Gender: '', Race: '  ' } } });
  J('start', 'status');
  assert.equal(readProfile().eeo, undefined);
  assert.equal(readProfile().eeoText, undefined, 'no non-empty answer: dropped, not converted');
  reset();
  writeProfile({ facts: { first_name: 'Ada' }, eeo: {} });
  J('start', 'status');
  assert.equal(readProfile().eeo, undefined);
});

// ---- 3: the runway ask buys 3 months at the measured pace ---------------------------------------------------------------------
test('the runway ask is sized from the measured pace: the amount added lasts about 3 months at that pace', () => {
  const s = store.emptyState();
  s.tenjin = { status: 'ready', balanceCents: 100 };
  s.money = { answer: 'pick', features: ['sources'] };
  s.paidCalls = Array.from({ length: 10 }, (_, i) => ({ need: 'careers_page', cents: 500, at: new Date(NOW - (i + 1) * DAY).toISOString() }));
  const fitted = money.fundAmount(profile, empty, ['sources'], NOW);
  const a = money.runwayAsk(s, profile, empty, NOW, { attended: true });
  const m = money.monthCents(s, profile, empty, NOW);
  assert.equal(m.measured, true);
  assert.ok(m.cents / 100 > fitted * 3, 'the measured pace is far above the fitted month');
  const months = (100 + a.amount * 100) / m.cents;
  assert.ok(months >= 2.95 && months < 3.2, `lasts about 3 months at the measured pace, got ${months}`);
  assert.match(a.question.questions[0].question, /Add \$\d+ once so that it lasts about 3 months\?$/);
  // a low balance on a small pace keeps the minimum
  const t = store.emptyState();
  t.tenjin = { status: 'ready', balanceCents: 5 };
  t.money = { answer: 'pick', features: ['sources'] };
  assert.ok(money.runwayAsk(t, profile, empty, NOW, { attended: true }).amount >= 5);
});

// ---- 9: no balance, no "to make it last" ---------------------------------------------------------------------------------------
test('a balance of 0 gets the plain amount line', () => {
  const top = money.topUp(6, 0);
  assert.equal(money.fundSentence({ top, balanceCents: 0, monthCents: 300, status: 'unfunded' }), `You add $${top.add} once; nothing renews.`);
  assert.doesNotMatch(money.fundSentence({ top, balanceCents: 0, monthCents: 300, status: 'unfunded' }), /3 months/);
  assert.match(money.fundSentence({ top: money.topUp(6, 200), balanceCents: 200, monthCents: 300, status: 'ready' }), /To make it last about 3 months, add \$\d+ once/);
});

// ---- 4: the watcher says the did lines ------------------------------------------------------------------------------------------
test('after an update, J watch does not start until the did lines of upkeep are said', async () => {
  reset();
  writeProfile({ resumeText: 'Ada Lovelace\nada@example.com\n', facts: { first_name: 'Ada', last_name: 'Lovelace' } });
  store.updateState((s) => { s.upkeepStamp = 'older'; s.notesSeen = 4; });
  const lines = [];
  const r = await watcher.runWatcher({ holder: 'h1', write: (l) => lines.push(l), maxTicks: 1, sleep: async () => {} });
  assert.equal(r.reason, 'upkeep_did');
  assert.match(lines.join('\n'), /Say these lines in the chat as printed, then start J watch again\./);
  assert.match(lines.join('\n'), /- I use the email from your resume: ada@example\.com\./);
  assert.equal(readProfile().facts.email, 'ada@example.com');
  assert.equal(store.loadState().upkeepStamp, paths.codeHash(), 'the stamp is saved: the next start goes on');
});

// ---- 12: a top job with a hold warning waits for a yes ---------------------------------------------------------------------------
test('in an auto mode a fit job of 90 or more with a hold warning needs the person\'s yes, and goes out after it', () => {
  const job = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/9', status: 'prepared', mark: 'fit', fit: 95, holdWarnings: ['layoff'] });
  assert.equal(apply.unattendedNeedsYes(job, {}), true);
  assert.equal(apply.unattendedNeedsYes({ ...job, holdWarnings: [] }, {}), false);
  assert.equal(apply.unattendedNeedsYes({ ...job, holdWarnings: [], warnings: ['injection_suspected'] }, {}), true);
  const st = { ...store.emptyState(), approvals: {} };
  assert.equal(report.yesNeeded(st, { applyMode: 'auto_no_new' }, job, empty), true, 'the report asks for a yes');
  assert.equal(report.yesNeeded(st, { applyMode: 'auto_no_new' }, { ...job, holdWarnings: [] }, empty), false, 'without the warning no yes is asked');
  // the gate keeps refusing it unattended, and that reason never parks the job
  const u = { hosts: ['*'], roles: ['engineer'], places: ['Berlin'], minScore: 50 };
  const refused = apply.unattendedRuleFailure({ ...job, title: 'Engineer', ats: 'greenhouse', placeFit: 'yes', placeFitFor: ['Berlin'] }, { unattended: u }, empty);
  assert.equal(refused, 'warning_blocks_unattended');
  const src = fs.readFileSync(new URL(`${S}../jobs.mjs`, import.meta.url), 'utf8');
  assert.match(src, /'score_below_unattended_bar', 'warning_blocks_unattended'/);
});

// ---- 13: the board's commands carry no upkeep ----------------------------------------------------------------------------------
test('with JOB_SEARCH_FROM_BOARD=1 a command prints no upkeep and does not run it; without it the same command does', () => {
  reset();
  writeProfile({ resumeText: 'Ada Lovelace\nada@example.com\n', facts: { first_name: 'Ada', last_name: 'Lovelace' } });
  store.updateState((s) => { s.upkeepStamp = 'older'; });
  const old = process.env.JOB_SEARCH_FROM_BOARD;
  process.env.JOB_SEARCH_FROM_BOARD = '1';
  try {
    const r = J('tenjin');
    assert.equal(r.json.upkeep, undefined);
    assert.equal(readProfile().facts.email, undefined, 'the code items did not run');
  } finally { if (old === undefined) delete process.env.JOB_SEARCH_FROM_BOARD; else process.env.JOB_SEARCH_FROM_BOARD = old; }
  const again = J('tenjin');
  assert.match(again.json.upkeep.did.join(' '), /ada@example\.com/);
});

// ---- 12, the whole path: an auto mode, a top job with a hold warning ------------------------------------------------------------
test('the whole path: the gate refuses it with no person, the report waits for a yes, the approval shows the warning, and after the yes it goes out', () => {
  const NOW2 = Date.parse('2026-11-23T12:00:00Z');
  const U = { roles: ['engineer'], places: ['Berlin'], remote: false, excludeCompanies: [], excludeLevels: [], minScore: 70, hosts: ['greenhouse'] };
  const prof = { applyMode: 'auto_no_new', eeoText: 'Decline every voluntary demographic question (test placeholder).', unattended: { ...U }, referralList: { answeredAt: '2026-11-25T00:00:00.000Z', words: 'none' } };
  const job = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/12', title: 'Engineer', status: 'apply_ready', fit: 95, mark: 'fit', salary: '110000-130000 EUR', placeFit: 'yes', placeFitFor: ['Berlin'], sheet: { hash: 'sh1', passed: true, eeoMissing: false, fields: [] }, verifiedAt: new Date(NOW2 - 3600000).toISOString(), warnings: ['layoff announced'], holdWarnings: ['layoff announced'] });
  const state = store.emptyState();
  state.jobs[job.key] = job;
  apply.recordConsent(state, prof, empty, NOW2, 'skip');
  state.consent.dryRun = { records: [{ key: 'd' }], confirmedAt: new Date(NOW2).toISOString(), rulesHash: ov.rulesHash(prof, empty) };
  const next = (mode) => apply.applyNext({ state, profile: prof, overlay: empty, mode, now: NOW2, batchOpen: true });
  // no person: refused, and the reason is one that never parks it
  const un = next('unattended');
  assert.equal(un.handout, null);
  assert.deepEqual(un.queue.map((x) => x.reason), ['warning_blocks_unattended']);
  // the report waits for the person's yes and does not say applying next
  const text = report.renderReport(state, empty, { now: NOW2, profile: prof, short: true });
  assert.match(text, /Ready for your yes \(1\):\n- Acme, Engineer/);
  assert.doesNotMatch(text, /applying next/);
  // the approval shows the warning
  const q = qs.approvalQuestions(state.jobs[job.key], 'employer');
  assert.ok(q.application.includes('warning: layoff announced'));
  // after the person's yes, the attended path sends it out
  assert.equal(next('attended').handout, null, 'no yes yet');
  state.approvals[job.key] = { sheetHash: 'sh1', at: new Date(NOW2).toISOString() };
  const after = next('attended');
  assert.equal(after.handout.key, job.key);
  assert.equal(after.handout.submit, true);
  assert.match(report.renderReport(state, empty, { now: NOW2, profile: prof, short: true }), /approved, applying next/);
});
