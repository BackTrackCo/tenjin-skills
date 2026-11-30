import fs from 'node:fs';
import path from 'node:path';
import { SKILL_DIR } from './paths.mjs';

// One small generic reader for routed answers and one input builder for routed needs.
// Takes url, text, author, date (or profile/company/enrichment fields) where they clearly exist, and falls back
// to a compact raw JSON excerpt for unseen list shapes so Haiku review can still read them without repair holds.
let READS;
export const reads = () => (READS ||= JSON.parse(fs.readFileSync(path.join(SKILL_DIR, 'reads.json'), 'utf8')));
export const kindOf = (kind) => reads().needs[kind] || null;
// The sites a discussion search (web_research, mode discussion) is limited to: where people ask in public.
export const DISCUSSION_HOSTS = ['news.ycombinator.com', 'reddit.com', 'indiehackers.com', 'stackoverflow.com', 'stackexchange.com', 'quora.com', 'lobste.rs', 'producthunt.com/discussions', 'community.openai.com', 'discuss.huggingface.co', 'github.com', 'lemmy.world'];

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

export const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const URL_RE = /https:\/\/[^\s<>"')\]]+/g;
export const linksOf = (text) => [...new Set((str(text).match(URL_RE) || []).map((u) => u.replace(/[.,;:!?]+$/, '')))];
export const isoOf = (v) => {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v > 1e12 ? v : v * 1000).toISOString();
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return null;
  const d = Date.parse(s);
  return Number.isNaN(d) ? null : new Date(d).toISOString();
};
export const bareDomain = (v) => str(v).replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[/?#]/)[0].toLowerCase();
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : [v]);
const empty = (v) => v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length);
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

