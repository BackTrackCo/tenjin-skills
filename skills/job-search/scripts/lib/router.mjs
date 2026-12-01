import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findTenjin } from './tenjin.mjs';
import { ensureDir, rootDir, stateDir } from './paths.mjs';
import { SUPPLIERS, pickSupplier, pickTool } from './suppliers/index.mjs';
import { graph } from './graph.mjs';
import { kindOf, readResult, loopVars, specInput, fitsSpec, fillFromSpec } from './reader.mjs';

// The one file that spawns `tenjin mcp`: a small JSON-RPC client over stdio, no dependency. Each need goes to the
// router's own `request` tool in two steps: the need as text (the answer is a spec that names a supplier), then the
// run with `{id, input}`. The router picks the seller and applies the person's limits and needs_approval; the skill
// adds no money rule. Only a `fulfilled` envelope delivers; every other status holds that search with its reason.
// shutdown: `tenjin mcp` starts a routing top-up each time and, once stdin closes, waits up to 30 s for a deposit in flight to settle;
// killing it earlier would cut that deposit off. collect and poll: a paid answer that is still running is asked for, free, until it settles.
export const TIMEOUTS = { initialize: 30_000, query: 30_000, run: 120_000, shutdown: 35_000, collect: 60_000, poll: 3_000, contentionRetry: 2_000 };

const ROUTER_LOCK_STALE_MS = 10 * 60_000;
const ROUTER_LOCK_TIMEOUT_MS = 5 * 60_000;
const ROUTER_LOCK_REFRESH_MS = 60_000;

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// One router round at a time across skill processes sharing the same wallet channel. Async polling avoids blocking
// the event loop, so concurrent calls in the same process also take turns cleanly without deadlocking. Long rounds
// refresh the lock timestamp periodically so a live round never looks stale.
export async function withRouterLock(fn, { lockFile = path.join(ensureDir(rootDir()), 'router.lock'), timeoutMs = ROUTER_LOCK_TIMEOUT_MS, staleMs = ROUTER_LOCK_STALE_MS, pollMs = 50, refreshMs } = {}) {
  ensureDir(path.dirname(lockFile));
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const makePayload = () => JSON.stringify({ pid: process.pid, token, at: Date.now() });
  const isMine = (raw) => {
    try { return JSON.parse(raw).token === token; } catch { return false; }
  };
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = fs.openSync(lockFile, 'wx', 0o600);
      fs.writeSync(fd, makePayload());
      fs.closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let raw = '';
      try {
        raw = fs.readFileSync(lockFile, 'utf8');
      } catch (er) {
        if (er.code === 'ENOENT') continue;
        throw er;
      }
      let holder = null;
      try {
        holder = JSON.parse(raw);
      } catch {}
      let stale = false;
      if (holder && Number.isInteger(holder.pid) && holder.pid > 0) {
        stale = !pidAlive(holder.pid) || (typeof holder.at === 'number' && Date.now() - holder.at > staleMs);
      } else {
        try {
          stale = Date.now() - fs.statSync(lockFile).mtimeMs > 2000;
        } catch {}
      }
      if (stale) {
        try {
          if (fs.readFileSync(lockFile, 'utf8') === raw) fs.unlinkSync(lockFile);
        } catch {}
        continue;
      }
      if (Date.now() >= deadline) throw new RouterError('router_busy', 'another Tenjin router round is still running');
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }
  const beatEvery = refreshMs === undefined ? Math.min(ROUTER_LOCK_REFRESH_MS, Math.max(20, Math.floor(staleMs / 3))) : refreshMs;
  const timer = beatEvery > 0 ? setInterval(() => {
    try {
      if (isMine(fs.readFileSync(lockFile, 'utf8'))) fs.writeFileSync(lockFile, makePayload(), { mode: 0o600 });
    } catch {}
  }, beatEvery) : null;
  if (timer && typeof timer.unref === 'function') timer.unref();
  try {
    return await fn();
  } finally {
    if (timer) clearInterval(timer);
    try {
      if (isMine(fs.readFileSync(lockFile, 'utf8'))) fs.unlinkSync(lockFile);
    } catch {}
  }
}

export class RouterClient {
  constructor({ bin = findTenjin(), spawn = nodeSpawn, timeouts = TIMEOUTS } = {}) {
    this.bin = bin;
    this.spawn = spawn;
    this.timeouts = timeouts;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.proc = null;
  }

