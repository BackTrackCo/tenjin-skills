import test from 'node:test';
import assert from 'node:assert/strict';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const report = await import('../../skills/job-search/scripts/lib/report.mjs');
const work = await import('../../skills/job-search/scripts/lib/work.mjs');
const dedupe = await import('../../skills/job-search/scripts/lib/dedupe.mjs');
const prefs = await import('../../skills/job-search/scripts/lib/prefs.mjs');
const empty = { rules: [], lessons: [] };
const NOW = Date.parse('2026-12-01T10:00:00Z');
const reset = (...jobs) => store.updateState((s) => { Object.assign(s, store.emptyState()); for (const j of jobs) s.jobs[j.key] = j; });
const ops = (list) => runJobs(home, ['ops', JSON.stringify(list)]);
const job = (n, over = {}) => mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${n}`, company: `Co${n}`, title: `Engineer ${n}`, status: 'new', hash: `h${n}`, ...over });

test('rank takes a mark and a score: fit, or possible with its doubts named', () => {
  reset(job(1), job(2));
  const [a, b] = Object.keys(store.loadState().jobs);
  assert.equal(ops([{ op: 'rank', key: a, fit: 80, line: 'ok' }]).code, 2, 'a rank with no mark is refused');
  assert.match(ops([{ op: 'rank', key: a, fit: 80, mark: 'maybe', line: 'ok' }]).json.error, /mark "fit" or "possible"/);
  assert.match(ops([{ op: 'rank', key: a, fit: 80, mark: 'no', line: 'ok' }]).json.error, /transition to skipped/, 'a no is a transition to skipped, not a rank');
  assert.match(ops([{ op: 'rank', key: a, fit: 70, mark: 'possible', line: '  ' }]).json.error, /names its doubts/);
  assert.equal(ops([{ op: 'rank', key: a, fit: 91, mark: 'fit', line: 'Go backend, Toronto, pay shown' }, { op: 'transition', key: a, to: 'reviewed' }, { op: 'rank', key: b, fit: 66, mark: 'possible', line: 'pay range crosses the floor' }, { op: 'transition', key: b, to: 'reviewed' }]).code, 0);
  const s = store.loadState();
  assert.deepEqual([s.jobs[a].mark, s.jobs[a].fit, s.jobs[a].status], ['fit', 91, 'reviewed']);
  assert.deepEqual([s.jobs[b].mark, s.jobs[b].fit, s.jobs[b].fitLine], ['possible', 66, 'pay range crosses the floor']);
});

test('a no is a transition to skipped with its reason, from new or reviewed', () => {
  reset(job(3));
  const [k] = Object.keys(store.loadState().jobs);
  assert.equal(ops([{ op: 'transition', key: k, to: 'skipped', reason: 'level: staff role, the person asks for senior' }]).code, 0);
  assert.deepEqual([store.loadState().jobs[k].status, store.loadState().jobs[k].skipReason], ['skipped', 'level: staff role, the person asks for senior']);
});

test('rank carries the titles of the people on the job\'s own team, one to four, and a new rank replaces them', () => {
  reset(job(4, { title: 'Product Designer' }));
  const [k] = Object.keys(store.loadState().jobs);
  const rank = (contactTitles) => ops([{ op: 'rank', key: k, fit: 92, mark: 'fit', line: 'x', ...(contactTitles === undefined ? {} : { contactTitles }) }]);
  assert.equal(rank(['Head of Design', 'Design Manager', 'Head of Design']).code, 0);
  assert.deepEqual(store.loadState().jobs[k].contactTitles, ['Head of Design', 'Design Manager'], 'trimmed and de-duplicated');
  for (const bad of [[], 'Head of Design', ['a', 'b', 'c', 'd', 'e'], [''], ['x'.repeat(61)], [3]]) assert.equal(rank(bad).code, 2, JSON.stringify(bad));
  assert.equal(rank(undefined).code, 0);
  assert.equal(store.loadState().jobs[k].contactTitles, null, 'a new rank with no titles replaces the old ones');
});

test('every list shows fit jobs first, then possible ones, each by score', () => {
  const mk = (n, mark, fit) => job(n, { status: 'reviewed', mark, fit, fitLine: `line ${n}`, firstSeen: '2026-12-01T00:00:00Z' });
  const jobs = [mk(10, 'possible', 95), mk(11, 'fit', 70), mk(12, 'fit', 91), mk(13, 'possible', 40), mk(14, 'fit', 85)];
  assert.deepEqual([...jobs].sort(store.byMarkThenScore).map((j) => j.key.split('/').pop()), ['12', '14', '11', '10', '13']);
  reset(...jobs);
  const text = report.renderReport(store.loadState(), empty, { now: NOW });
  const lines = text.split('\n').filter((l) => /^- \d/.test(l));
  assert.deepEqual(lines.map((l) => l.split(' | ')[0]), ['- 91', '- 85', '- 70', '- 95 possible', '- 40 possible'], 'a possible job says so in the list');
  // contacts and the work list use the same order
  assert.deepEqual(Object.values(store.loadState().jobs).sort(store.byMarkThenScore).map((j) => j.mark), ['fit', 'fit', 'fit', 'possible', 'possible']);
});

test('a possible job is planned after every fit job, even with a higher score', () => {
  const ready = (n, mark, fit) => job(n, { status: 'reviewed', mark, fit, openConfirmed: true, employerPosting: { url: `https://boards.greenhouse.io/acme/jobs/${n}`, system: 'greenhouse', token: 'acme', jobId: String(n), source: 'apply_link', confidence: 'exact' } });
  reset(ready(20, 'possible', 99), ready(21, 'fit', 60));
  const planned = work.plannedJobs(store.loadState(), {}, empty, NOW).map((j) => j.mark);
  assert.deepEqual(planned, ['fit', 'possible']);
});

