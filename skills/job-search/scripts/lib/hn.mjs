import { postSeen } from './ingest.mjs';
import { guardedFetch } from './net.mjs';
import { HN_API_HOST } from './platforms.mjs';
import { updateState } from './store.mjs';
import { INTERVAL_MS, frequencyOf } from './schedule.mjs';

// Hacker News through its official APIs only, never news.ycombinator.com (the YC Terms of Use ban automated access to the site):
//  - the hiring thread's top-level comments that match the caller's words, through the HN Search API by Algolia, new comments only;
//  - job stories through the Firebase API, new ids only, saved as the read goes.
const FIREBASE = `https://${HN_API_HOST}/v0`;
const ALGOLIA = 'https://hn.algolia.com/api/v1';
export const SAVE_EVERY = 20;
export const DEFAULT_BUDGET_MS = 90_000; // for the job-story reads only, under Claude Code's 2-minute Bash default

async function getJson(url, fetchImpl) {
  const res = await guardedFetch(url, {}, fetchImpl);
  if (!res.ok) throw new Error(`hn ${url.split('?')[0]}: http ${res.status}`);
  return res.json();
}

const text = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&#x2F;/g, '/').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim();

// The newest "Ask HN: Who is hiring?" story of the whoishiring account.
export async function latestHiringThread(fetchImpl) {
  const r = await getJson(`${ALGOLIA}/search_by_date?tags=story,author_whoishiring&query=%22who%20is%20hiring%22&hitsPerPage=1`, fetchImpl);
  const hit = (r.hits || [])[0];
  return hit && /who is hiring/i.test(hit.title || '') ? { id: String(hit.objectID), title: hit.title, createdAt: hit.created_at_i } : null;
}

// The newest "Ask HN: Freelancer? Seeking freelancer?" story of the whoishiring account (optional freelance track). The query matches the
// "Who is hiring?" stories too, so the newest hit whose own title passes the check is taken, never the first hit.
export async function latestFreelancerThread(fetchImpl) {
  const r = await getJson(`${ALGOLIA}/search_by_date?tags=story,author_whoishiring&query=%22seeking%20freelancer%22&hitsPerPage=20`, fetchImpl);
  const hit = (r.hits || []).find((h) => /seeking freelancer/i.test(h.title || ''));
  return hit ? { id: String(hit.objectID), title: hit.title, createdAt: hit.created_at_i } : null;
}
// A freelancer thread is read only when it is from the last 45 days: an older one is no thread of this month.
export const FREELANCER_THREAD_MAX_DAYS = 45;

// Skip freelancer self-promotion ("SEEKING WORK") unless the comment also seeks a freelancer.
export const isFreelancerClientPost = (body) => !(/\bseeking work\b/i.test(body) && !/\bseeking freelancer\b/i.test(body));

// The words the thread is searched by: the caller's (the model writes them from the person's note and role), else the person's own
// role and role-word variants. A search word is one to four plain words; Algolia matches a comment that holds all of them.
export const MAX_WORDS = 10;
export function cleanWords(list) {
  const out = [];
  for (const w of (Array.isArray(list) ? list : []).flatMap((x) => String(x ?? '').split(','))) {
    const t = w.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, MAX_WORDS);
}
// Words a caller gave stay for the watcher's later reads until the caller gives others, or until the person's role or role words change
// (then they are stale). Without any, the person's own role, role words and variants.
export const roleKeyOf = (profile) => { const s = (profile && profile.search) || {}; return JSON.stringify([s.role || '', s.roleWords || [], s.variants || []]); };
export function wordsOf(state, profile, given) {
  const own = cleanWords(given);
  if (own.length) return { words: own, from: 'caller' };
  const prev = (state && state.hn) || {};
  if (prev.wordsFrom === 'caller' && Array.isArray(prev.words) && prev.words.length && prev.roleKey === roleKeyOf(profile)) return { words: prev.words, from: 'caller' };
  const s = (profile && profile.search) || {};
  return { words: cleanWords([s.role, ...(Array.isArray(s.roleWords) ? s.roleWords : []), ...(Array.isArray(s.variants) ? s.variants : [])]), from: 'role' };
}
const wordsKey = (words) => [...words].map((w) => w.toLowerCase()).sort().join('|');

