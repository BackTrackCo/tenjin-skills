// One job as one short line for a message to the person: "Company, Title · Place · Pay". The first report's pick uses it; the
// later messages use it too, so every list of jobs in the chat reads alike.

// A yearly pay range in US dollars, euros or pounds, as "$200K–$320K". Anything else (one amount, an hourly or monthly pay, another
// currency, more than two amounts) is null and the line leaves pay out: a short pay that is wrong is worse than none.
const SIGNS = { $: '$', USD: '$', '€': '€', EUR: '€', '£': '£', GBP: '£' };
export function payShort(text) {
  const t = String(text || '');
  if (/\b(?:hour|hr|day|week|month|hourly|daily|weekly|monthly)\b|\/(?:h|mo)\b/i.test(t)) return null;
  const codes = t.match(/\b[A-Z]{3}\b|[A-Z]{1,3}\$|[$€£]/g) || [];
  const signs = [...new Set(codes.map((c) => SIGNS[c] || null))];
  if (signs.length !== 1 || !signs[0]) return null;
  const nums = (t.match(/\d[\d,.]*\s?[kK]?/g) || []).map((n) => (/k$/i.test(n.trim()) ? parseFloat(n) * 1000 : Number(n.replace(/[,\s]/g, '').replace(/\.(?=\d{3}\b)/g, ''))));
  if (nums.length !== 2 || !nums.every((n) => Number.isFinite(n) && n >= 1000)) return null;
  return nums.map((n) => `${signs[0]}${Math.round(n / 1000)}K`).join('–');
}

// Where the job is, in a few words: the city (else the region or the country), and remote when the job is remote.
const placeShort = (j) => {
  const at = String(j.city || j.region || j.country || '').trim();
  if (!j.remote || /\bremote\b/i.test(at)) return at;
  return at ? `${at} or remote` : 'Remote';
};

export const jobLine = (j) => [`${j.company}, ${j.title}`, placeShort(j), payShort(j.salary)].filter(Boolean).join(' · ');
