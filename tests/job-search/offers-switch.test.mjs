import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const tenjinLib = await import('../../skills/job-search/scripts/lib/tenjin.mjs');
const money = await import('../../skills/job-search/scripts/lib/money.mjs');

// A fake tenjin under the temporary HOME that logs every call.
const bin = path.join(home, '.local', 'bin');
fs.mkdirSync(bin, { recursive: true });
const verFile = path.join(home, 'version.txt');
const log = path.join(home, 'calls.log');
fs.writeFileSync(path.join(bin, 'tenjin'), `#!/bin/sh
echo "$@" >> "${log}"
case "$*" in
  "--version") cat "${verFile}" ;;
  "install --help") echo "--fund <usd>" ;;
  "balance --json") printf '{"schemaVersion":1,"command":"balance","ok":true,"data":{"balance":{"atomic":"5000000","usd":"$5"}}}\\n' ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`, { mode: 0o755 });
const GATE = '0.1.0-alpha.38'; // the shipped gate; tests pin another value only through the test override
const seed = (status, version) => {
  fs.rmSync(log, { force: true });
  fs.writeFileSync(verFile, version);
  store.updateState((s) => { Object.assign(s, store.emptyState()); s.tenjin = { ...s.tenjin, status }; });
};
const withGate = (gate, fn) => { const old = process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST; if (gate === null) delete process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST; else process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST = gate; try { return fn(); } finally { if (old === undefined) delete process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST; else process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST = old; } };

test('the shipped gate is 0.1.0-alpha.38, and a gate of null leaves the flag off', () => {
  assert.equal(tenjinLib.HOOKS_ONLY_FROM, GATE);
  assert.equal(tenjinLib.installerHasNoRouter(null), false);
  assert.equal(money.installCommand(5, 3, 'darwin', false), 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --max-auto-spend 1 --session-budget 3 --fund 5');
});

test('with the shipped gate, only the fresh install line carries --no-router, and a refresh never does', () => {
  withGate(null, () => {
    assert.equal(tenjinLib.installerHasNoRouter(), true);
    assert.equal(money.installCommand(5, 3, 'darwin'), 'curl -fsSL https://tenjin.sh/install.sh | sh -s -- --max-auto-spend 1 --session-budget 3 --fund 5 --no-router');
    assert.match(money.installCommand(5, 3, 'win32'), /--fund 5 --no-router$/);
    for (const platform of ['darwin', 'win32']) assert.doesNotMatch(money.refreshCommand(platform), /--no-router/);
  });
});

test('no J tenjin output carries a config command, on any path, attended or unattended', () => {
  for (const gate of [null]) { // null: the shipped gate
    withGate(gate, () => {
      for (const [status, version] of [['missing', GATE], ['outdated', GATE], ['outdated', '0.1.0-alpha.37'], ['ready', GATE], ['unfunded', GATE], ['ready', '0.1.0-alpha.99']]) {
        for (const args of [['tenjin'], ['tenjin', '--unattended']]) {
          for (const mine of [false, true]) {
            seed(status, version);
            if (mine) store.updateState((s) => { s.tenjin.installedBySkill = '2026-12-01T00:00:00.000Z'; });
            const r = runJobs(home, args);
            assert.equal(r.code, 0);
            assert.ok(!/router\.enabled|config set|offersOff|offers-done/.test(r.stdout), `${gate} ${status} ${version} ${args.join(' ')} ${mine}`);
          }
        }
      }
    });
  }
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  assert.ok(!/config set/.test(calls), 'the script runs no config set');
});
