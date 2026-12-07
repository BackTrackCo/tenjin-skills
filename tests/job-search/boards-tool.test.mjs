import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { FIX, mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const jobsCli = await import('../../skills/job-search/scripts/jobs.mjs');
const bs = await import('../../skills/job-search/scripts/lib/boardsearch.mjs');
const { readJobIndex, INDEX_COLUMNS, hasZstd } = await import('../../skills/job-search/scripts/lib/jobindex.mjs');
const boardsLib = await import('../../skills/job-search/scripts/lib/boards.mjs');
const { normalizeUrl } = await import('../../skills/job-search/scripts/lib/dedupe.mjs');
const { stateDir } = await import('../../skills/job-search/scripts/lib/paths.mjs');
const { screenJob } = await import('../../skills/job-search/scripts/lib/verify.mjs');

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
const keep = (part) => store.updateState((s) => bs.persistBox(s, part));
const sweep = (over = {}) => bs.runBoxSweep({ state: store.loadState(), profile: { watch: [] }, overlay: empty, words: BOX, fetch: over.fetch, now: NOW, zstd: true, ...over });

// The byte ranges of the description column of a fixture file, from its own footer.
async function descriptionRanges(host, codec) {
  const { parquetMetadataAsync } = await import('../../skills/job-search/scripts/lib/vendor/hyparquet/index.js');
  const buf = fs.readFileSync(path.join(IDX, `${host}.${codec}.parquet`));
  const file = { byteLength: buf.length, slice: async (a, b) => buf.buffer.slice(buf.byteOffset + a, buf.byteOffset + (b ?? buf.length)) };
  const md = await parquetMetadataAsync(file);
  return { size: buf.length, ranges: md.row_groups.map((g) => { const c = g.columns.find((x) => x.meta_data.path_in_schema[0] === 'description').meta_data; const start = Number(c.dictionary_page_offset ?? c.data_page_offset); return [start, start + Number(c.total_compressed_size)]; }) };
}

test('the reader takes only the index columns, by range, and never the description chunks', async () => {
  const f = world({ codec: 'uncompressed' });
  const r = await readJobIndex('ashby', { fetch: f, footerFetch: 512 });
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(Object.keys(r.rows[0]).sort(), ['company', 'country', 'location', 'posted', 'remote', 'stale', 'title', 'url']);
  assert.deepEqual(r.rows[0], { url: 'https://jobs.ashbyhq.com/linear/aaaa-1', title: 'Product Designer', company: 'Linear', location: 'Berlin', country: 'DE', remote: true, posted: '2026-11-20T10:00:00.000000+00:00', stale: false });
  assert.ok(f.ranges.length > 0 && f.calls.every((c) => c.method === 'HEAD' || c.url.endsWith('jobs.parquet')));
  assert.ok(INDEX_COLUMNS.includes('is_stale') && !INDEX_COLUMNS.includes('description'));
  assert.ok(r.bytes > 0 && r.requests > 0);
});

test('the bytes that the reader fetches are far below the file size, and no range touches a description chunk', async () => {
  for (const [host, codec] of [['greenhouse', 'uncompressed'], ['ashby', 'uncompressed'], ['lever', 'uncompressed'], ['greenhouse', 'zstd']]) {
    if (codec === 'zstd' && !hasZstd()) continue;
    const f = world({ codec });
    const { size, ranges } = await descriptionRanges(host, codec);
    const r = await readJobIndex(host, { fetch: f, footerFetch: 512 });
    assert.equal(r.ok, true, `${host} ${codec}`);
    assert.ok(ranges.every(([a, b]) => b - a > 8192), 'each description chunk is above the 8 KB gap limit of the reader');
    assert.ok(r.bytes < size / 4, `${host} ${codec}: ${r.bytes} of ${size} bytes`);
    for (const [h, s, e] of f.ranges) if (h === host) for (const [a, b] of ranges) assert.ok(e <= a || s >= b, `${host} ${codec}: range ${s}-${e} covers a description chunk ${a}-${b}`);
  }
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
  const idx = await bs.loadIndexes({ fetch: f, now: NOW, zstd: true });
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
  const p = await sweep({ fetch: f, onBatch: keep });
  assert.deepEqual(p.jobs.map((j) => j.title).sort(), ['Product Designer', 'Product Designer', 'Senior Product Designer']);
  assert.ok(p.jobs.every((j) => j.board && j.sourceId && j.desc), 'each job carries the board text');
  const by = Object.fromEntries(p.counts.map((c) => [c.board, c]));
  assert.deepEqual([by['greenhouse:acme'].open, by['greenhouse:acme'].matched, by['greenhouse:acme'].kept], [3, 1, 1]);
  assert.equal(by['ashby:linear'].open, 2);
  assert.equal(by['ashby:linear'].kept, 1);
  assert.equal(p.boardsRead, 3);
  assert.equal(p.line, null);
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
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: f, now: NOW, zstd: true });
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
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: f, now: NOW, zstd: true });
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
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: f, now: NOW, zstd: false });
  assert.deepEqual(p.counts.map((c) => c.board), ['greenhouse:pickco']);
  assert.equal(f.calls.filter((c) => c.url.includes('stapply')).length, 0, 'no request for the job files at all');
  assert.equal(p.jobs.length, 1);
  assert.match(p.line, /no ZSTD/);
});

