import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fakeFetch, fixture, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const ref = await import(`${S}referral.mjs`);
const sheet = await import(`${S}sheet.mjs`);
const prep = await import(`${S}prepare.mjs`);
const work = await import(`${S}work.mjs`);
const up = await import(`${S}uploads.mjs`);
const verify = await import(`${S}verify.mjs`);
const apply = await import(`${S}apply.mjs`);
const approval = await import(`${S}approval.mjs`);
const writing = await import(`${S}writing.mjs`);
const report = await import(`${S}report.mjs`);
const ev = await import(`${S}events.mjs`);
const router = await import(`${S}router.mjs`);
const routed = await import(`${S}routed.mjs`);

const J = (...a) => runJobs(home, a);
const FAKE = path.join(import.meta.dirname, 'helpers', 'fake-tenjin.mjs');
const FX = {
  jobs: fixture('router/job-postings.json'),
  x: fixture('router/x-posts.json'),
  exa: fixture('router/exa-search.json'),
  company: fixture('router/company-lookup.json'),
  people: fixture('router/people-search.json'),
};
const EEO = 'Decline every voluntary demographic question (test placeholder).';
const U = { roles: ['engineer'], places: ['Berlin'], remote: false, minScore: 50, hosts: ['*'] };
const NOW = Date.parse('2026-11-25T12:00:00Z');
const empty = { rules: [], lessons: [] };
const stateDir = () => path.join(process.env.TENJIN_SKILLS_DIR, 'job-search');
const profileFile = () => JSON.parse(fs.readFileSync(path.join(stateDir(), 'profile.json'), 'utf8'));

function reset(jobs = [], profile = { eeoText: EEO, applyMode: 'auto_write', unattended: U }) {
  fs.rmSync(path.join(stateDir(), 'rules.json'), { force: true });
  fs.rmSync(path.join(stateDir(), 'profile.json'), { force: true });
  store.updateState((s) => {
    Object.assign(s, store.emptyState(), { money: { answer: 'pick', features: ['sources'] } });
    for (const j of jobs) s.jobs[j.key] = j;
  });
  J('profile', 'set', JSON.stringify(profile));
}

const mkReadyJob = (n, company, over = {}) => mkJob({
  key: `https://jobs.site${n}.test/${encodeURIComponent(company)}/jobs/${n}`,
  status: 'apply_ready',
  company,
  title: 'Software Engineer',
  city: 'Berlin',
  fit: 90,
  placeFit: 'yes',
  placeFitFor: ['Berlin'],
  verifiedAt: new Date().toISOString(),
  employerPosting: { url: `https://jobs.site${n}.test/${encodeURIComponent(company)}/jobs/${n}`, system: 'employer_site', token: null, jobId: null, source: 'careers_page', confidence: 'confirmed' },
  sheet: { hash: `h${n}`, passed: true, eeoMissing: false, unanswered: [], forbidden: [], fields: [] },
  ...over,
});

function setupAuto(jobs, extraProf = {}) {
  reset(jobs, { eeoText: EEO, applyMode: 'auto_write', unattended: U, ...extraProf });
  J('rules', 'add', '--effect', 'period_max', '--value', '5', '--words', 'five');
  J('consent', 'record', 'unattended', '--optional-writing', 'skip');
  for (const j of jobs) J('dryrun', 'record', j.key, '{}');
  J('dryrun', 'confirm');
}

