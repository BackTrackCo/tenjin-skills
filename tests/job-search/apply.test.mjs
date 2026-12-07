import test from 'node:test';
import assert from 'node:assert/strict';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const ap = await import('../../skills/job-search/scripts/lib/apply.mjs');
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const ov = await import('../../skills/job-search/scripts/lib/overlay.mjs');
const work = await import('../../skills/job-search/scripts/lib/work.mjs');
const NOW = Date.parse('2026-11-23T12:00:00Z');
const GUARD = { ok: true };
const DS_OFF = { enabled: false };
const empty = () => ({ rules: [], lessons: [] });
const U = { roles: ['engineer'], places: ['Berlin'], remote: false, minPay: 100000, excludeCompanies: ['Evilcorp'], excludeLevels: ['intern', 'junior'], minScore: 70, hosts: ['greenhouse', 'lever'] };
const profile = () => ({ eeoText: 'Decline every voluntary demographic question (test placeholder).', unattended: { ...U }, referralList: { answeredAt: '2026-11-25T00:00:00.000Z', words: 'none' } });
// Pay above the floor of U, judged by a review under that floor, so a case about something else is not held for the pay.
const ready = (over = {}) => mkJob({ status: 'apply_ready', fit: 92, mark: 'fit', salary: '110000-130000 EUR', placeFit: 'yes', placeFitFor: ['Berlin'], payFloorFor: '100000', sheet: { hash: 'sh1', passed: true, eeoMissing: false, fields: [] }, verifiedAt: new Date(NOW - 3600000).toISOString(), ...over });
const stateWith = (...jobs) => { const s = store.emptyState(); for (const j of jobs) s.jobs[j.key] = j; return s; };
const run = (state, o = {}) => ap.applyNext({ state, profile: profile(), overlay: empty(), mode: 'attended', now: NOW, batchOpen: true, ...o });

test('attended: no recorded yes means no hand-out', () => {
  const j = ready();
  const r = run(stateWith(j));
  assert.equal(r.handout, null);
  assert.deepEqual(r.queue, [{ key: j.key, reason: 'no_recorded_yes' }]);
});

test('attended: a yes names this job and this sheet; a changed sheet needs a new yes', () => {
  const j = ready();
  const s = stateWith(j);
  s.approvals[j.key] = { sheetHash: 'sh1' };
  const r = run(s);
  assert.equal(r.handout.key, j.key);
  assert.equal(r.handout.submit, true);
  j.sheet.hash = 'sh2';
  assert.equal(run(s).queue[0].reason, 'sheet_changed_needs_new_yes');
});

test('both modes: each common check holds the job', () => {
  const cases = [
    ['platform_url', { employerPosting: { url: 'https://www.linkedin.com/jobs/view/1', system: 'employer_site', token: null, jobId: null, source: 'careers_page', confidence: 'confirmed' } }],
    ['host_not_allowed', { employerPosting: { url: 'http://jobs.acme.test/1', system: 'employer_site', token: null, jobId: null, source: 'careers_page', confidence: 'confirmed' } }],
    ['not_verified_recently', { verifiedAt: new Date(NOW - 25 * 3600000).toISOString() }],
    ['sheet_not_checked', { sheet: { hash: 'sh1', passed: false } }],
    ['sheet_not_checked', { sheet: null }],
    ['eeo_missing', { sheet: { hash: 'sh1', passed: true, eeoMissing: true } }],
    ['parked', { parked: { key: 'k', reasons: ['captcha'] } }],
  ];
  for (const [reason, over] of cases) {
    const j = ready(over);
    const s = stateWith(j);
    s.approvals[j.key] = { sheetHash: 'sh1' };
    assert.equal(run(s).queue[0].reason, reason, reason);
  }
  const j = ready();
  const s = stateWith(j);
  s.approvals[j.key] = { sheetHash: 'sh1' };
  assert.equal(ap.jobFailure({ job: { ...j, sheet: { ...j.sheet, eeoMissing: true } }, state: s, profile: profile(), overlay: empty(), mode: 'attended', now: NOW }), 'eeo_missing');
});

