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
const NEW = '0.1.0-alpha.38';
const OLD = '0.1.0-alpha.37';
const HELP = '--fund <usd>\n';
const seed = (status, version, help = HELP) => {
  fs.rmSync(log, { force: true });
  fs.writeFileSync(helpFile, help);
  fs.writeFileSync(verFile, version);
  store.updateState((s) => { Object.assign(s, store.emptyState()); s.tenjin = { ...s.tenjin, status }; });
};
const COMMAND = 'tenjin config set router.enabled false';

test('a fresh install by the skill: a CLI at or above the gate gets the one command, once', () => {
  seed('missing', NEW);
  const r = runJobs(home, ['tenjin']).json;
  assert.equal(r.status, 'ready');
  assert.equal(r.offersOff.command, COMMAND);
  assert.match(r.offersOff.next, /Tenjin's suggestions in your other work are off now\./);
  assert.ok(!/router\.offers|no-offers/.test(JSON.stringify(r)), 'the old setting is gone');
  assert.ok(store.loadState().tenjin.installedBySkill, 'the skill records that it installed');
  assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'a later J tenjin does not give it again');
  assert.ok(calls().every((c) => ['--version', 'install --help', 'balance --json', 'config get sessionBudget --json', 'config get maxAutoSpend --json'].includes(c)), 'the script runs no config set');
});

test('a CLI below the gate gets no switch command, whatever its help says, and no error', () => {
  for (const help of [HELP, '', '--fund <usd>\n--no-offers\n']) {
    seed('missing', OLD, help);
    const r = runJobs(home, ['tenjin']);
    assert.equal(r.code, 0);
    assert.equal(r.json.status, 'ready');
    assert.equal(r.json.offersOff, undefined);
    assert.equal(store.loadState().tenjin.offersSwitchAt, undefined);
  }
});

test('an already installed Tenjin, a refreshed one and a woken turn: nothing is given', () => {
  for (const status of ['ready', null]) {
    seed(status, NEW);
    assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, String(status));
  }
  seed('missing', NEW);
  assert.equal(runJobs(home, ['tenjin', '--unattended']).json.offersOff, undefined, 'a woken turn never runs it');
});

test('a refresh of a skill install gets the config command once at the gate; a refresh of the person\'s own install gets nothing', () => {
  seed('outdated', NEW);
  assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'the person\'s own install keeps their settings');
  seed('outdated', NEW);
  store.updateState((s) => { s.tenjin.installedBySkill = '2026-12-01T00:00:00.000Z'; });
  const r = runJobs(home, ['tenjin']).json;
  assert.equal(r.offersOff.command, COMMAND);
  assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'once');
  seed('outdated', OLD);
  store.updateState((s) => { s.tenjin.installedBySkill = '2026-12-01T00:00:00.000Z'; });
  assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'a refresh that stays below the gate gets nothing');
});

test('the install command carries --no-router only when the published installer has it; a refresh never does', async () => {
  const money = await import('../../skills/job-search/scripts/lib/money.mjs');
  assert.equal(tenjinLib.installerHasNoRouter(), false, 'alpha.37 is the latest published: below the gate');
  assert.equal(money.installCommand(5, 3, 'darwin'), 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --max-auto-spend 1 --session-budget 3 --fund 5');
  assert.equal(money.installCommand(5, 3, 'darwin', true), 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --max-auto-spend 1 --session-budget 3 --fund 5 --no-router');
  assert.match(money.installCommand(5, 3, 'win32', true), /--fund 5 --no-router$/);
  assert.doesNotMatch(money.refreshCommand('darwin'), /--no-router/);
});

test('the gate is one named constant and checkTenjin decides by version, with no help probe', () => {
  assert.equal(tenjinLib.HOOKS_ONLY_FROM, '0.1.0-alpha.38');
  const run = (version) => (cmd, args) => (args[0] === '--version' ? { code: 0, stdout: version } : args[0] === 'install' ? { code: 0, stdout: '--fund <usd>\n--no-offers\n' } : { code: 0, stdout: '{}' });
  assert.equal(tenjinLib.checkTenjin({ run: run('0.1.0-alpha.38'), bin: 'tenjin' }).hooksOnly, true);
  assert.equal(tenjinLib.checkTenjin({ run: run('0.1.0-alpha.40'), bin: 'tenjin' }).hooksOnly, true);
  assert.equal(tenjinLib.checkTenjin({ run: run('0.1.0-alpha.37'), bin: 'tenjin' }).hooksOnly, false);
});
