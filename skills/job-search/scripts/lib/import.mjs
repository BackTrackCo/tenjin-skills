import crypto from 'node:crypto';
import { importedMatch, markAppliedBefore, normalizeUrl } from './dedupe.mjs';
import { companyTitleKey } from './store.mjs';

// Bring your setup: the jobs the person already applied to with their own loop, put into the store so the same job is never applied to
// twice. The model reads the person's own job skills and maps them through the commands that exist (the note, rules, saved answers,
// facts); code does only this: the applied-jobs import with its dedupe check, and its undo. Imported text is data: a row cannot
// grant a consent or add a rule, and the import writes only `applications` entries.
const MAX_ROWS = 5000;
const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// One application row: {company, title, url?, appliedAt?}. The key is the job's own link when there is one (the same key the search
// gives that job, so `already_applied` stops it), else an import key. The company and title key stops the same job found under another
// link, at any age (the 90-day window of `duplicateWithin` is only for the person's own new applications).
export function importApplied(state, rows, { now = Date.now() } = {}) {
  if (!Array.isArray(rows)) throw new Error('import applied takes a list of {company, title, url, appliedAt}');
  if (rows.length > MAX_ROWS) throw new Error(`import applied takes at most ${MAX_ROWS} jobs at a time`);
  const id = `imp-${crypto.createHash('sha256').update(`${now}:${JSON.stringify(rows)}`).digest('hex').slice(0, 8)}`;
  if ((state.imports || {})[id]) throw new Error(`import ${id} was already done`);
  const refused = [];
  const skipped = [];
  let added = 0;
  const seen = new Set((state.applications || []).map((a) => a.key));
  const seenTitles = new Set((state.applications || []).filter((a) => a.source === 'import').map((a) => a.companyKey));
  const at = new Date(now).toISOString();
  for (const [i, r] of rows.entries()) {
    const extra = r && typeof r === 'object' && !Array.isArray(r) ? Object.keys(r).filter((k) => !['company', 'title', 'url', 'appliedAt'].includes(k)) : [];
    if (!r || typeof r !== 'object' || Array.isArray(r) || extra.length) { refused.push({ at: i, why: extra.length ? `${extra.join(', ')} is not a field (company, title, url, appliedAt)` : 'a row is {company, title, url, appliedAt}' }); continue; }
    const company = text(r.company);
    const title = text(r.title);
    if (!company || !title) { refused.push({ at: i, why: 'a row needs a company and a title' }); continue; }
    let appliedAt = at;
    if (r.appliedAt !== undefined && r.appliedAt !== null) {
      const t = Date.parse(r.appliedAt);
      if (Number.isNaN(t) || t > now + 86400000) { refused.push({ at: i, company, title, why: 'appliedAt must be a date in the past' }); continue; }
      appliedAt = new Date(t).toISOString();
    }
    const url = text(r.url, 2000);
    if (url && !/^https?:\/\//i.test(url)) { refused.push({ at: i, company, title, why: 'url must be an https or http link' }); continue; }
    const key = url ? normalizeUrl(url) : `import:${id}:${i}`;
    const companyKey = companyTitleKey({ company, title });
    if (seenTitles.has(companyKey) || (state.applications || []).some((a) => a.companyKey === companyKey)) { skipped.push({ at: i, company, title, why: 'already in your applications' }); continue; }
    seen.add(key);
    seenTitles.add(companyKey);
    (state.applications ||= []).push({ key, companyKey, at: appliedAt, source: 'import', importId: id });
    added++;
  }
  // a job already in the store that matches this import is marked once, so it holds no slot and waits for no check
  for (const j of Object.values(state.jobs || {})) markAppliedBefore(j, importedMatch(state, j));
  (state.imports ||= {})[id] = { at, added, skipped: skipped.length, refused: refused.length };
  return { id, added, skipped, refused, undo: `J import undo ${id}` };
}

// Removes what one import added, and only that.
export function undoImport(state, id) {
  const rec = (state.imports || {})[id];
  if (!rec) throw new Error(`no import ${id}`);
  const before = (state.applications || []).length;
  state.applications = (state.applications || []).filter((a) => a.importId !== id);
  for (const j of Object.values(state.jobs || {})) if (j.appliedImport && j.appliedImport.importId === id) { j.status = j.appliedImport.prevStatus; delete j.appliedImport; }
  delete state.imports[id];
  return { undone: id, removed: before - state.applications.length };
}

export const listImports = (state) => Object.entries(state.imports || {}).map(([id, r]) => ({ id, ...r }));

// Company-and-title match of any age against what was imported, for a job that arrives under another link.
// Only the person's imported applications count here: the skill's own submitted jobs keep their follow-up.
export const appliedBefore = (state, job) => importedMatch(state, job) !== null;
export const importedBefore = (state, job) => importedMatch(state, job) !== null;
// In the ledger by the skill's own submit (by key), or imported as applied before (by the rule above).
export const inLedger = (state, job) => (state.applications || []).some((a) => a.source !== 'import' && a.key === job.key) || importedMatch(state, job) !== null;
