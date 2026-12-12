// Auto-update for the eververb catalog (BackTrackCo/eververb), which lists the everjobs plugin. This file stands alone: it imports only Node and is
// the same file in both copies of the skill. Claude Code has no flag for auto-update of a third-party catalog; the entry below in the user's
// settings.json turns it on. `check` decides whether to ask; `enable` merges the entry; run as a script it is the one command the agent runs:
//   node autoupdate.mjs enable <config dir>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CATALOG = 'eververb';
export const PLUGIN_ID = 'everjobs@eververb';
export const SOURCE = { source: 'github', repo: 'BackTrackCo/eververb' };
export const MANUAL = 'Turn it on by hand: run /plugin, open the Marketplaces tab, choose eververb, and turn on auto-update.';
export const HERE = fileURLToPath(import.meta.url);

export const configDirOf = (env = process.env) => env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const settingsPath = (configDir) => path.join(configDir, 'settings.json');
export const knownPath = (configDir) => path.join(configDir, 'plugins', 'known_marketplaces.json');
export const installedPath = (configDir) => path.join(configDir, 'plugins', 'installed_plugins.json');
export const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export const enableCommand = (configDir) => `node ${shellQuote(HERE)} enable ${shellQuote(configDir)}`;

// A file that is missing reads as `null`; a file that does not parse reads as `undefined`.
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? null : undefined; }
  try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined; } catch { return undefined; }
}
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const sameSource = (s) => Boolean(s) && typeof s === 'object' && s.source === SOURCE.source && String(s.repo || '').toLowerCase() === SOURCE.repo.toLowerCase();

// True when the code at `scriptDir` is the plugin everjobs@eververb: its folder is inside that id's install path in installed_plugins.json.
// A dev install (everjobs@everjobs-dev) or a --plugin-dir run is not.
export function isEververbInstall(configDir, scriptDir) {
  const installed = readJson(installedPath(configDir));
  const entries = installed && installed.plugins && installed.plugins[PLUGIN_ID];
  if (!Array.isArray(entries)) return false;
  const here = real(scriptDir);
  return entries.some((e) => e && typeof e.installPath === 'string' && (here === real(e.installPath) || here.startsWith(real(e.installPath) + path.sep)));
}

// Whether to ask, from the two files already read. `due` is true only when updates are off and nobody chose that. Reasons for false: on (the
// settings entry), off (the person turned it off), other-source (the entry names another source), known-on (known_marketplaces.json).
// `manual` is true when settings.json does not parse: ask is fine, but the file is never touched.
function decide(settings, known) {
  if (settings === undefined) return { due: true, manual: true, why: 'unparsable' };
  const entry = settings && settings.extraKnownMarketplaces && settings.extraKnownMarketplaces[CATALOG];
  if (entry !== undefined && entry !== null) {
    if (typeof entry !== 'object' || !sameSource(entry.source)) return { due: false, why: 'other-source' };
    if (entry.autoUpdate === true) return { due: false, why: 'on' };
    if (entry.autoUpdate === false) return { due: false, why: 'off' };
  }
  if (known && known[CATALOG] && known[CATALOG].autoUpdate === true) return { due: false, why: 'known-on' };
  return { due: true, manual: false, why: 'due' };
}

// `scriptDir`, when given, must be inside the install path of everjobs@eververb: a dev install (everjobs@everjobs-dev) or a --plugin-dir run is `dev`.
export function check({ configDir = configDirOf(), scriptDir } = {}) {
  if (scriptDir !== undefined && !isEververbInstall(configDir, scriptDir)) return { due: false, why: 'dev' };
  return decide(readJson(settingsPath(configDir)), readJson(knownPath(configDir)));
}

// Merge the entry into settings.json: every other key stays, and so do the entry's own keys and its source as the person wrote it; 2-space indent,
// the file's mode, a temp file then a rename. settings.json is read once, and what was read is what is checked and what is written.
export function enable({ configDir = configDirOf() } = {}) {
  const file = settingsPath(configDir);
  const settings = readJson(file);
  const c = decide(settings, readJson(knownPath(configDir)));
  if (c.manual) return { ok: false, manual: true, why: c.why };
  if (!c.due) return { ok: false, why: c.why };
  const base = settings || {};
  const all = base.extraKnownMarketplaces && typeof base.extraKnownMarketplaces === 'object' ? base.extraKnownMarketplaces : {};
  const old = all[CATALOG] && typeof all[CATALOG] === 'object' ? all[CATALOG] : {};
  const next = { ...base, extraKnownMarketplaces: { ...all, [CATALOG]: { ...old, source: old.source || { ...SOURCE }, autoUpdate: true } } };
  const exists = settings !== null;
  const target = exists ? real(file) : file;
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, exists ? { mode: fs.statSync(target).mode & 0o777 } : undefined);
    if (exists) fs.chmodSync(tmp, fs.statSync(target).mode & 0o777);
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    return { ok: false, why: 'write', error: String(e && e.message || e) };
  }
  return { ok: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== 'enable') { console.error('usage: node autoupdate.mjs enable [config dir]'); process.exit(2); }
  const r = enable({ configDir: process.argv[3] || configDirOf() });
  if (r.ok) console.log('updates on');
  else if (r.manual) { console.log(`settings.json does not parse, so it was not changed. ${MANUAL}`); process.exit(3); }
  else if (r.why === 'write') { console.log(`could not write settings.json: ${r.error}. ${MANUAL}`); process.exit(1); }
  else if (r.why === 'on' || r.why === 'known-on') console.log('updates already on');
  else { console.log(`nothing written (${r.why})`); process.exit(4); }
}