test('a sweep never removes a job that the skill has, and a job that left its board is not closed by it', async () => {
  reset();
  store.updateState((s) => { s.jobs.keep = mkJob({ key: 'keep', status: 'applied', board: 'greenhouse:acme', sourceId: '999' }); s.jobs.stale = mkJob({ key: 'stale', board: 'greenhouse:acme', sourceId: '998' }); });
  const f = world({ boards: BOARDS });
  const p = await sweep({ fetch: f, onBatch: keep });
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
  const run = (words) => bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words, fetch: world({ boards, files: false, lists: false }), now: NOW, zstd: true });
  const base = { title: ['designer'], place: ['nowhere'], remote: true };
  const all = await run(base);
  assert.equal(all.jobs.length, 5, 'with no country, every remote job counts');
  const de = await run({ ...base, countries: ['DE', 'Germany'] });
  const ids = de.jobs.map((j) => j.sourceId).sort();
  assert.deepEqual(ids, ['406', 'a1', 'a3'], 'a remote job of another country (a2) is out, "Remote - US" with no country field is out by its place text, and a job whose place names no place stays');
  assert.equal(de.countryOut, 2, 'the sweep says how many jobs the country rule left out');
  const noRemote = await run({ ...base, remote: false });
  assert.equal(noRemote.jobs.length, 0);
  const text = await run({ ...base, text: ['figma'] });
  assert.deepEqual(text.jobs.map((j) => j.sourceId).sort(), ['405', '406'], 'only the Greenhouse text holds the word');
  const textGh = await run({ ...base, countries: ['US'], text: ['text about'] });
  assert.ok(textGh.jobs.some((j) => j.sourceId === '405'));
  const per = await run({ ...base, perCompany: 1 });
  assert.deepEqual(per.counts.map((c) => c.kept).sort(), [1, 1]);
});

test('a demo board and a demo job are never read into the state: a listed board, a leverdemo token and a DEMO JOB title', async () => {
  reset();
  const fake = JSON.parse(fs.readFileSync(path.join(FIX, 'fake-boards.json'), 'utf8'));
  const st = store.emptyState();
  const b = (ats, token) => ({ name: token, ats, token, region: 'us', from: 'found', lastRead: null });
  st.search.boards = [b('lever', 'leverdemo-8'), b('lever', 'leverdemo'), b('greenhouse', 'olympicagency'), b('greenhouse', 'acme')];
  // the real demo job of Greenhouse's demo board, served on a board that is on no list: its title alone keeps it out
  const acme = { jobs: [...fake['greenhouse:olympicagency'].jobs, ...gh([104, 'Backend Engineer', 'Berlin, Germany']).jobs] };
  const f = world({ files: false, lists: false, boards: { [`${LV}leverdemo-8`]: fake['lever:leverdemo-8'], [`${LV}leverdemo`]: fake['lever:leverdemo'], [`${GH}olympicagency`]: fake['greenhouse:olympicagency'], [`${GH}acme`]: acme } });
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: { title: ['engineer', 'director'] }, fetch: f, now: NOW, zstd: true });
  assert.deepEqual(p.jobs.map((j) => j.title), ['Backend Engineer']);
  assert.equal(p.boardsAsked, 1, 'a demo board is not read');
  assert.ok(!f.calls.some((c) => /leverdemo|olympicagency/.test(c.url)));
});

test('a board of paid studies is not read, and a job of a recruiting agency carries the recruiter warning', async () => {
  reset();
  const fake = JSON.parse(fs.readFileSync(path.join(FIX, 'fake-boards.json'), 'utf8'));
  const st = store.emptyState();
  st.search.boards = [{ name: 'Prolific', ats: 'greenhouse', token: 'prolificacademicltd', region: 'us', from: 'found', lastRead: null }, { name: 'hirehire', ats: 'ashby', token: 'hirehire', region: 'us', from: 'found', lastRead: null }];
  const f = world({ files: false, lists: false, boards: { [`${GH}prolificacademicltd`]: fake['greenhouse:prolificacademicltd'], [`${AS}hirehire`]: fake['ashby:hirehire'] } });
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: { title: ['accountant', 'designer'] }, fetch: f, now: NOW, zstd: true });
  assert.deepEqual(p.jobs.map((j) => j.title), ['Senior Staff Product Designer - AI | Deel'], 'no paid study');
  assert.ok(!f.calls.some((c) => /prolificacademicltd/.test(c.url)));
  assert.match(p.jobs[0].warnings.join(' '), /recruiter board/);
  assert.equal(p.counts[0].recruiter, true);
});

test('a recruiter board is marked in the job warnings, and the names are data in one place', async () => {
  reset();
  const st = store.emptyState();
  st.search.boards = [{ name: 'Jobgether', ats: 'lever', token: 'jobgether', region: 'us', from: 'model', lastRead: null }];
  const f = world({ files: false, lists: false, boards: { [`${LV}jobgether`]: [{ id: 'r1', text: 'Product Designer', categories: { location: 'Berlin' }, descriptionPlain: 'text', createdAt: Date.parse('2026-11-20'), workplaceType: 'remote' }] } });
  const p = await bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: f, now: NOW, zstd: true });
  assert.equal(p.counts[0].recruiter, true);
  assert.match(p.jobs[0].warnings.join(' '), /recruiter board/);
  assert.equal(bs.isRecruiter('clera', ''), true);
  assert.equal(bs.isRecruiter('acme', 'Acme'), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(FIX, '..', '..', '..', 'skills', 'job-search', 'graph.json'), 'utf8')).recruiterBoards, ['clera', 'jobgether', 'hirehire']);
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

// ---- fixes after the review of the first build ----------------------------------------------------------------------------------
const LVEU = 'https://api.eu.lever.co/v0/postings/';
const leverJob = (id, text, over = {}) => ({ id, text, categories: { location: over.loc || 'Zurich' }, descriptionPlain: over.desc || 'text', createdAt: Date.parse('2026-11-20'), country: over.country, workplaceType: over.remote ? 'remote' : undefined });
// Runs one `J boards` command in this process with a fetch of our own, and returns what it printed.
async function cliSearch(args, flags, f) {
  const realFetch = globalThis.fetch;
  const realWrite = process.stdout.write.bind(process.stdout);
  let text = '';
  globalThis.fetch = f;
  process.stdout.write = (c) => { text += c; return true; };
  try { await jobsCli.commands.search(args, flags); } finally { globalThis.fetch = realFetch; process.stdout.write = realWrite; }
  process.exitCode = 0;
  return { json: JSON.parse(text) };
}
async function cli(args, flags, f) {
  const realFetch = globalThis.fetch;
  const realWrite = process.stdout.write.bind(process.stdout);
  let text = '';
  globalThis.fetch = f;
  process.stdout.write = (c) => { text += c; return true; };
  try { await jobsCli.commands.boards(args, flags); } finally { globalThis.fetch = realFetch; process.stdout.write = realWrite; }
  const code = process.exitCode || 0;
  process.exitCode = 0;
  return { code, json: JSON.parse(text) };
}
const writeJson = (name, v) => { const file = path.join(process.env.TENJIN_SKILLS_DIR, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); return file; };