test('a repeat of a job keeps its mark and its contact titles', () => {
  const j = job(30, { status: 'reviewed', mark: 'possible', fit: 61, contactTitles: ['Head of Design'], fitLine: 'doubt', reviewedHash: 'h30' });
  reset(j);
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...j, mark: undefined, contactTitles: undefined, fit: undefined, desc: 'a new text' }], new Date(NOW).toISOString()); });
  const kept = store.loadState().jobs[j.key];
  assert.deepEqual([kept.mark, kept.fit, kept.contactTitles], ['possible', 61, ['Head of Design']]);
  assert.notEqual(kept.hash, 'h30', 'the hash moved with the new text');
});

// ---- J review show ---------------------------------------------------------------------------------------------
test('review show prints each job\'s text, place, pay, open state and warnings, with the person\'s facts and the note', () => {
  const a = job(40, { title: 'Backend Engineer', company: 'Acme', city: 'Toronto', region: 'ON', country: 'CA', remote: false, salary: '$190K - $240K', posted: '2026-11-28T00:00:00Z', desc: 'START ... END of the stored text', warnings: ['layoffs in october'], openConfirmed: true });
  const b = job(41, { city: '', region: '', country: '', remote: true, salary: null, openConfirmed: false, desc: '' });
  const c = job(42, { status: 'closed', openConfirmed: true });
  reset(a, b, c);
  runJobs(home, ['profile', 'set', JSON.stringify({ places: ['Toronto'], search: { role: 'backend engineer', place: 'Toronto', remote: true, variants: ['platform engineer'] }, resumeText: 'Ten years of Go and Kubernetes. '.repeat(100), unattended: { minPay: 180000 } })]);
  prefs.setNote('Go backend only. Never fintech.');
  const r = runJobs(home, ['review', 'show', a.key, b.key, c.key]);
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json.note, 'Go backend only. Never fintech.');
  assert.deepEqual([r.json.person.role, r.json.person.place, r.json.person.remote, r.json.person.minPay, r.json.person.roleWords], ['backend engineer', 'Toronto', true, 180000, ['platform engineer']]);
  assert.ok(r.json.person.resumeStart.length <= 1500 && r.json.person.resumeStart.startsWith('Ten years of Go'));
  assert.equal('minPayCurrency' in r.json.person, false, 'no currency on file');
  assert.notEqual(runJobs(home, ['profile', 'set', JSON.stringify({ unattended: { minPay: 180000, minPayCurrency: 'dollars' } })]).code, 0, 'a currency is a code');
  assert.equal(runJobs(home, ['profile', 'set', JSON.stringify({ unattended: { minPay: 180000, minPayCurrency: 'CAD' } })]).code, 0);
  assert.equal(runJobs(home, ['review', 'show', a.key]).json.person.minPayCurrency, 'CAD', 'the review sees the floor\'s currency');
  const [x, y, z] = r.json.jobs;
  assert.deepEqual([x.title, x.company, x.place, x.remote, x.pay, x.posted, x.open, x.warnings, x.text], ['Backend Engineer', 'Acme', 'Toronto, ON, CA', false, '$190K - $240K', '2026-11-28T00:00:00Z', 'yes', ['layoffs in october'], 'START ... END of the stored text']);
  assert.deepEqual([y.place, y.remote, y.pay, y.open, y.text], [null, true, null, 'unknown', '']);
  assert.equal(z.open, 'no', 'a closed job says it is closed');
  assert.deepEqual(Object.keys(x).sort(), ['company', 'key', 'open', 'pay', 'place', 'posted', 'remote', 'rev', 'status', 'text', 'title', 'url', 'warnings']);
});

