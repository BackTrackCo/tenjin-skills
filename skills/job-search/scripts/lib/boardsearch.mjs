import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { graph } from './graph.mjs';
import { fetchBoard, parseBoardUrl } from './boards.mjs';
import { employerName } from './employer.mjs';
import { mergeJobs } from './dedupe.mjs';
import { effectiveProfile } from './overlay.mjs';
import { guardedFetch } from './net.mjs';
import { INDEX_HOSTS, readJobIndex } from './jobindex.mjs';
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
export const boardId = (b) => `${b.ats}:${b.region || 'us'}:${b.token}`;
export const boardsOf = (state) => (((state.search ||= {}).boards) ||= []);
const dayFresh = (e, now) => Boolean(e && e.tried && now - Date.parse(e.tried) < DAY);

// ---- the search box ----------------------------------------------------------------------------------------------------------
// {"title": [...], "place": [...], "remote": true, "countries": ["DE", "Germany"], "text": [...], "perCompany": 3}. Title words are
// required. A job needs a title word and a place word, or it is remote and remote is allowed. No place words means any place.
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
const countryOk = (job, w) => {
  const jc = String(job.country || '').trim().toLowerCase();
  if (!w.countries.length || !jc) return true;
  return w.countries.some((c) => (c.length <= 3 ? jc === c : jc.includes(c) || c.includes(jc)));
};
const placeHay = (job) => `${job.city || ''} ${job.region || ''} ${job.country || ''}`.toLowerCase();

// A normalized board job against the box. The text filter reads the text that the state keeps (the start and the end of the posting).
export function jobMatches(job, w) {
  const title = String(job.title || '').toLowerCase();
  if (!w.title.some((t) => title.includes(t))) return false;
  if (w.text.length) {
    const d = String(job.desc || '').toLowerCase();
    if (!w.text.some((t) => d.includes(t))) return false;
  }
  if (!w.place.length) return true;
  if (w.place.some((p) => placeHay(job).includes(p))) return true;
  return w.remote && job.remote === true && countryOk(job, w);
}
// A row of the daily file against the box: loose on purpose, since the live read decides.
export function rowMatches(row, w) {
  if (row.stale || !w.title.some((t) => row.title.toLowerCase().includes(t))) return false;
  if (!w.place.length) return true;
  const hay = `${row.location} ${row.country}`.toLowerCase();
  if (w.place.some((p) => hay.includes(p))) return true;
  return w.remote && (row.remote === true || /remote/i.test(row.location));
}

// ---- recruiter boards ----------------------------------------------------------------------------------------------------------
export const isRecruiter = (token, company) => graph().recruiterBoards.some((r) => String(token || '').toLowerCase().includes(r) || String(company || '').toLowerCase().includes(r));
const RECRUITER_WARNING = 'recruiter board: the company shown may not be the employer, and its remote mark may be wrong';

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
  const rows = parseCsv(await res.text());
  const head = (rows[0] || []).map((x) => x.trim().toLowerCase());
  const [iName, iSlug, iUrl] = ['name', 'slug', 'url'].map((k) => head.indexOf(k));
  if (iName < 0 || iSlug < 0) return { reason: 'the columns changed (no name and slug)' };
  const out = rows.slice(1).filter((r) => SLUG.test(r[iSlug] || '')).map((r) => [r[iName].trim(), r[iSlug], /\.eu\./.test(r[iUrl] || '') ? 'eu' : 'us']);
  if (!out.length) return { reason: 'the list has no boards' };
  return { rows: out };
}
const listsFile = () => path.join(stateDir(), 'board-lists.json');
const indexFile = (host) => path.join(stateDir(), `board-index-${host}.json.gz`);
const readIndexCopy = (host) => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(indexFile(host))).toString('utf8')); } catch { return null; } };
const writeIndexCopy = (host, v) => { fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 }); fs.writeFileSync(indexFile(host), zlib.gzipSync(JSON.stringify(v)), { mode: 0o600 }); };

// Returns {lists: {host: [[name, slug, region]]}, notes: [...]}.
export async function loadLists({ fetch, now = Date.now() }) {
  const saved = readJson(listsFile(), {});
  const notes = [];
  let dirty = false;
  for (const host of graph().hosts) {
    if (dayFresh(saved[host], now)) continue;
    const r = await fetchList(host, fetch);
    if (r.rows) saved[host] = { at: new Date(now).toISOString(), tried: new Date(now).toISOString(), rows: r.rows };
    else {
      saved[host] = { ...(saved[host] || { rows: [] }), tried: new Date(now).toISOString() };
      notes.push(`the ${host} board list (${r.reason})${saved[host].at ? `, using the copy from ${saved[host].at.slice(0, 10)}` : ', no copy yet'}`);
    }
    dirty = true;
  }
  if (dirty) writeJsonAtomic(listsFile(), saved);
  return { lists: Object.fromEntries(graph().hosts.map((h) => [h, (saved[h] || {}).rows || []])), notes };
}

