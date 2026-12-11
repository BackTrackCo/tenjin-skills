// Upkeep: one list of checks that find what an older setup still needs. Each check reads the profile, the state or the rules and decides every
// time, with no version number and no "first run" flag, so a finished item is never listed again. Code does the items that need no judgment and
// says so in one line; the agent does the items that need judgment (no question to the person, no wait, unless the item's own words say otherwise) and runs `J start status` again. With
// nothing needed, nothing is printed.
import path from 'node:path';
import { codeHash, readJson, stateDir, writeJsonAtomic } from './paths.mjs';
import { loadState, stateFile, updateState } from './store.mjs';
import { isOldRule, loadOverlay } from './overlay.mjs';
import { missingFromResume, takeResumeFacts } from './personal.mjs';
import { answersFile } from './answers.mjs';
import { siteLinksOf } from './platforms.mjs';
import { resumeHeld } from './held.mjs';
import { validateProfile } from './profile.mjs';
import { LATEST_NOTE, NOTES_NEXT, notesText, notesUnseen } from './notes.mjs';

const profileFile = () => path.join(stateDir(), 'profile.json');
const readProfile = () => readJson(profileFile(), {});
const hasText = (v) => typeof v === 'string' ? v.trim().length > 0 : v !== null && v !== undefined && !(typeof v === 'object' && Object.keys(v).length === 0);

// Fields that older versions wrote to state.json, with no meaning now: code removes them.
const DEAD_STATE_FIELDS = ['found', 'removedBoards', 'watchTipShown', 'dropLines', 'uploads'];
// A job record's LinkedIn-only fields, now the job-site fields; code moves them.
const JOB_MOVES = { linkedinShownAt: 'siteShownAt', linkedinAskedV: 'siteAskedV' };
const jobsOf = (raw) => Object.values((raw && raw.jobs) || {}).filter((j) => j && typeof j === 'object');
const staleJobFields = (raw) => jobsOf(raw).some((j) => j.linkedinUrl !== undefined || Object.keys(JOB_MOVES).some((k) => j[k] !== undefined) || j.applyVia === 'linkedin');
const stateNeedsCode = (raw) => DEAD_STATE_FIELDS.some((k) => raw && raw[k] !== undefined) || staleJobFields(raw);

// The old field holds the person's own words as a free text, or as an object `{ answers: { <label>: <answer> } }`. "decline_all" is a choice kept as
// text (below). Only an empty value, or an object with no non-empty answer, holds no words, and code drops it.
const eeoAnswerPairs = (p) => (p && p.eeo && typeof p.eeo === 'object' && p.eeo.answers && typeof p.eeo.answers === 'object' ? Object.entries(p.eeo.answers).map(([k, v]) => [String(k).trim(), String(v == null ? '' : v).trim()]).filter(([k, v]) => k && v) : []);
const eeoAnswersText = (p) => (hasText(p.eeoText) ? '' : eeoAnswerPairs(p).map(([k, v]) => `${k}: ${v}`).join('; '));
const eeoWords = (p) => (p && typeof p.eeo === 'string' && p.eeo.trim() && p.eeo.trim() !== 'decline_all' && !hasText(p.eeoText) ? p.eeo.trim() : null);
// An old `eeo: "decline_all"` was the person's choice to decline every voluntary question. It is kept in the current format: the same saved
// text a person's own `J eeo set` of these words gives.
export const DECLINE_TEXT = 'Decline to answer every voluntary self-identification (EEO) question.';
const declineAll = (p) => Boolean(p) && typeof p.eeo === 'string' && p.eeo.trim() === 'decline_all' && !hasText(p.eeoText);
const profileCodeFixes = (p) => {
  const fixes = [];
  if (p && p.careerOps !== undefined) fixes.push('careerOps');
  if (p && p.apply && p.apply.where === 'linkedin') fixes.push('apply.where');
  if (p && p.eeo !== undefined && eeoWords(p) === null && !declineAll(p) && !eeoAnswersText(p)) fixes.push('eeo');
  return fixes;
};

