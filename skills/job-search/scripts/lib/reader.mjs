import fs from 'node:fs';
import path from 'node:path';
import { SKILL_DIR } from './paths.mjs';
import { canonInput } from './suppliers/index.mjs';
import { nameMatches } from './company.mjs';
import { jobCountry } from './country.mjs';

// The one reader of routed answers, for every seller, and the input filler for unseen services. It takes each field the loop needs by
// the usual names reads.json lists (a path, or the last key at any depth) where it clearly exists, and gives the rows the skill's own
// shape. A post whose text sits under an unfamiliar name keeps a compact raw JSON excerpt as its text, so review can still read it.
let READS;
export const reads = () => (READS ||= JSON.parse(fs.readFileSync(path.join(SKILL_DIR, 'reads.json'), 'utf8')));
// The most of a post's or a page's own text that code keeps for the job record (the post review reads only the first 1,000).
export const SOURCE_KEEP = 6000;
export const kindOf = (kind) => reads().needs[kind] || null;

const TOK = /([^.[\]]+)|\[(\d*)\]/g;
const BAD_KEY = new Set(['__proto__', 'prototype', 'constructor']);
export function getPath(root, p) {
  if (p === '' || p === undefined || p === null) return root;
  let cur = [root];
  let many = false;
  for (const m of String(p).matchAll(TOK)) {
    const next = [];
    for (const c of cur) {
      if (m[1] !== undefined) {
        if (!BAD_KEY.has(m[1]) && c && typeof c === 'object' && !Array.isArray(c) && Object.hasOwn(c, m[1])) next.push(c[m[1]]);
      } else if (Array.isArray(c)) {
        if (m[2] === '') { many = true; next.push(...c); } else if (c[Number(m[2])] !== undefined) next.push(c[Number(m[2])]);
      }
    }
    cur = next;
  }
  return many ? cur : cur[0];
}

