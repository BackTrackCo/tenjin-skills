// The old skills-CLI copy of Job Search (the `job-search` skill from the tenjin-skills branch) and how to remove it. This file stands alone: it
// imports only Node, takes every path as an argument, and is the same file in both copies of the skill. It reads the skills CLI's lock files
// and the folders it installs into, builds the removal command, and keeps the one-hour cooldown. It never runs a command and never writes a lock.
import fs from 'node:fs';
import path from 'node:path';

// The old copy's own name, written here as a fixed string: this file lives in a folder with another name in the plugin.
export const OLD_NAME = 'job-search';
export const OLD_SOURCE = 'backtrackco/tenjin-skills';
export const OLD_REF = 'A1igator/job-search-v0';
// A file only the branch's copy has: a `job-search` folder that holds it is an old copy even when its lock entry is gone.
export const OLD_MARKER = path.join('scripts', 'lib', 'move.mjs');
export const HOUR = 3600000;

export const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// The removal command for an old copy, by scope. No agent flag: with `-a claude-code` a symlink-mode install keeps its canonical folder and its
// lock entry when another agent reads that folder, so the old copy would stay tracked.
export const removalCommand = (scope, root) => (scope === 'project' ? `cd ${shellQuote(root)} && npx skills remove ${OLD_NAME} -y` : `npx skills remove ${OLD_NAME} -g -y`);

export const globalLockPath = ({ home, xdg }) => (xdg ? path.join(xdg, 'skills', '.skill-lock.json') : path.join(home, '.agents', '.skill-lock.json'));
export const projectLockPath = (root) => path.join(root, 'skills-lock.json');

// Folders the skills CLI installs `job-search` into: the canonical folder and the Claude Code folder, for each scope.
export const skillFolders = (scope, { home, configDir, root }) => (scope === 'project'
  ? [path.join(root, '.agents', 'skills', OLD_NAME), path.join(root, '.claude', 'skills', OLD_NAME)]
  : [path.join(home, '.agents', 'skills', OLD_NAME), path.join(configDir || path.join(home, '.claude'), 'skills', OLD_NAME)]);

const readJsonFile = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

// The lock entry is the branch's when its source is tenjin-skills (any case) and its ref is the branch. Any other `job-search` is not ours to remove.
export function isBranchEntry(entry) {
  return Boolean(entry) && typeof entry === 'object' && String(entry.source || '').toLowerCase() === OLD_SOURCE && entry.ref === OLD_REF;
}

// The lock can be saved: the lock file, if present, and its folder are writable. `skills remove` with a lock it cannot save deletes the folders,
// keeps the entry and exits 0, so a removal known to fail halfway is not started.
export function lockWritable(file) {
  try {
    const dir = path.dirname(file);
    if (fs.existsSync(file)) { fs.accessSync(file, fs.constants.W_OK); fs.accessSync(dir, fs.constants.W_OK); return true; }
    if (fs.existsSync(dir)) { fs.accessSync(dir, fs.constants.W_OK); return true; }
    return true; // no lock and no lock folder: nothing to keep
  } catch { return false; }
}

// One scope: the lock entry, or a leftover folder with the marker file. Returns null when no old copy is there.
export function oldCopyIn(scope, { home, configDir, xdg, root }) {
  const lock = scope === 'project' ? projectLockPath(root) : globalLockPath({ home, xdg });
  const parsed = readJsonFile(lock);
  const viaLock = Boolean(parsed && parsed.skills && isBranchEntry(parsed.skills[OLD_NAME]));
  const viaFolder = skillFolders(scope, { home, configDir, root }).some((d) => fs.existsSync(path.join(d, OLD_MARKER)));
  if (!viaLock && !viaFolder) return null;
  return { scope, ...(scope === 'project' ? { root } : {}), via: viaLock ? 'lock' : 'folder', command: removalCommand(scope, root), writable: lockWritable(lock) };
}

// The old copies of the three places to look: the global scope, the project root that `move.json` names, and the current folder. A project root
// that is the home folder is not a project.
export function findOldCopies({ home, configDir, xdg, cwd, moveRoot }) {
  const found = [];
  const global = oldCopyIn('global', { home, configDir, xdg });
  if (global) found.push(global);
  for (const root of [...new Set([moveRoot, cwd].filter(Boolean).map((r) => path.resolve(r)))]) {
    if (root === path.resolve(home)) continue;
    const c = oldCopyIn('project', { home, configDir, xdg, root });
    if (c) found.push(c);
  }
  return found;
}

// The time of the last real try: `move.json` (the move's try, written by the branch copy) or `old-copy.json` (the plugin's try), in the state folder.
export function lastTry(stateDir) {
  const times = ['move.json', 'old-copy.json'].map((f) => Date.parse((readJsonFile(path.join(stateDir, f)) || {}).triedAt)).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}
export const moveRoot = (stateDir) => { const m = readJsonFile(path.join(stateDir, 'move.json')); return m && typeof m.root === 'string' ? m.root : null; };

// The rest after a try that did not finish the step: 1 hour after the first try, 1 day after the second, 7 days after the third and later. A try
// is counted in `tries` of the file that holds it (`move.json` for the move, `old-copy.json` here), so a person is not asked, or shown a
// permission prompt, at every start.
export const DAY = 24 * HOUR;
export const restMs = (tries) => (tries >= 3 ? 7 * DAY : tries === 2 ? DAY : HOUR);
// When the rest after the last try ends; null when there was no try.
export function restUntil(stateDir) {
  const ends = ['move.json', 'old-copy.json'].map((f) => {
    const m = readJsonFile(path.join(stateDir, f)) || {};
    const t = Date.parse(m.triedAt);
    return Number.isFinite(t) ? t + restMs(Number.isFinite(m.tries) ? m.tries : 1) : null;
  }).filter((x) => x !== null);
  return ends.length ? Math.max(...ends) : null;
}
export const inRest = (stateDir, now = Date.now()) => { const u = restUntil(stateDir); return u !== null && now < u; };

const oldCopyTries = (stateDir) => { const n = (readJsonFile(path.join(stateDir, 'old-copy.json')) || {}).tries; return Number.isFinite(n) ? n : 0; };

// What is due: the old copies whose lock can be saved, none within the rest after a try. Listing writes nothing; only `markTried` starts a rest.
export function oldCopiesDue({ stateDir, home, configDir, xdg, cwd, now = Date.now() }) {
  if (inRest(stateDir, now)) return [];
  return findOldCopies({ home, configDir, xdg, cwd, moveRoot: moveRoot(stateDir) }).filter((c) => c.writable);
}

// A try: the time and one more in `tries`. The rest that follows is `restMs(tries)`.
export function markTried(stateDir, now = Date.now()) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const file = path.join(stateDir, 'old-copy.json');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ triedAt: new Date(now).toISOString(), tries: oldCopyTries(stateDir) + 1 }, null, 2));
  fs.renameSync(tmp, file);
}