test('both modes: no second application to the same company and title within 90 days', () => {
  const prior = ready({ status: 'submitted' });
  const j = ready({ key: 'https://boards.greenhouse.io/acme/jobs/2' });
  const s = stateWith(j);
  s.approvals[j.key] = { sheetHash: 'sh1' };
  s.applications.push({ key: prior.key, companyKey: store.companyTitleKey(prior), at: new Date(NOW - 89 * 864e5).toISOString() });
  assert.equal(run(s).queue[0].reason, 'applied_to_company_title_within_90_days');
  s.applications[0].at = new Date(NOW - 91 * 864e5).toISOString();
  assert.ok(run(s).handout);
});

test('both modes: a job is handed out only in an open batch', () => {
  const j = ready();
  const s = stateWith(j);
  s.approvals[j.key] = { sheetHash: 'sh1' };
  assert.equal(run(s, { batchOpen: false }).refused, 'no_batch');
  assert.equal(run(s, { batchOpen: undefined }).refused, 'no_batch');
  assert.ok(run(s).handout);
});

test('a browser result with no Chrome tools holds the job: not handed out again, not applied', () => {
  const j = ready({ noChromeTools: true });
  const s = stateWith(j);
  s.approvals[j.key] = { sheetHash: 'sh1' };
  assert.deepEqual(run(s).queue, [{ key: j.key, reason: 'no_chrome_tools' }]);
  assert.equal(s.applications.length, 0);
});


// ---- unattended -------------------------------------------------------
const consented = (extra = {}) => {
  const p = profile();
  const s = stateWith();
  ap.recordConsent(s, p, empty(), NOW, 'skip');
  s.consent.dryRun = { records: [{ key: 'd' }], confirmedAt: new Date(NOW).toISOString(), rulesHash: ov.rulesHash(p, empty()) };
  Object.assign(s, extra);
  return s;
};

test('unattended: a table of rule cases, each to apply or to the attended queue', () => {
  const cases = [
    ['applies', {}, null],
    ['host not in the rules', { ats: 'ashby' }, 'host_not_in_rules'],
    ['role', { title: 'Account Manager' }, 'role_not_in_rules'],
    ['placeFit no', { city: 'Paris, TX', placeFit: 'no' }, 'place_not_in_rules'],
    ['placeFit unsure (fail closed)', { city: 'Cambridge, MA', placeFit: 'unsure' }, 'place_not_in_rules'],
    ['placeFit missing (fail closed)', { city: 'Berlin', placeFit: undefined }, 'place_not_in_rules'],
    ['remote job, remote not said', { city: '', remote: true, placeFit: undefined }, 'place_not_in_rules'],
    ['remote job with a no, remote allowed', { city: '', remote: true, placeFit: 'no' }, 'place_not_in_rules'],
    ['a yes judged against other places', { placeFitFor: ['San Francisco'] }, 'place_not_in_rules'],
    ['a yes with no place list', { placeFitFor: undefined }, 'place_not_in_rules'],
    ['level', { title: 'Junior Engineer' }, 'level_excluded'],
    ['pay is the review\'s call: code never compares it with the floor', { salary: '60000-80000 EUR' }, null],
    ['a review judged under another pay floor', { payFloorFor: '80000' }, 'pay_floor_not_reviewed'],
    ['a review from before the pay floor was set', { payFloorFor: null }, 'pay_floor_not_reviewed'],
    ['excluded company', { company: 'Evilcorp' }, 'company_excluded'],
    ['score below the person\'s own floor', { fit: 69 }, 'score_below_rule'],
    ['no score', { fit: undefined }, 'score_below_rule'],
    ['a fit job above the floor and under the bar waits for the person', { fit: 89 }, 'score_below_unattended_bar'],
    ['a fit job at the bar goes', { fit: ap.UNATTENDED_FIT_BAR }, null],
    ['a possible job never goes, whatever its score', { mark: 'possible', fit: 99 }, 'possible_job'],
    ['no mark fails closed', { mark: undefined }, 'no_fit_mark'],
    ['a warning review held', { warnings: ['layoffs announced'], holdWarnings: ['layoffs announced'] }, 'warning_blocks_unattended'],
    ['a warning review did not hold', { warnings: ['layoffs announced'] }, null],
    ['a suspected injection', { warnings: ['injection_suspected'] }, 'warning_blocks_unattended'],
  ];
  for (const [name, over, expected] of cases) {
    const j = ready(over);
    assert.equal(ap.unattendedRuleFailure(j, profile(), empty()), expected, name);
  }
});

