import { applyOp, bump, loadState, updateState } from './store.mjs';
import { NEEDS_HISTORY, buildSheet, checkSheet, isFile, mapContext, normMap, parseGreenhouseQuestions, placeOf, sourceOf } from './sheet.mjs';
import { loadAnswers } from './answers.mjs';
import { inFlight } from './apply.mjs';
import { guardedFetch } from './net.mjs';
import { park, plannedJobs, unpark } from './work.mjs';
import { loadOverlay } from './overlay.mjs';
import { mapNoneNeedsAnswer, parseWritingResult } from './writing.mjs';
import { referralHold } from './referral.mjs';

// The sheet check, shared by `J sheet check` and the prepare step: a passing sheet moves a prepared job to apply_ready; a
// failing one parks the job with the reason and the names of what is missing.
// A LinkedIn profile is thin: employers with dates and no job titles. A form that needs a file, or work history with titles,
// holds only that job and asks once for a resume file or the text.
export const SHEET_HOLDS = ['needs_facts', 'unknown_field', 'forbidden_field', 'form_changed', 'eeo_missing', 'needs_resume_file'];
// The holds the sheet did not cause (a login, an assessment or a bot check from `J stop`, a referral): a new sheet keeps them.
const otherHolds = (job) => (job.parked ? job.parked.reasons.filter((x) => !SHEET_HOLDS.includes(x)) : []);
// Lifts the holds the sheet caused; the others stay as they are.
const liftSheetHolds = (job) => {
  const kept = otherHolds(job);
  if (!kept.length) unpark(job);
  else if (kept.length < job.parked.reasons.length) park(job, kept);
};
export function checkJobSheet(job, live = null, profile = {}) {
  const r = checkSheet(job.sheet, live);
  if (profile.resumeThin && [...(job.sheet.fields || []), ...(job.sheet.unanswered || [])].some((f) => NEEDS_HISTORY.test(f.label))) {
    job.sheet.passed = false;
    park(job, [...otherHolds(job), 'needs_resume_file']);
    return { ok: false, problems: ['the form needs work history with job titles and the resume is a LinkedIn profile: a file or the text is needed'] };
  }
  job.sheet.passed = r.ok;
  if (r.ok) {
    job.awaitingApproval = false;
    // A passing sheet check lifts only a hold the sheet itself caused; a stop (a bot check, a login, a suspected injection, a
    // read-back that failed) stays until the person or `J unpark` lifts it.
    liftSheetHolds(job);
    if (job.status === 'prepared') job.status = 'apply_ready';
  } else if ((job.sheet.unmapped || []).length && job.status === 'shortlisted') {
    // Fields nobody has mapped yet: the job waits for the round's writer call, never a hold that would keep that call away.
    job.needsWriting = true;
  } else {
    // What the person answers: a fact, an acknowledgment, or a question code asks as it stands (a choice, a field nobody mapped).
    const facts = job.sheet.unanswered.filter((u) => u.factKey || u.ack || u.ask).map((u) => u.factKey || (u.ack ? `ack:${u.ack}` : u.label));
    job.missingFacts = [...new Set(facts)];
    // Attended ("Ask me each time"): a missing fact is asked inside the approval itself, so the job is not parked: it waits
    // prepared, and `J approve <key> --facts` saves the answers, completes the sheet and records the yes. An auto mode holds
    // the job as needs_facts, as before.
    const attended = !profile.applyMode || ['attended', 'fill_only', 'open_only'].includes(profile.applyMode);
    if (attended && facts.length && facts.length === job.sheet.unanswered.length && !job.sheet.eeoMissing && !job.sheet.forbidden.length) {
      job.awaitingApproval = true;
      liftSheetHolds(job);
      return r;
    }
    park(job, [...otherHolds(job), job.sheet.eeoMissing ? 'eeo_missing' : facts.length && facts.length === job.sheet.unanswered.length ? 'needs_facts' : job.sheet.unanswered.length || (job.sheet.unmapped || []).length ? 'unknown_field' : job.sheet.forbidden.length ? 'forbidden_field' : 'form_changed']);
  }
  return r;
}

// Required free-text questions that no fact, earlier answer or draft covers: the only writing a writer is for. A fact the
// profile lacks, a choice, a file or a field the writer could not answer is a question to the person.
export const writableFields = (sheet) => (sheet.unanswered || []).filter((u) => !u.factKey && !u.ack && !u.live && !u.ask && !u.file && !/^draft failed/.test(u.why));
// The round's writer call has work on a sheet when a field needs writing or nobody has said yet what fills it.
export const needsWriter = (sheet) => writableFields(sheet).length > 0 || (sheet.unmapped || []).length > 0;

