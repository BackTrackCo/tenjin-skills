// What a search must never carry: the person's own name, email, phone and profile handles.
// What the skill knows about the person that no search holds: the name, the email and the phone from the profile facts, and from
// the resume text each email address, each phone number and the handle of a LinkedIn or GitHub link (5 characters or more). A name is
// not guessed from the resume.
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
