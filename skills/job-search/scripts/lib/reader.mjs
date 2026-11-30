import fs from 'node:fs';
import path from 'node:path';
import { SKILL_DIR } from './paths.mjs';
import { canonInput } from './suppliers/index.mjs';

// Generic fallback reader and spec-driven input filler for unseen routed services.
// Known services use their readers in suppliers/; unseen services map fields by common names (reads.json)
// into the canonical shape, falling back to a compact raw JSON excerpt when list items use unfamiliar copy fields.
let READS;
export const reads = () => (READS ||= JSON.parse(fs.readFileSync(path.join(SKILL_DIR, 'reads.json'), 'utf8')));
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
function setPath(obj, p, value) {
  const keys = String(p).split('.').filter(Boolean);
  if (!keys.length) return value;
  let cur = obj;
  keys.slice(0, -1).forEach((k) => { cur = cur[k] && typeof cur[k] === 'object' ? cur[k] : (cur[k] = {}); });
  cur[keys[keys.length - 1]] = value;
  return obj;
}

const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const URL_RE = /https:\/\/[^\s<>"')\]]+/g;
const linksOf = (text) => [...new Set((str(text).match(URL_RE) || []).map((u) => u.replace(/[.,;:!?]+$/, '')))];
const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : [v]);
const empty = (v) => v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length);
const toDate = (v) => {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v > 1e12 ? v : v * 1000);
  const s = typeof v === 'string' ? v.trim() : '';
  const d = s ? Date.parse(s) : NaN;
  return Number.isNaN(d) ? null : new Date(d);
};
function coerce(type, v) {
  if (v === undefined || v === null) return '';
  const one = Array.isArray(v) ? v[0] : v;
  switch (type) {
    case 'url': { const s = str(one); return /^https?:\/\//i.test(s) ? s : ''; }
    case 'text': return flat(v).map(str).filter(Boolean).join(' ');
    case 'date': { const d = toDate(one); return d ? d.toISOString() : ''; }
    case 'unix': { const d = toDate(one); return d ? Math.floor(d.getTime() / 1000) : ''; }
    case 'number': { const n = typeof one === 'number' ? one : Number(str(one)); return Number.isFinite(n) && str(one) !== '' ? n : ''; }
    case 'bool': return one === true || /^(true|yes|1)$/i.test(str(one)) ? true : one === false || /^(false|no|0)$/i.test(str(one)) ? false : '';
    case 'urlobjs': return [...new Set(flat(v).map(str).filter((s) => /^https:\/\//i.test(s)))].map((u) => ({ expanded_url: u }));
    default: return str(one);
  }
}

const foundFalse = (res) => Boolean(res && typeof res === 'object' && ((res.output && res.output.found === false) || res.found === false));
const asList = (res, paths) => { for (const p of [].concat(paths || [])) { const v = getPath(res, p); if (Array.isArray(v)) return v; } return null; };
const asRoot = (res, paths) => { for (const p of [].concat(paths === undefined ? [''] : paths)) { const v = getPath(res, p); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } return null; };
const has = (item, key) => !empty(getPath(item, key));

function build(k, fields, rec) {
  const item = {};
  for (const [key, type] of Object.entries(k.keys)) {
    if (type === 'urlobjs') continue;
    const p = fields[key];
    const v = p === undefined ? '' : coerce(type, getPath(rec, p));
    if (!empty(v) || v === false) setPath(item, key, v);
  }
  for (const [key, type] of Object.entries(k.keys)) {
    if (type !== 'urlobjs') continue;
    const mapped = fields[key] ? flat(getPath(rec, fields[key]) ?? []) : [];
    const v = coerce(type, [...mapped, ...linksOf(getPath(item, 'text'))]);
    if (!empty(v)) setPath(item, key, v);
  }
  // If an unseen post-list seller has a URL but unfamiliar text field names, pass a compact JSON excerpt for review.
  if (k.shape === 'list' && k.keys.text === 'text' && !has(item, 'text') && has(item, 'url') && rec && typeof rec === 'object') {
    const hasExplicitEmpty = ['text', 'body', 'content'].some((key) => Object.hasOwn(rec, key) && rec[key] === '');
    if (!hasExplicitEmpty) setPath(item, 'text', JSON.stringify(rec).slice(0, 600));
  }
  return item;
}

export function toCanon(kind, output, result) {
  const k = kindOf(kind);
  if (!k) return { ok: false, reason: `unknown need ${kind}` };
  const wrap = (x) => setPath({ ...(k.fixed ? JSON.parse(JSON.stringify(k.fixed)) : {}) }, k.wrap, x);
  if (k.shape === 'object') {
    if (foundFalse(result)) return { ok: false, notFound: true, reason: 'the service says it found nothing' };
    const root = asRoot(result, output.root);
    if (!root) return { ok: false, reason: 'no answer object at the mapped place' };
    const item = build(k, output.fields || {}, root);
    if (!k.requiredAny.some((f) => has(item, f) || getPath(item, f) === false)) return { ok: false, reason: `none of ${k.requiredAny.join(', ')} was found` };
    return { ok: true, canon: k.wrap ? wrap(item) : item };
  }
  if (foundFalse(result)) return { ok: true, canon: wrap([]), empty: true };
  const list = asList(result, output.list);
  if (!list) return { ok: false, reason: 'no list of items at the mapped place' };
  const rows = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = build(k, output.fields || {}, raw);
    if (k.required.every((f) => has(item, f)) && (!k.oneOf || k.oneOf.some((f) => has(item, f)))) rows.push(item);
  }
  if (list.length && rows.length / list.length < (k.minShare || reads().minShare)) return { ok: false, reason: `only ${rows.length} of ${list.length} items have ${k.required.join(' and ')}` };
  return { ok: true, canon: wrap(rows), empty: !list.length, rows: rows.length };
}

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
function leaves(v, depth, pre, out) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (depth >= 3) return out;
    for (const [key, x] of Object.entries(v)) { if (!BAD_KEY.has(key)) leaves(x, depth + 1, pre ? `${pre}.${key}` : key, out); }
  } else if (v !== undefined && v !== null && !(Array.isArray(v) && v.length && typeof v[0] === 'object')) out.push({ path: pre, depth, last: pre.split('.').pop() });
  return out;
}
function infer(k, sample) {
  const fields = {};
  const all = sample.flatMap((rec) => leaves(rec, 0, '', []));
  for (const [key, type] of Object.entries(k.keys)) {
    if (type === 'urlobjs') continue;
    const names = [...((k.names || {})[key] || []), key, key.split('.').pop()];
    for (const n of names) {
      const hits = [...new Set(all.filter((l) => norm(l.last) === norm(n) || norm(l.path) === norm(n)).sort((a, b) => a.depth - b.depth).map((l) => l.path))];
      const p = hits.find((h) => sample.filter((rec) => !empty(coerce(type, getPath(rec, h)))).length * 2 >= sample.length);
      if (p) { fields[key] = p; break; }
    }
  }
  return fields;
}
function arraysIn(v, depth, pre, out) {
  if (Array.isArray(v)) { if (v.length && v[0] && typeof v[0] === 'object' && !Array.isArray(v[0])) out.push({ path: pre, depth, n: v.length }); return out; }
  if (v && typeof v === 'object' && depth < 5) for (const [key, x] of Object.entries(v)) { if (!BAD_KEY.has(key)) arraysIn(x, depth + 1, pre ? `${pre}.${key}` : key, out); }
  return out;
}

export function genericCanon(kind, result) {
  const k = kindOf(kind);
  if (!k) return null;
  if (k.shape === 'object') {
    for (const rp of ['', ...['data', 'result', 'output', 'output.data'].filter((p) => asRoot(result, p))]) {
      const root = asRoot(result, rp);
      if (!root) continue;
      const output = { root: [rp], fields: infer(k, [root]) };
      const r = toCanon(kind, output, result);
      if (r.ok) return { output, ...r };
    }
    return null;
  }
  const lists = Array.isArray(result) && result.length && typeof result[0] === 'object' ? [{ path: '', depth: 0, n: result.length }] : [];
  lists.push(...arraysIn(result, 0, '', []).sort((a, b) => a.depth - b.depth || b.n - a.n));
  for (const l of lists) {
    const arr = l.path === '' ? result : getPath(result, l.path);
    const output = { list: [l.path], fields: infer(k, arr.slice(0, 8).filter((x) => x && typeof x === 'object')) };
    const r = toCanon(kind, output, result);
    if (r.ok && !r.empty) return { output, ...r };
  }
  return null;
}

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
