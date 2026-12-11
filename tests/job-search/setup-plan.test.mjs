import test from 'node:test';
import assert from 'node:assert/strict';
import { runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const ss = await import('../../skills/job-search/scripts/lib/searchstate.mjs');
const ap = await import('../../skills/job-search/scripts/lib/apply.mjs');
const q = await import('../../skills/job-search/scripts/lib/questions.mjs');
const prices = await import('../../skills/job-search/scripts/lib/prices.mjs');
const sched = await import('../../skills/job-search/scripts/lib/schedule.mjs');
const ov = await import('../../skills/job-search/scripts/lib/overlay.mjs');
const gmod = await import('../../skills/job-search/scripts/lib/graph.mjs');

const NOW = Date.parse('2026-12-02T10:30:00');
const H = 3600000;
const rule = (v) => ({ rules: [{ id: 'r', effect: 'period_max', value: v, words: 'w', date: '2026-12-01' }], lessons: [] });
const empty = { rules: [], lessons: [] };
const profile = { search: { role: 'backend engineer', place: 'Berlin' }, places: ['Berlin'] };
const J = (...a) => runJobs(home, a);

// ---- "As many as possible" ---------------------------------------------------------
test('--no-limit records period_max none, a skipped question records nothing, a number still wins', () => {
  assert.deepEqual(J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit').json.recorded.positions, 'no limit');
  assert.deepEqual(J('rules').json.map((r) => [r.effect, r.value]), [['period_max', 'none']]);
  assert.equal(J('rules').json[0].words, 'As many as possible: no number of positions');
  store.updateState((s) => { Object.assign(s, store.emptyState()); });
  const skip = J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--positions', 'skip').json.recorded.positions;
  assert.equal(skip, 'skip');
});

test('needOf: an explicit none gives sizeFrom all and no number; a skip keeps 20 and 5; a number wins', () => {
  const st = store.emptyState();
  const all = ss.needOf(st, profile, rule('none'), NOW);
  assert.equal(all.sizeFrom, 'all');
  assert.equal(all.number, null);
  assert.equal(all.need, Number.POSITIVE_INFINITY);
  assert.equal(ss.needOf(st, profile, empty, NOW).sizeFrom, 'recommended');
  assert.equal(ss.needOf(st, profile, empty, NOW).number, 20);
  assert.deepEqual(ss.needOf(st, profile, rule(20), NOW).sizeFrom, 'number');
  assert.equal(ap.periodLimit(rule('none')), null, 'applying has no cap');
  assert.equal(ss.needOf(st, profile, rule({ catchUp: null, perRound: 'none', at: new Date(NOW).toISOString() }), NOW).sizeFrom, 'all');
  assert.equal(ss.needOf(st, profile, rule({ catchUp: 50, perRound: 'none', at: new Date(NOW).toISOString() }), NOW).number, 50, 'the catch-up round keeps its number');
});

test('J search facts prints need null and the stop rule for all', () => {
  J('profile', 'set', JSON.stringify(profile));
  J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit');
  const n = J('search', 'facts').json.need;
  assert.equal(n.sizeFrom, 'all');
  assert.equal(n.need, null);
  assert.match(n.until, /nothing new/);
});

// ---- the cadence is an interval; the number counts for each round -----------------------------
test('intervals: names, words, limits and the stored form', () => {
  const p = sched.parseInterval;
  assert.equal(p('every 3 hours'), 'every_180m');
  assert.equal(p('3h'), 'every_180m');
  assert.equal(p('hourly'), 'every_60m');
  assert.equal(p('every 2 days'), 'every_2880m');
  assert.equal(p('twice a day'), 'twice_daily');
  assert.equal(p('every 24 hours'), 'daily');
  assert.equal(p('every week'), 'weekly');
  assert.equal(p('every 30 minutes'), null, 'under an hour');
  assert.equal(p('every 40 days'), null, 'over 30 days');
  assert.equal(p('sometimes'), null);
  assert.equal(sched.intervalWords('every_180m'), 'every 3 hours');
  assert.equal(sched.intervalWords('every_2880m'), 'every 2 days');
  assert.equal(sched.intervalMsOf('every_60m'), H);
  assert.equal(sched.intervalMsOf('every_59m'), null);
  assert.equal(sched.frequencyOf({ frequency: 'every_59m' }), 'daily', 'a bad stored value reads as daily');
  assert.deepEqual(sched.INTERVAL_MS, { daily: 24 * H, twice_daily: 12 * H, weekly: 168 * H }, 'the three old names keep their intervals');
});

test('a profile that holds an interval validates, and J frequency set and start record store it', () => {
  assert.equal(J('profile', 'set', JSON.stringify({ frequency: 'every_180m' })).code, 0);
  assert.equal(J('profile', 'set', JSON.stringify({ frequency: 'every_5m' })).code, 2);
  assert.equal(J('frequency', 'set', 'every', '2', 'days').json.frequency, 'every_2880m');
  assert.equal(J('frequency', 'set', 'daily').json.frequency, 'daily');
  const r = J('start', 'record', '--mode', 'attended', '--every', '3 hours', '--where', 'employer');
  assert.equal(r.json.recorded.frequency, 'every_180m');
  assert.equal(J('profile', 'get').json.frequency, 'every_180m');
  assert.equal(J('start', 'record', '--mode', 'attended', '--every', 'never').code, 2);
});

test('periods and due times follow the interval', () => {
  const at = (s) => new Date(s).getTime();
  assert.equal(sched.periodStart(at('2026-12-02T10:30:00'), 'every_180m'), at('2026-12-02T09:00:00'));
  assert.equal(sched.periodStart(at('2026-12-02T10:30:00'), 'every_60m'), at('2026-12-02T10:00:00'));
  assert.equal(sched.periodStart(at('2026-12-02T10:30:00'), 'every_2880m') % (24 * H) >= 0, true);
  const s2 = sched.periodStart(at('2026-12-02T10:30:00'), 'every_2880m');
  assert.equal(new Date(s2).getHours(), 0, 'a window of whole days starts at local midnight');
  assert.equal(sched.periodStart(at('2026-12-02T10:30:00'), 'daily'), at('2026-12-02T00:00:00'));
  const due = (frequency, hoursAgo) => sched.searchIsDue({ lastAt: NOW - hoursAgo * H, now: NOW, frequency, hour: 0 });
  assert.equal(due('every_60m', 0.5), false);
  assert.equal(due('every_60m', 0.9), true, 'a sixth of the hour before it ends');
  assert.equal(due('every_180m', 2), false);
  assert.equal(due('every_180m', 2.6), true);
  assert.equal(due('daily', 10), false);
  assert.equal(due('weekly', 24 * 6.9), true);
});

test('the number counts for each round, with an hourly, a daily and a weekly interval', () => {
  const at = new Date(NOW - 3 * 24 * H).toISOString();
  const lim = (v, frequency, when = NOW) => ap.periodLimit(rule(v), { profile: { frequency }, now: when });
  for (const f of ['every_60m', 'daily', 'weekly']) {
    assert.equal(lim({ catchUp: 50, perRound: 10, at }, f), 10, `${f}: 10 each round`);
    assert.equal(lim(10, f), 10);
    assert.equal(ss.needOf(store.emptyState(), { ...profile, frequency: f }, rule(10), NOW).number, 10);
  }
  // the first round takes the catch-up: the person's rule was recorded in this period
  assert.equal(lim({ catchUp: 50, perRound: 10, at: new Date(NOW).toISOString() }, 'every_60m'), 50);
  // an older rule saved with perDay reads as the number for each round
  assert.equal(lim({ catchUp: null, perDay: 7, at }, 'weekly'), 7);
  assert.throws(() => ov.addRule({ effect: 'period_max', value: { catchUp: null, perRound: 'many' }, words: 'x' }));
});

test('the positions question and the saved plan say "each round", never "a day"', () => {
  const pq = q.startQuestions().questions[2];
  assert.match(pq.question, /each round/);
  assert.doesNotMatch(JSON.stringify(pq), /\d+ daily|a day|per day/);
  const plan = q.savedPlanFacts(profile, empty);
  assert.match(JSON.stringify(plan), /up to 5 in each round/);
  assert.doesNotMatch(JSON.stringify(plan), /a day\b/);
});

// ---- the month estimate -------------------------------------------------------------------
test('monthlyEstimate follows the prices in graph.json, the interval and the number for each round', () => {
  const g = prices.monthlyEstimate({ frequency: 'daily' }, empty, NOW);
  assert.equal(g.estimate, true);
  assert.equal(g.rounds, 30);
  assert.equal(g.checkedAt, '2026-12-02');
  const cents = g.parts.searches + g.parts.applicationPages + g.parts.contacts + g.parts.events;
  assert.ok(Math.abs(cents - g.cents) < 0.2, 'the parts add up');
  // a dearer price raises the month by the same factor on that part
  const graph = gmod.graph(); // the same cached object that the library reads
  const before = prices.monthlyEstimate({ frequency: 'daily' }, empty, NOW).parts.applicationPages;
  graph.prices.needs.careers_page.estimateCents *= 2;
  const after = prices.monthlyEstimate({ frequency: 'daily' }, empty, NOW).parts.applicationPages;
  graph.prices.needs.careers_page.estimateCents /= 2;
  assert.ok(Math.abs(after - 2 * before) < 0.2);
  // more rounds cost more; a bigger number for each round costs more; as many as possible is the most
  const hourly = prices.monthlyEstimate({ frequency: 'every_60m' }, empty, NOW);
  const weekly = prices.monthlyEstimate({ frequency: 'weekly' }, empty, NOW);
  assert.equal(hourly.rounds, 720);
  assert.equal(weekly.rounds, 4);
  assert.ok(hourly.cents > g.cents && g.cents > weekly.cents, 'more rounds in the month cost more');
  assert.ok(prices.monthlyEstimate({ frequency: 'daily' }, rule(30), NOW).cents > prices.monthlyEstimate({ frequency: 'daily' }, rule(5), NOW).cents);
  assert.ok(prices.monthlyEstimate({ frequency: 'daily' }, rule('none'), NOW).cents > g.cents);
  // contacts for every fit job and events add to the month
  const withContacts = prices.monthlyEstimate({ frequency: 'daily', events: true }, { rules: [{ effect: 'contact_count', value: 'all' }] }, NOW);
  assert.ok(withContacts.parts.contacts > g.parts.contacts && withContacts.parts.events > 0);
  assert.match(prices.monthText(g), /^about \$\d+\.\d\d a month with Tenjin$/);
});

// ---- J ask plan -----------------------------------------------------------------------------
test('J ask plan prints what the skill can do as a plain message, a map of the levels and the record; --part still asks one part', () => {
  for (const x of ov.loadOverlay().rules) J('rules', 'remove', x.id); // a rule kept from an earlier test would be the person's own
  J('profile', 'set', JSON.stringify(profile));
  const r = J('ask', 'plan');
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json.questions, undefined, 'not a question-tool payload');
  assert.match(r.json.message, /What would you like\?/);
  assert.deepEqual(Object.values(r.json.modes).map((m) => m.split(':')[0]), ['open_only', 'fill_only', 'attended', 'auto', 'attended'], 'a yes to the first-round suggestion alone is attended');
  assert.match(r.json.record, /--catch-up 20 --per-round 5/);
  for (const part of ['mode', 'frequency', 'positions', 'where']) {
    const p = J('ask', 'plan', '--part', part);
    assert.equal(p.json.questions.length, 1);
    assert.deepEqual(q.validateAsk(p.json), []);
  }
  assert.equal(J('ask', 'plan', '--part', 'nonsense').code, 2);
});

test('busiestDay and the daily budget: a small daily plan, "As many as possible" and an hourly interval, in whole dollars of at least 1', () => {
  const daily = prices.busiestDay({ frequency: 'daily' }, empty, NOW);
  const month = prices.monthlyEstimate({ frequency: 'daily' }, empty, NOW);
  assert.equal(daily.rounds, 1);
  assert.ok(daily.cents > 0 && daily.cents <= month.cents, 'one day is part of the month');
  const budget = prices.dailyBudgetUsd({ frequency: 'daily' }, empty, NOW);
  assert.ok(Number.isInteger(budget) && budget >= 1);
  assert.equal(budget, Math.max(1, Math.ceil((2 * daily.cents) / 100)));
  const all = prices.busiestDay({ frequency: 'daily' }, rule('none'), NOW);
  assert.ok(all.cents >= daily.cents, 'as many as possible is never a smaller day');
  assert.ok(prices.dailyBudgetUsd({ frequency: 'daily' }, rule('none'), NOW) >= budget);
  const hourly = prices.busiestDay({ frequency: 'every_60m' }, empty, NOW);
  assert.equal(hourly.rounds, 24);
  assert.ok(hourly.cents > daily.cents);
  const hb = prices.dailyBudgetUsd({ frequency: 'every_60m' }, empty, NOW);
  assert.ok(Number.isInteger(hb) && hb >= budget);
  assert.equal(prices.dailyBudgetUsd({ frequency: 'weekly' }, { rules: [{ id: 'r', effect: 'period_max', value: 1, words: 'w', date: '2026-12-01' }] }, NOW), 1, 'at least one dollar');
});

// ---- review round: each blocking finding ------------------------------------------------------------------------------------------
const mj = (await import('./helpers/env.mjs')).mkJob;
const work = await import('../../skills/job-search/scripts/lib/work.mjs');
const hnlib = await import('../../skills/job-search/scripts/lib/hn.mjs');
const yclib = await import('../../skills/job-search/scripts/lib/yc.mjs');
const upl = await import('../../skills/job-search/scripts/lib/uploads.mjs');
const imp = await import('../../skills/job-search/scripts/lib/import.mjs');
const fsx = await import('node:fs');
const osx = await import('node:os');
const pathx = await import('node:path');

test('an imported applied job is skipped on every path: no open page and no preparation for it, in any apply mode', () => {
  const s = store.emptyState();
  const j = mj({ key: 'https://boards.greenhouse.io/acme/jobs/77', status: 'reviewed', mark: 'fit', company: 'Acme', title: 'Software Engineer', sheet: { hash: 'h', passed: true, fields: [] } });
  const other = mj({ key: 'https://boards.greenhouse.io/other/jobs/78', status: 'reviewed', mark: 'fit', company: 'Other', title: 'Software Engineer' });
  s.jobs[j.key] = j; s.jobs[other.key] = other;
  assert.equal(work.buildWorkList(s, empty, NOW, { applyMode: 'open_only', search: { role: 'engineer' } }).items.some((i) => i.key === j.key), true, 'control: before the import the job has its page to open');
  imp.importApplied(s, [{ company: 'Acme', title: 'Software Engineer', url: 'https://other-board.test/acme/77' }], { now: Date.now() });
  assert.equal(imp.appliedBefore(s, j), true);
  for (const applyMode of ['attended', 'open_only', 'fill_only']) {
    const list = work.buildWorkList(s, empty, NOW, { applyMode, search: { role: 'engineer' } }).items;
    assert.equal(list.some((i) => i.key === j.key), false, `${applyMode}: the imported job has no work item`);
  }
});

test('Hacker News and YC are due once a round, not on every tick, at an interval of 3 hours', () => {
  const prof = { search: { role: 'software engineer', ycRole: 'software-engineer' }, frequency: 'every_180m' };
  const last = new Date(NOW - 60000).toISOString();
  assert.equal(hnlib.hnDue({ hn: { lastAt: last } }, prof, NOW), false, 'a minute after a read');
  assert.equal(yclib.ycDue({ yc: { lastAt: last } }, prof, NOW), false);
  assert.equal(sched.sourceDue(NOW - 60000, NOW, 'every_180m'), false);
  assert.equal(sched.sourceDue(NOW - 2.6 * H, NOW, 'every_180m'), true, 'a sixth of the interval before it ends (30 minutes)');
  assert.equal(sched.sourceDue(NOW - 20 * H, NOW, 'daily'), true, 'daily: 4 hours before the end');
  assert.equal(sched.sourceDue(NOW - 19 * H, NOW, 'daily'), false);
});

test('two jobs with the same resume name stage in their own folders and never share a path', () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'stage-'));
  const a = pathx.join(dir, 'a'); const b = pathx.join(dir, 'b');
  fsx.mkdirSync(a); fsx.mkdirSync(b);
  fsx.writeFileSync(pathx.join(a, 'Ada Lovelace Resume.pdf'), 'for job one');
  fsx.writeFileSync(pathx.join(b, 'Ada Lovelace Resume.pdf'), 'for job two');
  const one = upl.stageUpload(pathx.join(a, 'Ada Lovelace Resume.pdf'), { folder: dir, jobKey: 'https://x.test/1' });
  const two = upl.stageUpload(pathx.join(b, 'Ada Lovelace Resume.pdf'), { folder: dir, jobKey: 'https://x.test/2' });
  assert.notEqual(one.path, two.path);
  assert.equal(pathx.basename(one.path), 'Ada Lovelace Resume.pdf', 'the employer sees the same file name');
  assert.equal(fsx.readFileSync(one.path, 'utf8'), 'for job one');
  assert.equal(fsx.readFileSync(two.path, 'utf8'), 'for job two');
  upl.removeJobStage('https://x.test/1', { folder: dir });
  assert.equal(fsx.existsSync(one.path), false);
  assert.equal(fsx.readFileSync(two.path, 'utf8'), 'for job two', 'the other job keeps its copy');
});

