import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { graph } from './graph.mjs';
import { fetchBoard, parseBoardUrl } from './boards.mjs';
import { employerName } from './employer.mjs';
import { mergeJobs, normalizeUrl, sha } from './dedupe.mjs';
import { effectiveProfile } from './overlay.mjs';
import { guardedFetch } from './net.mjs';
import { INDEX_HOSTS, NO_ZSTD, hasZstd, readJobIndex } from './jobindex.mjs';
import { catchUpDays } from './sweep.mjs';
import { screenJob } from './verify.mjs';
import { findBoardByName } from './watchlist.mjs';
import { readJson, stateDir, writeJsonAtomic } from './paths.mjs';

// The board read as a tool: a list of boards in the state (separate from profile.watch), a search box of title and place words, and
// a daily public data set (Stapply, `kalil0321/ats-scrapers`) that tells which boards are worth a live read. Every job that is stored
// comes from the employer's own board, so its text and its open state are the board's.
export const READ_AT_ONCE = 10;
export const LISTS_BASE = 'https://raw.githubusercontent.com/kalil0321/ats-scrapers/main/ats-companies';
const DAY = 86400000;
const SLUG = /^[A-Za-z0-9._-]+$/;
// A failed fetch of a list or a file is tried again after this time, not after a day.
export const RETRY_AFTER_MS = 10 * 60 * 1000;
// A sweep stores after each batch of boards, so a stopped command keeps what it already read.
export const STORE_BATCH = 50;
// The limit on one box sweep: the count of boards that the words select. It reads no content and is no usage budget: it stops a sweep
// whose words are too wide before it reads, and a flag goes past it. At the measured rate of 215 to 650 boards a minute, 13,000 boards
// are 20 to 60 minutes of reads (the slow end is the first measure).
export const SWEEP_BOARD_LIMIT = 13000;
// The limit is the one constant. The variable JOB_SEARCH_SWEEP_LIMIT can only lower it (a test does); it never raises it.
export const sweepLimit = () => Math.min(SWEEP_BOARD_LIMIT, Number(process.env.JOB_SEARCH_SWEEP_LIMIT) || SWEEP_BOARD_LIMIT);
export const SWEEP_BOARDS_PER_MINUTE = [215, 650]; // the slow end is the first measure; a timed run read 1,807 boards in under 167 seconds (650 a minute or more)
// A board read for these words is not read again in the same period: a sweep that was stopped goes on where it stopped.
export const wordsKey = (w) => sha(JSON.stringify(w)).slice(0, 12);
export const sweepEstimate = (n) => ({ boards: n, minutes: [Math.ceil(n / SWEEP_BOARDS_PER_MINUTE[1]), Math.ceil(n / SWEEP_BOARDS_PER_MINUTE[0])] });
export const overLimitLine = (est, limit) => `The words select ${est.boards} boards, over the limit of ${limit} (about ${est.minutes[0]} to ${est.minutes[1]} minutes of reads). Nothing was read. Narrow the words: more title words, a place, or the text words. Then run the sweep again, or add --past-limit to read them all.`;
// The region of the API to ask. Greenhouse has one API host: the EU API host does not resolve, and the US API answers for EU boards.
// Lever has two, and the US API answers 404 for an EU board, so Lever keeps the region of the link or the row.
export const apiRegion = (ats, region) => (ats === 'lever' && region === 'eu' ? 'eu' : 'us');
export const boardId = (b) => `${b.ats}:${b.region || 'us'}:${b.token}`;
export const boardsOf = (state) => (((state.search ||= {}).boards) ||= []);
const fresh = (e, now) => Boolean(e && e.at && now - Date.parse(e.at) < DAY);
const retryLater = (e, now) => Boolean(e && e.failedAt && now - Date.parse(e.failedAt) < RETRY_AFTER_MS);

