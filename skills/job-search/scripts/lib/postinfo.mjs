import { boardTarget } from './boards.mjs';

// What code can read from a hiring post's own text, word for word: links, board links, email addresses and the author's
// handle. The model never has to find these, and a lead's contact comes only from here.
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

// A link that ends with an ellipsis was cut in the post: it is no link.
export const linksIn = (text) => [...new Set((String(text || '').match(URL_RE) || []).filter((u) => !/(\.\.\.|\u2026)$/.test(u)).map((u) => u.replace(/[.,;:!?]+$/, '')))];
export const emailsIn = (text) => [...new Set(String(text || '').match(EMAIL_RE) || [])].filter((e) => !/\.(png|jpe?g|gif|svg)$/i.test(e));
export const isBoardLink = (u) => Boolean(boardTarget([{ url: u }]));
// Every link of the post: the ones its record carries (an X post's expanded entities, the hrefs of an HN post) and the ones in the text.
export const postLinks = (post) => [...new Set([...(post.links || []), ...linksIn(post.text)])];
export const boardLinksOf = (post) => postLinks(post).filter(isBoardLink);
export const handleOf = (post) => (post.source === 'x' || /^https?:\/\/(x|twitter)\.com\//i.test(post.url || '') ? String(post.author || '').replace(/^@/, '') || null : null);
// What an item gives the review step for one post.
export const postFacts = (post) => ({ url: post.url, author: post.author, text: post.text, boardLinks: boardLinksOf(post), handle: handleOf(post), emails: emailsIn(post.text) });

// A post or a page where a person offers their own services is no job offer. Code removes the plain cases before the post review reads
// them: a text with an exact first-person phrase ("[For Hire]", "available for work", "open to work", "I'm a freelance ...", "my
// services") and no hiring phrase. On the recorded test data (788 results, 643 judged) it finds 38 of the 105 posts that the judge marked
// as a person's own services and removes no post that the judge marked "yes" or "maybe". The rest are left to the review text.
const OWN_SERVICES = /\[\s*for hire\s*\]|#forhire|\bfor hire\b|\bhire me\b|\bavailable for (?:new |freelance |contract |hire|work|projects)|\bopen to (?:new )?(?:work|opportunities|freelance)|\bseeking work\b|\bmy dms are open\b|\blooking for (?:my )?(?:next|new) (?:role|opportunit|adventure|chapter|position|job)|\bi(?:'m| am) (?:a |an )?(?:freelance|freelancer|independent)\b|\bfreelance \w+(?: \w+)? here\b|\bhire a (?:golang|go|senior|freelance)|^hire\b|\bmy (?:services|portfolio|rates)\b/i;
const CLIENT_PHRASE = /\b(?:hiring|we are looking|we're looking|we are seeking|we need|we're seeking|looking for (?:a|an|someone|freelance|contract|senior|experienced|talented|skilled))\b|\bseeking (?:a|an) |\bis hiring\b|\bwanted\b|\bour client\b|\bwe(?:'re| are) (?:a |an )?(?:growing|team|looking)/i;
export const isOwnServices = (text) => { const t = String(text || '').trim(); return OWN_SERVICES.test(t) && !CLIENT_PHRASE.test(t); };
