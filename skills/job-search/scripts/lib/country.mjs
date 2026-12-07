// A place-bound question asks about the right to work, sponsorship, a visa, citizenship, a clearance, relocation or work at an office.
// Its answer is true for one country only: it is kept and reused for that country, and never for a job whose country is not known.
// A stored fact keeps its country too (factHolds below).
export const PLACE_KEYS = ['authorized_to_work', 'requires_sponsorship', 'us_citizen', 'security_clearance'];
const BOUND = /sponsor|\bvisa|authori[sz]ed to work|work authori[sz]ation|(eligible|entitled) to work|right to work|work permit|citizen|relocat|in[- ]office|on[- ]?site|\boffices?\b|in[- ]person|commut|hybrid|clearance|this country/i;
export const placeBound = (label, source) => PLACE_KEYS.includes(source) || BOUND.test(String(label || ''));

// Country names match in lower case. Codes match as written: "US" is a country, "us" is a word. A place text (a job's place, a search
// place) also names states, provinces and a few cities; "CA" there is California. Two countries, or none, give null: not known.
const NAMES = { us: /\bunited states\b/, ca: /\bcanad(a|ian)\b/, gb: /\bunited kingdom\b|\bbritain\b|\bengland\b/, de: /\bgermany\b/, fr: /\bfrance\b/, ie: /\bireland\b/, nl: /\bnetherlands\b/, in: /\bindia\b/, au: /\baustralia\b/, mx: /\bmexico\b/, br: /\bbrazil\b/, sg: /\bsingapore\b/, il: /\bisrael\b/, es: /\bspain\b/, pl: /\bpoland\b/, jp: /\bjapan\b/ };
const CODES = { us: /\bU\.S\.|\bUSA?\b/, gb: /\bU\.K\.|\bUK\b/ };
const PLACES = {
  us: [/\b(AL|AK|AZ|AR|CA|CO|CT|DC|FL|GA|HI|IA|ID|IL|KS|KY|LA|MA|MD|MI|MN|MO|MS|MT|NC|ND|NE|NH|NJ|NM|NV|NY|OH|PA|RI|SC|SD|TN|TX|UT|VA|VT|WA|WI|WV|WY)\b/, /\b(california|new york|washington|texas|colorado|illinois|massachusetts|san francisco|bay area|seattle|chicago|boston|austin|denver|los angeles|menlo park|palo alto|mountain view|bellevue|atlanta|miami)\b/],
  ca: [/\b(ON|BC|AB|QC|MB|SK|NS|NB|PE|CAN)\b/, /\b(ontario|british columbia|alberta|quebec|toronto|vancouver|montreal|ottawa|calgary|waterloo)\b/],
  gb: [null, /\b(london|manchester|edinburgh)\b/],
  de: [null, /\b(berlin|munich|hamburg)\b/],
  fr: [null, /\bparis\b/],
  ie: [null, /\bdublin\b/],
  nl: [null, /\bamsterdam\b/],
  in: [null, /\b(bangalore|bengaluru|hyderabad)\b/],
  au: [null, /\b(sydney|melbourne)\b/],
};
// "Toronto, ON, CA" and "Ontario, CA": a CA right after a Canadian province or city is Canada, not California.
const CA_AFTER = /\b(ON|BC|AB|QC|MB|SK|NS|NB|PE|NL|[Oo]ntario|[Bb]ritish [Cc]olumbia|[Aa]lberta|[Qq]uebec|[Tt]oronto|[Vv]ancouver|[Mm]ontreal|[Oo]ttawa|[Cc]algary|[Ww]aterloo),\s*CA\b/g;
function found(text, place) {
  const t = place ? String(text || '').replace(CA_AFTER, '$1, Canada') : String(text || '');
  const low = t.toLowerCase();
  const hit = new Set();
  for (const [c, re] of Object.entries(NAMES)) if (re.test(low)) hit.add(c);
  for (const [c, re] of Object.entries(CODES)) if (re.test(t)) hit.add(c);
  if (place) for (const [c, [codes, names]] of Object.entries(PLACES)) if ((codes && codes.test(t)) || names.test(low)) hit.add(c);
  return hit;
}
const one = (set) => (set.size === 1 ? [...set][0] : null);
export const placeCountry = (text) => one(found(text, true));
// A job's country: its own country field (a code or a name) and its whole place text (`rawLocation`: every place the board lists, else
// the city and region) together. A posting in two countries is not known: its answers are asked for that job alone.
export function jobCountry(job) {
  if (!job) return null;
  const c = String(job.country || '').trim();
  const code = /^[a-z]{2}$/i.test(c) ? (c.toLowerCase() === 'uk' ? 'gb' : c.toLowerCase()) : null;
  const hit = found([code ? '' : c, job.rawLocation || [job.city, job.region].filter(Boolean).join(', ')].filter(Boolean).join(' | '), true);
  if (code) hit.add(code);
  return one(hit);
}
// The country a place-bound field's answer holds for: the one its label names, else the job's. A label that names two is not known, and so
// is one about a place the person picks on the form itself ("the location(s) you selected in your previous response").
const PICKED = /\byou (have )?(selected|chose|chosen|picked|indicated)\b|\b(selected|chosen|indicated) (above|in (your|the) previous)/i;
export function fieldCountry(job, label) {
  if (PICKED.test(String(label || ''))) return null;
  const named = found(label, false);
  return named.size ? one(named) : jobCountry(job);
}
// The countries the person searches in (profile.places, else search.place), and the one country when the places name exactly one. A place
// that names two countries ("Remote in the US or Canada") adds null, so there is no one country; a place that names none ("Remote") adds
// nothing.
const searchCountries = (profile = {}) => new Set((Array.isArray(profile.places) && profile.places.length ? profile.places : [(profile.search || {}).place].filter(Boolean)).flatMap((p) => { const n = found(p, true).size; return n === 0 ? [] : [n === 1 ? placeCountry(p) : null]; }));
export const homeCountry = (profile = {}) => one(searchCountries(profile));

// A stored place-bound fact keeps the country it holds for in profile.factCountry: a code, or null for a country not known. It fills only a
// field in that country. A fact with no country there was given while no other country was known: it fills only the one country the search
// covers, and when the search's countries change it is pinned to the old one (null when the old search named several).
export function factHolds(profile, key, country) {
  const fc = profile.factCountry || {};
  return Boolean(country) && (Object.hasOwn(fc, key) ? fc[key] === country : country === homeCountry(profile));
}
// The profile with one fact saved. `country` is where the answer holds: the job's country (null: not known), or undefined with no job: the
// one country the search covers then, else no country.
export function withFact(profile, key, value, country) {
  const next = { ...profile, facts: { ...(profile.facts || {}), [key]: value } };
  if (!PLACE_KEYS.includes(key)) return next;
  const c = country === undefined ? homeCountry(profile) : country;
  const { [key]: _, ...fc } = profile.factCountry || {};
  return { ...next, factCountry: c === null && country === undefined ? fc : { ...fc, [key]: c } };
}
export function pinFacts(prev, next) {
  const before = searchCountries(prev);
  const after = searchCountries(next);
  if (!before.size || (before.size === after.size && [...before].every((c) => after.has(c)))) return next;
  const fc = { ...(next.factCountry || {}) };
  for (const k of PLACE_KEYS) if ((next.facts || {})[k] !== undefined && !Object.hasOwn(fc, k)) fc[k] = homeCountry(prev);
  return { ...next, factCountry: fc };
}
