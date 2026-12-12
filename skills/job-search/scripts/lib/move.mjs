// The move of Job Search to the everjobs plugin (BackTrackCo/everjobs). This file exists only on the tenjin-skills branch: everjobs has the lock reader
// and the removal command (oldcopy.mjs, the same file in both copies) but never this move. Code decides when the move is due and builds the exact
// commands; the agent runs them with its own Bash calls, so Claude Code's own prompts are where the person can refuse. The person is never shown a command.
//
//   install first, remove second: the removal command is printed only after `claude plugin list --json` shows the plugin enabled in the old
//   install's own scope with its skill file on disk. The exit codes of the two commands say nothing about that.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SKILL_DIR, readJson, stateDir } from './paths.mjs';
import { check as autoUpdateCheck, configDirOf, enableCommand } from './autoupdate.mjs';
import { HOUR, OLD_NAME, lastTry, oldCopyIn, removalCommand, shellQuote } from './oldcopy.mjs';

export const PLUGIN = 'everjobs';
export const MARKETPLACE_SOURCE = 'BackTrackCo/eververb';
export const PLUGIN_ID = 'everjobs@eververb';
// The first Claude Code version with `--marketplace` on `claude plugin install`.
export const MIN_CLAUDE = [2, 1, 292];
// The plugin scope that matches the old install's scope. A project install stays in its project (local scope: `<root>/.claude/settings.local.json`, which
// Claude Code keeps out of git).
export const PLUGIN_SCOPE = { global: 'user', project: 'local' };

// The one text of the move, said to the agent, never to the person. It is the gate text of the work item `move_due` and the `do` of the upkeep entry
// `move`: both channels print these words, so an agent with only an old SKILL.md has the whole task.
export const MOVE_DECLINE_DAYS = 7;
export const MOVE_WORDS = [
  'Act on this only in a turn that the person\'s own message started; the turn where they asked you to run `npx skills update` counts.',
  'In a turn that a wake, a background task or a compaction resume started, skip it and say nothing about it: it comes back.',
  'Otherwise run J ask move and ask that one question with the question tool.',
  `If the answer is Not now, run J move declined, say nothing about it and go on: the question comes back in ${MOVE_DECLINE_DAYS} days.`,
  'If the answer is yes, say one line: Job Search moved to BackTrackCo/everjobs and now installs as a Claude Code plugin, so I am switching the install.',
  'Run J move tried. If `install` is set, run it with your own Bash call, by itself and never chained to another command.',
  'Then run J start status and read `move`.',
  'If `move.plugin` is "missing", or a command was blocked, refused or failed, say one line: the switch did not finish and I will try again later, then go on. When a command printed an error, put its message in that line, word for word.',
  'If it is "installed" and `move.autoUpdate` is set, run it first with your own Bash call, by itself and never chained to another command; it turns on updates for the plugin. If it did not exit 0, add the line it printed to your final line.',
  'If it is "installed", run `move.remove` with your own Bash call, by itself and never chained to another command.',
  'When it ran and exited 0, say: Switched to the plugin; your resume, applications and writing rules stay; start a new Claude Code session and run `/everjobs-start`.',
  'If it was blocked, refused or failed, say instead: The plugin is installed; start a new Claude Code session and run `/everjobs-start`; the old copy is still here and I remove it there later.',
  'After "installed", do no more Job Search work in this session: run no J command and do not start J watch again.',
  'Never show a command to the person.',
].join(' ');

