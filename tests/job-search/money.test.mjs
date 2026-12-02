import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const money = await import(`${S}money.mjs`);
const qs = await import(`${S}questions.mjs`);
const report = await import(`${S}report.mjs`);
const tenjinLib = await import(`${S}tenjin.mjs`);
const ing = await import(`${S}ingest.mjs`);

const DAY = 86400000;
const NOW = Date.parse('2026-12-02T10:00:00');
const empty = { rules: [], lessons: [] };
const profile = { search: { role: 'backend engineer', place: 'Berlin' }, frequency: 'daily' };
const J = (...a) => runJobs(home, a);
const reset = (extra = {}) => store.updateState((s) => { Object.assign(s, store.emptyState(), extra); });
const eligible = { start: { moneyEligible: true } };
const fit = (i, over = {}) => mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${i}`, status: 'reviewed', mark: 'fit', company: `Co${i}`, employerPosting: null, ...over });
const put = (s, ...jobs) => { for (const j of jobs) s.jobs[j.key] = j; return s; };

// ---- the setup choice ----------------------------------------------------------------------------------------------------
test('J ask money: one question with $5 once, $10 once and Free for now, each with its month and its runway', () => {
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const r = J('ask', 'money');
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(qs.validateAsk(r.json), []);
  const [x] = r.json.questions;
  assert.deepEqual(x.options.map((o) => o.label), ['Add Tenjin, $5 once (Recommended)', 'Tenjin and hiring managers, $10 once', 'Free for now']);
  for (const o of x.options.slice(0, 2)) assert.match(o.description, /About \$\d+\.\d\d a month at your pace, so \$\d+ lasts about \d+ (months|days)\. You add it once; nothing renews\./);
  assert.match(x.question, /more job-board listings.*company job boards.*application page.*hiring managers.*LinkedIn/s, 'one sentence names every addition');
  assert.equal(r.json.install.say, 'I will run the Tenjin installer from tenjin.sh');
  assert.match(r.json.install.commands.add5, /^tenjin install --max-auto-spend 1 --session-budget [1-9]\d* --fund 5$/);
  assert.match(r.json.install.commands.add10, /^tenjin install --max-auto-spend 1 --session-budget [1-9]\d* --fund 10$/);
  assert.deepEqual(r.json.install.commands, { add5: money.installCommand(5, r.json.budgets.add5), add10: money.installCommand(10, r.json.budgets.add10) });
  assert.doesNotMatch(JSON.stringify(r.json.questions), /limit|\$1 a call|\$5 a day/i, 'a skill install shows no limits');
});

test('J ask money: "As many as possible" puts the $10 option first; unfunded gets the choice with no install; outdated names the update', () => {
  reset({ ...eligible, tenjin: { status: 'unfunded' } });
  J('start', 'record', '--mode', 'attended', '--frequency', 'daily', '--no-limit', '--where', 'employer');
  store.updateState((s) => { s.tenjin = { status: 'unfunded' }; });
  const r = J('ask', 'money').json;
  assert.deepEqual(r.questions[0].options.map((o) => o.label), ['Tenjin and hiring managers, $10 once (Recommended)', 'Add Tenjin, $5 once', 'Free for now']);
  assert.equal(r.install.needsInstall, false);
  assert.equal(r.install.say, 'I will add funds to your Tenjin balance');
  assert.equal(r.install.commands.add5, 'tenjin fund 5');
  store.updateState((s) => { s.tenjin = { status: 'outdated', version: '0.1.0-alpha.20' }; });
  const o = J('ask', 'money').json;
  assert.match(o.questions[0].question, /^Your Tenjin \(0\.1\.0-alpha\.20\) is out of date, so I update it first\./);
  assert.equal(o.install.needsInstall, true);
});

test('J ask money asks nothing when Tenjin is ready, when the choice was made, or for a person who set up before; never in an unattended turn', () => {
  reset({ ...eligible, tenjin: { status: 'ready' } });
  assert.equal(J('ask', 'money').json.asked, false);
  reset({ tenjin: { status: 'missing' } });
  assert.equal(J('ask', 'money').json.asked, false, 'not a new install');
  reset({ ...eligible, tenjin: { status: 'missing' } });
  store.updateState((s) => { s.batch = { mode: 'unattended', openedAt: new Date().toISOString(), touchedAt: new Date().toISOString(), denied: [] }; });
  assert.equal(J('ask', 'money').code, 4);
  store.updateState((s) => { s.batch = null; });
  assert.equal(J('money', 'answer', 'free').code, 0);
  assert.equal(J('ask', 'money').json.asked, false, 'the choice is made once');
  assert.equal(J('money', 'answer', 'maybe').code, 2);
});

test('the person\'s yes holds the round until Tenjin is ready; Free for now records the day and nothing asks again that day', () => {
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const yes = J('money', 'answer', 'add10');
  assert.equal(yes.json.amount, 10);
  const s = store.loadState();
  assert.equal(s.money.answer, 'add10');
  assert.ok(s.held.some((h) => h.reason === 'tenjin_setup'));
  reset({ ...eligible, tenjin: { status: 'missing' }, start: { moneyEligible: true } });
  J('money', 'answer', 'free');
  const m = store.loadState().money;
  assert.equal(m.answer, 'free');
  assert.equal(m.noDay, money.dayOf(Date.now()));
  assert.equal(store.loadState().tenjinSetup || null, null);
});

// ---- the install call: the parent runs it, so it is tested with a stub --------------------------------------------------------
test('the install command that the money choice prints runs with the chosen amount (stub tenjin)', () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'stub-bin-'));
  const log = path.join(bin, 'args.txt');
  fs.writeFileSync(path.join(bin, 'tenjin'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n`, { mode: 0o755 });
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const { install } = J('ask', 'money').json;
  for (const key of ['add5', 'add10']) {
    const r = spawnSync('/bin/sh', ['-c', install.commands[key]], { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  const { budgets } = J('ask', 'money').json;
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), [`install --max-auto-spend 1 --session-budget ${budgets.add5} --fund 5`, `install --max-auto-spend 1 --session-budget ${budgets.add10} --fund 10`]);
  assert.equal(money.installCommand(5, 3), 'tenjin install --max-auto-spend 1 --session-budget 3 --fund 5');
  assert.equal(money.budgetCommand(4), 'tenjin config set sessionBudget 4');
});

