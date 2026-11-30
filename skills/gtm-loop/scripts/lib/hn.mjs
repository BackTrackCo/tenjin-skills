import { graph } from './graph.mjs';
import { guardedFetch } from './net.mjs';
import { strip } from './postinfo.mjs';
import { HN_SITE } from './platforms.mjs';
import { addPosts } from './dedupe.mjs';
import { loadState, updateState } from './store.mjs';
import { capOf } from './overlay.mjs';
import { offersOf } from './offers.mjs';
import { checkQuery } from './querycheck.mjs';
import { funnelAdd, recordYield } from './routed.mjs';
import { activeOf, labelOf } from './queryset.mjs';
import { hnQuery, keywords } from './queries.mjs';

// Hacker News comments and stories, free, through the HN Search API only (never news.ycombinator.com, which is only shown to the
// person and opened by them). One keyword search per phrase, newest first, only items newer than the last read.
const ALGOLIA = 'https://hn.algolia.com/api/v1';
export const itemUrl = (id) => `https://${HN_SITE}/item?id=${id}`;
export const hnItemId = (url) => (/item\?id=(\d+)/.exec(String(url || '')) || [])[1] || null;

// Read comments on one Hacker News thread (free, through the official Algolia items API). If the lead itself is a comment
// inside a story, reads its story's thread so sibling commenters and replies are both visible.
export async function readHnThread({ fetch, url, maxDepth = 2 }) {
  const id = hnItemId(url);
  if (!id) return [];
  let root = await getJson(`${ALGOLIA}/items/${id}`, fetch);
  if (root && root.type === 'comment' && root.story_id) {
    try {
      const story = await getJson(`${ALGOLIA}/items/${root.story_id}`, fetch);
      if (story && Array.isArray(story.children)) root = story;
    } catch {}
  }
  const out = [];
  const walk = (nodes, depth) => {
    if (!Array.isArray(nodes) || depth > maxDepth) return;
    for (const c of nodes) {
      if (!c || !c.id) continue;
      const text = strip(c.text || '').slice(0, 1000);
      if (text && c.author && String(c.id) !== String(id)) {
        out.push({
          url: itemUrl(c.id),
          author: c.author,
          postedAt: c.created_at_i ? new Date(c.created_at_i * 1000).toISOString() : (c.created_at || null),
          text,
          links: [],
          source: 'hn',
          score: Number(c.points) || 0,
        });
      }
      if (Array.isArray(c.children) && c.children.length) walk(c.children, depth + 1);
    }
  };
  walk(root && root.children, 1);
  return out;
}

async function getJson(url, fetchImpl) {
  const res = await guardedFetch(url, {}, fetchImpl);
  if (!res.ok) throw new Error(`hn ${url.split('?')[0]}: http ${res.status}`);
  return res.json();
}

const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9']+/g, ' ').trim();
const stem = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const hasKeyword = (words, kw) => {
  const s = stem(kw);
  return words.some((w) => w === kw || stem(w) === s);
};
// Keep Ask HN and Show HN stories, comments under Ask HN / Show HN, and comments matching all
// of the phrase's key words anywhere in the text (not only literally adjacent). Review judges buyer intent.
export function keepHit(h, phrase) {
  const tags = h._tags || [];
  if (tags.includes('story')) return tags.includes('ask_hn') || tags.includes('show_hn') || /^(?:ask|show)\s+hn\b/i.test(String(h.title || ''));
  const title = String(h.story_title || '');
  if (/^(?:ask|show)\s+hn\b/i.test(title)) return true;
  const ks = keywords(phrase, 3);
  if (!ks.length) return false;
  const words = norm(strip(h.comment_text || '')).split(/\s+/).filter(Boolean);
  return ks.every((k) => hasKeyword(words, k));
}