test('review show refuses an unknown key (naming it), no key, and more than 20 keys', () => {
  reset(job(50));
  const [k] = Object.keys(store.loadState().jobs);
  const unknown = runJobs(home, ['review', 'show', k, 'https://nope.test/1']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.json.error, /unknown job: https:\/\/nope\.test\/1/);
  assert.equal(unknown.json.jobs, undefined, 'nothing is printed for a refused call');
  assert.equal(runJobs(home, ['review', 'show']).code, 2);
  assert.match(runJobs(home, ['review', 'show', ...Array.from({ length: 21 }, (_, i) => `k${i}`)]).json.error, /at most 20/);
  assert.equal(runJobs(home, ['review']).code, 2);
});

test('the new_job item points to review show and the check text names the three results', () => {
  reset(job(60, { status: 'new' }));
  const item = work.buildWorkList(store.loadState(), empty, NOW, {}).items.find((i) => i.reason === 'new_job');
  assert.match(item.gate, /J review show/);
  assert.match(item.gate, /fit, possible .* or no/);
});

// ---- an auto mode asks for the yes of a job that the unattended gate will not take --------------------------------------
test('in an auto mode a possible job, a fit job under the bar and one that posts no pay under a pay floor need the person\'s yes: the report asks, the gate does not park, the attended path applies it', async () => {
  const apply = await import('../../skills/job-search/scripts/lib/apply.mjs');
  const batch = await import('../../skills/job-search/scripts/lib/batch.mjs');
  const ov = await import('../../skills/job-search/scripts/lib/overlay.mjs');
  const U = { roles: ['engineer'], places: ['Berlin'], remote: false, minScore: 50, hosts: ['*'], minPay: 100000 };
  const profile = { applyMode: 'auto_write', eeoText: 'Decline every voluntary demographic question (test placeholder).', referralList: { answeredAt: '2026-11-25T00:00:00.000Z', words: 'none' }, unattended: U };
  runJobs(home, ['profile', 'set', JSON.stringify(profile)]);
  const ready = (n, over) => job(n, { status: 'apply_ready', placeFit: 'yes', placeFitFor: ['Berlin'], openConfirmed: true, verifiedAt: new Date().toISOString(), salary: '120000-150000 EUR', sheet: { hash: `sh${n}`, passed: true, eeoMissing: false, fields: [] }, ...over });
  const poss = ready(70, { mark: 'possible', fit: 95, fitLine: 'doubt' });
  const low = ready(71, { mark: 'fit', fit: apply.UNATTENDED_FIT_BAR - 1 });
  const good = ready(72, { mark: 'fit', fit: apply.UNATTENDED_FIT_BAR });
  const nopay = ready(73, { mark: 'fit', fit: 95, salary: null });
  reset(poss, low, good, nopay);
  store.updateState((s) => { apply.recordConsent(s, profile, ov.loadOverlay(), Date.now(), 'skip'); s.consent.dryRun = { records: [{ key: 'd' }], confirmedAt: new Date().toISOString(), rulesHash: ov.rulesHash(profile, ov.loadOverlay()) }; });
  // the report asks for a yes for the two, and not for the job that the gate takes
  const text = report.renderReport(store.loadState(), ov.loadOverlay(), { now: Date.now(), profile, short: true });
  const need = text.split('## Need your yes')[1] || '';
  assert.match(need, /Co70/); assert.match(need, /Co71/); assert.match(need, /Co73/); assert.doesNotMatch(need, /Co72/);
  assert.match(text, /Co72[^\n]*applying next/);
  assert.doesNotMatch(text, /Co70[^\n]*applying next/);
  // the work list waits for the person for those two
  const items = work.buildWorkList(store.loadState(), { rules: [], lessons: [] }, Date.now(), profile).items.filter((i) => i.reason === 'apply_ready');
  assert.deepEqual(items.map((i) => [i.key.split('/').pop(), i.waitsForPerson]).sort(), [['70', true], ['71', true], ['72', false], ['73', true]]);
  // the unattended gate refuses them and does not park them
  batch.openBatch({ mode: 'unattended', uploadPath: null });
  const un = runJobs(home, ['apply', 'next', '--unattended', '--all']);
  const reasons = Object.fromEntries(un.json.queue.map((q) => [q.key.split('/').pop(), q.reason]));
  assert.deepEqual([reasons['70'], reasons['71'], reasons['73']], ['possible_job', 'score_below_unattended_bar', 'pay_not_posted']);
  assert.deepEqual(un.json.handouts.map((h) => h.key.split('/').pop()), ['72']);
  assert.deepEqual([poss, low, nopay].map((j) => store.loadState().jobs[j.key].parked), [null, null, null], 'not parked');
  batch.closeBatch();
  // after the person's yes the same jobs go through the attended path
  store.updateState((s) => { delete s.jobs[good.key]; delete s.jobs[nopay.key]; for (const j of [poss, low]) s.approvals[j.key] = { sheetHash: s.jobs[j.key].sheet.hash, at: new Date().toISOString() }; });
  batch.openBatch({ mode: 'attended', uploadPath: null });
  const att = runJobs(home, ['apply', 'next']);
  assert.equal(att.json.handout.key, poss.key, 'the job with the person\'s yes is handed out by the attended path, not parked');
  assert.equal(store.loadState().jobs[low.key].parked, null);
  batch.closeBatch();
});

