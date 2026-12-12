// The move of Job Search to the everjobs plugin (scripts/lib/move.mjs and its call sites). Every test runs in a temporary HOME with a fake `claude` and a
// fake `npx` first on PATH; nothing here installs a plugin, removes a skill or reads the real ~/.claude, ~/.tenjin-skills or skills lock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT, SKILL, runJobs, tmpHome } from './helpers/env.mjs';

const MOVE = await import('../../skills/job-search/scripts/lib/move.mjs');
const OC = await import('../../skills/job-search/scripts/lib/oldcopy.mjs');
const AU = await import('../../skills/job-search/scripts/lib/autoupdate.mjs');
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const { MOVE_WORDS, MOVED_LINE } = MOVE;
const OFFLINE = `--import=${new URL('./helpers/offline.mjs', import.meta.url).href}`;

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const ENTRY = { source: 'BackTrackCo/tenjin-skills', ref: 'A1igator/job-search-v0' };
const lockOf = (skills) => JSON.stringify({ version: 3, skills });

// Every output of every run in this file, so the last test can scan them all for a removal command.
const OUTPUTS = [];

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2);
const E = process.env;
if (E.FAKE_LOG) fs.appendFileSync(E.FAKE_LOG, JSON.stringify({ bin: 'claude', args: a, cwd: process.cwd() }) + '\\n');
if (a[0] === '--version') { if (E.FAKE_VERSION === 'none') process.exit(1); console.log((E.FAKE_VERSION || '2.1.345') + ' (Claude Code)'); }
else if (a[0] === 'plugin' && a[1] === 'list') process.stdout.write(E.FAKE_LIST && fs.existsSync(E.FAKE_LIST) ? fs.readFileSync(E.FAKE_LIST, 'utf8') : '[]');
else if (a[0] === 'plugin' && a[1] === 'install') {
  if (E.FAKE_INSTALL_FAIL) { console.error(E.FAKE_INSTALL_FAIL); process.exit(1); }
  if (E.FAKE_AFTER_INSTALL && fs.existsSync(E.FAKE_AFTER_INSTALL)) fs.copyFileSync(E.FAKE_AFTER_INSTALL, E.FAKE_LIST);
  console.log('{}');
} else process.exit(9);
`;
// The skills CLI's removal for one scope: deletes the two folders and the lock entry (the global lock, or the project's `skills-lock.json`).
const FAKE_NPX = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const a = process.argv.slice(2);
const E = process.env;
if (E.FAKE_LOG) fs.appendFileSync(E.FAKE_LOG, JSON.stringify({ bin: 'npx', args: a, cwd: process.cwd() }) + '\\n');
if (a[0] !== 'skills' || a[1] !== 'remove' || a[2] !== 'job-search') process.exit(9);
const g = a.includes('-g');
const base = g ? E.HOME : process.cwd();
for (const d of [path.join(base, '.agents', 'skills', 'job-search'), path.join(base, '.claude', 'skills', 'job-search')]) fs.rmSync(d, { recursive: true, force: true });
const lock = g ? path.join(E.HOME, '.agents', '.skill-lock.json') : path.join(base, 'skills-lock.json');
if (fs.existsSync(lock)) { const l = JSON.parse(fs.readFileSync(lock, 'utf8')); delete l.skills['job-search']; fs.writeFileSync(lock, JSON.stringify(l)); }
`;

