import test from 'node:test';
import assert from 'node:assert/strict';
import { mkJob, tmpHome } from './helpers/env.mjs';

tmpHome();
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
// Pay above the floor of U, so a case about something else is not held for the pay.
const ready = (over = {}) => mkJob({ status: 'apply_ready', fit: 92, mark: 'fit', salary: '110000-130000 EUR', placeFit: 'yes', placeFitFor: ['Berlin'], sheet: { hash: 'sh1', passed: true, eeoMissing: false, fields: [] }, verifiedAt: new Date(NOW - 3600000).toISOString(), ...over });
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
    ['pay floor, pay shown', { salary: '60000-80000 EUR' }, 'below_pay_floor'],
    ['pay floor, no pay shown: waits for the person', { salary: null }, 'pay_not_posted'],
    ['pay floor, pay by the hour: no yearly pay to check', { salary: '$85/hr' }, 'pay_not_posted'],
    ['pay floor, pay by the month', { salary: '9000-11000 EUR/month' }, 'pay_not_posted'],
    ['pay floor, pay by the hour in words', { salary: '$28 \u2014 $32 USD per hour' }, 'pay_not_posted'],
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

test('the pay floor reads the currency: pay in another currency waits for a yes, and a job with no pay to check never goes unattended', () => {
  const eur = { ...profile(), unattended: { ...U, minPay: 70000, minPayCurrency: 'EUR' } };
  // The reason the board shows is the one the rule check holds on.
  const hold = (salary) => [ap.payHold(ready({ salary }), eur), ap.unattendedRuleFailure(ready({ salary }), eur, empty())];
  assert.deepEqual([null, 'Competitive', '€40/hr', 'PLN 300,000', 'US: $158,000 - $216,500; Europe: €90,000 - €160,000', '€80K – €95K'].map(hold), [['no_pay', 'pay_not_posted'], ['no_pay', 'pay_not_posted'], ['not_yearly', 'pay_not_posted'], ['other_currency', 'pay_not_posted'], ['several_currencies', 'pay_not_posted'], [null, null]]);
  assert.equal(ap.unattendedRuleFailure(ready({ salary: 'PLN 300,000' }), eur, empty()), 'pay_not_posted', 'another currency is not compared');
  assert.equal(ap.unattendedRuleFailure(ready({ salary: '€60K – €65K' }), eur, empty()), 'below_pay_floor');
  assert.equal(ap.unattendedRuleFailure(ready({ salary: '€80K – €95K' }), eur, empty()), null);
  assert.equal(ap.unattendedRuleFailure(ready({ salary: '80000-95000 EUR/year' }), eur, empty()), null);
  // dots as thousands separators
  assert.equal(ap.unattendedRuleFailure(ready({ salary: '€205.000 \u2014 €265.000 EUR' }), eur, empty()), null);
  assert.equal(ap.unattendedRuleFailure(ready({ salary: '€1.250.000 EUR' }), eur, empty()), null);
  assert.equal(ap.unattendedRuleFailure(ready({ salary: '€55.000 \u2014 €65.000 EUR' }), eur, empty()), 'below_pay_floor');
  assert.equal(ap.unattendedRuleFailure(ready({ salary: null }), { ...profile(), unattended: { ...U, minPay: undefined } }, empty()), null, 'no floor: no pay is fine');
  // a fit job at 95 with no pay waits for the person in an auto mode: it is never woken for, and a yes sends it
  const j = ready({ fit: 95, salary: null });
  assert.equal(ap.unattendedNeedsYes(j, eur), true);
  assert.equal(ap.unattendedNeedsYes(ready({ fit: 95 }), eur), false);
  const paid = ready({ fit: 95 });
  const st = stateWith(j, paid);
  const auto = { ...eur, applyMode: 'auto_write' };
  st.consent.unattended = { rulesHash: ov.rulesHash(auto, empty()), optionalWriting: 'skip', limits: ap.limitsOf(empty()) };
  assert.equal(work.waitsForPerson(st, auto, { reason: 'apply_ready', key: paid.key }, empty()), false, 'a job with pay goes on its own');
  assert.equal(work.waitsForPerson(st, auto, { reason: 'apply_ready', key: j.key }, empty()), true);
});

