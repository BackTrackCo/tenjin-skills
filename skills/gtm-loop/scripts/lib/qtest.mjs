import { RouterClient, runRound } from './router.mjs';
import { loadState, updateState } from './store.mjs';
import { offersOf } from './offers.mjs';
import { checkQueryEntry, normalizeQuerySpec, normalizeXQuery } from './querycheck.mjs';
import { addPosts } from './dedupe.mjs';
import { fillNeed, sinceOf, windowSince, recordHeld, clearHeld, queryLabel, FUNNEL_DROPS, is404, recordPaid404 } from './routed.mjs';
import { searchHn } from './hn.mjs';
import { centsOf } from './prices.mjs';
import { subredditOf } from './queries.mjs';

// G query test <offer> <source>: one query, run once, in the attended turn, with the person's own router limits. It prints how many
// results came back, how many pass each code filter and three short sample lines (cut short, with no handles and no links), and what the
// test cost. No lead is stored. The model rewrites a query that returns 0 or only noise and tests again; the person stops when satisfied.
const KIND = { x: 'x_posts', reddit: 'reddit_posts', linkedin: 'linkedin_posts', web: 'web_research' };
const WIN_DAYS = { day: 1, week: 7, month: 30, year: 365 };
const clip = (t) => String(t).replace(/https?:\/\/\S+/g, ' ').replace(/@\w+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);

// What the filters do to a set of posts, on a copy of the state: nothing is stored.
export function funnelOf(state, posts, { profile, overlay, offerId, subreddits, now }) {
  const copy = JSON.parse(JSON.stringify(state));
  const r = addPosts(copy, posts, { profile, overlay, phrase: 'query test', offerId, subreddits, now });
  const dropped = Object.fromEntries(FUNNEL_DROPS.map((k) => [k, 0]));
  for (const x of r.dropped) { const k = x.reason.replace(/:.*$/, ''); dropped[k] = (dropped[k] || 0) + 1; }
  dropped.duplicate = r.repeated;
  return { sentToReview: r.added.length, dropped, samples: r.added.slice(0, 3).map((k) => clip(copy.leads[k].text)) };
}

function buildNeed(offer, source, spec, since, now) {
  const kind = KIND[source];
  const base = {
    since: windowSince(spec.window, since, now),
    offerId: offer.id,
    phrase: queryLabel(offer.id, source),
    query: source === 'x' ? normalizeXQuery(spec.text) : spec.text,
    ...(spec.window ? { window: spec.window } : {}),
    ...(spec.sort ? { sort: spec.sort } : {}),
  };
  return kind === 'reddit_posts'
    ? fillNeed(kind, { ...base, subreddits: offer.subreddits.join(', ') })
    : fillNeed(kind, { ...base, ...(kind === 'web_research' ? { mode: 'discussion' } : {}) });
}

function storedSpec(offer, source) {
  const raw = (offer.queries || {})[source];
  if (raw === undefined || raw === null) return null;
  return normalizeQuerySpec(Array.isArray(raw) ? raw[0] : raw);
}

function hnSinceTs(spec, fallbackSince, now) {
  if (!spec.window) return Date.parse(fallbackSince) / 1000;
  const w = String(spec.window).toLowerCase();
  if (w === 'all') return 0;
  return w in WIN_DAYS ? (now - WIN_DAYS[w] * 86400000) / 1000 : Date.parse(fallbackSince) / 1000;
}

function finalizeResult({ profile, overlay, offer, source, text, posts, cost, droppedOld, now }) {
  const f = funnelOf(loadState(), posts, { profile, overlay, offerId: offer.id, subreddits: offer.subreddits, now });
  f.dropped.too_old = droppedOld;
  const outside = source === 'reddit' ? posts.filter((p) => !offer.subreddits.includes(String(p.subreddit || subredditOf(p.url) || '').toLowerCase())).length : 0;
  updateState((s) => { s.queryTests[queryLabel(offer.id, source)] = { at: new Date(now).toISOString(), query: text, returned: posts.length + droppedOld, toReview: f.sentToReview, cost }; });
  return { ran: true, ok: true, source, offer: offer.id, returned: posts.length + droppedOld, passFilters: f.sentToReview, dropped: f.dropped, outsideList: outside, samples: f.samples, cost, cents: cost === 'free' ? 0 : centsOf(cost), verdict: posts.length + droppedOld === 0 ? 'empty: rewrite it (looser: fewer words, fewer operators)' : f.sentToReview === 0 ? 'only noise: every result dropped by a filter; rewrite it' : 'results pass the filters' };
}