const questionsUrl = (job) => {
  const ep = job.employerPosting;
  return ep && ep.system === 'greenhouse' && ep.token && ep.jobId ? `https://boards-api.greenhouse.io/v1/boards/${ep.token}/jobs/${ep.jobId}?questions=true` : null;
};

// Prepare in code. A shortlisted job's sheet is built from its questions (Greenhouse publishes them; Lever and Ashby need the
// browser first, which stays a model step). A sheet with no new writing is checked and goes straight to apply_ready, with no
// model. A sheet that needs writing waits for the round's one writer call.
export async function prepareInCode({ fetch, profile }) {
  const fetched = {};
  const attempted = new Set();
  // The jobs this pass prepares: the shortlisted ones and the planned ones it shortlists below.
  const cur = loadState();
  const planned = new Set(plannedJobs(cur, profile, loadOverlay()).filter((j) => j.status === 'reviewed' && !j.parked).map((j) => j.key));
  for (const j of Object.values(cur.jobs)) {
    if (!(j.status === 'shortlisted' || planned.has(j.key)) || j.questions || j.questionsTried || !fetch) continue;
    const url = questionsUrl(j);
    if (!url) continue;
    attempted.add(j.key);
    try {
      const res = await guardedFetch(url, {}, fetch);
      if (res.ok) fetched[j.key] = parseGreenhouseQuestions(await res.json());
    } catch {}
  }
  return updateState((s) => {
    const out = { ready: [], needsWriting: [], waiting: [] };
    const answers = loadAnswers().entries;
    // A job the skill plans to apply to is prepared with no question and no shortlist step.
    for (const j of plannedJobs(s, profile, loadOverlay())) if (j.status === 'reviewed' && !j.parked) applyOp(s, { op: 'transition', key: j.key, to: 'shortlisted' });
    for (const j of Object.values(s.jobs)) {
      if (j.status !== 'shortlisted') continue;
      if (!j.questions && fetched[j.key]) j.questions = fetched[j.key];
      if (!j.questions) {
        if (attempted.has(j.key)) j.questionsTried = true; // a failed fetch: the model step takes it
        out.waiting.push(j.key);
        continue;
      }
      if (j.needsWriting && !Object.keys(j.drafts || {}).length) continue; // waits for the round's writer call
      const sheet = buildSheet({ job: j, questions: j.questions, profile, answers, drafts: j.drafts || {} });
      j.sheet = { ...sheet, passed: false };
      if (needsWriter(sheet)) {
        j.needsWriting = true;
        out.needsWriting.push(j.key);
        continue;
      }
      j.needsWriting = false;
      applyOp(s, { op: 'transition', key: j.key, to: 'prepared' });
      checkJobSheet(j, null, profile);
      out.ready.push(j.key);
    }
    return out;
  });
}

// The writer's checked drafts, and null for each field it left null or wrote a draft for that failed its checks: the sheet asks the person
// for a null one (a zip code, where they will work, pay in another currency), so one such field never stops the job.
export const keptDrafts = (drafts, r) => ({ ...(drafts || {}), ...Object.fromEntries(Object.keys(r.problems).filter((l) => l !== '_').map((l) => [l, null])), ...r.drafts });

// The round's writer result for the sheets: each job's field mapping is checked and kept (with the context its choices rest on), its
// drafts are checked, the sheet is rebuilt and checked, and a passing sheet moves on. A field the writer could not answer, or did not
// map, is asked of the person.
export function applyRoundDrafts(state, answers, profile, maps = {}, now = Date.now()) {
  const res = { written: 0, mapped: 0 };
  const known = loadAnswers().entries;
  for (const key of new Set([...Object.keys(answers || {}), ...Object.keys(maps || {})])) {
    const j = state.jobs[key];
    if (!j || j.status !== 'shortlisted' || !j.questions) continue;
    const before = buildSheet({ job: j, questions: j.questions, profile, answers: known, drafts: j.drafts || {} });
    if (before.unmapped.length) {
      j.fieldMap = { ...(j.fieldMap || {}), ...normMap(j.questions, (maps || {})[key], j.mapContext || mapContext(j, profile)) };
      j.mappedAt = new Date(now).toISOString();
      delete j.mapContext;
      res.mapped++;
    }
    const mapped = buildSheet({ job: j, questions: j.questions, profile, answers: known, drafts: j.drafts || {} });
    // The required free text, and an optional free-text field mapped to none, which the writer answers in the same call: a checked draft
    // for either is kept, so an optional field gets filled too.
    const filled = new Set(mapped.fields.map((f) => f.label));
    const optional = j.questions.filter((q) => !q.required && !filled.has(q.label) && !isFile(q) && (sourceOf(j, q) || {}).source === 'none' && mapNoneNeedsAnswer(q));
    const want = new Set([...writableFields(mapped), ...optional].map((u) => u.label));
    const r = parseWritingResult(JSON.stringify((answers || {})[key] || {}), j.questions.filter((q) => want.has(q.label)), profile);
    j.drafts = keptDrafts(j.drafts, r);
    j.needsWriting = false;
    const sheet = buildSheet({ job: j, questions: j.questions, profile, answers: known, drafts: j.drafts });
    j.sheet = { ...sheet, passed: false };
    applyOp(state, { op: 'transition', key, to: 'prepared' });
    checkJobSheet(j, null, profile);
    res.written++;
  }
  return res;
}

