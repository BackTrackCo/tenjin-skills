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
const prices = await import(`${S}prices.mjs`);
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
  assert.match(r.json.install.commands.add5, /^curl -fsSL https:\/\/tenjin\.sh\/install\.sh \| sh -s -- --max-auto-spend 1 --session-budget [1-9]\d* --fund 5$/);
  assert.match(r.json.install.commands.add10, /^curl -fsSL https:\/\/tenjin\.sh\/install\.sh \| sh -s -- --max-auto-spend 1 --session-budget [1-9]\d* --fund 10$/);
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
  // a stand-in for curl serves an installer that, like the real one, passes its arguments to `tenjin install`: no network
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\nprintf '%s\\n' 'printf "install %s\\\\n" "$*" >> "${log}"'\n`, { mode: 0o755 });
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const { install } = J('ask', 'money').json;
  for (const key of ['add5', 'add10']) {
    const r = spawnSync('/bin/sh', ['-c', install.commands[key]], { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  const { budgets } = J('ask', 'money').json;
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), [`install --max-auto-spend 1 --session-budget ${budgets.add5} --fund 5`, `install --max-auto-spend 1 --session-budget ${budgets.add10} --fund 10`], 'the installer got the flags once');
  assert.equal(money.installCommand(5, 3, 'darwin'), 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --max-auto-spend 1 --session-budget 3 --fund 5');
  assert.equal(money.installCommand(5, 3, 'win32'), '& ([scriptblock]::Create((irm https://tenjin.sh/install.ps1))) --max-auto-spend 1 --session-budget 3 --fund 5');
  assert.equal(money.budgetCommand(4), 'tenjin config set sessionBudget 4');
});

test('static: nothing under scripts/ starts curl, sh or tenjin install; the only commands it runs are tenjin --version, tenjin balance --json and tenjin config get sessionBudget --json', () => {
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
  assert.deepEqual([...tj.matchAll(/run\(bin, \[([^\]]*)\]/g)].map((m) => m[1]), ["'--version'", "'install', '--help'", "'balance', '--json'", "'config', 'get', 'sessionBudget', '--json'"]);
  assert.doesNotMatch(tj, /'install'(?!, '--help')|'fund'/);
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
  put(s, fit(1, { employerPosting: { url: 'https://x', confidence: 'exact' }, firstSeen: new Date(NOW - DAY).toISOString() }));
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
  const run = (cmd, args) => (args[0] === '--version' ? { code: 0, stdout: '0.1.0-alpha.40' } : args[0] === 'install' ? { code: 0, stdout: '--fund <usd>' } : { code: 0, stdout: JSON.stringify({ ok: true, data: { balance: { atomic: '3500000', usd: '3.50' } } }) });
  const h = tenjinLib.hintState({ run, bin: 'tenjin' });
  assert.deepEqual([h.status, h.balanceCents], ['ready', 350]);
  const unreadable = (cmd, args) => (args[0] === '--version' ? { code: 0, stdout: '0.1.0-alpha.40' } : args[0] === 'install' ? { code: 0, stdout: '--fund <usd>' } : { code: 1, stdout: 'x' });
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
  assert.match(install.steps, /run the funding step.s own command .*then follow that command.s own next step \(Pay in the browser\)/);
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

// A stub CLI whose live daily budget is a file the test can change, so ownership is decided from the live value.
const liveStub = (live, usd = 5) => {
  const dir = path.join(home, '.local', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'live-budget'), String(live));
  fs.writeFileSync(path.join(dir, 'tenjin'), `#!/bin/sh\ncase "$1" in --version) echo "9.9.9";; balance) echo '{"ok":true,"data":{"balance":{"atomic":"${usd * 1e6}","usd":"${usd}"}}}';; config) echo "{\\"ok\\":true,\\"data\\":{\\"value\\":{\\"atomic\\":\\"0\\",\\"usd\\":\\"$(cat "${dir}/live-budget")\\"},\\"source\\":\\"file\\"}}";; *) exit 1;; esac\n`, { mode: 0o755 });
  return (v) => fs.writeFileSync(path.join(dir, 'live-budget'), String(v));
};
const dropStub = () => fs.rmSync(path.join(home, '.local', 'bin', 'tenjin'), { force: true });