test('the pay floor is the review\'s call: in an auto mode a fit job at 90 or more goes, and a job the review scored under 90 waits', () => {
  const eur = { ...profile(), unattended: { ...U, minPay: 70000, minPayCurrency: 'EUR' } };
  // the review scores a job that shows no pay 75 to 89 when the person has a floor (references/review.md)
  const noPay = ready({ fit: 85, salary: null, payFloorFor: '70000 EUR' });
  const paid = ready({ fit: 95, salary: '\u20ac80K \u2013 \u20ac95K', payFloorFor: '70000 EUR' });
  // the same job reviewed before the floor changed to 70,000 EUR
  const before = ready({ fit: 95, salary: '\u20ac80K \u2013 \u20ac95K', payFloorFor: '100000' });
  const st = stateWith(noPay, paid, before);
  const auto = { ...eur, applyMode: 'auto_write' };
  st.consent.unattended = { rulesHash: ov.rulesHash(auto, empty()), optionalWriting: 'skip', limits: ap.limitsOf(empty()) };
  assert.equal(work.waitsForPerson(st, auto, { reason: 'apply_ready', key: paid.key }, empty()), false, 'a fit job at 95 goes on its own');
  assert.equal(work.waitsForPerson(st, auto, { reason: 'apply_ready', key: noPay.key }, empty()), true, 'the job with no pay waits for the person');
  assert.equal(work.waitsForPerson(st, auto, { reason: 'apply_ready', key: before.key }, empty()), true, 'a job reviewed under another floor waits');
});

test('a pay line keeps its currency code next to the amount, so the review reads it', async () => {
  const { payOf } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  // Affirm's Canadian posting (audited 2026-12-05): the code comes before the sign
  assert.equal(payOf('In addition, the employees may be eligible for equity rewards. CAN base pay range per year: CAD $181,000 - $241,000 Location - Remote Canada'), 'CAD $181,000 - $241,000');
  assert.deepEqual(['The base salary range is MXN $500,000 - $600,000.', 'The base salary range is HK$500,000 - HK$600,000.'].map(payOf), ['MXN $500,000 - $600,000', 'HK$500,000 - HK$600,000']);
  // Greenhouse takes any ISO code in its pay box, and the stored pay keeps it
  const { normalizeGreenhouse } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  const box = normalizeGreenhouse({ jobs: [{ id: 1, title: 'Engineer', content: '<p>Build things.</p>', location: { name: 'Berlin' }, pay_input_ranges: [{ title: 'Annual Salary:', min_cents: 30000000, max_cents: 40000000, currency_type: 'AED' }] }] }, { token: 'acme', name: 'Acme' })[0].salary;
  assert.match(box, /AED/);
});