test('J ask plan keeps a positions rule from the setup: its record sets no number, and running it leaves the rule as it was', () => {
  for (const x of ov.loadOverlay().rules) J('rules', 'remove', x.id);
  ov.addRule({ effect: 'period_max', value: { catchUp: 20, perRound: 4 }, words: 'from my old loop' }); // as the import writes it
  assert.equal(ov.loadOverlay().rules.find((x) => x.effect === 'period_max').value.perRound, 4, 'control: the imported rule is there');
  const { record } = J('ask', 'plan').json;
  assert.doesNotMatch(record, /--catch-up|--per-round/);
  const cmd = record.replace(/^J /, '').replace(/ \[[^\]]*\]/g, '').replace('<mode>', 'attended').replace(/"<their words>"/, 'fine').split(' ');
  const r = J(...cmd);
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(ov.loadOverlay().rules.filter((x) => x.effect === 'period_max').map((x) => x.value.perRound), [4], 'the imported rule is still the only one');
});

test('round windows are as long as the stated interval: three times a week is 56 hours, every 10 hours is 10', () => {
  const ms56 = 56 * H;
  const a = sched.periodStart(NOW, 'every_3360m');
  const b = sched.periodStart(a + ms56 + 1000, 'every_3360m');
  assert.equal(b - a, ms56);
  const t = sched.periodStart(NOW, 'every_600m');
  assert.equal(sched.periodStart(t + 10 * H + 1000, 'every_600m') - t, 10 * H);
  assert.ok(NOW - t < 10 * H && NOW >= t);
  assert.equal(sched.periodStart(NOW, 'every_180m') % (3 * H) === sched.periodStart(NOW, 'every_180m') % (3 * H), true);
});