test('with a floor in one currency, pay in more than one currency or in another currency waits for a yes; a code before the amount is kept', async () => {
  const { payOf } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  const floor = (minPay, minPayCurrency) => ({ ...profile(), unattended: { ...U, minPay, minPayCurrency } });
  // the tiers of ClickHouse's Langfuse Senior Product Designer (boards.test.mjs): the US top is $216,500, the European top \u20ac160,000
  const tiers = 'US Premium (NYC, SF, LA, Seattle): $158,000 \u2013 $216,500; All Other US Locations: $142,200 \u2013 $194,850; Europe: \u20ac90,000 \u2013 \u20ac160,000';
  assert.equal(ap.unattendedRuleFailure(ready({ salary: tiers }), floor(190000, 'EUR'), empty()), 'pay_not_posted', 'the US top is not read as euros');
  assert.equal(ov.maxPay(tiers, null), 216500, 'a floor with no currency compares the numbers, as before');
  // Affirm's Canadian posting (audited 2026-12-05): the code comes before the sign
  const affirm = payOf('In addition, the employees may be eligible for equity rewards. CAN base pay range per year: CAD $181,000 - $241,000 Location - Remote Canada');
  assert.equal(affirm, 'CAD $181,000 - $241,000');
  assert.equal(ap.unattendedRuleFailure(ready({ salary: affirm }), floor(200000, 'USD'), empty()), 'pay_not_posted', 'Canadian dollars are not US dollars');
  assert.equal(ap.unattendedRuleFailure(ready({ salary: affirm }), floor(200000, 'CAD'), empty()), null);
  assert.equal(ap.unattendedRuleFailure(ready({ salary: affirm }), floor(250000, 'CAD'), empty()), 'below_pay_floor');
  assert.equal(ap.unattendedRuleFailure(ready({ salary: '$149,500 \u2014 $187,000 CAD' }), floor(200000, 'CAD'), empty()), 'below_pay_floor', 'a code after the amount, as before');
  // Ashby posts Canadian pay with a prefixed dollar sign
  assert.equal(ap.unattendedRuleFailure(ready({ salary: 'CA$160,000 - CA$200,000' }), floor(150000, 'CAD'), empty()), null);
  assert.equal(ap.unattendedRuleFailure(ready({ salary: 'CA$160,000 - CA$200,000' }), floor(150000, 'USD'), empty()), 'pay_not_posted');
  assert.deepEqual(['C$90,000', 'A$90,000', 'AU$90,000', 'NZ$90,000', 'S$90,000', 'SG$90,000', 'US$90,000', 'R$90,000', '$90,000'].map((x) => ov.payCurrencies(x)[0]), ['CAD', 'AUD', 'AUD', 'NZD', 'SGD', 'SGD', 'USD', 'BRL', 'USD']);
  // Ashby tiers in US dollars and in a sign the code does not know: the won top is never read as US dollars
  const won = 'US: $80,000 \u2013 $90,000; Korea: \u20a9100,000,000 \u2013 \u20a9120,000,000';
  assert.equal(ap.unattendedRuleFailure(ready({ salary: won }), floor(100000, 'USD'), empty()), 'pay_not_posted', 'the US tier tops out under the floor');
  assert.equal(ap.unattendedRuleFailure(ready({ salary: '\u20aa400,000' }), floor(100000, 'USD'), empty()), 'pay_not_posted', 'a sign the code does not know alone');
});

test('with a floor in US dollars, a pay box in AED waits for a yes at the rule check and at the last submit check; one in US dollars goes', async () => {
  const approval = await import('../../skills/job-search/scripts/lib/approval.mjs');
  const { normalizeGreenhouse, payOf } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  const usd = { ...profile(), unattended: { ...U, minPay: 200000, minPayCurrency: 'USD' } };
  const floorOf = (over) => ({ ...usd, unattended: { ...usd.unattended, ...over } });
  // Greenhouse takes any ISO code in its pay box, and the stored pay keeps it
  const box = (currency_type) => normalizeGreenhouse({ jobs: [{ id: 1, title: 'Engineer', content: '<p>Build things.</p>', location: { name: 'Berlin' }, pay_input_ranges: [{ title: 'Annual Salary:', min_cents: 30000000, max_cents: 40000000, currency_type }] }] }, { token: 'acme', name: 'Acme' })[0].salary;
  const fails = (salary, p = usd) => ap.unattendedRuleFailure(ready({ salary }), p, empty());
  assert.equal(fails(box('AED')), 'pay_not_posted', '400,000 AED is not 400,000 US dollars');
  assert.equal(ap.payHold(ready({ salary: box('AED') }), usd), 'other_currency');
  assert.equal(fails(box('USD')), null, 'a range in the floor\'s currency is compared, as before');
  assert.equal(fails(box('USD'), floorOf({ minPay: 450000 })), 'below_pay_floor');
  assert.equal(fails(box('AED'), floorOf({ minPayCurrency: undefined })), null, 'a floor with no currency compares the numbers, as before');
  // a pay that names no currency, or capitals before a dollar sign, is not US dollars; a word after the amount is no code
  assert.deepEqual(['300000-400000', 'HK$400,000', 'MXN $400,000', '$400K OTE'].map((s) => fails(s)), ['pay_not_posted', 'pay_not_posted', 'pay_not_posted', null]);
  assert.deepEqual(['The base salary range is MXN $500,000 - $600,000.', 'The base salary range is HK$500,000 - HK$600,000.'].map((t) => fails(payOf(t))), ['pay_not_posted', 'pay_not_posted'], 'the text keeps the currency next to the amount');
  // the last submit check reads the same rule
  const s = stateWith();
  ap.recordConsent(s, usd, empty(), NOW, 'skip');
  s.consent.dryRun = { records: [{ key: 'd' }], confirmedAt: new Date(NOW).toISOString(), rulesHash: ov.rulesHash(usd, empty()) };
  for (const [cur, want] of [['USD', { ok: true }], ['AED', { ok: false, why: 'pay_not_posted' }]]) {
    const j = ready({ salary: box(cur), inFlight: { at: new Date(NOW).toISOString(), host: 'boards.greenhouse.io', mode: 'unattended', submit: true, sheetHash: 'sh1' } });
    s.jobs[j.key] = j;
    assert.deepEqual(approval.maySubmit(s, usd, empty(), j.key, 'sh1', true, { now: NOW, mode: 'unattended' }), want, cur);
  }
});