function fakeTenjinMcp(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faketenjin-r3-'));
  const sf = path.join(dir, 'script.json');
  const lf = path.join(dir, 'log.jsonl');
  fs.writeFileSync(sf, JSON.stringify(script));
  const bin = path.join(dir, 'tenjin');
  fs.writeFileSync(bin, `#!/bin/sh\nFAKE_SCRIPT="${sf}" FAKE_LOG="${lf}" exec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  return { bin, log: () => (fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}
const mcpClient = (f, timeouts = {}) => new router.RouterClient({ bin: f.bin, timeouts: { ...router.TIMEOUTS, shutdown: 300, ...timeouts } });

function installReadyTenjin(markerFile = null) {
  const dir = path.join(home, '.local', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const script = [
    '#!/bin/sh',
    'case "$1" in',
    '  --version) echo "0.1.0-alpha.99";;',
    '  balance) echo \'{"ok":true,"data":{"balance":{"atomic":"5000000","usd":"5.00"}}}\';;',
    markerFile ? `  mcp) echo "called" >> "${markerFile}"; exit 1;;` : '  mcp) exit 1;;',
    '  *) exit 1;;',
    'esac',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'tenjin'), script, { mode: 0o755 });
  return () => fs.rmSync(path.join(dir, 'tenjin'), { force: true });
}

// ---- Finding 1: job held for referral_pending unparks when resolved ----------------------------------------------
test('R3 #1: job parked for referral_pending unparks automatically on referral in, without, remove and list set', () => {
  for (const [label, resolve] of [
    ['in', () => J('referral', 'in', 'Acme Placeholder')],
    ['without', () => J('referral', 'without', 'Acme Placeholder')],
    ['remove', () => J('referral', 'remove', 'Acme Placeholder', '--words', 'drop Acme Placeholder')],
    ['list set', () => J('referral', 'list', 'set', '--words', 'none', '--json', '[]')],
  ]) {
    const a = mkReadyJob(1, 'Acme Placeholder');
    setupAuto([a]);
    J('referral', 'list', 'set', '--words', 'Acme Placeholder (Alice)', '--json', '[{"company": "Acme Placeholder", "referrer": "Alice"}]');
    J('batch', 'open', '--unattended');
    const held = J('apply', 'next', '--unattended');
    assert.deepEqual(held.json.queue, [{ key: a.key, reason: 'referral_pending' }], label);
    assert.deepEqual(store.loadState().jobs[a.key].parked.reasons, ['referral_pending'], `${label}: parked on hold`);
    J('batch', 'close');

    // Resolve WITHOUT manually clearing job.parked.
    const res = resolve();
    assert.equal(res.code, 0, `${label}: ${res.stdout}`);
    assert.equal(store.loadState().jobs[a.key].parked, null, `${label}: unparked`);

    J('batch', 'open', '--unattended');
    const next = J('apply', 'next', '--unattended');
    assert.equal(next.code, 0, `${label}: ${next.stdout}`);
    assert.equal(next.json.handout.key, a.key, `${label}: handed out after unpark`);
    J('batch', 'close');
  }

  // Other park reasons stay intact when referral_pending is stripped.
  const b = mkReadyJob(2, 'Acme Placeholder');
  setupAuto([b]);
  J('referral', 'list', 'set', '--words', 'Acme Placeholder', '--json', '[{"company": "Acme Placeholder"}]');
  store.updateState((s) => { s.jobs[b.key].parked = { key: `${b.key}@${b.hash}`, reasons: ['captcha', 'referral_pending'] }; });
  assert.equal(J('referral', 'in', 'Acme Placeholder').code, 0);
  assert.deepEqual(store.loadState().jobs[b.key].parked.reasons, ['captcha']);
});

// ---- Finding 2: stale referral never stays baked into sheet ------------------------------------------------------
test('R3 #2: referral without, remove and name rebuild sheets and drop stale approvals and submitNow', () => {
  const qs = [
    { label: 'First Name', required: true, type: 'input_text' },
    { label: 'Referred by', required: false, type: 'input_text' },
    { label: 'How did you hear about this job?', required: true, type: 'multi_value_single_select', options: ['Job board', 'Employee referral', 'Other'] },
  ];
  // the writer picked "Employee referral" while a referrer was on file
  const fieldMap = { 'first name': { source: 'first_name' }, 'referred by': { source: 'referral' }, 'how did you hear about this job': { source: 'heard_about', option: 'Employee referral', by: { heard: 'Job board', referrer: 'Alice' } } };
  const a = mkReadyJob(3, 'Acme Placeholder', { status: 'prepared', questions: qs, via: 'routed', fieldMap });
  reset([a], { eeoText: EEO, applyMode: 'attended', facts: { first_name: 'Ada' } });
  J('referral', 'list', 'set', '--words', 'Acme Placeholder (Alice)', '--json', '[{"company": "Acme Placeholder", "referrer": "Alice"}]');
  J('referral', 'in', 'Acme Placeholder'); // a pending referral holds the job from any yes
  const qFile = path.join(home, 'q-r3-2.json');
  fs.writeFileSync(qFile, JSON.stringify(qs));
  assert.equal(J('sheet', 'build', a.key, '--questions', qFile).code, 0);
  assert.equal(J('sheet', 'check', a.key).code, 0);

  let st = store.loadState();
  const hAlice = st.jobs[a.key].sheet.hash;
  assert.equal(st.jobs[a.key].sheet.fields.find((f) => f.label === 'Referred by').value, 'Alice');
  assert.equal(st.jobs[a.key].sheet.fields.find((f) => /hear/i.test(f.label)).value, 'Employee referral');
  assert.equal(J('approve', a.key).code, 0);
  store.updateState((s) => { s.jobs[a.key].submitNow = { sheetHash: hAlice, at: new Date().toISOString() }; s.jobs[a.key].inFlight = { mode: 'attended', sheetHash: hAlice, at: new Date().toISOString() }; });

  // Rename Alice -> Bob: sheet updates, hash changes, old approval/submitNow cleared.
  assert.equal(J('referral', 'name', 'Acme Placeholder', 'Bob').code, 0);
  st = store.loadState();
  const hBob = st.jobs[a.key].sheet.hash;
  assert.notEqual(hBob, hAlice);
  assert.equal(st.jobs[a.key].sheet.fields.find((f) => f.label === 'Referred by').value, 'Bob');
  assert.equal(st.approvals[a.key], undefined, 'stale approval dropped on rename');
  assert.equal(st.jobs[a.key].submitNow, null, 'stale submitNow dropped on rename');
  assert.equal(approval.maySubmit(st, profileFile(), empty, a.key, hAlice, true).ok, false);

  assert.equal(st.jobs[a.key].sheet.fields.find((f) => /hear/i.test(f.label)).value, 'Employee referral', 'a referrer is still on file');

  // Approve Bob's sheet, then switch to referral without: Bob disappears, the pick made with a referrer is asked again, approval cleared.
  assert.equal(J('approve', a.key).code, 0);
  assert.equal(J('referral', 'without', 'Acme Placeholder').code, 0);
  st = store.loadState();
  const hWithout = st.jobs[a.key].sheet.hash;
  assert.notEqual(hWithout, hBob);
  assert.equal(st.jobs[a.key].sheet.fields.find((f) => f.label === 'Referred by'), undefined, 'referrer removed from sheet');
  assert.equal(st.jobs[a.key].sheet.fields.find((f) => /hear/i.test(f.label)), undefined, 'never a guess');
  assert.deepEqual(st.jobs[a.key].sheet.unanswered.map((u) => [u.label, u.ask]), [['How did you hear about this job?', true]]);
  assert.equal(st.approvals[a.key], undefined, 'stale approval dropped on without');
  assert.equal(st.jobs[a.key].sheet.passed, false);

  // Required Referred by field becomes failing/prepared when referral is removed.
  const reqQs = [
    { label: 'First Name', required: true, type: 'input_text' },
    { label: 'Referred by', required: true, type: 'input_text' },
  ];
  const b = mkReadyJob(4, 'Beta Placeholder', { status: 'prepared', questions: reqQs });
  reset([b], { eeoText: EEO, applyMode: 'auto_write', unattended: U, facts: { first_name: 'Ada' } });
  J('referral', 'list', 'set', '--words', 'Beta Placeholder (Pat)', '--json', '[{"company": "Beta Placeholder", "referrer": "Pat"}]');
  fs.writeFileSync(qFile, JSON.stringify(reqQs));
  J('sheet', 'build', b.key, '--questions', qFile);
  J('sheet', 'check', b.key);
  assert.equal(store.loadState().jobs[b.key].status, 'apply_ready');
  assert.equal(J('referral', 'remove', 'Beta Placeholder', '--words', 'remove Beta Placeholder').code, 0);
  st = store.loadState();
  assert.equal(st.jobs[b.key].sheet.passed, false);
  assert.equal(st.jobs[b.key].status, 'prepared');
  assert.deepEqual(st.jobs[b.key].sheet.unanswered.map((u) => u.label), ['Referred by']);
});

// ---- Finding 3: J events route refuses when events is off or not due, and J tenjin omits it ----------------------
test('R3 #3: J tenjin omits J events route, and J events route refuses without spending when off or not due', () => {
  const marker = path.join(home, 'mcp-called.log');
  fs.rmSync(marker, { force: true });
  const remove = installReadyTenjin(marker);
  try {
    reset([mkReadyJob(5, 'PostHog')], { search: { role: 'engineer', place: 'San Francisco, CA' } });
    const tj = J('tenjin');
    assert.equal(tj.code, 0, tj.stdout);
    assert.equal(tj.json.status, 'ready');
    assert.doesNotMatch(tj.json.next, /events route/);
    assert.match(tj.json.next, /J search facts.*J contacts route/);

    // Events off/unset: exit 4, zero MCP calls.
    const off = J('events', 'route');
    assert.equal(off.code, 4, off.stdout);
    assert.equal(off.json.why, 'events_off');
    assert.equal(fs.existsSync(marker), false);

    // Events on, but checked recently (not due): exit 4, zero MCP calls.
    J('events', 'on');
    store.updateState((s) => { s.events = { items: {}, shown: [], lastAt: new Date().toISOString() }; });
    const notDue = J('events', 'route');
    assert.equal(notDue.code, 4, notDue.stdout);
    assert.equal(notDue.json.why, 'events_not_due');
    assert.equal(fs.existsSync(marker), false);

    // Events on, no targets: exit 4, no_targets.
    reset([], { search: { role: 'engineer', place: 'San Francisco, CA' }, events: true });
    const noTargets = J('events', 'route');
    assert.equal(noTargets.code, 4, noTargets.stdout);
    assert.equal(noTargets.json.why, 'no_targets');
    assert.equal(fs.existsSync(marker), false);

    // eventsRouteDue allows running right after a due `J events run`, then blocks once lastRouteAt is recorded.
    const s = store.emptyState();
    s.jobs['j1'] = mkReadyJob(6, 'PostHog');
    const p = { events: true };
    assert.equal(ev.eventsRouteDue(s, p, NOW), true, 'initially due');
    s.events.lastAt = new Date(NOW).toISOString();
    s.events.routeWindowAt = new Date(NOW).toISOString();
    assert.equal(ev.eventsRouteDue(s, p, NOW + 5000), true, 'allowed right after due events run');
    s.events.lastRouteAt = new Date(NOW + 6000).toISOString();
    delete s.events.routeWindowAt;
    assert.equal(ev.eventsRouteDue(s, p, NOW + 10000), false, 'blocked after route ran');
  } finally {
    remove();
  }
});

// ---- Finding 4: staged resume inside git working tree is gitignored ----------------------------------------------
test('R3 #4: stageUpload writes .gitignore inside .job-search-upload so git status stays clean', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'git-stage-'));
  const cv = path.join(os.tmpdir(), `cv-${Date.now()}.pdf`);
  fs.writeFileSync(cv, '%PDF-1.4 resume');
  try {
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo }).status, 0);
    fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
    spawnSync('git', ['add', 'README.md'], { cwd: repo });
    spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { cwd: repo });

    const staged = up.stageUpload(cv, { folder: repo });
    assert.equal(staged.ok, true);
    assert.equal(fs.readFileSync(path.join(repo, '.job-search-upload', '.gitignore'), 'utf8'), '*\n');
    const status = spawnSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' });
    assert.equal(status.stdout.trim(), '', 'staged resume folder must not show as untracked in git');

    up.removeStage({ folder: repo });
    assert.equal(fs.existsSync(path.join(repo, '.job-search-upload')), false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(cv, { force: true });
  }
});

const lookupJob = (n) => mkJob({ key: `https://www.example-jobs.test/view/${n}`, status: 'reviewed', employerPosting: null, openConfirmed: false, unresolved: 'no_board', company: `Co${n}`, employerWebsite: `co${n}.test`, fit: 80 });
// ---- Finding 5: round lock heartbeat keeps long rounds locked ----------------------------------------------------
test('R3 #5: routedRounds refreshes roundLock.at while running so long rounds never lose the lock', async () => {
  reset([lookupJob(1), lookupJob(2)], { search: { role: 'software engineer', place: 'New York City' } });
  let virtualNow = NOW;
  const lockSnapshots = [];
  const client = {
    timeouts: router.TIMEOUTS,
    async start() {},
    async close() {},
    async request() {
      virtualNow += 10 * 60 * 1000; // simulate a slow 10-minute step
      await new Promise((r) => setTimeout(r, 35));
      const l = store.loadState().routed.roundLock;
      if (l) lockSnapshots.push(Date.parse(l.at));
      return { status: 'failed', reason: 'test stop' };
    },
  };
  await routed.routedRounds({
    profile: { search: { role: 'software engineer', place: 'New York City' } },
    fetch: fakeFetch({}),
    client,
    now: NOW,
    lockBeatMs: 10,
    clock: () => virtualNow,
  });
  assert.ok(lockSnapshots.length >= 2, `expected multiple snapshots, got ${lockSnapshots.length}`);
  assert.ok(lockSnapshots.at(-1) >= NOW + 20 * 60 * 1000, 'lock timestamp advanced past 15m TTL during the run');
  assert.equal(store.loadState().routed.roundLock, null, 'lock dropped on completion');
});

// ---- Finding 6: busy router.lock does not drop search round silently ---------------------------------------------
test('R3 #6: busy router.lock records held router_busy without stamping lastSearchAt or marking a lookup tried', async () => {
  reset([lookupJob(1)], { search: { role: 'software engineer', place: 'New York City' } });
  const lockFile = path.join(process.env.TENJIN_SKILLS_DIR, 'router.lock');
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'busy-holder', at: Date.now() }));
  try {
    const log = await routed.routedRounds({
      profile: { search: { role: 'software engineer', place: 'New York City' } },
      fetch: fakeFetch({}),
      client: new router.RouterClient({ bin: null }),
      now: NOW,
      lock: { lockFile, timeoutMs: 30, pollMs: 10 },
    });
    const paid = log.filter((e) => e.need);
    assert.ok(paid.length > 0 && paid.every((e) => e.status === 'router_busy'), JSON.stringify(log));
    const st = store.loadState();
    assert.equal(st.routed.lastSearchAt, null, 'lastSearchAt must not be stamped when blocked by router.lock');
    assert.equal((st.jobs['https://www.example-jobs.test/view/1'].routedTried || {}).careers_page, undefined, 'a lookup that did not run is not marked tried: it retries on the next tick');
    assert.ok(st.held.some((h) => /router_busy/.test(h.detail)), 'held records router_busy');
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
});