const WORK_Q = /\b(visa|sponsor|work permit|authori[sz]ed to work|right to work|legally (?:authori[sz]ed|eligible)|eligib\w* to work|relocat|citizen|clearance)/i;
const reusedWork = (store) => ((store && store.entries) || []).filter((e) => e && !e.perJob && WORK_Q.test(String(e.q || '')));

export const ITEMS = [
  {
    id: 'resume_facts', kind: 'code',
    needed: ({ profile }) => Object.keys(missingFromResume(profile)).length > 0,
    run: () => { const r = takeResumeFacts(readProfile()); return r ? r.say : null; },
  },
  {
    id: 'old_profile_fields', kind: 'code',
    needed: ({ profile }) => profileCodeFixes(profile).length > 0,
    run: () => {
      const profile = readProfile();
      const fixes = profileCodeFixes(profile);
      if (!fixes.length) return null;
      const next = { ...profile };
      for (const f of fixes) {
        if (f === 'apply.where') next.apply = { ...next.apply, where: 'site' };
        else delete next[f];
      }
      writeJsonAtomic(profileFile(), next);
      return 'I removed or renamed profile fields that the skill no longer reads.';
    },
  },
  {
    id: 'eeo_decline_all', kind: 'code',
    needed: ({ profile }) => declineAll(profile),
    run: () => {
      const { eeo, ...base } = readProfile();
      const next = { ...base, eeoText: DECLINE_TEXT };
      if (validateProfile(next).length) return null;
      writeJsonAtomic(profileFile(), next);
      resumeHeld(next);
      return 'I kept your choice to decline EEO questions in the current format.';
    },
  },
  {
    id: 'eeo_answers', kind: 'code',
    needed: ({ profile }) => Boolean(eeoAnswersText(profile)),
    run: () => {
      const { eeo, ...base } = readProfile();
      const next = { ...base, eeoText: eeoAnswersText({ eeo }) };
      if (validateProfile(next).length) return null;
      writeJsonAtomic(profileFile(), next);
      resumeHeld(next);
      return 'I kept your saved EEO answers in the current format.';
    },
  },
  {
    id: 'old_state_fields', kind: 'code',
    needed: ({ raw }) => stateNeedsCode(raw),
    run: () => {
      updateState((s) => {
        for (const k of DEAD_STATE_FIELDS) delete s[k];
        for (const j of jobsOf(s)) {
          if (j.linkedinUrl !== undefined) { if (!(j.siteLinks || []).length) j.siteLinks = siteLinksOf([j.linkedinUrl]); delete j.linkedinUrl; }
          for (const [from, to] of Object.entries(JOB_MOVES)) if (j[from] !== undefined) { if (j[to] === undefined) j[to] = j[from]; delete j[from]; }
          if (j.applyVia === 'linkedin') j.applyVia = 'site';
        }
      });
      return 'I moved saved job records from an older version to the current fields.';
    },
  },
  {
    // Before update note 1 a saved answer about the right to work, a visa or sponsorship was reused for every job. Now each job's own answer
    // holds for that job only, so a reused entry is removed and the next sheet asks again, with the job's place.
    id: 'reused_work_answers', kind: 'code',
    needed: () => reusedWork(readJson(answersFile(), { entries: [] })).length > 0,
    run: () => {
      const store = readJson(answersFile(), { entries: [] });
      const bad = new Set(reusedWork(store));
      if (!bad.size) return null;
      writeJsonAtomic(answersFile(), { ...store, entries: store.entries.filter((e) => !bad.has(e)) });
      return `I removed ${bad.size} saved ${bad.size === 1 ? 'answer' : 'answers'} about the right to work or a visa that were reused across jobs; each job gets its own answer now.`;
    },
  },
  {
    id: 'name', kind: 'agent',
    needed: ({ profile }) => hasText(profile.resumeText) && !String((profile.facts || {}).first_name || '').trim(),
    words: () => 'The name is missing: read it from the saved resume (J resume show) and save it with J fact set first_name <name> and J fact set last_name <name>. Ask the person only if the resume has no name.',
  },
  {
    id: 'old_rules', kind: 'agent',
    needed: ({ overlay }) => ((overlay && overlay.rules) || []).some(isOldRule),
    words: ({ overlay }) => `Old rules do nothing now: ${overlay.rules.filter(isOldRule).map((r) => `"${r.words}" (${r.id})`).join('; ')}. Put their words into the note with J prefs set --file <file>, then remove each with J rules remove <id>.`,
  },
  {
    id: 'old_profile_eeo', kind: 'agent',
    needed: ({ profile }) => eeoWords(profile) !== null,
    words: ({ profile }) => `The profile holds the person's own demographic answers in an old field (eeo): ${eeoWords(profile)}. Save them as their own text with J eeo set "<those words>"; that also removes the old field.`,
  },
];

