import { employerName, employerWords } from './employer.mjs';
import { ruleValue } from './overlay.mjs';
import { byMarkThenScore } from './store.mjs';

// Referrals: the person lists once, at the start, the companies where they can get a referral (a plain question, never a choice). A job
// at a listed company is not sent, in any apply mode, before the person has had the chance to get it; a company not on the list is never
// asked about. The skill never reads LinkedIn connections. The list is profile.referralList = {answeredAt, words}; one record per listed
// company is kept in profile.referrals: {company, status, referrer, listedAt, pendingAt, draft}. The person sends the message to the
// referrer themselves, in any channel; the skill never sends it.
//   pending: someone can refer the person, who waits for it    in: the referral is in, apply now    without: apply without it
// askedAt is when the person said they asked the referrer.
const LEGAL_WORDS = new Set(['inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh', 'ag', 'sa', 'bv', 'oy', 'ab', 'pte', 'pty']);
function refWords(company) {
  const w = [...employerWords(company)];
  while (w.length > 1 && LEGAL_WORDS.has(w[w.length - 1])) w.pop();
  return w;
}
// The same company: equal words once legal suffixes are set aside ("Acme, Inc." is "Acme"). Used for anything that fills or acts.
export function sameReferralCompany(a, b) {
  const wa = refWords(a);
  const wb = refWords(b);
  return wa.length > 0 && wa.join(' ') === wb.join(' ');
}
// Maybe the same company: one name's words begin the other's ("Meta" and "Meta Platforms"). Only a hold uses it, because a hold fails
// closed and the person sees which listed company it is for; nothing is filled or sent on it.
export function referralCompanyMayMatch(a, b) {
  const wa = refWords(a);
  const wb = refWords(b);
  if (!wa.length || !wb.length) return false;
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  return short.every((w, i) => w === long[i]);
}
export const referralKey = (company) => employerName(company);
export function referralEntry(profile, company, { loose = false } = {}) {
  const map = (profile && profile.referrals) || {};
  const exactKey = referralKey(company);
  if (exactKey && map[exactKey]) return { key: exactKey, record: map[exactKey] };
  for (const [key, record] of Object.entries(map)) if (record && sameReferralCompany(record.company || key, company)) return { key, record };
  if (loose) for (const [key, record] of Object.entries(map)) if (record && referralCompanyMayMatch(record.company || key, company)) return { key, record };
  return null;
}
// The record for a company, exactly (a referral field is filled from it); `mayBe` is the loose one, for holds and notes only.
export const recordOf = (profile, company) => (referralEntry(profile, company) || {}).record || null;
export const mayBeRecordOf = (profile, company) => (referralEntry(profile, company, { loose: true }) || {}).record || null;
export const DEFAULT_DELAY_DAYS = 7;
// A timing default, not a cap: the person can change the delay in their own words (a referral_delay_days rule).
export const delayDays = (overlay) => { const v = Number(ruleValue(overlay || { rules: [] }, 'referral_delay_days')); return Number.isFinite(v) && v > 0 ? v : DEFAULT_DELAY_DAYS; };

export const referralListAnswered = (profile) => Boolean(profile && profile.referralList && profile.referralList.answeredAt);
// An auto mode with the list unanswered waits for the person, with no time limit; the other modes never wait on it.
export const referralListWaiting = (profile) => String((profile && profile.applyMode) || '').startsWith('auto') && !referralListAnswered(profile);
export const REFERRAL_LIST_LINE = 'Sending on my own waits for one answer: which companies can you get a referral at, or none?';

// The plain question right after the first report, in every apply mode: no options, a normal message.
export const REFERRAL_QUESTION = 'Which companies can you get a referral at? List each one, with the name of the person who can refer you if you like, for example: Company A (their name); Company B. Say none if there are none. You can add or remove one any time by telling me.';

// The list the model read from the person's own words: [{company, referrer}] with the referrer's name only when they gave one, and []
// for none. Which part of their message is a company and which a name is the model's reading; code checks the shape and dedupes.
export function referralListOf(given) {
  if (!Array.isArray(given)) throw new Error('the referral list is a JSON list of {"company", "referrer"}: [] for none');
  const out = new Map();
  for (const it of given) {
    if (!it || typeof it !== 'object' || typeof it.company !== 'string' || !it.company.trim()) throw new Error('each listed company needs its name: {"company", "referrer"}');
    if (it.referrer !== undefined && it.referrer !== null && typeof it.referrer !== 'string') throw new Error('a referrer is the name the person gave, as text');
    const key = employerName(it.company);
    if (!key || out.has(key)) continue;
    out.set(key, { company: it.company.trim(), ...(typeof it.referrer === 'string' && it.referrer.trim() ? { referrer: it.referrer.trim() } : {}) });
  }
  return [...out.values()];
}