test('an EU Lever row is read on the EU API, and Greenhouse is always read on the US API', async () => {
  reset();
  assert.equal(bs.apiRegion('lever', 'eu'), 'eu');
  assert.equal(bs.apiRegion('lever', 'us'), 'us');
  assert.equal(bs.apiRegion('greenhouse', 'eu'), 'us');
  assert.equal(bs.apiRegion('ashby', 'eu'), 'us');
  const f = world({ boards: { [`${LVEU}aavelabs`]: [leverJob('dddd-4', 'Product Designer')], 'https://api.lever.co/v0/postings/aavelabs': 404 } });
  const p = await sweep({ fetch: f, words: { title: ['designer'], place: ['zurich'] } });
  assert.deepEqual(p.counts.map((c) => c.board), ['lever:aavelabs']);
  assert.equal(p.unread.length, 0);
  assert.ok(f.calls.some((c) => c.url.startsWith(LVEU)) && !f.calls.some((c) => c.url.startsWith('https://api.lever.co/v0/postings/aavelabs')));
  assert.ok(!f.calls.some((c) => c.url.includes('boards-api.eu.greenhouse.io')));
});

test('J boards add keeps the EU region of a Lever board, J boards read takes an EU Greenhouse link, and a sweep reads the added EU board', async () => {
  reset();
  const f = world({ boards: { ...BOARDS, [`${LVEU}aavelabs`]: [leverJob('dddd-4', 'Product Designer')], 'https://api.lever.co/v0/postings/aavelabs': 404 } });
  const file = writeJson('add.json', [{ name: 'Aave Labs', board: 'https://jobs.eu.lever.co/aavelabs' }, { name: 'Acme EU', board: 'https://job-boards.eu.greenhouse.io/acme' }]);
  const added = await cli(['add'], { file }, f);
  assert.equal(added.code, 0);
  assert.deepEqual(added.json.added, [{ name: 'Aave Labs', board: 'lever:aavelabs' }, { name: 'Acme EU', board: 'greenhouse:acme' }]);
  assert.deepEqual(store.loadState().search.boards.map((b) => `${b.ats}:${b.region}:${b.token}:${b.from}`), ['lever:eu:aavelabs:model', 'greenhouse:us:acme:model']);
  const wordsFile = writeJson('w.json', { title: ['designer'], place: ['zurich'] });
  const sw = await cli(['sweep'], { words: wordsFile, show: true }, f);
  assert.equal(sw.json.read, 2);
  assert.equal(sw.json.unread.count, 0);
  assert.ok(sw.json.jobs.some((l) => l.includes('Aave Labs') || l.includes('aavelabs') || l.startsWith('Product Designer')));
  const rd = await cli(['read', 'https://job-boards.eu.greenhouse.io/acme/jobs/101'], {}, f);
  assert.equal(rd.json.open, 'yes');
  assert.equal(rd.json.added, 1);
  assert.equal(rd.json.job.title, 'Product Designer');
  assert.equal(rd.json.job.text, undefined, 'the posting text stays out of stdout, so a long posting never hides the result');
  assert.ok(rd.json.job.chars > 0, 'stdout gives the length of the stored text');
});

test('a found EU Lever board keeps its region', () => {
  const st = store.emptyState();
  bs.noteFoundBoards(st, [mkJob({ company: 'Aave Labs', employerPosting: { system: 'lever', token: 'aavelabs', url: 'https://jobs.eu.lever.co/aavelabs/dddd-4' } }), mkJob({ company: 'Eu Gh', employerPosting: { system: 'greenhouse', token: 'eugh', url: 'https://job-boards.eu.greenhouse.io/eugh/jobs/1' } })]);
  assert.deepEqual(st.search.boards.map((b) => `${b.ats}:${b.region}:${b.token}`), ['lever:eu:aavelabs', 'greenhouse:us:eugh']);
});

test('J boards read gives a Lever job the board name from the list, when the board is known', async () => {
  reset();
  const f = world({ boards: { [`${LV}leverco`]: [leverJob('l1', 'Product Designer')] } });
  const st = store.emptyState();
  st.search.boards = [{ name: 'Lever Co Real', ats: 'lever', token: 'leverco', region: 'us', from: 'model', lastRead: null }];
  const known = await bs.readOne('https://jobs.lever.co/leverco/l1', { fetch: f, boards: st.search.boards });
  assert.equal(known.job.company, 'Lever Co Real');
  const unknown = await bs.readOne('https://jobs.lever.co/leverco/l1', { fetch: f });
  assert.equal(unknown.job.company, 'leverco');
});

test('the country filter compares a code whole and a name as whole words', () => {
  const w = (countries) => bs.parseWords({ title: ['designer'], place: ['nowhere'], remote: true, countries });
  const job = (country) => ({ title: 'Designer', city: '', region: '', country, remote: true });
  const us = w(['US', 'United States']);
  for (const c of ['US', 'United States', 'United States of America', '']) assert.equal(bs.jobMatches(job(c), us), true, c || 'no country');
  for (const c of ['ES', 'IT', 'AT', 'IN', 'DE', 'Spain']) assert.equal(bs.jobMatches(job(c), us), false, c);
  const gb = w(['GB', 'United Kingdom']);
  assert.equal(bs.jobMatches(job('GB'), gb), true);
  for (const c of ['IN', 'ES', 'US']) assert.equal(bs.jobMatches(job(c), gb), false, c);
});

