import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const work = await import(`${S}work.mjs`);
const report = await import(`${S}report.mjs`);
const empty = { rules: [], lessons: [] };
const NOW = Date.now();
const dir = () => path.join(process.env.TENJIN_SKILLS_DIR, 'job-search');
const J = (...a) => runJobs(home, a);
const reset = (tenjin, jobs = [], extra = {}) => {
  fs.rmSync(path.join(dir(), 'rules.json'), { force: true });
  fs.rmSync(path.join(dir(), 'profile.json'), { force: true });
  store.updateState((s) => { Object.assign(s, store.emptyState(), { tenjin }, extra); for (const j of jobs) s.jobs[j.key] = j; });
  J('profile', 'set', JSON.stringify({ search: { role: 'software engineer', place: 'Berlin' } }));
};
const noPosting = (i) => mkJob({ key: `https://www.example-jobs.test/view/${i}`, status: 'reviewed', employerPosting: null, openConfirmed: false, unresolved: 'no_board', company: `Co${i}`, employerWebsite: `co${i}.test`, v: 1 });

const eligible = { start: { moneyEligible: true } };
const fitNoPosting = (i) => ({ ...noPosting(i), mark: 'fit' });

test('askDue: the setup choice is due for anyone with no choice yet, Tenjin ready or not, attended and unanswered', () => {
  const st = (tenjin, extra = {}) => ({ ...store.emptyState(), ...eligible, tenjin, ...extra });
  assert.equal(work.askDue(st({ status: 'missing' })), true);
  assert.equal(work.askDue(st({ status: 'outdated' })), true);
  assert.equal(work.askDue(st({ status: 'unfunded' })), true);
  assert.equal(work.askDue(st({ status: 'ready' })), true, 'a ready Tenjin is asked the same question');
  assert.equal(work.askDue(st({ status: 'missing' }), { unattended: true }), false, 'nobody there: no ask');
  assert.equal(work.askDue(st({ status: 'missing' }, { money: { answer: 'free' } })), false, 'answered');
  assert.equal(work.askDue({ ...store.emptyState(), tenjin: { status: 'missing' } }), true, 'an older state with no pick is asked at the next attended turn');
  const a = work.askFirst(st({ status: 'missing' }), 'daily_search');
  assert.deepEqual([a.ask, a.kind, a.moment], ['money', 'setup', 'daily_search']);
  const ra = work.askFirst(st({ status: 'ready' }), 'daily_search');
  assert.deepEqual([ra.ask, ra.kind], ['money', 'setup']);
  assert.equal(work.askFirst(st({ status: 'ready' }, { money: { answer: 'pick', features: ['sources'] } }), 'daily_search'), null, 'after a pick the question is not asked again');
});

