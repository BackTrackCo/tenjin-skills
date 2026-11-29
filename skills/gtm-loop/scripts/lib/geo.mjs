// A country from free text such as a profile location, only when the text names it (or an unambiguous state, province, or city).
// Unknown or ambiguous is null, and a null country is treated as unknown by the email gates (the notice line is added and nothing
// is assumed).
const NAMES = {
  DE: ['germany', 'deutschland', 'berlin', 'munich', 'münchen', 'hamburg', 'frankfurt', 'cologne', 'köln', 'stuttgart', 'düsseldorf', 'dusseldorf', 'leipzig', 'dresden', 'dortmund', 'essen', 'bremen', 'hannover', 'nuremberg', 'nürnberg', 'karlsruhe', 'bonn', 'heidelberg'],
  AT: ['austria', 'österreich', 'vienna', 'wien', 'graz', 'linz', 'salzburg', 'innsbruck'],
  CA: ['canada', 'ontario', 'british columbia', 'quebec', 'québec', 'alberta', 'manitoba', 'saskatchewan', 'nova scotia', 'new brunswick', 'newfoundland', 'prince edward island', 'toronto', 'vancouver', 'montreal', 'montréal', 'ottawa', 'calgary', 'edmonton', 'winnipeg', 'halifax', 'mississauga', 'kitchener', 'waterloo, on', 'quebec city'],
  AU: ['australia', 'new south wales', 'queensland', 'western australia', 'south australia', 'tasmania', 'sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'canberra', 'hobart', 'gold coast'],
  GB: ['united kingdom', 'great britain', 'britain', 'uk', 'u.k.', 'england', 'scotland', 'wales', 'northern ireland', 'london', 'manchester', 'edinburgh', 'bristol', 'glasgow', 'leeds', 'oxford', 'cambridge, uk'],
  FR: ['france', 'paris', 'lyon', 'marseille', 'toulouse'],
  NL: ['netherlands', 'holland', 'amsterdam', 'rotterdam', 'utrecht', 'eindhoven'],
  ES: ['spain', 'madrid', 'barcelona', 'valencia', 'seville'],
  IT: ['italy', 'rome', 'milan', 'milano', 'turin', 'florence'],
  SE: ['sweden', 'stockholm', 'gothenburg', 'malmö', 'malmo'],
  IE: ['ireland', 'dublin', 'cork', 'galway'],
  PL: ['poland', 'warsaw', 'krakow', 'kraków', 'wroclaw', 'wrocław', 'gdansk'],
  PT: ['portugal', 'lisbon', 'lisboa', 'porto'],
  CH: ['switzerland', 'zurich', 'zürich', 'geneva', 'basel', 'bern', 'lausanne'],
  US: [
    'united states', 'united states of america', 'usa', 'u.s.a.', 'u.s.', 'district of columbia', 'washington dc', 'washington, dc', 'washington d.c.', 'bay area', 'silicon valley',
    'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware', 'florida', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas', 'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota', 'mississippi', 'missouri', 'montana', 'nebraska', 'nevada', 'new hampshire', 'new jersey', 'new mexico', 'new york', 'north carolina', 'north dakota', 'ohio', 'oklahoma', 'oregon', 'pennsylvania', 'rhode island', 'south carolina', 'south dakota', 'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington', 'west virginia', 'wisconsin', 'wyoming',
    'nyc', 'brooklyn', 'manhattan', 'san francisco', 'los angeles', 'san diego', 'san jose', 'palo alto', 'mountain view', 'menlo park', 'oakland', 'sacramento', 'berkeley', 'irvine', 'santa monica', 'sunnyvale', 'cupertino', 'pasadena', 'redwood city', 'fremont', 'santa clara', 'san mateo', 'seattle', 'bellevue', 'austin', 'dallas', 'houston', 'san antonio', 'boston', 'cambridge, ma', 'chicago', 'denver', 'boulder', 'miami', 'atlanta', 'portland, or', 'philadelphia', 'pittsburgh', 'phoenix', 'minneapolis', 'detroit', 'nashville', 'raleigh', 'charlotte', 'salt lake city', 'las vegas', 'columbus, oh', 'cleveland', 'cincinnati', 'indianapolis', 'kansas city', 'st. louis', 'tampa', 'orlando', 'new orleans', 'madison, wi', 'ann arbor', 'wilmington, de', 'newark, de',
  ],
  IN: ['india', 'bangalore', 'bengaluru', 'mumbai', 'delhi', 'new delhi', 'hyderabad', 'pune', 'chennai', 'gurugram', 'gurgaon', 'noida', 'kolkata'],
  SG: ['singapore'],
  BR: ['brazil', 'brasil', 'são paulo', 'sao paulo', 'rio de janeiro'],
  JP: ['japan', 'tokyo', 'osaka', 'kyoto'],
};

// Unambiguous trailing ISO-2 country codes (excluding CA, DE, IN which collide with US states, and NL handled with CA check).
const ISO_SAFE = new Set(['AT', 'AU', 'BR', 'CH', 'ES', 'FR', 'GB', 'IE', 'IT', 'JP', 'PL', 'PT', 'SE', 'SG', 'UK', 'US']);
// Unambiguous regional subdivision codes (zero collision with ISO-3166 country codes).
const REGION_CODES = {
  US: new Set(['AK', 'CT', 'DC', 'FL', 'HI', 'IA', 'KS', 'KY', 'MI', 'ND', 'NH', 'NJ', 'NM', 'NV', 'NY', 'OH', 'OK', 'OR', 'RI', 'TX', 'UT', 'VT', 'WA', 'WI', 'WV', 'WY']),
  CA: new Set(['ON', 'BC', 'QC', 'AB', 'MB', 'SK', 'NS', 'NB']),
  AU: new Set(['NSW', 'QLD', 'VIC', 'ACT', 'TAS']),
};

export function countryFrom(text) {
  const raw = String(text || '').trim();
  const t = raw.toLowerCase();
  if (!t) return null;
  const hits = new Set();
  for (const [code, words] of Object.entries(NAMES)) {
    for (const w of words) {
      if (new RegExp(`(^|[^a-zà-ÿ])${w.replace(/\./g, '\\.')}([^a-zà-ÿ]|$)`).test(t)) hits.add(code);
    }
  }
  // Uppercase US as a standalone/parenthetical token (never lowercase English pronoun "us").
  if (/(?:^|[\s(,/])US(?:$|[\s),/])/.test(raw)) hits.add('US');
  // Comma-separated uppercase regional codes (e.g. "Waterloo, ON", "Sydney, NSW, Australia", "Austin, TX 78701").
  for (const m of raw.matchAll(/,\s*([A-Z]{2,3})(?=$|[,)]|\s+\d)/g)) {
    const c = m[1];
    for (const [country, set] of Object.entries(REGION_CODES)) if (set.has(c)) hits.add(country);
  }
  // Trailing uppercase 2-letter country code (e.g. "Lyon, FR", "London, UK", "Amsterdam, NL").
  // Ambiguous CA/DE/IN codes never override a US match and are left unknown if no city/country disambiguates them.
  const tail = /,\s*([A-Z]{2})\s*$/.exec(raw);
  if (tail) {
    const c = tail[1];
    if (ISO_SAFE.has(c)) hits.add(c === 'UK' ? 'GB' : c);
    else if (c === 'NL' && !hits.has('CA')) hits.add('NL');
  }
  return hits.size === 1 ? [...hits][0] : null; // two countries named is not a country
}