test('the text filter reads the whole posting, and the state keeps the whole posting with no second copy', async () => {
  reset();
  const long = `${'start words '.repeat(1000)} we use figmaword every day ${'end words '.repeat(1100)}`;
  const st = store.emptyState();
  st.search.boards = [{ name: 'Long Co', ats: 'greenhouse', token: 'longco', region: 'us', from: 'model', lastRead: null }];
  const board = { jobs: [{ id: 9, title: 'Product Designer', location: { name: 'Berlin' }, content: long, first_published: '2026-11-20T00:00:00Z', company_name: 'Long Co' }] };
  const run = (text) => bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: { ...BOX, text }, fetch: world({ files: false, lists: false, boards: { [`${GH}longco`]: board } }), now: NOW, onBatch: keep });
  assert.equal((await run(['nothere'])).jobs.length, 0);
  reset();
  const p = await run(['figmaword']);
  assert.equal(p.jobs.length, 1);
  assert.ok(p.jobs[0].desc.includes('figmaword') && p.jobs[0].desc.length > 22000, 'the stored text is the whole posting');
});

test('with no place words, remote keeps only remote jobs and countries applies to them; with neither, any place stays', async () => {
  const w = (o) => bs.parseWords({ title: ['designer'], ...o });
  const onsite = { title: 'Designer', city: 'Munich', region: '', country: 'DE', remote: false };
  const remoteDe = { title: 'Designer', city: '', region: '', country: 'DE', remote: true };
  const remoteUs = { ...remoteDe, country: 'US' };
  const box = w({ remote: true, countries: ['DE', 'Germany'] });
  assert.deepEqual([onsite, remoteDe, remoteUs].map((j) => bs.jobMatches(j, box)), [false, true, false]);
  assert.deepEqual([onsite, remoteDe, remoteUs].map((j) => bs.jobMatches(j, w({}))), [true, true, true]);
  const row = (o) => ({ title: 'Designer', company: 'C', location: 'Munich', country: 'DE', remote: false, stale: false, ...o });
  assert.equal(bs.rowMatches(row({}), box), false);
  assert.equal(bs.rowMatches(row({ remote: true }), box), true);
  assert.equal(bs.rowMatches(row({ location: 'Remote - Germany' }), box), true);
  assert.equal(bs.rowMatches(row({}), w({})), true);
  reset();
  const f = world();
  const { lists } = await bs.loadLists({ fetch: f, now: NOW });
  const idx = await bs.loadIndexes({ fetch: f, now: NOW, zstd: true });
  const sel = bs.selectBoards(idx.rows, lists, w({ remote: true }));
  assert.deepEqual([...sel.boards.keys()].sort(), ['ashby:us:linear', 'greenhouse:us:remoteco']);
});

test('a sweep stores after each batch of boards, and a read that throws keeps the first batch', async () => {
  reset();
  const picks = Array.from({ length: 25 }, (_, i) => ({ name: `Co ${i}`, ats: 'greenhouse', token: `co${i}`, region: 'us', from: 'model', lastRead: null }));
  const boards = Object.fromEntries(picks.map((b) => [`${GH}${b.token}`, gh([1, 'Product Designer', 'Berlin'], { company: b.name })]));
  boards[`${GH}co15`] = { jobs: [null] };
  const st = store.emptyState();
  st.search.boards = picks;
  const stored = [];
  await assert.rejects(bs.runBoxSweep({ state: st, profile: {}, overlay: empty, words: BOX, fetch: world({ files: false, lists: false, boards }), now: NOW, batchSize: 10, onBatch: (part) => { stored.push(part.jobs.length); keep(part); } }));
  assert.deepEqual(stored, [10]);
  assert.equal(Object.keys(store.loadState().jobs).length, 10);
  assert.equal(bs.STORE_BATCH, 50);
});

test('the sweep output lists only the boards with a match, counts the others, and shortens the unread list', async () => {
  reset();
  const picks = Array.from({ length: 12 }, (_, i) => ({ name: `Co ${i}`, ats: 'greenhouse', token: `co${i}`, region: 'us', from: 'model', lastRead: null }));
  const boards = Object.fromEntries(picks.map((b, i) => [`${GH}${b.token}`, i < 3 ? gh([1, 'Product Designer', 'Berlin'], { company: b.name }) : i < 5 ? gh([1, 'Chef', 'Berlin']) : 500]));
  const st = store.loadState();
  st.search.boards = picks;
  store.updateState((s) => { s.search.boards = picks; });
  const wordsFile = writeJson('w2.json', BOX);
  const r = await cli(['sweep'], { words: wordsFile }, world({ files: false, lists: false, boards }));
  assert.equal(r.code, 0);
  assert.equal(r.json.boards.length, 3);
  assert.equal(r.json.boardsWithNoMatch, 2);
  assert.equal(r.json.unread.count, 7);
  assert.equal(r.json.unread.first.length, 5);
  assert.equal(r.json.unmappedRows, 0);
  assert.equal(r.json.kept, 3);
  assert.equal(r.json.added, 3);
});

test('a failed list or file is tried again after a few minutes, every run says so, and a Node with no ZSTD makes no request for the files', async () => {
  reset();
  const down = world({ boards: BOARDS, files: false, lists: false });
  const first = await sweep({ fetch: down });
  assert.match(first.line, /board list \(http 404\), no copy yet/);
  assert.match(first.line, /job file \(.*http 404.*\), no copy/);
  const n = down.calls.length;
  const soon = await sweep({ fetch: down, now: NOW + 5 * 60000 });
  assert.equal(down.calls.length, n, 'no new request inside the retry time');
  assert.match(soon.line, /board list \(http 404\)/, 'a run that only uses the old state says so too');
  const later = world({ boards: BOARDS });
  const ok = await sweep({ fetch: later, now: NOW + bs.RETRY_AFTER_MS + 60000 });
  assert.equal(ok.line, null);
  assert.equal(ok.jobs.length, 3);
  assert.equal(bs.RETRY_AFTER_MS, 600000);
  // no ZSTD: no request for any file, and each run says so
  reset();
  const z = world({ codec: 'zstd', boards: BOARDS });
  const a = await sweep({ fetch: z, zstd: false });
  const b = await sweep({ fetch: z, zstd: false, now: NOW + 1000 });
  assert.equal(z.calls.filter((c) => c.url.includes('stapply')).length, 0);
  assert.match(a.line, /no ZSTD/);
  assert.match(b.line, /no ZSTD/);
});