// Returns {rows: {host: [row]}, notes, bytes}. A host with no file and no copy has no rows, and the note says so.
export async function loadIndexes({ fetch, now = Date.now(), read = readJobIndex }) {
  const rows = {};
  const notes = [];
  const failed = [];
  let bytes = 0;
  for (const host of INDEX_HOSTS) {
    const copy = readIndexCopy(host);
    if (dayFresh(copy, now)) { rows[host] = copy.rows; continue; }
    const r = await read(host, { fetch });
    if (r.ok) {
      bytes += r.bytes;
      const at = new Date(now).toISOString();
      rows[host] = r.rows;
      writeIndexCopy(host, { at, tried: at, rows: r.rows });
    } else {
      rows[host] = copy ? copy.rows : [];
      if (copy) writeIndexCopy(host, { ...copy, tried: new Date(now).toISOString() });
      failed.push({ host, reason: r.reason, copy: copy ? copy.at.slice(0, 10) : null });
    }
  }
  // Hosts that failed for the same reason are told once ("the ashby and lever job files (no ZSTD), no copy").
  const groups = new Map();
  for (const f of failed) { const k = `${f.reason}|${f.copy}`; groups.set(k, [...(groups.get(k) || []), f]); }
  for (const g of groups.values()) notes.push(`the ${g.map((x) => x.host).join(' and ')} job file${g.length > 1 ? 's' : ''} (${g[0].reason})${g[0].copy ? `, using the copy from ${g[0].copy}` : ', no copy'}`);
  return { rows, notes, bytes };
}

// ---- which boards have a match -------------------------------------------------------------------------------------------------
export function selectBoards(indexRows, lists, w) {
  const found = new Map();
  let matched = 0;
  let unmapped = 0;
  for (const host of INDEX_HOSTS) {
    const byName = new Map();
    for (const [name, slug, region] of lists[host] || []) if (!byName.has(employerName(name))) byName.set(employerName(name), { slug, region });
    for (const row of indexRows[host] || []) {
      if (!rowMatches(row, w)) continue;
      matched++;
      const p = parseBoardUrl(row.url);
      // region is always 'us': the EU board API host does not resolve, and the US API answers for EU boards too (checked 2026-12-01)
      let b = p && p.ats === host && p.token && SLUG.test(p.token) ? { ats: host, token: p.token, region: 'us' } : null;
      if (!b) {
        const hit = byName.get(employerName(row.company));
        b = hit ? { ats: host, token: hit.slug, region: 'us' } : null;
      }
      if (!b) { unmapped++; continue; }
      const id = boardId(b);
      if (!found.has(id)) found.set(id, { ...b, name: row.company || b.token, from: 'data' });
    }
  }
  return { boards: found, matched, unmapped };
}

// ---- the sweep -----------------------------------------------------------------------------------------------------------------
async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}
const placeOf = (j) => [j.city, j.region, j.country].filter(Boolean).join(', ');
export const showLine = (j) => [j.title, j.company, placeOf(j) || 'no place named', j.remote ? 'remote' : 'not remote', j.salary || 'no pay shown', j.key || j.url].join(' | ');

export async function runBoxSweep({ state, profile, overlay, words, fetch, now = Date.now(), readIndex = readJobIndex }) {
  const w = parseWords(words);
  const [{ lists, notes: listNotes }, idx] = await Promise.all([loadLists({ fetch, now }), loadIndexes({ fetch, now, read: readIndex })]);
  const sel = selectBoards(idx.rows, lists, w);
  const boards = new Map(sel.boards);
  for (const b of boardsOf(state)) if ((b.from === 'model' || b.from === 'found') && b.token && SLUG.test(b.token)) boards.set(boardId(b), { ...b, region: b.region || 'us' });
  const eff = effectiveProfile(profile, overlay);
  eff.windowDays = catchUpDays(state, now, profile.windowDays || 14);
  const at = new Date(now).toISOString();
  const read = await pool([...boards.values()], READ_AT_ONCE, async (b) => ({ b, res: await fetchBoard(b, fetch) }));
  const counts = [];
  const unread = [];
  const dropped = [];
  const kept = [];
  for (const { b, res } of read) {
    const id = `${b.ats}:${b.token}`;
    if (!res.ok) { unread.push({ board: id, from: b.from, reason: res.reason }); continue; }
    const hits = res.jobs.filter((j) => jobMatches(j, w));
    const recruiter = isRecruiter(b.token, b.name);
    const mine = [];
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
    kept.push(...take);
    counts.push({ board: id, name: b.name, from: b.from, open: res.jobs.length, matched: hits.length, kept: take.length, ...(recruiter ? { recruiter: true } : {}) });
  }
  const notes = [...listNotes, ...idx.notes];
  return {
    at, jobs: kept, counts, unread, dropped, words: w,
    fileRowsMatched: sel.matched, unmappedRows: sel.unmapped, boardsRead: read.length - unread.length, boardsAsked: read.length, bytes: idx.bytes,
    line: notes.length ? `Board data is not whole: ${notes.join('; ')}. The sweep went on with what it had, the model's picks and the found boards.` : null,
    entries: read.map(({ b, res }) => ({ b, ok: res.ok })),
  };
}