test('the month model counts the measured 9 paid searches for a round of 10', () => {
  const g = gmod.graph();
  assert.equal(g.prices.month.paidSearches.minPerRound, 9);
  assert.match(g.prices.month.paidSearches.basis, /9 for a need of 10/);
});

test('with Chrome off, J ask plan says that filling and sending need it; with Chrome on it says nothing of Chrome', () => {
  assert.match(q.planQuestion({ overlay: empty, chromeOff: true }).message, /Claude in Chrome is off/);
  assert.doesNotMatch(q.planQuestion({ overlay: empty }).message, /Chrome/);
});

test('busiestDay and monthlyEstimate share one model of the first round: the same first-round size, a day is never more than the month', () => {
  for (const [o, f] of [[empty, 'daily'], [rule('none'), 'daily'], [rule(5), 'every_60m'], [rule('none'), 'every_60m']]) {
    const day = prices.busiestDay({ frequency: f }, o, NOW);
    const m = prices.monthlyEstimate({ frequency: f }, o, NOW);
    assert.ok(day.jobs <= m.jobs && day.cents <= m.cents, `${f}: a day is part of the month`);
  }
  // one round per day and one per month: both cost exactly the first round, whatever the plan
  for (const o of [empty, rule('none')]) {
    const day = prices.busiestDay({ frequency: 'daily' }, o, NOW);
    const oneRound = prices.monthlyEstimate({ frequency: 'every_43200m' }, o, NOW);
    assert.equal(oneRound.rounds, 1);
    assert.equal(day.cents, oneRound.cents, 'the first "As many as possible" round is modelled once');
    assert.equal(day.jobs, oneRound.jobs);
  }
});

