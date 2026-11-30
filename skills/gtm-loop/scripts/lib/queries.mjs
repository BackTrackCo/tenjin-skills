// A phrase is how a buyer would write a post: first person and short. Code turns it into the query shape each source takes: a few
// key words, plus the operators that source supports. Nothing sends the phrase as it is.
const STOP = new Set(['i', 'im', "i'm", 'me', 'my', 'mine', 'we', 'our', 'us', 'you', 'your', 'he', 'she', 'it', "it's", 'its', 'they', 'them', 'their', 'the', 'a', 'an', 'and', 'or', 'but', 'to', 'of', 'for', 'in', 'on', 'at', 'by', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did', 'how', 'what', 'why', 'when', 'where', 'which', 'who', 'anyone', 'anybody', 'someone', 'any', 'with', 'that', 'this', 'so', 'no', 'not', 'can', 'could', 'would', 'should', 'get', 'got', 'just', 'have', 'has', 'had', 'there', 'than', 'then', 'about', 'from', 'as', 'if', 'out']);

export const MAX_PHRASE_WORDS = 10;
export const wordsIn = (s) => String(s || '').trim().split(/\s+/).filter(Boolean);

export function keywords(phrase, max = 4) {
  const seen = new Set();
  const out = [];
  for (const raw of String(phrase || '').toLowerCase().replace(/[^a-z0-9'\s-]/g, ' ').split(/\s+/)) {
    const w = raw.replace(/^['-]+|['-]+$/g, '');
    if (!w || STOP.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= max) break;
  }
  return out.length ? out : wordsIn(phrase).slice(0, max).map((w) => w.toLowerCase());
}
export const kw = (phrase, max) => keywords(phrase, max).join(' ');

// The ask keeps its shape in the query: the markers of a request, quoted and OR'd together, then the topic words. Key words alone match
// the people who sell or teach the topic.
export const ASK_MARKERS = ['any recommendations', 'looking for', 'how do you', 'has anyone', 'struggling to'];
// X: the ask markers, key words, English only, no retweets, no replies, no link-only posts, and negation of the sellers' own words
// (the operators the X search supports: bare words all match, alternatives join with OR in parentheses).
// The fallback is loose on purpose: a seller that finds nothing teaches nothing. At most the markers OR the key words, English only,
// no link-only posts; the ask-shape filter and the review do the rest. It is marked untested live in the report.
export const xQuery = (phrase) => `(${ASK_MARKERS.map((m) => `"${m}"`).join(' OR ')} OR (${kw(phrase, 3)})) lang:en -filter:links`;
export const hnQuery = (phrase) => kw(phrase, 3);
// Reddit: the topic words; the subreddit list is added as `subreddit:` operators by the mapper.
export const redditQuery = (phrase) => kw(phrase, 3);
export const linkedinQuery = (phrase) => kw(phrase, 4);
export const webQuery = (phrase) => kw(phrase, 5);
// The web source reads meaning, not key words: a plain description of the post to find, from the phrase and who the offer is for.
// No quotes, no operators.
export function webDescription(offer, phrase) {
  const plain = (t) => String(t || '').replace(/["'`()\[\]{}]/g, ' ').replace(/\b(?:OR|AND)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const ask = plain(phrase).replace(/[?.!]+$/, '');
  const who = plain(offer && offer.who);
  return `A forum, Q&A or community post where someone asks: ${ask}?${who ? ` The person asking is one of: ${who}, looking for help.` : ' The person asking is looking for help.'}`.slice(0, 400);
}

// A post that is only links, or a title and a link, is not someone asking. Few words left once the links are removed.
export const MIN_WORDS_NO_LINKS = 4;
export const wordsWithoutLinks = (text) => wordsIn(String(text || '').replace(/https?:\/\/\S+/gi, ' ').replace(/[@#]\w+/g, ' ')).filter((w) => /[a-z0-9]/i.test(w)).length;
export const linkOnly = (text) => wordsWithoutLinks(text) < MIN_WORDS_NO_LINKS;

// Discussion hosts used when seeding web discussion queries. Ingest does not drop blog, Medium, or Substack posts in code;
// only pages that are never a person (pricing, docs, changelog, legal, login/signup) are excluded before review.
export const DISCUSSION_HOSTS = ['news.ycombinator.com', 'reddit.com', 'indiehackers.com', 'stackoverflow.com', 'stackexchange.com', 'quora.com', 'lobste.rs', 'producthunt.com/discussions', 'community.openai.com', 'discuss.huggingface.co', 'github.com', 'lemmy.world'];
const NON_PERSON_PATH = /^\/?(?:pricing|docs|documentation|api-docs|changelog|terms|privacy|legal|login|signin|sign-in|signup|sign-up|register|careers|jobs)(?:\/|$)/i;
export function isNonPersonWebPage(url) {
  let u;
  try { u = new URL(url); } catch { return true; }
  const h = u.hostname.toLowerCase().replace(/^www\./, '');
  const p = u.pathname.toLowerCase();
  if (h === 'dev.to' || h.endsWith('.dev.to')) return false;
  if (h.startsWith('docs.') || h.startsWith('status.')) return true;
  return NON_PERSON_PATH.test(p);
}
export const subredditOf = (url) => (/reddit\.com\/r\/([^/?#]+)/i.exec(String(url)) || [])[1]?.toLowerCase() || null;