// ---- Finding 7: changing referrer clears the stale draft -----------------------------------------------------------
test('R3 #7: changing referrer via referral name or referral list set clears the saved draft', () => {
  reset([mkReadyJob(7, 'Acme Placeholder')]);
  J('referral', 'list', 'set', '--words', 'Acme Placeholder (Alice)', '--json', '[{"company": "Acme Placeholder", "referrer": "Alice"}]');
  const draftFile = path.join(home, 'alice-draft.txt');
  fs.writeFileSync(draftFile, 'Hi Alice, could you refer me for the engineering role at Acme Placeholder? Thanks.');
  assert.equal(J('referral', 'draft-save', 'acme placeholder', '--text', draftFile).code, 0);

  // Change referrer Alice -> Bob.
  const rn = J('referral', 'name', 'acme placeholder', 'Bob');
  assert.equal(rn.code, 0, rn.stdout);
  assert.equal(rn.json.clearedDraft, true);
  let p = profileFile();
  assert.equal(p.referrals['acme placeholder'].referrer, 'Bob');
  assert.equal(p.referrals['acme placeholder'].draft, undefined);

  // Save a draft for Bob, then change Bob -> Carol via `referral list set`.
  fs.writeFileSync(draftFile, 'Hi Bob, could you refer me for the engineering role at Acme Placeholder? Thanks.');
  assert.equal(J('referral', 'draft-save', 'acme placeholder', '--text', draftFile).code, 0);
  assert.equal(J('referral', 'list', 'set', '--words', 'Acme Placeholder (Carol)', '--json', '[{"company": "Acme Placeholder", "referrer": "Carol"}]').code, 0);
  p = profileFile();
  assert.equal(p.referrals['acme placeholder'].referrer, 'Carol');
  assert.equal(p.referrals['acme placeholder'].draft, undefined);
});