// The line the old session's watcher stops with, once the plugin is confirmed or the old copy's files are gone.
export const MOVED_LINE = 'Job Search now runs as the everjobs plugin; do not start J watch again';

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// The scope of the running copy, from its real folder (`SKILL_DIR` comes from `import.meta.url`, which Node resolves through symlinks, so a
// symlink-mode install shows its canonical folder). `global`: the canonical `~/.agents/skills/job-search` or the Claude Code folder
// `${CLAUDE_CONFIG_DIR:-~/.claude}/skills/job-search`. `project`: the same two folders under a root that is not the home folder. Anything else
// (a git checkout, a plugin, a hand copy) is `unknown`, and nothing is built for it.
export function scopeOf(skillDir = SKILL_DIR, { home = os.homedir(), configDir = process.env.CLAUDE_CONFIG_DIR } = {}) {
  const dir = real(skillDir);
  const h = real(home);
  const cfg = configDir ? real(configDir) : path.join(h, '.claude');
  const skillsOf = (base) => path.join(real(base), 'skills', OLD_NAME);
  if (dir === path.join(real(path.join(h, '.agents', 'skills')), OLD_NAME) || dir === skillsOf(cfg)) return { scope: 'global' };
  if (path.basename(dir) === OLD_NAME && path.basename(path.dirname(dir)) === 'skills' && ['.agents', '.claude'].includes(path.basename(path.dirname(path.dirname(dir))))) {
    const root = path.dirname(path.dirname(path.dirname(dir)));
    if (root !== h && root !== path.parse(root).root) return { scope: 'project', root };
  }
  return { scope: 'unknown' };
}

// The plugin install command for a scope. A project root is shell-quoted. Null for an unknown scope.
export function installCommand(scope, root) {
  if (!PLUGIN_SCOPE[scope]) return null;
  const base = `claude plugin install ${PLUGIN} --marketplace ${MARKETPLACE_SOURCE} --scope ${PLUGIN_SCOPE[scope]} --json`;
  return scope === 'project' ? `cd ${shellQuote(root)} && ${base}` : base;
}

const parseVersion = (text) => { const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || '')); return m ? m.slice(1, 4).map(Number) : null; };
const atLeast = (v, min) => { for (let i = 0; i < 3; i++) { if (v[i] !== min[i]) return v[i] > min[i]; } return true; };