  // One `tenjin mcp` process per round: spawned when the round's routed needs start.
  async start() {
    if (!this.bin) throw new RouterError('tenjin_missing', 'Tenjin is not installed');
    this.proc = this.spawn(this.bin, ['mcp'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.dead = null;
    const die = (err) => { this.dead = this.dead || err; this.failAll(err); };
    this.proc.on('error', (e) => die(new RouterError('wallet_unavailable', `tenjin mcp could not start: ${e.message}`)));
    this.proc.on('exit', () => die(new RouterError('wallet_unavailable', 'tenjin mcp exited')));
    if (typeof this.proc.stdout.setEncoding === 'function') this.proc.stdout.setEncoding('utf8'); // a character split across two chunks stays whole
    this.proc.stdout.on('data', (d) => this.onData(typeof d === 'string' ? d : d.toString('utf8')));
    await this.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'job-search', version: '0.1.0' } }, this.timeouts.initialize);
    this.notify('notifications/initialized', {});
  }

  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new RouterError('rpc_error', msg.error.message || 'rpc error'));
      else p.resolve(msg.result);
    }
  }

  failAll(err) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }

  send(obj) {
    this.proc.stdin.write(`${JSON.stringify(obj)}\n`);
  }
  notify(method, params) {
    this.send({ jsonrpc: '2.0', method, params });
  }
  rpc(method, params, timeoutMs) {
    // Once the process is gone every later call answers at once: nothing waits out a timeout for a server that left.
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RouterError('timeout', `${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  // `request` with the given arguments. The tool answers the envelope as JSON in one text block, and for a spec the
  // supplier's text (its host, inputs and return shape) in another; the text is kept as `__text`.
  async request(args, timeoutMs) {
    const r = await this.rpc('tools/call', { name: 'request', arguments: args }, timeoutMs);
    const blocks = (r.content || []).map((c) => c.text || '');
    let env = r.structuredContent || null;
    const rest = [];
    for (const b of blocks) {
      if (!env) {
        try {
          env = JSON.parse(b);
          continue;
        } catch {}
      }
      rest.push(b);
    }
    if (!env || typeof env !== 'object') throw new RouterError('parse_failure', 'the router answered something that is not JSON');
    if (rest.length) env.__text = rest.join('\n');
    return env;
  }

  // stdin closes, and the process is killed only if it has not exited after the shutdown time (35 s, past the 30 s `tenjin mcp` may
  // need to finish a routing deposit): no server stays running, and no deposit is cut off.
  async close() {
    if (!this.proc) return;
    const proc = this.proc;
    this.proc = null;
    this.failAll(new RouterError('closed', 'closed'));
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; clearTimeout(t); resolve(); } };
      const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} finish(); }, this.timeouts.shutdown);
      proc.once('exit', finish);
      try { proc.stdin.end(); } catch { finish(); }
    });
  }
}

export class RouterError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// The service's host: today's spec text says "Request: GET https://<host>/...".
const sellerOf = (spec) => ((/Request:\s*[A-Z]+\s+https?:\/\/([^/\s{]+)/.exec(String(spec.__text || '')) || [])[1] || 'unknown').toLowerCase().replace(/[^a-z0-9.:-]/g, '');

// Transient step-1 contention when another session on the same wallet had a routing payment in flight:
// Tenjin explicitly reports nothing was routed and no provider was paid, so retrying step 1 cannot double-pay.
const isUnpaidContention = (spec) => spec && spec.status === 'native' && /another routing payment was in progress|channel_busy|could not pay the routing fee in time/i.test(String(spec.reason || '')) && /nothing was routed and no provider was paid/i.test(String(spec.reason || ''));

// Runs one need. Returns {ok, status, ingest, cost, reason}. Never sends a paid run twice; never retries step 2.
// `prePay` is true on a held result when the run request was never sent: nothing was paid, so the need may run again at once.
export async function runNeed(client, need, opts = {}) {
  const sent = { yes: false };
  const r = await runNeedOnce(client, need, opts, sent);
  return !r.ok && !sent.yes ? { ...r, prePay: true } : r;
}
async function runNeedOnce(client, need, { save = saveResult } = {}, sent) {
  let spec = null;
  let env = null;
  let sup = null;
  let noReader = false;
  const H = (...a) => Object.assign(held(...a), { noReader });
  // A need that names a catalog tool by id (the board search) asks `{tool}` for a fresh spec and offer id: no routing decision,
  // so no `native` answer and no other seller. Every other need goes as text and the router picks the seller.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      spec = await client.request(need.tool ? { tool: need.tool } : { query: need.text }, client.timeouts.query);
    } catch (e) {
      return held(need, e.code || 'failed', e.message);
    }
    if (!isUnpaidContention(spec) || attempt === 2) break;
    await new Promise((r) => setTimeout(r, client.timeouts.contentionRetry ?? TIMEOUTS.contentionRetry));
  }
  if (spec.status !== 'spec') return held(need, spec.status || 'no_spec', spec.reason || `the router answered ${spec.status || 'nothing'} to the need`, spec);
  const offer = spec.id; // the spec answer carries the offer id at the top level; it pays once
  const text = JSON.stringify(spec);
  sup = need.tool ? pickTool(need.tool, need.kind) : pickSupplier(text, need.kind);
  if (!offer) return held(need, 'no_adapter', 'no offer in the spec; the next attended turn runs this search as the Haiku step');
  if (!sup && !kindOf(need.kind)) return held(need, 'no_adapter', 'no known supplier in the spec; the next attended turn runs this search as the Haiku step');
  noReader = !sup;
  const seller = sup && sup.host ? sup.host : sellerOf(spec);
  let input = null;
  let vars = null;
  try {
    vars = loopVars(need.kind, need.fields);
    if (sup) input = sup.mapper(need.fields);
  } catch (e) {
    return H(need, 'no_input', e.message);
  }
  const specIn = specInput(spec);
  let fit = input ? fitsSpec(input, specIn) : { ok: false, missing: [] };
  if (!input) {
    const f = fillFromSpec(vars, specIn);
    if (f && Object.keys(f).length) { input = f; fit = fitsSpec(f, specIn); }
  }
  if (!input || !fit.ok) {
    const why = !specIn && !input ? `the service lists no input fields and the loop has no mapping for ${need.kind} from ${seller}` : `the loop's input does not hold the fields ${need.kind} from ${seller} requires${fit.missing.length ? ` (${fit.missing.join(', ')})` : ''}`;
    return H(need, 'no_input', `${why}. Nothing was paid.`);
  }
  try {
    sent.yes = true;
    env = await client.request({ id: offer, input }, client.timeouts.run);
  } catch (e) {
    // A timed-out run is never sent again in this round: the payment may have settled. A provider's 429 is the one exception.
    if (need.tool && !need.retried && is429(e.message) && !/settle|signed payment|payment (already )?left/i.test(e.message)) return again(client, need, save);
    return { ...H(need, e.code || 'failed', e.message), unpaid: is429(e.message) };
  }
  // A paid answer that is still running is asked for with the free `{job}` check until it settles; it is never paid for twice.
  if (env.status === 'running' && env.job) env = await collect(client, env);
  if (need.tool && !need.retried && env.status !== 'fulfilled' && is429(`${env.status} ${env.reason || ''} ${env.providerError || ''}`) && !paymentSent(env)) return again(client, need, save);
  // A search that matched nothing is a run that found nothing, not a fault. Only for the search tools of graph.json (`rows.tools`): an answer
  // of "unverified" whose list is present and empty (X), and the one answer that the live test saw for LinkedIn posts: provider status 404,
  // the code provider_rejected_request and the "not found" text (a 404 with no charge). Any other answer is a fault.
  const searchTool = need.tool && graph().rows.tools[need.tool];
  const emptyAnswer = () => {
    const rd = readResult(need.kind, { items: [], posts: [], results: [] }, need.fields); // the empty list in the shape that this need's caller reads
    return { ok: true, status: 'fulfilled', cost: null, empty: true, ingest: { need: (kindOf(need.kind) || {}).ingestAs || need.kind, query: need.query, status: 'fulfilled', fullResultPath: null, cost: null, ...rd.ingest } };
  };
  if (searchTool && env.status === 'unverified') {
    try {
      const res = typeof env.result === 'string' ? JSON.parse(env.result) : env.result;
      const rd = readResult(need.kind, res, need.fields);
      const list = rd.ok ? rd.ingest.results ?? rd.ingest.postings ?? rd.ingest.posts : undefined;
      if (Array.isArray(list) && list.length === 0) env = { ...env, status: 'fulfilled' };
    } catch {}
  }
  if (searchTool && searchTool.emptyOn404 === true && env.status !== 'fulfilled') {
    const text = JSON.stringify(env);
    if (/\b404\b/.test(text) && /provider_rejected_request/.test(text) && /not found/i.test(text)) return emptyAnswer();
  }
  if (env.status !== 'fulfilled') return { ...H(need, env.status || 'failed', env.reason ? `the router answered ${env.status}: ${env.reason}` : `the router answered ${env.status}`, env), unpaid: isUnpaid(env), ...(env.status === 'needs_approval' ? { needsApproval: true } : {}) };
  if (sup && !sup.any && String(env.supplier || '').toLowerCase() !== sup.host) return H(need, 'supplier_mismatch', 'the envelope names a different supplier than the spec');
  let result;
  try {
    result = typeof env.result === 'string' ? JSON.parse(env.result) : env.result;
  } catch {
    return H(need, 'parse_failure', 'the result does not parse');
  }
  // A supplier whose terms allow immediate use only is never saved: the result stays in memory and goes to the reader. A seller the
  // loop does not know is treated like the strictest known one for that need.
  const noSave = sup ? sup.noCache : SUPPLIERS.some((x) => x.kind === need.kind && x.noCache);
  const fullResultPath = noSave ? null : save(need.kind, typeof env.result === 'string' ? env.result : JSON.stringify(env.result));
  const cost = Array.isArray(env.cost) ? env.cost.join('; ') : env.cost === undefined ? null : env.cost; // e.g. ["provider price 0.003 USD"]
  // One generic reader for every seller (reader.mjs): the fields by their usual names, in the shape the need takes.
  const read = readResult(need.kind, result, need.fields);
  if (!read.ok) {
    if (read.notFound) return H(need, 'not_found', `${need.kind} from ${seller}: ${read.reason}`);
    return H(need, 'parse_failure', `the answer of ${need.kind} from ${seller} could not be read: ${read.reason}`, env || undefined);
  }
  return { ok: true, status: 'fulfilled', cost, ingest: { need: (kindOf(need.kind) || {}).ingestAs || need.kind, query: need.query, status: 'fulfilled', fullResultPath, cost, ...read.ingest } };
}