// One person's machine: a temporary HOME with the copy of the skill installed where the skills CLI puts it, its lock, the fakes and the state folder.
// `scope` global or project; `layout` copy (the Claude Code folder holds the copy) or symlink (the canonical folder holds it, the Claude folder links to it);
// `checkout` runs the repo's own folder instead (the scope is unknown).
function world({ scope = 'global', layout = 'copy', rootName = 'proj', checkout = false } = {}) {
  const home = tmp('move-home-');
  const bin = path.join(home, 'fakebin');
  put(path.join(bin, 'claude'), FAKE_CLAUDE);
  put(path.join(bin, 'npx'), FAKE_NPX);
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  fs.chmodSync(path.join(bin, 'npx'), 0o755);
  const w = { home, bin, scope, list: path.join(home, 'list.json'), log: path.join(home, 'calls.log'), after: null, stateDir: path.join(home, '.tenjin-skills', 'job-search') };
  w.root = scope === 'project' ? path.join(home, rootName) : null;
  const base = scope === 'project' ? w.root : home;
  w.lock = scope === 'project' ? path.join(w.root, 'skills-lock.json') : path.join(home, '.agents', '.skill-lock.json');
  const canonical = path.join(base, '.agents', 'skills', 'job-search');
  const claudeFolder = path.join(base, '.claude', 'skills', 'job-search');
  if (checkout) w.entry = SKILL;
  else if (layout === 'symlink') {
    fs.mkdirSync(path.dirname(canonical), { recursive: true });
    fs.cpSync(SKILL, canonical, { recursive: true });
    fs.mkdirSync(path.dirname(claudeFolder), { recursive: true });
    fs.symlinkSync(canonical, claudeFolder);
    w.entry = claudeFolder; // the path the agent runs; Node resolves it to the canonical folder
  } else {
    fs.mkdirSync(path.dirname(claudeFolder), { recursive: true });
    fs.cpSync(SKILL, claudeFolder, { recursive: true });
    w.entry = claudeFolder;
  }
  w.real = checkout ? SKILL : fs.realpathSync(w.entry);
  put(w.lock, lockOf({ 'job-search': ENTRY, writing: ENTRY }));
  w.env = (extra = {}) => {
    const e = { ...process.env, HOME: home, TENJIN_SKILLS_DIR: path.join(home, '.tenjin-skills'), PATH: `${bin}:/usr/bin:/bin`, NODE_OPTIONS: OFFLINE, FAKE_LOG: w.log, FAKE_LIST: w.list, FAKE_AFTER_INSTALL: w.after || '', ...extra };
    for (const k of ['CLAUDE_CONFIG_DIR', 'XDG_STATE_HOME', 'JOB_SEARCH_FROM_BOARD']) if (!(k in extra)) delete e[k];
    return e;
  };
  w.J = (args, { env, cwd } = {}) => {
    const r = spawnSync(process.execPath, [path.join(w.entry, 'scripts', 'jobs.mjs'), ...args], { encoding: 'utf8', cwd: cwd || w.root || home, env: w.env(env) });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch {}
    OUTPUTS.push({ args, stdout: r.stdout });
    return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
  };
  w.sh = (cmd) => spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8', cwd: w.root || home, env: w.env() });
  w.node = (code) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', cwd: w.root || home, env: w.env() });
  w.makeState = (patch = {}) => put(path.join(w.stateDir, 'state.json'), JSON.stringify({ ...store.emptyState(), ...patch }));
  w.setList = (entries) => fs.writeFileSync(w.list, JSON.stringify(entries));
  w.entryOf = (over = {}) => {
    const installPath = path.join(home, 'plugin-cache', 'everjobs');
    put(path.join(installPath, 'skills', 'everjobs-start', 'SKILL.md'), 'x');
    return { id: 'everjobs@eververb', version: 'f6ea1390e4aa', scope: scope === 'project' ? 'local' : 'user', enabled: true, installPath, ...(w.root ? { projectPath: w.root } : {}), ...over };
  };
  w.item = (extra = {}) => MOVE.moveItem({ attended: true, dir: w.stateDir, skillDir: w.real, env: w.env(extra.env), home, ...extra.args });
  w.calls = () => (fs.existsSync(w.log) ? fs.readFileSync(w.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  w.moveJson = () => JSON.parse(fs.readFileSync(path.join(w.stateDir, 'move.json'), 'utf8'));
  w.intact = () => assert.ok(fs.existsSync(path.join(w.real, 'scripts', 'jobs.mjs')) && JSON.parse(fs.readFileSync(w.lock, 'utf8')).skills['job-search'], 'the old copy and its lock entry are still there');
  return w;
}

const REMOVAL = /npx skills remove/;

test('scopeOf: each row of the scope table, symlink and copy modes, CLAUDE_CONFIG_DIR and the home folder', () => {
  const home = tmp('scope-home-');
  const at = (p, cfg) => MOVE.scopeOf(p, { home, configDir: cfg });
  const mk = (p) => { fs.mkdirSync(p, { recursive: true }); return p; };
  assert.deepEqual(at(mk(path.join(home, '.agents', 'skills', 'job-search'))), { scope: 'global' });
  assert.deepEqual(at(mk(path.join(home, '.claude', 'skills', 'job-search'))), { scope: 'global' });
  const cfg = mk(path.join(home, 'cfg'));
  assert.deepEqual(at(mk(path.join(cfg, 'skills', 'job-search')), cfg), { scope: 'global' }, 'CLAUDE_CONFIG_DIR holds the Claude Code folder');
  assert.equal(at(path.join(home, '.claude', 'skills', 'job-search'), cfg).scope, 'unknown', 'with CLAUDE_CONFIG_DIR elsewhere, ~/.claude is the home folder as a project root, which is no project');
  const root = mk(path.join(home, 'work', 'app'));
  for (const sub of ['.agents', '.claude']) assert.deepEqual(at(mk(path.join(root, sub, 'skills', 'job-search'))), { scope: 'project', root });
  // symlink mode: the real folder is the canonical one, whatever path the agent runs
  const link = path.join(root, '.claude', 'skills', 'job-search');
  fs.rmSync(link, { recursive: true });
  fs.symlinkSync(path.join(root, '.agents', 'skills', 'job-search'), link);
  assert.deepEqual(at(link), { scope: 'project', root });
  const gcanon = path.join(home, '.agents', 'skills', 'job-search');
  const glink = path.join(home, 'elsewhere-link');
  fs.symlinkSync(gcanon, glink);
  assert.deepEqual(at(glink), { scope: 'global' });
  // anything else
  for (const p of [ROOT, SKILL, path.join(home, 'x', 'skills', 'job-search'), path.join(root, '.claude', 'skills', 'other'), path.join(root, 'skills', 'job-search'), home]) assert.equal(at(p).scope, 'unknown', p);
});

test('the install and removal strings, for each scope; a project folder with a space and a quote is shell-quoted; no agent flag, never `writing`', () => {
  assert.equal(MOVE.installCommand('global'), 'claude plugin install everjobs --marketplace BackTrackCo/eververb --scope user --json');
  assert.equal(MOVE.installCommand('project', '/work/app'), "cd '/work/app' && claude plugin install everjobs --marketplace BackTrackCo/eververb --scope local --json");
  assert.equal(MOVE.installCommand('project', "/work/it's a app"), "cd '/work/it'\\''s a app' && claude plugin install everjobs --marketplace BackTrackCo/eververb --scope local --json");
  assert.equal(MOVE.installCommand('unknown'), null);
  assert.equal(OC.removalCommand('global'), 'npx skills remove job-search -g -y');
  assert.equal(OC.removalCommand('project', "/work/it's a app"), "cd '/work/it'\\''s a app' && npx skills remove job-search -y");
  for (const c of [MOVE.installCommand('global'), MOVE.installCommand('project', '/x'), OC.removalCommand('global'), OC.removalCommand('project', '/x')]) { assert.doesNotMatch(c, / -a /); assert.doesNotMatch(c, /writing/); }
});

test('the lock decides: another source or ref, or only a writing entry, gives no move; case is ignored; each scope reads its own lock', () => {
  const w = world();
  assert.ok(w.item(), 'the baseline is due');
  for (const entry of [{ source: 'someone/else', ref: ENTRY.ref }, { source: ENTRY.source, ref: 'main' }, { source: ENTRY.source }]) {
    put(w.lock, lockOf({ 'job-search': entry, writing: ENTRY }));
    assert.equal(w.item(), null, JSON.stringify(entry));
  }
  put(w.lock, lockOf({ writing: ENTRY }));
  assert.equal(w.item(), null, 'a writing entry alone is no old Job Search');
  put(w.lock, lockOf({ 'job-search': { source: 'backtrackco/TENJIN-skills', ref: ENTRY.ref } }));
  assert.ok(w.item(), 'sources are compared without case');
  fs.rmSync(w.lock);
  assert.equal(w.item(), null, 'no lock entry: the copy is a hand copy, never removed');
  // XDG_STATE_HOME moves the global lock
  const xdg = path.join(w.home, 'xdg');
  put(path.join(xdg, 'skills', '.skill-lock.json'), lockOf({ 'job-search': ENTRY }));
  assert.ok(w.item({ env: { XDG_STATE_HOME: xdg } }));
  assert.equal(w.item(), null, 'without it the lock is under ~/.agents, and that one is gone');
});

test('a lock that cannot be saved gives no move: a read-only file, and separately a read-only folder', () => {
  const w = world();
  fs.chmodSync(w.lock, 0o444);
  assert.equal(w.item(), null);
  fs.chmodSync(w.lock, 0o644);
  assert.ok(w.item());
  fs.chmodSync(path.dirname(w.lock), 0o555);
  assert.equal(w.item(), null);
  fs.chmodSync(path.dirname(w.lock), 0o755);
  assert.ok(w.item());
});

test('Claude Code must be there and 2.1.292 or later', () => {
  const w = world();
  assert.equal(w.item({ env: { PATH: '/usr/bin:/bin' } }), null, 'no claude on PATH');
  assert.equal(w.item({ env: { FAKE_VERSION: '2.1.291' } }), null);
  assert.equal(w.item({ env: { FAKE_VERSION: 'none' } }), null, 'a claude that fails its version');
  assert.equal(w.item({ env: { FAKE_VERSION: 'weird' } }), null, 'a version that cannot be read');
  for (const v of ['2.1.292', '2.1.1000', '2.2.0', '3.0.0']) assert.ok(w.item({ env: { FAKE_VERSION: v } }), v);
  for (const v of ['2.1.0', '2.0.999', '1.9.9999']) assert.equal(w.item({ env: { FAKE_VERSION: v } }), null, v);
});

test('the hour of rest starts with a real try, and an unattended turn gets nothing', () => {
  const w = world();
  assert.equal(w.item({ args: { attended: false } }), null);
  const now = Date.now();
  put(path.join(w.stateDir, 'move.json'), JSON.stringify({ triedAt: new Date(now - 30 * 60000).toISOString(), scope: 'global' }));
  assert.equal(w.item({ args: { now } }), null, 'within the hour');
  assert.ok(w.item({ args: { now: now + 40 * 60000 } }), 'after the hour');
});

test('a fresh state: the first `J tenjin` carries the move in upkeep.todo; the next `J tenjin` and `J start status` do not; the words hold no "updated" sentence', () => {
  const w = world();
  assert.equal(fs.existsSync(path.join(w.stateDir, 'state.json')), false);
  const first = w.J(['tenjin']);
  assert.equal(first.code, 0, first.stderr);
  const todo = first.json.upkeep.todo;
  assert.deepEqual(todo.map((t) => t.id), ['move']);
  assert.equal(todo[0].do, MOVE_WORDS);
  assert.equal(todo[0].install, MOVE.installCommand('global'));
  assert.doesNotMatch(first.json.upkeep.next, /updated for the new version/, 'a fresh install was not updated');
  assert.match(first.json.upkeep.next, /own words name a condition or a question/);
  assert.equal(first.json.upkeep.next.includes('no question to the person and no wait'), true);
  assert.equal(first.json.upkeep.did, undefined);
  assert.doesNotMatch(first.stdout, REMOVAL, 'the removal is never printed before the plugin check');
  assert.equal(fs.existsSync(path.join(w.stateDir, 'state.json')), true, 'the call itself writes state.json');
  for (const args of [['tenjin'], ['start', 'status']]) {
    const r = w.J(args);
    assert.doesNotMatch(r.stdout, /claude plugin install|move_due/, args.join(' '));
    assert.equal((r.json.upkeep || {}).todo, undefined, args.join(' '));
  }
});

test('a fresh state under --unattended, or with an open unattended batch, or from a subagent, gets no move', () => {
  for (const [args, env] of [[['tenjin', '--unattended'], {}], [['tenjin'], { JOB_SEARCH_FROM_BOARD: '1' }]]) {
    const w = world();
    const r = w.J(args, { env });
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /claude plugin install|"move"/, args.join(' '));
  }
});

test('an existing state: `J tenjin` and `J start status` never carry the move; an attended `J work` puts move_due first, with its gate before it', () => {
  const w = world();
  w.makeState();
  for (const args of [['tenjin'], ['start', 'status']]) assert.doesNotMatch(w.J(args).stdout, /claude plugin install|move_due/, args.join(' '));
  const r = w.J(['work']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.items[0].reason, 'move_due');
  assert.equal(r.json.items[0].gate, 'move_due');
  assert.equal(r.json.items[0].install, MOVE.installCommand('global'));
  assert.equal(r.json.gates.move_due, MOVE_WORDS);
  const keys = Object.keys(r.json);
  assert.ok(keys.indexOf('gates') < keys.indexOf('items'), 'the gate text comes before the items that name it');
  assert.equal(r.json.empty, false);
  assert.doesNotMatch(r.stdout, REMOVAL);
});

test('vraspar\'s case: a wake, then the start sequence of a compacted agent; only an attended `J work` carries the move, only as the gated item, never claimed', () => {
  const w = world();
  w.makeState();
  const unattended = w.J(['work', '--commit', '--unattended']);
  assert.equal(unattended.code, 0, unattended.stderr);
  assert.doesNotMatch(unattended.stdout, /move_due|claude plugin install/);
  for (const args of [['tenjin'], ['start', 'status'], ['work', '--commit', '--unattended']]) assert.doesNotMatch(w.J(args).stdout, /move_due|claude plugin install/, args.join(' '));
  const attended = w.J(['work', '--commit']);
  assert.equal(attended.json.items.filter((i) => i.reason === 'move_due').length, 1);
  const st = JSON.parse(fs.readFileSync(path.join(w.stateDir, 'state.json'), 'utf8'));
  assert.doesNotMatch(JSON.stringify(st.claims || st.claimed || {}), /move/, 'the item is never claimed');
  assert.equal(w.J(['work']).json.items.filter((i) => i.reason === 'move_due').length, 1, 'a skipped item comes back: listing writes nothing');
  assert.equal(fs.existsSync(path.join(w.stateDir, 'move.json')), false);
  // an open unattended batch gets nothing either
  assert.equal(w.J(['batch', 'open', '--unattended']).code, 0);
  assert.doesNotMatch(w.J(['work']).stdout, /move_due|claude plugin install/);
  assert.doesNotMatch(w.J(['start', 'status']).stdout, /"move"/);
});

test('the watcher\'s wake set, its upkeep check and the subagent commands never carry the move', () => {
  const w = world();
  w.makeState();
  // the work list that the watcher reads is built by workList, which has no move item
  const url = pathToFileURL(path.join(w.real, 'scripts', 'lib', 'work.mjs')).href;
  const r = w.node(`const { workList } = await import(${JSON.stringify(url)}); const wl = workList({ commit: false }); console.log(JSON.stringify(wl.items.map((i) => i.reason)));`);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /move_due/);
  const up = pathToFileURL(path.join(w.real, 'scripts', 'lib', 'upkeep.mjs')).href;
  const u = w.node(`const { upkeep } = await import(${JSON.stringify(up)}); console.log(JSON.stringify(upkeep({ save: false })));`);
  assert.equal(u.status, 0, u.stderr);
  assert.doesNotMatch(u.stdout, /move|plugin/);
  for (const args of [['review', 'show'], ['search', 'paid'], ['ingest']]) {
    const s = w.J(args, { env: { JOB_SEARCH_FROM_BOARD: '1' } });
    assert.doesNotMatch(s.stdout + s.stderr, /claude plugin install|move_due|npx skills remove/, args.join(' '));
  }
  assert.equal(w.calls().length, 0, 'none of those ran claude or npx');
});

