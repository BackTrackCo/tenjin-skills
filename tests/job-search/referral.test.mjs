import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const ref = await import(`${S}referral.mjs`);
const qs = await import(`${S}questions.mjs`);
const sheet = await import(`${S}sheet.mjs`);
const work = await import(`${S}work.mjs`);
const warm = await import(`${S}warmpath.mjs`);
const routed = await import(`${S}routed.mjs`);
const router = await import(`${S}router.mjs`);
const board = await import(`${S}board.mjs`);
const jobsCli = await import('../../skills/job-search/scripts/jobs.mjs');
const J = (...a) => runJobs(home, a);
const EEO = 'Decline every voluntary demographic question (test placeholder).';
const U = { roles: ['engineer'], places: ['Berlin'], remote: false, minScore: 50, hosts: ['*'] };
const NOW = Date.parse('2026-11-25T12:00:00Z');
const prof = (extra = {}) => ({ eeoText: EEO, applyMode: 'auto_write', unattended: U, ...extra });
const reset = (jobs = [], profile = prof()) => {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'rules.json'), { force: true });
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'profile.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of jobs) s.jobs[j.key] = j; });
  J('profile', 'set', JSON.stringify(profile));
};
const job = (n, company, over = {}) => mkJob({ key: `https://jobs.site${n}.test/${company}/jobs/${n}`, status: 'apply_ready', company, title: 'Software Engineer', city: 'Berlin', fit: 90, placeFit: 'yes', placeFitFor: ['Berlin'], verifiedAt: new Date().toISOString(), employerPosting: { url: `https://jobs.site${n}.test/${company}/jobs/${n}`, system: 'employer_site', token: null, jobId: null, source: 'careers_page', confidence: 'confirmed' }, sheet: { hash: `h${n}`, passed: true, eeoMissing: false, unanswered: [], forbidden: [], fields: [] }, ...over });
const profileFile = () => JSON.parse(fs.readFileSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'profile.json'), 'utf8'));


const empty = { rules: [], lessons: [] };
const ANSWERED = { referralList: { answeredAt: '2026-11-25T00:00:00.000Z', words: 'none' } };
// An auto mode ready to hand out: consent recorded and the dry run confirmed.
function auto(jobs, profile = prof()) {
  reset(jobs, profile);
  J('rules', 'add', '--effect', 'period_max', '--value', '5', '--words', 'five');
  J('consent', 'record', 'unattended', '--optional-writing', 'skip');
  for (const j of jobs) J('dryrun', 'record', j.key, '{}');
  J('dryrun', 'confirm');
}
const handout = () => { J('batch', 'open', '--unattended'); const r = J('apply', 'next', '--unattended'); return r; };
const clean = () => { J('batch', 'close'); store.updateState((s) => { for (const j of Object.values(s.jobs)) { j.parked = null; delete j.inFlight; } }); };

test('the list is the model\'s reading of the person\'s words: code checks its shape and dedupes by name, and [] is none', () => {
  const names = (l) => ref.referralListOf(l).map((x) => [x.company, x.referrer || null]);
  assert.deepEqual(names([{ company: 'Acme, Inc.', referrer: 'Pat Placeholder' }, { company: 'Beta Placeholder' }]), [['Acme, Inc.', 'Pat Placeholder'], ['Beta Placeholder', null]], 'a comma inside a name is the model\'s call, not a separator');
  assert.deepEqual(names([{ company: 'Acme Placeholder' }, { company: 'acme placeholder inc' }, { company: 'Beta Placeholder', referrer: '  ' }]), [['Acme Placeholder', null], ['Beta Placeholder', null]], 'deduped by employer name; an empty referrer is none');
  assert.deepEqual(ref.referralListOf([]), []);
  for (const bad of ['none', null, [{}], [{ company: '' }], [{ company: 'A', referrer: 3 }]]) assert.throws(() => ref.referralListOf(bad), JSON.stringify(bad));
  assert.equal(ref.parseReferralList, undefined, 'no regex reading of the person\'s words');
});

test('the referral question comes right after the first report, once, in every mode, as a plain message; J start record and the approvals ask none', () => {
  reset([], {});
  for (const mode of ['attended', 'auto_no_new', 'auto_write', 'fill_only', 'open_only']) {
    const r = J('start', 'record', '--mode', mode, '--frequency', 'daily', '--where', 'employer');
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.json.referral, undefined, `${mode}: nothing is asked at setup`);
    assert.doesNotMatch(r.json.next, /referral/i);
  }
  assert.equal(qs.referralQuestion().plain, ref.REFERRAL_QUESTION);
  reset([], {});
  const first = J('start', 'status').json.next;
  assert.match(first, /resume/, 'the first run asks for the resume');
  assert.doesNotMatch(first, /referral/i);
  const a = job(1, 'Acme');
  for (const applyMode of ['attended', 'fill_only', 'auto_write']) {
    reset([a], { applyMode });
    store.updateState((s) => { s.jobs[a.key].sheet = { hash: 'h1', passed: true, fields: [], answers: [] }; s.start = {}; });
    assert.equal(J('ask', 'approval', '--key', a.key).json.referral, undefined, `${applyMode}: no approval asks it`);
    assert.equal(J('ask', 'approve').json.referral, undefined);
    const first = J('report').stdout;
    assert.ok(first.includes(ref.REFERRAL_QUESTION), `${applyMode}: the first report asks it`);
    assert.doesNotMatch(first, /Sending on my own waits for one answer/, 'asked once, not also as the waiting line');
    assert.ok(store.loadState().start.referralAskedAt, 'recorded');
    assert.ok(!J('report').stdout.includes(ref.REFERRAL_QUESTION), `${applyMode}: once`);
  }
  reset([a], {});
  store.updateState((s) => { s.start = {}; });
  J('referral', 'list', 'set', '--words', 'none', '--json', '[]');
  assert.ok(!J('report').stdout.includes(ref.REFERRAL_QUESTION), 'answered: never asked');
});

