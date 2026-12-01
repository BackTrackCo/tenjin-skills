import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { FIX, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const bs = await import('../../skills/job-search/scripts/lib/boardsearch.mjs');
const { readJobIndex, INDEX_COLUMNS, hasZstd } = await import('../../skills/job-search/scripts/lib/jobindex.mjs');
const { normalizeUrl } = await import('../../skills/job-search/scripts/lib/dedupe.mjs');
const { stateDir } = await import('../../skills/job-search/scripts/lib/paths.mjs');

const IDX = path.join(FIX, 'boards-index');
const NOW = Date.parse('2026-12-01T10:00:00Z');
const DAYMS = 86400000;
const empty = { rules: [], lessons: [] };
const reset = () => { fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search'), { recursive: true, force: true }); };

// A fetch that serves the fixtures: the daily job files with range reads (HEAD for the size), the three CSV lists and board APIs.
function world({ codec = 'uncompressed', boards = {}, files = true, lists = true, delay = 0 } = {}) {
  const calls = [];
  const ranges = [];
  let inflight = 0;
  let maxInflight = 0;
  const res = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : ''), json: async () => (typeof body === 'string' ? JSON.parse(body) : body), arrayBuffer: async () => body });
  const f = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET' });
    const u = new URL(url);
    if (u.hostname === 'storage.stapply.ai') {
      const host = u.pathname.split('/')[3];
      const file = path.join(IDX, `${host}.${codec}.parquet`);
      if (!files || !fs.existsSync(file)) return res(404, '');
      const buf = fs.readFileSync(file);
      if (opts.method === 'HEAD') return res(200, '', { 'content-length': String(buf.length) });
      const m = /^bytes=(\d+)-(\d*)$/.exec((opts.headers || {}).range || '');
      if (!m) return res(200, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
      const start = Number(m[1]);
      const end = m[2] === '' ? buf.length : Math.min(Number(m[2]) + 1, buf.length);
      ranges.push([host, start, end]);
      const part = buf.subarray(start, end);
      return res(206, part.buffer.slice(part.byteOffset, part.byteOffset + part.length));
    }
    if (u.hostname === 'raw.githubusercontent.com') {
      const host = path.basename(u.pathname, '.csv');
      const file = path.join(IDX, 'lists', `${host}.csv`);
      return lists && fs.existsSync(file) ? res(200, fs.readFileSync(file, 'utf8')) : res(404, '');
    }
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    inflight--;
    const key = Object.keys(boards).sort((a, b) => b.length - a.length).find((k) => url.startsWith(k));
    if (!key) return res(404, '');
    return typeof boards[key] === 'number' ? res(boards[key], '') : res(200, boards[key]);
  };
  f.calls = calls;
  f.ranges = ranges;
  f.max = () => maxInflight;
  f.hosts = () => [...new Set(calls.map((c) => new URL(c.url).hostname))];
  return f;
}
const gh = (...args) => { const all = Object.assign({}, ...args.filter((a) => !Array.isArray(a))); const jobs = args.filter(Array.isArray); return { jobs: jobs.map(([id, title, loc, own = {}]) => { const extra = { ...all, ...own }; return { id, title, location: { name: loc }, content: `${title} text about figma`, first_published: '2026-11-20T00:00:00Z', company_name: extra.company || 'Acme' }; }) }; };
const ashby = (...jobs) => ({ jobs: jobs.map(([id, title, loc, extra = {}]) => ({ id, title, location: loc, isRemote: false, descriptionPlain: `${title} text`, publishedAt: '2026-11-20T00:00:00Z', ...extra })) });
const GH = 'https://boards-api.greenhouse.io/v1/boards/';
const AS = 'https://api.ashbyhq.com/posting-api/job-board/';
const LV = 'https://api.lever.co/v0/postings/';
const BOARDS = {
  [`${GH}acme`]: gh([101, 'Product Designer', 'Berlin, Germany'], [104, 'Backend Engineer', 'Berlin, Germany'], [105, 'Product Designer', 'Munich']),
  [`${GH}zeta`]: gh([202, 'Senior Product Designer', 'Berlin'], { company: 'Zeta Corp' }),
  [`${GH}remoteco`]: gh([405, 'Product Designer', 'Remote - US', { company: 'Remote Co' }], [406, 'Product Designer', 'Remote - Germany', { company: 'Remote Co' }]),
  [`${AS}linear`]: ashby(['aaaa-1', 'Product Designer', 'Berlin'], ['aaaa-9', 'Account Executive', 'Berlin']),
  [`${AS}paris`]: ashby(['bbbb-2', 'Product Designer', 'Paris, France']),
  [`${LV}1inch`]: [{ id: 'cccc-3', text: 'Product Designer', categories: { location: 'London' }, descriptionPlain: 'text', createdAt: Date.parse('2026-11-20') }],
};
const BOX = { title: ['designer'], place: ['berlin'], remote: false };
const sweep = (over = {}) => bs.runBoxSweep({ state: store.loadState(), profile: { watch: [] }, overlay: empty, words: BOX, fetch: over.fetch, now: NOW, ...over });