test('only a missing CLI gets limits; an outdated one is refreshed and funded with no limit flag and no budget of Job Search\'s own', () => {
  reset({ ...eligible, tenjin: { status: 'outdated', version: '0.1.0-alpha.20' } });
  const o = J('ask', 'money').json;
  assert.deepEqual(o.install.commands, { add5: 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --refresh --yes && tenjin fund 5', add10: 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --refresh --yes && tenjin fund 10' });
  assert.doesNotMatch(JSON.stringify(o.install.commands), /--max-auto-spend|--session-budget/);
  assert.match(o.install.commands.add5, /--refresh --yes/, '--yes answers the spend question; a refresh writes no limit');
  assert.match(o.install.steps, /do not relay or follow the funding step the refresh returns/);
  assert.doesNotMatch(o.install.steps, /follow the funding step it returns/);
  assert.equal(o.budgets, null);
  J('money', 'answer', 'add5');
  assert.equal(store.loadState().money.budget || null, null, 'no Job Search budget on an outdated CLI');
  // a free-path yes on an outdated CLI records none either
  reset({ tenjin: { status: 'outdated' }, money: { answer: 'free', noDay: '2026-01-01' } });
  J('tenjin', 'ask-done', 'yes');
  assert.equal(store.loadState().money.budget || null, null);
  // a missing CLI: the limits are Job Search's own and are recorded
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const fresh = J('ask', 'money').json; J('money', 'answer', 'add5');
  assert.match(fresh.install.steps, /do not ask the funding question the install returns/, 'a fresh install: --fund names the amount, so the question is not asked again');
  assert.equal(store.loadState().money.budget.setBy, 'job-search');
  reset({ tenjin: { status: 'missing' }, money: { answer: 'free', noDay: '2026-01-01' } });
  J('tenjin', 'ask-done', 'yes');
  assert.equal(store.loadState().money.budget.setBy, 'job-search');
});

test('the daily budget Job Search set is raised on a higher pick from the live value, never lowered, and never touched once the person owns it', () => {
  const run = (...a) => J(...a).json;
  reset({ ...eligible, tenjin: { status: 'missing' } });
  const asked = run('ask', 'money');
  run('money', 'answer', 'add5');
  const rec = store.loadState().money.budget;
  assert.deepEqual([rec.usd, rec.setBy], [asked.budgets.add5, 'job-search']);
  const set = liveStub(rec.usd);
  store.updateState((s) => { s.tenjin = { status: 'ready', balanceCents: 500 }; });
  assert.equal(run('money', 'budget').budgetRaise, undefined, 'the same plan: no change');
  // a higher pick: a shorter interval raises it
  J('profile', 'set', JSON.stringify({ frequency: 'every_60m' }));
  const up = run('money', 'budget').budgetRaise;
  assert.ok(up.usd > rec.usd);
  assert.equal(up.command, `tenjin config set sessionBudget ${up.usd}`);
  assert.deepEqual(run('money', 'budget-set', String(up.usd)), { recorded: true, usd: up.usd });
  set(up.usd);
  // a lower pick never lowers it
  J('profile', 'set', JSON.stringify({ frequency: 'daily' }));
  assert.equal(run('money', 'budget').budgetRaise, undefined);
  assert.deepEqual(run('money', 'budget-set', '1'), { recorded: false });
  assert.equal(store.loadState().money.budget.usd, up.usd);
  // the person raised their own budget after a stop: the live value differs, so it is theirs and never lowered or raised again
  set(40);
  J('profile', 'set', JSON.stringify({ frequency: 'every_60m' }));
  assert.equal(run('money', 'budget').budgetRaise, undefined);
  assert.equal(store.loadState().money.budget.setBy, null, 'ownership released');
  set(up.usd);
  assert.equal(run('money', 'budget').budgetRaise, undefined, 'never touched again, even when the values meet');
  // a person whose own limits came first
  reset({ ...eligible, tenjin: { status: 'ready' } });
  run('money', 'answer', 'add5');
  assert.equal(store.loadState().money.budget || null, null);
  assert.equal(run('money', 'budget').budgetRaise, undefined);
  assert.deepEqual(run('money', 'budget-set', '9'), { recorded: false });
  dropStub();
  J('profile', 'set', JSON.stringify({ frequency: 'daily' }));
});