test('a body read error of a list does not stop the sweep, and the index copy is written whole', async () => {
  reset();
  const f = world({ boards: BOARDS });
  const broken = async (url, o) => {
    if (url.endsWith('lever.csv')) return { ok: true, status: 200, text: async () => { throw new Error('socket closed'); }, headers: { get: () => null } };
    return f(url, o);
  };
  const p = await sweep({ fetch: broken });
  assert.match(p.line, /lever board list \(the list could not be read: socket closed\)/);
  assert.equal(p.jobs.length, 3);
  const left = fs.readdirSync(stateDir()).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(left, []);
  assert.ok(fs.existsSync(path.join(stateDir(), 'board-index-ashby.json.gz')));
});

test('J boards sweep at the command level: it prints the counts and stores the jobs', async () => {
  reset();
  const f = world({ boards: BOARDS });
  await bs.loadLists({ fetch: f, now: Date.now() });
  await bs.loadIndexes({ fetch: f, now: Date.now(), zstd: true }); // the day's copies, so the command asks for no file on any Node
  const wordsFile = writeJson('w3.json', BOX);
  const r = await cli(['sweep'], { words: wordsFile, show: true }, f);
  assert.equal(r.code, 0);
  assert.equal(r.json.read, 3);
  assert.equal(r.json.kept, 3);
  assert.equal(r.json.added, 3);
  assert.equal(r.json.jobs.length, 3);
  assert.match(r.json.jobs[0], / \| remote| \| not remote /);
  assert.equal(Object.keys(store.loadState().jobs).length, 3);
  const again = await cli(['sweep'], { words: wordsFile }, f);
  assert.equal(again.json.added, 0);
});

test('a list row that holds the board link in the slug column gives the token and the EU region', async () => {
  reset();
  const csv = { greenhouse: 'name,slug,url\nAcme,acme,https://x\n', ashby: 'name,slug,url\nLinear,linear,https://y\n', lever: 'name,slug,url\nAave Labs,https://jobs.eu.lever.co/aavelabs,https://jobs.eu.lever.co/aavelabs\n1inch,1inch,https://jobs.lever.co/1inch\n' };
  const f = async (url) => { const h = path.basename(new URL(url).pathname, '.csv'); return { ok: true, status: 200, text: async () => csv[h], headers: { get: () => null } }; };
  const { lists } = await bs.loadLists({ fetch: f, now: NOW });
  assert.deepEqual(lists.lever, [['Aave Labs', 'aavelabs', 'eu'], ['1inch', '1inch', 'us']]);
});

// ---- the limit on one box sweep: a count of boards, read before any read ------------------------------------------------------------
test('the sweep limit is one named constant of 13,000 boards, about 60 minutes at the measured rate', () => {
  assert.equal(bs.SWEEP_BOARD_LIMIT, 13000);
  assert.deepEqual(bs.SWEEP_BOARDS_PER_MINUTE, [215, 650]);
  assert.deepEqual(bs.sweepEstimate(13000), { boards: 13000, minutes: [20, 61] });
  assert.deepEqual(bs.sweepEstimate(215).minutes, [1, 1]);
  assert.match(bs.overLimitLine(bs.sweepEstimate(20000), 13000), /20000 boards, over the limit of 13000 \(about 31 to 94 minutes of reads\)\. Nothing was read\. Narrow the words.*--past-limit/);
});

test('below the limit the sweep says how many boards the words select before it reads; above the limit it stops before any read; the flag goes past it', async () => {
  reset();
  const f = world({ boards: BOARDS });
  const seen = [];
  const p = await sweep({ fetch: f, onBatch: keep, onSelected: (e) => seen.push([e.boards, f.calls.some((c) => /boards-api|api\.ashbyhq|api\.lever/.test(c.url))]) });
  assert.deepEqual(seen, [[3, false]], 'the count comes before the first board read');
  assert.deepEqual(p.estimate, { boards: 3, minutes: [1, 1] });
  assert.equal(p.stopped, undefined);
  assert.equal(p.boardsRead, 3);
  // above a limit (a small one here): nothing is read, nothing is stored, and one line says what to do
  reset();
  const g = world({ boards: BOARDS });
  const stopped = await sweep({ fetch: g, onBatch: keep, limit: 2 });
  assert.match(stopped.stopped, /The words select 3 boards, over the limit of 2.*Nothing was read\. Narrow the words/);
  assert.deepEqual([stopped.boardsRead, stopped.jobs.length, stopped.boardsAsked], [0, 0, 3]);
  assert.equal(g.calls.some((c) => /boards-api|api\.ashbyhq|api\.lever/.test(c.url)), false, 'no board was read');
  assert.equal(Object.keys(store.loadState().jobs).length, 0);
  // the flag lets the caller go past the limit
  const h = world({ boards: BOARDS });
  const past = await sweep({ fetch: h, onBatch: keep, limit: 2, pastLimit: true });
  assert.equal(past.stopped, undefined);
  assert.equal(past.boardsRead, 3);
  assert.equal(Object.keys(store.loadState().jobs).length, 3);
});

test('J boards sweep prints the selected count and the estimate; the usage names the flag', async () => {
  reset();
  const f = world({ boards: BOARDS });
  await bs.loadLists({ fetch: f, now: Date.now() });
  await bs.loadIndexes({ fetch: f, now: Date.now(), zstd: true });
  const wordsFile = writeJson('w-limit.json', BOX);
  const r = await cli(['sweep'], { words: wordsFile, 'past-limit': true }, f);
  assert.equal(r.code, 0);
  assert.deepEqual([r.json.selected, r.json.estimateMinutes, r.json.read], [3, [1, 1], 3]);
  assert.match((await cli(['sweep'], {}, f)).json.error, /--past-limit/);
});