// ---- a job ranked before the marks existed ------------------------------------------------------------------------
test('a reviewed job with a score and no mark gets one more check, and the rank op is accepted for it at any status', () => {
  const old = (n, status) => job(n, { status, fit: 80, fitLine: 'old line', reviewedHash: `h${n}`, mark: undefined, contactTitles: undefined });
  const fresh = job(81, { status: 'reviewed', fit: 80, mark: 'fit' });
  reset(old(80, 'reviewed'), fresh, old(82, 'apply_ready'));
  const due = () => work.buildWorkList(store.loadState(), empty, NOW, {}).items.filter((i) => i.reason === 'review_due').map((i) => i.key.split('/').pop()).sort();
  assert.deepEqual(due(), ['80', '82'], 'the job that has a mark is not asked again');
  const k = Object.keys(store.loadState().jobs).find((x) => x.endsWith('/82'));
  const r = ops([{ op: 'rank', key: k, mark: 'fit', fit: 91, line: 'ok', contactTitles: ['Head of Design'] }]);
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual([store.loadState().jobs[k].status, store.loadState().jobs[k].mark, store.loadState().jobs[k].contactTitles], ['apply_ready', 'fit', ['Head of Design']]);
  assert.deepEqual(due(), ['80'], 'one rank closes it');
});

test('a job past review whose posting text changed is reviewed again, and an unchanged refresh asks nothing', () => {
  const base = job(95, { status: 'apply_ready', fit: 88, mark: 'fit', fitLine: 'ok', placeFit: 'yes', placeFitFor: ['Berlin'], desc: 'Build the editor. Long legal text.' });
  base.hash = base.reviewedHash = dedupe.contentHash(base);
  reset(base);
  const due = () => work.buildWorkList(store.loadState(), empty, NOW, {}).items.filter((i) => i.reason === 'review_due').map((i) => i.key);
  const refresh = (desc) => store.updateState((s) => { dedupe.mergeJobs(s, [{ ...s.jobs[base.key], url: base.key, desc }], new Date(NOW).toISOString()); });
  refresh(base.desc);
  assert.deepEqual(due(), [], 'the same text keeps the review and its place verdict');
  // a hiring post's pay range on the record, then a board sweep that reads no pay: the same posting, no new review
  store.updateState((s) => { s.jobs[base.key].salary = '$180,000 - $210,000'; s.jobs[base.key].hash = s.jobs[base.key].reviewedHash = dedupe.contentHash(s.jobs[base.key]); });
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...s.jobs[base.key], url: base.key, salary: null }], new Date(NOW).toISOString()); });
  assert.deepEqual([due(), store.loadState().jobs[base.key].salary], [[], '$180,000 - $210,000']);
  assert.equal(store.loadState().jobs[base.key].placeFit, 'yes');
  // a longer cut now keeps the pay line from the middle of the posting: the text the review read changed
  refresh('Build the editor. Pay: $180,000 - $210,000. Long legal text.');
  assert.equal(store.loadState().jobs[base.key].placeFit, undefined, 'the merge drops the old place verdict');
  assert.deepEqual(due(), [base.key], 'so the job is reviewed again, not left without a verdict');
  // a later read that brings back the old text (one posting read two ways) does not end the due review: the verdict is still gone
  refresh(base.desc);
  assert.deepEqual([due(), store.loadState().jobs[base.key].placeFit], [[base.key], undefined]);
  assert.equal(ops([{ op: 'rank', key: base.key, rev: store.loadState().jobs[base.key].hash, mark: 'fit', fit: 90, line: 'pay shown and above the floor', placeFit: 'yes', placeFitFor: ['Berlin'] }]).code, 0);
  assert.deepEqual(due(), [], 'one rank closes it');
  assert.deepEqual([store.loadState().jobs[base.key].status, store.loadState().jobs[base.key].placeFit], ['apply_ready', 'yes']);
});