test('the raise is printed on output the parent reads: hiring managers for every fit job on the default daily plan prints $3, and J tenjin prints a due raise', () => {
  reset({ ...eligible, tenjin: { status: 'missing' } });
  J('ask', 'money'); J('money', 'answer', 'add5');
  const rec = store.loadState().money.budget;
  liveStub(rec.usd);
  store.updateState((s) => { s.tenjin = { status: 'ready', balanceCents: 500 }; });
  const c = J('contacts', 'count', 'all').json;
  assert.equal(c.budgetRaise.usd, 3);
  assert.equal(c.budgetRaise.command, 'tenjin config set sessionBudget 3');
  assert.equal(J('tenjin').json.budgetRaise.usd, 3, 'J tenjin carries it too');
  J('rules', 'remove', c.id || 'x');
  dropStub();
});

test('a yes to the runway ask does not push the tenjin_setup hold', () => {
  reset({ tenjin: { status: 'ready', balanceCents: 5 } });
  assert.equal(J('tenjin', 'ask-done', 'yes', '--kind', 'runway').code, 0);
  const s = store.loadState();
  assert.equal(s.held.some((h) => h.reason === 'tenjin_setup'), false);
  assert.equal(s.tenjinSetup || null, null);
});

test('a hint kind is recorded only where its line goes into the printed output', () => {
  const profileJson = JSON.stringify({ search: { role: 'backend engineer', place: 'Berlin' }, frequency: 'daily' });
  // J work with the free search not due prints no search hint, so nothing is recorded
  reset({ tenjin: { status: 'missing' }, money: { answer: 'free', noDay: '2026-01-01' } });
  J('profile', 'set', profileJson);
  store.updateState((s) => { s.search.lastAt = new Date().toISOString(); s.routed = { ...(s.routed || {}), lastSearchAt: Date.now() }; s.search.rounds = [{ at: new Date().toISOString() }]; });
  const w = J('work').json;
  assert.equal((w.items || []).some((i) => i.hint && /^With Tenjin, each search/.test(i.hint.line)), false);
  assert.equal(((store.loadState().money || {}).hints || {}).daily_search, undefined, 'not printed, not recorded');
  // J search plan with no ask due prints the plan without a hint line: nothing is recorded
  reset({ tenjin: { status: 'missing' }, money: { answer: 'free', noDay: '2026-01-01' } });
  J('profile', 'set', profileJson);
  J('search', 'plan');
  assert.equal(((store.loadState().money || {}).hints || {}).daily_search, undefined);
  // J resume set --url on a LinkedIn link prints the hint and records it
  reset({ tenjin: { status: 'missing' }, money: { answer: 'free', noDay: '2026-01-01' } });
  const r = J('resume', 'set', '--url', 'https://www.linkedin.com/in/pat');
  assert.match(JSON.stringify(r.json.hint || {}), /read your LinkedIn profile/);
  assert.ok(store.loadState().money.hints.linkedin_resume, 'printed, so recorded');
});

