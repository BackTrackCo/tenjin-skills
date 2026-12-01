import { graph } from '../graph.mjs';

// The search rows' tools, called by catalog tool id (a free spec first, then the run). The tool ids, their kinds and their fixed inputs
// are data in graph.json (`rows.tools`); this file only builds each call's inputs from one row's own fields. A row's fields:
// {query, hosts, remote, country, days, since}. Every answer goes through the one generic reader (reader.mjs).
const tool = (id) => graph().rows.tools[id];
const text = (q, id) => String(q || '').replace(/\s+/g, ' ').trim().slice(0, tool(id).maxQuery);
const need = (f, id) => { const q = text(f.query, id); if (!q) throw new Error('the row has no query'); return q; };
const datePosted = (days) => (days <= 1 ? 'today' : days <= 3 ? '3days' : days <= 7 ? 'week' : 'month');

// The board search: the three board hosts, a list of other job hosts, or no host filter. `boards` stands for the three board hosts.
export const hostsOf = (hosts) => [...new Set((hosts || []).flatMap((h) => (h === 'boards' ? graph().rows.boardHosts : [h])))];
export const exa = {
  HOST: 'api.exa.ai',
  KIND: 'web_search',
  TOOL: 'exa-search',
  RECORDED: true,
  NO_CACHE: true,
  mapper: (f) => ({ query: need(f, 'exa-search'), ...tool('exa-search').fixed, ...(hostsOf(f.hosts).length ? { includeDomains: hostsOf(f.hosts).slice(0, tool('exa-search').maxHosts) } : {}) }),
};

// The job listing search: short queries, three pages for one price, the person's country, the row's own remote flag.
export const jsearch = {
  HOST: 'x402.openwebninja.com',
  KIND: 'job_postings',
  TOOL: 'openwebninja-jsearch',
  RECORDED: true,
  mapper: (f) => ({ query: need(f, 'openwebninja-jsearch'), ...tool('openwebninja-jsearch').fixed, date_posted: datePosted(f.days || 30), ...(f.remote === true ? { work_from_home: true } : {}), ...(f.country ? { country: String(f.country).toLowerCase() } : {}) }),
};

// X posts: the row's query with the X `since:` operator for the row's own last run, newest first.
export const xPosts = {
  HOST: 'api.getanyapi.com',
  KIND: 'job_posts_x',
  TOOL: 'anyapi-x-search',
  RECORDED: false,
  mapper: (f) => { const q = need(f, 'anyapi-x-search'); return { query: /\bsince:/.test(q) || !f.since ? q : `${q} since:${String(f.since).slice(0, 10)}`, ...tool('anyapi-x-search').fixed }; },
};

// LinkedIn posts: the query with the recency filter that fits the row's own last run.
export const linkedinPosts = {
  HOST: 'api.getanyapi.com',
  KIND: 'job_posts_linkedin',
  TOOL: 'anyapi-linkedin-search-posts',
  RECORDED: false,
  mapper: (f) => ({ query: need(f, 'anyapi-linkedin-search-posts'), ...tool('anyapi-linkedin-search-posts').fixed, datePosted: (f.days || 30) <= 1 ? 'last-day' : (f.days || 30) <= 7 ? 'last-week' : 'last-month' }),
};