test('the reader takes only the index columns, by range, from a file with no compression', async () => {
  const f = world({ codec: 'uncompressed' });
  const r = await readJobIndex('ashby', { fetch: f });
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(Object.keys(r.rows[0]).sort(), ['company', 'country', 'location', 'posted', 'remote', 'stale', 'title', 'url']);
  assert.deepEqual(r.rows[0], { url: 'https://jobs.ashbyhq.com/linear/aaaa-1', title: 'Product Designer', company: 'Linear', location: 'Berlin', country: 'DE', remote: true, posted: '2026-11-20T10:00:00.000000+00:00', stale: false });
  assert.ok(f.ranges.length > 0 && f.calls.every((c) => c.method === 'HEAD' || c.url.endsWith('jobs.parquet')));
  assert.ok(INDEX_COLUMNS.includes('is_stale') && !INDEX_COLUMNS.includes('description'));
  assert.ok(r.bytes > 0 && r.requests > 0);
});

test('the reader decodes ZSTD pages with node:zlib where it exists, and says so in one reason where it does not', async (t) => {
  const f = world({ codec: 'zstd' });
  const off = await readJobIndex('lever', { fetch: f, zstd: false });
  assert.equal(off.ok, false);
  assert.match(off.reason, /no ZSTD/);
  const plain = await readJobIndex('lever', { fetch: world({ codec: 'uncompressed' }), zstd: false });
  assert.equal(plain.ok, true, 'a file with no compression reads on any Node');
  if (!hasZstd()) return t.skip('this Node has no ZSTD: only the fallback line is checked');
  const r = await readJobIndex('greenhouse', { fetch: f });
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 5);
  assert.equal(r.rows.find((x) => x.stale).company, 'Old Co');
});

test('the reader never throws: a missing file, a server with no range reads and a changed shape are reasons', async () => {
  assert.match((await readJobIndex('ashby', { fetch: world({ files: false }) })).reason, /ashby file could not be read/);
  assert.match((await readJobIndex('workable', { fetch: world() })).reason, /no index/);
  const noRange = async (url, o = {}) => { const w = world(); const r = await w(url, { ...o, headers: {} }); return r; };
  assert.match((await readJobIndex('ashby', { fetch: noRange })).reason, /range read|could not be read/);
});

test('the lists parse with quotes, drop a bad slug, and the board list is only a source', async () => {
  const rows = bs.parseCsv('name,slug,url\n"Zeta, Corp",zeta,https://x\r\nPlain,plain,https://y\n');
  assert.deepEqual(rows, [['name', 'slug', 'url'], ['Zeta, Corp', 'zeta', 'https://x'], ['Plain', 'plain', 'https://y']]);
  reset();
  const { lists, notes } = await bs.loadLists({ fetch: world(), now: NOW });
  assert.deepEqual(notes, []);
  assert.deepEqual(lists.greenhouse.map((r) => r[1]), ['acme', 'zeta', 'remoteco']);
  assert.equal(lists.greenhouse[1][0], 'Zeta, Corp');
});

test('rows of the file pick the boards: title word, place word, remote, a stale row out, a custom domain mapped by the list name', async () => {
  reset();
  const f = world();
  const { lists } = await bs.loadLists({ fetch: f, now: NOW });
  const idx = await bs.loadIndexes({ fetch: f, now: NOW });
  const sel = bs.selectBoards(idx.rows, lists, bs.parseWords(BOX));
  assert.deepEqual([...sel.boards.keys()].sort(), ['ashby:us:linear', 'greenhouse:us:acme', 'greenhouse:us:zeta']);
  assert.equal(sel.boards.get('greenhouse:us:zeta').name, 'Zeta Corp');
  assert.ok([...sel.boards.values()].every((b) => b.from === 'data'));
  const remote = bs.selectBoards(idx.rows, lists, bs.parseWords({ ...BOX, remote: true }));
  assert.ok(remote.boards.has('greenhouse:us:remoteco'), 'a remote row counts when remote is allowed');
  assert.ok(!sel.boards.has('greenhouse:us:remoteco'));
  assert.ok(![...remote.boards.keys()].includes('greenhouse:us:oldco'), 'a stale row never selects a board');
});