test('J search plan prints the paid extras question in place of the free queries until it is answered', () => {
  reset({ status: 'missing' }, [], eligible);
  const a = J('search', 'plan').json;
  assert.deepEqual([a.ask, a.kind, a.moment], ['money', 'setup', 'daily_search']);
  assert.equal(a.queries, undefined, 'no free query is handed out before the choice');
  assert.match(a.hint.line, /^With Tenjin, each search can also cover job postings from LinkedIn, Indeed and other job boards/);
  assert.equal(J('search', 'plan').json.ask, 'money', 'still due until answered');
  J('money', 'pick', 'none');
  assert.equal(J('search', 'plan').json.queries.length, 5, 'Free for now: the free search runs');
  reset({ status: 'ready' }, [], { money: { answer: 'pick', features: ['sources'] } });
  const readyPlan = J('search', 'plan').json;
  assert.equal(readyPlan.queries.length, 5);
  assert.equal(readyPlan.tenjinReady, true);
  assert.match(readyPlan.note, /J search facts/);

  J('resume', 'set', '--text', 'Software Engineer in Berlin');
  const stMid = J('start', 'status').json;
  assert.equal(stMid.loop.running, false);
  assert.equal(stMid.loop.state, 'setup_incomplete');
  assert.match(stMid.next, /Do not stop mid-setup/);

  const rec = J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer').json;
  assert.equal(rec.loop.running, false);
  assert.equal(rec.loop.state, 'stopped');
  assert.match(rec.next, /Do not stop after recording start choices/);
  assert.doesNotMatch(rec.next, /Loop status/, 'the person gets no word on the loop');

  const stReady = J('start', 'status').json;
  assert.equal(stReady.tenjin, 'ready');
  assert.match(stReady.next, /plan the search round \(J search facts\)/);
  assert.match(stReady.next, /do not offer a free-only search first/);
  // the loop line is in the full report only
  const rep = (short) => report.renderReport(store.loadState(), empty, { now: NOW, profile: { applyMode: 'attended' }, short });
  assert.match(rep(false), /Loop: not running \(no background watcher active/);
  assert.doesNotMatch(rep(true), /Loop/);
  store.updateState((s) => { s.lease = { holder: 't', pid: process.pid, heartbeat: new Date(NOW).toISOString(), alive: new Date(NOW).toISOString() }; });
  assert.match(rep(false), /Loop: running in the background \(J watch\)\./);
  assert.doesNotMatch(rep(true), /Loop/);
  store.updateState((s) => { s.lease = null; s.tenjin.status = 'unfunded'; });
  const stUnfunded = J('start', 'status').json;
  assert.equal(stUnfunded.tenjin, 'unfunded');
  assert.match(stUnfunded.next, /ask the paid extras question once/);
});

test('unattended: no ask that waits, the free path runs', () => {
  reset({ status: 'missing' }, [], eligible);
  assert.equal(J('search', 'plan', '--unattended').json.queries.length, 5);
});

test('a yes holds the round as tenjin_setup until Tenjin is ready; the next period runs the free path with no new ask', () => {
  reset({ status: 'missing' }, [noPosting(1)], eligible);
  const before = work.buildWorkList(store.loadState(), empty, NOW, { search: { role: 'se' } }).items.map((i) => i.reason).sort();
  assert.deepEqual(before, ['employer_page', 'search_due']);
  assert.equal(J('money', 'pick', 'sources').code, 0);
  const s = store.loadState();
  assert.ok(s.held.some((h) => h.reason === 'tenjin_setup'));
  assert.deepEqual(work.buildWorkList(s, empty, NOW, { search: { role: 'se' } }).items, [], 'held: neither the search round nor the careers read runs');
  assert.match(report.renderReport(s, empty, { now: NOW }), /## Waiting for Tenjin/);
  assert.equal(work.askDue(s), false, 'a yes is an answer');
  store.updateState((x) => { x.tenjin.status = 'ready'; });
  assert.ok(work.buildWorkList(store.loadState(), empty, NOW, { search: { role: 'se' } }).items.some((i) => i.reason === 'search_due'));
  store.updateState((x) => { x.tenjin.status = 'missing'; });
  const next = work.buildWorkList(store.loadState(), empty, NOW + 2 * 86400000, { search: { role: 'se' } });
  assert.ok(next.items.some((i) => i.reason === 'search_due'));
  assert.equal(work.askDue(store.loadState()), false);
});

test('J work asks on the free path only at a moment with the person\'s own numbers, and the ask says how many jobs', () => {
  const j = fitNoPosting(2);
  // setup answered on an earlier day: a free-path ask may come
  reset({ status: 'missing' }, [j], { ...eligible, contactsRequested: [j.key], money: { answer: 'free', noDay: '2026-01-01' } });
  const w = J('work').json;
  const page = w.items.find((i) => i.reason === 'employer_page');
  assert.deepEqual([page.ask.ask, page.ask.moment], ['money', 'employer_posting']);
  assert.ok(page.gate, 'the free lookup keeps its task text beside a free-path ask');
  assert.deepEqual([page.ask.kind, typeof page.ask.question, page.ask.install.needsInstall], ['free_path', 'object', true], 'the item carries the ask itself, with its install');
  const c = w.items.find((i) => i.reason === 'contacts_requested');
  assert.ok(c.gate && !c.ask, 'the free ways come first, with their task text');
  const a = work.askFirst(store.loadState(), 'employer_posting');
  assert.match(a.question.questions[0].question, /^1 of your 1 fit job has no application page of the employer yet\. Tenjin would look up its page for about 0\.6¢\./);
  assert.deepEqual(a.question.questions[0].options.map((x) => x.label), ['Add Tenjin, $5 once (Recommended)', 'Not now', 'Don\'t ask again']);
  J('tenjin', 'ask-done', 'no');
  const after = J('work').json.items.find((i) => i.reason === 'employer_page');
  assert.ok(after.gate && !after.ask, 'no second ask on the day of the no');
  // unattended: the free path runs
  reset({ status: 'missing' }, [fitNoPosting(3)], { ...eligible, money: { answer: 'free', noDay: '2026-01-01' } });
  const un = J('work', '--unattended').json.items.find((i) => i.reason === 'employer_page');
  assert.ok(un.gate && !un.ask);
});

test('Tenjin outdated: the paid extras question names the update', () => {
  reset({ status: 'outdated', version: '0.1.0-alpha.20' }, [], eligible);
  const a = J('search', 'plan').json;
  assert.equal(a.ask, 'money');
  assert.equal(a.hint.line, 'Your Tenjin (0.1.0-alpha.20) is out of date. Update it to turn these on again.');
  const q = J('ask', 'money').json;
  assert.match(q.questions[0].question, /^Your Tenjin \(0\.1\.0-alpha\.20\) is out of date, so I update it first\./);
  const l = work.askFirst(store.loadState(), 'linkedin_resume');
  assert.equal(l.hint, null, 'the update line shows once: it was printed above');
});

test('SKILL.md sends money and LinkedIn install offers to setup', () => {
  const skill = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'SKILL.md'), 'utf8');
  assert.ok(skill.includes('For `ask: money` or a LinkedIn resume install offer, follow setup.md.'));
});