// The provider's own "too many requests" answer: the call is sent one more time, with a fresh spec and offer (an offer pays once).
// An answer that shows that nothing was paid: the router asks for the person's approval, a 429 (no charge), or it says so.
const UNPAID_STATUS = ['needs_approval', 'needs_input', 'unpaid', 'blocked', 'native'];
// Whether a payment was sent for an answer, from the router's own fields only (never the provider's `result`, which is data). A payment was
// sent when the answer has a settlementTxHash, or its settlement is "unknown", or its reason says that the signed payment left. It was
// not sent when the status is a no-payment status, or the providerError says charged:false or payment_accepted:false, or the reason says
// "before any payment", or a 429 came with no settlement, or the cost is 0 USD with no settlement field. When the fields do not decide,
// the row counts as paid and is held: the safe side for money.
const paymentSent = (env) => Boolean(env.settlementTxHash) || env.settlement === 'unknown' || /signed payment (already )?left|payment (already )?left/i.test(String(env.reason || ''));
const isUnpaid = (env) => {
  if (paymentSent(env)) return false;
  if (UNPAID_STATUS.includes(env.status)) return true;
  const pe = String(env.providerError || '');
  let flags = {};
  try { flags = JSON.parse(pe); } catch {}
  if (flags.charged === false || flags.payment_accepted === false || /"charged"\s*:\s*false|"payment_accepted"\s*:\s*false/.test(pe)) return true;
  if (/before any payment/i.test(String(env.reason || ''))) return true;
  if (is429(`${env.status} ${env.reason || ''} ${pe}`) || env.providerStatus === 429) return true;
  const cost = Array.isArray(env.cost) ? env.cost : env.cost === undefined ? [] : [env.cost];
  return cost.length > 0 && env.settlement === undefined && cost.every((c) => /^provider price 0(\.0+)? USD$/i.test(String(c).trim()));
};
const is429 = (text) => /\b429\b|too many requests/i.test(String(text || ''));
async function again(client, need, save) {
  await new Promise((r) => setTimeout(r, client.timeouts.contentionRetry ?? TIMEOUTS.contentionRetry));
  return runNeed(client, { ...need, retried: true }, { save });
}
const held = (need, status, reason, env) => ({ ok: false, status, reason: status === 'running' && env && env.job ? `${reason} (job ${env.job}: check it with tenjin, it is already paid)` : reason, need: need.kind, jobId: env && env.job, cost: null });