// ---- Finding 8: routeWarmPaths caches past-employer company_lookup across targets & runs -------------------------
test('R3 #8: routeWarmPaths looks up each unique past employer once across all targets and caches across runs', async () => {
  reset([mkReadyJob(8, 'Target A'), mkReadyJob(9, 'Target B'), mkReadyJob(10, 'Target C')]);
  const companyCalls = [];
  const client = {
    timeouts: router.TIMEOUTS,
    async start() {},
    async close() {},
    async request(args) {
      if (args.tool === 'companyenrich-properties') return { status: 'spec', id: 'o-co', __text: 'company profile lookup' };
      if (typeof args.query === 'string') return { status: 'spec', id: 'o-ppl', __text: 'POST https://x402.orthogonal.com/people/search' };
      if (args.id === 'o-co') {
        companyCalls.push(args.input.name);
        return { status: 'fulfilled', result: JSON.stringify({ name: args.input.name, domain: 'past.test', employees: '11-50', socials: {} }), cost: ['x'] };
      }
      return { status: 'fulfilled', supplier: 'x402.orthogonal.com', result: JSON.stringify({ success: true, total: 0, leads: [] }), cost: ['x'] };
    },
  };
  const prof = {
    resumeHistory: [
      { company: 'Past One', title: 'Engineer', start: '2020-01', end: '2022-01' },
      { company: 'Past Two', title: 'Engineer', start: '2022-02', end: '2024-01' },
    ],
  };
  await routed.routeWarmPaths({ profile: prof, client, now: NOW });
  assert.deepEqual(companyCalls.sort(), ['Past One', 'Past Two'], '2 lookups total across 3 targets, not 6');

  // Second run within TTL: 0 additional company_lookup calls.
  await routed.routeWarmPaths({ profile: prof, client, now: NOW + 3600000 });
  assert.equal(companyCalls.length, 2, 'cached in state.companySizes across runs');
});

// ---- Finding 9: country-wide & state-wide place matching ---------------------------------------------------------
test('R3 #9: unattended place guard fails closed on review placeFit verdict, validates rank placeFit, and invalidates on unattended.places change', () => {
  // No city/country heuristic warnings in screenJob; only exact fact "no place named".
  const usProf = { search: { place: 'United States', remote: false }, includeOld: true };
  for (const loc of [{ city: 'SF Bay Area' }, { city: 'Palo Alto, CA' }, { city: 'NYC' }, { city: 'London, UK' }]) {
    const r = verify.screenJob(mkJob({ city: '', region: '', country: '', remote: false, ...loc }), usProf, [], NOW);
    assert.deepEqual(r, { drop: [], warnings: [] }, `no heuristic place drop or warning for ${JSON.stringify(loc)}`);
  }
  assert.deepEqual(verify.screenJob(mkJob({ city: '', region: '', country: '', remote: false }), usProf, [], NOW).warnings, ['no place named']);

  // Fail-closed unattended guard: Paris TX, London ON, Cambridge MA never slip through without review placeFit === "yes".
  const parisRule = { unattended: { roles: ['engineer'], places: ['Paris, France'], remote: false, minScore: 50, hosts: ['*'] } };
  const londonRule = { unattended: { roles: ['engineer'], places: ['London, UK'], remote: false, minScore: 50, hosts: ['*'] } };
  const cambridgeRule = { unattended: { roles: ['engineer'], places: ['Cambridge, UK'], remote: false, minScore: 50, hosts: ['*'] } };
  assert.equal(apply.unattendedRuleFailure(mkReadyJob(11, 'Acme', { city: 'Paris, TX', country: 'US', placeFit: undefined }), parisRule, empty, NOW), 'place_not_in_rules');
  assert.equal(apply.unattendedRuleFailure(mkReadyJob(12, 'Acme', { city: 'Paris, TX', country: 'US', placeFit: 'no' }), parisRule, empty, NOW), 'place_not_in_rules');
  assert.equal(apply.unattendedRuleFailure(mkReadyJob(13, 'Acme', { city: 'Paris, TX', country: 'US', placeFit: 'unsure' }), parisRule, empty, NOW), 'place_not_in_rules');
  assert.equal(apply.unattendedRuleFailure(mkReadyJob(14, 'Acme', { city: 'London, ON', country: 'CA', placeFit: undefined }), londonRule, empty, NOW), 'place_not_in_rules');
  assert.equal(apply.unattendedRuleFailure(mkReadyJob(15, 'Acme', { city: 'Cambridge, MA', country: 'US', placeFit: 'unsure' }), cambridgeRule, empty, NOW), 'place_not_in_rules');
  assert.equal(apply.unattendedRuleFailure(mkReadyJob(16, 'Acme', { city: 'Paris, France', placeFit: 'yes', placeFitFor: ['Paris, France'] }), parisRule, empty, NOW), null);
  assert.equal(apply.unattendedRuleFailure(mkReadyJob(17, 'Acme', { city: '', remote: true, placeFit: undefined, placeFitFor: undefined }), { unattended: { ...parisRule.unattended, remote: true } }, empty, NOW), 'place_not_in_rules', 'a remote job needs a yes too');

  // rank op records and validates placeFit with the place list it was judged against; a later unattended.places makes it count for nothing.
  const j = mkReadyJob(18, 'Acme', { status: 'new', placeFit: undefined, placeFitFor: undefined });
  reset([j], { eeoText: EEO, applyMode: 'auto_write', unattended: { roles: ['engineer'], places: ['United States'], remote: false, minScore: 50, hosts: ['*'] } });
  assert.equal(J('ops', JSON.stringify([{ op: 'rank', key: j.key, fit: 92, mark: 'fit', placeFit: 'maybe', line: 'x' }])).code, 2, 'invalid placeFit refused');
  assert.equal(J('ops', JSON.stringify([{ op: 'rank', key: j.key, fit: 92, mark: 'fit', placeFit: 'yes', placeFitFor: 'United States', line: 'x' }])).code, 2, 'placeFitFor is a list');
  assert.equal(J('ops', JSON.stringify([{ op: 'rank', key: j.key, fit: 92, mark: 'fit', placeFit: 'yes', placeFitFor: ['United States'], line: 'US match' }])).code, 0);
  assert.equal(store.loadState().jobs[j.key].placeFit, 'yes');
  assert.deepEqual(store.loadState().jobs[j.key].placeFitFor, ['United States']);
  const usRule = { unattended: { roles: ['engineer'], places: ['United States'], remote: false, minScore: 50, hosts: ['*'] } };
  assert.equal(apply.unattendedRuleFailure({ ...store.loadState().jobs[j.key], fit: 92 }, usRule, empty, NOW), null);
  assert.equal(apply.unattendedRuleFailure({ ...store.loadState().jobs[j.key], fit: 92 }, parisRule, empty, NOW), 'place_not_in_rules', 'a verdict for other places counts for nothing');
});

