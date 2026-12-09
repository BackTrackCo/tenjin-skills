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
const log = path.join(home, 'calls.log');
fs.writeFileSync(path.join(bin, 'tenjin'), `#!/bin/sh
echo "$@" >> "${log}"
case "$*" in
  "--version") echo "0.1.0-alpha.40" ;;
  "install --help") if [ -s "${helpFile}" ]; then cat "${helpFile}"; else exit 1; fi ;;
  "balance --json") printf '{"schemaVersion":1,"command":"balance","ok":true,"data":{"balance":{"atomic":"5000000","usd":"$5"}}}\\n' ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`, { mode: 0o755 });
const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
const WITH = '--fund <usd>\n--no-offers\n';
const WITHOUT = '--fund <usd>\n';
const seed = (status, help) => {
  fs.rmSync(log, { force: true });
  fs.writeFileSync(helpFile, help);
  store.updateState((s) => { Object.assign(s, store.emptyState()); s.tenjin = { ...s.tenjin, status }; });
};
const COMMAND = 'tenjin config set router.offers false';

test('a fresh install by the skill: a CLI with the setting gets the one command, once', () => {
  seed('missing', WITH);
  const r = runJobs(home, ['tenjin']).json;
  assert.equal(r.status, 'ready');
  assert.equal(r.offersOff.command, COMMAND);
  assert.match(r.offersOff.next, /Tenjin offers nothing on its own now\./);
  assert.ok(!/router\.enabled/.test(JSON.stringify(r)), 'the request tool is never switched off');
  assert.ok(store.loadState().tenjin.installedBySkill, 'the skill records that it installed');
  assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, 'a later J tenjin does not give it again');
  assert.ok(calls().every((c) => ['--version', 'install --help', 'balance --json', 'config get sessionBudget --json', 'config get maxAutoSpend --json'].includes(c)), 'the script runs no config set');
});

test('a CLI without the setting, or a help that does not answer: nothing is given, no error', () => {
  for (const help of [WITHOUT, '']) {
    seed('missing', help);
    const r = runJobs(home, ['tenjin']);
    assert.equal(r.code, 0);
    assert.equal(r.json.status, 'ready');
    assert.equal(r.json.offersOff, undefined);
    assert.equal(store.loadState().tenjin.offersSwitchAt, undefined);
  }
});

test('an already installed Tenjin, a refreshed one and a woken turn: nothing is given', () => {
  for (const status of ['ready', 'outdated', null]) {
    seed(status, WITH);
    assert.equal(runJobs(home, ['tenjin']).json.offersOff, undefined, String(status));
  }
  seed('missing', WITH);
  assert.equal(runJobs(home, ['tenjin', '--unattended']).json.offersOff, undefined, 'a woken turn never runs it');
});

test('the feature check reads install --help for --no-offers only', () => {
  const run = (help) => (cmd, args) => (args[0] === '--version' ? { code: 0, stdout: '0.1.0-alpha.40' } : args[0] === 'install' ? help : { code: 0, stdout: '{}' });
  assert.equal(tenjinLib.checkTenjin({ run: run({ code: 0, stdout: WITH }), bin: 'tenjin' }).offers, true);
  assert.equal(tenjinLib.checkTenjin({ run: run({ code: 0, stdout: WITHOUT }), bin: 'tenjin' }).offers, false);
  assert.equal(tenjinLib.checkTenjin({ run: run({ code: 1, stdout: '' }), bin: 'tenjin' }).offers, false);
});