// ---- the search box ----------------------------------------------------------------------------------------------------------
// {"title": [...], "place": [...], "remote": true, "countries": ["DE", "Germany"], "text": [...], "perCompany": 3}. Title words are
// required. See `jobMatches` for the place rule.
export function parseWords(raw) {
  const list = (k) => {
    const v = raw[k];
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`words.${k} must be a list of words`);
    return [...new Set(v.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('the words file is one JSON object: {"title": [...], "place": [...], "remote": true}');
  const w = { title: list('title'), place: list('place'), countries: list('countries'), text: list('text'), remote: raw.remote === true };
  if (!w.title.length) throw new Error('the words file needs at least one title word (words.title)');
  if (raw.perCompany !== undefined) {
    if (!Number.isInteger(raw.perCompany) || raw.perCompany < 1) throw new Error('words.perCompany must be a whole number of 1 or more');
    w.perCompany = raw.perCompany;
  }
  return w;
}
// A 2-letter or 3-letter code is compared whole. A name is compared as whole words ("united states" is in "United States of America").
const wordsOnly = (t) => ` ${String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
// The country rule of a box with `countries`, for a remote job. The job is in the box when its country field (or the `country_iso` of the
// index row with the same link) matches a country word of the person, OR its full place text holds one. It is out only when neither
// matches and the field or the text names a different place. A job with no field and a text that names no place stays.
// A country word has its forms (graph.json rows.countryAliases, in each direction: USA for US, UK for GB). A name, a region word and a
// code of three letters match as whole words in any case. A code of two letters matches in the text only in capital letters ("IN" is
// not the word "in"), and by its position (below).
const countryOf = (job, indexCountry) => String(job.country || indexCountry || '').trim().toLowerCase();
const formsOf = (countries) => {
  const al = graph().rows.countryAliases;
  const out = new Set();
  for (const c of countries) {
    out.add(c);
    for (const a of al[c] || []) out.add(a);
    for (const [k, v] of Object.entries(al)) if (v.includes(c)) out.add(k);
  }
  return [...out];
};
export function countryOk(job, w, indexCountry = '', text = job.rawLocation ?? [job.city, job.region].filter(Boolean).join(', ')) {
  if (!w.countries.length) return true;
  const forms = formsOf(w.countries);
  const field = countryOf(job, indexCountry);
  if (field && forms.some((f) => (f.length <= 3 ? field === f : wordsOnly(field).includes(wordsOnly(f))))) return true;
  const hay = wordsOnly(text);
  // a name or a region word matches as a whole word in any case; a form of three letters (USA, CAN) only in capital letters
  const capital = (f) => new RegExp(`(^|[^A-Za-z0-9])${f.toUpperCase()}(?![A-Za-z0-9])`).test(String(text));
  if (forms.filter((f) => f.length > 3).some((f) => hay.includes(wordsOnly(f)))) return true;
  if (forms.filter((f) => f.length === 3).some(capital)) return true;
  const own = w.countries.filter((c) => c.length === 2);
  if (codeInText(own, text)) return true; // the person's own code: by its position
  // a two-letter form that is not the person's own word (GB for UK) matches in capital letters, anywhere
  if (forms.filter((f) => f.length === 2 && !own.includes(f)).some(capital)) return true;
  if (field) return false;
  return hay.split(' ').every((x) => !x || noPlace().has(x));
}
const noPlace = () => new Set(graph().rows.noPlaceWords);
// A two-letter code in the place text. The text is cut at " - ", at brackets and at the list marks `|` `;` `•` into pieces, and a piece
// at `,` into parts. In a piece of the form "A, CC" (exactly two parts, A not made of no-place words) CC is a state or a region
// ("San Francisco, CA", also in a list of places), so it is not a match. In a piece of the form "A, B, CC" (A such a name, not a code,
// and CC a code) CC is the country and B is a state or a region ("San Francisco, CA, US" is not Canada). In each other position
// (alone, "Remote, CC", "CC - Remote", the last part of "A, B, CC") the code is a match, when the text has it in capital letters.
function codeInText(codes, text) {
  if (!codes.length) return false;
  for (const piece of String(text).split(/\s+-\s+|[()[\]|;•]/)) {
    const parts = piece.split(',').map((x) => x.trim()).filter(Boolean);
    const named = parts.length > 1 && !wordsOnly(parts[0]).split(' ').every((x) => !x || noPlace().has(x));
    const stateForm = named && parts.length === 2;
    const regionForm = named && parts.length > 2 && !/^[A-Z]{2,3}$/.test(parts[0]) && /^[A-Z]{2}$/.test(parts.at(-1));
    for (const [i, part] of parts.entries()) {
      if ((stateForm && i === 1) || (regionForm && i > 0 && i < parts.length - 1)) continue;
      if (codes.some((c) => new RegExp(`(^|[^A-Za-z0-9])${c.toUpperCase()}(?![A-Za-z0-9])`).test(part))) return true;
    }
  }
  return false;
}
// The place words read the whole place text of the board (`rawLocation`), as the index check reads `row.location`. A job stored before
// it was kept has only its city and region.
const placeHay = (job) => `${job.rawLocation ?? `${job.city || ''} ${job.region || ''}`} ${job.country || ''}`.toLowerCase();

// A title word is in a title when it is in it with hyphens and spaces left out on both sides: "backend" is in "Back-End Engineer" and
// in "Back End Engineer", and "back end" is in "Backend Engineer".
const squash = (t) => String(t || '').toLowerCase().replace(/[\s-]+/g, '');
const titleHas = (title, words) => { const t = squash(title); return words.some((x) => t.includes(squash(x))); };
// A normalized board job against the box. The text filter reads the whole posting text when the read gave it (`fullText`, dropped
// after the filter), else the text that the state keeps. Place rule: with place words, a job needs a place word or it is remote and
// remote is allowed. With no place words and remote on, only remote jobs stay (and `countries` applies). With neither, any place.
export function jobMatches(job, w, indexCountry = '') {
  if (!titleHas(job.title, w.title)) return false;
  if (w.text.length) {
    const d = String(job.fullText ?? job.desc ?? '').toLowerCase();
    if (!w.text.some((t) => d.includes(t))) return false;
  }
  if (!w.place.length) return w.remote ? job.remote === true && countryOk(job, w, indexCountry) : true;
  if (w.place.some((p) => placeHay(job).includes(p))) return true;
  return w.remote && job.remote === true && countryOk(job, w, indexCountry);
}
// A row of the daily file against the box: loose on purpose, since the live read decides. The same place rule.
export function rowMatches(row, w) {
  if (row.stale || !titleHas(row.title, w.title)) return false;
  const isRemote = row.remote === true || /remote/i.test(row.location);
  const inCountry = () => countryOk({ country: row.country }, w, '', row.location);
  if (!w.place.length) return w.remote ? isRemote && inCountry() : true;
  const hay = `${row.location} ${row.country}`.toLowerCase();
  if (w.place.some((p) => hay.includes(p))) return true;
  return w.remote && isRemote && inCountry();
}

// ---- recruiter boards ----------------------------------------------------------------------------------------------------------
export const isRecruiter = (token, company) => graph().recruiterBoards.some((r) => String(token || '').toLowerCase().includes(r) || String(company || '').toLowerCase().includes(r));
const RECRUITER_WARNING = 'recruiter board: the company shown may not be the employer, and its remote mark may be wrong';
// A vendor's demo board answers the public API like a real board (in a test, 6 of the 7 jobs that the web searches added were demo
// jobs), and so does a board of paid studies, which are no jobs. A board on graph.json demoBoards or nonJobBoards, a token that starts
// with "leverdemo" and a title that starts with "DEMO JOB" are never stored.
export const isFakeBoard = (token) => { const t = String(token || '').toLowerCase(); return t.startsWith('leverdemo') || graph().demoBoards.includes(t) || graph().nonJobBoards.includes(t); };
export const isFakeJob = (j) => isFakeBoard(String(j.board || '').split(':')[1]) || /^demo job\b/i.test(String(j.title || '').trim());

// ---- the board lists (CSV) and the daily job file, each fetched at most one time a day, the last good copy kept ----------------
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  const t = String(text).replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

async function fetchList(host, fetch) {
  let res;
  try {
    res = await guardedFetch(`${LISTS_BASE}/${host}.csv`, { headers: { accept: 'text/csv' } }, fetch);
  } catch (e) {
    return { reason: `request failed: ${e.message}` };
  }
  if (!res.ok) return { reason: `http ${res.status}` };
  let rows;
  try {
    rows = parseCsv(await res.text());
  } catch (e) {
    return { reason: `the list could not be read: ${e.message}` };
  }
  const head = (rows[0] || []).map((x) => x.trim().toLowerCase());
  const [iName, iSlug, iUrl] = ['name', 'slug', 'url'].map((k) => head.indexOf(k));
  if (iName < 0 || iSlug < 0) return { reason: 'the columns changed (no name and slug)' };
  // A slug is a token. A few rows (EU Lever boards) hold the board link in the slug column: the token and region come from the link.
  const cell = (r) => {
    const v = (r[iSlug] || '').trim();
    if (/^https?:\/\//i.test(v)) { const p = parseBoardUrl(v); return p && p.token && SLUG.test(p.token) ? [p.token, p.region || 'us'] : null; }
    return SLUG.test(v) ? [v, /\.eu\./.test(r[iUrl] || '') ? 'eu' : 'us'] : null;
  };
  const out = rows.slice(1).map((r) => ({ r, c: cell(r) })).filter((x) => x.c).map(({ r, c }) => [r[iName].trim(), c[0], c[1]]);
  if (!out.length) return { reason: 'the list has no boards' };
  return { rows: out };
}
const listsFile = () => path.join(stateDir(), 'board-lists.json');
const statusFile = () => path.join(stateDir(), 'board-index-status.json');
const indexFile = (host) => path.join(stateDir(), `board-index-${host}.json.gz`);
const readIndexCopy = (host) => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(indexFile(host))).toString('utf8')); } catch { return null; } };
// The copy is written to a temporary file in the same folder and renamed, so a stopped command never leaves half a file.
const writeIndexCopy = (host, v) => {
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const tmp = `${indexFile(host)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(v)), { mode: 0o600 });
  fs.renameSync(tmp, indexFile(host));
};
const copyNote = (at, none) => (at ? `, using the copy from ${String(at).slice(0, 10)}` : none);