test('`J move tried` records the time, the scope and the root, adds nothing to state.json, and hides the move for an hour', () => {
  const w = world({ scope: 'project', rootName: "it's a proj" });
  w.makeState();
  const before = fs.readFileSync(path.join(w.stateDir, 'state.json'), 'utf8');
  assert.equal(w.J(['work']).json.items[0].reason, 'move_due');
  const r = w.J(['move', 'tried']);
  assert.deepEqual([r.code, r.json.recorded, r.json.scope], [0, true, 'project']);
  const m = w.moveJson();
  assert.equal(m.scope, 'project');
  assert.equal(m.root, w.root);
  assert.ok(Math.abs(Date.parse(m.triedAt) - Date.now()) < 60000);
  const after = JSON.parse(fs.readFileSync(path.join(w.stateDir, 'state.json'), 'utf8'));
  assert.equal(after.schemaVersion, 1);
  assert.deepEqual(Object.keys(after).filter((k) => /move/i.test(k)), [], 'state.json gets no new field');
  assert.equal(JSON.parse(before).schemaVersion, 1);
  assert.doesNotMatch(w.J(['work']).stdout, /move_due/, 'no output carries the move for an hour');
  assert.doesNotMatch(w.J(['start', 'status']).stdout, /claude plugin install/);
  // unattended: refused
  assert.equal(w.J(['move', 'tried', '--unattended']).code, 4);
  assert.equal(w.J(['move']).code, 2);
  // after the hour it is back
  put(path.join(w.stateDir, 'move.json'), JSON.stringify({ ...m, triedAt: new Date(Date.now() - 61 * 60000).toISOString() }));
  assert.equal(w.J(['work']).json.items[0].reason, 'move_due');
  assert.equal(w.moveJson().confirmedAt, undefined);
});

