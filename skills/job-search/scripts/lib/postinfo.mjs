import { boardTarget } from './boards.mjs';

// What code can read from a hiring post's own text, word for word: links, board links, email addresses and the author's
// handle. The model never has to find these, and a lead's contact comes only from here.
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

// A link that ends with an ellipsis was cut in the post: it is no link.
export const linksIn = (text) => [...new Set((String(text || '').match(URL_RE) || []).filter((u) => !/(\.\.\.|\u2026)$/.test(u)).map((u) => u.replace(/[.,;:!?]+$/, '')))];
export const emailsIn = (text) => [...new Set(String(text || '').match(EMAIL_RE) || [])].filter((e) => !/\.(png|jpe?g|gif|svg)$/i.test(e));
export const isBoardLink = (u) => Boolean(boardTarget([{ url: u }]));
// The whole text of a post: `body` when the post is longer than its `text` key (the first 1,000 characters, which only keys the duplicate
// check and the seen-post hash), else `text`. The review, the lead checks and the links all read this, never a cut of it.
export const postTextOf = (post) => String((post && (post.body || post.text)) || '');
// Every link of the post: the ones its record carries (an X post's expanded entities, the hrefs of an HN post) and the ones in the whole text.
export const postLinks = (post) => [...new Set([...(post.links || []), ...linksIn(postTextOf(post))])];
export const boardLinksOf = (post) => postLinks(post).filter(isBoardLink);
export const handleOf = (post) => (post.source === 'x' || /^https?:\/\/(x|twitter)\.com\//i.test(post.url || '') ? String(post.author || '').replace(/^@/, '') || null : null);
// What an item gives the review step for one post.
// A post past READ_POST_MAX is read on its first READ_POST_MAX characters and says so; its links and its emails come from the whole post.
export function postFacts(post) {
  const whole = postTextOf(post);
  return { url: post.url, author: post.author, text: whole.slice(0, READ_POST_MAX), ...(whole.length > READ_POST_MAX ? { textCutAt: READ_POST_MAX, textChars: whole.length } : {}), boardLinks: boardLinksOf(post), handle: handleOf(post), emails: emailsIn(whole) };
}

// Packing, not a cap: a batch of posts or a group of jobs for one subagent closes at its count or when its text passes READ_BATCH_CHARS
// (about 50,000 tokens, a quarter of the 200,000-token context of Haiku 4.5, which leaves the rest for the prompt, the reasoning and the
// ingest file). A text longer than that goes alone. No post is cut or left out; the number only decides how many share one subagent.
export const READ_BATCH_CHARS = 200000;
// The one limit of the model itself. A single post or posting too long for one subagent (past about 500,000 characters, after its prompt
// and its reasoning) is read on its first READ_POST_MAX characters; the state keeps all of it for the writer and the job record.
export const READ_POST_MAX = 400000;
export function packGroups(list, sizeOf, maxCount) {
  const groups = [];
  let cur = [];
  let chars = 0;
  for (const x of list) {
    const n = Math.min(sizeOf(x), READ_POST_MAX);
    if (cur.length && (cur.length >= maxCount || chars + n > READ_BATCH_CHARS)) { groups.push(cur); cur = []; chars = 0; }
    cur.push(x);
    chars += n;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

// A post or a page where a person offers their own services is no job offer. Code removes the plain cases before the post review reads
// them: a text with an exact first-person phrase ("[For Hire]", "available for work", "open to work", "I'm a freelance ...", "my
// services") and no hiring phrase. On the recorded test data (788 results, 643 judged) it finds 38 of the 105 posts that the judge marked
// as a person's own services and removes no post that the judge marked "yes" or "maybe". The rest are left to the review text.
const OWN_SERVICES = /\[\s*for hire\s*\]|#forhire|\bfor hire\b|\bhire me\b|\bavailable for (?:new |freelance |contract |hire|work|projects)|\bopen to (?:new )?(?:work|opportunities|freelance)|\bseeking work\b|\bmy dms are open\b|\blooking for (?:my )?(?:next|new) (?:role|opportunit|adventure|chapter|position|job)|\bi(?:'m| am) (?:a |an )?(?:freelance|freelancer|independent)\b|\bfreelance \w+(?: \w+)? here\b|\bhire a (?:golang|go|senior|freelance)|^hire\b|\bmy (?:services|portfolio|rates)\b/i;
const CLIENT_PHRASE = /\b(?:hiring|we are looking|we're looking|we are seeking|we need|we're seeking|looking for (?:a|an|someone|freelance|contract|senior|experienced|talented|skilled))\b|\bseeking (?:a|an) |\bis hiring\b|\bwanted\b|\bour client\b|\bwe(?:'re| are) (?:a |an )?(?:growing|team|looking)/i;
export const isOwnServices = (text) => { const t = String(text || '').trim(); return OWN_SERVICES.test(t) && !CLIENT_PHRASE.test(t); };