// Returns {lists: {host: [[name, slug, region]]}, notes: [...]}. A list that works is fetched at most one time a day. A failed fetch
// is tried again after RETRY_AFTER_MS, and each run that works with an old copy or with none says so.
export async function loadLists({ fetch, now = Date.now() }) {
  const saved = readJson(listsFile(), {});
  const notes = [];
  let dirty = false;
  for (const host of graph().hosts) {
    const e = saved[host];
    if (fresh(e, now)) continue;
    if (retryLater(e, now)) { notes.push(`the ${host} board list (${e.reason})${copyNote(e.at, ', no copy yet')}`); continue; }
    const r = await fetchList(host, fetch);
    if (r.rows) saved[host] = { at: new Date(now).toISOString(), rows: r.rows };
    else {
      saved[host] = { ...(e || { rows: [] }), failedAt: new Date(now).toISOString(), reason: r.reason };
      notes.push(`the ${host} board list (${r.reason})${copyNote(saved[host].at, ', no copy yet')}`);
    }
    dirty = true;
  }
  if (dirty) writeJsonAtomic(listsFile(), saved);
  return { lists: Object.fromEntries(graph().hosts.map((h) => [h, (saved[h] || {}).rows || []])), notes };
}

// Returns {rows: {host: [row]}, notes, bytes}. With no ZSTD in this Node no request is made for the files. A host with no file and
// no copy has no rows, and the note says so.
export async function loadIndexes({ fetch, now = Date.now(), read = readJobIndex, zstd = hasZstd() }) {
  const rows = {};
  const notes = [];
  const failed = [];
  const status = readJson(statusFile(), {});
  let dirty = false;
  let bytes = 0;
  for (const host of INDEX_HOSTS) {
    const copy = readIndexCopy(host);
    if (fresh(copy, now)) { rows[host] = copy.rows; continue; }
    rows[host] = copy ? copy.rows : [];
    const copyAt = copy ? copy.at : null;
    if (!zstd) { failed.push({ host, reason: NO_ZSTD, copy: copyAt }); continue; }
    if (retryLater(status[host], now)) { failed.push({ host, reason: status[host].reason, copy: copyAt }); continue; }
    const r = await read(host, { fetch });
    if (r.ok) {
      bytes += r.bytes;
      rows[host] = r.rows;
      writeIndexCopy(host, { at: new Date(now).toISOString(), rows: r.rows });
      if (status[host]) { delete status[host]; dirty = true; }
    } else {
      status[host] = { failedAt: new Date(now).toISOString(), reason: r.reason };
      dirty = true;
      failed.push({ host, reason: r.reason, copy: copyAt });
    }
  }
  if (dirty) writeJsonAtomic(statusFile(), status);
  // Hosts that failed for the same reason are told once ("the ashby and lever job files (no ZSTD), no copy").
  const groups = new Map();
  for (const f of failed) { const k = `${f.reason}|${f.copy}`; groups.set(k, [...(groups.get(k) || []), f]); }
  for (const g of groups.values()) notes.push(`the ${g.map((x) => x.host).join(' and ')} job file${g.length > 1 ? 's' : ''} (${g[0].reason})${copyNote(g[0].copy, ', no copy')}`);
  return { rows, notes, bytes };
}