test('pay that the board itself showed and then removed is gone; pay another read found stays when the board has none', async () => {
  const { normalizeLever } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  const raw = (salaryRange) => [{ id: 'p1', text: 'Backend Engineer', categories: { location: 'Berlin' }, descriptionPlain: 'Build the editor.', hostedUrl: 'https://jobs.lever.co/acme/p1', ...(salaryRange ? { salaryRange } : {}) }];
  const read = (salaryRange) => normalizeLever(raw(salaryRange), { token: 'acme', name: 'Acme', region: 'us' });
  reset();
  store.updateState((s) => { dedupe.mergeJobs(s, read({ min: 180000, max: 210000, currency: 'USD' }), new Date(NOW).toISOString()); });
  const key = Object.keys(store.loadState().jobs)[0];
  assert.equal(store.loadState().jobs[key].salary, '180000-210000 USD');
  assert.equal(ops([{ op: 'rank', key, mark: 'fit', fit: 92, line: 'ok', placeFit: 'yes', placeFitFor: ['Berlin'] }]).code, 0);
  store.updateState((s) => { dedupe.mergeJobs(s, read(null), new Date(NOW).toISOString()); });
  const j = store.loadState().jobs[key];
  assert.deepEqual([j.salary, j.placeFit, dedupe.reviewStale(j)], [null, undefined, true], 'the withdrawn range is gone and the job is reviewed again');
  assert.equal(j.payField, undefined, 'the read flag is not stored');
  // a job-board copy of the listing never brings back pay that the board's own field no longer shows
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...read(null)[0], payField: false, via: 'routed', salary: '$180,000 - $210,000' }], new Date(NOW).toISOString()); });
  assert.equal(store.loadState().jobs[key].salary, null);
  // pay from a hiring post (the company's own words) on a board job with no pay field value: a board read with no pay keeps it
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...read(null)[0], payField: false, via: 'hn', postReview: true, postSource: 'hn', fromPost: 'hn:1', salary: '$150,000 - $170,000' }], new Date(NOW).toISOString()); });
  store.updateState((s) => { dedupe.mergeJobs(s, read(null), new Date(NOW).toISOString()); });
  assert.equal(store.loadState().jobs[key].salary, '$150,000 - $170,000');
  // a job-board copy after it does not replace the hiring post's range, so the next board read cannot clear it
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...read(null)[0], payField: false, via: 'routed', salary: '$150,000 - $170,000' }], new Date(NOW).toISOString()); });
  store.updateState((s) => { dedupe.mergeJobs(s, read(null), new Date(NOW).toISOString()); });
  assert.deepEqual([store.loadState().jobs[key].salary, store.loadState().jobs[key].salaryFrom], ['$150,000 - $170,000', 'post']);
  // the company edits its HN post and takes the pay out: the same post read again (its board still shows none) clears the range
  store.updateState((s) => { const x = s.jobs[key]; x.reviewedHash = x.hash; delete x.reviewAgain; });
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...read(null)[0], via: 'hn', postReview: true, postSource: 'hn', fromPost: 'hn:1' }], new Date(NOW).toISOString()); });
  const edited = store.loadState().jobs[key];
  assert.deepEqual([edited.salary, edited.salaryPost, dedupe.reviewStale(edited)], [null, undefined, true]);
  // a range that the board itself shows is never replaced by an HN post's range (read where its board check failed)
  store.updateState((s) => { dedupe.mergeJobs(s, read({ min: 100000, max: 120000, currency: 'USD' }), new Date(NOW).toISOString()); });
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...read(null)[0], payField: false, via: 'hn', postReview: true, postSource: 'hn', fromPost: 'hn:2', salary: '$180,000 - $210,000' }], new Date(NOW).toISOString()); });
  assert.deepEqual([store.loadState().jobs[key].salary, store.loadState().jobs[key].salaryFrom], ['100000-120000 USD', 'board']);
  // pay saved before its source was recorded (no salaryFrom): the board's own read with no pay clears it, and the job is reviewed again
  store.updateState((s) => { const x = s.jobs[key]; x.salary = '180000-210000 USD'; delete x.salaryFrom; x.hash = x.reviewedHash = dedupe.contentHash(x); delete x.reviewAgain; });
  store.updateState((s) => { dedupe.mergeJobs(s, read(null), new Date(NOW).toISOString()); });
  const old = store.loadState().jobs[key];
  assert.deepEqual([old.salary, dedupe.reviewStale(old)], [null, true]);
  // the same job saved under a job site's link (a copy with pay), its employer posting confirmed on the board: the board read clears it
  const copyKey = 'https://www.example-jobs.test/view/7';
  store.updateState((s) => {
    const b = s.jobs[key];
    delete s.jobs[key];
    s.jobs[copyKey] = { ...b, key: copyKey, url: copyKey, salary: '$180,000 - $210,000', salaryFrom: 'other', employerPosting: { url: key, system: 'lever', token: 'acme', jobId: 'p1', source: 'careers_page', confidence: 'exact' } };
    s.jobs[copyKey].hash = s.jobs[copyKey].reviewedHash = dedupe.contentHash(s.jobs[copyKey]);
    delete s.jobs[copyKey].reviewAgain;
  });
  store.updateState((s) => { dedupe.mergeJobs(s, read(null), new Date(NOW).toISOString()); });
  const twin = store.loadState().jobs[copyKey];
  assert.deepEqual([store.loadState().jobs[key], twin.salary, dedupe.reviewStale(twin)], [undefined, null, true]);
  // a look-alike opening (same company, title and place, no employer posting or board job id) keeps its own pay
  store.updateState((s) => { const t = s.jobs[copyKey]; t.salary = '$90,000'; t.salaryFrom = 'other'; delete t.employerPosting; delete t.board; delete t.sourceId; t.hash = dedupe.contentHash(t); });
  store.updateState((s) => { dedupe.mergeJobs(s, read(null), new Date(NOW).toISOString()); });
  assert.equal(store.loadState().jobs[copyKey].salary, '$90,000');
});

