import crypto from 'node:crypto';
import { graph } from './graph.mjs';
import { loadState, updateState } from './store.mjs';
import { capOf } from './overlay.mjs';
import { frequencyOf, searchIsDue } from './schedule.mjs';
import { runHn } from './hn.mjs';
import { runPostRound, runIdentityReads } from './routed.mjs';
import { RouterClient } from './router.mjs';
import { runFitRound, hasBuyer } from './fit.mjs';
import { phrasePairs, allPhrases } from './offers.mjs';
import { tenjinHint } from './prices.mjs';
import { setupActive, tenjinAskDue } from './work.mjs';

// When a search is due, what runs in code, and what is left to the one free model step. HN is free and always in code. With Tenjin
// ready, every post source runs in code too; without it the model's one Haiku web-search step runs the queries `G search plan`
// prints and writes a post file.
export const searchDue = (state, profile, now = Date.now()) => {
  if (!allPhrases(profile).length) return false;
  const last = state.search && state.search.lastAt ? Date.parse(state.search.lastAt) : null;
  return searchIsDue({ lastAt: last, now, frequency: frequencyOf(profile), hour: profile.sweepHour ?? graph().sweep.defaultHour });
};

// The free step's searches: each phrase on each source the person chose, with the sites that source lives on. The Haiku step writes
// each web-search query itself from the phrase, because writing a query is a judgment; code only names the phrase and the sites.
export function searchPlan(profile, overlay) {
  const sources = profile.sources && profile.sources.length ? profile.sources : ['x', 'reddit', 'linkedin', 'web'];
  const searches = [];
  for (const { offer, phrase } of phrasePairs(profile, capOf(overlay, 'phrases_per_round'))) {
    const subs = offer.subreddits.map((r) => `reddit.com/r/${r}`);
    if (sources.includes('web')) searches.push({ phrase, offerId: offer.id, source: 'web', sites: [] });
    if (sources.includes('x')) searches.push({ phrase, offerId: offer.id, source: 'x', sites: ['x.com'] });
    if (sources.includes('reddit') && subs.length) searches.push({ phrase, offerId: offer.id, source: 'reddit', sites: subs });
    if (sources.includes('linkedin')) searches.push({ phrase, offerId: offer.id, source: 'linkedin', sites: ['linkedin.com/posts'] });
  }
  return { searches, note: 'For each search, write one web-search query from its phrase: a few of its words, as the asker would write them, limited to its sites with site: when it lists any. Search the web with it. Keep only a person asking or complaining in their own words: not a guide, not a vendor page, not a post that only holds links, not someone selling their own tool. Keep the link, the author handle if shown, the date if shown and the snippet as text (1000 characters at most). Write one file per phrase: {"phrase", "status": "fulfilled", "posts": [{"url", "author", "postedAt", "text", "source"}]}, then run G ingest --file <file>. Never fetch x.com, linkedin.com or reddit.com.' };
}

const stamp = (n) => n;
export function searchItems({ state, profile, now }) {
  const items = [];
  if (setupActive(state, profile, now)) return items;
  const s = state.search || {};
  if (s.modelDue) {
    const hint = tenjinHint(state, 'search', profile);
    items.push({ key: 'search', reason: 'search_due', v: stamp(s.round || 1), detail: 'the free web-search step', ...(hint ? { hint } : {}), askTenjin: tenjinAskDue(state) });
  }
  return items;
}

// The watcher's search step. Marks the round, runs HN, then the routed round when Tenjin is ready; otherwise leaves the free step.
export async function searchStep({ profile, overlay, fetchImpl, now, routerClient, save, sleep, lock }) {
  const state = loadState();
  if (setupActive(state, profile, now)) return { ran: false };
  if (!searchDue(state, profile, now) || (state.search || {}).modelDue) return { ran: false };
  const out = { ran: true };
  if (fetchImpl && (!profile.sources || profile.sources.includes('hn'))) out.hn = await runHn({ fetch: fetchImpl, profile, overlay, now, sleep });
  let routedBusy = false;
  if (loadState().tenjin.status === 'ready') {
    out.routed = await runPostRound({ profile, overlay, client: routerClient || new RouterClient(), now, save, lock });
    routedBusy = Boolean(out.routed && out.routed.busy);
    if (!routedBusy) {
      try {
        out.reads = await runIdentityReads({ client: routerClient || new RouterClient(), now, save, lock });
      } catch {}
      if (hasBuyer(profile)) {
        try {
          out.fit = await runFitRound({ profile, overlay, client: routerClient || new RouterClient(), now, save, lock });
        } catch (e) {
          updateState((st) => { st.held = [...st.held.filter((h) => !String(h.detail).startsWith('fit:')), { reason: 'source_empty', detail: `fit: ${e.message}` }]; });
        }
      }
    }
  } else {
    updateState((s) => { s.search.modelDue = true; s.search.round = (s.search.round || 0) + 1; s.search.roundAdded = 0; });
  }
  if (!routedBusy) updateState((s) => { s.search.lastAt = new Date(now).toISOString(); });
  return out;
}

export function searchDone(now = Date.now()) {
  return updateState((s) => {
    s.search.modelDue = false;
    s.search.lastAt = new Date(now).toISOString();
    return { done: true };
  });
}

export const reviewItems = ({ state }) => {
  const fresh = Object.values(state.leads).filter((l) => l.status === 'new');
  if (!fresh.length) return [];
  const v = parseInt(crypto.createHash('sha256').update(fresh.map((l) => `${l.key}:${l.v}`).sort().join('|')).digest('hex').slice(0, 8), 16);
  return [{ key: 'review', reason: 'review_due', v, count: fresh.length }];
};