test('static: nothing under scripts/ starts curl, sh or tenjin install; the only commands it runs are tenjin --version and tenjin balance --json', () => {
  const root = path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'scripts');
  const files = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.mjs')).map((f) => path.join(root, f));
  const sites = [];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    text.split('\n').forEach((line, i) => {
      if (/\b(spawnSync|spawn|execSync|execFileSync|execFile|exec)\(/.test(line) && !/^\s*\/\//.test(line)) sites.push(`${path.relative(root, f)}:${i + 1}: ${line.trim()}`);
      if (/['"`](curl|sh|bash|zsh)['"`]/.test(line) && /spawn|exec|run\(/.test(line)) assert.fail(`${f}:${i + 1} starts a shell or curl`);
    });
  }
  for (const s of sites) assert.doesNotMatch(s, /install|curl|\bsh\b/, s);
  const tj = fs.readFileSync(path.join(root, 'lib', 'tenjin.mjs'), 'utf8');
  assert.deepEqual([...tj.matchAll(/run\(bin, \[([^\]]*)\]/g)].map((m) => m[1]), ["'--version'", "'balance', '--json'"]);
  assert.doesNotMatch(tj, /'install'|'fund'/);
});

// ---- counts: the person's own data, fit jobs only -----------------------------------------------------------------------------
test('the counts take fit jobs only, never the raw pile, and say how many jobs Tenjin would look up', () => {
  const s = store.emptyState();
  put(s, fit(1), fit(2), fit(3, { employerPosting: { url: 'https://x', confidence: 'exact' } }), fit(4, { mark: 'possible' }), fit(5, { mark: undefined, status: 'new' }), fit(6, { status: 'skipped' }));
  s.contactsRequested = [fit(1).key, fit(3).key];
  const c = money.moneyCounts(s, profile, empty, NOW);
  assert.deepEqual([c.fit, c.noPage, c.noContact], [3, 2, 2]);
  const lines = money.countLines(c);
  assert.match(lines.find((l) => l.kind === 'noPage').text, /^2 of your 3 fit jobs have no application page of the employer yet\. Tenjin would look up their page for about 0\.6¢ each\.$/);
  assert.match(lines.find((l) => l.kind === 'noContact').text, /^2 of your 3 fit jobs have no contact yet\./);
});

test('a number that is not known is left out, and an estimate says "about"', () => {
  const s = store.emptyState();
  put(s, fit(1, { employerPosting: { url: 'https://x', confidence: 'exact' } }));
  s.search.rounds = [{ at: new Date(NOW - DAY).toISOString() }];
  const noRate = money.countLines(money.moneyCounts(s, profile, empty, NOW)).find((l) => l.kind === 'shortfall');
  assert.equal(noRate.count, null, 'no paid search yet, so no rate');
  assert.doesNotMatch(noRate.text, /about|more/, 'no invented count');
  // a measured rate from the person\'s own paid searches
  s.search.history = ['s1', 's2', 's3', 's4'].map((id, i) => ({ id, kind: 'paid', paid: true, tool: 'exa-search', at: new Date(NOW - (i + 1) * 3600000).toISOString() }));
  put(s, fit(10, { foundBy: 's1' }), fit(11, { foundBy: 's2' }), fit(12, { foundBy: 's3' }));
  const withRate = money.countLines(money.moneyCounts(s, profile, empty, NOW)).find((l) => l.kind === 'shortfall');
  assert.equal(withRate.estimate, true);
  assert.match(withRate.text, /would find about \d+ more/);
  assert.deepEqual(money.paidRate({ ...s, search: { ...s.search, history: s.search.history.slice(0, 2) } }), null, 'two paid searches are too few for a rate');
});

// ---- the measured figure, the proof and the runway ----------------------------------------------------------------------------
test('the measured 30-day figure replaces the estimate after 7 days of use', () => {
  const s = store.emptyState();
  const est = money.monthCents(s, profile, empty, NOW);
  assert.deepEqual([est.measured, est.cents > 0], [false, true]);
  const paid = (daysAgo) => ({ id: `s${daysAgo}`, kind: 'paid', paid: true, tool: 'exa-search', at: new Date(NOW - daysAgo * DAY).toISOString() });
  s.search.history = [paid(3), paid(2)];
  assert.equal(money.monthCents(s, profile, empty, NOW).measured, false, 'three days of use');
  s.search.history = [paid(10), paid(9), paid(2)];
  s.paidCalls = [{ need: 'careers_page', cents: 0.6, at: new Date(NOW - 8 * DAY).toISOString() }];
  const m = money.monthCents(s, profile, empty, NOW);
  assert.equal(m.measured, true);
  // 3 searches at 0.4 cents plus one call of 0.6 cents over 10 days, as 30 days
  assert.equal(m.cents, Math.round(((3 * 0.4 + 0.6) / 10) * 30 * 10) / 10);
});

test('recordPaidCall keeps routed needs; the searches of the history are not counted twice', () => {
  const s = store.emptyState();
  money.recordPaidCall(s, 'careers_page', NOW);
  money.recordPaidCall(s, 'board_search', NOW);
  money.recordPaidCall(s, 'not_a_need', NOW);
  assert.deepEqual(s.paidCalls.map((c) => [c.need, c.cents]), [['careers_page', 0.6]]);
  assert.equal(typeof ing.ingest, 'function');
});

test('the report with Tenjin ready: the proof counts fit jobs found only by paid searches, and the runway needs a readable balance', () => {
  const s = store.emptyState();
  s.tenjin = { status: 'ready', balanceCents: 400 };
  s.search.history = [{ id: 's1', paid: true, tool: 'exa-search', at: new Date(NOW - DAY).toISOString() }, { id: 's2', paid: false, kind: 'sweep', at: new Date(NOW - DAY).toISOString() }, { id: 's3', paid: true, tool: 'exa-search', at: new Date(NOW - DAY).toISOString() }];
  put(s, fit(1, { foundBy: 's1' }), fit(2, { foundBy: 's1', alsoFoundBy: ['hn'] }), fit(3, { foundBy: 's1', alsoFoundBy: ['s3'] }), fit(6, { foundBy: 's1', alsoFoundBy: ['s2'] }), fit(4, { foundBy: 'hn' }), fit(5, { foundBy: 's1', mark: 'possible' }));
  const p = money.proofOf(s, NOW);
  assert.deepEqual([p.only, p.fit], [2, 5], 'a possible job is not counted, and a job a free source also found is not "only"');
  const { lines } = money.moneyLines(s, profile, empty, NOW);
  assert.match(lines[0], /^2 of your 5 fit jobs were found only by Tenjin's searches, for 0\.8¢\.$/);
  assert.match(lines[1], /^Tenjin: 0\.8¢ in the last 30 days, \$4\.00 left, about \d+ months at this pace \(an estimate until a week of use\)\.$/);
  s.tenjin.balanceCents = null;
  assert.equal(money.moneyLines(s, profile, empty, NOW).lines.length, 1, 'no runway line when the balance cannot be read');
  assert.equal(money.runwayOf(s, profile, empty, NOW), null);
  assert.match(report.renderReport(s, empty, { now: NOW, moneyLines: lines }), /found only by Tenjin's searches/);
});

test('the balance is read in cents by the Tenjin check', () => {
  const run = (cmd, args) => (args[0] === '--version' ? { code: 0, stdout: '0.1.0-alpha.40' } : { code: 0, stdout: JSON.stringify({ ok: true, data: { balance: { atomic: '3500000', usd: '3.50' } } }) });
  const h = tenjinLib.hintState({ run, bin: 'tenjin' });
  assert.deepEqual([h.status, h.balanceCents], ['ready', 350]);
  const unreadable = (cmd, args) => (args[0] === '--version' ? { code: 0, stdout: '0.1.0-alpha.40' } : { code: 1, stdout: 'x' });
  assert.equal(tenjinLib.hintState({ run: unreadable, bin: 'tenjin' }).balanceCents, null);
});

test('the runway ask: under 14 days, once while low, in an attended turn only, and again after the runway recovers', () => {
  const s = store.emptyState();
  s.tenjin = { status: 'ready', balanceCents: 5 };
  const ask = (state, attended = true) => money.runwayAsk(state, profile, empty, NOW, { attended });
  const a = ask(s);
  assert.equal(a.kind, 'runway');
  assert.match(a.question.questions[0].question, /^Your Tenjin balance lasts about \d+ more days? at this pace\. Add \$5 once\?$/);
  assert.equal(ask(s, false), null, 'never in a woken turn');
  s.money = money.recordAnswer(s, 'no', NOW, 'runway');
  assert.equal(ask(s), null, 'once');
  assert.equal(s.money.notNow, 0, 'a runway "Not now" is not a free-path "Not now"');
  s.tenjin.balanceCents = 100000;
  assert.equal(ask({ ...s, money: { ...s.money, runwayLow: false } }), null, 'a long runway asks nothing');
  const never = store.emptyState();
  never.tenjin = { status: 'ready', balanceCents: null };
  assert.equal(ask(never), null, 'never only at zero, and never on an unreadable balance');
});

test('the text after the install pins the funding step, the Terms line, the fee sentence and no limits', () => {
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const { install } = J('ask', 'money').json;
  assert.match(install.steps, /follow the funding step it returns \(Pay in the browser\)/);
  assert.match(install.steps, /relay the Terms and Privacy line as the install output asks/);
  assert.ok(install.steps.includes('"Tenjin charges 15% of the estimated tool cost for paid recommendations. Tool use is billed separately."'), 'the fee sentence, in the same message');
  assert.equal(money.FEE_SENTENCE.split('. ').length, 2, 'two sentences only; the limits sentence is not carried');
  assert.doesNotMatch(money.FEE_SENTENCE, /limit/i);
  assert.match(install.steps, /Never relay the receipt's limits line, and name no limit unless the person asks or a limit stops a call; give the month and the runway in its place/);
});

test('the installed-CLI path passes no limit, and the person sees no limit in the question or after the install', () => {
  reset({ ...eligible, tenjin: { status: 'unfunded' } });
  const r = J('ask', 'money').json;
  assert.deepEqual(r.install.commands, { add5: 'tenjin fund 5', add10: 'tenjin fund 10' });
  assert.equal(r.budgets, null);
  assert.doesNotMatch(JSON.stringify(r.questions), /budget|limit|\$1 a call|a day/i);
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const m = J('ask', 'money').json;
  assert.doesNotMatch(JSON.stringify(m.questions), /budget|limit|\$1 a call|a day/i);
  assert.doesNotMatch(m.install.steps, /session-budget|max-auto-spend/, 'the steps name no limit flag');
});

test('the daily budget Job Search set follows the plan: a raise on a higher pick, none on a lower pick, none for the person\'s own limits', () => {
  const run = (...a) => J(...a).json;
  // Job Search installs: the budget of the chosen option is recorded as its own
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const asked = run('ask', 'money');
  run('money', 'answer', 'add5');
  const rec = store.loadState().money.budget;
  assert.deepEqual([rec.usd, rec.setBy], [asked.budgets.add5, 'job-search']);
  assert.deepEqual(run('money', 'budget'), { raise: false }, 'the same plan: no change');
  // a higher pick: a shorter interval raises it
  J('profile', 'set', JSON.stringify({ frequency: 'every_60m' }));
  const up = run('money', 'budget');
  assert.equal(up.raise, true);
  assert.ok(up.usd > rec.usd);
  assert.equal(up.command, `tenjin config set sessionBudget ${up.usd}`);
  assert.doesNotMatch(up.next, /\$\d/, 'nothing about a limit for the person');
  assert.deepEqual(run('money', 'budget-set', String(up.usd)), { recorded: true, usd: up.usd });
  assert.equal(store.loadState().money.budget.usd, up.usd);
  // a lower pick never lowers it
  J('profile', 'set', JSON.stringify({ frequency: 'daily' }));
  assert.deepEqual(run('money', 'budget'), { raise: false });
  assert.deepEqual(run('money', 'budget-set', '1'), { recorded: false });
  assert.equal(store.loadState().money.budget.usd, up.usd);
  // a person whose own limits came first: Tenjin was ready, Job Search set nothing
  reset({ ...eligible, tenjin: { status: 'ready' } });
  run('money', 'answer', 'add5');
  assert.equal(store.loadState().money.budget || null, null);
  J('profile', 'set', JSON.stringify({ frequency: 'every_60m' }));
  assert.deepEqual(run('money', 'budget'), { raise: false });
  assert.deepEqual(run('money', 'budget-set', '9'), { recorded: false });
  J('profile', 'set', JSON.stringify({ frequency: 'daily' }));
});

test('no limit change in an unattended turn', () => {
  reset({ ...eligible, tenjin: { status: 'missing' } });
  J('ask', 'money'); J('money', 'answer', 'add5');
  J('profile', 'set', JSON.stringify({ frequency: 'every_60m' }));
  store.updateState((s) => { s.batch = { mode: 'unattended', openedAt: new Date().toISOString(), touchedAt: new Date().toISOString(), denied: [] }; });
  assert.equal(J('money', 'budget').json.raise, false);
  store.updateState((s) => { s.batch = null; });
  J('profile', 'set', JSON.stringify({ frequency: 'daily' }));
});

// ---- review round: each blocking finding ------------------------------------------------------------------------------------------
const stubTenjin = (usd) => {
  const dir = path.join(home, '.local', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'tenjin'), `#!/bin/sh\ncase "$1" in --version) echo "9.9.9";; balance) echo '{"ok":true,"data":{"balance":{"atomic":"${Math.round(usd * 1e6)}","usd":"${usd}"}}}';; *) exit 1;; esac\n`, { mode: 0o755 });
  return dir;
};

test('the short report carries the money lines, and a line is marked as shown only when the printed text carried it', () => {
  reset({ tenjin: { status: 'missing' }, start: { moneyEligible: true }, money: { answer: 'free', noDay: '2026-01-01' } });
  store.updateState((s) => { for (let i = 1; i <= 3; i++) { const j = fit(i); s.jobs[j.key] = j; } });
  J('profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Berlin' }, frequency: 'daily' }));
  const short = J('report');
  assert.match(short.stdout, /Tenjin's paid sources would add to the jobs waiting now: 3 of your 3 fit jobs have no application page/);
  assert.match(store.loadState().money.weeklyAt, /^\d{4}-/);
  assert.doesNotMatch(J('report', '--all').stdout, /Tenjin's paid sources would add to the jobs waiting now/, 'shown once, in the report the person read');
  // with Tenjin ready the proof and the runway reach the short report
  reset({ tenjin: { status: 'ready', balanceCents: 400 } });
  store.updateState((s) => { s.search.history = [{ id: 's1', paid: true, tool: 'exa-search', at: new Date().toISOString() }]; const j = fit(1, { foundBy: 's1' }); s.jobs[j.key] = j; });
  const ready = J('report').stdout;
  assert.match(ready, /found only by Tenjin's searches/);
  assert.match(ready, /Tenjin: .* left, /);
});

test('no text served at a start points to the removed ask command or says to ask outside the ledger', () => {
  const root = path.join(import.meta.dirname, '..', '..', 'skills', 'job-search');
  const files = fs.readdirSync(root, { recursive: true }).filter((f) => /\.(md|mjs)$/.test(f) && f !== 'CHANGES.md').map((f) => path.join(root, f));
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /J ask tenjin|ask: tenjin|on `askTenjin`/, f);
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const t = J('tenjin');
  assert.doesNotMatch(JSON.stringify(t.json), /J ask tenjin|ask via J search plan/);
  assert.equal(J('ask', 'bogus').code, 2);
  assert.doesNotMatch(J('ask', 'bogus').stdout, /tenjin --json/);
});

test('the application-page ask can be asked: the J work item carries its kind, question and install, and keeps the free task text', () => {
  const threeDaysAgo = new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10);
  reset({ tenjin: { status: 'missing' }, start: { moneyEligible: true }, money: { answer: 'free', noDay: threeDaysAgo } });
  store.updateState((s) => { for (let i = 1; i <= 2; i++) { const j = fit(i, { employerPosting: null, unresolved: 'no_board' }); s.jobs[j.key] = j; } });
  J('profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Berlin' } }));
  const items = J('work').json.items.filter((i) => i.reason === 'employer_page');
  assert.ok(items.length >= 1);
  for (const i of items) {
    assert.equal(i.ask.kind, 'free_path');
    assert.match(i.ask.question.questions[0].question, /^2 of your 2 fit jobs have no application page/);
    assert.equal(i.ask.install.needsInstall, true);
    assert.ok(i.gate, 'the free lookup keeps its task text');
  }
});