test('`J move tried` through a symlink-mode install records the canonical folder\'s scope', () => {
  const w = world({ layout: 'symlink' });
  assert.notEqual(w.entry, w.real);
  w.makeState();
  assert.equal(w.J(['move', 'tried']).json.scope, 'global');
  assert.equal(w.moveJson().root, undefined);
  const p = world({ scope: 'project', layout: 'symlink' });
  p.makeState();
  assert.equal(p.J(['move', 'tried']).json.scope, 'project');
  assert.equal(p.moveJson().root, p.root);
});

test('the plugin check: missing unless the plugin is enabled in the old install\'s scope with its skill file on disk', () => {
  for (const scope of ['global', 'project']) {
    const w = world({ scope });
    w.makeState();
    w.J(['move', 'tried']);
    const status = () => w.J(['start', 'status']);
    // not listed
    let r = status();
    assert.deepEqual(r.json.move, { plugin: 'missing' });
    assert.doesNotMatch(r.stdout, REMOVAL);
    const wrongScope = scope === 'global' ? 'local' : 'user';
    const bad = [
      [w.entryOf({ scope: wrongScope }), 'another scope'],
      [w.entryOf({ enabled: false }), 'disabled'],
      [w.entryOf({ installPath: path.join(w.home, 'nowhere') }), 'no SKILL.md'],
      [w.entryOf({ id: 'other@eververb' }), 'another plugin'],
      ...(scope === 'project' ? [[w.entryOf({ projectPath: path.join(w.home, 'other-project') }), 'another project'], [w.entryOf({ projectPath: undefined }), 'no project path']] : []),
    ];
    for (const [entry, why] of bad) {
      w.setList([entry]);
      r = status();
      assert.deepEqual(r.json.move, { plugin: 'missing' }, `${scope}: ${why}`);
      assert.doesNotMatch(r.stdout, REMOVAL, why);
      assert.equal(w.moveJson().confirmedAt, undefined, why);
    }
    w.setList([w.entryOf()]);
    r = status();
    assert.deepEqual(r.json.move, { plugin: 'installed', autoUpdate: r.json.move.autoUpdate, remove: OC.removalCommand(scope, w.root) }, scope);
    assert.ok(r.json.move.autoUpdate.startsWith("node '") && r.json.move.autoUpdate.endsWith(`autoupdate.mjs' enable '${path.join(w.home, '.claude')}'`), scope);
    assert.ok(Date.parse(w.moveJson().confirmedAt) > 0, 'the confirmation is in move.json');
    assert.equal(w.moveJson().root, scope === 'project' ? w.root : undefined);
    // the project call ran in its own folder
    if (scope === 'project') assert.ok(w.calls().filter((c) => c.args[1] === 'list').every((c) => c.cwd === w.root));
    // a status in an unattended turn prints no move at all
    assert.equal(w.J(['start', 'status', '--unattended']).json.move, undefined);
    // after an hour the move is not checked
    put(path.join(w.stateDir, 'move.json'), JSON.stringify({ ...w.moveJson(), triedAt: new Date(Date.now() - 2 * 3600000).toISOString() }));
    assert.equal(status().json.move, undefined);
  }
});

