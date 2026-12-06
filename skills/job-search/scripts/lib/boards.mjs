import { guardedFetch } from './net.mjs';
import { normalizeUrl } from './dedupe.mjs';

// URL parsing -----------------------------------------------------------
// A job id that is cut (a link that ends with an ellipsis, a Greenhouse id that is not a number, or the start of a UUID that is not whole) is not
// the id of a job: the link is not a board link.
const UUID_PART = /^[0-9a-f]{8}(-[0-9a-f]{1,4}){0,4}$/i;
const FULL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cutId = (ats, id) => id != null && id !== '' && (ats === 'greenhouse' ? !/^\d+$/.test(id) : UUID_PART.test(id) && !FULL_UUID.test(id));
export function parseBoardUrl(raw) {
  const p = parseBoardUrlRaw(raw);
  return p && !(/(\.\.\.|\u2026)$/.test(String(raw)) || cutId(p.ats, p.jobId)) ? p : null;
}
function parseBoardUrlRaw(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    const region = host.includes('.eu.') ? 'eu' : 'us';
    if (parts[0] === 'embed') return { ats: 'greenhouse', region, token: u.searchParams.get('for'), jobId: u.searchParams.get('token') };
    if (parts[1] === 'jobs') return { ats: 'greenhouse', region, token: parts[0], jobId: parts[2] || u.searchParams.get('gh_jid') };
    return { ats: 'greenhouse', region, token: parts[0] || null, jobId: u.searchParams.get('gh_jid') };
  }
  if (/(^|\.)lever\.co$/.test(host)) {
    return { ats: 'lever', region: host.includes('.eu.') ? 'eu' : 'us', token: parts[0] || null, jobId: parts[1] || null };
  }
  if (host === 'jobs.ashbyhq.com') return { ats: 'ashby', region: 'us', token: parts[0] || null, jobId: parts[1] || null };
  // a company's own page that carries a Greenhouse job id
  if (u.searchParams.get('gh_jid')) return { ats: 'greenhouse', region: 'us', token: null, jobId: u.searchParams.get('gh_jid') };
  return null;
}

export function hostedUrl({ ats, region = 'us', token, jobId }) {
  if (!token || !jobId) return null;
  if (ats === 'greenhouse') return `https://${region === 'eu' ? 'job-boards.eu.greenhouse.io' : 'boards.greenhouse.io'}/${token}/jobs/${jobId}`;
  if (ats === 'lever') return `https://${region === 'eu' ? 'jobs.eu.lever.co' : 'jobs.lever.co'}/${token}/${jobId}`;
  if (ats === 'ashby') return `https://jobs.ashbyhq.com/${token}/${jobId}`;
  return null;
}

export function boardApiUrl({ ats, region = 'us', token }) {
  if (!/^[A-Za-z0-9._-]+$/.test(token || '')) throw new Error('bad board token');
  // An EU Lever board answers only on api.eu.lever.co (checked 2026-12-01). boards-api.eu.greenhouse.io does not resolve: Greenhouse is always read on the US API host, which answers for EU boards (see `apiRegion` in boardsearch.mjs).
  if (ats === 'greenhouse') return `https://${region === 'eu' ? 'boards-api.eu.greenhouse.io' : 'boards-api.greenhouse.io'}/v1/boards/${token}/jobs?content=true&pay_transparency=true`;
  if (ats === 'lever') return `https://${region === 'eu' ? 'api.eu.lever.co' : 'api.lever.co'}/v0/postings/${token}?mode=json`;
  if (ats === 'ashby') return `https://api.ashbyhq.com/posting-api/job-board/${token}?includeCompensation=true`;
  throw new Error(`unsupported ats: ${ats}`);
}

// Where does an apply link lead? Only a Greenhouse, Lever or Ashby link with a token and a job id counts.
export function boardTarget(links, hosts = ['greenhouse', 'lever', 'ashby']) {
  for (const l of links) {
    const p = parseBoardUrl(l.url);
    if (p && hosts.includes(p.ats) && p.token && p.jobId && /^[A-Za-z0-9._-]+$/.test(p.token)) return { ...p, url: hostedUrl(p) };
  }
  return null;
}