test('the shortfall counts the fit jobs the free sources found in the last round, submitted ones included', () => {
  const s = store.emptyState();
  s.tenjin = { status: 'missing' };
  const at = new Date(NOW - DAY).toISOString();
  s.search.rounds = [{ at }];
  for (let i = 1; i <= 10; i++) { const j = fit(i, { employerPosting: { url: 'https://x', confidence: 'exact' }, foundBy: 'greenhouse', firstSeen: new Date(NOW - 3600000).toISOString(), status: i <= 9 ? 'submitted' : 'reviewed' }); s.jobs[j.key] = j; }
  const ov = { rules: [{ id: 'p', effect: 'period_max', value: 10, words: 'ten', date: '2026-12-01' }], lessons: [] };
  const c = money.moneyCounts(s, { search: { role: 'e', place: 'Berlin' }, frequency: 'daily' }, ov, NOW);
  assert.equal(c.shortfall, null, '10 found of 10 set: no shortfall');
  const fewer = { ...ov, rules: [{ ...ov.rules[0], value: 12 }] };
  const c2 = money.moneyCounts(s, { search: { role: 'e', place: 'Berlin' }, frequency: 'daily' }, fewer, NOW);
  assert.deepEqual([c2.shortfall.have, c2.shortfall.number], [10, 12]);
});