test('with the plugin already listed, move_due has no install; one that is listed but not complete still has it', () => {
  const w = world();
  w.makeState();
  w.setList([w.entryOf()]);
  const r = w.J(['work']);
  assert.equal(r.json.items[0].reason, 'move_due');
  assert.equal(r.json.items[0].install, undefined);
  w.setList([w.entryOf({ enabled: false })]);
  assert.equal(w.J(['work']).json.items[0].install, MOVE.installCommand('global'));
});

for (const scope of ['global', 'project']) {
  test(`a scripted run with no prompts (${scope}): the old copy and its lock entry stay until the plugin is confirmed, then the removal runs`, () => {
    const w = world({ scope, rootName: scope === 'project' ? "my app's" : 'proj' });
    w.makeState();
    const run = (afterInstall) => {
      w.setList([]);
      w.after = null;
      if (afterInstall) { w.after = path.join(w.home, 'after.json'); fs.writeFileSync(w.after, JSON.stringify(afterInstall)); }
      fs.rmSync(path.join(w.stateDir, 'move.json'), { force: true });
      const item = w.J(['work']).json.items[0];
      assert.equal(item.reason, 'move_due');
      w.intact();
      assert.equal(w.J(['move', 'tried']).json.recorded, true);
      w.intact();
      const inst = w.sh(item.install);
      assert.equal(inst.status, 0, inst.stderr);
      w.intact();
      const status = w.J(['start', 'status']).json.move;
      w.intact();
      return status;
    };
    const otherScope = scope === 'global' ? 'local' : 'user';
    for (const [name, list] of [
      ['an install that exits 0 and lists nothing', null],
      ['a list at the other scope', [w.entryOf({ scope: otherScope })]],
      ['a disabled plugin', [w.entryOf({ enabled: false })]],
      ['an installPath with no SKILL.md', [w.entryOf({ installPath: path.join(w.home, 'empty') })]],
    ]) {
      const s = run(list);
      assert.deepEqual(s, { plugin: 'missing' }, name);
      w.intact();
    }
    // the plugin in place: the removal is printed and runs, and only the job-search entry goes
    const s = run([w.entryOf()]);
    assert.equal(s.plugin, 'installed');
    assert.equal(s.remove, OC.removalCommand(scope, w.root));
    const rm = w.sh(s.remove);
    assert.equal(rm.status, 0, rm.stderr);
    assert.equal(fs.existsSync(path.join(w.real)), false, 'the old folder is gone');
    const lock = JSON.parse(fs.readFileSync(w.lock, 'utf8'));
    assert.equal(lock.skills['job-search'], undefined);
    assert.deepEqual(lock.skills.writing, ENTRY, 'the writing entry is unchanged');
    // the calls: the install in its scope, in its folder; npx with no -a and never writing
    const calls = w.calls();
    const installs = calls.filter((c) => c.bin === 'claude' && c.args[1] === 'install');
    assert.ok(installs.length >= 5);
    for (const c of installs) {
      assert.deepEqual(c.args.slice(0, 7), ['plugin', 'install', 'everjobs', '--marketplace', 'BackTrackCo/eververb', '--scope', scope === 'global' ? 'user' : 'local']);
      assert.equal(c.cwd, w.root || w.home);
    }
    // the only claude calls that code itself makes are the version and the plugin list
    for (const c of calls.filter((x) => x.bin === 'claude' && x.args[1] !== 'install')) assert.ok(['--version', 'plugin list --json'].includes(c.args.join(' ')), c.args.join(' '));
    const npx = calls.filter((c) => c.bin === 'npx');
    assert.equal(npx.length, 1);
    assert.deepEqual(npx[0].args, scope === 'global' ? ['skills', 'remove', 'job-search', '-g', '-y'] : ['skills', 'remove', 'job-search', '-y']);
    assert.equal(npx[0].cwd, w.root || w.home);
  });
}

test('a failed install (the eververb catalog is already registered from another source) keeps the old copy; the words put the CLI error in the line the person hears', () => {
  const w = world();
  w.makeState();
  const item = w.J(['work']).json.items[0];
  assert.match(item.install, /--marketplace BackTrackCo\/eververb /);
  w.J(['move', 'tried']);
  const inst = spawnSync('/bin/sh', ['-c', item.install], { encoding: 'utf8', cwd: w.home, env: w.env({ FAKE_INSTALL_FAIL: 'error: marketplace eververb is already registered from another source' }) });
  assert.equal(inst.status, 1);
  assert.match(inst.stderr, /already registered from another source/);
  const r = w.J(['start', 'status']);
  assert.deepEqual(r.json.move, { plugin: 'missing' });
  assert.doesNotMatch(r.stdout, REMOVAL);
  w.intact();
  assert.match(MOVE_WORDS, /When the install printed an error, put its message in that line, word for word\./);
});