test('auto apply is blocked until the list is answered: no handout, no may-submit, 30 days later too, and one waiting item that never wakes the model', () => {
  const a = job(2, 'Acme Placeholder');
  auto([a]);
  J('batch', 'open', '--unattended');
  let r = J('apply', 'next', '--unattended');
  assert.equal(r.json.refused, 'referral_list_unanswered');
  J('batch', 'close');
  const later = Date.now() + 30 * 86400000;
  const profile = profileFile();
  assert.equal(ref.referralListAnswered(profile), false);
  const items = work.buildWorkList(store.loadState(), empty, later, profile).items.filter((i) => i.reason === 'referral_list');
  assert.equal(items.length, 1);
  assert.equal(work.waitsForPerson(store.loadState(), profile, items[0], empty), true, 'it never wakes the model');
  assert.match(items[0].gate, /J referral list set/);
  assert.match(work.notifyLine(store.loadState(), empty, Date.now()).line, /which companies you can get a referral at/);
  assert.match(require_report(), /Sending on my own waits for one answer: which companies can you get a referral at, or none\?/);
  J('batch', 'open', '--unattended');
  store.updateState((s) => { s.jobs[a.key].inFlight = { mode: 'unattended', submit: true, sheetHash: 'h2', at: new Date().toISOString() }; });
  assert.equal(J('may-submit', a.key, 'h2').json.why, 'referral_list_unanswered');
  clean();
  assert.equal(J('referral', 'list', 'set', '--words', 'none', '--json', '[]').code, 0);
  r = handout();
  assert.equal(r.json.handout.key, a.key, 'after the answer the handout goes out');
});

function require_report() {
  const report = JSON.stringify(J('report', '--all').json || {}) + (J('report', '--all').stdout || '');
  return report;
}

test('"none" in any wording saves an empty answered list, and unattended handouts then pass for any company', () => {
  for (const words of ['none', 'None.', 'no one', 'n/a']) {
    const a = job(3, 'Acme Placeholder');
    auto([a]);
    const r = J('referral', 'list', 'set', '--words', words, '--json', '[]');
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual(r.json.companies, []);
    const p = profileFile();
    assert.ok(p.referralList.answeredAt, words);
    assert.deepEqual(p.referrals, {});
    assert.equal(handout().json.handout.key, a.key, words);
    clean();
  }
  assert.equal(J('referral', 'list', 'set').code, 2, 'only from the person\'s own words');
  assert.equal(J('referral', 'list', 'set', '--words', 'none').code, 2, 'and the list read from them');
});

test('a listed company holds its jobs in every mode: no handout, no submit, no approval, no work item; fill-only and open-only show the note and never hold', () => {
  const a = job(4, 'Acme Placeholder');
  auto([a]);
  const set = J('referral', 'list', 'set', '--words', 'Acme Placeholder (Pat Placeholder)', '--json', '[{"company": "Acme Placeholder", "referrer": "Pat Placeholder"}]');
  assert.deepEqual(set.json.companies, [{ company: 'Acme Placeholder', referrer: 'Pat Placeholder' }]);
  assert.equal(profileFile().referrals['acme placeholder'].status, 'pending');
  const r = handout();
  assert.deepEqual(r.json.queue, [{ key: a.key, reason: 'referral_pending' }]);
  clean();
  J('batch', 'open', '--unattended');
  store.updateState((s) => { s.jobs[a.key].inFlight = { mode: 'unattended', submit: true, sheetHash: 'h4', at: new Date().toISOString() }; });
  assert.equal(J('may-submit', a.key, 'h4').json.why, 'referral_pending');
  clean();
  const q = qs.approvalQuestions(a, 'employer', { referral: ref.recordOf(profileFile(), a.company) });
  assert.ok(q.application.includes('referral pending at Acme Placeholder: Pat Placeholder'));
  assert.deepEqual(q.questions[0].options.map((o) => o.label), ['Yes, apply (Recommended)', 'Fill it, I submit', 'Not this one'], 'no option to wait: the hold is the referral\'s own');
  for (const applyMode of ['fill_only', 'open_only']) {
    const p = { ...profileFile(), applyMode };
    assert.equal(ref.referralNote(p, a), 'referral pending at Acme Placeholder: Pat Placeholder', applyMode);
  }
  // attended: no approval, no work item, and a yes given before the referral was listed stops at the last submit check
  reset([a], prof({ applyMode: 'attended' }));
  J('referral', 'list', 'set', '--words', 'Acme Placeholder', '--json', '[{"company": "Acme Placeholder"}]');
  assert.equal(J('ask', 'approval', '--key', a.key).json.why, 'referral_pending');
  assert.equal(J('approve', a.key).json.why, 'referral_pending');
  assert.equal(J('approve', '--all').code, 2, 'nothing to approve');
  const list = work.buildWorkList(store.loadState(), empty, Date.now(), profileFile());
  assert.ok(!list.items.some((i) => i.key === a.key), 'no apply_ready item asks the model for a yes');
  assert.deepEqual(list.inventory.filter((i) => i.key === a.key).map((i) => i.waits), ['referral_pending']);
  assert.ok(!(`yes:${a.key}` in work.waitingSetRaw(store.loadState())), 'no push says it waits for a yes');
  const report = J('report').stdout;
  assert.match(report, /Acme Placeholder, Software Engineer · Berlin: waiting for your referral/);
  assert.doesNotMatch(report, /Need your yes/);
  store.updateState((s) => { s.approvals[a.key] = { sheetHash: 'h4', at: new Date().toISOString() }; s.jobs[a.key].sheet = { hash: 'h4', passed: true, fields: [], eeoMissing: false }; s.jobs[a.key].inFlight = { mode: 'attended', sheetHash: 'h4', at: new Date().toISOString() }; });
  J('batch', 'open');
  assert.equal(J('may-submit', a.key, 'h4').json.why, 'referral_pending');
  store.updateState((s) => { delete s.jobs[a.key].inFlight; });
  assert.deepEqual(J('apply', 'next').json.queue, [{ key: a.key, reason: 'referral_pending' }], 'an attended round hands it to no browser');
  // "Fill it, I submit" is the person's own submit: it is never held
  assert.equal(J('approve', a.key, '--fill-only').code, 0);
  store.updateState((s) => { s.jobs[a.key].fillOnly = false; });
  // the referral is in: the hold ends and the job goes on under the apply mode
  assert.equal(J('referral', 'in', 'Acme Placeholder').code, 0);
  store.updateState((s) => { s.jobs[a.key].inFlight = { mode: 'attended', sheetHash: 'h4', at: new Date().toISOString() }; });
  assert.equal(J('may-submit', a.key, 'h4').json.ok, true);
  J('batch', 'close');
});

