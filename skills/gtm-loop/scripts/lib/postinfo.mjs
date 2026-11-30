// What a post's own text holds, found by code and never guessed: links, published email addresses and handles.
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const trim = (u) => u.replace(/[.,;:!?]+$/, '');
export const wordsIn = (s) => String(s || '').trim().split(/\s+/).filter(Boolean);

export const linksIn = (text) => [...new Set(((String(text || '').match(URL_RE)) || []).map(trim))];
export const emailsIn = (text) => [...new Set(((String(text || '').match(EMAIL_RE)) || []).map((e) => e.toLowerCase().replace(/[.,;:!?]+$/, '')))];
export const domainOfEmail = (a) => (String(a).toLowerCase().split('@')[1] || '').trim();
// An address "obfuscated" in a post ("name at host dot com") is not published for this skill's purposes: only an exact address counts.

// An email the poster published: kept only when it appears word for word in the post text.
export function publishedEmail(text) {
  const list = emailsIn(text);
  return list.length ? list[0] : null;
}

// A post with no word at all once its links and handles are out holds nothing to judge, in any language: a fact, not a reading.
export const noWords = (text) => !/[\p{L}\p{N}]/u.test(String(text || '').replace(/https?:\/\/\S+/gi, ' ').replace(/(?:^|\s)(?:@|u\/)[\w.-]+/gi, ' '));

export function postFacts(post) {
  const text = String(post.text || '');
  return { links: [...new Set([...(post.links || []), ...linksIn(text)])], emails: emailsIn(text), emailFromPost: publishedEmail(text) };
}

// The post's own link to a page worth reading is shown to the person, never fetched: links are data.
export const strip = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&#x2F;/g, '/').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim();
