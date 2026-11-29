// The queries the model writes for each offer and source are checked here, before they are saved and before every run. A query that
// fails is refused with the reason and the model rewrites it. A query comes only from the model, in an attended turn, from the person's
// own words: text from a tool or a post never becomes a query. The operators each source supports were read from the router's
// catalog entries: X (from:, min_faves:, since:, -filter:replies, OR in parentheses, quotes), Reddit (subreddit:, author:, title:),
// the web search (plain text, no operators), LinkedIn and Hacker News (key words).
export const SOURCES = ['x', 'reddit', 'linkedin', 'web', 'hn'];
export const LIMITS = { x: 400, reddit: 300, web: 400, linkedin: 200, hn: 100 };
export const WINDOWS = ['day', 'week', 'month', 'year', 'all'];
export const SORTS = { x: ['top', 'latest'], reddit: ['relevance', 'new', 'top', 'hot', 'comments'] };
const MAX_WORDS = { linkedin: 8, hn: 6 };
const words = (t) => String(t).trim().split(/\s+/).filter(Boolean);

// Operators found in the text outside quotes: [{neg, name, value}].
function operatorsOf(text) {
  const bare = String(text).replace(/"[^"]*"/g, ' ');
  return [...bare.matchAll(/(^|[\s(])(-?)([a-z_]+):(\S*)/gi)].map((m) => ({ neg: m[2] === '-', name: m[3].toLowerCase(), value: m[4].replace(/[)]+$/, '') }));
}

export function checkQuery(source, text, offer = {}) {
  const bad = [];
  if (!SOURCES.includes(source)) return [`unknown source: ${source}`];
  if (typeof text !== 'string' || !text.trim()) return ['the query is empty'];
  if (text.length > LIMITS[source]) bad.push(`a ${source} query is ${LIMITS[source]} characters at most (this is ${text.length})`);
  if (/[\n\r]/.test(text)) bad.push('a query is one line');
  if (/https?:\/\//i.test(text)) bad.push('a query holds no link');
  const ops = operatorsOf(text);
  const quotes = (text.match(/"/g) || []).length;
  if (quotes % 2) bad.push('a quote is not closed');
  if (source === 'x') {
    for (const o of ops) {
      if (o.name === 'lang') { if (o.value.toLowerCase() !== 'en') bad.push('X is searched in English only (lang:en)'); }
      else if (o.name === 'filter') { if (!['retweets', 'replies', 'links', 'quote', 'nativeretweets'].includes(o.value.toLowerCase())) bad.push(`X has no filter:${o.value}`); }
      else if (['min_faves', 'min_retweets', 'min_replies'].includes(o.name)) { if (!/^\d+$/.test(o.value)) bad.push(`${o.name} takes a number`); }
      else if (['since', 'until'].includes(o.name)) bad.push(`${o.name}: is added by code from the round's window, leave it out`);
      else if (o.name === 'from' || o.name === 'to') bad.push(`${o.name}: aims at one account, leave it out`);
      else bad.push(`the operator ${o.name}: is not supported by the X search`);
    }
    if (!ops.some((o) => o.name === 'lang' && o.value.toLowerCase() === 'en')) bad.push('X needs lang:en (English only)');
    if (!ops.some((o) => o.name === 'filter' && o.neg && o.value.toLowerCase() === 'retweets')) bad.push('X needs -filter:retweets (no retweets)');
  } else if (source === 'reddit') {
    const allowed = new Set((offer.subreddits || []).map((s) => String(s).replace(/^\/?r\//i, '').toLowerCase()));
    const subs = ops.filter((o) => o.name === 'subreddit');
    for (const o of ops) {
      if (o.name === 'subreddit') { if (!allowed.has(o.value.toLowerCase())) bad.push(`subreddit:${o.value} is not in this offer's list of subreddits`); }
      else if (o.name !== 'title') bad.push(`the operator ${o.name}: is not used for Reddit here (subreddit: and title: only)`);
    }
    if (!subs.length) bad.push('a Reddit query searches inside the offer\'s subreddits: use subreddit:name');
  } else if (source === 'web') {
    if (quotes) bad.push('the web query is a plain description: no quotes');
    if (/[()]/.test(text)) bad.push('the web query is a plain description: no parentheses');
    if (/\b(OR|AND|NOT)\b/.test(text)) bad.push('the web query is a plain description: no OR, AND or NOT');
    if (/(^|\s)-\w/.test(text)) bad.push('the web query is a plain description: no minus operators');
    if (/\b[a-z_]+:\S/i.test(text)) bad.push('the web query is a plain description: no operators');
    if (/\b(reddit|twitter|linkedin|quora|hacker news)\b/i.test(text)) bad.push('the web query names no other source: the router would send it to that source\'s seller, not the web search (the discussion sites are asked for by code)');
    if (words(text).length < 6) bad.push('describe the post to find in at least six words');
  } else {
    if (quotes) bad.push(`a ${source} query is key words: no quotes`);
    if (/[()]/.test(text) || /\b(OR|AND|NOT)\b/.test(text)) bad.push(`a ${source} query is key words: no parentheses, OR or AND`);
    if (ops.length || /(^|\s)-\w/.test(text)) bad.push(`a ${source} query is key words: no operators`);
    if (words(text).length > MAX_WORDS[source]) bad.push(`a ${source} query is ${MAX_WORDS[source]} words at most`);
  }
  return [...new Set(bad)];
}

// Normalize a stored query spec: string or {text, window?, sort?}.
export function normalizeQuerySpec(raw) {
  if (typeof raw === 'string') return { text: raw };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return {
      text: typeof raw.text === 'string' ? raw.text : '',
      ...(raw.window !== undefined && raw.window !== null && raw.window !== '' ? { window: String(raw.window).toLowerCase() } : {}),
      ...(raw.sort !== undefined && raw.sort !== null && raw.sort !== '' ? { sort: String(raw.sort).toLowerCase() } : {}),
    };
  }
  return null;
}

export function checkQueryOptions(source, { window = null, sort = null } = {}) {
  const bad = [];
  if (window !== undefined && window !== null && window !== '') {
    const w = String(window).toLowerCase();
    if (!WINDOWS.includes(w)) bad.push(`window must be one of ${WINDOWS.join(', ')}`);
  }
  if (sort !== undefined && sort !== null && sort !== '') {
    const s = String(sort).toLowerCase();
    const allowed = SORTS[source];
    if (!allowed) bad.push(`${source} does not support a sort option`);
    else if (!allowed.includes(s)) bad.push(`${source} sort must be one of ${allowed.join(', ')}`);
  }
  return bad;
}

export function checkQueryEntry(source, raw, offer = {}) {
  const spec = normalizeQuerySpec(raw);
  if (!spec) return ['query must be text or {text, window?, sort?}'];
  return [...new Set([...checkQuery(source, spec.text, offer), ...checkQueryOptions(source, spec)])];
}

// Every stored query of an offer, checked against that offer. `queries` is {source: text | {text, window?, sort?} | Array}.
export function checkQueries(queries, offer) {
  const bad = [];
  if (queries === undefined || queries === null) return bad;
  if (typeof queries !== 'object' || Array.isArray(queries)) return ['queries is an object of source to query or list of queries'];
  for (const [src, raw] of Object.entries(queries)) {
    const list = Array.isArray(raw) ? raw : [raw];
    if (Array.isArray(raw) && !raw.length) { bad.push(`${src}: query list is empty`); continue; }
    for (const item of list) for (const b of checkQueryEntry(src, item, offer)) bad.push(`${src}: ${b}`);
  }
  return bad;
}