test('no limit change in an unattended turn', () => {
  reset({ ...eligible, tenjin: { status: 'missing' } });
  J('ask', 'money'); J('money', 'answer', 'add5');
  liveStub(store.loadState().money.budget.usd);
  store.updateState((s) => { s.tenjin = { status: 'ready', balanceCents: 500 }; });
  J('profile', 'set', JSON.stringify({ frequency: 'every_60m' }));
  store.updateState((s) => { s.batch = { mode: 'unattended', openedAt: new Date().toISOString(), touchedAt: new Date().toISOString(), denied: [] }; });
  assert.equal(J('money', 'budget').json.budgetRaise, undefined);
  store.updateState((s) => { s.batch = null; });
  dropStub();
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

test('the shortfall is measured from the free path\'s own record: the previous round, jobs found in it, submitted ones included', () => {
  const s = store.emptyState();
  s.tenjin = { status: 'missing' };
  const prof = { search: { role: 'e', place: 'Berlin' }, frequency: 'daily' };
  const ov = (n) => ({ rules: [{ id: 'p', effect: 'period_max', value: n, words: 'n', date: '2026-12-01' }], lessons: [] });
  const yesterday = new Date(NOW - DAY).toISOString();
  for (let i = 1; i <= 10; i++) { const j = fit(i, { employerPosting: { url: 'https://x', confidence: 'exact' }, foundBy: 'greenhouse', firstSeen: yesterday, status: i <= 9 ? 'submitted' : 'reviewed' }); s.jobs[j.key] = j; }
  assert.equal(money.moneyCounts(s, prof, ov(10), NOW).shortfall, null, '10 found of 10 set: no shortfall');
  const c2 = money.moneyCounts(s, prof, ov(12), NOW);
  assert.deepEqual([c2.shortfall.have, c2.shortfall.number], [10, 12]);
  // jobs found after the round (today) are not that round's
  const later = store.emptyState();
  for (let i = 1; i <= 2; i++) { const j = fit(i, { foundBy: 'greenhouse', firstSeen: new Date(NOW - 3600000).toISOString() }); later.jobs[j.key] = j; }
  assert.equal(money.moneyCounts(later, prof, ov(10), NOW).shortfall, null, 'no previous round, no claim');
});

test('a "Free for now" person with 2 fit jobs from yesterday\'s free search and a number of 10 gets the shortfall, the search-moment ask and the report line', () => {
  reset({ tenjin: { status: 'missing' }, start: { moneyEligible: true }, money: { answer: 'free', noDay: '2026-01-01' } });
  const yesterday = new Date(Date.now() - DAY).toISOString();
  store.updateState((s) => { for (let i = 1; i <= 2; i++) { const j = fit(i, { employerPosting: { url: 'https://x', confidence: 'exact' }, foundBy: 'greenhouse', firstSeen: yesterday }); s.jobs[j.key] = j; } });
  J('profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Berlin' }, frequency: 'daily' }));
  J('rules', 'add', '--effect', 'period_max', '--value', '10', '--words', 'ten');
  assert.deepEqual(J('money', 'status').json.counts.shortfall && [J('money', 'status').json.counts.shortfall.have, J('money', 'status').json.counts.shortfall.number], [2, 10]);
  const plan = J('search', 'plan').json;
  assert.deepEqual([plan.ask, plan.kind, plan.moment], ['money', 'free_path', 'daily_search']);
  assert.match(plan.line, /^The free sources found 2 of the 10 fit jobs you set for a round\./);
  assert.match(J('report').stdout, /The free sources found 2 of the 10 fit jobs you set for a round\./);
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
  assert.match(info.commands.add5, /^curl -fsSL https:\/\/tenjin\.sh\/install\.sh \| sh -s -- --max-auto-spend 1 --session-budget \d+ --fund 5$/);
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

test('one install, one command: no command runs a bare installer or a bare tenjin install, and the steps never ask for a separate one', () => {
  const info = (status, platform) => money.installInfo({ profile: { frequency: 'daily' }, overlay: { rules: [] }, status, now: NOW, platform });
  for (const platform of ['darwin', 'linux', 'win32']) {
    const missing = info('missing', platform);
    const outdated = info('outdated', platform);
    const runner = platform === 'win32' ? '& ([scriptblock]::Create((irm https://tenjin.sh/install.ps1)))' : 'curl -fsSL https://tenjin.sh/install.sh | sh -s --';
    for (const [k, usd] of [['add5', 5], ['add10', 10]]) {
      assert.match(missing.commands[k], new RegExp(`^${runner.replace(/[$()|&[\]\\.]/g, '\\$&')} --max-auto-spend 1 --session-budget [1-9]\\d* --fund ${usd}$`), `${platform} missing`);
      assert.equal(outdated.commands[k], `${runner} --refresh --yes && tenjin fund ${usd}`, `${platform} outdated`);
      assert.doesNotMatch(outdated.commands[k], /--max-auto-spend|--session-budget|--fund/);
      assert.equal(info('unfunded', platform).commands[k], `tenjin fund ${usd}`);
    }
    for (const c of [...Object.values(missing.commands), ...Object.values(outdated.commands)]) {
      for (const part of c.split(' && ')) assert.doesNotMatch(part, /(?:^|\s)tenjin install|(?:sh|install\.ps1\)\))\s*$/, `no bare install: ${part}`);
    }
    for (const x of [missing, outdated]) {
      assert.match(x.steps, /whole install/);
      assert.match(x.steps, /Run no separate installer and no second `tenjin install`/);
    }
    assert.equal(missing.say, 'I will run the Tenjin installer from tenjin.sh');
  }
});

