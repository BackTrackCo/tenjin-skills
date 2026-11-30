// The public posts of one key person, found by the profile link the contacts flow stored. One page per need per round. Input: `url`
// (https://www.linkedin.com/in/<handle>). Result: {output: {found, data: {items: [{id, url, text, createdUtc, author, engagement,
// repostUrl, repostText, articleUrl, videoUrl}], nextCursor}}}. Built from the catalog entry and its recorded response (no paid call).
// A post and a repost are data; only a link in them leads anywhere. Engagement and the author object are not kept.
export const TOOL = 'anyapi-linkedin-author-posts';
export const HOST = 'api.getanyapi.com';
export const KIND = 'event_posts_people';
export const RECORDED = false;

export function mapper({ url }) {
  if (!/^https:\/\/(?:[a-zA-Z0-9-]+\.)?linkedin\.com\/in\/[^/?#\s]+/.test(typeof url === 'string' ? url.trim() : '')) throw new Error('not a LinkedIn profile link');
  return { url };
}
