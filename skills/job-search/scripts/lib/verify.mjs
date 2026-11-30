import { graph } from './graph.mjs';
import { applyRulesToJob } from './overlay.mjs';

const DAY = 86400000;

// The words a title must contain one of, as the HN search and its prefilter use them. search.roleWords widens the list the
// person's role gives; a short word such as "QA" or "ML" counts.
const LEVELS = new Set(['senior', 'sr', 'junior', 'jr', 'staff', 'lead', 'principal', 'associate', 'intern']);
export function roleWords(profile) {
  const s = profile.search || {};
  const words = Array.isArray(s.roleWords) && s.roleWords.length ? s.roleWords : String(s.role || '').split(/\W+/);
  return [...new Set(words.flatMap((w) => String(w).toLowerCase().split(/\W+/)).filter((w) => w.length >= 2 && !LEVELS.has(w)))];
}
const escapeRe = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A whole word in a text: "engineer" is not in "engineering", and "ml" is not in "html".
export const hasWord = (text, w) => new RegExp(`(^|[^a-z0-9])${escapeRe(w)}([^a-z0-9]|$)`).test(String(text).toLowerCase());
// A title matches when it holds one of the role words as a whole word (a level word such as "senior" never counts, so "Senior
// Accountant" does not match "Senior Software Engineer", and "engineer" is not found in "Engineering").
export function titleMatchesRole(title, profile) {
  const words = roleWords(profile);
  if (!words.length) return true; // no role set, no filter
  return words.some((w) => hasWord(title, w));
}

// The city of a place the person gave ("San Francisco, CA", "New York City"): what a posting's own text is compared with.
export const placeKey = (place) => String(place || '').split(',')[0].toLowerCase().replace(/\b(city|metro|area|greater)\b/g, ' ').replace(/\s+/g, ' ').trim();
export const placesOf = (profile) => {
  const list = Array.isArray(profile.places) && profile.places.length ? profile.places : (profile.search || {}).place ? [(profile.search || {}).place] : [];
  return list.map(placeKey).filter(Boolean);
};

const US_STATES = {
  al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado', ct: 'connecticut',
  de: 'delaware', dc: 'district of columbia', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois',
  in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland',
  ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri', mt: 'montana',
  ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york',
  nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania',
  ri: 'rhode island', sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah',
  vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming',
};
const CA_PROVINCES = {
  ab: 'alberta', bc: 'british columbia', mb: 'manitoba', nb: 'new brunswick', nl: 'newfoundland and labrador',
  ns: 'nova scotia', nt: 'northwest territories', nu: 'nunavut', on: 'ontario', pe: 'prince edward island',
  qc: 'quebec', sk: 'saskatchewan', yt: 'yukon',
};
const US_STATE_NAMES = Object.values(US_STATES);
const CA_PROVINCE_NAMES = Object.values(CA_PROVINCES);
const US_CITIES = new Set([
  'san francisco', 'new york', 'los angeles', 'chicago', 'seattle', 'boston', 'austin', 'denver', 'miami', 'atlanta',
  'dallas', 'houston', 'philadelphia', 'phoenix', 'san diego', 'san jose', 'palo alto', 'mountain view', 'menlo park',
  'redwood city', 'sunnyvale', 'santa clara', 'cupertino', 'brooklyn', 'manhattan', 'nyc', 'sf', 'bay area',
  'silicon valley', 'washington dc', 'minneapolis', 'detroit', 'salt lake city', 'raleigh', 'durham', 'charlotte',
  'nashville', 'pittsburgh', 'boulder', 'ann arbor', 'madison', 'columbus', 'indianapolis', 'las vegas', 'orlando', 'tampa',
]);
const CA_CITIES = new Set(['toronto', 'vancouver', 'montreal', 'ottawa', 'calgary', 'edmonton', 'waterloo', 'winnipeg', 'halifax', 'quebec']);
const UK_CITIES = new Set(['london', 'manchester', 'edinburgh', 'bristol', 'birmingham', 'leeds', 'glasgow', 'belfast', 'oxford']);
const DE_CITIES = new Set(['berlin', 'munich', 'hamburg', 'frankfurt', 'cologne', 'stuttgart']);
const FR_CITIES = new Set(['paris', 'lyon', 'marseille', 'toulouse']);
const AU_CITIES = new Set(['sydney', 'melbourne', 'brisbane', 'perth']);
const IN_CITIES = new Set(['bangalore', 'bengaluru', 'mumbai', 'delhi', 'new delhi', 'hyderabad', 'pune', 'chennai']);
const EU_CITIES = new Set([...DE_CITIES, ...FR_CITIES, 'amsterdam', 'rotterdam', 'dublin', 'madrid', 'barcelona', 'stockholm', 'copenhagen', 'helsinki', 'warsaw', 'krakow', 'vienna', 'brussels', 'lisbon', 'milan', 'rome', 'prague']);
const NON_US_COUNTRIES = new Set([
  'canada', 'united kingdom', 'uk', 'great britain', 'gb', 'england', 'scotland', 'wales', 'northern ireland',
  'germany', 'deutschland', 'de', 'france', 'fr', 'spain', 'es', 'italy', 'it', 'netherlands', 'nl',
  'switzerland', 'ch', 'ireland', 'ie', 'sweden', 'se', 'norway', 'no', 'denmark', 'dk', 'finland', 'fi',
  'poland', 'pl', 'austria', 'at', 'belgium', 'be', 'portugal', 'pt', 'japan', 'jp', 'india', 'australia', 'au',
  'new zealand', 'nz', 'singapore', 'sg', 'israel', 'il', 'brazil', 'br', 'mexico', 'mx', 'argentina', 'ar',
  'colombia', 'south korea', 'korea', 'kr', 'china', 'cn', 'hong kong', 'taiwan', 'tw', 'indonesia', 'uae', 'dubai',
  'south africa', 'za', 'czech republic', 'czechia', 'romania', 'ukraine', 'estonia',
]);
const NON_US_CITIES = new Set([...CA_CITIES, ...UK_CITIES, ...EU_CITIES, ...AU_CITIES, ...IN_CITIES, 'zurich', 'geneva', 'oslo', 'tokyo', 'osaka', 'seoul', 'singapore', 'tel aviv', 'jerusalem', 'mexico city', 'sao paulo', 'buenos aires', 'bogota', 'jakarta', 'hong kong', 'shanghai', 'beijing', 'taipei', 'dubai']);
const COUNTRY_ALIASES = {
  us: new Set(['united states', 'united states of america', 'us', 'usa', 'u.s.', 'u.s.a.']),
  ca: new Set(['canada']),
  uk: new Set(['united kingdom', 'uk', 'u.k.', 'great britain', 'gb', 'britain', 'england', 'scotland', 'wales', 'northern ireland']),
  de: new Set(['germany', 'deutschland', 'de']),
  fr: new Set(['france', 'fr']),
  au: new Set(['australia', 'au']),
  in: new Set(['india']),
  eu: new Set(['europe', 'european union', 'eu']),
};
const EU_COUNTRIES = new Set(['de', 'fr', 'spain', 'es', 'italy', 'it', 'netherlands', 'nl', 'ireland', 'ie', 'sweden', 'se', 'denmark', 'dk', 'finland', 'fi', 'poland', 'pl', 'austria', 'at', 'belgium', 'be', 'portugal', 'pt', 'czechia', 'czech republic', 'romania', 'estonia']);