test('the $10 option is hiring managers for the 5 best jobs each week: the text, the rule and the first request come with the answer, no second contacts question follows, and "every job" is a higher pick', () => {
  reset({ ...eligible, tenjin: { status: 'missing' } });
  for (let i = 1; i <= 7; i++) store.updateState((s) => { const j = fit(i, { employerPosting: { url: 'https://x', confidence: 'exact' } }); s.jobs[j.key] = j; });
  const asked = J('ask', 'money').json;
  const o10 = asked.questions[0].options.find((o) => /^Tenjin and hiring managers, \$10 once/.test(o.label));
  assert.match(o10.description, /^Everything in the \$5 option\. Also finds a hiring manager for your 5 best jobs each week\./);
  assert.doesNotMatch(o10.description, /each fit job/);
  const before = money.budgetsFor({ frequency: 'daily' }, { rules: [] }, NOW);
  assert.ok(before.add10 >= before.add5);
  J('money', 'answer', 'add10');
  const rule = J('rules').json.find((r) => r.effect === 'contact_count');
  assert.equal(rule.value, 5);
  assert.ok(store.loadState().contactsPlan.on, 'the plan is saved');
  assert.notEqual(J('contacts', 'request').json.ask, 'contacts', 'no second contacts question');
  // the month and the sizing use 5 a week, not every fit job
  const five = { rules: [{ effect: 'contact_count', value: 5 }] };
  const everyJob = { rules: [{ effect: 'contact_count', value: 'all' }] };
  const p = { frequency: 'every_60m' };
  assert.ok(prices.monthlyEstimate(p, five, NOW).parts.contacts < prices.monthlyEstimate(p, everyJob, NOW).parts.contacts);
  assert.ok(prices.monthlyEstimate(p, five, NOW).parts.contacts > 0);
  // a later pick of every fit job stays a higher pick for the budget raise
  const st = store.loadState();
  st.money = { ...st.money, budget: { usd: 3, setBy: 'job-search', at: 'x' } };
  const mid = money.budgetRaise(st, p, five, NOW, 3);
  const hi = money.budgetRaise(st, p, everyJob, NOW, 3);
  assert.ok(hi && (!mid || hi.usd >= mid.usd), 'every fit job asks for at least what 5 a week asks for');
});

test('an explicit "add Tenjin" returns the funding choice and the install steps at once, after two old declines', () => {
  reset({ ...eligible, tenjin: { status: 'missing' }, money: { answer: 'free', noDay: '2026-01-01', notNow: 2, dontAsk: true, asks: [{ at: '2026-11-01T00:00:00.000Z', kind: 'free_path', answer: 'no' }, { at: '2026-11-10T00:00:00.000Z', kind: 'free_path', answer: 'no' }] } });
  for (let i = 1; i <= 3; i++) store.updateState((s) => { const j = fit(i); s.jobs[j.key] = j; });
  assert.equal(J('ask', 'money').json.asked, false, 'the unasked asks stay closed');
  const r = J('money', 'add-tenjin').json;
  assert.equal(r.reset, true);
  assert.equal(r.questions[0].options.length, 3);
  assert.match(r.install.commands.add5, /--session-budget [1-9]\d* --fund 5$/);
  assert.match(r.install.steps, /Run no separate installer/);
  assert.ok(r.budgets && r.budgets.add5);
  // and when Tenjin is ready there is nothing to add
  reset({ tenjin: { status: 'ready', balanceCents: 500 } });
  assert.equal(J('money', 'add-tenjin').json.ready, true);
});