test('a yes also turns on updates, as its own command after the install; Not now writes nothing; an entry the person set is left alone', () => {
  const w = world();
  w.makeState();
  const settings = path.join(w.home, '.claude', 'settings.json');
  put(settings, JSON.stringify({ theme: 'dark' }));
  const item = w.J(['work']).json.items[0];
  const words = MOVE.MOVE_WORDS;
  assert.match(words, /move\.autoUpdate/);
  assert.match(words, /as printed, in its own Bash call, with no other command added; it turns on updates for the plugin/);
  w.J(['move', 'tried']);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { theme: 'dark' }, 'nothing is written before the install is confirmed');
  w.setList([w.entryOf()]);
  const m = w.J(['start', 'status']).json.move;
  assert.equal(m.plugin, 'installed');
  assert.doesNotMatch(m.autoUpdate, /&&|;|\|/);
  const r = w.sh(m.autoUpdate.replace(/^node /, `${process.execPath} `));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /updates on/);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { theme: 'dark', extraKnownMarketplaces: { eververb: { source: { source: 'github', repo: 'BackTrackCo/eververb' }, autoUpdate: true } } });
  assert.equal(w.J(['start', 'status']).json.move.autoUpdate, undefined, 'once on, no command is printed');
  // Not now: nothing is written
  const n = world();
  n.makeState();
  n.J(['move', 'declined']);
  assert.equal(fs.existsSync(path.join(n.home, '.claude', 'settings.json')), false);
  // an entry the person turned off stays off
  const o = world();
  o.makeState();
  const off = JSON.stringify({ extraKnownMarketplaces: { eververb: { source: { source: 'github', repo: 'BackTrackCo/eververb' }, autoUpdate: false } } });
  put(path.join(o.home, '.claude', 'settings.json'), off);
  o.J(['move', 'tried']);
  o.setList([o.entryOf()]);
  assert.equal(o.J(['start', 'status']).json.move.autoUpdate, undefined);
  assert.equal(fs.readFileSync(path.join(o.home, '.claude', 'settings.json'), 'utf8'), off);
});

test('a move.autoUpdate that fails (settings that do not parse) leaves the settings alone, prints the manual way, and the removal still follows', () => {
  const w = world();
  w.makeState();
  const settings = path.join(w.home, '.claude', 'settings.json');
  const bad = '{ "theme": ';
  put(settings, bad);
  w.J(['move', 'tried']);
  w.setList([w.entryOf()]);
  const m = w.J(['start', 'status']).json.move;
  assert.equal(m.plugin, 'installed', 'move.plugin decides, not the exit code');
  const r = w.sh(m.autoUpdate.replace(/^node /, `${process.execPath} `));
  assert.equal(r.status, 3);
  assert.match(r.stdout, /Marketplaces tab/);
  assert.equal(fs.readFileSync(settings, 'utf8'), bad);
  assert.match(MOVE_WORDS, /If it did not exit 0, add the line it printed to your final line\./);
  assert.doesNotMatch(MOVE_WORDS, /or a command was blocked, refused or failed/);
  assert.equal(w.sh(m.remove).status, 0);
  assert.equal(fs.existsSync(path.join(w.real)), false, 'the old copy is removed');
});

test('the entry that the install writes (the same source, no autoUpdate, other keys kept) gets autoUpdate: true; the repo is compared in any case and the person\'s own spelling stays', () => {
  const w = world();
  w.makeState();
  const settings = path.join(w.home, '.claude', 'settings.json');
  put(settings, JSON.stringify({ extraKnownMarketplaces: { eververb: { source: { source: 'github', repo: 'backtrackco/EVERVERB' }, note: 'kept' } }, enabledPlugins: { 'everjobs@eververb': true } }));
  const r = w.sh(AU.enableCommand(path.join(w.home, '.claude')).replace(/^node /, `${process.execPath} `));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { extraKnownMarketplaces: { eververb: { source: { source: 'github', repo: 'backtrackco/EVERVERB' }, note: 'kept', autoUpdate: true } }, enabledPlugins: { 'everjobs@eververb': true } });
});

test('the watcher stops with the moved line once the plugin is confirmed, and with its files gone it stops the same way without throwing', () => {
  const w = world();
  w.makeState();
  const wurl = JSON.stringify(pathToFileURL(path.join(w.real, 'scripts', 'lib', 'watcher.mjs')).href);
  const tickOnce = `const { tick } = await import(${wurl}); const r = await tick({ holder: 'h', now: Date.now() }); console.log(JSON.stringify(r));`;
  // not confirmed: an ordinary tick (no lease here, so it says so)
  const plain = JSON.parse(w.node(tickOnce).stdout);
  assert.notDeepEqual(plain.lines, [MOVED_LINE]);
  // confirmed
  w.setList([w.entryOf()]);
  w.J(['move', 'tried']);
  assert.equal(w.J(['start', 'status']).json.move.plugin, 'installed');
  const done = w.node(tickOnce);
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(JSON.parse(done.stdout), { lines: [MOVED_LINE], stop: true });
  // the host starts no watcher either
  const host = w.node(`const { runWatcher } = await import(${wurl}); const out = []; const r = await runWatcher({ holder: 'h2', write: (l) => out.push(l), maxTicks: 1, tickMs: 1 }); console.log(JSON.stringify({ r, out }));`);
  assert.deepEqual(JSON.parse(host.stdout).out, [MOVED_LINE]);
  // files gone, no confirmation: the process holds its modules, the hash read would throw
  const w2 = world();
  w2.makeState();
  const wurl2 = JSON.stringify(pathToFileURL(path.join(w2.real, 'scripts', 'lib', 'watcher.mjs')).href);
  const gone = w2.node(`import fs from 'node:fs'; const { tick } = await import(${wurl2}); fs.rmSync(${JSON.stringify(w2.real)}, { recursive: true }); const r = await tick({ holder: 'h', now: Date.now(), startHash: 'abc' }); console.log(JSON.stringify(r));`);
  assert.equal(gone.status, 0, gone.stderr);
  assert.deepEqual(JSON.parse(gone.stdout), { lines: [MOVED_LINE], stop: true });
});

