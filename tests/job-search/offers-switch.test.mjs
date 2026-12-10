import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const tenjinLib = await import('../../skills/job-search/scripts/lib/tenjin.mjs');

// A fake tenjin under the temporary HOME. Its `install --help` answers with the text in `helpFile` (empty file: no answer, exit 1).
const bin = path.join(home, '.local', 'bin');
fs.mkdirSync(bin, { recursive: true });
const helpFile = path.join(home, 'help.txt');
const verFile = path.join(home, 'version.txt');
const log = path.join(home, 'calls.log');
fs.writeFileSync(path.join(bin, 'tenjin'), `#!/bin/sh
echo "$@" >> "${log}"
case "$*" in
  "--version") cat "${verFile}" ;;
  "install --help") if [ -s "${helpFile}" ]; then cat "${helpFile}"; else exit 1; fi ;;
  "balance --json") printf '{"schemaVersion":1,"command":"balance","ok":true,"data":{"balance":{"atomic":"5000000","usd":"$5"}}}\\n' ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`, { mode: 0o755 });
const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
const GATE = '0.1.0-alpha.38'; // the tests pin the gate with a value; the shipped constant is null
const NEW = GATE;
const OLD = '0.1.0-alpha.37';
const HELP = '--fund <usd>\n';
const seed = (status, version, help = HELP) => {
  fs.rmSync(log, { force: true });
  fs.writeFileSync(helpFile, help);
  fs.writeFileSync(verFile, version);
  store.updateState((s) => { Object.assign(s, store.emptyState()); s.tenjin = { ...s.tenjin, status }; });
};
const COMMAND = 'tenjin config set router.enabled false';
const withGate = (gate, fn) => { const old = process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST; if (gate === null) delete process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST; else process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST = gate; try { return fn(); } finally { if (old === undefined) delete process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST; else process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST = old; } };
const SKILL_INSTALL = '2026-12-01T00:00:00.000Z';

test('the shipped gate is null: no CLI has the hooks-only switch, so nothing is given on any path and the install line has no --no-router', async () => {
  assert.equal(tenjinLib.HOOKS_ONLY_FROM, null);
  const money = await import('../../skills/job-search/scripts/lib/money.mjs');
  withGate(null, () => {
    assert.equal(tenjinLib.installerHasNoRouter(), false);
    assert.equal(money.installCommand(5, 3, 'darwin'), 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --max-auto-spend 1 --session-budget 3 --fund 5');
    for (const [status, mine] of [['missing', false], ['outdated', true], ['outdated', false], ['ready', true]]) {
      seed(status, '0.1.0-alpha.99');
      if (mine) store.updateState((s) => { s.tenjin.installedBySkill = SKILL_INSTALL; });
      const r = runJobs(home, ['tenjin']);
      assert.equal(r.code, 0);
      assert.equal(r.json.offersOff, undefined, `${status} ${mine}`);
    }
    const run = (version) => (cmd, args) => (args[0] === '--version' ? { code: 0, stdout: version } : args[0] === 'install' ? { code: 0, stdout: '--fund <usd>\n--no-offers\n' } : { code: 0, stdout: '{}' });
    assert.equal(tenjinLib.checkTenjin({ run: run('0.1.0-alpha.99'), bin: 'tenjin' }).hooksOnly, false);
  });
});

test('with a gate set, a refresh of a skill install gets the config command once, and a refresh of the person\'s own install gets nothing', () => {
  withGate(GATE, () => {
    seed('outdated', NEW);
    assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'the person\'s own install keeps their settings');
    seed('outdated', NEW);
    store.updateState((s) => { s.tenjin.installedBySkill = SKILL_INSTALL; });
    const r = runJobs(home, ['tenjin']).json;
    assert.equal(r.offersOff.command, COMMAND);
    assert.match(r.offersOff.next, /Tenjin's suggestions in your other work are off now\./);
    assert.ok(!/router\.offers|no-offers/.test(JSON.stringify(r)), 'the old setting is gone');
    assert.equal(runJobs(home, ['tenjin']).json.offersOff.command, COMMAND, 'until recorded');
    runJobs(home, ['tenjin', 'offers-done', 'ran']);
    assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'once');
    assert.ok(calls().every((c) => ['--version', 'install --help', 'balance --json', 'config get sessionBudget --json', 'config get maxAutoSpend --json'].includes(c)), 'the script runs no config set');
    seed('outdated', OLD);
    store.updateState((s) => { s.tenjin.installedBySkill = SKILL_INSTALL; });
    assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'a refresh that stays below the gate gets nothing');
  });
});

