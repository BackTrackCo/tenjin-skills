import path from 'node:path';
import { checkDraft, placeOf } from './sheet.mjs';
import { readJson, stateDir, writeJsonAtomic } from './paths.mjs';
import { withLock } from './store.mjs';

export const answersFile = () => path.join(stateDir(), 'answers.json');
const HOW = ['typed', 'approved'];

// Code only, no model judgment: NFKC, lower case, white space collapsed, required marks removed, end punctuation stripped.
export function normalizeQuestion(s) {
  return String(s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\((required|optional)\)/g, ' ')
    .replace(/\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s?!.:;,]+$/g, '')
    .trim();
}

export function loadAnswers() {
  return readJson(answersFile(), { entries: [] });
}

// An entry: the normalized question, the answer, how it was given, the date and the source application. A place-bound answer also
// carries its country (null: not known); it replaces only the answer for the same country, or for the same job when the country is not
// known.
function putAnswer(store, { question, answer, how, source = null, type = 'input_text', options = null, parts = null, country, now = Date.now() }) {
  if (!HOW.includes(how)) throw new Error('an answer is typed or approved');
  if (!String(answer).trim()) throw new Error('an empty answer is not saved');
  const q = normalizeQuestion(question);
  store.entries = store.entries.filter((e) => !(e.q === q && e.type === type && e.country === country && (country !== null || e.source === source)));
  const entry = { q, answer: String(answer), how, date: new Date(now).toISOString().slice(0, 10), source, type, options, ...(parts ? { parts } : {}), ...(country !== undefined ? { country } : {}) };
  store.entries.push(entry);
  return entry;
}
export function addAnswer(a) {
  return withLock(() => {
    const store = loadAnswers();
    const entry = putAnswer(store, a);
    writeJsonAtomic(answersFile(), store);
    return entry;
  });
}
// For a caller that already holds the state lock (the lock is not reentrant): the answers with these added, in memory, and the save.
export function answersWith(list) {
  const store = loadAnswers();
  for (const a of list) putAnswer(store, a);
  return store;
}
export const saveAnswersHeld = (store) => writeJsonAtomic(answersFile(), store);

// The match rule: equal normalized text, the same field type, a select answer still among the form's options,
// and text that fits the length limit. Anything else is new writing. A place-bound field (`where`: {country, job}) whose country is known
// takes only an answer given for that country, even on this same job; one whose country is not known takes only an answer given for this
// same job with no country. The newest answer that fits wins.
export function matchAnswer(field, entries, where = null) {
  const q = normalizeQuestion(field.label);
  const holds = (x) => !where || (where.country ? x.country === where.country : Boolean(where.job) && x.source === where.job && !x.country);
  const e = entries.findLast((x) => x.q === q && x.type === (field.type || 'input_text') && holds(x));
  if (!e) return null;
  if (Array.isArray(field.options) && field.options.length && !field.options.includes(e.answer)) return null;
  if (field.maxLength && e.answer.length > field.maxLength) return null;
  return e;
}

// The person approved the drafts, as they are or edited: each new-writing field becomes an earlier answer. Every draft is checked
// before any is saved.
export function writingAnswers(job, profile, edits = {}, now = Date.now()) {
  const list = [];
  for (const f of job.sheet.fields.filter((x) => x.tag === 'new_writing')) {
    const text = edits[f.label] !== undefined ? edits[f.label] : f.value;
    const q = (job.questions || []).find((x) => x.label === f.label) || {};
    const problems = checkDraft(text, { limit: q.maxLength, profile });
    if (problems.length) throw new Error(`${f.label}: ${problems.join(', ')}`);
    const where = placeOf(job, { ...q, label: f.label });
    list.push({ question: f.label, answer: text, how: 'approved', source: job.key, type: q.type || 'input_text', options: q.options && q.options.length ? q.options : null, ...(where ? { country: where.country } : {}), now });
  }
  return list;
}
export function approveWriting(job, profile, edits = {}, now = Date.now()) {
  return writingAnswers(job, profile, edits, now).map((a) => addAnswer(a));
}