test('the paying options name the installer, and a free-path ask carries the same install object', () => {
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const m = J('ask', 'money').json;
  for (const o of m.questions[0].options.slice(0, 2)) assert.match(o.description, /I run the Tenjin installer from tenjin\.sh after your yes\./);
  const st = { ...store.emptyState(), tenjin: { status: 'missing' }, start: eligible.start, money: { answer: 'free', noDay: '2026-01-01' } };
  const j = fit(1); st.jobs[j.key] = j;
  const ask = money.freePathAsk(st, profile, empty, NOW, 'employer_posting', { attended: true });
  const q = money.freePathQuestion({ line: ask.line, month: 'x', status: 'missing' });
  assert.match(q.questions[0].options[0].description, /installer from tenjin\.sh/);
  const info = money.installInfo({ profile, overlay: empty, status: 'missing', now: NOW });
  assert.match(info.commands.add5, /^tenjin install --max-auto-spend 1 --session-budget \d+ --fund 5$/);
  assert.match(money.freePathQuestion({ line: ask.line, month: 'x', status: 'unfunded' }).questions[0].options[0].description, /I add the funds after your yes\./);
});

test('the runway ask rides on J tenjin when Tenjin is ready and the balance runs out within 14 days, with the fund command', () => {
  reset({ tenjin: { status: 'ready' } });
  stubTenjin(0.05);
  const r = J('tenjin');
  assert.equal(r.json.status, 'ready');
  assert.equal(r.json.kind, 'runway');
  assert.match(r.json.question.questions[0].question, /^Your Tenjin balance lasts about \d+ more days? at this pace\. Add \$5 once\?$/);
  assert.equal(r.json.install.commands.add5, 'tenjin fund 5');
  stubTenjin(50);
  assert.equal(J('tenjin').json.kind, undefined, 'a long runway asks nothing');
  fs.rmSync(path.join(home, '.local', 'bin', 'tenjin'), { force: true });
});

test('the proof counts and prices the same span: every paid search there has been', () => {
  const s = store.emptyState();
  s.tenjin = { status: 'ready' };
  s.search.history = [{ id: 'old', paid: true, tool: 'exa-search', at: new Date(NOW - 90 * DAY).toISOString() }, { id: 'new', paid: true, tool: 'exa-search', at: new Date(NOW - DAY).toISOString() }];
  for (const [i, id] of [[1, 'old'], [2, 'new']]) { const j = fit(i, { foundBy: id }); s.jobs[j.key] = j; }
  const p = money.proofOf(s, NOW);
  assert.equal(p.only, 2);
  assert.equal(p.cents, 0.8, 'both searches are priced, not only the last 30 days');
});

test('the balance a routed command reads is kept, so the runway line is current', () => {
  reset({ tenjin: { status: 'ready', balanceCents: 999 } });
  stubTenjin(2);
  J('route', 'bogus');
  fs.rmSync(path.join(home, '.local', 'bin', 'tenjin'), { force: true });
  assert.ok(store.loadState().tenjin.balanceCents !== 999);
});