test('a posting keeps all of its pay ranges, each with its own currency, for the review', async () => {
  const { payOf, normalizeAshby } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  // Ashby's Senior Product Manager (saved 2026-12-05): the US tier's bare "$" is not Canadian because the other tier says "CA$"
  const tier = (title, tierSummary) => ({ title, tierSummary });
  const compensation = { scrapeableCompensationSalarySummary: '$190K - $230K', compensationTierSummary: '$190K – $230K • Offers Equity • Multiple Ranges', compensationTiers: [tier('US Remote', '$190K – $230K • Offers Equity'), tier('Canada Remote', 'CA$160K – CA$200K • Offers Equity')] };
  const [ashby] = normalizeAshby({ jobs: [{ id: '9599c771-a837-462f-8e03-39d18be54a51', title: 'Senior Product Manager', location: 'Remote - US', isListed: true, descriptionPlain: 'x', compensation }] }, { token: 'Ashby', name: 'Ashby' });
  assert.match(ashby.salary, /US Remote: \$190K.*Canada Remote: CA\$160K/);
  // Granum's Sales Development Representative (Greenhouse, saved 2026-12-05): a pay for Canada, then one for the US
  const granum = payOf('Compensation: Canada-based candidates: Base $55,000 CAD + $20,000 CAD on target commission (commissions are uncapped) US-based candidates: Base $50,000 USD + $30,000 USD on target commission (commissions are uncapped) #LI-Remote');
  assert.match(granum, /\$55,000 CAD.*\$50,000 USD/);
  // Brex's GTM Systems Lead (Greenhouse, saved 2026-12-05): the "CA" of "CA$" stays with the amount
  const brex = payOf('Compensation The expected salary range for this role is CA$136,800 - CA$171,000. However, the starting base pay will depend on a number of factors including the candidate’s location, skills, experience, market demands, and internal pay parity.');
  assert.equal(brex, 'CA$136,800 - CA$171,000');
  // the other ranges are kept only from the pay line: a life insurance sum far below in the benefits is not pay
  assert.equal(payOf(`The estimated total compensation for this role is $115,500. ${'Benefits text. '.repeat(30)}Life insurance of 2x your salary (up to $525k).`), '$115,500');
});

test('unattended place verdicts: a remote job needs a yes, and a verdict judged against other places counts for nothing', () => {
  // (a) a "Remote - US only" job the review judged no for a person in Canada: allowing remote work never skips the verdict
  const usOnly = ready({ city: '', region: '', remote: true, placeFit: 'no', placeFitFor: ['Toronto'] });
  assert.equal(ap.unattendedRuleFailure(usOnly, { unattended: { ...U, places: ['Toronto'], remote: true } }, empty()), 'place_not_in_rules');
  // (b) a yes judged against the person's places before unattended places existed, then a first New York-only rule
  const sf = ready({ city: 'San Francisco', placeFit: 'yes', placeFitFor: ['San Francisco'] });
  assert.equal(ap.unattendedRuleFailure(sf, { unattended: { ...U, places: ['New York'] } }, empty()), 'place_not_in_rules');
  assert.equal(ap.unattendedRuleFailure(ready({ city: 'New York', placeFit: 'yes', placeFitFor: ['New York'] }), { unattended: { ...U, places: ['New York'] } }, empty()), null);
  // the review is handed the exact list to judge against: the unattended places when set, else the person's places
  const wk = work;
  assert.deepEqual(wk.verdictPlaces({ places: ['San Francisco'] }), ['San Francisco']);
  assert.deepEqual(wk.verdictPlaces({ places: ['San Francisco'], unattended: { places: ['New York'] } }), ['New York']);
  const st = stateWith(mkJob({ status: 'new' }));
  const item = wk.buildWorkList(st, empty(), NOW, { unattended: { ...U, places: ['New York'] } }).items.find((i) => i.reason === 'new_job');
  assert.deepEqual(item.places, ['New York']);
});