test('a legacy positions rule with perDay shows its number in the plan, not "undefined"', () => {
  const overlay = { rules: [{ id: 'p', effect: 'period_max', value: { catchUp: 50, perDay: 7 }, words: 'old', date: '2026-11-01' }], lessons: [] };
  const lines = q.savedPlanFacts({ search: { role: 'engineer', place: 'Berlin' } }, overlay).join('\n');
  assert.match(lines, /50 jobs now, then up to 7 in each round/);
  assert.doesNotMatch(lines, /undefined/);
});

test('the saved plan shows the name that setup saved from the resume, and no name line before it', () => {
  const withName = { ...profile, facts: { first_name: 'Ada', last_name: 'Lovelace' } };
  assert.equal(q.savedPlanFacts(withName)[0], 'Name: Ada Lovelace');
  assert.doesNotMatch(q.savedPlanFacts(profile).join('\n'), /Name:/);
});

// ---- the saved plan is shown at the start, as information ------------------------------------------------------------
test('start status with a saved plan prints the plan lines from what was saved, and a next that asks no question', () => {
  J('profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Berlin' }, places: ['Berlin'], resumeText: 'x' }));
  assert.equal(J('start', 'record', '--mode', 'fill_only', '--frequency', 'weekly', '--catch-up', '40', '--per-round', '10', '--where', 'site').code, 0);
  const r = J('start', 'status').json;
  assert.deepEqual(r.missing, []);
  assert.equal(r.steps, undefined, 'no setup task list once setup is done');
  assert.ok(r.plan.includes('Applying: I fill each form; you press submit'), 'the saved mode, not the default');
  assert.ok(r.plan.some((l) => /^Searching: .*week/.test(l)), 'the saved frequency, not the default');
  assert.ok(r.plan.some((l) => /^New jobs: 40 jobs now, then up to 10 in each round/.test(l)), 'the saved number');
  assert.ok(r.plan.some((l) => /^Where: on the job site/.test(l)));
  assert.match(r.next, /state those lines to the person as information/);
  assert.match(r.next, /Ask no question about it, wait for no answer/);
  assert.ok(!/J ask plan\b(?! --part)/.test(r.next), 'no plan question is started');
  const woken = J('start', 'status', '--unattended').json;
  assert.match(woken.next, /put those lines in the report you write, not in a message/);
});