test('J boards sweep above the limit: exit 4, one line that says to narrow the words, and no board is read; --past-limit reads them', async () => {
  reset();
  const f = world({ boards: BOARDS });
  await bs.loadLists({ fetch: f, now: Date.now() });
  await bs.loadIndexes({ fetch: f, now: Date.now(), zstd: true });
  const wordsFile = writeJson('w-over.json', BOX);
  const before = f.calls.length;
  process.env.JOB_SEARCH_SWEEP_LIMIT = '2';
  try {
    const r = await cli(['sweep'], { words: wordsFile }, f);
    assert.equal(r.code, 4);
    assert.match(r.json.stopped, /The words select 3 boards, over the limit of 2 \(about 1 to 1 minutes of reads\)\. Nothing was read\. Narrow the words.*--past-limit/);
    assert.deepEqual([r.json.selected, r.json.read], [3, 0]);
    assert.equal(f.calls.slice(before).some((c) => /boards-api|api\.ashbyhq|api\.lever/.test(c.url)), false, 'no board was read');
    assert.equal(Object.keys(store.loadState().jobs).length, 0);
    const past = await cli(['sweep'], { words: wordsFile, 'past-limit': true }, f);
    assert.deepEqual([past.code, past.json.read], [0, 3]);
  } finally { delete process.env.JOB_SEARCH_SWEEP_LIMIT; }
});

test('a remote job with no country field is judged by its place text: the person\'s country words stay, a place of another country is out, a text with no place stays', () => {
  const box = bs.parseWords({ title: ['engineer'], remote: true, countries: ['CA', 'Canada', 'North America', 'Americas'] });
  const job = (city, extra = {}) => ({ title: 'Engineer', city, region: '', country: '', remote: true, ...extra });
  const out = ['Remote - US', 'London | UK (Remote)', 'US - Remote', 'New York | NY', 'Remote | USA'];
  const stay = ['Remote - Canada', 'Remote (North America)', 'Remote', '', 'Anywhere', 'Remote - Worldwide'];
  assert.deepEqual(out.map((c) => bs.jobMatches(job(c), box)), out.map(() => false), 'out: the five place texts of the timed run');
  assert.deepEqual(stay.map((c) => bs.jobMatches(job(c), box)), stay.map(() => true));
  // the country of the index row with the same link comes first
  assert.equal(bs.jobMatches(job('Remote - US'), box, 'CA'), true);
  assert.equal(bs.jobMatches(job('Remote'), box, 'US'), false);
  // the index rows follow the same rule, so that the board selection and the live filter agree
  const row = (location, country = '') => ({ title: 'Engineer', company: 'C', location, country, remote: true, stale: false });
  assert.deepEqual(['Remote - US', 'Remote | USA'].map((l) => bs.rowMatches(row(l), box)), [false, false]);
  assert.deepEqual(['Remote - Canada', 'Remote', ''].map((l) => bs.rowMatches(row(l), box)), [true, true, true]);
  assert.equal(bs.rowMatches(row('Remote - US', 'CA'), box), true);
  assert.equal(bs.rowMatches(row('Remote', 'US'), box), false);
});

test('a title word matches with hyphens and spaces left out on both sides, in the live read and in the index rows', () => {
  // real titles of the affirm, anthropic and capco boards (2026-12-05)
  const titles = ['Senior Software Engineer, Back-end (Fraud)', 'Front End Engineer, Marketing', 'Senior Software Engineer, Full-stack', 'Staff Software Engineer, Full Stack (App Experience)', 'Front-end Developer'];
  const hits = (words) => titles.filter((title) => bs.jobMatches({ title, remote: false }, bs.parseWords({ title: words })));
  assert.deepEqual(hits(['backend']), ['Senior Software Engineer, Back-end (Fraud)']);
  assert.deepEqual(hits(['frontend']), ['Front End Engineer, Marketing', 'Front-end Developer']);
  assert.deepEqual(hits(['full stack']), ['Senior Software Engineer, Full-stack', 'Staff Software Engineer, Full Stack (App Experience)']);
  const row = (title) => ({ title, company: 'C', location: 'Berlin', country: '', remote: false, stale: false });
  assert.equal(bs.rowMatches(row('Senior Software Engineer, Back-end (Fraud)'), bs.parseWords({ title: ['backend'] })), true, 'the board is selected too');
  assert.equal(bs.rowMatches(row('Front-end Developer'), bs.parseWords({ title: ['backend'] })), false);
});

test('a two-letter country code in the place text: "A, CC" and the B of "A, B, CC" are a state or a region, every other position is a match; USA and CAN are forms of US and CA', () => {
  // a job in the shape that the board readers produce: city and region cut from the text, the whole text as rawLocation
  const at = (countries, place, country = '') => { const [j] = boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 1, title: 'Engineer', company_name: 'Co', location: { name: `${place} (Remote)` === 'x' ? '' : place } }] }, { token: 'x', region: 'us', name: 'Co' }); return bs.jobMatches({ ...j, remote: true, country }, bs.parseWords({ title: ['engineer'], remote: true, countries })); };
  const stored = (countries, city, region) => bs.jobMatches({ title: 'Engineer', city, region, country: '', remote: true }, bs.parseWords({ title: ['engineer'], remote: true, countries })); // an old stored job: no whole text
  const ca = ['CA', 'Canada'];
  assert.equal(at(ca, 'San Francisco, CA'), false, 'a state');
  assert.equal(stored(ca, 'San Francisco', 'CA'), false, 'the stored city and region');
  assert.equal(at(ca, 'Remote, CA'), true);
  assert.equal(at(ca, 'CA - Remote'), true);
  assert.equal(at(ca, 'Toronto, ON, CA'), true, 'three parts');
  assert.equal(at(ca, 'San Francisco, CA, US'), false, 'three parts: the state before the country code is not Canada');
  assert.equal(at(['US', 'United States'], 'San Francisco, CA, US'), true);
  assert.equal(at(ca, 'US, CA, MX'), true, 'a list of country codes');
  assert.equal(at(ca, 'Toronto, ON, Canada'), true);
  assert.equal(at(ca, 'Remote - USA | CAN'), true, 'CAN is a form of CA');
  const de = ['DE', 'Germany'];
  assert.equal(at(de, 'Wilmington, DE'), false);
  assert.equal(at(de, 'Remote - DE'), true);
  const us = ['US', 'United States'];
  assert.deepEqual(['Remote - US', 'US - Remote', 'Remote | USA', 'Remote (US)', 'Remote, US'].map((p) => at(us, p)), [true, true, true, true, true]);
  assert.equal(at(us, 'Austin, TX'), false);
  assert.equal(at(us, 'London | UK (Remote)'), false);
  assert.equal(at(['GB', 'United Kingdom'], 'London | UK (Remote)'), true, 'UK is a form of GB');
  // a code in the country field is compared whole, as before
  assert.equal(bs.jobMatches({ title: 'Engineer', city: 'San Francisco', region: 'CA', country: 'CA', remote: true }, bs.parseWords({ title: ['engineer'], remote: true, countries: ca })), true);
});