// A watched company is a careers link the person pastes, or a company they name (the employer resolution finds its board). Code reads the system and the token.
// Returns {ats, region, token, jobId} or {needsBoard: true} (a page with only ?gh_jid=) or null.
export function parseCareersUrl(raw) {
  const p = parseBoardUrl(raw);
  if (!p) return null;
  if (!p.token || !/^[A-Za-z0-9._-]+$/.test(p.token)) return { needsBoard: true, ats: p.ats, jobId: p.jobId };
  return p;
}

// Normalizers -----------------------------------------------------------
// The board text the state keeps: the whole posting, up to 20,000 characters, so the check reads all of it (owner decision). A longer
// page keeps its start, which names the work, and its end, which holds the place terms. A job that ends (skipped, closed) goes back to
// a short text when the state is compacted (store.mjs). A Greenhouse answer carries its HTML entity-escaped, and the HTML has entities of its
// own ("&amp;mdash;" in the answer), so the text is decoded twice. Left in, "&mdash;" broke a pay range in two for the pay finder.
export const TEXT_KEEP = 20000;
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '\u2014', ndash: '\u2013', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c', hellip: '\u2026' };
const code = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : null);
const decodeOnce = (t) => t.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, name) => (hex ? code(parseInt(hex, 16)) : dec ? code(Number(dec)) : ENTITY[name]) ?? m);
const decode = (t) => decodeOnce(decodeOnce(t));
// The pay line of a long posting. Many boards put the pay above a long legal and benefits text, so the end alone misses it (on six
// large Greenhouse boards, the cut lost the salary of most postings that named one). An amount carries a currency sign or code; one
// after a pay word wins, so a training budget earlier in the text does not take the place of the salary. Else the first range. A code
// before the amount stays with it ("CAD $181,000"), so the pay floor does not read those dollars as US dollars.
const NUM = '\\d[\\d,.]*(?:\\s?[kKmM](?![a-z]))?'; // a k or an M, not the m of "month"
const SIGN = '(?:\\b(?:CA|AU|NZ|SG|US|C|A|S|R)(?=\\$))?[$\\u20ac\\u00a3]'; // a country prefix stays with its dollar ("CA$136,800")
const CODE = '(?:USD|EUR|GBP|CAD|AUD|CHF)';
const MONEY = new RegExp(`(?:${CODE}\\s?)?(?:${SIGN}\\s?)?${NUM}(?:\\s?(?:-|\\u2013|\\u2014|to)\\s?(?:${CODE}\\s?)?(?:${SIGN}\\s?)?${NUM})?(?:\\s?${CODE}\\b)?`, 'g');
const CURRENCY = new RegExp(`${SIGN}|${CODE}`);
const RANGE = /\d\s?[kK]?\s?(?:-|\u2013|\u2014|to)\s?\D{0,5}\d/; // two amounts, a k after the first too ("$180k - $220k")
const PAY_WORD = /\b(?:salary|salaries|pay|compensation|base|wage|rate|OTE)\b/i;
const PAY_KEEP = 300;
const PAY_TEXT_KEEP = 120;
// The pay amount that starts between `from` and `to`: {at, text}, or null. An amount that starts before `to` is read whole, also past it.
function payAt(t, from = 0, to = t.length) {
  let range = null;
  for (const m of t.slice(from, Math.min(t.length, to + 60)).matchAll(MONEY)) {
    if (!CURRENCY.test(m[0])) continue;
    const i = from + m.index;
    if (i >= to) break;
    if (PAY_WORD.test(t.slice(Math.max(0, i - 80), i))) return { at: i, text: m[0] };
    if (!range && RANGE.test(m[0])) range = { at: i, text: m[0] };
  }
  return range;
}
// Where the pay line of the cut middle starts and ends in the whole text, or null. A line may run on into the kept end.
function payLine(t, from, to) {
  const p = payAt(t, from, to);
  if (!p) return null;
  const s = Math.max(t.lastIndexOf('. ', p.at) + 2, p.at - 120, from);
  return { from: s, to: Math.min(s + PAY_KEEP, t.length) };
}
// The pay of a whole posting text by the same rule, as a short text ("$149,500 \u2014 $187,000 CAD"), or null. A Greenhouse job with no
// pay box (or a placeholder in it) has its pay only in the text. The board, the review and the pay floor read it, so only a salary counts: amounts
// of 1,000 or more, or an hourly amount that the text names as hourly. A sum in millions ("$40B raised", "$500 M"), a "$40" stipend
// or a "$0" fee is not one (on 23,370 saved Greenhouse jobs, half of the amounts the finder took were such). Null beats a wrong pay.
// A posting can give a pay for each country or level ("Canada: Base $55,000 CAD ... US: Base $50,000 USD"), and the pay floor must see
// each currency. So the pay is every such amount of the pay line (300 characters from the first), joined by "; ", up to 120 characters.
// A period other than the year stays with the pay (" per hour", " per month"), so the pay floor never reads it as yearly: named right
// after the amount ("$85/hr", "$5,000\u2013$20,000/month", "an hour"), after a list of the same pay in other currencies ("4,615 USD /
// 3,440 GBP per week"), or by a period word in the phrase right before it ("Hourly rate:", "monthly salary", "Weekly stipend of",
// "Pay per week:").
const PERIOD_AFTER = /^\s?(?:(?:\/\s*|(?:per|an?|each|every)\s+)(hr|hour|h|day|week|wk|two\s+weeks|month|mo|year|yr|annum)|(hourly|daily|weekly|bi-?weekly|monthly|yearly|annually))\b/i;
const OTHER_CURRENCIES = new RegExp(`^(?:\\s*\\/\\s*(?:(?:${CODE}|${SIGN})\\s?${NUM}|${NUM}\\s?${CODE}\\b))*`);
const PERIOD_WORD = '(hourly|daily|weekly|bi-?weekly|monthly|annual|yearly)';
const PERIOD_BEFORE = new RegExp(`\\b(?:${PERIOD_WORD}\\s+(?:base\\s+)?(?:pay|rate|wage|salary|compensation)\\b[^.\\d]{0,30}|${PERIOD_WORD}(?:\\s+[a-z]+){1,2}\\s*(?:of|is|:)?|per\\s+(hour|day|week|two\\s+weeks|month)\\s*:?)\\s*$`, 'i');
const PERIOD_OF = { hr: 'hour', hour: 'hour', h: 'hour', hourly: 'hour', day: 'day', daily: 'day', week: 'week', wk: 'week', weekly: 'week', 'two weeks': 'two weeks', biweekly: 'two weeks', 'bi-weekly': 'two weeks', month: 'month', mo: 'month', monthly: 'month' };
function periodOf(t, from, end) {
  const rest = t.slice(end, end + 120);
  const a = PERIOD_AFTER.exec(rest.slice(OTHER_CURRENCIES.exec(rest)[0].length));
  const b = a ? null : PERIOD_BEFORE.exec(t.slice(Math.max(0, from - 60), from));
  const word = a ? a[1] || a[2] : b && (b[1] || b[2] || b[3]);
  const p = word && PERIOD_OF[word.toLowerCase().replace(/\s+/g, ' ')];
  return p ? ` per ${p}` : '';
}
const amountOf = (n) => (/k$/i.test(n) ? parseFloat(n) * 1000 : /^\d{1,3}(?:\.\d{3})+$/.test(n) ? Number(n.replace(/\./g, '')) : parseFloat(n.replace(/,/g, '')));
function salaryText(t, m) {
  const end = m.index + m[0].length;
  if (/\d\s?[mM]\b/.test(m[0]) || /^\s?(?:bn?|million|billion|mm?)\b/i.test(t.slice(end, end + 12))) return null;
  const vals = (m[0].match(/\d[\d,.]*(?:\s?[kK])?/g) || []).map((n) => amountOf(n.replace(/\s/g, '').replace(/[.,]$/, '')));
  const text = m[0].trim().replace(/[.,;:]+$/, '').slice(0, 60);
  const per = periodOf(t, m.index, end);
  if (vals.length && vals.every((v) => v >= 1000)) return `${text}${per}`;
  if (vals.length && vals.every((v) => v > 0) && per === ' per hour') return `${text}${per}`;
  return null;
}
export const payOf = (raw) => {
  const t = String(raw || '');
  const named = [];
  const ranges = [];
  for (const m of t.matchAll(MONEY)) {
    if (!CURRENCY.test(m[0])) continue;
    const s = salaryText(t, m);
    if (s) (PAY_WORD.test(t.slice(Math.max(0, m.index - 80), m.index)) ? named : RANGE.test(m[0]) ? ranges : []).push({ at: m.index, s });
  }
  const hits = named.length ? named : ranges;
  const all = [...new Set(hits.filter((h) => h.at - hits[0].at <= PAY_KEEP).map((h) => h.s))];
  return all.length ? all.reduce((a, s) => (a.length + s.length + 2 <= PAY_TEXT_KEEP ? `${a}; ${s}` : a)) : null;
};
// The same rule for any text a job record keeps: the start and the end, with a gap between them, and the pay line when the gap holds it.
// The start and the end are short enough that the pay line and the gaps fit in `keep` too. The writers take a shorter cut of the same kind.
export const cutEnds = (t, keep = TEXT_KEEP) => {
  if (t.length <= keep) return t;
  const side = Math.floor((keep - PAY_KEEP - 10) / 2);
  const head = t.slice(0, side).trimEnd();
  const tailAt = t.length - side;
  const pay = payLine(t, side, tailAt);
  if (!pay) return `${head} ... ${t.slice(tailAt).trimStart()}`;
  if (pay.to >= tailAt) return `${head} ... ${t.slice(pay.from).trimStart()}`;
  return `${head} ... ${t.slice(pay.from, pay.to).trim()} ... ${t.slice(tailAt).trimStart()}`;
};
export const strip = (h, full = false) => {
  const t = decode(String(h || '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return full ? t : cutEnds(t);
};
// With `entry.keepFull` a read also returns each posting's whole stripped text as `fullText`, for a word filter that runs before the cut.
// The caller deletes it after the filter: it never goes into the state.
// Every job keeps the whole place text of the board as `rawLocation`: each place it lists, then the board's other place fields
// (Greenhouse offices, Lever allLocations, Ashby secondaryLocations), joined by " | ". The review and the place checks read it; city
// and region are the first place, for display.
const names = (xs, f = (x) => x) => (Array.isArray(xs) ? xs.map(f) : []);
const withLoc = (...xs) => ({ rawLocation: [...new Set(xs.flat().map((x) => String(x || '').trim()).filter(Boolean))].join(' | ') });
const withFull = (entry, raw) => (entry.keepFull ? { fullText: strip(raw, true) } : {});
// The first place of a list ("New York, NY • Remote"), cut at a separator outside brackets. A place with brackets stays whole:
// its commas and bars list places ("Remote (United States | Canada)"), they do not split a city from a region.
function splitPlace(loc) {
  const first = String(loc || '').split(/[•|;](?![^()]*\))/)[0].trim();
  if (/[()]/.test(first)) return { city: first, region: '' };
  const [city = '', region = ''] = first.split(',').map((s) => s.trim());
  return { city, region };
}
const isRemote = (...xs) => xs.some((x) => /remote/i.test(String(x || '')));

// Greenhouse gives its pay box as data when asked (`pay_transparency=true`): `pay_input_ranges`, each with `min_cents`, `max_cents`,
// `currency_type` and a `title`. The unit is only in the title: an hour ("Hourly Base Pay Range:"), else a year ("Annual Salary:",
// "Base Salary", "On Target Earnings"). An untitled-unit range under 1,000 ("Internship", $46) is by the hour. Some boards post a
// placeholder of $1 to $2 a year: a yearly range under 1,000 is not pay, and the posting text is read instead. Checked on the
// Anthropic, Figma and Discord boards (2026-12-06): every job whose text showed pay also had the field.
const GH_HOUR = /\bhour/i;
const GH_YEAR = /\b(?:annual|year|salary|earnings)\b/i;
export function greenhousePay(ranges) {
  const out = [];
  for (const r of Array.isArray(ranges) ? ranges : []) {
    if (!r || !Number.isFinite(r.min_cents) || !Number.isFinite(r.max_cents) || !/^[A-Z]{3}$/.test(r.currency_type || '')) continue;
    const label = String(r.title || '').trim().replace(/:$/, '');
    const min = r.min_cents / 100;
    const max = r.max_cents / 100;
    const hourly = GH_HOUR.test(label) || (!GH_YEAR.test(label) && max < 1000);
    if (!hourly && max < 1000) continue;
    out.push(`${label ? `${label}: ` : ''}${min === max ? min : `${min}-${max}`} ${r.currency_type}${hourly ? ' per hour' : ''}`);
  }
  return out.length ? out.join('; ') : null;
}

export function normalizeGreenhouse(json, entry) {
  return (json.jobs || []).map((j) => {
    const place = splitPlace(j.location && j.location.name);
    const url = hostedUrl({ ats: 'greenhouse', region: entry.region, token: entry.token, jobId: j.id });
    const text = strip(j.content, true);
    return {
      url, ats: 'greenhouse', board: `greenhouse:${entry.token}`, title: j.title, company: j.company_name || entry.name,
      city: place.city, region: place.region, country: '', remote: isRemote(j.location && j.location.name, j.title),
      posted: j.first_published || j.updated_at || null, type: '', salary: greenhousePay(j.pay_input_ranges) || payOf(text), applyLinks: [url], desc: cutEnds(text), ...withFull(entry, j.content), ...withLoc(j.location && j.location.name, names(j.offices, (o) => o && o.name)),
      place: `${place.city}|${place.region}`, sourceId: String(j.id),
    };
  });
}

// A Lever posting is in parts: the intro, then lists (each with a heading `text` and an HTML `content`: the requirements), then the
// closing text (pay, place and work terms). Joined in that order, so the kept start and end are the real start and end.
const leverText = (j) => [j.descriptionPlain || j.openingPlain || j.description, ...(Array.isArray(j.lists) ? j.lists.flatMap((l) => [l && l.text, l && l.content]) : []), j.additionalPlain || j.additional].filter(Boolean).join(' ');
// The pay period of a Lever range ("per-hour-wage" is " per hour"); a pay by the year has none, as before.
const leverPeriod = (i) => { const p = String(i || '').replace(/-(?:salary|wage)$/, ''); return !p || p === 'per-year' ? '' : ` ${p === 'bi-week' ? 'per two weeks' : p.replace(/-/g, ' ')}`; };

export function normalizeLever(json, entry) {
  return (Array.isArray(json) ? json : []).map((j) => {
    const c = j.categories || {};
    const place = splitPlace(c.location);
    const url = hostedUrl({ ats: 'lever', region: entry.region, token: entry.token, jobId: j.id });
    const sr = j.salaryRange;
    return {
      url, ats: 'lever', board: `lever:${entry.token}`, title: j.text, company: entry.name || entry.token,
      city: place.city, region: place.region, country: j.country || '', remote: j.workplaceType === 'remote' || isRemote(c.location),
      posted: j.createdAt ? new Date(j.createdAt).toISOString() : null, type: c.commitment || '',
      salary: sr ? `${sr.min}-${sr.max} ${sr.currency}${leverPeriod(sr.interval)}` : null, applyLinks: [url], desc: strip(leverText(j)), ...withFull(entry, leverText(j)), ...withLoc(c.location, names(c.allLocations)),
      place: `${place.city}|${place.region}`, sourceId: String(j.id),
    };
  });
}

// Ashby gives the pay only when asked (`includeCompensation=true`): its own summary text, else the salary component. A job with a pay
// range for each area has several tiers, and the summary names only one (often in another currency than the job's place): then every
// tier is kept, with its name ("Europe: \u20ac90,000 \u2013 \u20ac160,000"), so the review sees the range of the person's area.
function ashbyPay(c) {
  if (!c || typeof c !== 'object') return null;
  const tiers = (Array.isArray(c.compensationTiers) ? c.compensationTiers : []).filter((t) => t && typeof t.tierSummary === 'string' && /\d/.test(t.tierSummary)).map((t) => `${t.title ? `${String(t.title).trim()}: ` : ''}${t.tierSummary.split(' \u2022 ')[0].trim()}`);
  if (tiers.length > 1) return tiers.join('; ').slice(0, 300);
  const text = c.scrapeableCompensationSalarySummary || c.compensationTierSummary;
  if (typeof text === 'string' && text.trim()) return text.trim().slice(0, 120);
  const s = (Array.isArray(c.summaryComponents) ? c.summaryComponents : []).find((x) => x && x.compensationType === 'Salary' && (x.minValue || x.maxValue));
  return s ? `${s.minValue ?? ''}-${s.maxValue ?? ''} ${s.currencyCode || ''}${s.interval ? `/${String(s.interval).toLowerCase()}` : ''}`.trim() : null;
}

export function normalizeAshby(json, entry) {
  return (json.jobs || []).filter((j) => j.isListed !== false).map((j) => {
    const place = splitPlace(j.location);
    const url = hostedUrl({ ats: 'ashby', token: entry.token, jobId: j.id });
    return {
      url, ats: 'ashby', board: `ashby:${entry.token}`, title: j.title, company: entry.name || entry.token,
      city: place.city, region: place.region, country: (j.address && j.address.postalAddress && j.address.postalAddress.addressCountry) || '',
      // a hybrid or on-site job is not remote, whatever isRemote says; with no workplaceType and no isRemote, the place text decides
      remote: j.workplaceType === 'Remote' || (j.isRemote === true && !['Hybrid', 'OnSite'].includes(j.workplaceType)) || (!j.workplaceType && isRemote(j.location)), posted: j.publishedAt || null, type: j.employmentType || '',
      salary: ashbyPay(j.compensation), applyLinks: [j.applyUrl || url], desc: strip(j.descriptionPlain || j.descriptionHtml), ...withFull(entry, j.descriptionPlain || j.descriptionHtml), ...withLoc(j.location, names(j.secondaryLocations, (x) => (typeof x === 'string' ? x : x && x.location))),
      place: `${place.city}|${place.region}`, sourceId: String(j.id),
    };
  });
}

export function normalizeBoard(ats, json, entry) {
  if (ats === 'greenhouse') return normalizeGreenhouse(json, entry);
  if (ats === 'lever') return normalizeLever(json, entry);
  if (ats === 'ashby') return normalizeAshby(json, entry);
  throw new Error(`unsupported ats: ${ats}`);
}

// Fetch one board. Returns {ok, jobs} or {ok:false, reason}.
export async function fetchBoard(entry, fetchImpl) {
  let res;
  try {
    res = await guardedFetch(boardApiUrl(entry), {}, fetchImpl);
  } catch (e) {
    return { ok: false, reason: `request failed: ${e.message}` };
  }
  if (res.status === 429) return { ok: false, reason: 'rate limited (429)' };
  if (!res.ok) return { ok: false, reason: `http ${res.status}` };
  let json;
  try {
    json = await res.json();
  } catch {
    return { ok: false, reason: 'not json' };
  }
  const jobs = normalizeBoard(entry.ats, json, entry);
  if (!jobs.length) return { ok: false, reason: 'no postings returned' };
  return { ok: true, jobs };
}

export { normalizeUrl };
