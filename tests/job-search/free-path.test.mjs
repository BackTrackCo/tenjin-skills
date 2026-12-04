import test from 'node:test';
import assert from 'node:assert/strict';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const money = await import(`${S}money.mjs`);
const report = await import(`${S}report.mjs`);

const DAY = 86400000;
const START = new Date(2026, 11, 1, 9, 0, 0).getTime(); // 2026-12-01, local morning
const empty = { rules: [], lessons: [] };
const profile = { search: { role: 'backend engineer', place: 'Berlin' }, frequency: 'daily' };
const J = (...a) => runJobs(home, a);
const fit = (i, over = {}) => mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${i}`, status: 'reviewed', mark: 'fit', company: `Co${i}`, employerPosting: null, ...over });
// A person of the page's timeline: set up on day 0 with "Free for now", free sources find jobs that have no application page.
const person = () => {
  const s = store.emptyState();
  s.tenjin = { status: 'missing' };
  s.start = { moneyEligible: true };
  s.money = { answer: 'free', answeredAt: new Date(START).toISOString(), noDay: money.dayOf(START) };
  s.search.rounds = [{ at: new Date(START).toISOString() }];
  for (let i = 1; i <= 4; i++) s.jobs[fit(i).key] = fit(i);
  return s;
};

test('over 30 days: at most 2 asks, 7 days apart, none on the day of a no, two "Not now" end the asks', () => {
  const s = person();
  const asked = [];
  for (let d = 0; d <= 30; d++) {
    const now = START + d * DAY;
    const a = money.freePathAsk(s, profile, empty, now, 'employer_posting', { attended: true });
    if (a) { asked.push(d); s.money = money.recordAnswer(s, 'no', now, 'free_path'); }
  }
  assert.deepEqual(asked.length, 2, 'two asks and no more');
  assert.ok(asked[1] - asked[0] >= 7, 'at least 7 days apart');
  assert.ok(asked[0] >= 1, 'none on the day of the no at setup (day 0)');
  assert.equal(s.money.notNow, 2);
  assert.equal(money.freePathAsk(s, profile, empty, START + 60 * DAY, 'employer_posting', { attended: true }), null, 'two "Not now" end the asks');
});

test('no ask on the day of a no, and none in a woken turn', () => {
  const s = person();
  const day3 = START + 3 * DAY;
  assert.ok(money.freePathAsk(s, profile, empty, day3, 'employer_posting', { attended: true }));
  assert.equal(money.freePathAsk(s, profile, empty, day3, 'employer_posting', { attended: false }), null, 'only lines in woken turns');
  s.money = money.recordAnswer(s, 'no', day3, 'free_path');
  assert.equal(money.freePathAsk(s, profile, empty, day3 + 3600000, 'employer_posting', { attended: true }), null, 'the same day');
  assert.equal(money.freePathAsk(s, profile, empty, day3 + 3 * DAY, 'employer_posting', { attended: true }), null, 'under a week');
  assert.ok(money.freePathAsk(s, profile, empty, day3 + 7 * DAY, 'employer_posting', { attended: true }), 'a second ask stays');
});

test('an ask needs a moment with the person\'s own numbers, in fit jobs only; events and a LinkedIn link are hints only', () => {
  const s = person();
  const now = START + 2 * DAY;
  assert.ok(money.freePathAsk(s, profile, empty, now, 'employer_posting', { attended: true }));
  assert.equal(money.freePathAsk(s, profile, empty, now, 'contacts', { attended: true }), null, 'no job waits for a contact');
  assert.equal(money.freePathAsk(s, profile, empty, now, 'events', { attended: true }), null);
  assert.equal(money.freePathAsk(s, profile, empty, now, 'linkedin_resume', { attended: true }), null);
  // a pile of jobs that are not fit gives no moment
  const raw = person();
  raw.jobs = {};
  for (let i = 1; i <= 30; i++) raw.jobs[fit(i).key] = fit(i, { mark: i % 2 ? 'possible' : undefined, status: i % 2 ? 'reviewed' : 'new' });
  assert.equal(money.freePathAsk(raw, profile, empty, now, 'employer_posting', { attended: true }), null);
  // the free sources fell short of the person's number
  const short = person();
  short.jobs = {};
  // found in the previous round, at a fixed time (the window is the period before the ask, so it must not follow the wall clock)
  const found = { employerPosting: { url: 'https://x', confidence: 'exact' }, firstSeen: new Date(now - DAY).toISOString() };
  short.jobs[fit(1, found).key] = fit(1, found);
  const a = money.freePathAsk(short, profile, empty, now, 'daily_search', { attended: true });
  assert.equal(a.line.kind, 'shortfall');
  assert.match(a.line.text, /found 1 of the 50 fit jobs you set for a round|found 1 of the \d+ fit jobs/);
});

test('every ask line says how many jobs Tenjin would look up, from the person\'s own data', () => {
  const s = person();
  const a = money.freePathAsk(s, profile, empty, START + 2 * DAY, 'employer_posting', { attended: true });
  assert.match(a.line.text, /^4 of your 4 fit jobs have no application page of the employer yet\./);
  const q = money.freePathQuestion({ line: a.line, month: 'Tenjin would cost about $1.26 a month.', status: 'missing' });
  assert.deepEqual(q.questions[0].options.map((o) => o.label), ['Add Tenjin, $5 once (Recommended)', 'Not now', 'Don\'t ask again']);
});

test('the weekly and monthly report lines: one line, each at most once in its span, only counts that are known', () => {
  const s = person();
  const line = (now) => money.moneyLines(s, profile, empty, now);
  const w1 = line(START + 2 * DAY);
  assert.equal(w1.mark, 'weekly');
  assert.match(w1.lines[0], /^Tenjin's paid sources would add to the jobs waiting now: 4 of your 4 fit jobs have no application page/);
  money.markLines(s, w1.mark, START + 2 * DAY);
  assert.deepEqual(line(START + 5 * DAY).lines, [], 'once a week');
  const w2 = line(START + 10 * DAY);
  assert.equal(w2.mark, 'weekly');
  money.markLines(s, w2.mark, START + 10 * DAY);
  const m = line(START + 33 * DAY);
  assert.equal(m.mark, 'monthly');
  assert.match(m.lines[0], /^A month on, Tenjin's paid sources would add to the jobs waiting now: .* Tenjin would read these for about \$\d+\.\d\d a month \(an estimate\)\.$/);
  money.markLines(s, m.mark, START + 33 * DAY);
  assert.deepEqual(line(START + 34 * DAY).lines, []);
  // no known number: no weekly line at all
  const bare = store.emptyState();
  bare.tenjin = { status: 'missing' };
  assert.deepEqual(money.moneyLines(bare, profile, empty, START).lines, []);
});

test('"Don\'t ask again" ends the asks and the weekly line until the person says "add Tenjin"; the report prints the line and records it', () => {
  store.updateState((s) => { Object.assign(s, person()); });
  J('profile', 'set', JSON.stringify(profile));
  const first = J('report', '--all');
  assert.match(first.stdout, /Tenjin's paid sources would add to the jobs waiting now: 4 of your 4 fit jobs/);
  assert.match(store.loadState().money.weeklyAt, /^\d{4}-/);
  assert.doesNotMatch(J('report', '--all').stdout, /Tenjin's paid sources would add to the jobs waiting now/, 'shown once');
  store.updateState((s) => { s.money = { ...s.money, weeklyAt: null, monthlyAt: null }; });
  assert.equal(J('tenjin', 'ask-done', 'never').code, 0);
  assert.equal(store.loadState().money.dontAsk, true);
  assert.doesNotMatch(J('report', '--all').stdout, /Tenjin's paid sources would add to the jobs waiting now/);
  assert.equal(money.freePathAsk(store.loadState(), profile, empty, START + 20 * DAY, 'employer_posting', { attended: true }), null);
  assert.equal(J('money', 'add-tenjin').code, 0);
  assert.equal(store.loadState().money.dontAsk, false);
  assert.match(J('report', '--all').stdout, /Tenjin's paid sources would add to the jobs waiting now/);
});

test('the report with Tenjin not installed ends with no invented count', () => {
  const s = store.emptyState();
  s.tenjin = { status: 'missing' };
  const text = report.renderReport(s, empty, { now: START, moneyLines: money.moneyLines(s, profile, empty, START).lines });
  assert.doesNotMatch(text, /Tenjin's paid sources/);
});

// ---- the writing asks: the free path's rules, for better writing --------------------------------------------------------------------------
const opusWeek = (s, now) => { store.recordWriting(s, { writer: 'opus', answers: 6, applications: 3, intros: 1 }, now - DAY); store.recordWriting(s, { writer: 'opus', answers: 2, applications: 1, intros: 1 }, now - 2 * DAY); return s; };

test('over 30 days the writing asks keep the count, the gap, the day of a no and the woken-turn rule', () => {
  const s = person();
  const asks = { sources: [], writing: [] };
  for (let d = 0; d <= 30; d++) {
    const now = START + d * DAY;
    s.writing = { rounds: [] };
    opusWeek(s, now);
    const w = money.freePathAsk(s, profile, empty, now, 'writing', { attended: true });
    if (w) { asks.writing.push(d); s.money = money.recordAnswer(s, 'no', now, 'writing'); }
    assert.equal(money.freePathAsk(s, profile, empty, now, 'writing', { attended: false }), null, 'none in a woken turn');
  }
  assert.equal(asks.writing.length, 2, JSON.stringify(asks));
  assert.ok(asks.writing[1] - asks.writing[0] >= 7, 'at least 7 days apart');
  assert.ok(asks.writing[0] >= 1, 'none on the day of the no at setup');
  s.writing = { rounds: [] };
  opusWeek(s, START + 90 * DAY);
  assert.equal(money.freePathAsk(s, profile, empty, START + 90 * DAY, 'writing', { attended: true }), null, 'two "Not now" end the writing asks');
});

test('a writing ask says what Opus wrote this week and what the paid writer would cost; none without that, or for a person who has the feature', () => {
  const now = START + 3 * DAY;
  const bare = person();
  assert.equal(money.freePathAsk(bare, profile, empty, now, 'writing', { attended: true }), null, 'nothing written this week');
  store.recordWriting(bare, { writer: 'opus', answers: 1, applications: 1 }, now - 10 * DAY);
  assert.equal(money.freePathAsk(bare, profile, empty, now, 'writing', { attended: true }), null, 'a round older than a week does not count');
  const s = opusWeek(person(), now);
  const a = money.freePathAsk(s, profile, empty, now, 'writing', { attended: true });
  assert.ok(a, 'asked');
  assert.match(a.line.text, /^This week I wrote 8 answers and 2 intros for you on your Claude plan\. Better writing would cost about \$\d+\.\d\d for them, about \$\d+\.\d\d a month\.$/);
  const have = opusWeek(person(), now);
  have.money = { ...have.money, answer: 'pick', features: ['writing'] };
  assert.equal(money.freePathAsk(have, profile, empty, now, 'writing', { attended: true }), null);
  const never = opusWeek(person(), now);
  never.money = money.recordAnswer(never, 'never', now - 2 * DAY, 'free_path');
  assert.equal(money.freePathAsk(never, profile, empty, now, 'writing', { attended: true }), null);
  const noToday = opusWeek(person(), now);
  noToday.money = money.recordAnswer(noToday, 'no', now, 'free_path');
  assert.equal(money.freePathAsk(noToday, profile, empty, now, 'writing', { attended: true }), null);
});
