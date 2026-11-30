import * as x from './x.mjs';

// Hiring posts on X through the alternate X search supplier: the same query, with `queryType`. Its answer
// ({output: {found, data: {items: [{text, url, authorUsername, createdUtc}], nextCursor}}}) has no expanded-links field, so the
// generic reader takes the links from the post text.
export const HOST = 'api.getanyapi.com';
export const KIND = 'x_hiring_posts';
export const RECORDED = false;
export const mapper = (f) => { const { query } = x.mapper(f); return { query, queryType: 'Latest' }; };