test('the paid-call log keeps the whole report window: 600 calls on one day cost 720 cents, and older days still count for the measured mode', () => {
  const s = store.emptyState();
  for (let i = 0; i < 600; i++) money.recordPaidCall(s, 'people_search', NOW);
  assert.equal(Math.round(money.spendCents(s, NOW).cents), 720, 'nothing is dropped');
  assert.ok(s.paidCalls.length <= 2, 'one entry for the need and day');
  // eight days of use: the oldest day is still there, so the 7-day measured mode reads it
  for (let d = 8; d >= 1; d--) for (let i = 0; i < 100; i++) money.recordPaidCall(s, 'people_search', NOW - d * DAY);
  const spend = money.spendCents(s, NOW);
  assert.equal(Math.round(spend.cents), 720 + 8 * 120);
  assert.ok(Math.round((NOW - spend.firstAt) / DAY) >= 7, 'the first call is still on record');
  // a day past the window is dropped
  money.recordPaidCall(s, 'people_search', NOW - 40 * DAY);
  money.recordPaidCall(s, 'people_search', NOW);
  assert.ok(s.paidCalls.every((c) => Date.parse(c.at) >= NOW - 31 * DAY));
});

test('the install procedure lives once, in the printed steps; hard gate 9 names the parent as the only one who runs the printed commands', () => {
  const read = (...p) => fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', ...p), 'utf8');
  const skill = read('SKILL.md');
  const gate = skill.split('\n').find((l) => l.startsWith('9. '));
  assert.match(gate, /Only the parent, in an attended turn, runs the install and budget commands Job Search prints; subagents never change Tenjin settings/);
  assert.doesNotMatch(skill, /Never change Tenjin settings/);
  assert.doesNotMatch(read('references', 'questions.md'), /Change no Tenjin setting/);
  const setup = read('references', 'setup.md');
  const yes = setup.split('\n').find((l) => l.startsWith('- **On a yes:**'));
  assert.match(yes, /Follow `install\.steps`|follow `install\.steps`/);
  assert.match(yes, /run the selected `install\.commands` exactly once/);
  for (const copied of [/install or update the Tenjin CLI/, /Follow the funding step the install returns/, /Terms and Privacy/, /--max-auto-spend/]) assert.doesNotMatch(yes, copied);
  // the one place the sequence is told
  const steps = money.installInfo({ profile: {}, overlay: { rules: [] }, status: 'missing', now: NOW, platform: 'darwin' }).steps;
  assert.match(steps, /Run no separate installer and no second `tenjin install`/);
});

test('the missing steps tell the agent not to ask the funding question again and to run the funding step\'s command, and keep the Terms line, the fee sentence and the no-limits rule', () => {
  const steps = money.installInfo({ profile: {}, overlay: { rules: [] }, status: 'missing', now: NOW, platform: 'darwin' }).steps;
  assert.match(steps, /the person already chose this amount, so do not ask the funding question the install returns/);
  assert.match(steps, /do not relay "Not now"/);
  assert.match(steps, /run the funding step's own command \(`tenjin fund <usd>`\) yourself, then follow that command's own next step/);
  assert.doesNotMatch(steps, /follow the funding step it returns|after the limits question/);
  assert.match(steps, /Terms and Privacy line/);
  assert.match(steps, new RegExp(money.FEE_SENTENCE.replace(/[.]/g, '\\.')));
  assert.match(steps, /name no limit unless/);
  const outdated = money.installInfo({ profile: {}, overlay: { rules: [] }, status: 'outdated', now: NOW, platform: 'darwin' }).steps;
  assert.doesNotMatch(outdated, /run the funding step's own command/);
  assert.match(outdated, /do not relay or follow the funding step the refresh returns/);
});

test('the $10 option in setup order: money choice with no jobs, then the first search and review, then the weekly picks through the work list', async () => {
  const work = await import(`${S}work.mjs`);
  reset({ ...eligible, tenjin: { status: 'missing' } });
  J('profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Berlin' }, frequency: 'daily' }));
  J('ask', 'money');
  J('money', 'answer', 'add10');
  assert.deepEqual(store.loadState().contactsRequested, [], 'no jobs yet, nothing requested');
  assert.equal(J('rules').json.find((r) => r.effect === 'contact_count').value, 5);
  const t0 = Date.now();
  const items = (at) => work.workList({ now: at }).items.filter((i) => i.reason === 'contacts_requested').map((i) => i.key);
  assert.equal(items(t0).length, 0, 'before the first review there is nothing to take, and the week is not used up');
  // the first search and review leave twelve fit jobs
  store.updateState((s) => { for (let i = 1; i <= 12; i++) { const j = fit(i, { employerPosting: { url: 'https://x', confidence: 'exact' }, fit: 100 - i }); s.jobs[j.key] = j; } });
  const first = items(t0 + 1000);
  assert.equal(first.length, 5, 'the 5 best jobs, without anyone asking again');
  // day 3: no new five (the first five still wait or are done)
  store.updateState((s) => { for (const k of first) s.contacts[k] = [{ name: 'A Manager', title: 'Engineering Manager', source: 'https://x.test' }]; });
  assert.equal(items(t0 + 3 * DAY).length, 0, 'day 3: no other jobs are picked');
  // day 7: the next 5
  const next = items(t0 + 7 * DAY + 60000);
  assert.equal(next.length, 5, 'day 7: the next 5');
  assert.ok(next.every((k) => !first.includes(k)));
  // a count the person set before stays theirs
  reset({ ...eligible, tenjin: { status: 'missing' } });
  J('rules', 'add', '--effect', 'contact_count', '--value', '2', '--words', 'two');
  J('ask', 'money'); J('money', 'answer', 'add10');
  assert.equal(J('rules').json.find((r) => r.effect === 'contact_count').value, 2);
  store.updateState((s) => { for (let i = 1; i <= 6; i++) { const j = fit(i, { employerPosting: { url: 'https://x', confidence: 'exact' } }); s.jobs[j.key] = j; } });
  assert.equal(items(Date.now() + 1000).length, 2);
});