function coerce(type, v, ctx = {}) {
  if (v === undefined || v === null) return '';
  switch (type) {
    case 'url': {
      const s = str(Array.isArray(v) ? v[0] : v);
      if (/^https?:\/\//i.test(s)) return s;
      return s.startsWith('/') && ctx.urlBase ? `${String(ctx.urlBase).replace(/\/+$/, '')}${s}` : '';
    }
    case 'text': return flat(v).map(str).filter(Boolean).join(' ');
    case 'date': return isoOf(Array.isArray(v) ? v[0] : v) || '';
    case 'urls': return [...new Set(flat(v).map(str).filter((s) => /^https:\/\//i.test(s)))];
    case 'domain': return bareDomain(Array.isArray(v) ? v[0] : v);
    case 'email': return str(Array.isArray(v) ? v[0] : v).toLowerCase();
    default: return str(Array.isArray(v) ? v[0] : v);
  }
}

const foundFalse = (res) => Boolean(res && typeof res === 'object' && ((res.output && res.output.found === false) || res.found === false));
const asRoot = (res, p) => { const v = getPath(res, p); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; };

function leaves(v, depth, pre, out, max = 3) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (depth >= max) return out;
    for (const [k, x] of Object.entries(v)) { if (!BAD_KEY.has(k)) leaves(x, depth + 1, pre ? `${pre}.${k}` : k, out, max); }
  } else if (v !== undefined && v !== null && !(Array.isArray(v) && v.length && typeof v[0] === 'object')) {
    out.push({ path: pre, depth, last: pre.split('.').pop() });
  }
  return out;
}

function firstFromNames(rec, names, type, ctx) {
  const all = leaves(rec, 0, '', []);
  for (const n of names) {
    const direct = getPath(rec, n);
    if (direct !== undefined && direct !== null) {
      const cv = coerce(type, direct, ctx);
      if (!empty(cv)) return cv;
    }
    const target = norm(n);
    const hits = [...new Set(all.filter((l) => norm(l.last) === target || norm(l.path) === target).sort((a, b) => a.depth - b.depth).map((l) => l.path))];
    for (const p of hits) {
      const cv = coerce(type, getPath(rec, p), ctx);
      if (!empty(cv)) return cv;
    }
  }
  return type === 'urls' ? [] : '';
}

function extractLinks(kind, rec, row) {
  const extra = [];
  for (const p of ['entities.urls[].expanded_url', 'entities.url.urls[].expanded_url', 'entities.description.urls[].expanded_url', 'articleUrl']) {
    const v = getPath(rec, p);
    if (v !== undefined && v !== null) extra.push(...coerce('urls', v));
  }
  if (kind === 'x_profile') {
    const u = coerce('url', getPath(rec, 'url'));
    if (u) extra.push(u);
    extra.push(...linksOf(row.bio));
  } else if (kind !== 'x_posts' && kind !== 'x_timeline') {
    extra.push(...linksOf(row.text));
  }
  return [...new Set(extra)];
}

function extractRecord(kind, raw, ctx) {
  const k = kindOf(kind);
  const { names, types } = reads();
  const rec = raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) && ['reddit_posts', 'reddit_thread'].includes(kind) ? raw.data : raw;
  const row = {};
  for (const f of k.fields) {
    const type = types[f] || 'string';
    if (f === 'links') { row.links = []; continue; }
    if (f === 'text') {
      const title = ['reddit_posts', 'web_research'].includes(kind) ? firstFromNames(rec, ['title'], 'text', ctx) : '';
      const body = firstFromNames(rec, names.text, 'text', ctx);
      const repost = kind === 'linkedin_author_posts' ? firstFromNames(rec, ['repostText'], 'text', ctx) : '';
      const parts = [title, body, repost].filter((x, i, a) => x && a.indexOf(x) === i);
      row.text = parts.join('\n');
      continue;
    }
    if (f === 'author') {
      row.author = firstFromNames(rec, ['author.username', 'author.userName', ...names.author], 'string', ctx);
      continue;
    }
    if (f === 'company' && kind === 'linkedin_profile') {
      row.company = firstFromNames(rec, ['currentPosition[0].companyName', 'experience[0].name', ...names.company], 'string', ctx);
      continue;
    }
    if (f === 'email' && kind === 'person_enrichment') {
      row.email = firstFromNames(rec, [...names.email, 'emails[0].email', 'emails[0]'], 'email', ctx);
      continue;
    }
    row[f] = firstFromNames(rec, names[f] || [f], type, ctx);
  }
  if (k.fields.includes('name') && empty(row.name)) {
    const a = firstFromNames(rec, names.firstName, 'string', ctx);
    const b = firstFromNames(rec, names.lastName, 'string', ctx);
    if (a && b) row.name = `${a} ${b}`;
  }
  if (k.fields.includes('links')) row.links = extractLinks(kind, rec, row);
  // If an unseen list seller uses unfamiliar text field names, pass a compact raw JSON excerpt so Haiku can still read it.
  if (k.shape === 'list' && k.out === 'posts' && empty(row.text) && !empty(row.url) && rec && typeof rec === 'object') {
    const hasExplicitEmpty = ['text', 'body', 'content', 'selftext'].some((key) => Object.hasOwn(rec, key) && rec[key] === '');
    if (!hasExplicitEmpty) row.text = JSON.stringify(rec).slice(0, 600);
  }
  return row;
}

function arraysIn(v, depth, pre, out) {
  if (Array.isArray(v)) {
    if (v.length && typeof v[0] === 'object' && v[0] && !Array.isArray(v[0])) out.push({ path: pre, depth, n: v.length });
    return out;
  }
  if (v && typeof v === 'object' && depth < 5) for (const [k, x] of Object.entries(v)) { if (!BAD_KEY.has(k)) arraysIn(x, depth + 1, pre ? `${pre}.${k}` : k, out); }
  return out;
}

const EMPTY_LIST_PATHS = ['tweets', 'posts', 'comments', 'results', 'items', 'leads', 'companies', 'organizations', 'data.items', 'data.posts', 'data.comments', 'data.companies', 'data.results', 'output.data.items', 'output.data.posts', 'post.comments'];

export function genericRead(kind, result) {
  const k = kindOf(kind);
  if (!k) return null;
  const ctx = ['reddit_posts', 'reddit_thread'].includes(kind) ? { urlBase: 'https://www.reddit.com' } : {};
  if (k.shape === 'object') {
    if (foundFalse(result)) return { ok: false, notFound: true, reason: 'the service says it found nothing' };
    const roots = ['output.data', 'output.result', 'person', 'organization', 'company', 'user', 'data', 'result', ''];
    for (const rootPath of roots) {
      const root = asRoot(result, rootPath);
      if (!root) continue;
      const row = extractRecord(kind, root, ctx);
      if (kind === 'person_enrichment' && !empty(row.email) && !EMAIL.test(row.email)) return { ok: false, reason: 'the email field holds something that is not an address' };
      const miss = k.requiredAny.length && k.requiredAny.every((f) => empty(row[f]));
      if (!miss) return { ok: true, row };
    }
    return { ok: false, reason: `none of ${k.requiredAny.join(', ') || 'the fields'} was found` };
  }
  if (foundFalse(result)) return { ok: true, rows: [], dropped: 0, empty: true };
  if (Array.isArray(result) && !result.length) return { ok: true, rows: [], dropped: 0, empty: true };
  const lists = Array.isArray(result) && result.length && typeof result[0] === 'object' ? [{ path: '', depth: 0, n: result.length }] : [];
  lists.push(...arraysIn(result, 0, '', []).sort((a, b) => a.depth - b.depth || b.n - a.n));
  if (!lists.length) {
    const emptyArr = EMPTY_LIST_PATHS.some((p) => Array.isArray(getPath(result, p)) && getPath(result, p).length === 0);
    if (emptyArr) return { ok: true, rows: [], dropped: 0, empty: true };
    return { ok: false, reason: 'no list of items was found' };
  }
  let bestErr = 'no list of items with required fields was found';
  for (const l of lists) {
    const arr = l.path === '' ? result : getPath(result, l.path);
    const rows = [];
    let dropped = 0;
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') { dropped++; continue; }
      const row = extractRecord(kind, raw, ctx);
      if (k.required.every((f) => !empty(row[f]))) rows.push(row); else dropped++;
    }
    const share = arr.length ? rows.length / arr.length : 1;
    if (share >= (k.minShare || reads().minShare)) return { ok: true, rows, dropped, empty: !arr.length };
    bestErr = `only ${rows.length} of ${arr.length} items have ${k.required.join(' and ')}`;
  }
  return { ok: false, reason: bestErr };
}