// ---- the ask lists everything, with each price ---------------------------------------------------
const graph = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'graph.json'), 'utf8'));
const FIXTURE_FOR = { board_search: ['exa-search', 'step2'], job_postings: ['job-postings', 'step2'], event_posts_x: ['x-posts', 'step2'], careers_page: ['careers-page', 'step2'], people_search: ['people-search', 'step2'], company_lookup: ['company-lookup', 'step2'], linkedin_profile: ['linkedin-profile', 'step2'] };

test('each price estimate equals its fixture\'s recorded cost, plus 15% for a routed query only, rounded up to a tenth of a cent', () => {
  assert.equal(graph.prices.checkedAt, '2026-12-01');
  assert.equal(graph.prices.routingFeeShare, 0.15);
  for (const [need, [name, key]] of Object.entries(FIXTURE_FOR)) {
    const fx = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'router', `${name}.json`), 'utf8'));
    const cost = fx[key].envelope.cost[0];
    const usd = Number(/([\d.]+) USD/.exec(cost)[1]);
    const entry = graph.prices.needs[need];
    assert.equal(entry.providerUsd, usd, `${need}: the recorded provider price`);
    const fee = entry.via === 'tool_id' ? 1 : 1.15;
    assert.equal(entry.estimateCents, Math.ceil(usd * 100 * fee * 10 - 1e-9) / 10, `${need}: ${entry.via}, rounded up`);
  }
});

test('a call by catalog tool id carries no routing fee: the board search, the job listing search, the X and LinkedIn post searches, the company lookup and the event post reads are the only ones', () => {
  const toolId = Object.entries(graph.prices.needs).filter(([, v]) => v.via === 'tool_id').map(([k]) => k).sort();
  assert.deepEqual(toolId, ['board_search', 'company_lookup', 'event_posts_linkedin', 'event_posts_people', 'job_postings', 'job_posts_linkedin', 'job_posts_x']);
  assert.equal(graph.prices.needs.board_search.estimateCents, 0.4, 'the provider price, no fee');
  assert.equal(graph.prices.needs.company_lookup.estimateCents, 1.3, '1.225 rounded up to a tenth');
  assert.equal(graph.prices.needs.people_search.estimateCents, 1.2, 'a routed query keeps the 15%');
  for (const [k, v] of Object.entries(graph.prices.needs)) if (v.via !== 'tool_id') assert.equal(v.via, 'routed_query', k);
  assert.match(graph.prices.note, /no routing fee/);
});