test('with a gate set, a fresh install carries --no-router in its install line and then needs no config command; a woken turn and a ready Tenjin get nothing', async () => {
  const money = await import('../../skills/job-search/scripts/lib/money.mjs');
  withGate(GATE, () => {
    assert.equal(tenjinLib.installerHasNoRouter(), true);
    assert.equal(money.installCommand(5, 3, 'darwin'), 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --max-auto-spend 1 --session-budget 3 --fund 5 --no-router');
    assert.match(money.installCommand(5, 3, 'win32'), /--fund 5 --no-router$/);
    assert.doesNotMatch(money.refreshCommand('darwin'), /--no-router/);
    seed('missing', NEW);
    assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'the install line already carried the flag');
    assert.ok(store.loadState().tenjin.installedBySkill, 'the skill records that it installed');
    assert.ok(store.loadState().tenjin.offersSwitchAt, 'the flag in the line already set it, so the command is marked done');
    assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'and it never comes later');
    for (const status of ['ready', null]) { seed(status, NEW); assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, String(status)); }
    seed('outdated', NEW);
    store.updateState((s) => { s.tenjin.installedBySkill = SKILL_INSTALL; });
    assert.equal(runJobs(home, ['tenjin', '--unattended']).json.offersOff, undefined, 'a woken turn never runs it');
  });
});

test('a skill install recorded before the gate existed, seen ready at the gate with no refresh, gets the command once; the person\'s own install never does', () => {
  for (const status of ['ready', 'unfunded', 'outdated']) {
    withGate(GATE, () => {
      seed(status, NEW);
      store.updateState((s) => { s.tenjin.installedBySkill = SKILL_INSTALL; });
      const r = runJobs(home, ['tenjin']).json;
      assert.equal(r.offersOff && r.offersOff.command, COMMAND, status);
      runJobs(home, ['tenjin', 'offers-done', 'ran']);
      assert.ok(store.loadState().tenjin.offersSwitchAt);
      assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'a second J tenjin gives nothing');
      seed(status, NEW);
      assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'the person\'s own install: ' + status);
    });
  }
  withGate(null, () => {
    seed('ready', '0.1.0-alpha.99');
    store.updateState((s) => { s.tenjin.installedBySkill = SKILL_INSTALL; });
    assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'with the shipped null, nothing');
  });
});

test('a printed offersOff comes back until offers-done ran or refused; each stops it for good; unattended and subagent records are refused', () => {
  withGate(GATE, () => {
    const mine = () => { seed('ready', NEW); store.updateState((s) => { s.tenjin.installedBySkill = SKILL_INSTALL; }); };
    mine();
    const first = runJobs(home, ['tenjin']).json;
    assert.equal(first.offersOff.command, COMMAND);
    assert.match(first.offersOff.next, /offers-done ran/);
    assert.match(first.offersOff.next, /auto mode blocks/);
    assert.match(first.offersOff.next, /Never run it in a woken turn\./);
    assert.equal(store.loadState().tenjin.offersSwitchAt, undefined, 'printing it marks nothing');
    assert.equal(runJobs(home, ['tenjin']).json.offersOff.command, COMMAND, 'it comes back at the next attended J tenjin');
    const bad = runJobs(home, ['tenjin', 'offers-done', 'ran', '--unattended']);
    assert.notEqual(bad.code, 0);
    assert.equal(store.loadState().tenjin.offersSwitchAt, undefined);
    process.env.JOB_SEARCH_FROM_BOARD = '1';
    const sub = runJobs(home, ['tenjin', 'offers-done', 'ran']);
    delete process.env.JOB_SEARCH_FROM_BOARD;
    assert.notEqual(sub.code, 0);
    assert.equal(store.loadState().tenjin.offersSwitchAt, undefined);
    assert.notEqual(runJobs(home, ['tenjin', 'offers-done', 'maybe']).code, 0);
    for (const answer of ['ran', 'refused']) {
      mine();
      assert.ok(runJobs(home, ['tenjin']).json.offersOff);
      assert.equal(runJobs(home, ['tenjin', 'offers-done', answer]).code, 0);
      assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, answer);
    }
    const q = runJobs(home, ['ask', 'offers']).json.questions[0];
    assert.deepEqual(q.options.map((o) => o.label), ['Turn them off (Recommended)', 'Leave them on']);
  });
});

test('checkTenjin decides by the gate version, with no help probe', () => {
  const run = (version) => (cmd, args) => (args[0] === '--version' ? { code: 0, stdout: version } : args[0] === 'install' ? { code: 0, stdout: '--fund <usd>\n' } : { code: 0, stdout: '{}' });
  withGate(GATE, () => {
    assert.equal(tenjinLib.checkTenjin({ run: run('0.1.0-alpha.38'), bin: 'tenjin' }).hooksOnly, true);
    assert.equal(tenjinLib.checkTenjin({ run: run('0.1.0-alpha.40'), bin: 'tenjin' }).hooksOnly, true);
    assert.equal(tenjinLib.checkTenjin({ run: run('0.1.0-alpha.37'), bin: 'tenjin' }).hooksOnly, false);
  });
});
