import { applyOp, bump, loadState, updateState } from './store.mjs';
import { HEARD, buildSheet, checkSheet, parseGreenhouseQuestions } from './sheet.mjs';
import { loadAnswers } from './answers.mjs';
import { guardedFetch } from './net.mjs';
import { park, plannedJobs, unpark } from './work.mjs';
import { loadOverlay } from './overlay.mjs';
import { draftSpecificityWarnings, parseWritingResult } from './writing.mjs';
import { EMPLOYEE_OPTION, REFERRED_BY, recordOf, referralHold } from './referral.mjs';

// The sheet check, shared by `J sheet check` and the prepare step: a passing sheet moves a prepared job to apply_ready; a
// failing one parks the job with the reason and the names of what is missing.
// A LinkedIn profile is thin: employers with dates and no job titles. A form that needs a file, or work history with titles,
// holds only that job and asks once for a resume file or the text.
export const NEEDS_HISTORY = /work history|employment history|job titles?|previous (employer|job|role)s?|most recent (role|employer)|current (title|role)/i;
export const SHEET_HOLDS = ['needs_facts', 'unknown_field', 'forbidden_field', 'form_changed', 'eeo_missing', 'needs_resume_file'];
export function checkJobSheet(job, live = null, profile = {}) {
  const r = checkSheet(job.sheet, live);
  if (profile.resumeThin && [...(job.sheet.fields || []), ...(job.sheet.unanswered || [])].some((f) => NEEDS_HISTORY.test(f.label))) {
    job.sheet.passed = false;
    park(job, ['needs_resume_file']);
    return { ok: false, problems: ['the form needs work history with job titles and the resume is a LinkedIn profile: a file or the text is needed'] };
  }
  job.sheet.passed = r.ok;
  if (r.ok) {
    job.awaitingApproval = false;
    // A passing sheet check lifts only a hold the sheet itself caused; a stop (a bot check, a login, a suspected injection, a
    // read-back that failed) stays until the person or `J unpark` lifts it.
    if (!job.parked || job.parked.reasons.every((x) => SHEET_HOLDS.includes(x))) unpark(job);
    if (job.status === 'prepared') job.status = 'apply_ready';
  } else {
    const facts = job.sheet.unanswered.filter((u) => u.factKey || u.ack).map((u) => u.factKey || `ack:${u.ack}`);
    job.missingFacts = [...new Set(facts)];
    // Attended ("Ask me each time"): a missing fact is asked inside the approval itself, so the job is not parked: it waits
    // prepared, and `J approve <key> --facts` saves the answers, completes the sheet and records the yes. An auto mode holds
    // the job as needs_facts, as before.
    const attended = !profile.applyMode || ['attended', 'fill_only', 'open_only'].includes(profile.applyMode);
    if (attended && facts.length && facts.length === job.sheet.unanswered.length && !job.sheet.eeoMissing && !job.sheet.forbidden.length) {
      job.awaitingApproval = true;
      unpark(job);
      return r;
    }
    park(job, [job.sheet.eeoMissing ? 'eeo_missing' : facts.length && facts.length === job.sheet.unanswered.length ? 'needs_facts' : job.sheet.unanswered.length ? 'unknown_field' : job.sheet.forbidden.length ? 'forbidden_field' : 'form_changed']);
  }
  return r;
}

// Required free-text questions that no fact, earlier answer or draft covers: the only work a writer is for. A fact the
// profile lacks is a question to the person; a draft that failed its checks stops the job.
export const writableFields = (sheet) => (sheet.unanswered || []).filter((u) => !u.factKey && !u.ack && !u.live && !/^draft failed/.test(u.why));

const questionsUrl = (job) => {
  const ep = job.employerPosting;
  return ep && ep.system === 'greenhouse' && ep.token && ep.jobId ? `https://boards-api.greenhouse.io/v1/boards/${ep.token}/jobs/${ep.jobId}?questions=true` : null;
};