test('the words file needs a title word and says what is wrong', () => {
  assert.throws(() => bs.parseWords({ place: ['berlin'] }), /at least one title word/);
  assert.throws(() => bs.parseWords({ title: 'designer' }), /list of words/);
  assert.throws(() => bs.parseWords({ title: ['a'], perCompany: 0 }), /perCompany/);
  assert.throws(() => bs.parseWords([]), /one JSON object/);
  assert.deepEqual(bs.parseWords({ title: [' Designer ', 'designer'], remote: true }).title, ['designer']);
});

test('a sweep keeps only jobs that match, counts each board, and stores each job from its own board', async () => {
  reset();
  const f = world({ boards: BOARDS });
  const p = await sweep({ fetch: f });
  assert.deepEqual(p.jobs.map((j) => j.title).sort(), ['Product Designer', 'Product Designer', 'Senior Product Designer']);
  assert.ok(p.jobs.every((j) => j.board && j.sourceId && j.desc), 'each job carries the board text');
  const by = Object.fromEntries(p.counts.map((c) => [c.board, c]));
  assert.deepEqual([by['greenhouse:acme'].open, by['greenhouse:acme'].matched, by['greenhouse:acme'].kept], [3, 1, 1]);
  assert.equal(by['ashby:linear'].open, 2);
  assert.equal(by['ashby:linear'].kept, 1);
  assert.equal(p.boardsRead, 3);
  assert.equal(p.line, null);
  store.updateState((s) => bs.persistBox(s, p));
  const st = store.loadState();
  assert.equal(Object.keys(st.jobs).length, 3);
  assert.deepEqual(st.search.boards.map((b) => `${b.from}:${b.ats}:${b.token}`).sort(), ['data:ashby:linear', 'data:greenhouse:acme', 'data:greenhouse:zeta']);
  assert.ok(st.search.boards.every((b) => b.lastRead === p.at));
  assert.equal(st.search.lastBox.kept, 3);
  assert.equal(st.sweep.lastAt, null, 'the watched sweep clock is not touched');
});

test('a sweep makes no paid call: it reads only the data, the lists and the board hosts, and the profile watch list is unchanged', async () => {
  reset();
  const f = world({ boards: BOARDS });
  const profile = { watch: [{ name: 'Figma', ats: 'greenhouse', token: 'figma' }] };
  const before = JSON.stringify(profile);
  await sweep({ fetch: f, profile });
  assert.equal(JSON.stringify(profile), before);
  assert.deepEqual(f.hosts().sort(), ['api.ashbyhq.com', 'boards-api.greenhouse.io', 'raw.githubusercontent.com', 'storage.stapply.ai']);
  assert.ok(f.calls.every((c) => !/tenjin/i.test(c.url)));
});

test('a sweep reads ten boards at a time', async () => {
  reset();
  const picks = Array.from({ length: 25 }, (_, i) => ({ name: `Co ${i}`, ats: 'greenhouse', token: `co${i}`, region: 'us', from: 'model', lastRead: null }));
  const boards = Object.fromEntries(picks.map((b) => [`${GH}${b.token}`, gh([1, 'Product Designer', 'Berlin'], { company: b.name })]));
  const st = store.emptyState();
  st.search.boards = picks;
  const f = world({ boards, delay: 10 });
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: f, now: NOW });
  assert.equal(p.boardsRead, 25 + 0);
  assert.equal(f.max(), bs.READ_AT_ONCE);
  assert.equal(bs.READ_AT_ONCE, 10);
});

