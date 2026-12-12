import { employerName } from './employer.mjs';

// "Also worked at" hints. A match by employer or school alone is no hint. A hint counts only for the same past employer when that
// employer is small (an employee range that tops out at 50 or fewer), or, for a big one, when one profile read of the candidate shows
// dates at that employer overlapping the person's. Code checks only those facts; whether two people with these titles likely worked
// together is a judgment, so the hint carries both titles for the model and the person. Fail closed: no titles or dates, no hint.

// "2021-03" -> months since year 0; "2021" -> January for a start and December for an end; nothing -> null.
function months(date, end) {
  const m = /^(\d{4})(?:-(\d{2}))?/.exec(String(date || ''));
  if (!m) return null;
  return Number(m[1]) * 12 + (m[2] ? Number(m[2]) - 1 : end ? 11 : 0);
}
// Two stints overlap when both have a start date; a missing end means still there.
export function overlaps(a, b, now = Date.now()) {
  const as = months(a.start, false);
  const bs = months(b.start, false);
  if (as === null || bs === null) return false;
  const nowM = new Date(now).getUTCFullYear() * 12 + new Date(now).getUTCMonth();
  const ae = a.end ? months(a.end, true) : nowM;
  const be = b.end ? months(b.end, true) : nowM;
  if (ae === null || be === null) return false;
  return as <= be && bs <= ae;
}

// The upper bound of an employee range ("11-50" -> 50, "501-1K" -> 1000, "10K+" -> Infinity); null when it says nothing.
export function employeeUpper(range) {
  const s = String(range || '').trim().toUpperCase().replace(/,/g, '');
  if (!s) return null;
  if (s.endsWith('+')) return Infinity;
  const n = (t) => { const m = /^(\d+(?:\.\d+)?)(K?)$/.exec(t); return m ? Number(m[1]) * (m[2] ? 1000 : 1) : null; };
  const parts = s.split('-').map((x) => x.trim());
  const last = n(parts[parts.length - 1]);
  return last;
}
export const isSmall = (range) => { const u = employeeUpper(range); return u !== null && u <= 50; };

// The stints at one employer in a history [{company, title, start, end}].
export const stintsAt = (history, company) => (history || []).filter((h) => h && employerName(h.company) === employerName(company));

// The big-employer check: overlapping dates at that employer, from the two histories, with both titles kept for the judgment.
export function bigEmployerMatch(personHistory, candidateHistory, employer, now = Date.now()) {
  for (const p of stintsAt(personHistory, employer)) {
    for (const c of stintsAt(candidateHistory, employer)) {
      if (!p.title || !c.title) continue;
      if (overlaps(p, c, now)) return { theirTitle: c.title, yourTitle: p.title, overlapWith: { start: c.start, end: c.end } };
    }
  }
  return null;
}