test('"Submit it now" on a filled form is the skill\'s submit: a pending referral holds it when offered, recorded and sent', () => {
  const a = job(6, 'Acme Placeholder', { fillReady: { at: new Date().toISOString() }, fillOnly: true });
  reset([a], prof({ ...ANSWERED, applyMode: 'attended' }));
  J('referral', 'list', 'set', '--words', 'Acme Placeholder', '--json', '[{"company": "Acme Placeholder"}]');
  // the person's own submit in Chrome is never held, so the job stays filled and the report still asks for that submit
  const rep = J('report').stdout;
  assert.match(rep, /Acme Placeholder, Software Engineer · Berlin: the form is filled in an open tab\. Press submit in Chrome and tell me\. \(referral pending at Acme Placeholder\)/);
  assert.doesNotMatch(rep, /Submit it now/, 'the skill\'s submit is not offered');
  // the work item names the person's own choices, not the approval call that refuses in this state
  const item = work.buildWorkList(store.loadState(), empty, Date.now(), profileFile()).items.find((i) => i.key === a.key);
  assert.equal(item.reason, 'fill_ready');
  assert.doesNotMatch(item.gate, /picks "Submit it now" in `J ask approval/);
  assert.match(item.gate, /J submitted <key>/);
  assert.match(item.gate, /J approve <key> --withdraw --skip/);
  assert.equal(J('ask', 'approval', '--key', a.key).json.why, 'referral_pending', 'not offered');
  const rec = J('approve', a.key, '--submit-now');
  assert.equal(rec.json.why, 'referral_pending', 'not recorded');
  assert.ok(!store.loadState().jobs[a.key].submitNow && !store.loadState().approvals[a.key]);
  // picked before the company was listed: the last check and the hand-out hold it
  store.updateState((s) => { const j = s.jobs[a.key]; s.approvals[a.key] = { sheetHash: 'h6', at: new Date().toISOString() }; j.submitNow = { sheetHash: 'h6', fillRules: '[]', at: new Date().toISOString() }; j.fillOnly = false; });
  J('batch', 'open');
  assert.deepEqual(J('apply', 'next').json.queue, [{ key: a.key, reason: 'referral_pending' }], 'not sent');
  store.updateState((s) => { s.jobs[a.key].parked = null; s.jobs[a.key].inFlight = { mode: 'attended', sheetHash: 'h6', at: new Date().toISOString() }; });
  assert.equal(J('may-submit', a.key, 'h6').json.why, 'referral_pending');
  // the referral is in: "Submit it now" goes on
  J('referral', 'in', 'Acme Placeholder');
  assert.equal(J('may-submit', a.key, 'h6').json.ok, true);
  J('batch', 'close');
});

test('a referral hold a round stored ends when the person switches to fill-only: the fill goes out, and an auto mode holds it again', () => {
  const a = job(13, 'Acme Placeholder');
  auto([a], prof(ANSWERED));
  J('referral', 'add', 'Acme Placeholder', '--words', 'add Acme Placeholder');
  assert.deepEqual(handout().json.queue, [{ key: a.key, reason: 'referral_pending' }]);
  assert.deepEqual(store.loadState().jobs[a.key].parked.reasons, ['referral_pending'], 'the round stored the hold');
  J('batch', 'close');
  assert.equal(J('profile', 'set', JSON.stringify({ applyMode: 'fill_only' })).code, 0);
  const list = work.buildWorkList(store.loadState(), empty, Date.now(), profileFile());
  assert.ok(list.items.some((i) => i.key === a.key && i.reason === 'apply_ready'), 'the work list brings the fill');
  J('batch', 'open');
  const fill = J('apply', 'next');
  J('batch', 'close');
  assert.equal(fill.json.handout && fill.json.handout.key, a.key, 'the stored hold stops no fill');
  assert.equal(fill.json.handout.submit, false);
  assert.equal(store.loadState().jobs[a.key].parked, null, 'and it is cleared');
  store.updateState((s) => { delete s.jobs[a.key].inFlight; });
  J('profile', 'set', JSON.stringify({ applyMode: 'auto_write' }));
  assert.deepEqual(handout().json.queue, [{ key: a.key, reason: 'referral_pending' }], 'the referral still holds a submit');
  clean();
});

test('a referral hold a round stored, which the job\'s route now lets go, shows nowhere: not on the board and not in the report', () => {
  const a = job(15, 'Acme Placeholder');
  reset([a], prof({ ...ANSWERED, applyMode: 'attended' }));
  assert.equal(J('approve', a.key).code, 0);
  J('referral', 'add', 'Acme Placeholder', '--words', 'add Acme Placeholder');
  J('profile', 'set', JSON.stringify({ applyMode: 'fill_only' }));
  const seen = () => [board.boardView({ state: store.loadState(), profile: profileFile(), overlay: empty }).jobs.find((r) => r.key === a.key).stage, /Waiting on you/.test(J('report').stdout), /## Waiting on you/.test(J('report', '--all').stdout)];
  const unheld = seen();
  store.updateState((s) => { work.park(s.jobs[a.key], ['referral_pending']); });
  assert.deepEqual(seen(), unheld, 'the stored hold changes nothing the person sees');
  assert.deepEqual(unheld.slice(1), [false, false]);
  clean();
});

test('a job approved before its company was listed shows "Waiting for your referral" on the board and in the report', () => {
  const a = job(14, 'Acme Placeholder');
  reset([a], prof({ ...ANSWERED, applyMode: 'attended' }));
  assert.equal(J('approve', a.key).code, 0);
  assert.match(J('report').stdout, /Acme Placeholder, Software Engineer · Berlin: approved, applying next/);
  J('referral', 'add', 'Acme Placeholder', '--words', 'add Acme Placeholder');
  assert.ok(store.loadState().approvals[a.key], 'the yes stays on file');
  assert.equal(board.boardView({ state: store.loadState(), profile: profileFile(), overlay: empty }).jobs.find((r) => r.key === a.key).stage, 'referral');
  assert.match(J('report').stdout, /Acme Placeholder, Software Engineer · Berlin: waiting for your referral/);
});

test('an unlisted company is asked nothing: no count, no referral work item, and the unattended handout passes', () => {
  const a = job(5, 'Acme Placeholder');
  auto([a], prof(ANSWERED));
  J('referral', 'list', 'set', '--words', 'Beta Placeholder', '--json', '[{"company": "Beta Placeholder"}]');
  assert.equal(J('ask', 'referral').json.count, 0);
  const items = work.buildWorkList(store.loadState(), empty, Date.now(), profileFile()).items.filter((i) => /^referral/.test(i.reason));
  assert.deepEqual(items, []);
  assert.equal(handout().json.handout.key, a.key);
});

test('adding and removing later come only from the person\'s words; setting the list again keeps status and referrer of companies still listed', () => {
  const a = job(6, 'Acme Placeholder');
  auto([a], prof(ANSWERED));
  assert.equal(J('referral', 'add', 'Acme Placeholder', '--referrer', 'Pat Placeholder').code, 2, 'no words, no change');
  assert.equal(J('referral', 'add', 'Acme Placeholder', '--referrer', 'Pat Placeholder', '--words', 'add Acme Placeholder, Pat Placeholder can refer me').code, 0);
  assert.deepEqual(handout().json.queue, [{ key: a.key, reason: 'referral_pending' }], 'the new company holds');
  clean();
  assert.equal(J('referral', 'remove', 'Acme Placeholder').code, 2);
  assert.equal(J('referral', 'remove', 'Acme Placeholder', '--words', 'drop Acme Placeholder').code, 0);
  assert.equal(handout().json.handout.key, a.key, 'released');
  clean();
  J('referral', 'add', 'Acme Placeholder', '--referrer', 'Pat Placeholder', '--words', 'back again');
  J('referral', 'asked', 'Acme Placeholder');
  J('referral', 'without', 'Acme Placeholder');
  J('referral', 'add', 'Acme Placeholder', '--words', 'add Acme Placeholder again');
  assert.equal(profileFile().referrals['acme placeholder'].askedAt, undefined, 'listed again: a new ask, so no old clock');
  J('referral', 'asked', 'Acme Placeholder');
  J('referral', 'name', 'Acme Placeholder', 'Kim Placeholder');
  assert.equal(profileFile().referrals['acme placeholder'].askedAt, undefined, 'a new referrer: a new ask, so the board shows the message again');
  J('referral', 'name', 'Acme Placeholder', 'Pat Placeholder');
  J('referral', 'in', 'Acme Placeholder');
  J('referral', 'list', 'set', '--words', 'Acme Placeholder; Beta Placeholder', '--json', '[{"company": "Acme Placeholder"}, {"company": "Beta Placeholder"}]');
  const p = profileFile();
  assert.equal(p.referrals['acme placeholder'].status, 'in', 'kept');
  assert.equal(p.referrals['acme placeholder'].referrer, 'Pat Placeholder', 'kept');
  assert.equal(p.referrals['beta placeholder'].status, 'pending');
  J('referral', 'list', 'set', '--words', 'Beta Placeholder', '--json', '[{"company": "Beta Placeholder"}]');
  assert.deepEqual(Object.keys(profileFile().referrals), ['beta placeholder'], 'the rest is dropped');
  assert.equal(J('referral', 'list').json.companies.length, 1);
  assert.equal(J('referral', 'remove', 'Gamma Placeholder', '--words', 'x').code, 2, 'not on the list');
});

test('the follow-up comes 7 days after the first planned job, or after the person\'s own delay, and "Not yet" and "I asked" restart the clock', () => {
  const t0 = Date.parse('2026-11-01T00:00:00Z');
  const a = job(7, 'Acme Placeholder', { firstSeen: new Date(t0).toISOString() });
  const b = job(8, 'Acme Placeholder', { firstSeen: new Date(t0 + 3 * 86400000).toISOString() });
  reset([a, b], prof(ANSWERED));
  J('referral', 'list', 'set', '--words', 'Acme Placeholder', '--json', '[{"company": "Acme Placeholder"}]');
  const waiting = (at, overlay = empty) => ref.referralWaiting(store.loadState(), profileFile(), overlay, at).due.length;
  assert.equal(waiting(t0 + 6 * 86400000), 0);
  assert.equal(waiting(t0 + 7 * 86400000), 1, 'from the earliest planned job');
  assert.equal(waiting(t0 + 3 * 86400000, { rules: [{ effect: 'referral_delay_days', value: 2 }] }), 1, 'the person\'s own delay');
  assert.equal(profileFile().referrals['acme placeholder'].pendingAt, undefined, 'the clock is computed, never written');
  const before = Date.now();
  J('referral', 'notyet', 'Acme Placeholder');
  const at = Date.parse(profileFile().referrals['acme placeholder'].pendingAt);
  assert.ok(at >= before - 1000);
  assert.equal(waiting(at + 6 * 86400000), 0, 'restarted');
  assert.equal(waiting(at + 8 * 86400000), 1);
  // "I asked" starts the clock again from now, and is kept
  const t1 = Date.now();
  assert.equal(J('referral', 'asked', 'Acme Placeholder').code, 0);
  const rec = profileFile().referrals['acme placeholder'];
  assert.ok(Date.parse(rec.askedAt) >= t1 - 1000 && rec.pendingAt === rec.askedAt, JSON.stringify(rec));
  assert.equal(waiting(Date.parse(rec.askedAt) + 6 * 86400000), 0, 'a week from the ask, not from the job');
  assert.equal(waiting(Date.parse(rec.askedAt) + 7 * 86400000), 1);
  assert.equal(J('referral', 'wait', a.key).code, 2, 'J referral wait is gone');
  const f = ref.followUpQuestion('Acme Placeholder').questions[0];
  assert.deepEqual(f.options.map((o) => o.label), ['Yes, apply now', 'Not yet', 'Apply without it']);
  const ask = J('ask', 'referral');
  assert.equal(ask.json.count, ask.json.followUps.reduce((n, c) => n + c.questions.length, 0));
  assert.equal(J('referral', 'in', 'Acme Placeholder').code, 0);
  assert.equal(profileFile().referrals['acme placeholder'].status, 'in');
  assert.equal(J('referral', 'without', 'Acme Placeholder').code, 0);
});

test('the Referred by field gets the name given; the writer\'s pick for a choice holds only for the referral state it saw; with no name a required field is asked', () => {
  const j = job(9, 'Acme Placeholder', { source: 'indeed' });
  const questions = [
    { label: 'Referred by', required: true, type: 'input_text' },
    { label: 'How did you hear about this job?', required: true, type: 'multi_value_single_select', options: ['Job board', 'Employee referral', 'Other'] },
  ];
  const pending = { referrals: { 'acme placeholder': { company: 'Acme Placeholder', status: 'pending', referrer: 'Pat Placeholder' } } };
  const mapped = { ...j, fieldMap: { 'referred by': { source: 'referral' }, 'how did you hear about this job': { source: 'heard_about', option: 'Employee referral', by: sheet.mapContext(j, pending) } } };
  const base = { job: mapped, questions, answers: [], drafts: {} };
  const withName = sheet.buildSheet({ ...base, profile: pending });
  assert.deepEqual(withName.fields.map((f) => [f.label, f.value, f.tag]), [['Referred by', 'Pat Placeholder', 'fact'], ['How did you hear about this job?', 'Employee referral', 'record']]);
  const listedNoName = sheet.buildSheet({ ...base, profile: { referrals: { 'acme placeholder': { company: 'Acme Placeholder', status: 'pending' } } } });
  assert.deepEqual(listedNoName.unanswered.map((u) => u.label), ['Referred by', 'How did you hear about this job?'], 'asked, never guessed: the pick was made with a referrer on file');
  assert.ok(listedNoName.unanswered.every((u) => u.ask));
  const unlisted = sheet.buildSheet({ ...base, profile: {} });
  assert.ok(!unlisted.fields.some((f) => f.label === 'Referred by'));
});

test('J referral answer is gone, and nothing outside the follow-up asks about a company', () => {
  reset([job(10, 'Acme Placeholder')], prof(ANSWERED));
  const r = J('referral', 'answer', 'acme placeholder', 'none');
  assert.equal(r.code, 2);
  assert.match(r.json.error, /referral list/);
  assert.equal(J('ask', 'referral').json.count, 0);
  assert.equal(J('referral', 'name', 'Acme Placeholder', 'Pat Placeholder').code, 2, 'not on the list: nothing is added by itself');
  assert.equal(ref.referralHold(prof(), job(10, 'Acme Placeholder')), null);
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'skills', 'job-search', 'scripts', 'lib', 'referral.mjs'), 'utf8');
  assert.doesNotMatch(src, /referralCalls|referral_check/);
});

test('the profile refuses the old "none" status and takes only pending, in and without', () => {
  reset([], {});
  assert.notEqual(J('profile', 'set', JSON.stringify({ referrals: { acme: { status: 'none' } } })).code, 0);
  assert.equal(J('profile', 'set', JSON.stringify({ referrals: { acme: { company: 'Acme', status: 'without' } } })).code, 0);
});

test('the referral commands are refused in an unattended batch', () => {
  reset([job(11, 'Acme Placeholder')], prof(ANSWERED));
  J('batch', 'open', '--unattended');
  for (const args of [['list', 'set', '--words', 'none', '--json', '[]'], ['add', 'Acme Placeholder', '--words', 'x'], ['remove', 'Acme Placeholder', '--words', 'x']]) assert.equal(J('referral', ...args).code, 4, args[0]);
});

// One referral step run in this process; `between` runs after the step's first read of the profile and before its write, as a second
// process would (the person's change in chat while the board sends a click).
async function stepWith(args, between) {
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = () => true;
  try { await jobsCli.commands.referral(args, { get words() { between(); return undefined; } }); } finally { process.stdout.write = realWrite; process.exitCode = 0; }
}
test('a board step and a change in chat that overlap keep both: the step reads the profile and checks the batch again in the state lock', async () => {
  reset([job(12, 'Acme Placeholder')], prof(ANSWERED));
  J('referral', 'add', 'Acme Placeholder', '--words', 'add Acme Placeholder');
  await stepWith(['notyet', 'acme placeholder'], () => J('referral', 'add', 'Beta Placeholder', '--words', 'add Beta Placeholder'));
  const p = profileFile();
  assert.ok(p.referrals['acme placeholder'].pendingAt, '"Not yet" is recorded');
  assert.equal(p.referrals['beta placeholder'].status, 'pending', 'and the company added in chat is kept');
  await assert.rejects(stepWith(['in', 'acme placeholder'], () => J('batch', 'open', '--unattended')), /refused while a batch is open/, 'a batch opened in the gap refuses a step that releases a job');
  assert.equal(profileFile().referrals['acme placeholder'].status, 'pending');
  J('batch', 'close');
});

test('"It\'s in" and "Apply without it" find the company in the state lock: a removal in chat in the gap leaves no record with no company', async () => {
  for (const sub of ['in', 'without']) {
    reset([job(13, 'Acme Placeholder')], prof(ANSWERED));
    J('referral', 'add', 'Acme Placeholder', '--words', 'add Acme Placeholder');
    await assert.rejects(stepWith([sub, 'acme placeholder'], () => J('referral', 'remove', 'Acme Placeholder', '--words', 'remove Acme Placeholder')), /not on the referral list/, sub);
    assert.deepEqual(profileFile().referrals, {}, sub);
  }
});

// ---- the "also worked at" hints --------------------------------------------------------------------------------
test('only a small past employer gives a hint without the checks; the ranges are read by their upper bound', () => {
  for (const small of ['1-10', '11-50', '2-10']) assert.equal(warm.isSmall(small), true, small);
  for (const big of ['51-200', '201-500', '501-1K', '1K-5K', '10K+', '', null]) assert.equal(warm.isSmall(big), false, String(big));
});

test('a big-employer hint needs overlapping dates and both titles, which it carries for the judgment; no titles or dates means no hint', () => {
  const me = [{ company: 'Placeholder Labs', title: 'Payments Engineer', start: '2018-06', end: '2021-02' }];
  const cand = (over) => [{ company: 'Placeholder Labs', title: 'Senior Payments Engineer', start: '2019-01', end: '2022-01', ...over }];
  assert.deepEqual(warm.bigEmployerMatch(me, cand(), 'Placeholder Labs', NOW), { theirTitle: 'Senior Payments Engineer', yourTitle: 'Payments Engineer', overlapWith: { start: '2019-01', end: '2022-01' } });
  assert.equal(warm.bigEmployerMatch(me, cand({ start: '2021-06', end: '2023-01' }), 'Placeholder Labs', NOW), null, 'no overlap');
  assert.equal(warm.bigEmployerMatch(me, cand({ title: 'Staff Software Engineer' }), 'Placeholder Labs', NOW).theirTitle, 'Staff Software Engineer', 'no title-word test in code');
  assert.equal(warm.GENERIC, undefined);
  assert.equal(warm.sharedTeamWord, undefined);
  assert.equal(warm.bigEmployerMatch(me, cand({ title: '' }), 'Placeholder Labs', NOW), null, 'no title');
  assert.equal(warm.bigEmployerMatch(me, cand({ start: null }), 'Placeholder Labs', NOW), null, 'no dates');
  assert.equal(warm.bigEmployerMatch([{ company: 'Placeholder Labs', title: 'Payments Engineer' }], cand(), 'Placeholder Labs', NOW), null, 'the person\'s own dates are missing');
  assert.equal(warm.bigEmployerMatch([], cand(), 'Placeholder Labs', NOW), null);
  assert.equal(warm.bigEmployerMatch(me, cand({ company: 'Other Co' }), 'Placeholder Labs', NOW), null, 'another employer');
});

// A router client that answers by the need: a spec, then the run. It counts the profile reads.
function fakeRouter({ employees, leads, histories }) {
  const reads = [];
  const queries = [];
  let last = null;
  const client = {
    timeouts: router.TIMEOUTS,
    async start() {},
    async close() {},
    async request(args) {
      if (args.tool === 'companyenrich-properties') { last = 'company'; return { status: 'spec', id: 'o-company', __text: 'company profile lookup' }; }
      if (typeof args.query === 'string') {
        if (/people search/.test(args.query)) { last = 'people'; queries.push(args.query); return { status: 'spec', id: 'o-people', __text: 'POST https://x402.orthogonal.com/people/search' }; }
        last = 'profile';
        last = { profile: /linkedin\.com\/in\/([\w-]+)/.exec(args.query)[1] };
        return { status: 'spec', id: 'o-profile', __text: 'POST https://api.getanyapi.com/v1/run/linkedin.profile' };
      }
      if (args.id === 'o-company') return { status: 'fulfilled', result: JSON.stringify({ name: 'Placeholder Labs', domain: 'placeholderlabs.test', employees, socials: {} }), cost: ['x'] };
      if (args.id === 'o-people') return { status: 'fulfilled', supplier: 'x402.orthogonal.com', result: JSON.stringify({ success: true, total: leads.length, leads }), cost: ['x'] };
      const handle = (last && last.profile) || '';
      reads.push(handle);
      return { status: 'fulfilled', supplier: 'api.getanyapi.com', result: JSON.stringify({ output: { found: true, data: { firstName: handle, lastName: 'Sample', headline: 'x', experience: histories[handle] || [] } } }), cost: ['x'] };
    },
  };
  return { client, reads, queries };
}
const lead = (handle) => ({ firstname: handle, lastname: 'Sample', headline: 'Engineer at Target Placeholder', profileUrl: `https://www.linkedin.com/in/${handle}`, lastJobTitle: 'Software Engineer', lastCompanyName: 'Target Placeholder', address: 'Berlin' });
const exp = (title, start, end) => [{ position: title, companyName: 'Placeholder Labs', startDate: start, endDate: end }];
const history = [{ company: 'Placeholder Labs', title: 'Payments Engineer', start: '2018-06', end: '2021-02' }];

test('small past employer: each person now at the target who also worked there is a hint, with no profile read', async () => {
  reset([job(20, 'Target Placeholder')]);
  const f = fakeRouter({ employees: '11-50', leads: [lead('alex'), lead('sam')], histories: {} });
  const log = await routed.routeWarmPaths({ profile: prof({ resumeHistory: history }), client: f.client, now: NOW });
  assert.equal(log[0].small, true);
  assert.deepEqual(f.queries.length, 1);
  assert.match(f.queries[0], /^people search: people at Target Placeholder \(.*\) who worked at Placeholder Labs before$/, 'the warm-path query reads as a sentence, with no empty role');
  assert.doesNotMatch(f.queries[0], /search:\s+at /);
  assert.deepEqual(f.reads, [], 'no overlap check for a small employer');
  const hints = store.loadState().alsoWorked['target placeholder'].hints;
  assert.deepEqual(hints.map((h) => [h.name, h.pastCompany, h.basis]), [['alex Sample', 'Placeholder Labs', 'small employer'], ['sam Sample', 'Placeholder Labs', 'small employer']]);
});

test('big past employer: one profile read per candidate, and an overlap makes a hint that names both titles', async () => {
  reset([job(21, 'Target Placeholder')]);
  const f = fakeRouter({
    employees: '1K-5K',
    leads: [lead('alex'), lead('sam'), lead('kim')],
    histories: { alex: exp('Senior Payments Engineer', 'Jan 2019', 'Jan 2022'), sam: exp('Software Engineer', 'Jan 2019', 'Jan 2022'), kim: exp('Payments Engineer', '2022-06', '2023-01') },
  });
  await routed.routeWarmPaths({ profile: prof({ resumeHistory: history }), client: f.client, now: NOW });
  assert.deepEqual(f.reads.sort(), ['alex', 'kim', 'sam'], 'one read for each candidate');
  const hints = store.loadState().alsoWorked['target placeholder'].hints;
  assert.deepEqual(hints.map((h) => h.name), ['alex Sample', 'sam Sample'], 'kim\'s dates do not overlap');
  assert.equal(hints[0].basis, 'overlapping dates; there as Senior Payments Engineer, you as Payments Engineer');
  assert.equal(hints[1].basis, 'overlapping dates; there as Software Engineer, you as Payments Engineer');
  // no titles or dates of the person's own: no hint, and no call is made at all
  const g = fakeRouter({ employees: '1K-5K', leads: [lead('alex')], histories: {} });
  const none = await routed.routeWarmPaths({ profile: prof({}), client: g.client, now: NOW });
  assert.equal(none[0].ok, false);
  assert.deepEqual(g.reads, []);
});

test('hints are shown as contacts marked "also worked at", and nothing reads or stores connections', () => {
  const text = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'scripts', f), 'utf8');
  reset([job(22, 'Target Placeholder')]);
  store.updateState((s) => { s.alsoWorked = { 'target placeholder': { company: 'Target Placeholder', hints: [{ name: 'Alex Sample', title: 'Engineer', url: 'https://www.linkedin.com/in/alex', pastCompany: 'Placeholder Labs', basis: 'small employer' }] } }; });
  const out = J('report', '--all').stdout;
  assert.match(out, /Also worked at \(people you could ask; the skill never contacts them, and none counts as a referral unless you say so\)/);
  assert.match(out, /Target Placeholder: Alex Sample, Engineer: also worked at Placeholder Labs \(small employer\)/);
  for (const f of ['lib/warmpath.mjs', 'lib/referral.mjs']) assert.doesNotMatch(text(f).replace(/\/\/.*$/gm, ''), /connections?\b/i, f);
  assert.doesNotMatch(text('lib/suppliers/linkedin-history.mjs').replace(/\/\/.*$/gm, ''), /connection/i);
});


test('the request draft is saved as a draft and never sent: no email draft or handout is made', () => {
  reset([job(12, 'Acme Placeholder')], prof(ANSWERED));
  J('referral', 'list', 'set', '--words', 'Acme Placeholder', '--json', '[{"company": "Acme Placeholder"}]');
  assert.equal(J('referral', 'draft', 'acme placeholder').code, 2, 'the name comes first');
  J('referral', 'name', 'acme placeholder', 'Pat Placeholder');
  const d = J('referral', 'draft', 'acme placeholder');
  const file = path.join(home, 'draft.txt');
  fs.writeFileSync(file, 'Hi Pat Placeholder, would you be willing to refer me for the engineering role at Acme Placeholder? Thank you.');
  const saved = J('referral', 'draft-save', 'acme placeholder', '--text', file);
  assert.equal(saved.code, 0, saved.stdout);
  assert.match(profileFile().referrals['acme placeholder'].draft.text, /refer me/);
  fs.writeFileSync(file, 'Hi [name], please refer me.');
  assert.equal(J('referral', 'draft-save', 'acme placeholder', '--text', file).code, 2, 'a placeholder is refused');
  assert.deepEqual(Object.keys((store.loadState().emails && store.loadState().emails.drafts) || {}), [], 'no email draft exists');
  assert.equal(J('email', 'next').json.handout, null);
});

test('the message names the role and the link of the best planned job, fits 300 characters, and a saved draft replaces it', () => {
  const best = job(40, 'Acme Placeholder', { title: 'Senior Backend Engineer', fit: 95 });
  const other = job(41, 'Acme Placeholder', { title: 'Data Engineer', fit: 80 });
  reset([best, other, job(42, 'Beta Placeholder')], prof({ ...ANSWERED, facts: { first_name: 'Ada' } }));
  J('referral', 'list', 'set', '--words', 'Acme Placeholder (Jo Park); Beta Placeholder', '--json', '[{"company": "Acme Placeholder", "referrer": "Jo Park"}, {"company": "Beta Placeholder"}]');
  const m = J('referral', 'message', 'acme placeholder');
  assert.equal(m.code, 0, m.stdout);
  assert.deepEqual([m.json.company, m.json.referrer, m.json.jobKey], ['Acme Placeholder', 'Jo Park', best.key]);
  assert.equal(m.json.text, `Hi Jo, I'm applying for the Senior Backend Engineer role at Acme Placeholder: ${best.key}. Would you be open to referring me? Happy to send my resume. Thanks, Ada`);
  assert.match(J('referral', 'message', 'beta placeholder').json.text, /^Hi, I'm applying for the Software Engineer role at Beta Placeholder: /, 'no name: a plain greeting');
  // a long title is cut to fit; the link never is
  const long = ref.referralMessage({ company: 'Acme Placeholder' }, { ...best, title: 'Principal '.repeat(40) });
  assert.ok(long.length <= 300 && long.includes(`: ${best.key}. `), long);
  // the draft prompt for a custom message has the same limit, the title and the link
  const d = J('referral', 'draft', 'acme placeholder');
  assert.match(d.json.prompt, /at most 300 characters/);
  assert.ok(d.json.prompt.includes('Senior Backend Engineer') && d.json.prompt.includes(best.key), d.json.prompt);
  const file = path.join(home, 'draft3.txt');
  fs.writeFileSync(file, `Hi Jo, ${'could you refer me? '.repeat(15)}`);
  assert.equal(J('referral', 'draft-save', 'acme placeholder', '--text', file).code, 2, 'over 300 characters');
  fs.writeFileSync(file, 'Hi Jo, would you refer me for the backend role at Acme Placeholder? Thanks.');
  assert.equal(J('referral', 'draft-save', 'acme placeholder', '--text', file).code, 0);
  assert.equal(J('referral', 'message', 'acme placeholder').json.text, 'Hi Jo, would you refer me for the backend role at Acme Placeholder? Thanks.');
  // the opening the draft names closes: the board and the message take the built one for the next opening, with its link
  store.updateState((s) => { s.jobs[best.key].status = 'closed'; });
  const next = J('referral', 'message', 'acme placeholder').json;
  assert.equal(next.jobKey, other.key);
  assert.ok(next.text.includes(`the Data Engineer role at Acme Placeholder: ${other.key}.`), next.text);
  assert.equal(board.asksOf(store.loadState(), profileFile(), Date.now(), empty).find((i) => i.id === 'referral:acme placeholder').text, next.text, 'the board copies the same message');
});

test('a referral is never emailed: J referral email is refused and the email list never holds a referral', () => {
  reset([job(30, 'Acme Placeholder')], prof(ANSWERED));
  J('referral', 'list', 'set', '--words', 'Acme Placeholder (Pat Placeholder)', '--json', '[{"company": "Acme Placeholder", "referrer": "Pat Placeholder"}]');
  const file = path.join(home, 'draft2.txt');
  fs.writeFileSync(file, 'Hi Pat Placeholder, would you be willing to refer me for the engineering role at Acme Placeholder? Thank you.');
  assert.equal(J('referral', 'draft-save', 'acme placeholder', '--text', file).code, 0);
  assert.equal(J('referral', 'email', 'acme placeholder', 'person@example.test').code, 2);
  assert.deepEqual(J('email', 'batch').json.drafts, []);
  assert.equal(J('email', 'next').json.handout, null);
  assert.equal(profileFile().referrals['acme placeholder'].referrerEmail, undefined);
});