test('the model picks and the found boards are read although the file has no row for them', async () => {
  reset();
  const st = store.emptyState();
  st.search.boards = [
    { name: 'Pick Co', ats: 'greenhouse', token: 'pickco', region: 'us', from: 'model', lastRead: null },
    { name: 'Found Co', ats: 'ashby', token: 'foundco', region: 'us', from: 'found', lastRead: null },
    { name: 'Data Co', ats: 'ashby', token: 'dataco', region: 'us', from: 'data', lastRead: null },
  ];
  const f = world({ files: false, lists: false, boards: { [`${GH}pickco`]: gh([1, 'Product Designer', 'Berlin']), [`${AS}foundco`]: ashby(['x', 'Designer', 'Berlin']), [`${AS}dataco`]: ashby(['y', 'Designer', 'Berlin']) } });
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: f, now: NOW });
  assert.deepEqual(p.counts.map((c) => c.board).sort(), ['ashby:foundco', 'greenhouse:pickco'], 'a data board with no match is not read');
  assert.match(p.line, /^Board data is not whole: .*greenhouse board list.*ashby job file/);
  assert.equal((p.line.match(/\n/g) || []).length, 0, 'one line');
});

test('a missing or changed list or file goes on with the last good copy and says so in one line', async () => {
  reset();
  const f1 = world({ boards: BOARDS });
  await sweep({ fetch: f1 });
  const same = world({ boards: BOARDS });
  await sweep({ fetch: same, now: NOW + 3600000 });
  assert.equal(same.calls.filter((c) => c.url.includes('stapply') || c.url.includes('githubusercontent')).length, 0, 'at most one time a day');
  const down = world({ boards: BOARDS, files: false, lists: false });
  const p = await sweep({ fetch: down, now: NOW + 2 * DAYMS });
  assert.equal(p.jobs.length, 3, 'the copies still select the boards');
  assert.match(p.line, /using the copy from 2026-12-01/);
  // the list with another shape
  const shaped = world({ boards: BOARDS });
  const orig = shaped;
  const wrapped = async (url, o) => (url.endsWith('ashby.csv') ? { ok: true, status: 200, text: async () => 'title,id\nx,1\n', headers: { get: () => null } } : orig(url, o));
  const q = await sweep({ fetch: wrapped, now: NOW + 4 * DAYMS });
  assert.match(q.line, /ashby board list \(the columns changed/);
});

test('with no copy and no ZSTD the sweep reads the picks and the found boards, with one line', async () => {
  reset();
  const st = store.emptyState();
  st.search.boards = [{ name: 'Pick Co', ats: 'greenhouse', token: 'pickco', region: 'us', from: 'model', lastRead: null }];
  const f = world({ codec: 'zstd', boards: { [`${GH}pickco`]: gh([1, 'Product Designer', 'Berlin']) } });
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: f, now: NOW, readIndex: (h, o) => readJobIndex(h, { ...o, zstd: false }) });
  assert.deepEqual(p.counts.map((c) => c.board), ['greenhouse:pickco']);
  assert.equal(p.jobs.length, 1);
  assert.match(p.line, /no ZSTD/);
});

test('a sweep never removes a job that the skill has, and a job that left its board is not closed by it', async () => {
  reset();
  store.updateState((s) => { s.jobs.keep = mkJob({ key: 'keep', status: 'applied', board: 'greenhouse:acme', sourceId: '999' }); s.jobs.stale = mkJob({ key: 'stale', board: 'greenhouse:acme', sourceId: '998' }); });
  const f = world({ boards: BOARDS });
  const p = await sweep({ fetch: f });
  store.updateState((s) => bs.persistBox(s, p));
  const st = store.loadState();
  assert.equal(st.jobs.keep.status, 'applied');
  assert.equal(st.jobs.stale.status, 'new');
  assert.equal(Object.keys(st.jobs).length, 5);
  assert.equal(p.closedKeys, undefined);
});

test('remote knows the country, the text filter reads the posting, and perCompany limits the matches', async () => {
  reset();
  const boards = {
    [`${GH}remoteco`]: gh([405, 'Product Designer', 'Remote - US', { company: 'Remote Co' }], [406, 'Product Designer', 'Remote - Germany', { company: 'Remote Co' }]),
    [`${AS}linear`]: ashby(['a1', 'Product Designer', 'Remote', { isRemote: true, address: { postalAddress: { addressCountry: 'Germany' } } }], ['a2', 'Product Designer', 'Remote', { isRemote: true, address: { postalAddress: { addressCountry: 'United States' } } }], ['a3', 'Product Designer', 'Remote', { isRemote: true }]),
  };
  const st = store.emptyState();
  st.search.boards = [{ name: 'Remote Co', ats: 'greenhouse', token: 'remoteco', region: 'us', from: 'model', lastRead: null }, { name: 'Linear', ats: 'ashby', token: 'linear', region: 'us', from: 'model', lastRead: null }];
  const run = (words) => bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words, fetch: world({ boards, files: false, lists: false }), now: NOW });
  const base = { title: ['designer'], place: ['nowhere'], remote: true };
  const all = await run(base);
  assert.equal(all.jobs.length, 5, 'with no country, every remote job counts');
  const de = await run({ ...base, countries: ['DE', 'Germany'] });
  const ids = de.jobs.map((j) => j.sourceId).sort();
  assert.deepEqual(ids, ['405', '406', 'a1', 'a3'], 'a remote job of another country (a2) is out, and a job with no country stays');
  const noRemote = await run({ ...base, remote: false });
  assert.equal(noRemote.jobs.length, 0);
  const text = await run({ ...base, text: ['figma'] });
  assert.deepEqual(text.jobs.map((j) => j.sourceId).sort(), ['405', '406'], 'only the Greenhouse text holds the word');
  const textGh = await run({ ...base, countries: ['US'], text: ['text about'] });
  assert.ok(textGh.jobs.some((j) => j.sourceId === '405'));
  const per = await run({ ...base, perCompany: 1 });
  assert.deepEqual(per.counts.map((c) => c.kept).sort(), [1, 1]);
});

