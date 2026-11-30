// The board search, with Tenjin (code only, never a model step): one call to the router's catalog tool by id. Step 1 is
// `{tool}`, which answers a spec with a fresh offer id; step 2 is `{id, input}`, which pays once. An offer id pays once,
// so code fetches a fresh spec before every search and never sends a used id again. Results are data only, never saved;
// only job links that sit on a known board are kept, and code then confirms each on the board's own API, whose date decides
// (the result's `publishedDate` is ISO when present and sometimes missing). The need names no seller and never goes through
// the `{query}` route, which could answer native or pick another API.
export const KIND = 'web_search';
export const BOARD_HOSTS = ['jobs.ashbyhq.com', 'boards.greenhouse.io', 'job-boards.greenhouse.io', 'jobs.lever.co'];

const query = ({ role, place, remote }) => `${role} ${place || (remote === true ? 'remote' : '')}`.replace(/\s+/g, ' ').trim().slice(0, 400);

// RECORDED 2026-11-25: `type` lite ($0.004), `includeDomains` an array of at most 20, `numResults` 1 to 10. Tenjin sets `contents`
// on every call, so the input leaves it out.
export const exa = {
  HOST: 'api.exa.ai',
  KIND,
  TOOL: 'exa-search',
  RECORDED: true,
  NO_CACHE: true,
  mapper: (need) => ({ query: query(need), type: 'lite', includeDomains: BOARD_HOSTS, numResults: 10 }),
};