// Thread comments by word: one Algolia search for each word in the month's thread, newer than the last read, top-level comments only,
// deduped. Only a comment that matches a word is kept, so the thread is never read whole and review reads only matches. Nothing is
// fetched per comment. Whether the role and the place fit is still the check's call.
async function readThreadBy({ fetch, words, lastRead, threadSeen, threadOf, kind, keep = () => true }) {
  const thread = await threadOf(fetch);
  if (!thread || !words.length) return { thread: thread ? thread.id : null, title: thread ? thread.title : null, createdAt: thread ? thread.createdAt : null, kept: [], lastRead };
  const since = threadSeen === thread.id ? lastRead : 0; // a new thread starts from the beginning
  const filter = since > 0 ? `&numericFilters=${encodeURIComponent(`created_at_i>${since}`)}` : '';
  const byId = new Map();
  for (const word of words) {
    const r = await getJson(`${ALGOLIA}/search?tags=comment,story_${thread.id}&query=${encodeURIComponent(word)}&hitsPerPage=1000${filter}`, fetch);
    for (const h of r.hits || []) if (String(h.parent_id) === thread.id && !byId.has(h.objectID)) byId.set(h.objectID, h);
  }
  let newest = since;
  const kept = [];
  for (const h of byId.values()) {
    newest = Math.max(newest, h.created_at_i || 0);
    const body = text(h.comment_text);
    if (!body || !keep(body)) continue;
    kept.push({ url: `hn:${h.objectID}`, author: h.author || '', postedAt: h.created_at_i ? new Date(h.created_at_i * 1000).toISOString() : null, text: body.slice(0, 1000), ...(body.length > 1000 ? { body: body.slice(0, 6000) } : {}), status: 'new', source: 'hn', kind, foundBy: 'hn' });
  }
  return { thread: thread.id, title: thread.title, createdAt: thread.createdAt, kept, lastRead: Math.max(newest, since) };
}
export const readThread = ({ fetch, words = [], lastRead = 0, threadSeen = null }) => readThreadBy({ fetch, words, lastRead, threadSeen, threadOf: latestHiringThread, kind: 'comment' });

// Freelancer thread comments by word, skipping self-promotion ("SEEKING WORK") comments.
export async function readFreelancerThread({ fetch, words = [], lastRead = 0, threadSeen = null, now = Date.now() }) {
  const newest = await latestFreelancerThread(fetch);
  const fresh = newest && now - newest.createdAt * 1000 <= FREELANCER_THREAD_MAX_DAYS * 86400000;
  const r = await readThreadBy({ fetch, words, lastRead, threadSeen, threadOf: async () => (fresh ? newest : null), kind: 'freelancer', keep: isFreelancerClientPost });
  // what the facts say: the thread that was read, or that none of the last 45 days exists
  const info = fresh ? { title: newest.title, date: new Date(newest.createdAt * 1000).toISOString().slice(0, 10) } : { line: newest ? `no Freelancer thread of the last ${FREELANCER_THREAD_MAX_DAYS} days exists (the newest is "${newest.title}", ${new Date(newest.createdAt * 1000).toISOString().slice(0, 10)})` : 'no Freelancer thread was found' };
  return { ...r, info };
}

// Job stories: new ids only, one request at a time, saved every 20 items and at the time budget.
export async function readJobStories({ fetch, seen = [], profile, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), gapMs = 1000, budgetMs = DEFAULT_BUDGET_MS, clock = Date.now, save = null }) {
  const started = clock();
  const seenSet = new Set(seen);
  const ids = (await getJson(`${FIREBASE}/jobstories.json`, fetch)).filter((id) => !seenSet.has(id));
  const fresh = [];
  const kept = [];
  let pendingIds = [];
  let pendingKept = [];
  let done = 0;
  const flush = async () => {
    if (save && pendingIds.length) await save({ newIds: pendingIds, kept: pendingKept });
    pendingIds = [];
    pendingKept = [];
  };
  for (const id of ids) {
    if (clock() - started >= budgetMs) break;
    if (done > 0) await sleep(gapMs);
    const it = await getJson(`${FIREBASE}/item/${id}.json`, fetch);
    done++;
    fresh.push(id);
    pendingIds.push(id);
    if (it && !it.deleted && !it.dead) {
      const body = text(`${it.title || ''} ${it.text || ''}`);
      if (body) {
        const post = { url: `hn:${id}`, author: it.by || '', postedAt: it.time ? new Date(it.time * 1000).toISOString() : null, text: body.slice(0, 1000), ...(body.length > 1000 ? { body: body.slice(0, 6000) } : {}), status: 'new', source: 'hn', kind: 'job', foundBy: 'hn' };
        kept.push(post);
        pendingKept.push(post);
      }
    }
    if (pendingIds.length >= SAVE_EVERY) await flush();
  }
  await flush();
  return { newIds: fresh, kept, remaining: ids.length - done };
}