test('an automatic round never hands out or holds a job whose posting changed after its review: it waits for the review, then goes', async () => {
  const apply = await import('../../skills/job-search/scripts/lib/apply.mjs');
  const batch = await import('../../skills/job-search/scripts/lib/batch.mjs');
  const ov = await import('../../skills/job-search/scripts/lib/overlay.mjs');
  const profile = { applyMode: 'auto_write', eeoText: 'Decline every voluntary demographic question (test placeholder).', referralList: { answeredAt: '2026-11-25T00:00:00.000Z', words: 'none' }, unattended: { roles: ['engineer'], places: ['Berlin'], minScore: 50, hosts: ['*'] } };
  runJobs(home, ['profile', 'set', JSON.stringify(profile)]);
  const j = job(96, { status: 'apply_ready', fit: 95, mark: 'fit', fitLine: 'ok', placeFit: 'yes', placeFitFor: ['Berlin'], openConfirmed: true, verifiedAt: new Date().toISOString(), sheet: { hash: 'sh96', passed: true, eeoMissing: false, fields: [] }, desc: 'Build the editor.' });
  j.reviewedHash = j.hash = dedupe.contentHash(j);
  reset(j);
  store.updateState((s) => { apply.recordConsent(s, profile, ov.loadOverlay(), Date.now(), 'skip'); s.consent.dryRun = { records: [{ key: 'd' }], confirmedAt: new Date().toISOString(), rulesHash: ov.rulesHash(profile, ov.loadOverlay()) }; });
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...s.jobs[j.key], url: j.key, desc: 'Build the editor. Pay: $180,000 - $210,000.' }], new Date().toISOString()); });
  batch.openBatch({ mode: 'unattended', uploadPath: null });
  const before = runJobs(home, ['apply', 'next', '--unattended']);
  assert.deepEqual([before.json.handout, before.json.queue.map((q) => q.reason)], [null, ['review_due']]);
  assert.equal(store.loadState().jobs[j.key].parked || null, null, 'no hold that would outlive the review');
  assert.equal(ops([{ op: 'rank', key: j.key, rev: runJobs(home, ['review', 'show', j.key]).json.jobs[0].rev, mark: 'fit', fit: 95, line: 'pay shown', placeFit: 'yes', placeFitFor: ['Berlin'] }]).code, 0);
  // nothing went out, so the round closed its batch; the next round opens a new one
  assert.equal(before.json.batchClosed, true);
  batch.openBatch({ mode: 'unattended', uploadPath: null });
  const after = runJobs(home, ['apply', 'next', '--unattended']);
  assert.equal(after.json.handout && after.json.handout.key, j.key, JSON.stringify(after.json));
  // the posting changes while the form is filled: the last check before the automatic submit refuses the job
  store.updateState((s) => { dedupe.mergeJobs(s, [{ ...s.jobs[j.key], url: j.key, desc: 'Build the editor. Pay: $120,000 - $140,000.' }], new Date().toISOString()); });
  const may = runJobs(home, ['may-submit', j.key, 'sh96']);
  assert.deepEqual([may.code, may.json.why], [4, 'review_due']);
  // the new review finds a doubt before the submit: the last check reads the new mark, as the handout would
  const rev = runJobs(home, ['review', 'show', j.key]).json.jobs[0].rev;
  assert.equal(ops([{ op: 'rank', key: j.key, rev, mark: 'possible', fit: 70, line: 'pay now under the floor', placeFit: 'yes', placeFitFor: ['Berlin'] }]).code, 0);
  assert.deepEqual(runJobs(home, ['may-submit', j.key, 'sh96']).json.why, 'possible_job');
  batch.closeBatch();
});