// ---- which boards have a match -------------------------------------------------------------------------------------------------
export function selectBoards(indexRows, lists, w) {
  const found = new Map();
  const countries = new Map(); // link -> country_iso of each index row of a selected board, for the live filter
  let matched = 0;
  let unmapped = 0;
  const boardOf = (host, row, byName) => {
    const p = parseBoardUrl(row.url);
    if (p && p.ats === host && p.token && SLUG.test(p.token)) return { ats: host, token: p.token, region: apiRegion(host, p.region) };
    const hit = byName.get(employerName(row.company));
    return hit ? { ats: host, token: hit.slug, region: apiRegion(host, hit.region) } : null;
  };
  for (const host of INDEX_HOSTS) {
    const byName = new Map();
    for (const [name, slug, region] of lists[host] || []) if (!byName.has(employerName(name))) byName.set(employerName(name), { slug, region });
    for (const row of indexRows[host] || []) {
      if (!rowMatches(row, w)) continue;
      matched++;
      const b = boardOf(host, row, byName);
      if (!b) { unmapped++; continue; }
      const id = boardId(b);
      if (!found.has(id)) found.set(id, { ...b, name: row.company || b.token, from: 'data' });
    }
    // the country of every index row of a selected board, not only of the rows that matched: its other jobs are read live too
    for (const row of indexRows[host] || []) {
      if (!row.country) continue;
      const b = boardOf(host, row, byName);
      if (b && found.has(boardId(b))) countries.set(normalizeUrl(row.url), row.country);
    }
  }
  return { boards: found, matched, unmapped, countries };
}