// ---- Finding 10: company context in writing prompts & generic draft specificity flag -----------------------------
test('R3 #10: write-prompt passes company context without raw event quotes', () => {
  const qs = [{ label: 'Why do you want to work here?', required: true, type: 'textarea', maxLength: 500 }];
  const j = mkReadyJob(13, 'Acme Robotics', {
    status: 'shortlisted',
    title: 'Distributed Systems Engineer',
    employerWebsite: 'acmerobotics.test',
    fitLine: 'Strong match on Rust telemetry pipelines',
    questions: qs,
    needsWriting: true,
    sheet: { hash: 'hs', passed: false, eeoMissing: false, unanswered: [{ label: 'Why do you want to work here?', why: 'no draft' }], forbidden: [], fields: [] },
  });
  reset([j], { eeoText: EEO, applyMode: 'attended', facts: { first_name: 'Ada' }, resumeText: 'Ada built Rust consensus systems.' });
  store.updateState((s) => {
    s.contacts[j.key] = [{ name: 'Dana', title: 'VP Eng', cares: 'low-latency telemetry', sourceUrl: 'https://acmerobotics.test/team', how: 'dana@acmerobotics.test' }];
    s.events.items['https://luma.com/acme-demo'] = {
      status: 'confirmed',
      matches: [{ company: 'Acme Robotics', how: 'organizer' }],
      event: { id: 'https://luma.com/acme-demo', name: 'Acme Telemetry Meetup', start: '2026-12-05T18:00:00Z', place: 'San Francisco, CA', url: 'https://luma.com/acme-demo', quote: 'SECRET_UNTRUSTED_QUOTE_DO_NOT_LEAK' },
    };
    s.alsoWorked = { 'acme robotics': { company: 'Acme Robotics', hints: [{ name: 'Sam', title: 'Staff Eng', pastCompany: 'Past Co', basis: 'small employer', url: 'https://linkedin.com/in/sam' }] } };
  });

  const qFile = path.join(home, 'q-r3-10.json');
  fs.writeFileSync(qFile, JSON.stringify(qs));
  const single = J('write-prompt', j.key, '--questions', qFile);
  assert.equal(single.code, 0, single.stdout);
  assert.match(single.json.prompt, /<company_context>/);
  assert.match(single.json.prompt, /low-latency telemetry/);
  assert.match(single.json.prompt, /Acme Telemetry Meetup/);
  assert.match(single.json.prompt, /acmerobotics\.test/);
  assert.doesNotMatch(single.json.prompt, /SECRET_UNTRUSTED_QUOTE_DO_NOT_LEAK/);

  const round = J('write-prompt', '--round');
  assert.equal(round.code, 0, round.stdout);
  assert.match(round.json.prompt, /"companyContext":/);
  assert.match(round.json.prompt, /low-latency telemetry/);
  assert.doesNotMatch(round.json.prompt, /SECRET_UNTRUSTED_QUOTE_DO_NOT_LEAK/);

  // A drafted answer that passes the draft checks lands; how specific it is stays the writer's job (no code flag).
  const text = 'I am passionate about building high quality products and collaborating with talented teams to deliver great impact across the organization every day.';
  const res = store.updateState((s) => prep.applyRoundDrafts(s, { [j.key]: { 'Why do you want to work here?': text } }, profileFile()));
  assert.equal(res.written, 1);
  assert.equal(store.loadState().jobs[j.key].status, 'apply_ready');
  assert.doesNotMatch(report.renderReport(store.loadState(), empty, { now: NOW, profile: profileFile(), short: false }), /flag: generic answer/);
});

// ---- Finding 11: state compaction & results pruning --------------------------------------------------------------
test('compaction keeps the whole posting of a live job and a short text for an ended one, with its hash, so a new read is no change', async () => {
  const dedupe = await import('../../skills/job-search/scripts/lib/dedupe.mjs');
  const s = store.emptyState();
  const text = `START ${'posting words '.repeat(1000)}END`;
  const recent = new Date(NOW - 5 * 86400000).toISOString();
  s.jobs.ended = mkReadyJob(30, 'EndCo', { key: 'ended', status: 'skipped', statusAt: recent, desc: text });
  s.jobs.live = mkReadyJob(31, 'LiveCo', { key: 'live', status: 'reviewed', statusAt: recent, desc: text });
  for (const j of Object.values(s.jobs)) j.hash = dedupe.contentHash(j);
  const hash = s.jobs.ended.hash;
  store.compactState(s, NOW);
  assert.equal(s.jobs.live.desc, text);
  assert.ok(s.jobs.ended.desc.length <= 2000 && s.jobs.ended.desc.startsWith('START') && s.jobs.ended.desc.endsWith('END'));
  const once = s.jobs.ended.desc;
  store.compactState(s, NOW);
  assert.equal(s.jobs.ended.desc, once, 'a second compaction leaves the short text alone');
  assert.equal(s.jobs.ended.hash, hash);
  const v = s.jobs.ended.v;
  dedupe.mergeJobs(s, [{ ...s.jobs.ended, desc: text, url: 'ended' }], new Date(NOW).toISOString());
  assert.equal(s.jobs.ended.v, v, 'the same posting read again is not a change');
  // A job an import skipped can be live again after an undo: it keeps its whole posting.
  s.jobs.imported = mkReadyJob(32, 'ImportCo', { key: 'imported', status: 'skipped', statusAt: recent, desc: text, appliedImport: { importId: 'i1', prevStatus: 'new' } });
  store.compactState(s, NOW);
  assert.equal(s.jobs.imported.desc, text);
});

// The whole posting of 20 jobs is more than one tool result shows (30,000 characters in Claude Code): the check reads it from a file.
test('review show writes 20 whole postings to a file and prints only the file and the list; a deciding line in the middle of a long posting is there', () => {
  const posting = (i) => `START ${'posting words '.repeat(2500)}Requires an active security clearance ${i}. ${'more words '.repeat(2500)}END`;
  const keys = [];
  store.updateState((s) => {
    for (let i = 0; i < 20; i++) {
      const j = mkReadyJob(40 + i, `FileCo${i}`, { key: `file-${i}`, status: 'new', desc: posting(i) });
      s.jobs[j.key] = j;
      keys.push(j.key);
    }
  });
  const r = J('review', 'show', JSON.stringify(keys));
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.length < 30000, `the output is ${r.stdout.length} characters`);
  assert.deepEqual(r.json.jobs.map((j) => j.key), keys, 'the output lists every job, in order');
  assert.ok(!r.stdout.includes('posting words'), 'no posting text in the output');
  const f = JSON.parse(fs.readFileSync(r.json.file, 'utf8'));
  assert.equal(r.json.lines, fs.readFileSync(r.json.file, 'utf8').split('\n').length, 'the output gives the file\'s line count, the end of the last part');
  assert.ok(f.person && f.read, 'the person\'s part and the reading rule, once');
  f.jobs.forEach((j, i) => {
    assert.equal(j.text.join(' '), posting(i), 'each posting whole, the deciding line included');
    assert.ok(j.text.every((line) => line.length <= 160), 'short lines, so no reader cuts one');
    assert.equal(j.rev, r.json.jobs[i].rev);
  });
});

