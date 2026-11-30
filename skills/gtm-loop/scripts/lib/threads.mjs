import { RouterClient, runRound } from './router.mjs';
import { loadState, updateState } from './store.mjs';
import { loadOverlay } from './overlay.mjs';
import { readProfile } from './profile.mjs';
import { centsOf } from './prices.mjs';
import { addPosts } from './dedupe.mjs';
import { readHnThread } from './hn.mjs';
import { fillNeed, recordHeld, clearHeld, subsOf } from './routed.mjs';
import { subredditOf } from './platforms.mjs';
import { noWords } from './postinfo.mjs';

// Thread comment reads for kept Reddit and Hacker News leads: reads each kept top-level thread at most once and hands up to
// MAX_THREAD_CANDIDATES comments, one per author, to review with the parent thread as context (review keeps at most 2 commenters per
// thread). Code reads no meaning here: it leaves out the poster, the site's own moderator account, deleted comments and comments with
// no words, and takes the highest seller score first, then thread order. Whether a comment is worth writing to is review's call.
// HN runs free through the official Algolia items API; Reddit runs through the Tenjin router.
export const MAX_THREAD_CANDIDATES = 5;
const SYSTEM_AUTHORS = new Set(['automoderator', '[deleted]', '[removed]', 'deleted']);
const DELETED_TEXT = /^\[(?:deleted|removed)\]$/i;
const REDDIT_THREAD_RE = /^https?:\/\/(?:[^/]+\.)?reddit\.com\/r\/[^/]+\/comments\/[^/]+/i;

export function selectThreadComments(comments, parentLead, { limit = MAX_THREAD_CANDIDATES } = {}) {
  const poster = String((parentLead && parentLead.author) || '').trim().toLowerCase();
  const byAuthor = new Map();
  (comments || []).forEach((c, at) => {
    if (!c || typeof c.text !== 'string') return;
    const text = c.text.trim();
    if (!text || DELETED_TEXT.test(text) || noWords(text)) return;
    const author = String(c.author || '').trim();
    const low = author.toLowerCase();
    if (!author || low === poster || SYSTEM_AUTHORS.has(low)) return;
    const score = Number(c.score) || 0;
    const prev = byAuthor.get(low);
    if (!prev || score > prev.score) byAuthor.set(low, { comment: c, score, at });
  });
  const sub = parentLead && parentLead.source === 'reddit' ? subredditOf(parentLead.url) : null;
  const ctx = String((parentLead && parentLead.text) || '').slice(0, 240);
  return [...byAuthor.values()]
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, limit)
    .map(({ comment }) => ({
      ...comment,
      source: parentLead.source,
      ...(sub ? { subreddit: comment.subreddit || sub } : {}),
      parentLeadKey: parentLead.key,
      threadContext: ctx,
    }));
}

export function ingestThreadComments(state, parentLead, comments, { profile = {}, overlay = { rules: [] }, now = Date.now() } = {}) {
  const picked = selectThreadComments(comments, parentLead);
  const res = addPosts(state, picked, {
    profile,
    overlay,
    phrase: parentLead.phrase || null,
    offerId: parentLead.offerId || null,
    subreddits: parentLead.source === 'reddit' ? subsOf(profile, parentLead.offerId) : null,
    now,
  });
  parentLead.commentsRead = true;
  (state.threadsRead ||= {})[parentLead.key] = new Date(now).toISOString();
  return res.added.length;
}

export async function runThreadReads({ profile = readProfile(), overlay = loadOverlay(), fetch = globalThis.fetch, client = new RouterClient(), allowPaid = true, now = Date.now(), save, lock } = {}) {
  const state = loadState();
  const doneThreads = state.threadsRead || {};
  const todo = Object.values(state.leads).filter((l) => l && (l.status === 'reviewed' || l.readThread === true) && !l.parentLeadKey && !l.commentsRead && !l.commentsHeld && !doneThreads[l.key] && ['hn', 'reddit'].includes(l.source));
  const out = { hn: 0, reddit: 0, added: 0 };
  if (!todo.length) return out;

  // 1. Hacker News threads (free via official Algolia items API).
  const hnLeads = todo.filter((l) => l.source === 'hn');
  if (fetch && hnLeads.length) {
    for (const lead of hnLeads) {
      try {
        const comments = await readHnThread({ fetch, url: lead.url });
        updateState((s) => {
          const cur = s.leads[lead.key];
          if (!cur || cur.commentsRead) return;
          out.added += ingestThreadComments(s, cur, comments, { profile, overlay, now });
          out.hn += 1;
        });
      } catch (e) {
        updateState((s) => {
          const cur = s.leads[lead.key];
          if (cur) cur.commentsHeld = 'hn_failed';
          s.held = [...s.held.filter((h) => h.key !== `thread:${lead.key}`), { key: `thread:${lead.key}`, reason: 'need_held', status: 'failed', detail: `hn thread (${lead.url}): ${e.message}` }];
        });
      }
    }
  }

  // 2. Reddit threads (via Tenjin router, only when Tenjin is ready).
  const redditLeads = todo.filter((l) => l.source === 'reddit' && REDDIT_THREAD_RE.test(String(l.url || '')));
  if (allowPaid && client && redditLeads.length && (loadState().tenjin || {}).status === 'ready') {
    const items = redditLeads.map((l) => ({ key: l.key, need: fillNeed('reddit_thread', { url: l.url }) }));
    const byText = new Map(items.map((x) => [x.need.text, x.key]));
    await runRound(items.map((x) => x.need), {
      client, save, lock,
      onResult: (need, r) => updateState((s) => {
        const lead = s.leads[byText.get(need.text)];
        if (!lead) return;
        if (!r.ok) {
          if (r.status !== 'router_busy') lead.commentsHeld = r.status;
          recordHeld(s, need, r);
          return;
        }
        clearHeld(s, need);
        delete lead.commentsHeld;
        const n = ingestThreadComments(s, lead, r.ingest.posts || [], { profile, overlay, now });
        s.spend.push({ at: new Date(now).toISOString(), kind: 'reddit_thread', cents: centsOf(r.cost), cost: r.cost, leads: n });
        out.reddit += 1;
        out.added += n;
      }),
    });
  }
  return out;
}