export async function testQuery({ profile, overlay, offerId, source, query = null, window = null, sort = null, client = new RouterClient(), fetch = globalThis.fetch, now = Date.now(), save, lock }) {
  const offer = offersOf(profile).find((o) => o.id === offerId);
  if (!offer) throw new Error(`no offer with id ${offerId}`);
  const stored = storedSpec(offer, source);
  const spec = query === null
    ? stored && { ...stored, ...(window ? { window } : {}), ...(sort ? { sort } : {}) }
    : normalizeQuerySpec({ text: query, ...(window ? { window } : {}), ...(sort ? { sort } : {}) });
  if (!spec || !spec.text) throw new Error(`the offer has no stored ${source} query: write one first (G queries set)`);
  const bad = checkQueryEntry(source, spec, offer);
  if (bad.length) return { ran: false, refused: bad };
  const state = loadState();
  const since = sinceOf(state, now);
  if (source === 'hn') {
    const posts = await searchHn({ fetch, phrase: spec.text, query: spec.text, sinceTs: hnSinceTs(spec, since, now) });
    return finalizeResult({ profile, overlay, offer, source, text: spec.text, posts, cost: 'free', droppedOld: 0, now });
  }
  const need = buildNeed(offer, source, spec, since, now);
  const [r] = await runRound([need], { client, save, lock });
  if (!r.ok) {
    updateState((s) => (is404(r) ? recordPaid404(s, need, r, now) : recordHeld(s, need, r)));
    return { ran: true, ok: false, status: is404(r) ? 'paid_404' : r.status, reason: r.reason, cost: null };
  }
  updateState((s) => { clearHeld(s, need); s.spend.push({ at: new Date(now).toISOString(), kind: 'query_test', cents: centsOf(r.cost), cost: r.cost, leads: 0 }); });
  return finalizeResult({ profile, overlay, offer, source, text: spec.text, posts: r.ingest.posts, cost: r.cost, droppedOld: r.ingest.droppedOld || 0, now });
}

// Batch test: runs all valid paid queries sequentially through ONE `tenjin mcp` process, so setup never spawns
// overlapping router processes or hits wallet channel contention.
export async function testQueries({ profile, overlay, items, client = new RouterClient(), fetch = globalThis.fetch, now = Date.now(), save, lock }) {
  const offers = offersOf(profile);
  const since = sinceOf(loadState(), now);
  const results = new Array(items.length);
  const paid = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i] || {};
    const offerId = item.offer || item.offerId;
    const source = item.source;
    const offer = offers.find((o) => o.id === offerId);
    if (!offer) { results[i] = { ran: false, offer: offerId || null, source: source || null, refused: [`no offer with id ${offerId}`] }; continue; }
    if (!source || !(source === 'hn' || KIND[source])) { results[i] = { ran: false, offer: offer.id, source: source || null, refused: [`unknown source: ${source}`] }; continue; }
    const stored = storedSpec(offer, source);
    const spec = item.query === undefined || item.query === null
      ? stored && { ...stored, ...(item.window ? { window: item.window } : {}), ...(item.sort ? { sort: item.sort } : {}) }
      : normalizeQuerySpec({ text: item.query, ...(item.window ? { window: item.window } : {}), ...(item.sort ? { sort: item.sort } : {}) });
    if (!spec || !spec.text) { results[i] = { ran: false, offer: offer.id, source, refused: [`the offer has no stored ${source} query`] }; continue; }
    const bad = checkQueryEntry(source, spec, offer);
    if (bad.length) { results[i] = { ran: false, offer: offer.id, source, refused: bad }; continue; }
    if (source === 'hn') {
      const posts = await searchHn({ fetch, phrase: spec.text, query: spec.text, sinceTs: hnSinceTs(spec, since, now) });
      results[i] = finalizeResult({ profile, overlay, offer, source, text: spec.text, posts, cost: 'free', droppedOld: 0, now });
    } else {
      paid.push({ i, offer, source, text: spec.text, need: buildNeed(offer, source, spec, since, now) });
    }
  }
  if (paid.length) {
    const out = await runRound(paid.map((p) => p.need), { client, save, lock });
    for (let k = 0; k < paid.length; k++) {
      const { i, offer, source, text, need } = paid[k];
      const r = out[k];
      if (!r.ok) {
        updateState((s) => (is404(r) ? recordPaid404(s, need, r, now) : recordHeld(s, need, r)));
        results[i] = { ran: true, ok: false, offer: offer.id, source, status: is404(r) ? 'paid_404' : r.status, reason: r.reason, cost: null };
      } else {
        updateState((s) => { clearHeld(s, need); s.spend.push({ at: new Date(now).toISOString(), kind: 'query_test', cents: centsOf(r.cost), cost: r.cost, leads: 0 }); });
        results[i] = finalizeResult({ profile, overlay, offer, source, text, posts: r.ingest.posts, cost: r.cost, droppedOld: r.ingest.droppedOld || 0, now });
      }
    }
  }
  const totalCents = Math.round(results.reduce((n, r) => n + ((r && r.cents) || 0), 0) * 100) / 100;
  return { results, totalCents };
}
