import path from 'node:path';
import { readJson, stateDir, writeJsonAtomic } from './paths.mjs';
import { withLock } from './store.mjs';

// The person's note: what they want and what they refuse, in a few plain sentences. The check reads it with each job (`J review
// show`), so a want or a refusal changes the marks with no new code rule. Code stores it with dated old versions and refuses a
// note that is too long; it never reads the words.
export const NOTE_WORD_CAP = 200;
const KEEP_VERSIONS = 50;
export const prefsFile = () => path.join(stateDir(), 'prefs.json');
export const wordCount = (text) => String(text || '').trim().split(/\s+/).filter(Boolean).length;
const empty = () => ({ note: '', updatedAt: null, history: [] });

export function loadPrefs() {
  const p = readJson(prefsFile(), null);
  return p && typeof p === 'object' ? { ...empty(), ...p } : empty();
}
export const noteOf = () => loadPrefs().note;

export function setNote(text, now = Date.now()) {
  const note = String(text || '').trim();
  if (!note) throw new Error('the note is empty: write what the person wants and refuses, in a few sentences');
  const words = wordCount(note);
  if (words > NOTE_WORD_CAP) throw new Error(`the note has ${words} words and the most is ${NOTE_WORD_CAP}: shorten it, and keep the old note as it is (it was not changed)`);
  return withLock(() => {
    const prev = loadPrefs();
    if (prev.note === note) return { saved: false, unchanged: true, words };
    const at = new Date(now).toISOString();
    const history = prev.note ? [...prev.history, { note: prev.note, at: prev.updatedAt, replacedAt: at }].slice(-KEEP_VERSIONS) : prev.history;
    writeJsonAtomic(prefsFile(), { note, updatedAt: at, history });
    return { saved: true, words, versions: history.length + 1 };
  });
}

// The current note, then each older version, newest first.
export function noteHistory() {
  const p = loadPrefs();
  return [...(p.note ? [{ note: p.note, at: p.updatedAt, current: true }] : []), ...[...p.history].reverse().map((h) => ({ note: h.note, at: h.at, replacedAt: h.replacedAt }))];
}