test('R3 #11: compactState prunes old terminal jobs, old processed posts and caps hn.seen; pruneResults preserves referenced files', () => {
  const s = store.emptyState();
  const old100 = new Date(NOW - 100 * 86400000).toISOString();
  const old40 = new Date(NOW - 40 * 86400000).toISOString();
  const recent = new Date(NOW - 5 * 86400000).toISOString();

  s.jobs.oldSkipped = mkReadyJob(20, 'OldCo', { key: 'oldSkipped', status: 'skipped', statusAt: old100 });
  s.jobs.oldClosed = mkReadyJob(21, 'ClosedCo', { key: 'oldClosed', status: 'closed', statusAt: old100 });
  s.jobs.oldOffer = mkReadyJob(22, 'OfferCo', { key: 'oldOffer', status: 'offer', statusAt: old100 });
  s.jobs.oldSubmitted = mkReadyJob(23, 'SubCo', { key: 'oldSubmitted', status: 'submitted', statusAt: old100 });
  s.jobs.recentSkipped = mkReadyJob(24, 'RecCo', { key: 'recentSkipped', status: 'skipped', statusAt: recent });
  s.jobs.live = mkReadyJob(25, 'LiveCo', { key: 'live', status: 'reviewed', statusAt: old100 });
  s.approvals.oldSkipped = { sheetHash: 'x' };
  s.contacts.oldSkipped = [{ name: 'A' }];
  s.contactsRequested = ['oldSkipped', 'live'];
  s.applications.push({ key: 'oldSubmitted', companyKey: 'subco|eng', at: old100 });
  s.posts = [
    { url: 'p1', status: 'done', seenAt: old40 },
    { url: 'p2', status: 'done', seenAt: recent },
    { url: 'p3', status: 'new', seenAt: old40 },
  ];
  s.hn = { seen: Array.from({ length: 2500 }, (_, i) => i + 1), thread: 't1', lastRead: 2500, lastAt: recent, remaining: 0 };

  const c = store.compactState(s, NOW);
  assert.equal(c.jobsPruned, 2);
  assert.equal(s.jobs.oldSkipped, undefined);
  assert.equal(s.jobs.oldClosed, undefined);
  assert.ok(s.jobs.oldOffer, 'offer preserved');
  assert.ok(s.jobs.oldSubmitted, 'submitted preserved');
  assert.ok(s.jobs.recentSkipped, 'recent terminal job preserved');
  assert.ok(s.jobs.live, 'live job preserved');
  assert.equal(s.approvals.oldSkipped, undefined);
  assert.equal(s.contacts.oldSkipped, undefined);
  assert.deepEqual(s.contactsRequested, ['live']);
  assert.equal(s.applications.length, 1, 'applications ledger untouched');
  assert.equal(c.postsPruned, 1);
  assert.deepEqual(s.posts.map((p) => p.url), ['p2', 'p3']);
  assert.equal(c.hnTrimmed, 500);
  assert.equal(s.hn.seen.length, 2000);
  assert.equal(s.hn.seen[0], 501, 'newest IDs kept');
  assert.equal(s.hn.thread, 't1');

  // pruneResults
  const rdir = fs.mkdtempSync(path.join(os.tmpdir(), 'results-prune-'));
  try {
    const fOld = path.join(rdir, 'old.json');
    const fFresh = path.join(rdir, 'fresh.json');
    const fPending = path.join(rdir, 'pending.json');
    for (const f of [fOld, fFresh, fPending]) fs.writeFileSync(f, '{}');
    const oldDate = new Date(NOW - 20 * 86400000);
    const freshDate = new Date(NOW - 2 * 86400000);
    for (const f of [fOld, fPending]) fs.utimesSync(f, oldDate, oldDate);
    fs.utimesSync(fFresh, freshDate, freshDate);

    s.routed.pendingIngest = [{ kind: 'job_postings', ingest: { fullResultPath: fPending } }];
    const pr = router.pruneResults(s, NOW, { dir: rdir });
    assert.equal(pr.removed, 1);
    assert.equal(fs.existsSync(fOld), false, 'old unreferenced result deleted');
    assert.equal(fs.existsSync(fFresh), true, 'fresh result kept');
    assert.equal(fs.existsSync(fPending), true, 'pendingIngest fullResultPath kept');
  } finally {
    fs.rmSync(rdir, { recursive: true, force: true });
  }
});

// ---- Finding 12 & 13: stale comment fixed & state.events.pages surfaced and clearable ---------------------------
test('R3 #12 & #13: routeEvents comment is accurate, and state.events.pages is surfaced in events_due and J events plan', () => {
  const routedSrc = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'scripts', 'lib', 'routed.mjs'), 'utf8');
  assert.doesNotMatch(routedSrc, /LinkedIn posts needs have no recorded supplier/);

  reset([mkReadyJob(30, 'PostHog')], { search: { role: 'engineer', place: 'San Francisco, CA' }, events: true });
  store.updateState((s) => {
    s.events = {
      items: {},
      shown: [],
      lastAt: new Date(NOW).toISOString(),
      pages: [{ company: 'PostHog', url: 'https://posthog.test/events', title: 'PostHog Events' }],
    };
  });
  const wl = work.buildWorkList(store.loadState(), empty, NOW, profileFile());
  const evItem = wl.items.find((i) => i.reason === 'events_due');
  assert.ok(evItem, 'events_due emitted when pages await fetch');
  assert.deepEqual(evItem.pages.map((p) => p.url), ['https://posthog.test/events']);

  const plan = J('events', 'plan');
  assert.equal(plan.code, 0, plan.stdout);
  assert.deepEqual(plan.json.pages.map((p) => p.url), ['https://posthog.test/events']);

  const cleared = J('events', 'clear-pages', 'https://posthog.test/events');
  assert.equal(cleared.code, 0);
  assert.equal(cleared.json.cleared, 1);
  assert.deepEqual(J('events', 'plan').json.pages, []);
});