// Prepare in code. A shortlisted job's sheet is built from its questions (Greenhouse publishes them; Lever and Ashby need the
// browser first, which stays a model step). A sheet with no new writing is checked and goes straight to apply_ready, with no
// model. A sheet that needs writing waits for the round's one writer call.
export async function prepareInCode({ fetch, profile }) {
  const fetched = {};
  for (const j of Object.values(loadState().jobs)) {
    if (j.status !== 'shortlisted' || j.questions || j.questionsTried || !fetch) continue;
    const url = questionsUrl(j);
    if (!url) continue;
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
        if (fetch && questionsUrl(j) && !j.questionsTried) j.questionsTried = true; // a failed fetch: the model step takes it
        out.waiting.push(j.key);
        continue;
      }
      if (j.needsWriting && !Object.keys(j.drafts || {}).length) continue; // waits for the round's writer call
      const sheet = buildSheet({ job: j, questions: j.questions, profile, answers, drafts: j.drafts || {} });
      j.sheet = { ...sheet, passed: false };
      if (writableFields(sheet).length) {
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

// The round's writer result for the sheets: each job's drafts are checked, the sheet is rebuilt and checked, and a passing
// sheet moves on. A failed answer stops that job and goes in the report.
export function applyRoundDrafts(state, answers, profile) {
  const res = { written: 0, stopped: 0, genericDrafts: [] };
  const known = loadAnswers().entries;
  for (const [key, obj] of Object.entries(answers || {})) {
    const j = state.jobs[key];
    if (!j || j.status !== 'shortlisted' || !j.questions) continue;
    const want = new Set(writableFields(j.sheet || { unanswered: [] }).map((u) => u.label));
    const r = parseWritingResult(JSON.stringify(obj || {}), j.questions.filter((q) => want.has(q.label)), profile);
    j.drafts = { ...(j.drafts || {}), ...r.drafts };
    if (!r.ok) {
      j.status = 'stopped';
      j.needsWriting = false;
      state.held.push({ reason: 'stopped', detail: `${j.company}: writing failed` });
      res.stopped++;
      continue;
    }
    const sw = draftSpecificityWarnings(r.drafts, j);
    if (sw.length) {
      j.draftWarnings = sw.map((x) => x.warning);
      res.genericDrafts.push({ key, company: j.company, warnings: j.draftWarnings });
    } else delete j.draftWarnings;
    j.needsWriting = false;
    const sheet = buildSheet({ job: j, questions: j.questions, profile, answers: known, drafts: j.drafts });
    j.sheet = { ...sheet, passed: false };
    applyOp(state, { op: 'transition', key, to: 'prepared' });
    checkJobSheet(j, null, profile);
    res.written++;
  }
  return res;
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
    const hasRefField = (j.sheet && Array.isArray(j.sheet.fields) && j.sheet.fields.some((f) => REFERRED_BY.test(f.label) || HEARD.test(f.label) || (f.tag === 'fact' && EMPLOYEE_OPTION.test(String(f.value || '')))))
      || (Array.isArray(j.questions) && j.questions.some((q) => REFERRED_BY.test(q.label) || HEARD.test(q.label)));
    if (hasRefField && j.sheet && j.questions) {
      const prevHash = j.sheet.hash;
      const nextSheet = buildSheet({ job: j, questions: j.questions, profile, answers, drafts: j.drafts || {} });
      if (nextSheet.hash !== prevHash) {
        delete (state.approvals || {})[j.key];
        j.submitNow = null;
        j.approvalShown = null;
        j.inFlight = null;
        if (j.status === 'apply_ready') j.status = 'prepared';
        j.sheet = { ...nextSheet, passed: false };
        checkJobSheet(j, null, profile);
        rebuilt++;
        changed = true;
      }
    } else if (j.sheet && Array.isArray(j.sheet.fields)) {
      const rec = recordOf(profile, j.company) || {};
      const referrer = rec.referrer && ['pending', 'in'].includes(rec.status) ? rec.referrer : null;
      const stale = j.sheet.fields.some((f) => {
        if (REFERRED_BY.test(f.label)) return String(f.value || '') !== String(referrer || '');
        if (f.tag === 'fact' && EMPLOYEE_OPTION.test(String(f.value || ''))) return !referrer;
        return false;
      });
      if (stale) {
        delete (state.approvals || {})[j.key];
        j.submitNow = null;
        j.approvalShown = null;
        j.inFlight = null;
        j.sheet.passed = false;
        if (j.status === 'apply_ready') j.status = 'prepared';
        rebuilt++;
        changed = true;
      }
    }
    if (changed) bump(j);
  }
  return { unparked, rebuilt };
}