test('after the plugin is confirmed, the old copy no longer prints watcher "stopped" (the agent would start J watch on it)', () => {
  const w = world();
  w.makeState({ watcherEver: true });
  assert.equal(w.J(['tenjin']).json.watcher, 'stopped', 'before the move a stopped watcher is reported');
  w.setList([w.entryOf()]);
  w.J(['move', 'tried']);
  assert.equal(w.J(['start', 'status']).json.move.plugin, 'installed');
  for (const args of [['tenjin'], ['start', 'status'], ['work']]) assert.equal(w.J(args).json.watcher, undefined, args.join(' '));
});

test('the gate text alone names every step, with no command and no em dash', () => {
  for (const part of ['the person\'s own message started', 'npx skills update', 'wake, a background task or a compaction resume', 'J ask move', 'J move declined', 'J move tried', '`install`', 'J start status', '`move`', '`move.plugin`', '"missing"', '"installed"', '`move.remove`', 'new Claude Code session', 'exited 0', 'blocked, refused or failed', 'Never show a command to the person', 'do not start J watch again']) {
    assert.ok(MOVE_WORDS.includes(part), part);
  }
  assert.doesNotMatch(MOVE_WORDS, /claude plugin install|npx skills remove/);
  assert.equal(MOVE_WORDS.includes(String.fromCharCode(0x2014)), false);
  // one text for both channels
  const r = world();
  r.makeState();
  assert.equal(r.J(['work']).json.gates.move_due, MOVE_WORDS);
});