// ---- the sweep -----------------------------------------------------------------------------------------------------------------
export async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}
const placeOf = (j) => [j.city, j.region, j.country].filter(Boolean).join(', ');
export const showLine = (j) => [j.title, j.company, placeOf(j) || 'no place named', j.remote ? 'remote' : 'not remote', j.salary || 'no pay shown', j.key || j.url].join(' | ');
export const DROPPED_KEEP = 50;

// Reads one board and filters it at once, so memory holds only the matching jobs and never the whole list of the board. The whole
// posting text (`fullText`) is used by the text filter and dropped here.
async function readOneBoard(b, { w, eff, overlay, fetch, now, countries = new Map() }) {
  const res = await fetchBoard({ ...b, keepFull: w.text.length > 0 }, fetch);
  if (!res.ok) return { b, ok: false, reason: res.reason, take: [], dropped: [] };
  const ic = (j) => countries.get(normalizeUrl(j.url)) || '';
  const hits = res.jobs.filter((j) => !isFakeJob(j) && jobMatches(j, w, ic(j)));
  // how many jobs the country rule left out (they would match with no countries in the box)
  const countryOut = w.countries.length ? res.jobs.filter((j) => jobMatches(j, { ...w, countries: [] }, ic(j)) && !jobMatches(j, w, ic(j))).length : 0;
  for (const j of res.jobs) delete j.fullText;
  const recruiter = isRecruiter(b.token, b.name);
  const mine = [];
  const dropped = [];
  for (const j of hits) {
    const screen = screenJob(j, eff, overlay, now, { source: 'watched' });
    if (screen.drop.length) { dropped.push({ title: j.title, company: j.company, url: j.url, reasons: screen.drop }); continue; }
    mine.push({ ...j, warnings: [...screen.warnings, ...(recruiter ? [RECRUITER_WARNING] : [])] });
  }
  const perCompany = new Map();
  const take = [];
  for (const j of mine.sort((a, c) => Date.parse(c.posted || 0) - Date.parse(a.posted || 0))) {
    const n = perCompany.get(j.company) || 0;
    if (w.perCompany && n >= w.perCompany) continue;
    perCompany.set(j.company, n + 1);
    take.push(j);
  }
  return { b, ok: true, open: res.jobs.length, matched: hits.length, take, dropped, recruiter, countryOut };
}