// The update stamp is the watcher's code hash (lib/paths.mjs codeHash), the one hash the skill already uses to know its code changed.
export const skillStamp = codeHash;

const ctxNow = () => ({ profile: readProfile(), overlay: loadOverlay(), raw: readJson(stateFile(), null) });

// Runs the code items that are needed, then lists the agent items that are still needed. Null when nothing was done and nothing is needed.
// The stamp is saved only when no item is needed, so a finished item never comes back and an unfinished one is listed again.
// `extra` is an item that is listed only in an attended turn, built by the caller (the move, lib/move.mjs): it never holds the stamp.
export function upkeep({ save = true, extra = [] } = {}) {
  const did = [];
  for (const it of ITEMS.filter((i) => i.kind === 'code')) {
    if (!it.needed(ctxNow())) continue;
    const line = it.run();
    if (line) did.push(line);
  }
  const ctx = ctxNow();
  const todo = ITEMS.filter((i) => i.kind === 'agent' && i.needed(ctx)).map((i) => ({ id: i.id, do: i.words(ctx) }));
  const stamped = !todo.length;
  todo.push(...extra);
  if (stamped && save) {
    const stamp = skillStamp();
    if ((loadState().upkeepStamp || null) !== stamp) updateState((s) => { s.upkeepStamp = stamp; });
  }
  if (!did.length && !todo.length) return null;
  return { ...(did.length ? { did } : {}), ...(todo.length ? { todo } : {}) };
}

// True when the installed skill is not the one that last found nothing to do.
export const stampChanged = () => (loadState().upkeepStamp || null) !== skillStamp();

const UPKEEP_BASE = 'do each item of `todo` first, with no question to the person and no wait (code already did the lines of `did`), then run J start status again: each item you did is gone from it.';
// An item whose own words name a condition or a question (the move) follows those words.
const UPKEEP_OWN_WORDS = ' An item whose own words name a condition or a question follows those words.';
const UPKEEP_UPDATED = ' Tell the person at most one line, as a statement, that their setup was updated for the new version (in a woken turn put that line in the report)';
export const UPKEEP_NEXT = UPKEEP_BASE + UPKEEP_UPDATED;
// The "updated" sentence is for an update only: the saved stamp differs from the code's hash, or, for a state with no stamp (saved before the
// stamp existed), update notes are still unseen. A fresh state has every note seen and no stamp, so it gets no such sentence.
export function isUpdate() {
  const st = loadState();
  return st.upkeepStamp ? st.upkeepStamp !== skillStamp() : (st.notesSeen || 0) < LATEST_NOTE;
}
export const upkeepNext = ({ update = isUpdate(), todo = [] } = {}) => UPKEEP_BASE + (todo.some((t) => t.id === 'move') ? UPKEEP_OWN_WORDS : '') + (update ? UPKEEP_UPDATED : '');

// What an update puts in one output: the update notes (statements for the person, said in the chat, then `J notes seen`) and the upkeep
// items (work for the agent; each leaves by itself when its check passes). Null when there is neither.
export function updateBlock({ extra = [] } = {}) {
  const u = upkeep({ extra });
  const st = loadState();
  const notes = notesUnseen(st) ? notesText(st) : null;
  if (!u && !notes) return null;
  return { ...(u || {}), ...(notes ? { notes, notesNext: NOTES_NEXT } : {}), ...(u && u.todo ? { next: upkeepNext({ todo: u.todo }) } : {}) };
}

// Only the extra items, for an attended `J tenjin` when no update is due (a fresh state's first run).
export function upkeepExtra(extra) {
  if (!extra.length) return null;
  return { todo: extra, next: upkeepNext({ todo: extra }) };
}
