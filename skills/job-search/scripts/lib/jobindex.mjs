import zlib from 'node:zlib';
import { guardedFetch } from './net.mjs';

// The daily job file is an index, never the source of a job. This module is the only code that reads it, and it has one entry
// function, `readJobIndex`, so a different reader can replace it. It asks for the few columns that the search box needs, by HTTP
// range, and never the posting text (the `description` column is about 85% of the bytes).
export const INDEX_BASE = 'https://storage.stapply.ai/jobs/v1';
export const INDEX_HOSTS = ['greenhouse', 'ashby', 'lever'];
// The first read of the footer. A footer that is longer is read again, exactly.
export const FOOTER_FETCH = 65536;
export const INDEX_COLUMNS = ['url', 'title', 'company', 'location', 'country_iso', 'is_remote', 'posted_at', 'is_stale'];

// Node 20 has no ZSTD in node:zlib: the file part is off there, and the caller says so in one line. Nothing fails at import time.
export const hasZstd = () => typeof zlib.zstdDecompressSync === 'function';
export const NO_ZSTD = 'this Node has no ZSTD (node:zlib), so the daily job file is not read';
const compressors = (zstd) => ({ ZSTD: (input) => { if (!zstd) throw new Error(NO_ZSTD); return new Uint8Array(zlib.zstdDecompressSync(input)); } });

// An AsyncBuffer for hyparquet over the range reads of guardedFetch. `stats.bytes` counts what came down.
async function remoteFile(url, fetch, stats) {
  const head = await guardedFetch(url, { method: 'HEAD' }, fetch);
  if (!head.ok) throw new Error(`http ${head.status}`);
  const byteLength = Number(head.headers.get('content-length'));
  if (!Number.isFinite(byteLength) || byteLength <= 0) throw new Error('no size');
  return {
    byteLength,
    async slice(start, end) {
      const res = await guardedFetch(url, { headers: { range: `bytes=${start}-${end === undefined ? '' : end - 1}` } }, fetch);
      if (res.status !== 206) throw new Error(`the server did not answer a range read (http ${res.status})`);
      const buf = await res.arrayBuffer();
      stats.bytes += buf.byteLength;
      return buf;
    },
  };
}

// Returns {ok, rows, bytes, requests} or {ok:false, reason}. A row is {url, title, company, location, country, remote, posted, stale}.
// `remote` is true, false or null (a file may not know it). Never throws: a missing file, a changed shape or no ZSTD is a reason.
export async function readJobIndex(host, { fetch = globalThis.fetch, zstd = hasZstd(), footerFetch = FOOTER_FETCH } = {}) {
  if (!INDEX_HOSTS.includes(host)) return { ok: false, reason: `no index for ${host}` };
  const stats = { bytes: 0, requests: 0 };
  try {
    const { parquetMetadataAsync, parquetReadObjects } = await import('./vendor/hyparquet/index.js');
    const file = await remoteFile(`${INDEX_BASE}/${host}/jobs.parquet`, fetch, stats);
    const slice = file.slice;
    file.slice = (s, e) => { stats.requests++; return slice(s, e); };
    const metadata = await parquetMetadataAsync(file, { initialFetchSize: footerFetch });
    const have = new Set((metadata.schema || []).map((s) => s.name));
    const missing = INDEX_COLUMNS.filter((c) => !have.has(c));
    if (missing.length) return { ok: false, reason: `the ${host} file has no column ${missing.join(', ')}` };
    // A file with ZSTD pages needs ZSTD from node:zlib. A file with no compression reads on any Node.
    if (!zstd && metadata.row_groups.some((g) => g.columns.some((c) => c.meta_data && c.meta_data.codec === 'ZSTD'))) return { ok: false, reason: NO_ZSTD };
    const raw = await parquetReadObjects({ file, metadata, columns: INDEX_COLUMNS, compressors: compressors(zstd) });
    const rows = raw.filter((r) => typeof r.url === 'string' && typeof r.title === 'string').map((r) => ({
      url: r.url, title: r.title, company: r.company || '', location: r.location || '', country: r.country_iso || '',
      remote: typeof r.is_remote === 'boolean' ? r.is_remote : null, posted: r.posted_at ? String(r.posted_at) : null, stale: r.is_stale === true,
    }));
    if (!rows.length) return { ok: false, reason: `the ${host} file has no rows` };
    return { ok: true, rows, bytes: stats.bytes, requests: stats.requests };
  } catch (e) {
    return { ok: false, reason: `the ${host} file could not be read: ${e.message}` };
  }
}
