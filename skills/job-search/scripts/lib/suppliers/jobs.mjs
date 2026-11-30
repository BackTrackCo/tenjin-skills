// The job-posting supplier: the input. Its answer (data.jobs[] with job_title, employer_name, job_apply_link, apply_options[] and
// the rest, recorded 2026-11-24) is read by the generic reader (reader.mjs) through the names in reads.json.
// The host below is the one the spec text names ("Request: GET https://<host>/jsearch/search-v2"); the envelope's
// `supplier` must be the same host after the run.
export const HOST = 'x402.openwebninja.com';
export const KIND = 'job_postings';

// The spec: query is "the role, the word jobs and the place"; date_posted is one of all, today, 3days, week, month.
export function mapper({ role, place, remote, since, days, freelance }) {
  const d = days || (since ? Math.max(1, Math.ceil((Date.now() - Date.parse(since)) / 86400000)) : 14);
  const term = freelance === true && !/\b(freelance|contract)\b/i.test(String(role || '')) ? `freelance contract ${role}` : role;
  return { query: `${term} jobs${place ? ` in ${place}` : ''}`.toLowerCase(), date_posted: d <= 1 ? 'today' : d <= 3 ? '3days' : d <= 7 ? 'week' : 'month', ...(remote === true ? { work_from_home: true } : {}) };
}