test('pay in US and Canadian dollars waits for a yes: each range keeps its own currency, and a posting keeps all of its ranges', async () => {
  const { payOf, normalizeAshby } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  const floor = (minPay, minPayCurrency) => ({ ...profile(), unattended: { ...U, minPay, minPayCurrency } });
  const fails = (salary, f) => ap.unattendedRuleFailure(ready({ salary }), f, empty());
  // Ashby's Senior Product Manager (saved 2026-12-05): the US tier's bare "$" is not Canadian because the other tier says "CA$"
  const tier = (title, tierSummary) => ({ title, tierSummary });
  const compensation = { scrapeableCompensationSalarySummary: '$190K - $230K', compensationTierSummary: '$190K – $230K • Offers Equity • Multiple Ranges', compensationTiers: [tier('US Remote', '$190K – $230K • Offers Equity'), tier('Canada Remote', 'CA$160K – CA$200K • Offers Equity')] };
  const [ashby] = normalizeAshby({ jobs: [{ id: '9599c771-a837-462f-8e03-39d18be54a51', title: 'Senior Product Manager', location: 'Remote - US', isListed: true, descriptionPlain: 'x', compensation }] }, { token: 'Ashby', name: 'Ashby' });
  assert.deepEqual(ov.payCurrencies(ashby.salary), ['USD', 'CAD']);
  assert.equal(fails(ashby.salary, floor(210000, 'CAD')), 'pay_not_posted', 'the US$230K top is not read as Canadian dollars');
  // Granum's Sales Development Representative (Greenhouse, saved 2026-12-05): a pay for Canada, then one for the US
  const granum = payOf('Compensation: Canada-based candidates: Base $55,000 CAD + $20,000 CAD on target commission (commissions are uncapped) US-based candidates: Base $50,000 USD + $30,000 USD on target commission (commissions are uncapped) #LI-Remote');
  assert.match(granum, /\$55,000 CAD.*\$50,000 USD/);
  assert.equal(fails(granum, floor(50000, 'CAD')), 'pay_not_posted');
  // Brex's GTM Systems Lead (Greenhouse, saved 2026-12-05): the "CA" of "CA$" stays with the amount
  const brex = payOf('Compensation The expected salary range for this role is CA$136,800 - CA$171,000. However, the starting base pay will depend on a number of factors including the candidate’s location, skills, experience, market demands, and internal pay parity.');
  assert.equal(brex, 'CA$136,800 - CA$171,000');
  assert.equal(fails(brex, floor(130000, 'USD')), 'pay_not_posted', 'Canadian dollars are not US dollars');
  assert.equal(fails(brex, floor(160000, 'CAD')), null);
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

test('with a floor in a currency, a bare "$" in a dollar country such as Canada waits for a yes; in the US, elsewhere, or as US$ it is compared', () => {
  const usd = { ...profile(), unattended: { ...U, minPay: 200000, minPayCurrency: 'USD' } };
  const fails = (place, salary, p = usd) => ap.unattendedRuleFailure(ready({ salary, ...place }), p, empty());
  const toronto = { city: 'Toronto', region: 'ON', country: 'CA' };
  assert.equal(fails(toronto, '$250,000 - $300,000'), 'pay_not_posted', '"$" in Toronto may be Canadian dollars');
  assert.equal(ap.payHold(ready({ salary: '$250,000 - $300,000', ...toronto }), usd), 'other_currency');
  assert.equal(fails(toronto, 'US$250,000 - US$300,000'), null, 'a pay that names US dollars is compared');
  assert.equal(fails({ city: 'New York', region: 'NY', country: 'US' }, '$250,000 - $300,000'), null, 'in the US, "$" is US dollars');
  assert.equal(fails({ city: '', region: '', country: '' }, '$250,000 - $300,000'), null, 'no known country: as before');
  assert.equal(fails({ city: 'Berlin', region: '', country: 'DE' }, '$250,000 - $300,000'), null, 'in Germany, "$" is US dollars, as before');
  assert.equal(fails(toronto, '$250,000 - $300,000', { ...usd, unattended: { ...usd.unattended, minPayCurrency: undefined } }), null, 'a floor with no currency compares the numbers, as before');
});