test('unattended: rules and lessons from the person and the skill', () => {
  const o = { rules: [{ id: 'r1', effect: 'exclude_company', value: 'Globex' }], lessons: [{ effect: 'host_attended', subject: 'lever', expires: new Date(NOW + 864e5).toISOString() }, { effect: 'company_attended', subject: 'Hooli', expires: new Date(NOW + 864e5).toISOString() }] };
  assert.equal(ap.unattendedRuleFailure(ready({ company: 'Globex Inc' }), profile(), o, NOW), 'company_excluded');
  assert.equal(ap.unattendedRuleFailure(ready({ ats: 'lever' }), profile(), o, NOW), 'lesson_host_attended');
  assert.equal(ap.unattendedRuleFailure(ready({ company: 'Hooli' }), profile(), o, NOW), 'lesson_company_attended');
});

test('unattended: no submit without a recorded consent', () => {
  const j = ready();
  const s = stateWith(j);
  assert.equal(run(s, { mode: 'unattended' }).refused, 'no_consent');
});

test('unattended: a changed rules hash needs a new consent', () => {
  const j = ready();
  const s = consented();
  s.jobs[j.key] = j;
  assert.ok(run(s, { mode: 'unattended' }).handout);
  const changed = { ...profile(), unattended: { ...U, minScore: 50 } };
  assert.equal(run(s, { mode: 'unattended', profile: changed }).refused, 'rules_changed');
  const withRule = { rules: [{ id: 'r', effect: 'exclude_company', value: 'x' }], lessons: [] };
  assert.equal(run(s, { mode: 'unattended', overlay: withRule }).refused, 'rules_changed');
});

test('unattended: the dry run never hands out a submit, and submit needs the confirmed dry run', () => {
  const j = ready();
  const s = consented();
  s.jobs[j.key] = j;
  s.consent.dryRun = { records: [], confirmedAt: null, rulesHash: null };
  const dry = run(s, { mode: 'unattended' });
  assert.equal(dry.handout.dryRun, true);
  assert.equal(dry.handout.submit, false);
  assert.throws(() => ap.confirmDryRun(s, profile(), empty()), /no records/);
  ap.recordDryRun(s, { key: j.key, fields: {} });
  ap.confirmDryRun(s, profile(), empty(), NOW);
  const live = run(s, { mode: 'unattended' });
  assert.equal(live.handout.dryRun, false);
  assert.equal(live.handout.submit, true);
});

test('unattended: the last submit check says no when a board refresh after the handout cleared the place verdict', async () => {
  const approval = await import('../../skills/job-search/scripts/lib/approval.mjs');
  const j = ready();
  const s = consented();
  s.jobs[j.key] = j;
  const h = run(s, { mode: 'unattended' }).handout;
  assert.equal(h.submit, true);
  j.inFlight = { at: new Date(NOW).toISOString(), host: h.host, mode: 'unattended', submit: true, sheetHash: h.sheetHash };
  const may = () => approval.maySubmit(s, profile(), empty(), j.key, h.sheetHash, true, { now: NOW, mode: 'unattended' });
  assert.deepEqual(may(), { ok: true });
  // the refresh found a changed posting (dedupe.mjs deletes the verdict), so the job waits for a new review or the person's yes
  delete j.placeFit;
  delete j.placeFitFor;
  assert.deepEqual(may(), { ok: false, why: 'place_not_in_rules' });
});

test('unattended: a job outside the rules goes to the attended queue with its reason', () => {
  const j = ready({ title: 'Junior Engineer' });
  const s = consented();
  s.jobs[j.key] = j;
  const r = run(s, { mode: 'unattended' });
  assert.equal(r.handout, null);
  assert.deepEqual(r.queue, [{ key: j.key, reason: 'level_excluded' }]);
});

test('unattended refuses to start without an open batch', () => {
  const s = consented();
  s.jobs.x = ready();
  assert.equal(run(s, { mode: 'unattended', batchOpen: false }).refused, 'no_batch');
});