function claude(args, { cwd, env = process.env } = {}) {
  try {
    const r = spawnSync('claude', args, { encoding: 'utf8', timeout: 30000, cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
    return r.error || r.status !== 0 ? null : r.stdout;
  } catch { return null; }
}

// Claude Code can run the install: a `claude` on PATH that reports 2.1.292 or later.
export function claudeOk({ env = process.env } = {}) {
  const v = parseVersion(claude(['--version'], { env }));
  return Boolean(v) && atLeast(v, MIN_CLAUDE);
}

// What `claude plugin list --json` says about the plugin in the old install's scope (in `<root>` for a project install). `installed`: an entry with the id, the scope
// (and the root, for a project install), enabled, and its skill file on disk.
export function pluginState({ scope, root }, { env = process.env } = {}) {
  const none = { installed: false };
  if (!PLUGIN_SCOPE[scope]) return none;
  const raw = claude(['plugin', 'list', '--json'], { cwd: scope === 'project' ? root : undefined, env });
  let list;
  try { list = JSON.parse(raw); } catch { return none; }
  if (!Array.isArray(list)) return none;
  const entry = list.find((e) => e && e.id === PLUGIN_ID && e.scope === PLUGIN_SCOPE[scope] && (scope !== 'project' || (typeof e.projectPath === 'string' && real(e.projectPath) === real(root))));
  if (!entry) return none;
  const file = typeof entry.installPath === 'string' ? path.join(entry.installPath, 'skills', 'everjobs-start', 'SKILL.md') : null;
  return { installed: entry.enabled === true && Boolean(file) && fs.existsSync(file) };
}

// `move.json` in the state folder: the time of the last real try, the scope and the project root (everjobs reads `triedAt` and `root`), and the time
// the plugin was confirmed (the watcher stops on it). It never touches state.json.
export const moveFile = (dir = stateDir()) => path.join(dir, 'move.json');
export const readMove = (dir = stateDir()) => { const m = readJson(moveFile(dir), {}); return m && typeof m === 'object' ? m : {}; };
function writeMove(dir, m) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${moveFile(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, moveFile(dir));
}

// The agent is about to run the install: the hour of rest before the item shows again starts now (a real try, never a listing).
export function markMoveTried({ dir = stateDir(), now = Date.now(), skillDir = SKILL_DIR, home = os.homedir(), configDir = process.env.CLAUDE_CONFIG_DIR } = {}) {
  const where = scopeOf(skillDir, { home, configDir });
  if (where.scope === 'unknown') return null;
  const { root: _drop, scope: _scope, triedAt: _t, declinedAt: _d, ...keep } = readMove(dir);
  const m = { ...keep, triedAt: new Date(now).toISOString(), scope: where.scope, ...(where.root ? { root: where.root } : {}) };
  writeMove(dir, m);
  return m;
}

// The person said Not now: the question stays away for 7 days. Kept in move.json beside the try (a yes clears it).
export function markMoveDeclined({ dir = stateDir(), now = Date.now() } = {}) {
  const m = { ...readMove(dir), declinedAt: new Date(now).toISOString() };
  writeMove(dir, m);
  return m;
}
const declinedRecently = (dir, now) => { const t = Date.parse(readMove(dir).declinedAt); return Number.isFinite(t) && now - t < MOVE_DECLINE_DAYS * 86400000; };

export const confirmedAt = (dir = stateDir()) => { const t = Date.parse(readMove(dir).confirmedAt); return Number.isFinite(t) ? t : null; };
// The plugin is in place: the old session's watcher stops on this.
export const moved = (dir = stateDir()) => confirmedAt(dir) !== null;

// The item, when the move is due in this run; null otherwise. `attended` is the caller's word that the person's own message started the turn
// (not an unattended run: no `--unattended`, no open unattended batch, not the local board; the item's own words skip a wake, a background task and a compaction resume). Every check must hold: the scope is known; no try in the last hour; the
// lock of the install's own scope tracks this copy from the branch and can be saved; Claude Code can run the install.
export function moveItem({ attended = false, now = Date.now(), dir = stateDir(), skillDir = SKILL_DIR, env = process.env, home = os.homedir() } = {}) {
  if (!attended) return null;
  const where = scopeOf(skillDir, { home, configDir: env.CLAUDE_CONFIG_DIR });
  if (where.scope === 'unknown') return null;
  const t = lastTry(dir);
  if (t !== null && now - t < HOUR) return null;
  if (declinedRecently(dir, now)) return null;
  const copy = oldCopyIn(where.scope, { home, configDir: env.CLAUDE_CONFIG_DIR, xdg: env.XDG_STATE_HOME, root: where.root });
  if (!copy || copy.via !== 'lock' || !copy.writable) return null; // a copy the lock does not track from the branch is never removed
  if (!claudeOk({ env })) return null;
  const have = pluginState(where, { env });
  return { id: 'move', do: MOVE_WORDS, ...(have.installed ? {} : { install: installCommand(where.scope, where.root) }) };
}

// `move` of `J start status`, for the hour after a try: `plugin` is "installed" only when the plugin is enabled in the old install's scope and its skill
// file is on disk; then, and only then, the removal command is printed and the confirmation is written. Null outside that hour.
export function moveStatus({ now = Date.now(), dir = stateDir(), skillDir = SKILL_DIR, env = process.env, home = os.homedir() } = {}) {
  const where = scopeOf(skillDir, { home, configDir: env.CLAUDE_CONFIG_DIR });
  if (where.scope === 'unknown') return null;
  const t = lastTry(dir);
  if (t === null || now - t >= HOUR) return null;
  if (!pluginState(where, { env }).installed) return { plugin: 'missing' };
  if (!moved(dir)) writeMove(dir, { ...readMove(dir), confirmedAt: new Date(now).toISOString() });
  // The settings write for updates runs as its own command, after the install; it writes nothing when updates are already on or were turned off.
  const cfg = configDirOf(env);
  return { plugin: 'installed', ...(autoUpdateCheck({ configDir: cfg }).due ? { autoUpdate: enableCommand(cfg) } : {}), remove: removalCommand(where.scope, where.root) };
}

// The one question before the switch: a yes, or not now. No command in it.
export function moveQuestion() {
  return {
    questions: [{
      header: 'Plugin',
      question: 'Job Search moved to a new home and now installs as a Claude Code plugin. May I switch this install to the plugin, turn on updates for it, and remove the old copy? Your resume, applications and writing rules stay where they are.',
      multiSelect: false,
      options: [
        { label: 'Yes, switch now', description: 'I install the plugin and turn on its updates, then remove the old copy; the next Claude Code session loads only the plugin.' },
        { label: 'Not now', description: `I go on with the current install and ask again in ${MOVE_DECLINE_DAYS} days.` },
      ],
    }],
  };
}
