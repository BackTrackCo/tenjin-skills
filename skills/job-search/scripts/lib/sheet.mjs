import { canonical, loadOverlay } from './overlay.mjs';
import { missingFromResume } from './personal.mjs';
import { isFillOnly } from './fillonly.mjs';
import { eeoTextOf } from './profile.mjs';
import { sha } from './dedupe.mjs';
import { recordOf } from './referral.mjs';
import { normLabel } from './store.mjs';
import { matchAnswer } from './answers.mjs';
import { hasParts, matchParts } from './parts.mjs';
import { checkDraft } from './message.mjs';

// Fail-closed stops by label, a layer under the writer's own mapping: a required field stops when one of these matches OR the writer marks
// it sensitive; an optional one is left empty. They only ever stop or ask; they never fill a value.
const FORBIDDEN = /\b(ssn|social security|national id|government id|passport|driver'?s? licen[cs]e|date of birth|birth ?date|birthday|\bdob\b|bank (account|name|details?|information)|routing number|account number|iban|password|tax id)\b|\bid number\b|\bid card\b/i;
// A voluntary demographic field: Greenhouse's compliance and demographic questions (group 'eeo') whatever their label, or a label here.
const EEO = /\b(gender|race|ethnic\w*|hispanic|latino|veteran\w*|disability|sexual orientation|pronouns?|transgender|sex|person of colou?r|military status|first[- ]generation)\b|lgbt/i;
const isEeo = (q) => q.group === 'eeo' || EEO.test(q.label);
// A resume given as text only has no work history with titles: a form that asks for one holds the job, which asks once for the file.
export const NEEDS_HISTORY = /work history|employment history|job titles?|previous (employer|job|role)s?|most recent (role|employer)|current (title|role)/i;

// A box that can bind the person: terms, a consent, an attestation. What kind it is, is the writer's call (its map says "attest",
// "legal" or "work"); these words only keep such a box from being filled from storage before the writer has said. A legal
// acknowledgment always needs the person's own yes. An attestation (the application's own information is true, accurate or complete) is
// covered by the approval in the submit modes; in fill-only (the mode, the job's switch or a fill_only rule), which has no per-job yes,
// it is asked with the acknowledgments, because the person may submit later, or from the phone, without rereading. A box the writer has
// not called attest or work is legal.
const AGREEMENT = /\b(arbitration|privacy (notice|policy|statement)|terms (of (use|service)|and conditions)|data (processing|protection)|i (agree|accept|consent|acknowledge)|consent to|acknowledg|i (confirm|certify|attest|declare|affirm)|accurate and complete|true and (correct|complete)|information (provided |given )?is (true|accurate))/i;
export const ACK_KINDS = ['attest', 'legal'];
const ackKindOf = (m, q) => (m && ACK_KINDS.includes(m.source) ? m.source : m && m.source === 'work' ? null : AGREEMENT.test(q.label) ? 'legal' : null);
// Fill-only as the person set it for this job (fillonly.mjs). "Submit it now" does not lift it here: the attestation was asked before
// that fill, and a lift tied to the sheet's hash must not decide what goes on the sheet.
const attestAsked = (job, profile, overlay) => isFillOnly({ ...job, submitNow: null }, overlay, profile);
// The value an acknowledgment takes: a checkbox is ticked; a dropdown of one or two options (Greenhouse's "I agree", or "Yes / No")
// takes the form's own agreeing option. Both only after the same yes. `decline` is the form's other option ("No"), if any. Null for any
// other field, which the person answers.
const AGREE = /^(yes|i agree|agree|i accept|accept|i acknowledge|acknowledged?|i consent|consent|confirmed?|i confirm|i understand)\b/i;
// "Write it and send" (auto_write) agrees to privacy notices and terms for the person; the mode's own description says so.
export const autoAgrees = (profile = {}) => profile.applyMode === 'auto_write';
export function ackOf(q) {
  if (/check|boolean|bool/i.test(q.type || 'checkbox')) return { value: 'checked', decline: null };
  const opts = (q.options || []).filter(Boolean);
  // A list with one option ("I will read the arbitration agreement below.") has only the agreeing answer.
  const yes = /select/i.test(q.type) && opts.length <= 2 ? (opts.length === 1 ? opts[0] : opts.find((o) => AGREE.test(o.trim()))) : null;
  return yes ? { value: yes, decline: opts.find((o) => o !== yes) || null } : null;
}

// ---- what fills a field: the writer's mapping, checked in code ----------------------------------------------------------
// What a label means is the writer's judgment (the round's writer call maps every field once, `J write-prompt --round`). Code only
// checks the answer's shape and fills the exact stored value: a profile fact by its key, the resume file, the referrer's name, where the
// skill found the job. A key it does not know, or a value it does not have, goes to the person or to new writing, never a guess.
// The right to work, a visa, sponsorship, citizenship, a clearance and relocation are no fact key: their answer depends on the job's
// place, so the writer answers them for each job ("work").
export const FACT_KEYS = ['first_name', 'last_name', 'full_name', 'email', 'phone', 'linkedin', 'github', 'website', 'current_company', 'location', 'salary_expectation', 'current_title', 'school', 'start_date', 'notice_period', 'student_status'];
export const SOURCES = [...FACT_KEYS, 'resume', 'referral', 'heard_about', 'work', ...ACK_KINDS, 'sensitive', 'none'];
// Greenhouse's own field names for its standard fields (the questions API's fields[].name) name the fact exactly.
const GREENHOUSE_FIELDS = { first_name: 'first_name', last_name: 'last_name', email: 'email', phone: 'phone', resume: 'resume' };
// Whole labels that name one contact fact, after normLabel. A field with one of them, no options and the fact in the profile takes that fact
// after Greenhouse's names and before the writer's map, so the person is never asked for a fact they gave. Only the whole label counts:
// "Referrer's email", "LinkedIn or Homepage" or "Phone Number/WhatsApp Number" go to the writer. A work question never goes here: its answer
// depends on the job's place.
const FIXED_LABELS = Object.fromEntries(Object.entries({
  full_name: ['name', 'full name', 'legal name', 'full legal name'],
  first_name: ['first name', 'legal first name', 'given name'],
  last_name: ['last name', 'legal last name', 'surname', 'family name'],
  email: ['email', 'email address', 'e mail'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'mobile phone'],
  linkedin: ['linkedin', 'linkedin profile', 'linkedin url', 'linkedin profile url'],
  github: ['github', 'github url', 'github profile'],
  website: ['website', 'personal website'],
  location: ['location', 'current location', 'where are you currently located'],
}).flatMap(([key, labels]) => labels.map((l) => [l, key])));
export const isFile = (q) => /file/i.test(String(q.type || ''));
const same = (a, b) => String(a).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim() === String(b).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

// One mapping entry, checked: a known source; a choice (heard_about, referral) only when it is one of the form's own options.
export function validSource(entry, q) {
  const e = typeof entry === 'string' ? { source: entry } : entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : null;
  if (!e || !SOURCES.includes(e.source)) return null;
  const out = { source: e.source };
  if (e.option !== undefined && e.option !== null && ['heard_about', 'referral'].includes(e.source)) {
    if (!(q.options || []).includes(e.option)) return null;
    out.option = e.option;
    if (e.by) out.by = e.by;
  }
  return out;
}
// The writer's map for one job, checked field by field against the form's own questions and keyed by the normalized label; a choice
// keeps the context it rests on. An entry that does not check out is left out, so its field stays unmapped.
export function normMap(questions, given, ctx) {
  const out = {};
  if (!given || typeof given !== 'object' || Array.isArray(given)) return out;
  const byLabel = new Map(Object.entries(given).map(([k, v]) => [normLabel(k), v]));
  for (const q of questions || []) {
    const e = validSource(byLabel.get(normLabel(q.label)), q);
    if (e) out[normLabel(q.label)] = e.option !== undefined ? { ...e, by: ctx } : e;
  }
  return out;
}
export const sourceOf = (job, q) => (q.ghField && GREENHOUSE_FIELDS[q.ghField] ? { source: GREENHOUSE_FIELDS[q.ghField] } : validSource(((job && job.fieldMap) || {})[normLabel(q.label)], q));
// A question about the right to work or a place ("work"): its answer holds for its own job only.
export const isWork = (job, q) => (sourceOf(job, q) || {}).source === 'work';
// The job's place as the writer and the person read it: every place the board lists (else the city and region), the country, remote.
export const placeText = (job) => [job.rawLocation || [job.city, job.region].filter(Boolean).join(', '), job.country, job.remote ? 'remote' : null].filter(Boolean).join(', ');

// Where the skill found the job, from the URLs and the record it keeps (a fact): the answer to "where did you hear about us".
export function recordedSource(job) {
  const from = String(job.fromPost || job.sourceUrl || '');
  if (/(^|\/\/)(www\.)?(x|twitter)\.com\//i.test(from)) return 'x';
  if (job.via === 'hn' || /ycombinator\.com|hacker-?news/i.test(from)) return 'hn';
  if (/linkedin\.com/i.test(from)) return 'linkedin';
  if (job.via === 'routed' || job.via === 'web') return 'posting';
  return 'employer';
}
const PHRASE = { linkedin: 'LinkedIn', x: 'X', hn: 'Hacker News', posting: 'Job board' };
export function heardPhrase(job) {
  const src = recordedSource(job);
  if (src !== 'employer') return PHRASE[src];
  const sys = job.employerPosting && job.employerPosting.system;
  return sys && sys !== 'employer_site' ? `${sys[0].toUpperCase()}${sys.slice(1).replace(/_/g, ' ')} job board` : 'Company careers page';
}
// What the writer's choice for a "heard about" or referral field rests on: a choice made under another context is no choice.
export function mapContext(job, profile = {}) {
  const rec = recordOf(profile, job.company) || {};
  return { heard: heardPhrase(job), referrer: rec.referrer && ['pending', 'in'].includes(rec.status) ? rec.referrer : null };
}
// A pick rests on where the job was found and on whether a referrer is on file (not on the referrer's name).
const sameContext = (a, b) => Boolean(a && b) && a.heard === b.heard && Boolean(a.referrer) === Boolean(b.referrer);

export { checkDraft };

// Greenhouse's questions=true shape: questions, location_questions, compliance, demographic_questions. A demographic question has no
// fields: its type and its options (`answer_options`) are on the question itself.
export function parseGreenhouseQuestions(json) {
  const out = [];
  const take = (q, group) => {
    if (!q || !q.label) return;
    const f = (q.fields && q.fields[0]) || {};
    if (f.type === 'input_hidden') return; // the page sets it (a place's longitude and latitude): nobody answers it
    const values = f.values && f.values.length ? f.values : q.answer_options || [];
    out.push({ label: q.label, required: q.required === true, type: f.type || q.type || 'input_text', group, options: values.map((v) => v.label), maxLength: q.max_length || null, ...(typeof f.name === 'string' && GREENHOUSE_FIELDS[f.name] ? { ghField: f.name } : {}) });
  };
  for (const q of json.questions || []) take(q, 'application');
  for (const q of json.location_questions || []) take(q, 'location');
  for (const c of json.compliance || []) for (const q of c.questions || []) take(q, 'eeo');
  for (const q of (json.demographic_questions && json.demographic_questions.questions) || []) take({ ...q, label: q.label || q.question }, 'eeo');
  return out;
}

export const TAGS = ['fact', 'upload', 'answer', 'record', 'ack', 'new_writing'];

// Every field carries one source tag:
//   fact: a profile value by the writer's mapped key, or the referrer's name the person gave (a voluntary demographic answer matched
//         from the person's own text included)
//   upload: the resume file
//   answer: an earlier answer the person gave to the same normalized question (for a work field, one given on the same job)
//   record: where the skill found the job, as a phrase, or the form's own option the writer picked for it
//   new_writing: drafted text the person has not approved for this exact question
// A field nobody has mapped yet waits for the round's writer call while the job is being prepared (`unmapped`); after that, a required
// one is asked of the person and an optional one stays empty.
export function buildSheet({ job, questions, profile, answers = [], drafts = {}, overlay = loadOverlay() }) {
  // A contact fact the profile lacks and the saved resume holds exactly once is used as saved (the same value `J fact set` would store).
  const facts = { ...(profile.facts || {}), ...missingFromResume(profile) }; // a saved fact is never in missingFromResume, so it wins
  // A form's full name is the first and last name the person gave, when they saved no full name of their own.
  const names = [facts.first_name, facts.last_name].map((x) => String(x ?? '').trim());
  if (!String(facts.full_name ?? '').trim() && names.every(Boolean)) facts.full_name = names.join(' ');
  const fields = [];
  const unanswered = [];
  const forbidden = [];
  const unmapped = [];
  let eeoMissing = false;
  const eeoFields = [];
  const preparing = !job.mappedAt && ['new', 'reviewed', 'shortlisted'].includes(job.status);
  const ctx = mapContext(job, profile);
  for (const q of questions) {
    // Greenhouse's own field name first, then the fixed labels (only with the fact in hand), then the writer's map.
    const fixed = !(q.ghField && GREENHOUSE_FIELDS[q.ghField]) && !isFile(q) && !(q.options || []).filter(Boolean).length && FIXED_LABELS[normLabel(q.label)];
    const m = fixed && String(facts[fixed] ?? '').trim() ? { source: fixed } : sourceOf(job, q);
    if (FORBIDDEN.test(q.label)) {
      if (q.required) forbidden.push(q.label);
      continue;
    }
    const nl = normLabel(q.label);
    let value;
    let tag;
    let src = null;
    const ask = (why, extra = {}) => ({ label: q.label, why, ask: true, ...(q.options && q.options.length ? { options: q.options } : {}), ...(hasParts(q) ? { type: q.type, parts: q.parts || null } : {}), ...extra });
    let open = null; // why a required field has no value, for the person
    if (isFile(q) && m && m.source === 'resume') {
      value = '<resume>';
      tag = 'upload';
    } else if (!m && preparing && AGREEMENT.test(q.label)) {
      unmapped.push(q.label); // the writer says what kind of box it is
      continue;
    } else if (ackKindOf(m, q) && ackOf(q)) {
      const kind = ackKindOf(m, q);
      const { value: yes, decline } = ackOf(q);
      src = kind;
      // "Write it and send" (auto_write) agrees to legal terms too, under the person's choice of that mode; every other mode asks them.
      const needsAsk = (kind === 'legal' && !autoAgrees(profile)) || attestAsked(job, profile, overlay);
      if (!needsAsk || (job.acks || {})[nl]) {
        value = yes;
        tag = 'ack';
      } else if ((job.declined || {})[nl] && (decline || q.required !== true)) {
        // The person declined: the form's own decline option, which a required field takes too; else an optional field stays empty.
        if (!decline) continue;
        value = decline;
        tag = 'ack';
      } else {
        unanswered.push({ label: q.label, why: kind === 'legal' ? 'a legal acknowledgment needs the person\'s own yes' : 'the attestation is asked in fill-only', ack: kind });
        continue;
      }
    } else if (ackKindOf(m, q)) {
      open = ask('an agreement in a field the person fills themselves');
    } else if (isEeo(q)) {
      // The person's own text (profile.eeoText) is kept in code; matching it to this form's own options is judgment in the skill,
      // recorded per job and field with `J eeo answer`. A field the text does not answer is never guessed: it is asked again, as a
      // plain question, before the fill.
      const mine = (job.eeoAnswers || {})[nl];
      // An optional field the person skipped stays empty and is not asked again on a later form; a required field is never skipped.
      const skipped = q.required !== true && (profile.eeoSkipped || []).includes(nl);
      const offered = !q.options || !q.options.length || q.options.includes(mine);
      if (skipped) {
        continue;
      } else if (mine && offered && eeoTextOf(profile)) {
        value = mine;
        tag = 'fact';
      } else {
        eeoMissing = true;
        eeoFields.push({ label: q.label, options: q.options || [], required: q.required === true, noText: !eeoTextOf(profile) });
      }
    } else if (m && m.source === 'sensitive') {
      if (q.required) forbidden.push(q.label);
      continue;
    } else if (isFile(q)) {
      if (!m && preparing) { unmapped.push(q.label); continue; } // the writer says whether it takes the resume
      open = { label: q.label, why: 'a file field the skill has no file for', file: true };
    } else {
      const work = m && m.source === 'work';
      const earlier = matchAnswer(q, answers, work ? job.key : null);
      const options = (q.options || []).filter(Boolean);
      // The referrer's name the person gave wins over an earlier answer, never a guess. A field nobody has mapped waits for the writer
      // before any earlier answer fills it: the writer says whether it is a work question, whose answer holds for its own job only.
      if (!m && preparing) {
        unmapped.push(q.label);
        continue;
      } else if (m && m.source === 'referral' && ctx.referrer && !options.length) {
        value = ctx.referrer;
        tag = 'fact';
        src = 'referral';
      } else if (m && m.source === 'referral' && ctx.referrer && m.option && sameContext(m.by, ctx)) {
        value = m.option;
        tag = 'record';
        src = 'referral';
      } else if (earlier) {
        value = earlier.answer;
        tag = 'answer';
      } else if (!m) {
        open = ask('no one said what fills this field');
      } else if (work) {
        // The writer's answer for this job's place, the form's own option when it has options; null when the person's note does not
        // settle it, and then the person answers for this job.
        const d = typeof drafts[q.label] === 'string' ? drafts[q.label] : null;
        const pick = d && (options.length ? options.find((o) => same(o, d)) : d);
        if (pick) { value = pick; tag = 'new_writing'; } else open = ask('the person\'s note does not settle it for this job\'s place');
      } else if (FACT_KEYS.includes(m.source)) {
        const v = facts[m.source];
        if (v === undefined || v === '') open = { label: q.label, why: 'no fact, earlier answer or checked draft', factKey: m.source, ...(hasParts(q) ? { type: q.type, parts: q.parts || null } : {}) };
        else if (!options.length) { value = String(v); tag = 'fact'; }
        else {
          // The stored value, only when it is one of the form's own options; anything else is the person's choice, never a guess.
          const hit = options.find((o) => same(o, v));
          if (hit) { value = hit; tag = 'fact'; } else open = ask('the profile value is not one of the form\'s options');
        }
      } else if (m.source === 'heard_about') {
        if (!options.length) { value = ctx.heard; tag = 'record'; src = 'heard_about'; }
        else if (m.option && sameContext(m.by, ctx)) { value = m.option; tag = 'record'; src = 'heard_about'; }
        else open = ask('which option fits is the person\'s choice');
      } else if (m.source === 'referral') {
        open = ask('no referrer is recorded for this company');
      } else if (options.length) {
        open = ask('a choice the profile does not answer');
      } else if (drafts[q.label] === null) {
        open = ask('the writer could not answer it from the facts');
      } else if (drafts[q.label] !== undefined) {
        const problems = checkDraft(drafts[q.label], { limit: q.maxLength, profile });
        if (!problems.length) {
          value = drafts[q.label];
          tag = 'new_writing';
        } else if (q.required) {
          unanswered.push({ label: q.label, why: `draft failed: ${problems.join(', ')}` });
          continue;
        }
      }
    }
    if (value === undefined) {
      if (q.required && !(isEeo(q) && eeoMissing)) unanswered.push(open || { label: q.label, why: 'no fact, earlier answer or checked draft', ...(hasParts(q) ? { type: q.type, parts: q.parts || null } : {}) });
      continue;
    }
    // A field made of several controls carries each part's value, as the form spells it; an answer that does not match every part's own
    // options is asked again, never guessed.
    if (Array.isArray(q.parts) && q.parts.length && tag !== 'upload' && tag !== 'ack') {
      const pv = matchParts(q.parts, value);
      if (!pv) {
        if (q.required) unanswered.push({ label: q.label, why: 'the answer does not match the form\'s own parts', ...(m && FACT_KEYS.includes(m.source) ? { factKey: m.source } : { ask: true }), type: q.type, parts: q.parts });
        continue;
      }
      fields.push({ label: q.label, value: pv.map((p) => p.value).join(' '), tag, required: q.required, parts: pv, ...(src ? { src } : {}) });
      continue;
    }
    fields.push({ label: q.label, value, tag, required: q.required, ...(src ? { src } : {}) });
  }
  const sheet = { job: job.key, fields, unanswered, forbidden, unmapped, eeoMissing, eeoFields };
  sheet.hash = sha(canonical({ job: job.key, fields: fields.map((f) => [f.label, f.value]), open: [...unanswered.map((u) => u.label), ...forbidden, ...unmapped].sort() })).slice(0, 16);
  return sheet;
}

// sheet check: the sheet itself, then the live form against the sheet.
export function checkSheet(sheet, live = null) {
  const problems = [];
  if (sheet.forbidden.length) problems.push(`form asks for something the skill never fills: ${sheet.forbidden.join(', ')}`);
  if ((sheet.unmapped || []).length) problems.push(`fields wait for the writer to say what fills them: ${sheet.unmapped.join(', ')}`);
  if (sheet.unanswered.length) problems.push(`unanswered required fields: ${sheet.unanswered.map((u) => u.label).join(', ')}`);
  if (sheet.eeoMissing) problems.push('a voluntary demographic field has no answer from the person\'s own text yet');
  if (sheet.fields.some((f) => !TAGS.includes(f.tag))) problems.push('a field has no source tag');
  if (live) {
    const known = new Set(sheet.fields.map((f) => normLabel(f.label)));
    // An optional live field the sheet does not hold (one the skill leaves empty, a bank detail, one added since) stays empty: only a
    // required one stops.
    for (const f of live) {
      if (!f.required) continue;
      if (FORBIDDEN.test(f.label)) problems.push(`live form asks for ${f.label}`);
      else if (!known.has(normLabel(f.label))) problems.push(`live form has a required field the sheet lacks: ${f.label}`);
    }
  }
  return { ok: problems.length === 0, problems };
}

// Before submit: the values read back from the page must equal the sheet, less the fields the fill left empty (`skip`: the handout's
// skipFields, kept on the job while it is handed out), so the fill and the read-back use one list of fields. A ticked box (an ack of
// value "checked") reads back as true, checked, yes or on; a consent's dropdown choice, its yes or its decline ("No"), must match exactly.
export function checkReadBack(sheet, read, skip = []) {
  const problems = [];
  const fields = [];
  const by = new Map(read.map((r) => [normLabel(r.label), String(r.value ?? '').trim()]));
  const filled = sheet.fields.filter((f) => !skip.includes(f.label));
  for (const f of filled) {
    if (f.value === '<resume>') continue;
    if (Array.isArray(f.parts) && f.parts.length) {
      // Each part's control is compared with its own value; a read of the whole field is compared with the parts joined.
      const r = read.find((x) => x && normLabel(x.label) === normLabel(f.label));
      const bad = f.parts.filter((p) => {
        const mine = r && Array.isArray(r.parts) ? r.parts.find((x) => String(x.name).trim().toLowerCase() === String(p.name).trim().toLowerCase()) : null;
        return !mine || String(mine.value ?? '').trim() !== String(p.value).trim();
      });
      const whole = r && !Array.isArray(r.parts) && String(r.value ?? '').trim() === String(f.value).trim();
      if (!whole && bad.length) { for (const p of bad) problems.push(`read-back differs: ${f.label} (${p.name})`); fields.push({ label: f.label, value: r ? (Array.isArray(r.parts) ? r.parts.map((x) => `${x.name}: ${x.value ?? ''}`).join('; ') : String(r.value ?? '')) : null, parts: bad.map((p) => p.name) }); }
      continue;
    }
    const got = by.get(normLabel(f.label));
    if (got !== String(f.value).trim() && !(f.tag === 'ack' && f.value === 'checked' && /^(true|checked|yes|on)$/i.test(got || ''))) { problems.push(`read-back differs: ${f.label}`); fields.push({ label: f.label, value: got === undefined ? null : got }); }
  }
  // A field the form holds that the fill did not write, with a value in it, was filled by something other than the sheet.
  const known = new Set(filled.map((f) => normLabel(f.label)));
  for (const r of read) if (r && !known.has(normLabel(r.label)) && String(r.value ?? '').trim() !== '') { problems.push(`a field the sheet does not hold has a value: ${r.label}`); fields.push({ label: r.label, value: String(r.value).trim(), extra: true }); }
  return { ok: problems.length === 0, problems, fields };
}

// A complete sheet before any fill: every required field on the live form must have an answer on the sheet. A required field the
// sheet lacks is added to `unanswered`: a box that reads as an agreement as a legal `ack` (the writer never saw it, so it never says it is
// only an attestation), anything else as `live`. Returns the labels added.
export function completeFromLive(job, live, profile = {}, overlay = { rules: [] }) {
  const sheet = job.sheet;
  const known = new Set(sheet.fields.map((f) => normLabel(f.label)));
  const asked = new Set((sheet.unanswered || []).map((u) => normLabel(u.label)));
  const added = [];
  let changed = false;
  for (const f of live || []) {
    const nl = normLabel(f.label);
    if (!f.required || known.has(nl) || asked.has(nl) || FORBIDDEN.test(f.label)) continue;
    // A required voluntary demographic field: asked in the session before the fill, as a plain question, never guessed.
    if (isEeo(f)) {
      const mine = (job.eeoAnswers || {})[nl];
      if (mine && eeoTextOf(profile) && (!(f.options || []).length || f.options.includes(mine))) {
        sheet.fields.push({ label: f.label, value: mine, tag: 'fact', required: true });
        changed = true;
      } else {
        (sheet.eeoFields ||= []).push({ label: f.label, options: f.options || [], required: true, noText: !eeoTextOf(profile) });
        sheet.eeoMissing = true;
      }
      continue;
    }
    const ack = AGREEMENT.test(f.label) ? ackOf(f) : null;
    const kind = ack ? 'legal' : null;
    if (kind && ((job.acks || {})[nl] || (autoAgrees(profile) && !attestAsked(job, profile, overlay)))) {
      sheet.fields.push({ label: f.label, value: ack.value, tag: 'ack', required: true, src: kind });
      changed = true;
    } else {
      // A consent keeps the live field's type and options, so its question offers the form's own decline answer ("No").
      sheet.unanswered.push(kind ? { label: f.label, why: 'needs the person\'s own yes', ack: kind, live: true, type: f.type, options: f.options || [] } : { label: f.label, why: 'required on the live form with no answer on the sheet', live: true, options: f.options || [], ...(hasParts(f) ? { type: f.type, parts: f.parts || null } : {}) });
      added.push(f.label);
    }
  }
  if (changed) sheet.hash = sha(canonical({ job: job.key, fields: sheet.fields.map((f) => [f.label, f.value]) })).slice(0, 16);
  return added;
}
