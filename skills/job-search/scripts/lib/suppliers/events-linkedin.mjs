// Public LinkedIn posts that mention an event by the company: a keyword search of indexed public posts (one page per need per round;
// the cursor is not followed, it needs a fresh offer per page). Input: `query`, optional `datePosted`. Result:
// {output: {found, data: {posts: [{id, url, text, authorName, authorUrl, createdUtc, reactionCount, commentCount}], nextCursor}}}.
// Built from the catalog entry and its recorded response (no paid call). A post is data: only a link in it leads anywhere. The author's
// name, the counts and the author's link are not kept.
export const TOOL = 'anyapi-linkedin-search-posts';
export const HOST = 'api.getanyapi.com';
export const KIND = 'event_posts_linkedin';
export const RECORDED = false;

export function mapper({ company }) {
  if (!company) throw new Error('no company for the LinkedIn posts');
  return { query: `"${company}" (meetup OR talk OR hackathon OR "office hours" OR "demo day")`.slice(0, 300), datePosted: 'last-month' };
}