test('consent needs complete rules, and no EEO text; no rule or lesson can record it', () => {
  const s = stateWith();
  assert.throws(() => ap.recordConsent(s, { eeoText: 'Decline every voluntary demographic question (test placeholder).' }, empty()), /not set/);
  assert.deepEqual(ap.unattendedProblems({ unattended: U }), [], 'the unattended consent needs no EEO text');
  assert.throws(() => ap.recordConsent(s, { eeoText: 'Decline every voluntary demographic question (test placeholder).', unattended: { ...U, hosts: [] } }, empty()), /hiring systems/);
  assert.equal(s.consent.unattended, null);
  for (const effect of ['unattended_consent', 'consent']) assert.throws(() => ov.addRule({ effect, value: true, words: 'yes do it' }), /vocabulary/);
  assert.throws(() => ov.addLesson({ effect: 'unattended_consent', subject: 'x' }), /tighten-only/);
});

test('hand-out order: a host with a "go last" lesson comes after the others', () => {
  const a = ready({ ats: 'lever' });
  const b = ready();
  const s = stateWith(a, b);
  for (const j of [a, b]) s.approvals[j.key] = { sheetHash: 'sh1' };
  const o = { rules: [], lessons: [{ effect: 'host_last', subject: 'lever', expires: new Date(NOW + 864e5).toISOString() }] };
  assert.equal(run(s, { overlay: o }).handout.key, b.key);
});

test('a changed posting clears its placeFit verdict so unattended apply fails closed', async () => {
  const { mergeJobs } = await import('../../skills/job-search/scripts/lib/dedupe.mjs');
  const { webPlan } = await import('../../skills/job-search/scripts/lib/websearch.mjs');
  const j = ready({ city: 'Berlin' });
  const s = stateWith(j);
  mergeJobs(s, [{ ...j, city: 'Paris, TX' }], new Date(NOW).toISOString());
  assert.equal(s.jobs[j.key].placeFit, undefined);
  assert.equal(s.jobs[j.key].placeFitFor, undefined);
  assert.equal(ap.unattendedRuleFailure(s.jobs[j.key], profile(), empty(), NOW), 'place_not_in_rules');
  assert.match(webPlan({ search: { role: 'Software Engineer', place: 'Berlin', remote: false } }, 0, null, NOW).returns, /"status":"fulfilled"/);
});

test('the unattended bar is one named constant, 90, and a fit job under it waits for the person\'s yes', () => {
  assert.equal(ap.UNATTENDED_FIT_BAR, 90);
  const under = ready({ fit: 85 });
  const s = stateWith(under);
  const q = run({ ...s, consent: consented().consent }, { mode: 'unattended' });
  assert.equal(q.handout, null, 'not handed out with no person');
  assert.deepEqual(q.queue.map((x) => x.reason), ['score_below_unattended_bar']);
  // the same job is handed out in an attended batch once the person has said yes
  const att = stateWith(ready({ fit: 85 }));
  att.approvals[Object.keys(att.jobs)[0]] = { sheetHash: 'sh1', at: new Date(NOW).toISOString() };
  assert.ok(run(att).handout, 'attended: the yes decides, not the score');
});


test('J ops stamps each rank with the pay floor the review judged against, from the profile, never from the model', () => {
  const j = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/777', status: 'reviewed', hash: 'h777' });
  store.updateState((s) => { s.jobs[j.key] = j; });
  assert.equal(runJobs(home, ['profile', 'set', JSON.stringify({ unattended: { ...U, minPayCurrency: 'EUR' } })]).code, 0);
  const r = runJobs(home, ['ops', JSON.stringify([{ op: 'rank', key: j.key, fit: 95, mark: 'fit', payFloorFor: '1 EUR' }])]);
  assert.equal(r.code, 0, r.stdout);
  assert.equal(store.loadState().jobs[j.key].payFloorFor, '100000 EUR');
  // the person raises the floor: the job the review judged under the old one waits for their yes
  const raised = { ...profile(), unattended: { ...U, minPay: 150000, minPayCurrency: 'EUR' } };
  assert.equal(ap.unattendedRuleFailure({ ...ready(), payFloorFor: store.loadState().jobs[j.key].payFloorFor }, raised, empty()), 'pay_floor_not_reviewed');
});