async function collect(client, first) {
  const { collect: total = 60_000, poll = 3_000 } = client.timeouts;
  const until = Date.now() + total;
  let env = first;
  while (env.status === 'running' && env.job && Date.now() < until) {
    await new Promise((r) => setTimeout(r, poll));
    try {
      env = await client.request({ job: first.job }, client.timeouts.query);
    } catch {
      break;
    }
  }
  return env;
}

// `result` is the provider's JSON, kept as data in the state folder for the ingest file to point at.
export function saveResult(kind, text) {
  const dir = ensureDir(path.join(stateDir(), 'results'));
  const file = path.join(dir, `${kind}-${Date.now()}.json`);
  fs.writeFileSync(file, text, { mode: 0o600 });
  return file;
}

// Delete raw paid result JSON files older than maxAgeDays that are no longer referenced by any pending ingest.
export function pruneResults(state = {}, now = Date.now(), { maxAgeDays = 14, dir = path.join(stateDir(), 'results') } = {}) {
  if (!fs.existsSync(dir)) return { removed: 0 };
  const keep = new Set();
  for (const p of (state.routed && state.routed.pendingIngest) || []) {
    if (p && p.ingest && p.ingest.fullResultPath) keep.add(path.resolve(p.ingest.fullResultPath));
  }
  const cutoff = now - maxAgeDays * 86400000;
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const full = path.resolve(dir, name);
    if (keep.has(full)) continue;
    try {
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      if (st.mtimeMs < cutoff) {
        fs.unlinkSync(full);
        removed++;
      }
    } catch {}
  }
  return { removed };
}