// `onBatch(part)` is called after each STORE_BATCH boards with {at, jobs, entries, ...}: the caller stores it, so a stopped command
// keeps what it already read. The return value has the sums, and only the boards that have a match in `counts`.
export async function runBoxSweep({ state, profile, overlay, words, fetch, now = Date.now(), readIndex = readJobIndex, zstd = hasZstd(), onBatch = null, batchSize = STORE_BATCH, limit = sweepLimit(), pastLimit = false, onSelected = null, skipReadSince = null, only = null }) {
  const w = parseWords(words);
  // `only` is a list of boards (the boards of named companies): the sweep reads those boards and no others, with no index read.
  const [{ lists, notes: listNotes }, idx] = only ? [{ lists: {}, notes: [] }, { rows: {}, notes: [], bytes: 0 }] : await Promise.all([loadLists({ fetch, now }), loadIndexes({ fetch, now, read: readIndex, zstd })]);
  const sel = only ? { boards: new Map(), matched: 0, unmapped: 0, countries: new Map() } : selectBoards(idx.rows, lists, w);
  const boards = new Map(sel.boards);
  if (only) for (const b of only) boards.set(boardId(b), { ...b, region: apiRegion(b.ats, b.region) });
  else for (const b of boardsOf(state)) if ((b.from === 'model' || b.from === 'found') && b.token && SLUG.test(b.token)) boards.set(boardId(b), { ...b, region: apiRegion(b.ats, b.region) });
  const eff = effectiveProfile(profile, overlay);
  eff.windowDays = catchUpDays(state, now, profile.windowDays || 14);
  const at = new Date(now).toISOString();
  const all = [...boards.values()].filter((b) => !isFakeBoard(b.token));
  const estimate = sweepEstimate(all.length);
  if (onSelected) onSelected(estimate);
  const notes = [...listNotes, ...idx.notes];
  const line = notes.length ? `Board data is not whole: ${notes.join('; ')}. The sweep went on with what it had, the model's picks and the found boards.` : null;
  if (all.length > limit && !pastLimit) {
    return { at, jobs: [], counts: [], noMatch: 0, unread: [], dropped: [], droppedTotal: 0, words: w, fileRowsMatched: sel.matched, unmappedRows: sel.unmapped, boardsRead: 0, boardsAsked: all.length, bytes: idx.bytes, estimate, stopped: overLimitLine(estimate, limit), line };
  }
  const readKey = wordsKey(w);
  const was = new Map(boardsOf(state).filter((b) => b.lastRead && b.lastWordsKey === readKey).map((b) => [boardId(b), Date.parse(b.lastRead)]));
  const todo = skipReadSince === null ? all : all.filter((b) => !(was.get(boardId(b)) >= skipReadSince));
  const skipped = all.length - todo.length;
  const counts = [];
  const unread = [];
  const dropped = [];
  const kept = [];
  let droppedTotal = 0;
  let countryOut = 0;
  let noMatch = 0;
  let read = 0;
  for (let i = 0; i < todo.length; i += batchSize) {
    const results = await pool(todo.slice(i, i + batchSize), READ_AT_ONCE, (b) => readOneBoard(b, { w, eff, overlay, fetch, now, countries: sel.countries }));
    const part = { at, words: w, jobs: [], entries: [] };
    for (const r of results) {
      part.entries.push({ b: r.b, ok: r.ok });
      if (!r.ok) { unread.push({ board: `${r.b.ats}:${r.b.token}`, from: r.b.from, reason: r.reason }); continue; }
      read++;
      countryOut += r.countryOut || 0;
      droppedTotal += r.dropped.length;
      for (const d of r.dropped) if (dropped.length < DROPPED_KEEP) dropped.push(d);
      part.jobs.push(...r.take);
      if (r.matched) counts.push({ board: `${r.b.ats}:${r.b.token}`, name: r.b.name, from: r.b.from, open: r.open, matched: r.matched, kept: r.take.length, ...(r.recruiter ? { recruiter: true } : {}) });
      else noMatch++;
    }
    kept.push(...part.jobs);
    if (onBatch) await onBatch(part);
  }
  return {
    at, jobs: kept, counts, noMatch, unread, dropped, droppedTotal, words: w,
    fileRowsMatched: sel.matched, unmappedRows: sel.unmapped, boardsRead: read, boardsAsked: all.length, skipped, countryOut, bytes: idx.bytes, estimate, line,
  };
}

