// The careers-page finder (recorded 2026-11-24): the input. Input: `url` must be an absolute https URL: a bare domain is refused
// before payment. Its answer is read by the generic reader (reader.mjs).
export const HOST = 'signal.halowerk.com';
export const KIND = 'careers_page';

export function mapper({ website }) {
  const raw = String(website || '').trim();
  if (!raw) throw new Error('no employer website for the careers-page lookup');
  return { url: /^https?:\/\//i.test(raw) ? raw.replace(/^http:/i, 'https:') : `https://${raw}` };
}
