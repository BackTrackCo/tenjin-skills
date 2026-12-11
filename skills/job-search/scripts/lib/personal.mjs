import path from 'node:path';
import { stateDir, writeJsonAtomic } from './paths.mjs';
import { validateProfile } from './profile.mjs';
// What a search must never carry: the person's own name, email, phone and profile handles.
// What the skill knows about the person that no search holds: the name, the email and the phone from the profile facts, and from
// the resume text each email address, each phone number and the handle of a LinkedIn or GitHub link (5 characters or more). A name is
// not guessed from the resume.
// The saved resume text when the person gave it: a file, pasted text or a link. The text the router read from a LinkedIn profile is
// assembled from fields, not the person's prose, so it is not offered as their writing. Empty string when there is none.
export function givenResumeText(profile) {
  const p = profile || {};
  const text = String(p.resumeText || '').trim();
  if (!text) return '';
  if (p.resumeSource === 'link' && /linkedin\.com/i.test(String(p.resumeUrl || ''))) return '';
  return text;
}
export function personalOf(profile) {
  const f = (profile && profile.facts) || {};
  const resume = String((profile && profile.resumeText) || '');
  const first = String(f.first_name || '').trim();
  const last = String(f.last_name || '').trim();
  const name = String(f.full_name || f.name || `${first} ${last}`).trim();
  const out = [];
  if (name.split(/\s+/).length >= 2) out.push({ label: 'name', value: name.toLowerCase() });
  if (/@/.test(String(f.email || ''))) out.push({ label: 'email', value: String(f.email).trim().toLowerCase() });
  const digits = String(f.phone || '').replace(/\D/g, '');
  if (digits.length >= 7) out.push({ label: 'phone', digits: digits.slice(-10) });
  for (const e of resume.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) || []) out.push({ label: 'email', value: e.toLowerCase() });
  for (const m of resume.match(/\+?\d[\d\s().-]{5,}\d/g) || []) { const d = m.replace(/\D/g, ''); if (d.length >= 10 && d.length <= 15 && !/^(?:\d{4}[\s.-]+)+\d{4}$/.test(m.trim())) out.push({ label: 'phone', digits: d.slice(-10) }); }
  // a handle only from a profile link: linkedin.com/in/<h>, or github.com/<h> with nothing after the handle (a project link such as
  // github.com/kubernetes/kubernetes is not the person's). Punctuation after the handle is allowed (a full stop ends a sentence). An
  // organization page alone on a line (github.com/acme) looks like a profile link and is read as one: that case is left as it is.
  for (const m of resume.matchAll(/(?:linkedin\.com\/in|github\.com)\/([A-Za-z0-9_-]{5,})(?=\/?(?:[\s)\],;|?#.!:]|$))/gi)) out.push({ label: 'profile link', value: m[1].toLowerCase(), word: true });
  return out;
}
export const personalIn = (text, personal) => {
  const t = String(text).toLowerCase();
  const d = t.replace(/\D/g, '');
  const hit = personal.find((x) => (x.word ? new RegExp(`(^|[^a-z0-9])${x.value.replace(/[^a-z0-9]/g, '\\$&')}($|[^a-z0-9])`).test(t) : x.value ? t.includes(x.value) : d.includes(x.digits)));
  return hit ? hit.label : null;
};

// The contact facts that the saved resume text holds exactly once, found by pattern and never guessed: an email, a phone number, a LinkedIn
// profile link or handle and a GitHub profile link. A fact with two or more different candidates is left out, so the person is still asked for it.
// The name is not read here: it is a semantic read that the agent does from the resume text (`J resume show`). A website is not read either.
export function resumeFacts(profile) {
  const text = String((profile && profile.resumeText) || '');
  const out = {};
  const only = (list) => (new Set(list.map((x) => x.key)).size === 1 ? list[0].value : null);
  const emails = (text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) || []).map((e) => ({ key: e.toLowerCase(), value: e }));
  const email = only(emails);
  if (email) out.email = email;
  const phones = [];
  for (const m of text.match(/\+?\d[\d\s().-]{5,}\d/g) || []) { const d = m.replace(/\D/g, ''); if (d.length >= 10 && d.length <= 15 && !/^(?:\d{4}[\s.-]+)+\d{4}$/.test(m.trim())) phones.push({ key: d.slice(-10), value: m.trim() }); }
  const phone = only(phones);
  if (phone) out.phone = phone;
  const handles = (re) => [...text.matchAll(re)].map((m) => ({ key: m[1].toLowerCase(), value: m[1] }));
  // A profile link, or a handle with no link written as "LinkedIn: <handle>" between line ends or separators ("| LinkedIn: pat-example |").
  const li = only([...handles(/linkedin\.com\/in\/([A-Za-z0-9_%-]{5,})(?=\/?(?:[\s)\],;|?#.!:]|$))/gi), ...handles(/(?:^|[|,;•·])[ \t]*LinkedIn:[ \t]*([A-Za-z0-9_-]{3,100})[ \t]*(?=$|[|,;•·])/gim)]);
  if (li) out.linkedin = `https://www.linkedin.com/in/${li}`;
  const gh = only(handles(/github\.com\/([A-Za-z0-9_-]{5,})(?=\/?(?:[\s)\],;|?#.!:]|$))/gi));
  if (gh) out.github = `https://github.com/${gh}`;
  return out;
}
// The facts a form needs that the profile does not hold, taken from the resume. Saved facts always win.
export function missingFromResume(profile) {
  const saved = (profile && profile.facts) || {};
  const found = resumeFacts(profile);
  return Object.fromEntries(Object.entries(found).filter(([k]) => saved[k] === undefined || String(saved[k]).trim() === ''));
}

// Saves what missingFromResume finds as profile facts, as `J fact set` would, and returns the facts with the one line that says so (a statement
// for the person). One function for the sheet commands and for upkeep. Null when there is nothing to take or the profile would not validate.
const FACT_WORDS = { email: 'email', phone: 'phone number', linkedin: 'LinkedIn link', github: 'GitHub link' };
export function takeResumeFacts(profile) {
  const taken = missingFromResume(profile);
  const keys = Object.keys(taken);
  if (!keys.length) return null;
  const next = { ...profile, facts: { ...(profile.facts || {}), ...taken } };
  if (validateProfile(next).length) return null;
  writeJsonAtomic(path.join(stateDir(), 'profile.json'), next);
  const names = keys.map((k) => FACT_WORDS[k] || k);
  return { taken, say: `I use the ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]} from your resume: ${keys.map((k) => taken[k]).join(', ')}.` };
}