test('start status with no saved plan prints no plan lines', () => {
  store.updateState((s) => { s.start = {}; });
  J('profile', 'set', JSON.stringify({ applyMode: null, frequency: null }));
  const r = J('start', 'status').json;
  assert.ok(r.missing.includes('start_questions'));
  assert.equal(r.plan, undefined);
  assert.equal(r.steps.length, 4, 'the setup task list while setup is not finished');
});

test('J start record says the plan back in one line, built from the frequency, the mode and where to apply', () => {
  const say = (...a) => J('start', 'record', ...a).json.say;
  assert.match(say('--mode', 'attended', '--every', '3 hours', '--where', 'site'), /^I'll check for new jobs every 3 hours \([^)]*\) and give you the answers to apply on the job site\./);
  assert.match(say('--mode', 'attended', '--frequency', 'daily', '--catch-up', '30', '--per-round', '7'), /every day \(30 jobs now, then up to 7 in each round\) and apply/, 'the count the person chose');
  assert.match(say('--mode', 'fill_only', '--frequency', 'daily', '--where', 'employer'), /every day \([^)]*\) and fill the forms on each company's own site\./);
  assert.match(say('--mode', 'auto_no_new', '--frequency', 'weekly', '--where', 'ask'), /once a week \([^)]*\) and ask you where to apply/);
  assert.doesNotMatch(say('--mode', 'open_only', '--frequency', 'weekly', '--where', 'site'), / and /, 'finding only: nothing about applying');
});