// phrase -> posts. Two searches: Ask HN / Show HN stories, and comments. `sinceTs` is unix seconds.
export async function searchHn({ fetch, phrase, query = null, sinceTs = 0, hits = 50 }) {
  const filter = sinceTs > 0 ? `&numericFilters=${encodeURIComponent(`created_at_i>${Math.floor(sinceTs)}`)}` : '';
  const q = encodeURIComponent(query || hnQuery(phrase));
  const posts = [];
  for (const tag of ['(ask_hn,show_hn)', 'comment']) {
    const r = await getJson(`${ALGOLIA}/search_by_date?query=${q}&tags=${tag}&hitsPerPage=${hits}${filter}`, fetch);
    for (const h of r.hits || []) {
      if (!keepHit({ ...h, _tags: h._tags || (tag === 'comment' ? ['comment'] : ['story', 'ask_hn']) }, query || phrase)) continue;
      const body = strip(h.comment_text || h.story_text || '');
      const text = [strip(h.title || ''), body].filter(Boolean).join('\n');
      if (!text || !h.objectID) continue;
      posts.push({ url: itemUrl(h.objectID), author: h.author || '', postedAt: h.created_at_i ? new Date(h.created_at_i * 1000).toISOString() : null, text: text.slice(0, 1000), links: h.url ? [h.url] : [], source: 'hn' });
    }
  }
  return posts;
}

const WIN_DAYS = { day: 1, week: 7, month: 30, year: 365 };
export const sinceTsOf = (state, now, maxDays = null) => {
  const last = state.hn && state.hn.lastAt ? Date.parse(state.hn.lastAt) : 0;
  const days = maxDays !== null ? maxDays : last ? (graph().sweep.maxDaysBack || 14) : (graph().sweep.firstRoundDays || 90);
  return Math.max(last, now - days * 86400000) / 1000;
};
const querySinceTs = (qWindow, fallbackTs, now) => {
  if (!qWindow) return fallbackTs;
  const w = String(qWindow).toLowerCase();
  if (w === 'all') return 0;
  return w in WIN_DAYS ? (now - WIN_DAYS[w] * 86400000) / 1000 : fallbackTs;
};

// One round: every active HN query (honoring its own window if set), or every phrase up to phrases_per_round.
export async function runHn({ fetch, profile, overlay, now = Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), gapMs = 250 }) {
  const since = sinceTsOf(loadState(), now);
  // Stored queries (written by the model, checked by code) run per offer; without any, one search per phrase.
  const jobs = [];
  const state0 = loadState();
  for (const offer of offersOf(profile)) {
    const set = activeOf(profile, state0).filter((q) => q.offerId === offer.id && q.source === 'hn' && !checkQuery('hn', q.text, offer).length);
    if (set.length) for (const q of set) jobs.push({ offer, label: labelOf(q.id), query: q.text, phrase: q.text, sinceTs: querySinceTs(q.window, since, now) });
    else for (const phrase of offer.phrases.slice(0, capOf(overlay, 'phrases_per_round') || undefined)) jobs.push({ offer, label: phrase, query: null, phrase, sinceTs: since });
  }
  const found = [];
  for (const j of jobs) {
    found.push({ ...j, posts: await searchHn({ fetch, phrase: j.phrase, query: j.query, sinceTs: j.sinceTs }) });
    if (gapMs) await sleep(gapMs);
  }
  return updateState((state) => {
    const out = { added: 0, repeated: 0, dropped: 0, byPhrase: {} };
    for (const { phrase, label, offer, posts } of found) {
      const r = addPosts(state, posts, { profile, overlay, phrase: label, offerId: offer.id, now });
      out.added += r.added.length;
      out.repeated += r.repeated;
      out.dropped += r.dropped.length;
      out.byPhrase[phrase] = r.added.length;
      const y = (state.phraseYield[label] ||= {});
      y.hn = (y.hn || 0) + r.added.length;
      recordYield(state, { query: label, fields: { offerId: offer.id }, kind: 'hn' }, posts.length, r.added.length, now, { dropped: r.dropped, repeated: r.repeated });
      funnelAdd(state, 'hn', { returned: posts.length, dropped: r.dropped, repeated: r.repeated, toReview: r.added.length });
    }
    state.hn.lastAt = new Date(now).toISOString();
    return out;
  });
}