// Writes one batch of a box sweep. It stores jobs and notes boards; it never closes or removes a job, and it leaves profile.watch, the
// watched sources and the sweep clock alone.
export function persistBox(state, part) {
  const added = mergeJobs(state, part.jobs.map((j) => ({ ...j, foundBy: part.foundBy || 'sweep', ...(part.foundBy ? { slice: true } : {}) })), part.at);
  const list = boardsOf(state);
  for (const { b, ok } of part.entries) {
    const have = list.find((x) => boardId(x) === boardId(b));
    if (have) { if (ok) { have.lastRead = part.at; have.lastWordsKey = wordsKey(part.words); } } else list.push({ name: b.name, ats: b.ats, token: b.token, region: b.region || 'us', from: b.from, lastRead: ok ? part.at : null, ...(ok ? { lastWordsKey: wordsKey(part.words) } : {}) });
  }
  const prev = state.search.lastBox && state.search.lastBox.at === part.at ? state.search.lastBox : { at: part.at, words: part.words, boardsRead: 0, kept: 0, added: 0 };
  state.search.lastBox = { ...prev, boardsRead: prev.boardsRead + part.entries.filter((e) => e.ok).length, kept: prev.kept + part.jobs.length, added: prev.added + added.length };
  return added;
}

// A board joins the list as `found` when a search, a Hacker News post or a YC page finds a job on it.
export function noteFoundBoards(state, jobs) {
  const list = boardsOf(state);
  for (const j of jobs) {
    const ep = j.employerPosting;
    const [ats, token] = ep && ep.system && ep.token ? [ep.system, ep.token] : String(j.board || '').split(':');
    if (!graph().hosts.includes(ats) || !token || !SLUG.test(token)) continue;
    const link = parseBoardUrl((ep && ep.url) || j.url || '');
    const b = { ats, token, region: apiRegion(ats, link && link.ats === ats ? link.region : 'us') };
    if (!list.some((x) => boardId(x) === boardId(b))) list.push({ name: j.company || token, ...b, from: 'found', lastRead: null });
  }
}