test('the hint lines are the approved copy, built from the prices; one line each, once; the writing line is for a person without the writing feature', () => {
  assert.equal(work.HINT_LINES.daily_search, 'With Tenjin, each search can also cover job postings from LinkedIn, Indeed and other job boards, posts on X and LinkedIn, and company job boards directly. Your session plans the round and short helper runs do the searches, so they use some of your Claude usage, and so does the check of each new job. About 0.2¢ to 0.4¢ for each paid search.');
  assert.equal(work.HINT_LINES.employer_posting, 'With Tenjin, I can look up this company\'s careers page to find its own application page, for about 0.6¢.');
  assert.equal(work.HINT_LINES.contacts, 'With Tenjin, I can search for a hiring manager or team lead for the jobs where I found nobody: about 1.2¢ a job, or about 2.5¢ when I first need to look up the company\'s website.');
  assert.equal(work.HINT_LINES.linkedin_resume, 'With Tenjin, I can read your LinkedIn profile from this link, once, for about 2.3¢.');
  assert.equal(work.tenjinHint({ tenjin: { status: 'outdated', version: '1.2.3' } }, 'contacts').line, 'Your Tenjin (1.2.3) is out of date. Update it to turn these on again.');
  assert.equal(work.HINT_LINES.writing, 'With Tenjin, a better writing model can write these answers with your own writing rules, for about 9¢ an application at the default pace. More of your Claude plan stays free.');
  assert.equal(work.tenjinHint({ tenjin: { status: 'ready' }, money: { features: ['writing'] } }, 'writing'), null, 'none for a person who has the writing feature');
  assert.equal(work.tenjinHint({ tenjin: { status: 'ready' } }, 'writing').moment, 'writing', 'a ready Tenjin without the feature gets the line too');
  for (const m of ['daily_search', 'employer_posting', 'contacts', 'linkedin_resume', 'writing']) {
    const h = work.tenjinHint({ tenjin: { status: 'missing' } }, m);
    assert.ok(!h.line.includes('\n') && h.line === work.HINT_LINES[m]);
    assert.match(h.line, /\d(\.\d)?¢/, `${m}: names its price`);
  }
});

test('every hint line names its price, no seller name appears, and every routed need has a line', () => {
  const text = Object.values(work.HINT_LINES).join(' ');
  assert.doesNotMatch(text, /orthogonal|icypeas|exa\b|agentsearch|brave|companyenrich|x402|apollo|blockrun/i);
  assert.doesNotMatch(text, /Neon/, 'nothing the person sees names Neon');
  assert.doesNotMatch(text, /hiring posts on X|search X live/, 'the X hiring need is gone from the copy');
  const PRICE_KEY = { event_web: 'board_search', event_posts_x: 'event_posts_x', event_posts_linkedin: 'event_posts_linkedin', event_posts_people: 'event_posts_people', job_postings: 'job_postings', web_search: 'board_search', company_lookup: 'company_lookup', careers_page: 'careers_page', people_search: 'people_search', people_search_warm: 'people_search', linkedin_profile: 'linkedin_profile' };
  for (const kind of [...Object.keys(graph.needTemplates), 'web_search', 'company_lookup']) assert.ok(graph.prices.needs[PRICE_KEY[kind] || kind], `${kind} has a price`);
  for (const need of Object.keys(graph.prices.needs)) assert.ok(graph.prices.needs[need].estimateCents > 0, need);
});

test('each hint kind shows once, recorded in the ledger, and nothing shows after "Don\'t ask again"', () => {
  const searchHint = () => J('work').json.items.find((i) => i.reason === 'search_due').hint;
  reset({ status: 'missing' }, [], { ...eligible, money: { answer: 'free', noDay: '2026-01-01' } });
  assert.match(searchHint().line, /^With Tenjin, each search can also cover/);
  assert.ok(store.loadState().money.hints.daily_search, 'recorded when printed');
  assert.equal(searchHint(), null, 'not again');
  reset({ status: 'missing' }, [], { ...eligible, money: { answer: 'free', noDay: '2026-01-01', dontAsk: true } });
  assert.equal(searchHint(), null, 'none after Don\'t ask again');
});