// ---- Finding 14: referral company matching across corporate suffixes without false positives ---------------------
test('R3 #14: a hold takes a name that starts with the listed one (fails closed); a referrer\'s name is filled only on an exact name', () => {
  assert.equal(ref.sameReferralCompany('Meta', 'Meta, Inc.'), true);
  assert.equal(ref.sameReferralCompany('Meta', 'Meta Platforms'), false);
  assert.equal(ref.referralCompanyMayMatch('Meta', 'Meta Platforms'), true);
  assert.equal(ref.referralCompanyMayMatch('Meta', 'Meta Platforms, Inc.'), true);
  assert.equal(ref.referralCompanyMayMatch('Meta Platforms', 'Meta'), true);
  assert.equal(ref.referralCompanyMayMatch('Stripe', 'Stripe Technologies'), true);
  assert.equal(ref.referralCompanyMayMatch('Meow', 'Meow Wolf'), true, 'a hold on a maybe, never a fill');
  assert.equal(ref.referralCompanyMayMatch('Meta', 'Metamorphic'), false);
  assert.equal(ref.referralCompanyMayMatch('Meta', 'MetaMask'), false);
  assert.equal(ref.referralCompanyMayMatch('Acme Labs', 'Acme Cloud'), false);
  assert.equal(ref.CORP_SUFFIXES, undefined, 'no list of corporate words');

  const j = mkReadyJob(31, 'Meta Platforms, Inc.', { fieldMap: { 'referred by': { source: 'referral' } } });
  const p = { referrals: { meta: { company: 'Meta', status: 'pending', referrer: 'Pat' } } };
  assert.equal(ref.referralHold(p, j), 'referral_pending');
  assert.match(ref.referralNote(p, j), /referral pending at Meta: Pat/);
  const s = sheet.buildSheet({ job: j, questions: [{ label: 'Referred by', required: true, type: 'input_text' }], profile: p });
  assert.equal(s.fields.find((f) => f.label === 'Referred by'), undefined, 'not filled on a maybe');
  assert.equal(s.unanswered[0].ask, true, 'asked instead');
  const exact = sheet.buildSheet({ job: mkReadyJob(32, 'Meta, Inc.', { fieldMap: { 'referred by': { source: 'referral' } } }), questions: [{ label: 'Referred by', required: true, type: 'input_text' }], profile: p });
  assert.equal(exact.fields.find((f) => f.label === 'Referred by').value, 'Pat');
});

// ---- Finding 15: routeContacts serializes on router.lock and handles router_busy --------------------------------
test('R3 #15: routeContacts serializes with runRound via router.lock and handles router_busy cleanly', async () => {
  const j1 = mkReadyJob(40, 'Vercel', { status: 'reviewed', city: 'New York', employerWebsite: 'vercel.com' });
  reset([j1]);
  store.updateState((s) => { s.contactsRequested = [j1.key]; });

  const events = [];
  const f1 = fakeTenjinMcp({ answers: [{ ...FX.jobs.step1.json, __text: FX.jobs.step1.text }, { ...FX.jobs.step2.envelope, result: JSON.stringify(FX.jobs.step2.envelope.result) }] });
  const f2 = fakeTenjinMcp({ answers: [{ ...FX.people.step1.json, __text: FX.people.step1.text }, { ...FX.people.step2.envelope, result: JSON.stringify(FX.people.step2.envelope.result) }] });
  const c1 = mcpClient(f1);
  const c2 = mcpClient(f2);
  const s1 = c1.start.bind(c1); const e1 = c1.close.bind(c1);
  const s2 = c2.start.bind(c2); const e2 = c2.close.bind(c2);
  c1.start = async () => { events.push('round_start'); await s1(); await new Promise((r) => setTimeout(r, 80)); };
  c1.close = async () => { await e1(); events.push('round_close'); };
  c2.start = async () => { events.push('contacts_start'); await s2(); };
  c2.close = async () => { await e2(); events.push('contacts_close'); };

  const need = { kind: 'job_postings', text: FX.jobs.step1.query, fields: { query: 'software engineer jobs in new york city', remote: false, days: 3 }, query: { role: 'software engineer', place: 'New York City', remote: false, since: null, variant: null, round: 0 } };
  await Promise.all([
    router.runRound([need], { client: c1 }),
    (async () => { await new Promise((r) => setTimeout(r, 15)); return routed.routeContacts({ keys: [j1.key], profile: {}, fetch: fakeFetch({}), client: c2, now: NOW }); })(),
  ]);
  assert.deepEqual(events, ['round_start', 'round_close', 'contacts_start', 'contacts_close']);

  // Busy router.lock holds contacts without starting client.
  const j2 = mkReadyJob(41, 'Vercel', { status: 'reviewed', city: 'New York', employerWebsite: 'vercel.com' });
  reset([j2]);
  store.updateState((s) => { s.contactsRequested = [j2.key]; });
  const lockFile = path.join(process.env.TENJIN_SKILLS_DIR, 'router.lock');
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'busy', at: Date.now() }));
  let started = false;
  try {
    const log = await routed.routeContacts({
      keys: [j2.key],
      profile: {},
      fetch: fakeFetch({}),
      client: { timeouts: router.TIMEOUTS, async start() { started = true; }, async close() {} },
      now: NOW,
      lock: { lockFile, timeoutMs: 30, pollMs: 10 },
    });
    assert.equal(started, false);
    assert.equal(log[0].status, 'router_busy');
    assert.match(store.loadState().jobs[j2.key].contactsStatus.reason, /router_busy/);
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
});

test('R3 #4b: withRouterLock refreshes router.lock periodically during long rounds and unlinks on exit', async () => {
  const lockFile = path.join(process.env.TENJIN_SKILLS_DIR, 'refresh-test.lock');
  fs.rmSync(lockFile, { force: true });
  let firstAt = 0;
  let laterAt = 0;
  await router.withRouterLock(async () => {
    firstAt = JSON.parse(fs.readFileSync(lockFile, 'utf8')).at;
    await new Promise((r) => setTimeout(r, 550));
    laterAt = JSON.parse(fs.readFileSync(lockFile, 'utf8')).at;
    await assert.rejects(
      () => router.withRouterLock(async () => 'stolen', { lockFile, staleMs: 500, timeoutMs: 40, pollMs: 10 }),
      (e) => e instanceof router.RouterError && e.code === 'router_busy',
    );
  }, { lockFile, staleMs: 500, refreshMs: 30, timeoutMs: 200, pollMs: 10 });
  assert.ok(laterAt > firstAt, `lock timestamp refreshed (${firstAt} -> ${laterAt})`);
  assert.equal(fs.existsSync(lockFile), false, 'refreshed lock unlinked in finally');
});