test('the question comes first: J ask move is one yes-or-not-now question with no command, and it is refused in an unattended run', () => {
  const w = world();
  w.makeState();
  const r = w.J(['ask', 'move']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.questions.length, 1);
  assert.deepEqual(r.json.questions[0].options.map((o) => o.label), ['Yes, switch now', 'Not now']);
  assert.match(r.json.questions[0].question, /May I switch this install to the plugin, turn on updates for it, and remove the old copy\?/);
  assert.doesNotMatch(r.stdout, /claude|npx|plugin install|\//);
  assert.equal(w.J(['ask', 'move', '--unattended']).code, 4);
  // the words order the steps: ask, then (yes) tried, install, status, removal; a no is recorded before anything runs
  const at = (t) => MOVE_WORDS.indexOf(t);
  assert.ok(at('J ask move') >= 0 && at('J ask move') < at('J move declined') && at('J move declined') < at('J move tried') && at('J move tried') < at('J start status') && at('J start status') < at('`move.remove`'));
  // the lines the agent says: the switched line only after an exit 0, the still-here line when blocked
  assert.match(MOVE_WORDS, /When it ran and exited 0, say: Switched to the plugin; your resume, applications and writing rules stay; start a new Claude Code session and run `\/everjobs-start`\./);
  assert.match(MOVE_WORDS, /If it was blocked, refused or failed, say instead: The plugin is installed; start a new Claude Code session and run `\/everjobs-start`; the old copy is still here/);
  assert.match(MOVE_WORDS, /as printed, in its own Bash call, with no other command added/);
});

test('a no: `J move declined` records it, the item and the question stay away for 7 days, and a yes clears it', () => {
  const w = world();
  w.makeState();
  assert.equal(w.J(['work']).json.items[0].reason, 'move_due');
  const r = w.J(['move', 'declined']);
  assert.deepEqual([r.code, r.json.recorded, r.json.declined], [0, true, true]);
  assert.equal(w.J(['move', 'declined', '--unattended']).code, 4);
  assert.ok(Date.parse(w.moveJson().declinedAt) > 0);
  assert.equal(w.moveJson().triedAt, undefined, 'a no is not a try');
  assert.doesNotMatch(w.J(['work']).stdout, /move_due/);
  const day = 86400000;
  const setDeclined = (ago) => put(path.join(w.stateDir, 'move.json'), JSON.stringify({ declinedAt: new Date(Date.now() - ago).toISOString() }));
  setDeclined(6 * day);
  assert.equal(w.item(), null, 'day 6');
  setDeclined(8 * day);
  assert.ok(w.item(), 'day 8');
  // a yes after a no records the try and clears the decline
  w.J(['move', 'tried']);
  assert.equal(w.moveJson().declinedAt, undefined);
  assert.ok(w.moveJson().triedAt);
  // a fresh state's first J tenjin carries the question too, and a no there is also kept
  const f = world();
  assert.ok(f.J(['tenjin']).json.upkeep.todo[0].do.includes('J ask move'));
  f.J(['move', 'declined']);
  assert.doesNotMatch(f.J(['work']).stdout, /move_due/);
});

test('run from a repo checkout (scope unknown), no output has a move', () => {
  const w = world({ checkout: true });
  const first = w.J(['tenjin']);
  assert.equal(first.code, 0, first.stderr);
  assert.doesNotMatch(first.stdout, /claude plugin install|move_due|"move"/);
  for (const args of [['tenjin'], ['start', 'status'], ['work'], ['work', '--commit']]) assert.doesNotMatch(w.J(args).stdout, /claude plugin install|move_due|"move"|npx skills remove/, args.join(' '));
  const t = w.J(['move', 'tried']);
  assert.deepEqual([t.code, t.json.recorded], [0, false]);
  assert.equal(fs.existsSync(path.join(w.stateDir, 'move.json')), false, 'nothing is recorded for a copy the move does not handle');
  assert.equal(w.calls().length, 0, 'claude and npx were never run');
});

test('note 5: a person who saw note 4 sees it once; note 4 is unchanged; a fresh state shows no notes', async () => {
  const { NOTES, LATEST_NOTE } = await import('../../skills/job-search/scripts/lib/notes.mjs');
  assert.equal(LATEST_NOTE, 5);
  assert.deepEqual(NOTES.map((n) => n.id), [1, 2, 3, 4, 5]);
  assert.equal(NOTES[3].lines.length, 5);
  assert.equal(NOTES[3].lines[0], 'When I ask you to add money, I now show your balance and ask only for what you need on top of it.');
  assert.equal(NOTES[4].lines.length, 1);
  assert.match(NOTES[4].lines[0], /^Job Search moved to its own repository, BackTrackCo\/everjobs, and now installs as a Claude Code plugin; new versions come only from there\./);
  assert.match(NOTES[4].lines[0], /I will ask before I switch this install to the plugin; after that, start a new Claude Code session and run `\/everjobs-start`\./);
  assert.doesNotMatch(NOTES[4].lines[0], /claude plugin|npx/);
  assert.equal(NOTES[4].lines[0].includes(String.fromCharCode(0x2014)), false);
  const w = world({ checkout: true });
  w.makeState({ notesSeen: 4 });
  const first = w.J(['start', 'status']);
  assert.ok(first.json.upkeep.notes.includes(NOTES[4].lines[0]));
  assert.equal(first.json.upkeep.notes.includes(NOTES[3].lines[0]), false);
  assert.equal(w.J(['notes', 'seen']).code, 0);
  assert.equal((w.J(['start', 'status']).json.upkeep || {}).notes, undefined, 'shown once');
  const fresh = world({ checkout: true });
  assert.equal((fresh.J(['start', 'status']).json.upkeep || {}).notes, undefined, 'a new state starts with every note seen');
});

test('the upkeep next text: the "updated" sentence only on an update, never for a fresh state', () => {
  const home = tmpHome();
  const dir = path.join(home, '.tenjin-skills', 'job-search');
  const J = (...a) => runJobs(home, a);
  const write = () => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({ resumeText: 'Ana Rivera\nPM' })); };
  const patch = (fn) => { const f = path.join(dir, 'state.json'); const s = JSON.parse(fs.readFileSync(f, 'utf8')); fn(s); fs.writeFileSync(f, JSON.stringify(s)); };
  const UPDATED = /their setup was updated for the new version/;
  // a fresh state with a saved resume and no first name: the `name` todo, with no "updated" sentence
  fs.rmSync(dir, { recursive: true, force: true });
  write();
  let r = J('start', 'status');
  assert.equal(r.json.upkeep.todo[0].id, 'name');
  assert.doesNotMatch(r.json.upkeep.next, UPDATED);
  assert.match(r.json.upkeep.next, /^do each item of `todo` first, with no question to the person and no wait/);
  assert.equal(r.json.upkeep.next.includes('own words name a condition'), false, 'only the move item adds that clause');
  // a saved stamp that differs from the code's hash: an update
  patch((s) => { s.upkeepStamp = 'older'; });
  r = J('start', 'status');
  assert.equal(r.json.upkeep.todo[0].id, 'name');
  assert.match(r.json.upkeep.next, UPDATED);
  // no stamp and notesSeen 3: a state from before the stamp, still an update
  patch((s) => { delete s.upkeepStamp; s.notesSeen = 3; });
  r = J('start', 'status');
  assert.match(r.json.upkeep.next, UPDATED);
  return import('../../skills/job-search/scripts/lib/upkeep.mjs').then((u) => {
    assert.doesNotMatch(u.upkeepNext({ update: false, todo: [] }), UPDATED);
    assert.match(u.upkeepNext({ update: true, todo: [] }), UPDATED);
    assert.match(u.upkeepNext({ update: false, todo: [{ id: 'move' }] }), /own words name a condition or a question follows those words/);
  });
});

test('the skill: SKILL.md line 31 says "On `upkeep`:", it stays under 10,000 bytes, the folder hash is the same after a round, oldcopy.mjs imports only Node', () => {
  const text = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  assert.ok(text.split('\n')[30].startsWith('- **On `upkeep`:** do each `todo` item, then run `J start status`.'), text.split('\n')[30].slice(0, 80));
  assert.doesNotMatch(text, /After an update:\*\* on `upkeep`/);
  assert.ok(Buffer.byteLength(text) < 10000, `${Buffer.byteLength(text)} bytes`);
  const w = world();
  w.makeState();
  const hashOf = () => w.node(`const { codeHash } = await import(${JSON.stringify(pathToFileURL(path.join(w.real, 'scripts', 'lib', 'paths.mjs')).href)}); console.log(codeHash());`).stdout.trim();
  const before = hashOf();
  w.J(['work']); w.J(['move', 'tried']); w.setList([w.entryOf()]); w.J(['start', 'status']);
  assert.equal(hashOf(), before);
  const oc = fs.readFileSync(path.join(SKILL, 'scripts', 'lib', 'oldcopy.mjs'), 'utf8');
  const imports = [...oc.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ['node:fs', 'node:path']);
});

test('no output of this file ever held a removal command before a confirmed plugin check', () => {
  assert.ok(OUTPUTS.length > 50, `${OUTPUTS.length} outputs scanned`);
  for (const o of OUTPUTS) {
    if (!REMOVAL.test(o.stdout)) continue;
    const j = JSON.parse(o.stdout);
    assert.deepEqual(o.args.slice(0, 2), ['start', 'status'], o.args.join(' '));
    assert.equal(j.move.plugin, 'installed', o.args.join(' '));
    assert.equal(o.stdout.split('npx skills remove').length - 1, 1, 'once, in move.remove');
  }
});