test('a rank counts for the text it read (its rev): a review of older text is dropped whole, and a newer review stays', () => {
  const base = job(97, { status: 'apply_ready', fit: 88, mark: 'fit', fitLine: 'ok', placeFit: 'yes', placeFitFor: ['Berlin'], desc: 'Build the editor.' });
  base.hash = base.reviewedHash = dedupe.contentHash(base);
  reset(base);
  const refresh = (desc) => store.updateState((s) => { dedupe.mergeJobs(s, [{ ...s.jobs[base.key], url: base.key, desc }], new Date(NOW).toISOString()); });
  const hand = (rev, fit, more = []) => ops([{ op: 'rank', key: base.key, ...(rev === undefined ? {} : { rev }), mark: 'fit', fit, line: 'ok', placeFit: 'yes', placeFitFor: ['Berlin'] }, ...more]);
  const layoff = [{ op: 'warn', key: base.key, warning: 'layoff in October', hold: true }];
  const shown = () => runJobs(home, ['review', 'show', base.key]).json.jobs[0].rev;
  const now = () => { const j = store.loadState().jobs[base.key]; return [j.fit, dedupe.reviewStale(j), (j.holdWarnings || []).length]; };
  refresh('Build the editor. Pay: $180,000.');
  const first = shown();
  refresh('Build the editor. Pay: $120,000.');
  const second = shown();
  assert.notEqual(first, second);
  // the first reviewer read the older text: nothing of its hand-in for this job lands (score, verdict, warning hold, titles, a
  // transition), also on a retry; another job of the same hand-in lands
  const other = job(98, { status: 'new', desc: 'Build the sync engine.' });
  other.hash = dedupe.contentHash(other);
  store.updateState((s) => { s.jobs[other.key] = other; });
  const late = hand(first, 83, [...layoff, { op: 'titles', key: base.key, contactTitles: ['Old Title'] }, { op: 'transition', key: base.key, to: 'skipped', reason: 'pay: old text' }, { op: 'rank', key: other.key, rev: other.hash, mark: 'fit', fit: 91, line: 'ok', placeFit: 'yes', placeFitFor: ['Berlin'] }, { op: 'transition', key: other.key, to: 'reviewed' }]);
  assert.deepEqual([late.code, late.json.superseded, late.json.applied], [0, [base.key], 2]);
  assert.deepEqual(now(), [88, true, 0], 'the job is still due, with no hold from the old review');
  assert.deepEqual([store.loadState().jobs[base.key].status, (store.loadState().jobs[base.key].contactTitles || []).includes('Old Title')], ['apply_ready', false]);
  assert.deepEqual([store.loadState().jobs[other.key].status, store.loadState().jobs[other.key].fit], ['reviewed', 91]);
  assert.deepEqual(hand(first, 83, layoff).json.superseded, [base.key]);
  // a due job takes no rank without its rev, and the contact lookup's titles leave the review due
  assert.match(hand(undefined, 90).json.error, /needs the rev that J review show gave/);
  assert.match(hand('', 90).json.error, /rank rev must be the rev that J review show gave/);
  assert.equal(ops([{ op: 'titles', key: base.key, contactTitles: ['Head of Design'] }]).code, 0);
  assert.deepEqual([now()[1], store.loadState().jobs[base.key].contactTitles], [true, ['Head of Design']]);
  // the second reviewer read the current text: its rank closes the review; the first one's hand-in, coming later, changes nothing
  assert.equal(hand(second, 96).json.superseded, undefined);
  assert.deepEqual(now(), [96, false, 0]);
  assert.deepEqual(hand(first, 83, layoff).json.superseded, [base.key]);
  assert.deepEqual(now(), [96, false, 0], 'the newer review stays');
});