// What holds a job: a listed company whose referral is pending, never a company not listed. referralHeld (apply.mjs) says which jobs.
export function referralHold(profile, job) {
  const r = mayBeRecordOf(profile, job.company);
  return r && r.status === 'pending' ? 'referral_pending' : null;
}

const LIVE = ['shortlisted', 'prepared', 'apply_ready'];
const planned = (j) => LIVE.includes(j.status) && j.employerPosting && ['exact', 'confirmed'].includes(j.employerPosting.confidence);

// The message the person sends to ask for the referral, built in code with no model: the role title and the job link of the best planned
// job at the company, at most 300 characters (the title is cut to fit; the link never is). A draft the person asked for in chat replaces
// it while its job is planned.
export const MESSAGE_MAX = 300;
const linkOf = (j) => (j.employerPosting && j.employerPosting.url) || j.url;
export function referralMessage(record, job, firstName = '') {
  const to = String(record.referrer || '').trim().split(/\s+/)[0];
  const company = record.company || (job && job.company) || '';
  const hi = to ? `Hi ${to},` : 'Hi,';
  const end = `Would you be open to referring me? Happy to send my resume. ${firstName ? `Thanks, ${firstName}` : 'Thanks!'}`;
  if (!job) return `${hi} I'm applying for a role at ${company}. ${end}`;
  const make = (title) => `${hi} I'm applying for the ${title} role at ${company}: ${linkOf(job)}. ${end}`;
  const room = MESSAGE_MAX - make('').length;
  return make(job.title.length <= room ? job.title : `${job.title.slice(0, Math.max(0, room - 1)).trimEnd()}…`);
}
// The best planned job at a listed company (by its key in profile.referrals): the one its message names.
export const bestJobAt = (state, profile, key) => Object.values(state.jobs).filter((j) => planned(j) && (referralEntry(profile, j.company, { loose: true }) || {}).key === key).sort(byMarkThenScore)[0] || null;
// What `J referral message` prints: the saved draft while the job it names (`jobKey`, none for a draft with no planned job) is still
// planned, else the built message. A draft for an opening that closed would send its old link.
export function messageOf(state, profile, key) {
  const r = profile.referrals[key];
  const job = bestJobAt(state, profile, key);
  const named = r.draft && r.draft.jobKey ? state.jobs[r.draft.jobKey] : null;
  const draft = r.draft && (r.draft.jobKey ? Boolean(named && planned(named)) : !job) ? r.draft : null;
  const shown = draft ? named : job;
  return { company: r.company || key, referrer: r.referrer || null, jobKey: shown ? shown.key : null, text: draft ? draft.text : referralMessage(r, job, String((profile.facts || {}).first_name || '').trim()) };
}

// The follow-up due: a pending referral at a company with a planned job, after the delay. The clock is pendingAt (the person asked, or
// said "Not yet") or, when that is absent, the earliest planned job at the company (its firstSeen), computed and never written.
export function referralWaiting(state, profile, overlay, now = Date.now()) {
  const groups = new Map();
  for (const j of Object.values(state.jobs)) {
    if (!planned(j)) continue;
    const hit = referralEntry(profile, j.company, { loose: true });
    if (!hit || hit.record.status !== 'pending') continue;
    const k = hit.key;
    const r = hit.record;
    const g = groups.get(k) || { id: k, company: r.company || j.company, jobs: [], since: Infinity };
    g.jobs.push(j.key);
    const t = Date.parse(j.firstSeen);
    if (Number.isFinite(t)) g.since = Math.min(g.since, t);
    groups.set(k, g);
  }
  const due = [];
  for (const g of groups.values()) {
    const r = (profile.referrals || {})[g.id] || mayBeRecordOf(profile, g.company);
    const from = r.pendingAt ? Date.parse(r.pendingAt) : g.since;
    if (Number.isFinite(from) && now - from >= delayDays(overlay) * 86400000) due.push({ id: g.id, company: g.company, jobs: g.jobs });
  }
  return { due };
}

export const followUpQuestion = (company) => ({ questions: [{ header: 'Referral', question: `Is your referral at ${company} in?`, multiSelect: false, options: [
  { label: 'Yes, apply now', description: 'The referral is in: the jobs at this company go on under your apply mode.' },
  { label: 'Not yet', description: 'Keep waiting; I ask again after the same delay.' },
  { label: 'Apply without it', description: 'Apply under your apply mode with no referral.' },
] }] });

// A pending referral shown beside a job the person submits or opens themselves (fill-only, "Find the jobs", a job site): it never blocks.
export const referralNote = (profile, job) => { const r = mayBeRecordOf(profile, job.company); return r && r.status === 'pending' ? `referral pending at ${r.company || job.company}${r.referrer ? `: ${r.referrer}` : ''}` : null; };