// A sheet built again with another hash: the yes, the handout and a "submit it now" given for the old sheet no longer count, and the
// new sheet is checked.
function replaceSheet(state, j, sheet, profile) {
  delete (state.approvals || {})[j.key];
  j.submitNow = null;
  j.approvalShown = null;
  j.inFlight = null;
  if (j.status === 'apply_ready') j.status = 'prepared';
  j.sheet = { ...sheet, passed: false };
  checkJobSheet(j, null, profile);
}

// Before a handout: a place-bound value (country.mjs) on a sheet that may be handed out is built again from the answers and facts as they
// are now. A sheet built before the person changed that answer, or before answers kept their country, can hold a value that no longer
// holds: that sheet is built again and needs a new yes. A job a browser has, one past its last submit check, or a filled job that waits
// for the person's submit is left as it is. It runs after every change to answers or facts (refreshSheets, J fact set, J profile set)
// and at the handout, the guard for sheets built before answers kept their country. Returns the keys of the sheets built again.
export function recheckPlaceBound(state, profile, now = Date.now()) {
  const answers = loadAnswers().entries;
  const valueOf = (sheet, label) => { const f = (sheet.fields || []).find((x) => x.label === label); return f ? String(f.value) : null; };
  const rebuilt = [];
  for (const j of Object.values(state.jobs || {})) {
    if (!['prepared', 'apply_ready'].includes(j.status) || (j.fillReady && !j.submitNow) || inFlight(j, now) || j.mayAt || !j.sheet || !j.questions) continue;
    const bound = j.questions.filter((q) => placeOf(j, q)).map((q) => q.label);
    if (!bound.length) continue;
    const next = buildSheet({ job: j, questions: j.questions, profile, answers, drafts: j.drafts || {} });
    // only a value the sheet holds that no longer holds; a field that was open fills by the usual rebuild
    if (bound.every((l) => { const was = valueOf(j.sheet, l); return was === null || was === valueOf(next, l); })) continue;
    replaceSheet(state, j, next, profile);
    bump(j);
    rebuilt.push(j.key);
  }
  return rebuilt;
}

// Reconcile live jobs whenever referral state changes: lift referral_pending holds that no longer apply, rebuild sheets
// whose referral fields changed, and drop stale approvals/handouts when a sheet hash changes.
export function syncReferralState(state, profile) {
  const answers = loadAnswers().entries;
  let unparked = 0;
  let rebuilt = 0;
  for (const j of Object.values(state.jobs || {})) {
    if (!['shortlisted', 'prepared', 'apply_ready'].includes(j.status)) continue;
    let changed = false;
    if (j.parked && Array.isArray(j.parked.reasons) && j.parked.reasons.includes('referral_pending') && !referralHold(profile, j)) {
      const rem = j.parked.reasons.filter((r) => r !== 'referral_pending');
      if (rem.length) j.parked = { key: `${j.key}@${j.hash}`, reasons: rem };
      else unpark(j);
      unparked++;
      changed = true;
    }
    // A sheet with a field the writer mapped to the referral or to where they heard of the job is rebuilt: a referral field takes the
    // referrer's name now on file, and a choice made under another referral state is asked again. A changed hash needs a new yes.
    const onField = Boolean(j.sheet && (j.sheet.fields || []).some((f) => f.src === 'referral' || f.src === 'heard_about'));
    const onForm = (j.questions || []).some((q) => ['referral', 'heard_about'].includes((sourceOf(j, q) || {}).source));
    if (j.sheet && j.questions && (onField || onForm)) {
      const prevHash = j.sheet.hash;
      const nextSheet = buildSheet({ job: j, questions: j.questions, profile, answers, drafts: j.drafts || {} });
      if (nextSheet.hash !== prevHash) {
        replaceSheet(state, j, nextSheet, profile);
        rebuilt++;
        changed = true;
      }
    } else if (j.sheet && !j.questions && onField) {
      // No questions to rebuild from: a value that rests on the referral state needs the sheet built again before any yes.
      delete (state.approvals || {})[j.key];
      j.submitNow = null;
      j.approvalShown = null;
      j.inFlight = null;
      j.sheet.passed = false;
      if (j.status === 'apply_ready') j.status = 'prepared';
      rebuilt++;
      changed = true;
    }
    if (changed) bump(j);
  }
  return { unparked, rebuilt };
}