const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const URL_RE = /https:\/\/[^\s<>"')\]]+/g;
const linksIn = (text) => [...new Set((String(text || '').match(URL_RE) || []).map((u) => u.replace(/[.,;:!?]+$/, '')))];
const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : [v]);
const empty = (v) => v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length);
export const isoOf = (v) => {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v > 1e12 ? v : v * 1000).toISOString();
  const d = typeof v === 'string' && v.trim() ? Date.parse(v.trim()) : NaN;
  return Number.isNaN(d) ? null : new Date(d).toISOString();
};
const bareDomain = (v) => str(v).replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[/?#]/)[0].toLowerCase();
function coerce(type, v) {
  if (v === undefined || v === null) return '';
  const one = Array.isArray(v) ? v[0] : v;
  switch (type) {
    case 'raw': return v;
    case 'text': return typeof one === 'string' ? one : '';
    case 'url': { const s = str(one); return /^https?:\/\//i.test(s) ? s : ''; }
    case 'urls': return [...new Set(flat(v).map(str).filter((s) => /^https?:\/\//i.test(s)))];
    case 'joined': return flat(v).map(str).filter(Boolean).join(' ');
    case 'date': return isoOf(one) || '';
    case 'bool': return one === true || one === 'true';
    case 'number': return typeof one === 'number' && Number.isFinite(one) ? one : '';
    default: return str(one);
  }
}

// The first of the names that holds a value: as a path first, then as the last key of any field up to three levels down.
function leaves(v, depth, pre, out) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (depth >= 3) return out;
    for (const [k, x] of Object.entries(v)) if (!BAD_KEY.has(k)) leaves(x, depth + 1, pre ? `${pre}.${k}` : k, out);
  } else if (v !== undefined && v !== null && !(Array.isArray(v) && v.length && typeof v[0] === 'object')) out.push({ path: pre, depth, last: pre.split('.').pop() });
  return out;
}
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
function pick(rec, names, type) {
  for (const n of names) {
    const v = coerce(type, getPath(rec, n));
    if (!empty(v) || v === false) return v;
  }
  if (type === 'raw') return undefined;
  const all = leaves(rec, 0, '', []);
  for (const n of names) {
    if (n.includes('.') || n.includes('[')) continue;
    for (const l of all.filter((x) => norm(x.last) === norm(n)).sort((a, b) => a.depth - b.depth)) {
      const v = coerce(type, getPath(rec, l.path));
      if (!empty(v) || v === false) return v;
    }
  }
  return type === 'urls' ? [] : type === 'bool' ? false : '';
}
function rowOf(k, rec) {
  const types = reads().types || {};
  const row = {};
  for (const [f, names] of Object.entries(k.fields)) row[f] = pick(rec, names, types[f] || 'string');
  return row;
}

const foundFalse = (res) => Boolean(res && typeof res === 'object' && ((res.output && res.output.found === false) || res.found === false));
function arraysIn(v, depth, pre, out) {
  if (Array.isArray(v)) { out.push({ path: pre, depth, n: v.length, objects: v.some((x) => x && typeof x === 'object' && !Array.isArray(x)) }); return out; }
  if (v && typeof v === 'object' && depth < 5) for (const [k, x] of Object.entries(v)) if (!BAD_KEY.has(k)) arraysIn(x, depth + 1, pre ? `${pre}.${k}` : k, out);
  return out;
}
const has = (row, f) => !empty(row[f]);

// A list need: the first list of objects whose items mostly hold the required fields. A list with no items, or a service that says it
// found nothing, is a normal empty answer.
function readList(k, result) {
  if (foundFalse(result)) return { ok: true, rows: [], recs: [], empty: true };
  const lists = arraysIn(result, 0, '', []).sort((a, b) => a.depth - b.depth || b.n - a.n);
  const withItems = lists.filter((l) => l.objects);
  let why = `no list of items with ${k.required.join(' and ')} was found`;
  for (const l of withItems) {
    const arr = l.path === '' ? result : getPath(result, l.path);
    const rows = [];
    const recs = [];
    for (const rec of arr) {
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
      const row = rowOf(k, rec);
      if (k.source && !has(row, 'text') && has(row, 'url') && !['text', 'body', 'content'].some((x) => rec[x] === '')) row.text = JSON.stringify(rec).slice(0, 600);
      if (k.required.every((f) => has(row, f)) && (!k.oneOf || k.oneOf.some((f) => has(row, f)))) { rows.push(row); recs.push(rec); }
    }
    if (rows.length / arr.length >= (k.minShare || reads().minShare)) return { ok: true, rows, recs, listed: arr.length };
    why = `only ${rows.length} of ${arr.length} items have ${k.required.join(' and ')}`;
  }
  if (!withItems.length && lists.some((l) => l.n === 0)) return { ok: true, rows: [], recs: [], empty: true };
  return { ok: false, reason: why };
}
// An object need: the first place the answer usually wraps its object in that holds one of the fields it must have.
function readObject(k, result) {
  if (foundFalse(result)) return { ok: false, notFound: true, reason: 'the service says it found nothing' };
  for (const p of ['output.data', 'output.result', 'data', 'result', '']) {
    const root = getPath(result, p);
    if (!root || typeof root !== 'object' || Array.isArray(root)) continue;
    const row = rowOf(k, root);
    if (k.requiredAny.some((f) => has(row, f) || row[f] === false)) return { ok: true, row, root };
  }
  return { ok: false, reason: `none of ${k.requiredAny.join(', ')} was found` };
}

// ---- the skill's own shapes ----------------------------------------------------------------------------------------------
// "Nov 13, 2026" or an ISO date is read as it is; "6 days ago" is read against the retrieval time; anything else is no date.
const UNIT = { minute: 60000, hour: 3600000, day: 86400000, week: 604800000, month: 2592000000 };
export function readPublished(text, retrievedAt) {
  const t = str(text);
  if (!t) return null;
  const ago = /^(\d+)\s+(minute|hour|day|week|month)s?\s+ago$/i.exec(t);
  if (ago) {
    const base = Date.parse(retrievedAt);
    return Number.isNaN(base) ? null : new Date(base - Number(ago[1]) * UNIT[ago[2].toLowerCase()]).toISOString();
  }
  return isoOf(t);
}
// "2014-02" stays, "2014" stays, a year as a number becomes text, "Feb 2014" and "February 2014" become "2014-02", anything else is no date.
const MONTHS = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
export function normDate(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  const s = str(v);
  if (/^\d{4}(-\d{2})?(-\d{2})?$/.test(s)) return s.slice(0, 7);
  const m = /^([A-Za-z]{3})[A-Za-z]*\.?,?\s+(\d{4})$/.exec(s);
  return m && MONTHS[m[1].toLowerCase()] ? `${m[2]}-${MONTHS[m[1].toLowerCase()]}` : null;
}
const BOARD_URL = { greenhouse: (b) => `https://boards.greenhouse.io/${b}`, lever: (b) => `https://jobs.lever.co/${b}`, ashby: (b) => `https://jobs.ashbyhq.com/${b}` };
const hostOf = (u) => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const liPath = (u) => str(u).toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
const slugOf = (u) => (/linkedin\.com\/in\/([^/?#\s]+)/i.exec(str(u)) || [])[1] || '';
const span = (e) => (e.start || e.end ? ` (${e.start || '?'} to ${e.end || 'now'})` : '');
const objs = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
const item = (k, rec, f) => { for (const n of k.item[f]) { const v = getPath(rec, n); if (!empty(v)) return v; } return ''; };

const SHAPES = {
  job_postings: ({ rows }) => ({ postings: rows.map((r) => {
    const links = [];
    for (const o of objs(r.applyOptions)) { const u = pick(o, ['apply_link', 'applyLink', 'url', 'link'], 'string'); if (u) links.push({ url: u, publisher: pick(o, ['publisher'], 'string') }); }
    if (r.applyLink && !links.some((l) => l.url === r.applyLink)) links.unshift({ url: r.applyLink, publisher: r.publisher });
    // Pay with no currency is read as US dollars only for a job in the US or in no named country: pay in another country is not taken
    // as dollars, so a pay floor in a currency waits for the person's yes.
    const currency = r.currency || (!r.country || jobCountry({ country: r.country }) === 'us' ? 'USD' : '');
    const salary = r.salaryMin !== '' || r.salaryMax !== '' ? { min: r.salaryMin === '' ? null : r.salaryMin, max: r.salaryMax === '' ? null : r.salaryMax, currency, period: r.period.toLowerCase() || 'year' } : null;
    return { title: r.title, employer: r.employer, employerWebsite: r.employerWebsite || undefined, city: r.city, region: r.region, country: r.country, remote: r.remote === true, postedAt: r.postedAt || null, employmentType: r.employmentType, salary, applyLinks: links, description: String(r.description || ''), sourceUrl: links[0] ? links[0].url : r.pageLink || 'router:no-link' };
  }) }),
  // A post: its link, its text (a repost's text after it), the author handle, the date, and the links it carries: the service's own
  // expanded links when it has that field, else the https links in the text and any linked article.
  posts: ({ rows, recs }, k) => ({ posts: rows.map((r, i) => {
    const text = [r.text, r.repostText].filter(Boolean).join('\n');
    const links = getPath(recs[i], 'entities') !== undefined ? r.entityLinks : [...new Set([...linksIn(text), ...(/^https:\/\//.test(r.articleUrl) ? [r.articleUrl] : [])])];
    return { url: r.url, author: r.author || slugOf(r.authorUrl), postedAt: r.postedAt || null, text: text.slice(0, SOURCE_KEEP), links, source: k.source };
  }) }),
  // Every result with a link is kept, with the text the search found. A job link on a board is confirmed on the board's own API, whose
  // date decides; any other result goes to the post review as a post, with its title and text.
  web_search: ({ rows }, k, result) => ({ results: rows.filter((r) => /^https?:\/\//i.test(r.url)).map((r) => ({ url: r.url, title: r.title, ...(r.snippet ? { snippet: r.snippet.slice(0, SOURCE_KEEP) } : {}), postedAt: readPublished(r.publishedDate, r.retrievedAt || str(getPath(result, 'retrieved_at'))) })) }),
  event_web: ({ rows }) => ({ results: rows.filter((r) => /^https:\/\//.test(r.url)).map((r) => ({ url: r.url, title: r.title.slice(0, 200) })) }),
  // A board candidate when the board system is Greenhouse, Lever or Ashby (it still goes through the board probe and the job match for
  // `confirmed`); otherwise only the careers page, for "apply on the employer's site".
  careers_page: ({ row }, k, result, fields) => {
    if (typeof row.found !== 'boolean') throw new Error('the result has no found flag');
    const site = str(fields.website);
    const page = row.page || (site ? (/^https?:\/\//i.test(site) ? site.replace(/^http:/i, 'https:') : `https://${site}`) : '');
    if (!page) throw new Error('no careers page and no employer website');
    const board = /^[A-Za-z0-9._-]+$/.test(row.board) ? row.board : null;
    const boardLinks = row.found && BOARD_URL[row.vendor.toLowerCase()] && board ? [BOARD_URL[row.vendor.toLowerCase()](board)] : [];
    return { jobKey: fields.jobKey, careersUrl: page, found: row.found, careersPageOnly: row.found && !boardLinks.length && Boolean(row.page), boardLinks, otherLinks: [], signIn: false };
  },
  company_lookup: ({ row }, k, result, fields) => ({ jobKey: fields.jobKey, name: row.name || null, legalName: row.legalName || null, domain: bareDomain(row.domain) || null, linkedinUrl: row.linkedinUrl || null, employees: row.employees || null }),
  // A person whose company host, LinkedIn page or name shows another company is never recorded. One found without a website whose
  // company nothing confirms is weak. Whether a title fits, a headline is out of date, or a place is near the job is the model's and the
  // person's call: the lead's place is kept on the contact for it.
  people_search: ({ rows, listed = 0 }, k, result, fields) => {
    const known = (fields.names || []).filter(Boolean);
    const domain = fields.website ? hostOf(fields.website) : '';
    const sameCompany = (r) => {
      const host = hostOf(r.companyWebsite);
      if (domain && r.companyWebsite && host) return host === domain || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`); // the host, never the path
      if (fields.linkedinUrl && r.companyUrl && liPath(r.companyUrl) === liPath(fields.linkedinUrl)) return true;
      if (domain) return null; // a domain is known and the lead shows none: the search filter did the matching
      if (r.company && known.length) return known.some((n) => nameMatches(n, r.company));
      return null;
    };
    const contacts = rows.filter((r) => sameCompany(r) !== false).map((r) => {
      const weak = !fields.website && sameCompany(r) !== true;
      return { name: `${r.firstname} ${r.lastname}`.trim(), title: r.title, sourceUrl: r.profileUrl, how: 'LinkedIn profile (write from your own account; the skill never opens LinkedIn)', cares: r.headline || r.title || `works at ${r.company || 'the company'}`, channel: 'linkedin', basis: 'likely', notConfirmed: true, ...(r.address ? { place: r.address } : {}), ...(weak ? { weak: true } : {}) };
    });
    const total = getPath(result, 'total');
    return { jobKey: fields.jobKey, contacts, total: typeof total === 'number' ? total : contacts.length, found: listed, city: str(fields.city) };
  },
  // A profile as the resume text. With job titles it lists the experience and gives the role hint; with none it is thin: it lists the
  // employers, and the target role is confirmed with the person. A connection or follower count is never kept, nor any person list.
  linkedin_profile: ({ row }, k) => {
    const name = row.name || [row.firstName, row.lastName].filter(Boolean).join(' ');
    const stints = objs(row.experience).map((e) => ({ company: str(item(k, e, 'company')), title: str(item(k, e, 'title')), start: normDate(item(k, e, 'start')), end: normDate(item(k, e, 'end')), location: str(item(k, e, 'location')) || null })).filter((e) => e.company || e.title);
    const current = objs(row.currentPosition).map((e) => ({ company: str(item(k, e, 'company')), title: str(item(k, e, 'title')) })).filter((e) => e.title);
    const schools = objs(row.education).filter((e) => !e['@type'] || e['@type'] === 'EducationalOrganization').map((e) => ({ name: str(item(k, e, 'school')), start: normDate(item(k, e, 'start')), end: normDate(item(k, e, 'end')), location: str(item(k, e, 'location')) || null })).filter((e) => e.name);
    const titles = [...new Set([...current.map((c) => c.title), ...stints.map((e) => e.title)].filter(Boolean))];
    const education = schools.length ? `Education:\n${schools.map((e) => `- ${e.name}${span(e)}`).join('\n')}` : '';
    if (!titles.length) {
      const employers = stints.map((e) => ({ name: e.company, location: e.location, start: e.start, end: e.end }));
      const text = [name, row.headline, row.location, row.about, employers.length ? `Employers:\n${employers.map((e) => `- ${e.name}${span(e)}`).join('\n')}` : '', education].filter(Boolean).join('\n\n');
      return { need: 'linkedin_profile', text, employers, schools, thin: true };
    }
    const history = stints.map(({ company, title, start, end }) => ({ company, title, start, end }));
    const text = [name, row.headline, row.location, row.about, `Experience:\n${history.map((e) => `- ${[e.title, e.company].filter(Boolean).join(', ')}${span(e)}`).join('\n')}`, education].filter(Boolean).join('\n\n');
    return { need: 'linkedin_profile', text, headline: row.headline || null, history, current, schools: schools.map(({ name: n, start, end }) => ({ name: n, start, end })), titles, thin: false };
  },
};

// A search row for posts (X, LinkedIn) is ingested as web results: each post is a result with its text, and the ingest keeps it as a post.
const asResults = (read, k) => ({ results: SHAPES.posts(read, k).posts.map((p) => ({ url: p.url, title: '', snippet: p.text, author: p.author, postedAt: p.postedAt, links: p.links })) });
SHAPES.job_posts_x = asResults;
SHAPES.job_posts_linkedin = asResults;

// One answer, any seller: {ok, ingest} in the shape the need takes, or {ok: false, reason} (notFound when the service found nothing).
export function readResult(kind, result, fields = {}) {
  const k = kindOf(kind);
  if (!k) return { ok: false, reason: `no reader for ${kind}` };
  const read = k.shape === 'object' ? readObject(k, result) : readList(k, result);
  if (!read.ok) return read;
  try {
    const shape = SHAPES[kind] || (k.source ? SHAPES.posts : null);
    if (!shape) return { ok: false, reason: `no shape for ${kind}` };
    return { ok: true, ingest: shape(read, k, result, fields) };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

// ---- inputs for a service the loop has no mapper for -----------------------------------------------------------------
export function loopVars(kind, fields, now = Date.now()) {
  const v = Object.fromEntries(Object.entries(fields || {}).filter(([, x]) => ['string', 'number', 'boolean'].includes(typeof x) || (Array.isArray(x) && x.every((y) => typeof y === 'string'))));
  v.days = typeof (fields || {}).days === 'number' ? fields.days : (fields || {}).since ? Math.max(0, (now - Date.parse(fields.since)) / 86400000) : 30;
  const base = Object.fromEntries(Object.entries(canonInput(kind, fields || {})).filter(([, x]) => ['string', 'number', 'boolean'].includes(typeof x)));
  return { ...v, ...base };
}

export function specInput(spec) {
  const text = [spec && spec.__text, spec && spec.text].filter((x) => typeof x === 'string').join('\n');
  const block = /(?:^|\n)Inputs:[ \t]*\n((?:[ \t]*- .*(?:\n|$))+)/.exec(text);
  if (!block) return null;
  const fields = [];
  for (const line of block[1].split('\n')) {
    const m = /^\s*- ([A-Za-z_][\w.-]*) \((.*?)\)(?:;|$)/.exec(line);
    if (!m) continue;
    const kind = m[2].trim();
    fields.push({ name: m[1], type: kind.replace(/\s*,\s*required\s*$/, '').replace(/\{.*$/, '').trim() || null, required: /(^|,)\s*required\s*$/.test(kind), about: line.split(';').slice(1).join(';').trim().slice(0, 120) });
  }
  return fields.length ? { fields } : null;
}

export function fitsSpec(input, specIn) {
  if (!specIn) return { ok: true, missing: [] };
  const missing = specIn.fields.filter((f) => f.required && empty(input[f.name]) && input[f.name] !== false).map((f) => f.name);
  return { ok: !missing.length, missing };
}

export function fillFromSpec(vars, specIn) {
  if (!specIn) return null;
  const syn = reads().inputNames;
  const input = {};
  for (const f of specIn.fields) {
    const canon = Object.keys(syn).find((c) => syn[c].some((n) => norm(n) === norm(f.name)) && !empty(vars[c]));
    if (!canon) continue;
    const v = vars[canon];
    input[f.name] = f.type === 'array' ? [].concat(v) : Array.isArray(v) ? v.join(', ') : v;
  }
  return input;
}