test('funded Tenjin uses the Sources choice for J search plan, J tenjin, J start status, and J work', () => {
  const binDir = path.join(home, '.local', 'bin');
  const stub = path.join(binDir, 'tenjin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(stub, '#!/bin/sh\ncase "$1" in --version) echo "9.9.9";; balance) echo \'{"ok":true,"data":{"balance":{"atomic":"50000000","usd":"50"}}}\';; *) exit 1;; esac\n', { mode: 0o755 });
  const setupStarted = (moneyState) => {
    reset({ status: 'ready', balanceCents: 5000 }, [], moneyState ? { money: moneyState } : {});
    J('resume', 'set', '--text', 'Software Engineer in Berlin');
    J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer');
  };
  try {
    // writing-only, contacts-only, writing+contacts, none, and J sources off all run free search even with funded Tenjin
    for (const [label, moneyState] of [
      ['writing only', { answer: 'pick', features: ['writing'] }],
      ['contacts only', { answer: 'pick', features: ['contacts'] }],
      ['writing and contacts', { answer: 'pick', features: ['contacts', 'writing'] }],
      ['none', { answer: 'free', features: [] }],
      ['sources turned off', { answer: 'pick', features: ['sources', 'writing'], sourcesOff: true }],
    ]) {
      setupStarted(moneyState);
      const plan = J('search', 'plan').json;
      assert.equal(plan.queries.length, 5, `${label}: free queries returned`);
      assert.equal(plan.tenjinReady, undefined, `${label}: planner does not claim paid sources are on`);
      assert.equal(plan.note, undefined, `${label}: planner does not block free search`);
      const wl = J('work').json;
      const w = wl.items.find((i) => i.reason === 'search_due');
      assert.equal(w.routed, false, `${label}: J work gives free search`);
      assert.doesNotMatch(wl.gates[w.gate], /No funded Tenjin/, `${label}: gate matches sources-off state`);
      const tj = J('tenjin').json;
      assert.equal(tj.status, 'ready', label);
      assert.match(tj.next, /paid job sources are off/i, `${label}: J tenjin notes sources off`);
      assert.match(tj.next, /J search plan/, `${label}: J tenjin points to free search`);
      assert.doesNotMatch(tj.next, /J search facts|free-only/, `${label}: J tenjin does not force paid search`);
      const st = J('start', 'status').json;
      assert.equal(st.tenjin, 'ready', label);
      assert.match(st.next, /J search plan/, `${label}: J start status points to free search`);
      assert.doesNotMatch(st.next, /J search facts|free-only/, `${label}: J start status does not force paid search`);
    }

    // funded Tenjin with no pick yet: attended plan asks the paid extras question; unattended plan gives free queries; ready messages prompt for the choice
    setupStarted(null);
    assert.equal(J('search', 'plan').json.ask, 'money');
    const unPlan = J('search', 'plan', '--unattended').json;
    assert.equal(unPlan.queries.length, 5);
    assert.equal(unPlan.tenjinReady, undefined);
    assert.equal(unPlan.note, undefined);
    const tjUnpicked = J('tenjin').json;
    assert.match(tjUnpicked.next, /J ask money/);
    assert.doesNotMatch(tjUnpicked.next, /J search facts|free-only/);
    const stUnpicked = J('start', 'status').json;
    assert.match(stUnpicked.next, /ask the paid extras question once/);
    assert.doesNotMatch(stUnpicked.next, /do not offer a free-only search first/);

    // funded Tenjin with sources on: paid search flow across planner, ready messages, and work list
    for (const features of [['sources'], ['sources', 'writing']]) {
      setupStarted({ answer: 'pick', features });
      const plan = J('search', 'plan').json;
      assert.equal(plan.tenjinReady, true);
      assert.match(plan.note, /J search facts/);
      assert.equal(J('work').json.items.find((i) => i.reason === 'search_due').routed, true);
      const tj = J('tenjin').json;
      assert.match(tj.next, /Plan the search round \(J search facts\)/);
      assert.match(tj.next, /Do not offer a free-only search first/);
      const st = J('start', 'status').json;
      assert.match(st.next, /plan the search round \(J search facts\)/);
      assert.match(st.next, /do not offer a free-only search first/);
    }
  } finally {
    fs.rmSync(stub, { force: true });
  }
});