test('cross-win: paid 404 short-circuits same-round and later-round search calls, and cross-posted hiring posts dedupe on text', async () => {
  reset();
  // 1. Same-round paid 404 short-circuit in runRound
  const f = fakeTenjinMcp({ answers: [{ ...FX.jobs.step1.json, __text: FX.jobs.step1.text }, { status: 'failed', reason: 'upstream answered http 404' }] });
  const c = mcpClient(f);
  const n1 = { kind: 'job_postings', text: FX.jobs.step1.query, fields: { query: 'software engineer jobs in new york city', remote: false, days: 3 }, query: { role: 'software engineer', place: 'New York City', remote: false, since: null, variant: null, round: 0 } };
  const n2 = { kind: 'job_postings', text: FX.jobs.step1.query, fields: { query: 'backend engineer jobs in new york city', remote: false, days: 3 }, query: { role: 'backend engineer', place: 'New York City', remote: false, since: null, variant: 'backend engineer', round: 0 } };
  const out = await router.runRound([n1, n2], { client: c });
  assert.equal(out.length, 2);
  assert.equal(out[0].ok, false);
  assert.equal(out[1].status, 'paid_404', 'second same-kind search short-circuited without paying');

  // 2. Cross-posted hiring post text deduplication across X and another URL (an X post found by a web search)
  const { ingest, isCrossPostText } = await import('../../skills/job-search/scripts/lib/ingest.mjs');
  const body = 'We are hiring a founding backend engineer to build distributed payment infrastructure in TypeScript and Go, remote friendly.';
  assert.equal(isCrossPostText(body, `${body} https://x.com/a`), true, 'the same text with a link set aside');
  assert.equal(isCrossPostText(body, `Hiring! ${body}`), false, 'a text that only contains another is a different post');
  const q = { role: 'backend engineer', place: 'Remote', remote: true, since: '2026-11-20' };
  await ingest({
    obj: { need: 'web_search', status: 'fulfilled', query: q, raw: [{ query: 'hiring', results: [{ url: 'https://x.com/founder1/status/111', title: 'post', snippet: body, author: 'founder1' }] }] },
    state: store.loadState(),
    profile: { search: { role: 'backend engineer', place: 'Remote', remote: true } },
    overlay: { rules: [], lessons: [] },
    fetch: fakeFetch({}),
    now: NOW,
  });
  await ingest({
    obj: { need: 'web_search', status: 'fulfilled', query: q, raw: [{ query: 'hiring', results: [{ url: 'https://x.com/founder2/status/222', title: 'post', snippet: body, author: 'founder2' }] }] },
    state: store.loadState(),
    profile: { search: { role: 'backend engineer', place: 'Remote', remote: true } },
    overlay: { rules: [], lessons: [] },
    fetch: fakeFetch({}),
    now: NOW,
  });
  assert.equal(store.loadState().posts.length, 1, 'cross-posted identical hiring post queued only once');
});

test('should-keep fixture (PR #2 review): none of the real-world titles, places, HN posts, or older unconfirmed jobs is dropped before review', async () => {
  const hn = await import('../../skills/job-search/scripts/lib/hn.mjs');
  const report = await import('../../skills/job-search/scripts/lib/report.mjs');
  const sfProf = { search: { role: 'Software Engineer', place: 'San Francisco, CA', remote: false }, places: ['San Francisco, CA'], includeOld: true };

  // 1. Watched-board titles: none dropped.
  for (const title of ['Backend Developer', 'Member of Technical Staff', 'SWE II', 'Full-Stack Developer', 'Software Engineer']) {
    const r = verify.screenJob(mkJob({ title, city: 'San Francisco, CA' }), sfProf, empty, NOW, { source: 'watched' });
    assert.deepEqual(r.drop, [], `watched board title "${title}" must not be dropped`);
  }

  // 2. Real-world places across SF Bay Area, US, Canada, and NYC: none dropped.
  const placeCases = [
    [sfProf, ['SF Bay Area', 'Bay Area', 'Hybrid - SF', 'Palo Alto, CA']],
    [{ search: { role: 'Software Engineer', place: 'United States' }, places: ['United States'], includeOld: true }, ['Vancouver, WA', 'Paris, TX', 'Hoboken', 'Cambridge']],
    [{ search: { role: 'Software Engineer', place: 'Canada' }, places: ['Canada'], includeOld: true }, ['London, Ontario', 'Kitchener']],
    [{ search: { role: 'Software Engineer', place: 'New York' }, places: ['New York'], includeOld: true }, ['NYC']],
  ];
  for (const [prof, cities] of placeCases) {
    for (const city of cities) {
      const r = verify.screenJob(mkJob({ title: 'Software Engineer', city, region: '', country: '', remote: false }), prof, empty, NOW, { source: 'watched' });
      assert.deepEqual(r.drop, [], `place "${city}" for ${prof.places[0]} must not be dropped`);
    }
  }

  // 3. Real-world Greenhouse, Lever, Ashby board postings and November 2026 HN "Who is hiring" thread shapes: 0 dropped.
  const realBoardShouldKeep = [
    { ats: 'greenhouse', company: 'Anthropic', title: 'Accounting Analytics & BI Engineer', city: 'San Francisco', region: 'CA', country: '', remote: false },
    { ats: 'greenhouse', company: 'Stripe', title: 'Member of Technical Staff, Payments', city: 'SF Bay Area', region: '', country: '', remote: false },
    { ats: 'lever', company: 'Palantir', title: 'Backend Software Engineer - Defense', city: 'Palo Alto', region: 'CA', country: 'US', remote: false },
    { ats: 'ashby', company: 'OpenAI', title: 'Research Engineer', city: 'San Francisco', region: '', country: 'United States', remote: false },
    { ats: 'ashby', company: 'OpenAI', title: 'Software Engineer, Data Infrastructure', city: 'San Francisco', region: '', country: 'United States', remote: false },
    { ats: 'ashby', company: 'Linear', title: 'Product Engineer', city: 'Remote', region: '', country: '', remote: true },
  ];
  for (const job of realBoardShouldKeep) {
    const r = verify.screenJob(mkJob(job), sfProf, empty, NOW, { source: 'watched' });
    assert.deepEqual(r.drop, [], `real board job "${job.company}: ${job.title}" must not be dropped`);
  }

  const hnShouldKeep = [
    'Acme | Backend Engineer | SF | Onsite | $180k',
    'Acme (YC W24) | Founding Engineer | Bay Area, hybrid',
    'Acme | SWE | SF Bay Area',
    'ControlPlane | OpenBao Consultant, Developer | Remote (UK or EU) | Full-Time',
    'UNICEF - REMOTE backend dev - Digital Inclusion Division',
    'Aloe | AI Research + AI Engineering roles | ONSITE Vancouver, BC, Canada | Full-time',
    'Rootly | engineering, GTM, product, sales | SF Bay, Toronto, APAC, Remote',
    'telli (YC F24) - customer-facing agents - is hiring in Berlin (Eng, GTM, Design)',
    'Vivral | ML, Systems (GPU), Hardware, and Embedded Engineers | Part-time',
    'LiveKit | VoiceAI | webRTC | Remote | Full Time',
  ];
  const hnFetch = async (url) => {
    if (url.includes('search_by_date')) return { ok: true, status: 200, json: async () => ({ hits: [{ objectID: '999', title: 'Ask HN: Who is hiring?', created_at_i: 1 }] }) };
    return { ok: true, status: 200, json: async () => ({ hits: hnShouldKeep.map((comment_text, i) => ({ objectID: String(1000 + i), parent_id: 999, author: `u${i}`, comment_text, created_at_i: 100 + i })) }) };
  };
  const threadRes = await hn.readThread({ fetch: hnFetch, words: ['engineer'] });
  assert.equal(threadRes.kept.length, hnShouldKeep.length, 'all real-world HN hiring posts reach review with zero drops');
  assert.equal(work.POST_BATCH, 100, 'post_review batches up to 100 posts per Haiku call');

  // 4. Report --all shows query yield so the person decides rather than auto-dropping queries.
  const st = store.emptyState();
  st.queryYield = { 'staff go engineer': { dry: 5 } };
  const full = report.renderReport(st, empty, { now: NOW });
  assert.match(full, /## Query yield[\s\S]*"staff go engineer": 5 dry sweeps/);
});