// ---- J boards add, read, list --------------------------------------------------------------------------------------------------
// Each entry is a company name, or {name, board} with a guess: "ats:token" or a careers link. Code tries the guess, then the name step.
export async function addBoards(entries, state, { fetch }) {
  const list = boardsOf(state);
  const added = [];
  const already = [];
  const noBoard = [];
  for (const e of entries) {
    const name = String((e && e.name) || e || '').trim();
    const guess = e && typeof e === 'object' ? String(e.board || '').trim() : '';
    if (!name) continue;
    let pick = null;
    if (guess) {
      const m = /^(greenhouse|lever|ashby):([A-Za-z0-9._-]+)$/.exec(guess);
      const p = m ? { ats: m[1], token: m[2], region: 'us' } : parseBoardUrl(guess);
      if (p && p.token && graph().hosts.includes(p.ats) && SLUG.test(p.token)) {
        const region = apiRegion(p.ats, p.region);
        if ((await fetchBoard({ ats: p.ats, token: p.token, region, name }, fetch)).ok) pick = { ats: p.ats, token: p.token, region };
      }
    }
    if (!pick) {
      const f = await findBoardByName(name, fetch);
      if (f.pick) pick = { ats: f.pick.ats, token: f.pick.token, region: 'us' };
      else { noBoard.push({ name, why: f.reason === 'ambiguous' ? 'more than one board could be theirs' : 'no Greenhouse, Lever or Ashby board answered' }); continue; }
    }
    const row = { name, ats: pick.ats, token: pick.token, region: pick.region };
    if (list.some((x) => boardId(x) === boardId(pick))) { already.push({ name, board: `${pick.ats}:${pick.token}` }); continue; }
    list.push({ ...row, from: 'model', lastRead: null });
    added.push({ ...row, board: `${pick.ats}:${pick.token}` });
  }
  return { added, already, noBoard };
}

// `J boards add` for the CLI and for the engine: tries each entry, stores the boards that answered (from: model), returns the lists.
export async function addAndStore(entries, { fetch, load, update }) {
  const r = await addBoards(entries, load(), { fetch });
  const boards = update((st) => { const keep = boardsOf(st); for (const b of r.added) if (!keep.some((x) => x.ats === b.ats && x.token === b.token && x.region === b.region)) keep.push({ name: b.name, ats: b.ats, token: b.token, region: b.region, from: 'model', lastRead: null }); return keep.length; });
  return { ...r, boards };
}

// One job by its link, live from its board. Returns {job} or {line}. `boards` is the board list: a board that is known there gives its name.
export async function readOne(link, { fetch, boards = [] }) {
  const p = parseBoardUrl(link);
  if (!p || !graph().hosts.includes(p.ats) || !p.token || !SLUG.test(p.token)) return { line: 'That link is not a Greenhouse, Lever or Ashby job link, so there is no board to read it from.' };
  if (!p.jobId) return { line: 'That link names a board but no job. Paste the link of one job.' };
  const region = apiRegion(p.ats, p.region);
  const known = boards.find((b) => b.ats === p.ats && b.token === p.token);
  const res = await fetchBoard({ ats: p.ats, token: p.token, region, name: (known && known.name) || '' }, fetch);
  if (!res.ok) return { line: `The board did not answer (${res.reason}), so the job is not confirmed open.` };
  const job = res.jobs.find((j) => String(j.sourceId) === String(p.jobId));
  return job ? { job } : { line: 'The job is not on its board any more, so it is closed.', closed: true };
}
export function storeOne(state, job, { profile, overlay, now = Date.now() }) {
  const eff = effectiveProfile(profile, overlay);
  const screen = screenJob(job, eff, overlay, now, { source: 'watched' });
  const at = new Date(now).toISOString();
  const recruiter = isRecruiter(job.board.split(':')[1], job.company);
  if (isFakeJob(job)) return { added: 0, dropped: ['demo_board'] };
  if (screen.drop.length) return { added: 0, dropped: screen.drop };
  const added = mergeJobs(state, [{ ...job, slice: false, warnings: [...screen.warnings, ...(recruiter ? [RECRUITER_WARNING] : [])] }], at);
  return { added: added.length, dropped: [] };
}
