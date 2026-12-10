import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// The lowest Tenjin this skill was tested on: the latest release when v0 was written.
export const TESTED_VERSION = '0.1.0-alpha.35';
// The first CLI release in which `router.enabled false` stops the hooks' suggestions only. Set it to the first release that holds that change,
// and only after that release is published; `null` means no CLI has it yet, so the skill never gives the command and the install line never
// carries `--no-router`. The tenjin.sh installer installs the latest release, so once this is set, a fresh install is at or above it.
// JOB_SEARCH_HOOKS_ONLY_FROM_TEST lets a test pin the paths with a value; it is read nowhere else.
export const HOOKS_ONLY_FROM = null;
export const hooksOnlyFrom = () => (process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST ? process.env.JOB_SEARCH_HOOKS_ONLY_FROM_TEST : HOOKS_ONLY_FROM);
export const installerHasNoRouter = (gate = hooksOnlyFrom()) => gate !== null;

export function parseVersion(v) {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z]+)\.?(\d+))?/.exec(String(v));
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? { tag: m[4], n: Number(m[5] || 0) } : null };
}
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  if (x.pre.tag !== y.pre.tag) return x.pre.tag < y.pre.tag ? -1 : 1;
  return x.pre.n - y.pre.n;
}

export function defaultRun(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000 });
  return { code: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error || null };
}

export function findTenjin({ env = process.env, home = os.homedir() } = {}) {
  const dirs = [...String(env.PATH || '').split(path.delimiter), path.join(home, '.local', 'bin')].filter(Boolean);
  for (const d of dirs) {
    const f = path.join(d, 'tenjin');
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return f;
    } catch {}
  }
  return null;
}

// missing | outdated | present. Anything else (wallet, balance) is for `tenjin doctor`.
export function checkTenjin({ run = defaultRun, bin = findTenjin() } = {}) {
  if (!bin) return { status: 'missing', tested: TESTED_VERSION };
  const r = run(bin, ['--version']);
  const v = parseVersion(r.stdout);
  if (r.code !== 0 || !v) return { status: 'missing', tested: TESTED_VERSION, detail: 'tenjin --version did not answer' };
  const version = `${v.core.join('.')}${v.pre ? `-${v.pre.tag}.${v.pre.n}` : ''}`;
  if (compareVersions(version, TESTED_VERSION) < 0) return { status: 'outdated', version, tested: TESTED_VERSION, bin };
  // The install path needs `--fund`, which no release before the one that carries it lists. The feature decides, not the number: a CLI whose
  // `install --help` answers without `--fund` is outdated, so the installer brings the release that has it. A help that does not answer is no evidence.
  const help = run(bin, ['install', '--help']);
  if (help.code === 0 && String(help.stdout || '').trim() && !/--fund\b/.test(String(help.stdout))) return { status: 'outdated', version, tested: TESTED_VERSION, bin, detail: 'tenjin install has no --fund' };
  // Whether the hooks-only switch exists is decided by the release number, never by a probe.
  const gate = hooksOnlyFrom();
  const hooksOnly = gate !== null && compareVersions(version, gate) >= 0;
  return { status: 'present', version, tested: TESTED_VERSION, bin, hooksOnly };
}

// ---- the hint state: missing, outdated, unfunded or ready ----------------------
// From `tenjin --version` and the read-only `tenjin balance --json`. Alpha.35 and later print the same envelope,
// {schemaVersion, command, ok, data: {balance: {atomic, usd}, ...}} (checked in the alpha.35 source and on a later
// build); a bare dollar string or number in `usd` is read too. Nothing here changes a Tenjin setting.
export function readBalance({ run = defaultRun, bin }) {
  const r = run(bin, ['balance', '--json']);
  try {
    const j = JSON.parse(r.stdout);
    const b = j && j.data && j.data.balance;
    if (j.ok === true && b) {
      if (b.atomic !== undefined) return { ok: true, atomic: BigInt(String(b.atomic)) };
      const usd = parseFloat(String(b.usd).replace(/[^0-9.]/g, ''));
      if (Number.isFinite(usd)) return { ok: true, atomic: BigInt(Math.round(usd * 1e6)) };
    }
  } catch {}
  return { ok: false, atomic: null };
}

// The live daily budget in whole dollars: a number, null when none is set, undefined when `tenjin config get sessionBudget --json` cannot be read.
// Read-only; nothing here changes a Tenjin setting.
export function readSessionBudgetUsd(opts = {}) { return readLimitUsd('sessionBudget', opts); }
// The live per-call limit in dollars (a number), null when none, undefined when unreadable. Read-only.
export function readPerCallUsd(opts = {}) { return readLimitUsd('maxAutoSpend', opts); }
function readLimitUsd(key, { run = defaultRun, bin = findTenjin() } = {}) {
  if (!bin) return undefined;
  const r = run(bin, ['config', 'get', key, '--json']);
  try {
    const j = JSON.parse(r.stdout);
    if (j.ok !== true) return undefined;
    const d = j.data || {};
    const v = d.value !== undefined ? d.value : d[key] && d[key].value;
    if (v === null || v === 'none') return null;
    const usd = parseFloat(String(v && v.usd !== undefined ? v.usd : v).replace(/[^0-9.]/g, ''));
    return Number.isFinite(usd) ? usd : undefined;
  } catch { return undefined; }
}

export function hintState({ run = defaultRun, bin = findTenjin() } = {}) {
  const t = checkTenjin({ run, bin });
  if (t.status === 'missing') return { status: 'missing', tested: TESTED_VERSION };
  if (t.status === 'outdated') return { status: 'outdated', version: t.version, tested: TESTED_VERSION };
  const b = readBalance({ run, bin: t.bin });
  // An unreadable balance is not "unfunded": the router answers for itself, so it counts as ready.
  return { status: b.ok && b.atomic === 0n ? 'unfunded' : 'ready', version: t.version, tested: TESTED_VERSION, balanceCents: b.ok ? Number(b.atomic / 10000n) : null, hooksOnly: t.hooksOnly === true };
}