test('a recruiter board is marked in the job warnings, and the names are data in one place', async () => {
  reset();
  const st = store.emptyState();
  st.search.boards = [{ name: 'Jobgether', ats: 'lever', token: 'jobgether', region: 'us', from: 'model', lastRead: null }];
  const f = world({ files: false, lists: false, boards: { [`${LV}jobgether`]: [{ id: 'r1', text: 'Product Designer', categories: { location: 'Berlin' }, descriptionPlain: 'text', createdAt: Date.parse('2026-11-20'), workplaceType: 'remote' }] } });
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: f, now: NOW });
  assert.equal(p.counts[0].recruiter, true);
  assert.match(p.jobs[0].warnings.join(' '), /recruiter board/);
  assert.equal(bs.isRecruiter('clera', ''), true);
  assert.equal(bs.isRecruiter('acme', 'Acme'), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(FIX, '..', '..', '..', 'skills', 'job-search', 'graph.json'), 'utf8')).recruiterBoards, ['clera', 'jobgether']);
});

test('the short show line has pay, place and work mode', () => {
  const line = bs.showLine({ title: 'Product Designer', company: 'Acme', city: 'Berlin', region: '', country: 'DE', remote: true, salary: '60-70k EUR', key: 'k1' });
  assert.equal(line, 'Product Designer | Acme | Berlin, DE | remote | 60-70k EUR | k1');
  assert.equal(bs.showLine({ title: 'T', company: 'C', city: '', country: '', remote: false, key: 'k' }), 'T | C | no place named | not remote | no pay shown | k');
});

test('J boards add finds a board by the guess, then by the name, and lists a name with no board', async () => {
  const f = world({ boards: { [`${AS}linear`]: ashby(['a', 'T', 'X']), [`${GH}acme`]: gh([1, 'T', 'X'], { company: 'Acme' }), [`${LV}acme`]: [{ id: 'q', text: 'T', categories: {}, descriptionPlain: 'x' }] } });
  const st = store.emptyState();
  const r = await bs.addBoards([{ name: 'Linear', board: 'ashby:linear' }, { name: 'Linear Again', board: 'https://jobs.ashbyhq.com/linear' }, { name: 'Acme', board: 'ashby:nope' }, 'Nobody Inc', { name: 'Nobody Two', board: 'greenhouse:' }], st, { fetch: f });
  assert.deepEqual(r.added.map((a) => a.board), ['ashby:linear', 'greenhouse:acme']);
  assert.deepEqual(r.already.map((a) => a.name), ['Linear Again']);
  assert.deepEqual(r.noBoard.map((n) => n.name), ['Nobody Inc', 'Nobody Two']);
  assert.ok(r.noBoard.every((n) => n.why));
  assert.ok(st.search.boards.every((b) => b.from === 'model'));
});

test('J boards add says when two boards could be the company', async () => {
  const f = world({ boards: { [`${GH}acme`]: gh([1, 'T', 'X'], { company: 'Other Name' }), [`${LV}acme`]: [{ id: 'q', text: 'T', categories: {}, descriptionPlain: 'x' }] } });
  const r = await bs.addBoards(['Acme'], store.emptyState(), { fetch: f });
  assert.equal(r.added.length, 0);
  assert.match(r.noBoard[0].why, /more than one/);
});