const SEARCH_KINDS = new Set(['job_postings', 'job_posts_x', 'job_posts_linkedin', 'web_search', 'event_web', 'event_posts_x', 'event_posts_linkedin']);
export const isPaid404 = (r) => Boolean(r && !r.ok && (r.status === 'paid_404' || /\b404\b/.test(`${r.status} ${r.reason}`) || r.status === 'not_found'));

// A whole round: serialized across sibling processes on the shared wallet channel, one process, needs one at a time, then shutdown.
// Once a paid search kind answers 404, later needs of that same kind in the same round are held without paying again.
// `stopAfter(result)` true: the needs after it are not sent (they come back as not sent, with nothing paid).
export async function runRound(needs, { client = new RouterClient(), save, onResult = null, lock, stopAfter = null } = {}) {
  if (!needs.length) return [];
  try {
    return await withRouterLock(async () => {
      const out = [];
      try {
        await client.start();
      } catch (e) {
        await client.close();
        const failed = needs.map((n) => held(n, e.code === 'tenjin_missing' ? 'tenjin_missing' : 'wallet_unavailable', e.message));
        if (onResult) for (let i = 0; i < needs.length; i++) await onResult(needs[i], failed[i]);
        return failed;
      }
      try {
        const paid404Kinds = new Set();
        for (const need of needs) {
          let r;
          if (SEARCH_KINDS.has(need.kind) && paid404Kinds.has(need.kind)) {
            r = { ...held(need, 'paid_404', `${need.kind} already answered 404 in this round; not sent`), unpaid: true, prePay: true };
          } else {
            r = await runNeed(client, need, { save });
            if (SEARCH_KINDS.has(need.kind) && isPaid404(r)) paid404Kinds.add(need.kind);
          }
          out.push(r);
          if (onResult) await onResult(need, r); // the caller keeps a paid result at once, before the next need is started
          if (stopAfter && stopAfter(r)) {
            for (const rest of needs.slice(out.length)) {
              const u = { ...held(rest, 'not_sent', 'an earlier search of this file needs the person\'s approval; not sent'), unpaid: true, prePay: true };
              out.push(u);
              if (onResult) await onResult(rest, u);
            }
            break;
          }
        }
      } finally {
        await client.close();
      }
      return out;
    }, lock);
  } catch (e) {
    if (e instanceof RouterError) {
      const failed = needs.map((n) => held(n, e.code, e.message));
      if (onResult) for (let i = 0; i < needs.length; i++) await onResult(needs[i], failed[i]);
      return failed;
    }
    throw e;
  }
}