// Merges one saved chunk into state. Posts are stored once. lastAt is set only by the final chunk of a finished run.
export function persistHn(chunk, now = Date.now()) {
  return updateState((state) => {
    const known = new Set((state.posts || []).map((p) => p.url));
    const add = (chunk.kept || []).filter((p) => !known.has(p.url) && !postSeen(state, p));
    state.posts = [...(state.posts || []), ...add];
    const prev = state.hn || {};
    const remaining = chunk.remaining !== undefined ? chunk.remaining : prev.remaining || 0;
    state.hn = {
      seen: [...new Set([...(prev.seen || []), ...(chunk.newIds || [])])], // job story ids only
      thread: chunk.thread !== undefined ? chunk.thread : prev.thread || null,
      lastRead: chunk.lastRead !== undefined ? chunk.lastRead : prev.lastRead || 0, // seconds, the thread's cursor
      ...(chunk.words !== undefined || prev.words !== undefined ? { words: chunk.words !== undefined ? chunk.words : prev.words, wordsFrom: chunk.words !== undefined ? chunk.wordsFrom : prev.wordsFrom, roleKey: chunk.words !== undefined ? chunk.roleKey : prev.roleKey } : {}), // the words the cursor was read with
      ...(chunk.freelancerThread !== undefined || prev.freelancerThread !== undefined ? { freelancerThread: chunk.freelancerThread !== undefined ? chunk.freelancerThread : prev.freelancerThread || null } : {}),
      ...(chunk.freelancerInfo !== undefined ? { freelancerInfo: chunk.freelancerInfo } : prev.freelancerInfo ? { freelancerInfo: prev.freelancerInfo } : {}),
      ...(chunk.freelancerLastRead !== undefined || prev.freelancerLastRead !== undefined ? { freelancerLastRead: chunk.freelancerLastRead !== undefined ? chunk.freelancerLastRead : prev.freelancerLastRead || 0 } : {}),
      remaining,
      lastAt: chunk.complete ? new Date(now).toISOString() : prev.lastAt || null,
    };
    return { fetched: (chunk.newIds || []).length, kept: add.length, remaining };
  });
}

// One run: the thread by word through Algolia (a few requests), optional freelancer thread, then job stories (time-boxed). The words
// come from the caller; with none, from the person's role. When the words change, the thread is read again from its start, so a new
// word finds the older comments too (a comment already stored is never stored twice).
export async function runHn({ fetch, profile, state, budgetMs, sleep, clock, now = Date.now(), gapMs, words: given }) {
  const prev = state.hn || {};
  const fl = profile.freelance || 'off';
  const { words, from } = wordsOf(state, profile, given);
  const same = prev.words !== undefined && wordsKey(prev.words) === wordsKey(words);
  const t = await readThread({ fetch, words, lastRead: same ? prev.lastRead || 0 : 0, threadSeen: prev.thread || null });
  // Every matching hiring comment goes to review, in the freelance-only mode too: whether a post is contract work is the review's call.
  const threadKept = t.kept;
  let fetched = 0;
  let kept = threadKept.length;
  let freelancerThread = prev.freelancerThread || null;
  persistHn({ thread: t.thread, lastRead: t.lastRead, words, wordsFrom: from, roleKey: roleKeyOf(profile), kept: threadKept, newIds: [], remaining: prev.remaining || 0 }, now);
  if (fl === 'also' || fl === 'only') {
    const ft = await readFreelancerThread({ fetch, words, lastRead: same ? prev.freelancerLastRead || 0 : 0, threadSeen: prev.freelancerThread || null, now });
    freelancerThread = ft.thread;
    kept += ft.kept.length;
    persistHn({ freelancerThread: ft.thread, freelancerInfo: ft.info, freelancerLastRead: ft.lastRead, kept: ft.kept, newIds: [], remaining: prev.remaining || 0 }, now);
  }
  if (fl === 'only') {
    persistHn({ newIds: [], kept: [], remaining: 0, complete: true }, now);
    return { thread: t.thread, words, freelancerThread, fetched, kept, remaining: 0, done: true };
  }
  const r = await readJobStories({ fetch, seen: prev.seen || [], profile, budgetMs, sleep, clock, gapMs, save: (chunk) => { const x = persistHn(chunk, now); fetched += x.fetched; kept += x.kept; } });
  persistHn({ newIds: [], kept: [], remaining: r.remaining, complete: r.remaining === 0 }, now);
  return { thread: t.thread, words, ...(fl === 'also' ? { freelancerThread } : {}), fetched, kept, remaining: r.remaining, done: r.remaining === 0 };
}

export const hnDue = (state, profile, now) => Boolean(profile.search && profile.search.role && profile.hn !== false && (!state.hn || !state.hn.lastAt || (state.hn.remaining || 0) > 0 || now - Date.parse(state.hn.lastAt) >= INTERVAL_MS[frequencyOf(profile)] - 4 * 3600000));
