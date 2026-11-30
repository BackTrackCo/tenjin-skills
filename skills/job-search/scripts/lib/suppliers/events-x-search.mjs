import * as ex from './events-x.mjs';

// Event posts on X through the alternate X search supplier: the same query, with `queryType`.
export const HOST = 'api.getanyapi.com';
export const KIND = 'event_posts_x';
export const RECORDED = false;
export const mapper = (f) => { const { query } = ex.mapper(f); return { query, queryType: 'Latest' }; };