test('J boards read takes one job by its link, live from its board', async () => {
  reset();
  const f = world({ boards: BOARDS });
  const ok = await bs.readOne('https://boards.greenhouse.io/acme/jobs/101', { fetch: f });
  assert.equal(ok.job.title, 'Product Designer');
  const gone = await bs.readOne('https://boards.greenhouse.io/acme/jobs/555', { fetch: f });
  assert.equal(gone.closed, true);
  assert.match((await bs.readOne('https://example.com/x', { fetch: f })).line, /not a Greenhouse, Lever or Ashby job link/);
  assert.match((await bs.readOne('https://boards.greenhouse.io/acme', { fetch: f })).line, /no job/);
  assert.match((await bs.readOne('https://boards.greenhouse.io/nobody/jobs/1', { fetch: f })).line, /did not answer/);
  const stored = store.updateState((s) => bs.storeOne(s, ok.job, { profile: {}, overlay: empty, now: NOW }));
  assert.equal(stored.added, 1);
  assert.ok(store.loadState().jobs[normalizeUrl(ok.job.url)]);
});

test('a board joins the list as found when a job is found on it', () => {
  const st = store.emptyState();
  bs.noteFoundBoards(st, [mkJob({ company: 'Found Co', employerPosting: { system: 'ashby', token: 'foundco', url: 'https://jobs.ashbyhq.com/foundco/1' } }), mkJob({ employerPosting: null, board: 'lever:leverco', company: 'Lever Co' }), mkJob({ employerPosting: null, board: '', company: 'No Board' })]);
  assert.deepEqual(st.search.boards.map((b) => `${b.from}:${b.ats}:${b.token}`), ['found:ashby:foundco', 'found:lever:leverco']);
  bs.noteFoundBoards(st, [mkJob({ employerPosting: { system: 'ashby', token: 'foundco', url: 'x' } })]);
  assert.equal(st.search.boards.length, 2);
});

test('an ingested job on a board puts the board on the list', async () => {
  reset();
  const { persistIngest } = await import('../../skills/job-search/scripts/lib/ingest.mjs');
  const job = mkJob({ company: 'Ingest Co', employerPosting: { system: 'greenhouse', token: 'ingestco', jobId: '7', url: 'https://boards.greenhouse.io/ingestco/jobs/7', source: 'apply_link', confidence: 'exact', checkedAt: new Date(NOW).toISOString() } });
  persistIngest({ jobs: [job], held: [], posts: [], need: 'web_search', droppedItems: [] }, NOW);
  assert.deepEqual(store.loadState().search.boards.map((b) => `${b.from}:${b.token}`), ['found:ingestco']);
});

test('the commands refuse a missing file and an empty list, and list reads the state', () => {
  const h = tmpHome();
  assert.equal(runJobs(h, ['boards', 'sweep']).code, 2);
  assert.match(runJobs(h, ['boards', 'sweep']).json.error, /--words/);
  assert.equal(runJobs(h, ['boards', 'add']).code, 2);
  const bad = path.join(h, 'w.json');
  fs.writeFileSync(bad, JSON.stringify({ place: ['berlin'] }));
  const r = runJobs(h, ['boards', 'sweep', '--words', bad]);
  assert.equal(r.code, 2);
  assert.match(r.json.error, /title word/);
  fs.writeFileSync(bad, '[]');
  assert.match(runJobs(h, ['boards', 'add', '--file', bad]).json.error, /non-empty/);
  assert.equal(runJobs(h, ['boards', 'read']).code, 2);
  assert.deepEqual(runJobs(h, ['boards', 'list']).json, { boards: 0, by: {}, picks: [] });
  assert.equal(runJobs(h, ['boards', 'nope']).code, 2);
});

test('on the ZSTD files the sweep uses the file where Node has ZSTD, and falls back with one line where it does not', async () => {
  reset();
  const st = store.emptyState();
  st.search.boards = [{ name: 'Pick Co', ats: 'greenhouse', token: 'pickco', region: 'us', from: 'model', lastRead: null }];
  const boards = { ...BOARDS, [`${GH}pickco`]: gh([1, 'Product Designer', 'Berlin']) };
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: world({ codec: 'zstd', boards }), now: NOW });
  if (hasZstd()) {
    assert.equal(p.line, null);
    assert.equal(p.counts.length, 4, 'three boards from the file, and the pick');
  } else {
    assert.match(p.line, /Board data is not whole: .*no ZSTD/);
    assert.deepEqual(p.counts.map((c) => c.board), ['greenhouse:pickco']);
  }
  assert.ok(p.jobs.length >= 1);
});