test('a place with brackets keeps its whole text; "City, Region" still splits and a list still takes its first place; a job stored with only its city passes the same country rule', () => {
  const read = (loc) => boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 1, title: 'Engineer', company_name: 'Co', location: { name: loc } }] }, { token: 'x', region: 'us', name: 'Co' })[0];
  const old = (loc) => { const { rawLocation, ...j } = read(loc); return j; }; // a job stored before the whole text was kept
  const cut = (loc) => { const j = read(loc); return [j.city, j.region]; };
  assert.deepEqual(cut('Remote (United States | Canada)'), ['Remote (United States | Canada)', '']);
  assert.deepEqual(cut('Canada - Remote (ON, AB, BC, or NS Only)'), ['Canada - Remote (ON, AB, BC, or NS Only)', '']);
  assert.deepEqual(cut('San Francisco, CA'), ['San Francisco', 'CA']);
  assert.deepEqual(cut('New York, NY \u2022 Remote'), ['New York', 'NY']);
  assert.deepEqual(cut('London | UK (Remote)'), ['London', ''], 'a bar outside the brackets still ends the first place');
  const box = (countries) => bs.parseWords({ title: ['engineer'], remote: true, countries });
  const cases = [['Remote (United States | Canada)', ['CA', 'Canada'], true], ['Remote (United States | Canada)', ['US', 'United States'], true], ['Remote (United States | Canada)', ['GB', 'United Kingdom'], false],
    ['Canada - Remote (ON, AB, BC, or NS Only)', ['CA', 'Canada'], true], ['Canada - Remote (ON, AB, BC, or NS Only)', ['US', 'United States'], false]];
  for (const [loc, countries, want] of cases) {
    assert.equal(bs.jobMatches(old(loc), box(countries)), want, `stored: ${loc} for ${countries[1]}`);
    assert.equal(bs.jobMatches(read(loc), box(countries)), want, `read: ${loc} for ${countries[1]}`);
  }
  assert.equal(bs.jobMatches(old('Remote (United States | Canada)'), bs.parseWords({ title: ['engineer'], place: ['canada'] })), true, 'a place word finds the stored text');
});

test('every board job keeps every place its board lists, the review reads them all, and a hybrid Ashby job is not remote', () => {
  const box = (countries) => bs.parseWords({ title: ['engineer'], remote: true, countries });
  // a list of places: the review and the country rule see "Remote, US", not only the first place
  const [gh] = boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 1, title: 'Engineer', location: { name: 'San Francisco, CA, US; Remote, US' } }] }, { token: 'x', region: 'us', name: 'Co' });
  assert.deepEqual([gh.city, gh.region, gh.rawLocation], ['San Francisco', 'CA', 'San Francisco, CA, US; Remote, US']);
  // Greenhouse offices: "Remote" with the office "United States" keeps the country
  const [air] = boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 2, title: 'Engineer', location: { name: 'Remote' }, offices: [{ id: 9, name: 'United States' }] }] }, { token: 'x', region: 'us', name: 'Co' });
  assert.equal(bs.jobMatches(air, box(['US', 'United States'])), true);
  assert.equal(bs.jobMatches(air, box(['GB', 'United Kingdom'])), false, 'a US office is not a UK job');
  const [sf] = boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 3, title: 'Engineer', location: { name: 'Remote - San Francisco, CA' }, offices: [{ id: 8, name: 'San Francisco' }] }] }, { token: 'x', region: 'us', name: 'Co' });
  assert.equal(bs.jobMatches(sf, box(['CA', 'Canada'])), false, 'CA after a city is a state, also with an office added to the list');
  // Ashby: secondaryLocations are places too, and workplaceType decides over isRemote
  const ashby = (j) => boardsLib.normalizeBoard('ashby', { jobs: [{ id: 'a', title: 'Engineer', isListed: true, descriptionPlain: 'x', ...j }] }, { token: 'ramp', name: 'Ramp' })[0];
  const nyc = ashby({ location: 'New York, NY', isRemote: true, workplaceType: 'Hybrid', secondaryLocations: [{ location: 'San Francisco, CA' }] });
  assert.equal(nyc.remote, false, 'a hybrid job in New York');
  assert.match(nyc.rawLocation, /San Francisco, CA/);
  assert.equal(ashby({ location: 'Berlin', isRemote: true, workplaceType: 'OnSite' }).remote, false);
  assert.equal(ashby({ location: 'Europe', isRemote: true }).remote, true);
  assert.equal(ashby({ location: 'Europe', workplaceType: 'Remote' }).remote, true);
  // the review input and the place warning: every place the board lists
  const [office] = boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 4, title: 'Engineer', location: { name: '' }, offices: [{ id: 7, name: 'Berlin' }] }] }, { token: 'x', region: 'us', name: 'Co' });
  assert.deepEqual(screenJob(office, { places: ['Berlin'] }, empty, NOW, { source: 'watched' }).warnings, [], 'an office is a place');
  assert.match(jobsCli.reviewView(gh).place, /Remote, US/);
  assert.match(jobsCli.reviewView(air).place, /United States/);
});