const cleanSeg = (s) => String(s || '').replace(/\([^)]*\)/g, ' ').replace(/\b\d{5}(?:-\d{4})?\b/g, ' ').replace(/\s+/g, ' ').trim();
function extractStateCodes(job) {
  const codes = [];
  for (const seg of String(job.region || '').split(/[,;/|]+/)) {
    const c = cleanSeg(seg).toLowerCase();
    if (/^[a-z]{2}$/.test(c)) codes.push(c);
  }
  const citySegs = String(job.city || '').split(/[,;/|]+/);
  for (let i = 1; i < citySegs.length; i++) {
    const c = cleanSeg(citySegs[i]).toLowerCase();
    if (/^[a-z]{2}$/.test(c)) codes.push(c);
  }
  const m = /\s+([A-Z]{2})(?:\s+\d{5})?$/.exec(cleanSeg(citySegs[0] || ''));
  if (m) codes.push(m[1].toLowerCase());
  return [...new Set(codes)];
}
function jobCountry(job) {
  const country = cleanSeg(job.country || '').toLowerCase();
  if (country) {
    if (COUNTRY_ALIASES.us.has(country)) return 'us';
    if (country === 'ca' || country === 'canada') return 'ca';
    if (COUNTRY_ALIASES.uk.has(country)) return 'uk';
    if (COUNTRY_ALIASES.de.has(country)) return 'de';
    if (COUNTRY_ALIASES.fr.has(country)) return 'fr';
    if (COUNTRY_ALIASES.au.has(country)) return 'au';
    if (country === 'in' || country === 'india') return 'in';
    if (NON_US_COUNTRIES.has(country)) return country;
  }
  const segs = [...String(job.city || '').split(/[,;/|]+/), ...String(job.region || '').split(/[,;/|]+/)].map((s) => cleanSeg(s).toLowerCase()).filter(Boolean);
  for (const s of segs) {
    if (COUNTRY_ALIASES.us.has(s)) return 'us';
    if (s === 'canada') return 'ca';
    if (COUNTRY_ALIASES.uk.has(s)) return 'uk';
    if (s.length >= 3 && NON_US_COUNTRIES.has(s)) {
      if (COUNTRY_ALIASES.de.has(s)) return 'de';
      if (COUNTRY_ALIASES.fr.has(s)) return 'fr';
      if (COUNTRY_ALIASES.au.has(s)) return 'au';
      if (s === 'india') return 'in';
      return s;
    }
  }
  const hay = `${job.city || ''} ${job.region || ''} ${job.country || ''}`.toLowerCase();
  const codes = extractStateCodes(job);
  const firstCity = placeKey(segs[0] || '').replace(/\b(remote|hybrid|onsite|on site)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (CA_PROVINCE_NAMES.some((n) => hasWord(hay, n))) return 'ca';
  if (US_STATE_NAMES.some((n) => hasWord(hay, n))) return 'us';
  // Disambiguate two-letter codes that collide between US states and foreign countries (DE/Germany, IN/India, CA/Canada).
  if (codes.includes('de') && DE_CITIES.has(firstCity)) return 'de';
  if (codes.includes('in') && IN_CITIES.has(firstCity)) return 'in';
  if (codes.includes('ca') && CA_CITIES.has(firstCity)) return 'ca';
  if (codes.some((c) => c in CA_PROVINCES)) return 'ca';
  if (codes.some((c) => c in US_STATES)) return 'us';
  if (CA_CITIES.has(firstCity)) return 'ca';
  if (UK_CITIES.has(firstCity)) return 'uk';
  if (DE_CITIES.has(firstCity)) return 'de';
  if (FR_CITIES.has(firstCity)) return 'fr';
  if (AU_CITIES.has(firstCity)) return 'au';
  if (IN_CITIES.has(firstCity)) return 'in';
  if (NON_US_CITIES.has(firstCity)) return 'non_us';
  if (US_CITIES.has(firstCity) || /\b(united states|usa|u\.s\.a?\.|us)\b/.test(hay)) return 'us';
  return null;
}

// Match a person's place ("San Francisco, CA", "United States", "US", "California", "Canada", "Berlin") against a job's location.
// Used as a warning hint for review (never as a silent drop).
export function placeMatches(place, job) {
  const raw = String(place || '').trim().toLowerCase();
  const pk = placeKey(place);
  if (!pk) return true;
  const hay = `${job.city || ''} ${job.region || ''} ${job.country || ''}`.toLowerCase().trim();
  if (!hay) return false;
  for (const [code, aliases] of Object.entries(COUNTRY_ALIASES)) {
    if (aliases.has(raw) || aliases.has(pk)) {
      const jc = jobCountry(job);
      if (code === 'eu') return Boolean(EU_COUNTRIES.has(jc) || hasWord(hay, 'europe') || hasWord(hay, 'eu') || [...EU_CITIES].some((c) => hasWord(hay, c)));
      return jc === code;
    }
  }
  const usState = US_STATES[pk] ? pk : Object.keys(US_STATES).find((c) => US_STATES[c] === pk);
  if (usState) {
    const jc = jobCountry(job);
    if (jc && jc !== 'us') return false;
    return hasWord(hay, US_STATES[usState]) || extractStateCodes(job).includes(usState);
  }
  const caProv = CA_PROVINCES[pk] ? pk : Object.keys(CA_PROVINCES).find((c) => CA_PROVINCES[c] === pk);
  if (caProv) {
    const jc = jobCountry(job);
    if (jc && jc !== 'ca') return false;
    return hasWord(hay, CA_PROVINCES[caProv]) || extractStateCodes(job).includes(caProv);
  }
  return pk.length <= 2 ? hasWord(hay, pk) : hay.includes(pk);
}

// Code drops a job only on explicit user rules (or flags outside_date_window for ingest to mark older unconfirmed postings).
// Title fit and place fit are judgments: code marks them as warnings so Haiku review judges them with full world knowledge.
// source "routed" (a search result, an HN post): outside_date_window is flagged for ingest to warn when unconfirmed open.
// source "watched" (an employer's own board): it lists only open jobs, so age never flags a drop, it only warns over 60 days.
export function screenJob(job, profile, rules, now, { source = 'routed' } = {}) {
  const drops = [];
  const warnings = [];
  const windowDays = profile.windowDays || 14;
  const age = job.posted ? now - Date.parse(job.posted) : null;
  if (age !== null) {
    if (source === 'routed' && age > windowDays * DAY && !profile.includeOld) drops.push('outside_date_window');
    else if (age > graph().staleListingDays * DAY) warnings.push('listed over 60 days');
  }
  if (source === 'watched' && !titleMatchesRole(job.title, profile)) warnings.push('title has no role word');
  const places = placesOf(profile);
  const remoteOk = (profile.remote !== undefined ? profile.remote : (profile.search || {}).remote) === true;
  if (places.length) {
    const hay = `${job.city || ''} ${job.region || ''} ${job.country || ''}`.toLowerCase().trim();
    const inPlace = places.some((p) => placeMatches(p, job));
    // A posting that names no place at all is kept with a warning; an unrecognised place warns instead of dropping so review decides.
    if (!hay && !job.remote) warnings.push('no place named');
    else if (!inPlace && !(job.remote && remoteOk)) warnings.push('place may not match');
  }
  if (/contract|temporary|temp\b|freelance/i.test(job.type || '') || /\bcontract\b/i.test(job.title)) warnings.push('contract');
  const byRules = applyRulesToJob(job, rules, now);
  drops.push(...byRules.drops);
  warnings.push(...byRules.warnings);
  return { drop: [...new Set(drops)], warnings: [...new Set(warnings)] };
}