test('J contacts count 0 stops the weekly picks: before the next batch, and with automatic work already queued; a manual request still works and the budget is not touched', async () => {
  const work = await import(`${S}work.mjs`);
  const setup = () => {
    reset({ ...eligible, tenjin: { status: 'missing' } });
    J('profile', 'set', JSON.stringify({ search: { role: 'backend engineer', place: 'Berlin' }, frequency: 'daily' }));
    J('contacts', 'count', '5');
    J('ask', 'money'); J('money', 'answer', 'add10');
    store.updateState((s) => { for (let i = 1; i <= 14; i++) { const j = fit(i, { employerPosting: { url: 'https://x', confidence: 'exact' }, fit: 100 - i }); s.jobs[j.key] = j; } });
  };
  const items = (at) => work.workList({ now: at }).items.filter((i) => i.reason === 'contacts_requested').map((i) => i.key);
  const t0 = Date.now();
  // stop before the next weekly batch: the first five are done, then the stop, day 7 queues nothing
  setup();
  const first = items(t0 + 1000);
  assert.equal(first.length, 5);
  store.updateState((s) => { for (const k of first) s.contacts[k] = [{ name: 'A Manager', title: 'Engineering Manager', source: 'https://x.test' }]; });
  const stop = J('contacts', 'count', '0');
  assert.equal(stop.code, 0);
  assert.equal(stop.json.stopped, true);
  assert.equal(store.loadState().contactsPlan.on, false);
  assert.equal(items(t0 + 7 * DAY + 60000).length, 0, 'day 7: nothing queued');
  assert.equal(items(t0 + 30 * DAY).length, 0, 'and nothing later');
  // the budget was not touched by the stop
  assert.equal(stop.json.budgetRaise, undefined);
  // a manual request still works
  const key = Object.keys(store.loadState().jobs).find((k) => !first.includes(k));
  J('contacts', 'request', key);
  assert.deepEqual(items(t0 + 8 * DAY), [key]);
  // stop with automatic work already queued and not started: it is gone, a started one and a manual one stay
  setup();
  const queued = items(t0 + 1000);
  assert.equal(queued.length, 5);
  store.updateState((s) => { s.contacts[queued[0]] = [{ name: 'A Manager', title: 'Engineering Manager', source: 'https://x.test' }]; });
  const manual = Object.keys(store.loadState().jobs).find((k) => !queued.includes(k));
  J('contacts', 'request', manual);
  const stop2 = J('contacts', 'count', 'off');
  assert.equal(stop2.json.removed, 4);
  assert.deepEqual(items(t0 + 2000), [manual], 'the queued automatic work is gone; the manual request stays');
  assert.ok(store.loadState().contactsRequested.includes(queued[0]), "the job whose contacts were found stays requested");
  assert.equal(items(t0 + 8 * DAY).length, 1, 'no new weekly batch');
  assert.equal(J('rules').json.find((r) => r.effect === 'contact_count').value, 5, 'the count rule is kept');
});