// ---- shapes: rows become what the rest of the loop takes -------------------------------------------------------------------
const SITE = (url) => (/^https?:\/\/([^/]+\.)?(x|twitter)\.com\//i.test(url) ? 'x' : /^https?:\/\/([^/]+\.)?reddit\.com\//i.test(url) ? 'reddit' : /^https?:\/\/([^/]+\.)?linkedin\.com\//i.test(url) ? 'linkedin' : /^https?:\/\/news\.ycombinator\.com\//i.test(url) ? 'hn' : 'web');
const slugOf = (u) => (/linkedin\.com\/in\/([^/?#\s]+)/i.exec(str(u)) || [])[1] || '';
const subOf = (url) => (/reddit\.com\/r\/([^/?#]+)/i.exec(String(url)) || [])[1]?.toLowerCase() || null;
const hostOf = (u) => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };

export function shape(kind, read, fields = {}) {
  const k = kindOf(kind);
  if (k.shape === 'object') {
    const r = read.row;
    if (kind === 'x_profile') return { name: r.name || null, bio: r.bio, location: r.location, links: r.links };
    if (kind === 'linkedin_profile') return { name: r.name || null, headline: r.headline || null, location: r.location, company: r.company || null, about: r.about.slice(0, 500) };
    if (kind === 'company_profile') return { name: r.name || null, domain: r.domain || null, linkedinUrl: r.linkedinUrl || null, size: r.size || null, country: r.country || null };
    if (kind === 'person_enrichment') return { email: r.email || null, status: r.status ? r.status : null };
    return { status: r.status.toLowerCase() === 'valid' || r.status.toLowerCase() === 'deliverable' ? 'valid' : r.status.toLowerCase() };
  }
  if (k.out === 'companies') return { companies: read.rows.map((c) => ({ name: c.name, domain: c.domain, linkedinUrl: c.linkedinUrl || null, size: c.size || null, country: c.country || null })) };
  if (k.out === 'people') {
    const domain = bareDomain(fields.domain || '');
    const people = [];
    for (const l of read.rows) {
      const h = hostOf(l.companyWebsite || '');
      if (domain && h && !(h === domain || h.endsWith(`.${domain}`) || domain.endsWith(`.${h}`))) continue;
      people.push({ name: l.name, title: l.title, headline: l.headline, profileUrl: l.profileUrl, company: l.company || null, address: l.address });
    }
    return { people, total: people.length };
  }
  const posts = read.rows.map((p, idx) => {
    const fallbackUrl = kind === 'reddit_thread' && fields.url ? `${String(fields.url).replace(/\/+$/, '')}/${p.id || `c${idx}`}/` : '';
    const o = { url: p.url || fallbackUrl, author: p.author || (p.authorUrl ? slugOf(p.authorUrl) : ''), postedAt: p.postedAt || null, text: p.text.slice(0, 1000), links: p.links, source: k.source === 'web' ? SITE(p.url) : k.source };
    if (kind === 'reddit_posts') o.subreddit = subOf(p.url) || str(p.subreddit).toLowerCase() || null;
    if (kind === 'reddit_thread') { o.subreddit = subOf(o.url) || subOf(fields.url) || null; o.score = Number(p.score) || 0; }
    if (kind === 'linkedin_posts') { o.authorUrl = p.authorUrl || ''; o.name = p.name || ''; o.author = p.author || slugOf(p.authorUrl); }
    return o;
  });
  if (kind !== 'web_research') return { posts };
  if (fields.mode !== 'discussion') return { posts, droppedOld: 0, undated: 0 };
  if (str(fields.window).toLowerCase() === 'all') return { posts, droppedOld: 0, undated: posts.filter((p) => !p.postedAt).length };
  const since = /^\d{4}-\d{2}-\d{2}/.test(str(fields.since)) ? Date.parse(str(fields.since).slice(0, 10)) : null;
  const kept = posts.filter((p) => since === null || !p.postedAt || Date.parse(p.postedAt) >= since);
  return { posts: kept, droppedOld: posts.length - kept.length, undated: kept.filter((p) => !p.postedAt).length };
}

export function readResult(kind, result, fields = {}) {
  const g = genericRead(kind, result);
  if (g && g.ok) return { ok: true, via: 'generic', ingest: shape(kind, g, fields) };
  if (g && g.notFound) return { ok: false, notFound: true, reason: g.reason };
  return { ok: false, reason: (g && g.reason) || 'could not read the answer' };
}

// ---- inputs ----------------------------------------------------------------------------------------------------------------
const WINDOWS = [1, 7, 31];
const WINDOW_DAYS = { day: 1, week: 7, month: 30, year: 365 };
const REDDIT_RANGES = ['day', 'week', 'month', 'year', 'all'];
const REDDIT_SORTS = ['relevance', 'new', 'top', 'hot', 'comments'];
const X_SORTS = ['top', 'latest'];
const daysSince = (since, now = Date.now()) => (since ? Math.max(0, (now - Date.parse(since)) / 86400000) : 30);
const rangeByAge = (days) => ['day', 'week', 'month', 'year'][Math.min(WINDOWS.findIndex((w) => days <= w) < 0 ? 3 : WINDOWS.findIndex((w) => days <= w), 3)];
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const given = (v) => str(v) && !/^(any|anywhere)$/i.test(str(v));

export function loopInputs(kind, f, now = Date.now()) {
  const v = { ...Object.fromEntries(Object.entries(f).filter(([, x]) => typeof x === 'string' || Array.isArray(x)).map(([k, x]) => [k, typeof x === 'string' ? x.trim() : x])) };
  const win = str(f.window).toLowerCase();
  if (win && win in WINDOW_DAYS) v.days = WINDOW_DAYS[win];
  else if (win === 'all') v.days = 365;
  else v.days = daysSince(f.since, now);
  switch (kind) {
    case 'x_posts': {
      if (!str(f.query)) throw new Error('no query for the X search');
      const s = str(f.sort).toLowerCase();
      v.sort = X_SORTS.includes(s) ? s : 'top';
      if (win === 'all') delete v.since;
      break;
    }
    case 'reddit_posts': {
      const subs = String(f.subreddits || '').split(/[,\s+]+/).map((x) => x.replace(/^\/?r\//i, '').trim()).filter(Boolean);
      if (!str(f.query)) throw new Error('no query for the Reddit search');
      if (!subs.length) throw new Error('no subreddits for the Reddit search');
      v.query = /\bsubreddit:/i.test(str(f.query)) ? str(f.query) : `(${subs.map((r) => `subreddit:${r}`).join(' OR ')}) ${str(f.query)}`;
      v.subreddits = subs;
      const s = str(f.sort).toLowerCase();
      v.sort = REDDIT_SORTS.includes(s) ? s : 'relevance';
      v.timeRange = REDDIT_RANGES.includes(win) ? win : rangeByAge(v.days);
      break;
    }
    case 'reddit_thread': {
      let u;
      try { u = new URL(String(f.url || '').trim()); } catch { throw new Error('the Reddit thread link is not a link'); }
      if (!/(^|\.)reddit\.com$/i.test(u.hostname) || !/^\/r\/[^/]+\/comments\/[^/]+/i.test(u.pathname)) throw new Error('not a reddit.com/r/.../comments/ thread link');
      v.url = `https://www.reddit.com${u.pathname}`;
      break;
    }
    case 'linkedin_posts':
      if (!str(f.query)) throw new Error('no phrase for the LinkedIn search');
      v.query = str(f.query).slice(0, 300);
      break;
    case 'web_research':
      if (!str(f.query)) throw new Error('no query for the web research');
      v.query = str(f.query).slice(0, 400);
      v.mode = f.mode || '';
      v.hosts = f.mode === 'discussion' ? DISCUSSION_HOSTS.slice(0, 20) : [];
      break;
    case 'x_profile':
    case 'x_timeline': {
      const h = str(f.handle).replace(/^@/, '');
      if (!HANDLE.test(h)) throw new Error('not an X handle');
      v.handle = h;
      break;
    }
    case 'linkedin_profile':
    case 'linkedin_author_posts': {
      let u;
      try { u = new URL(String(f.url || '').trim()); } catch { throw new Error('the profile link is not a link'); }
      if (!/(^|\.)linkedin\.com$/i.test(u.hostname) || !/^\/in\/[^/]+/i.test(u.pathname)) throw new Error('not a linkedin.com/in/ profile link');
      v.url = `https://www.linkedin.com/in/${u.pathname.split('/')[2]}`;
      break;
    }
    case 'company_list':
      if (!given(f.industry) && !given(f.place)) throw new Error('the company list needs an industry or a place');
      for (const k of ['industry', 'size', 'place']) if (!given(f[k])) delete v[k];
      break;
    case 'company_profile': {
      const d = bareDomain(f.domain);
      if (!d || !d.includes('.')) throw new Error('not a company domain');
      v.domain = d;
      break;
    }
    case 'people_search': {
      const d = bareDomain(f.domain);
      if (!d) throw new Error('no company domain for the people search');
      v.domain = d;
      v.roles = String(f.role || '').split(/\s*(?:,|;|\bor\b|\/)\s*/i).map((s) => s.trim()).filter(Boolean);
      break;
    }
    case 'person_enrichment': {
      const n = str(f.name);
      const d = bareDomain(f.domain);
      if (!n || !d.includes('.')) throw new Error('the lookup needs a name and a company domain');
      const parts = n.split(/\s+/);
      Object.assign(v, { name: n, domain: d, firstName: parts[0], lastName: parts.slice(1).join(' ') });
      break;
    }
    case 'email_check':
      if (!EMAIL.test(str(f.email))) throw new Error('not an email address');
      v.email = str(f.email).toLowerCase();
      break;
    default:
      break;
  }
  return v;
}

const OMIT = Symbol('omit');
const PLACE = /\[([^[\]]*)\]|\{(\w+)\}/g;
function evalString(s, vars) {
  const exact = /^\{(\w+)\}$/.exec(s);
  if (exact) { const v = vars[exact[1]]; return empty(v) ? OMIT : v; }
  let bad = false;
  const sub = (text, optional) => text.replace(PLACE, (m, opt, name) => {
    if (opt !== undefined) return sub(opt, true);
    const v = vars[name];
    if (empty(v)) { if (optional) throw new Error('skip'); bad = true; return ''; }
    return Array.isArray(v) ? v.join(', ') : String(v);
  });
  const out = s.replace(PLACE, (m, opt, name) => {
    if (opt !== undefined) { try { return sub(opt, true); } catch { return ''; } }
    const v = vars[name];
    if (empty(v)) { bad = true; return ''; }
    return Array.isArray(v) ? v.join(', ') : String(v);
  });
  return bad ? OMIT : out;
}
function evalNode(node, vars) {
  if (typeof node === 'string') return evalString(node, vars);
  if (Array.isArray(node)) { const a = node.map((x) => evalNode(x, vars)).filter((x) => x !== OMIT); return a.length ? a : OMIT; }
  if (node && typeof node === 'object') {
    if ('if' in node) {
      const ok = Object.entries(node.if || {}).every(([k, x]) => String(vars[k] ?? '') === String(x));
      return ok ? ('then' in node ? evalNode(node.then, vars) : OMIT) : 'else' in node ? evalNode(node.else, vars) : OMIT;
    }
    if ('byAge' in node) { const a = node.byAge; return a[Math.min(WINDOWS.findIndex((w) => vars.days <= w) < 0 ? 3 : WINDOWS.findIndex((w) => vars.days <= w), a.length - 1)]; }
    const o = {};
    let n = 0;
    for (const [k, x] of Object.entries(node)) { if (BAD_KEY.has(k)) continue; n += 1; const r = evalNode(x, vars); if (r !== OMIT) o[k] = r; }
    return n && !Object.keys(o).length ? OMIT : o;
  }
  return node;
}
export function buildInput(template, vars) {
  const r = evalNode(template || {}, vars);
  return r === OMIT ? {} : r;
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
  if (!specIn) return { ok: true, missing: [], unknown: [] };
  const known = new Set(specIn.fields.map((f) => f.name));
  const missing = specIn.fields.filter((f) => f.required && empty(input[f.name])).map((f) => f.name);
  const unknown = Object.keys(input).filter((k) => !known.has(k));
  return { ok: !missing.length && !unknown.length, missing, unknown };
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