test('a review_due job at apply_ready that no longer fits is marked possible with a rank op alone: it stays, asks for the yes, and unattended apply refuses it', async () => {
  const apply = await import('../../skills/job-search/scripts/lib/apply.mjs');
  const batch = await import('../../skills/job-search/scripts/lib/batch.mjs');
  const ov = await import('../../skills/job-search/scripts/lib/overlay.mjs');
  const profile = { applyMode: 'auto_write', eeoText: 'Decline every voluntary demographic question (test placeholder).', referralList: { answeredAt: '2026-11-25T00:00:00.000Z', words: 'none' }, unattended: { roles: ['engineer'], places: ['Berlin'], minScore: 50, hosts: ['*'] } };
  runJobs(home, ['profile', 'set', JSON.stringify(profile)]);
  const old = job(90, { status: 'apply_ready', fit: 88, fitLine: 'old line', mark: undefined, contactTitles: undefined, placeFit: 'yes', placeFitFor: ['Berlin'], openConfirmed: true, verifiedAt: new Date().toISOString(), sheet: { hash: 'sh90', passed: true, eeoMissing: false, fields: [] } });
  reset(old);
  store.updateState((s) => { apply.recordConsent(s, profile, ov.loadOverlay(), Date.now(), 'skip'); s.consent.dryRun = { records: [{ key: 'd' }], confirmedAt: new Date().toISOString(), rulesHash: ov.rulesHash(profile, ov.loadOverlay()) }; });
  const due = work.buildWorkList(store.loadState(), empty, Date.now(), profile).items.filter((i) => i.reason === 'review_due');
  assert.deepEqual(due.map((i) => i.key), [old.key]);
  assert.match(due[0].gate, /a rank op and any warn op it needs \(a warning with its hold\), never a transition/);
  // a transition to skipped is illegal at apply_ready, and the refusal names the job and what to send
  const bad = ops([{ op: 'transition', key: old.key, to: 'skipped', reason: 'level: x' }]);
  assert.equal(bad.code, 2);
  assert.match(bad.json.error, /illegal transition apply_ready -> skipped for .*jobs\/90: a job that is already reviewed or further gets a rank op and any warn op it needs/);
  // the rank op alone is accepted
  assert.equal(ops([{ op: 'rank', key: old.key, mark: 'possible', fit: 55, line: 'level is one step above the person', placeFit: 'yes', placeFitFor: ['Berlin'] }]).code, 0);
  const j = store.loadState().jobs[old.key];
  assert.deepEqual([j.status, j.mark, j.fitLine], ['apply_ready', 'possible', 'level is one step above the person']);
  assert.equal(work.buildWorkList(store.loadState(), empty, Date.now(), profile).items.some((i) => i.reason === 'review_due'), false);
  const text = report.renderReport(store.loadState(), ov.loadOverlay(), { now: Date.now(), profile, short: true });
  const need = text.split('## Need your yes')[1] || '';
  assert.match(need, /Co90/);
  assert.match(need, /level is one step above the person/, 'the report shows the doubt');
  batch.openBatch({ mode: 'unattended', uploadPath: null });
  const un = runJobs(home, ['apply', 'next', '--unattended']);
  assert.deepEqual(un.json.queue.map((q) => q.reason), ['possible_job']);
  assert.equal(un.json.handout, null);
  batch.closeBatch();
});