test('J boards sweep prints leftOutByCountry: the jobs that the country rule left out of the box', async () => {
  reset();
  const f = world({ boards: BOARDS });
  await bs.loadLists({ fetch: f, now: Date.now() });
  await bs.loadIndexes({ fetch: f, now: Date.now(), zstd: true });
  const wordsFile = writeJson('w-country.json', { title: ['designer'], place: ['nowhere'], remote: true, countries: ['US', 'United States'] });
  const r = await cli(['sweep'], { words: wordsFile }, f);
  assert.equal(r.code, 0);
  assert.equal(typeof r.json.leftOutByCountry, 'number');
  assert.ok(r.json.leftOutByCountry >= 1, JSON.stringify(r.json));
  const none = await cli(['sweep'], { words: writeJson('w-nocountry.json', { title: ['designer'], place: ['nowhere'], remote: true }) }, f);
  assert.equal(none.json.leftOutByCountry, 0, 'no countries in the box: nothing is left out');
});

test('P2: the live check reads the whole place text of the board, and the country of every index row of a selected board', () => {
  const live = (countries, loc, country = '') => { const [j] = boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 1, title: 'Engineer', company_name: 'Co', location: { name: loc } }] }, { token: 'x', region: 'us', name: 'Co' }); return bs.jobMatches({ ...j, remote: true, country }, bs.parseWords({ title: ['engineer'], remote: true, countries })); };
  const ca = ['CA', 'Canada', 'North America'];
  assert.equal(live(ca, 'Remote | USA'), false, 'the part after | is read');
  assert.equal(live(ca, 'Remote; United States'), false);
  assert.equal(live(ca, 'Remote • US'), false);
  assert.equal(live(ca, 'Remote, Ontario, Canada'), true, 'three comma parts');
  assert.equal(live(ca, 'Remote | Canada'), true);
  // the job keeps the whole text; the dedupe place is still the first city and region
  const [j] = boardsLib.normalizeBoard('greenhouse', { jobs: [{ id: 1, title: 'E', location: { name: 'Remote, Ontario, Canada' } }] }, { token: 'x', region: 'us', name: 'Co' });
  assert.equal(j.rawLocation, 'Remote, Ontario, Canada');
  assert.equal(j.place, 'Remote|Ontario');
  // the index country of every row of a selected board, by link, not only of the rows that matched
  const rows = { greenhouse: [
    { url: 'https://job-boards.greenhouse.io/acme/jobs/1', title: 'Designer', company: 'Acme', location: 'Berlin', country: 'DE', remote: false, stale: false },
    { url: 'https://job-boards.greenhouse.io/acme/jobs/2', title: 'Chef', company: 'Acme', location: 'Remote', country: 'DE', remote: true, stale: false },
  ], ashby: [], lever: [] };
  const sel = bs.selectBoards(rows, { greenhouse: [], ashby: [], lever: [] }, bs.parseWords({ title: ['designer'], place: ['berlin'] }));
  assert.equal(sel.boards.size, 1);
  assert.equal(sel.countries.get(normalizeUrl('https://job-boards.greenhouse.io/acme/jobs/2')), 'DE', 'the row that did not match is kept for the live check');
});

test('P3: the country field decides together with the text: a field in the box, or a country word in the text, is in; a different field with a different text is out', () => {
  const box = (countries) => bs.parseWords({ title: ['engineer'], remote: true, countries });
  const job = (country, loc) => ({ title: 'Engineer', city: loc, region: '', country, remote: true, rawLocation: loc });
  assert.equal(bs.jobMatches(job('US', 'Remote - US or Canada'), box(['CA', 'Canada'])), true, 'the text names Canada');
  assert.equal(bs.jobMatches(job('US', 'Remote - US'), box(['CA', 'Canada'])), false);
  assert.equal(bs.jobMatches(job('US', ''), box(['CA', 'Canada'])), false, 'a different field and no place: out');
  assert.equal(bs.jobMatches(job('', 'Remote'), box(['CA', 'Canada'])), true, 'no field and no place named: stays');
  assert.equal(bs.jobMatches(job('GB', 'Remote'), box(['UK', 'United Kingdom'])), true, 'GB is a form of UK');
  assert.equal(bs.jobMatches(job('USA', 'Remote'), box(['US', 'United States'])), true, 'an Ashby addressCountry of USA');
  assert.equal(bs.jobMatches(job('CA', 'Remote'), box(['CA'])), true);
  assert.equal(bs.rowMatches({ title: 'Engineer', company: 'C', location: 'Remote', country: 'GB', remote: true, stale: false }, box(['UK', 'United Kingdom'])), true, 'an index row with country_iso GB');
});

test('P4 and P5: a code that is also a word matches only in capital letters; plain words say nothing about a place', () => {
  const box = (countries) => bs.parseWords({ title: ['engineer'], remote: true, countries });
  const job = (loc) => ({ title: 'Engineer', city: loc, region: '', country: '', remote: true, rawLocation: loc });
  assert.equal(bs.jobMatches(job('Remote in the US'), box(['IN', 'India'])), false);
  assert.equal(bs.jobMatches(job('Remote - IN'), box(['IN', 'India'])), true);
  assert.equal(bs.jobMatches(job('Remote in India'), box(['IN', 'India'])), true, 'a name matches in any case');
  const ca = box(['CA', 'Canada', 'North America', 'Americas']);
  for (const t of ['Remote Position', 'Remote (WFH)', 'Remote/Hybrid', 'Fully remote, work from home', 'Remote - fully eligible']) assert.equal(bs.jobMatches(job(t), ca), true, t);
  assert.equal(bs.jobMatches(job('San Francisco, CA or Remote'), ca), false, 'a named place in another country');
  assert.equal(bs.jobMatches(job('Remote - GMR'), ca), false, 'a word that names something else is still a place');
});