// Writes a box sweep. It stores jobs and notes boards; it never closes or removes a job, and it leaves profile.watch, the watched
// sources and the sweep clock alone.
export function persistBox(state, payload) {
  const added = mergeJobs(state, payload.jobs, payload.at);
  const list = boardsOf(state);
  for (const { b, ok } of payload.entries) {
    const have = list.find((x) => boardId(x) === boardId(b));
    if (have) { if (ok) have.lastRead = payload.at; } else list.push({ name: b.name, ats: b.ats, token: b.token, region: b.region || 'us', from: b.from, lastRead: ok ? payload.at : null });
  }
  state.search.lastBox = { at: payload.at, words: payload.words, boardsRead: payload.boardsRead, kept: payload.jobs.length, added: added.length };
  return added;
}

// A board joins the list as `found` when a search, a Hacker News post or a YC page finds a job on it.
export function noteFoundBoards(state, jobs) {
  const list = boardsOf(state);
  for (const j of jobs) {
    const ep = j.employerPosting;
    const [ats, token] = ep && ep.system && ep.token ? [ep.system, ep.token] : String(j.board || '').split(':');
    if (!graph().hosts.includes(ats) || !token || !SLUG.test(token)) continue;
    const b = { ats, token, region: 'us' };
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
      if (p && p.token && graph().hosts.includes(p.ats) && SLUG.test(p.token) && (await fetchBoard({ ats: p.ats, token: p.token, region: p.region || 'us', name }, fetch)).ok) pick = { ats: p.ats, token: p.token, region: p.region || 'us' };
    }
    if (!pick) {
      const f = await findBoardByName(name, fetch);
      if (f.pick) pick = { ats: f.pick.ats, token: f.pick.token, region: 'us' };
      else { noBoard.push({ name, why: f.reason === 'ambiguous' ? 'more than one board could be theirs' : 'no Greenhouse, Lever or Ashby board answered' }); continue; }
    }
    if (list.some((x) => boardId(x) === boardId(pick))) { already.push({ name, board: `${pick.ats}:${pick.token}` }); continue; }
    list.push({ name, ...pick, from: 'model', lastRead: null });
    added.push({ name, board: `${pick.ats}:${pick.token}` });
  }
  return { added, already, noBoard };
}

// One job by its link, live from its board. Returns {job} or {line}.
export async function readOne(link, { fetch }) {
  const p = parseBoardUrl(link);
  if (!p || !graph().hosts.includes(p.ats) || !p.token || !SLUG.test(p.token)) return { line: 'That link is not a Greenhouse, Lever or Ashby job link, so there is no board to read it from.' };
  if (!p.jobId) return { line: 'That link names a board but no job. Paste the link of one job.' };
  const res = await fetchBoard({ ats: p.ats, token: p.token, region: p.region || 'us', name: '' }, fetch);
  if (!res.ok) return { line: `The board did not answer (${res.reason}), so the job is not confirmed open.` };
  const job = res.jobs.find((j) => String(j.sourceId) === String(p.jobId));
  return job ? { job } : { line: 'The job is not on its board any more, so it is closed.', closed: true };
}
export function storeOne(state, job, { profile, overlay, now = Date.now() }) {
  const eff = effectiveProfile(profile, overlay);
  const screen = screenJob(job, eff, overlay, now, { source: 'watched' });
  const at = new Date(now).toISOString();
  const recruiter = isRecruiter(job.board.split(':')[1], job.company);
  if (screen.drop.length) return { added: 0, dropped: screen.drop };
  const added = mergeJobs(state, [{ ...job, warnings: [...screen.warnings, ...(recruiter ? [RECRUITER_WARNING] : [])] }], at);
  return { added: added.length, dropped: [] };
}
