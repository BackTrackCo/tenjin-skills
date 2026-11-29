import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findTenjin } from './tenjin.mjs';
import { ensureDir, rootDir, stateDir } from './paths.mjs';
import { pickSupplier, pickTool, canonSupplier } from './suppliers/index.mjs';
import { kindOf, buildInput, toCanon, genericCanon, specInput, fitsSpec, fillFromSpec, skeleton } from './reader.mjs';
import { storedMapping, pendingFor, recordBreak, takeReplay, loopVars } from './repairs.mjs';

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

// What `{id, input}` answers when the service refused the input before any payment.
const INPUT_REFUSAL = /\b(invalid|missing|unknown|rejected|unrecognized)\b[^.]{0,40}\b(input|field|parameter)s?\b|\b(input|field|parameter)s?\b[^.]{0,40}\b(invalid|missing|required|unknown|rejected|not allowed)\b/i;
// The service's host: today's spec text says "Request: GET https://<host>/...".
const sellerOf = (spec) => ((/Request:\s*[A-Z]+\s+https?:\/\/([^/\s{]+)/.exec(String(spec.__text || '')) || [])[1] || 'unknown').toLowerCase().replace(/[^a-z0-9.:-]/g, '');

// Reads one answer. The shipped reader of the service comes first (it knows today's services); a repaired mapping, then the generic reader,
// build the answer in the need's canonical shape for the need's first reader, which is the check. Returns {ok, adapted, via} or {ok:false, reason}.
function readAnswer(need, sup, stored, result) {
  const k = kindOf(need.kind);
  const canon = k ? canonSupplier(need.kind, k.canonHost) : null;
  const viaCanon = (output) => {
    const c = toCanon(need.kind, output, result);
    if (!c.ok) return { ok: false, notFound: c.notFound, reason: c.reason };
    try { return { ok: true, adapted: canon.adapter(c.canon, need.fields) }; } catch (e) { return { ok: false, reason: e.message }; }
  };
  let why = null;
  if (stored && stored.output && canon) { const r = viaCanon(stored.output); if (r.ok) return { ...r, via: 'repaired' }; why = r.reason; if (r.notFound) return r; }
  if (sup && !(stored && stored.output)) {
    try { return { ok: true, adapted: sup.adapter(result, need.fields), via: 'reader' }; } catch (e) { why = e.message; }
  }
  const g = canon && k ? genericCanon(need.kind, result) : null;
  if (g) { try { return { ok: true, adapted: canon.adapter(g.canon, need.fields), via: 'generic' }; } catch (e) { why = why || e.message; } }
  return { ok: false, reason: why || 'no list of items or object that holds what the loop needs was found' };
}

// Transient step-1 contention when another session on the same wallet had a routing payment in flight:
// Tenjin explicitly reports nothing was routed and no provider was paid, so retrying step 1 cannot double-pay.
const isUnpaidContention = (spec) => spec && spec.status === 'native' && /another routing payment was in progress|channel_busy|could not pay the routing fee in time/i.test(String(spec.reason || '')) && /nothing was routed and no provider was paid/i.test(String(spec.reason || ''));

// Runs one need. Returns {ok, status, ingest, cost, reason}. Never sends a paid run twice; never retries step 2.
// A service the loop has a reader for works as before. A need whose input does not fit the service's required fields (found before anything
// is paid), or whose answer fails the loop's check, is held with ONE repair request, and the paid answer is saved: see repairs.mjs.
export async function runNeed(client, need, { save = saveResult } = {}) {
  const cached = takeReplay(need); // a saved answer a repaired mapping now reads: no new call
  let spec = null;
  let env = null;
  let sup = null;
  let noReader = false;
  const H = (...a) => Object.assign(held(...a), { noReader });
  let seller;
  let result;
  let cost = null;
  let fullResultPath = null;
  let noSave = false;
  if (cached) {
    seller = cached.seller;
    sup = need.tool ? pickTool(need.tool, need.kind) : null;
    result = cached.result;
    cost = cached.cost;
    fullResultPath = cached.rawPath;
  } else {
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
    noReader = !sup; // the loop has no reader for this service: the model's search step stays as the fallback beside the repair
    seller = sup && sup.host ? sup.host : sellerOf(spec);
    const stored = storedMapping(need.kind, seller);
    // The input: a repaired mapping, else the reader's own mapper, else the spec's own field names. The reader's mapper also checks the need's fields.
    let input = null;
    let specIn = null;
    let vars = null;
    try {
      vars = loopVars(need.kind, need.fields); // throws when a field the need must have is missing
      if (sup) input = sup.mapper(need.fields);
      if (stored && stored.input) input = buildInput(stored.input, vars);
    } catch (e) {
      return H(need, 'no_input', e.message);
    }
    specIn = specInput(spec);
    let fit = input ? fitsSpec(input, specIn) : { ok: false, missing: [] };
    if (!input) {
      const f = fillFromSpec(vars, specIn);
      if (f && Object.keys(f).length) { input = f; fit = fitsSpec(f, specIn); }
    }
    if (!input || !fit.ok) {
      const why = !specIn && !input ? `the service lists no input fields and the loop has no mapping for ${need.kind} from ${seller}` : `the loop's input does not hold the fields ${need.kind} from ${seller} requires${fit.missing.length ? ` (${fit.missing.join(', ')})` : ''}`;
      const pend = pendingFor(need.kind, seller, 'input');
      if (pend) return H(need, 'repair_pending', `${why}. Nothing was paid. It waits for repair ${pend.id} (J repair show ${pend.id})`);
      const rq = recordBreak({ side: 'input', need, seller, reason: why, specFields: specIn ? specIn.fields : null, attempted: input, missing: fit.missing });
      return H(need, 'input_break', `${why}. Nothing was paid. Repair request ${rq.id} is written (J repair show ${rq.id})`);
    }
    const waiting = pendingFor(need.kind, seller, 'output');
    if (waiting) return H(need, 'repair_pending', `the answer of ${need.kind} from ${seller} could not be read before; nothing was paid again. It waits for repair ${waiting.id} (J repair show ${waiting.id})`);
    try {
      env = await client.request({ id: offer, input }, client.timeouts.run);
    } catch (e) {
      // A timed-out run is never sent again in this round: the payment may have settled.
      return H(need, e.code || 'failed', e.message);
    }
    // A paid answer that is still running is asked for with the free `{job}` check until it settles; it is never paid for twice.
    if (env.status === 'running' && env.job) env = await collect(client, env);
    // The router (or the service) says the input does not fit: nothing was paid. It is an input break, never resent.
    if (env.status === 'needs_input' || (env.status === 'failed' && INPUT_REFUSAL.test(String(env.reason || '')))) {
      const why = `the service refused the input (${env.status}${env.reason ? `: ${String(env.reason).slice(0, 160)}` : ''})`;
      const pend = pendingFor(need.kind, seller, 'input');
      if (pend) return H(need, 'repair_pending', `${why}. Nothing was paid. It waits for repair ${pend.id} (J repair show ${pend.id})`);
      const rq = recordBreak({ side: 'input', need, seller, reason: 'the service refused the input', serviceSaid: env.reason ? String(env.reason).slice(0, 160) : null, specFields: specIn ? specIn.fields : null, attempted: input });
      return H(need, 'input_break', `${why}. Nothing was paid. Repair request ${rq.id} is written (J repair show ${rq.id})`);
    }
    if (env.status !== 'fulfilled') return H(need, env.status || 'failed', env.reason ? `the router answered ${env.status}: ${env.reason}` : `the router answered ${env.status}`, env);
    if (sup && !sup.any && !stored && String(env.supplier || '').toLowerCase() !== sup.host) return H(need, 'supplier_mismatch', 'the envelope names a different supplier than the spec');
    try {
      result = typeof env.result === 'string' ? JSON.parse(env.result) : env.result;
    } catch {
      return H(need, 'parse_failure', 'the result does not parse');
    }
    // A supplier whose terms allow immediate use only is never saved: the result stays in memory and goes to the reader.
    const csup = sup || canonSupplier(need.kind, (kindOf(need.kind) || {}).canonHost);
    noSave = Boolean(csup && csup.noCache);
    fullResultPath = noSave ? null : save(need.kind, typeof env.result === 'string' ? env.result : JSON.stringify(env.result));
    cost = Array.isArray(env.cost) ? env.cost.join('; ') : env.cost === undefined ? null : env.cost; // e.g. ["provider price 0.003 USD"]
  }
  noReader = noReader || (!sup && !cached);
  const read = readAnswer(need, sup, storedMapping(need.kind, seller), result);
  if (!read.ok) {
    if (read.notFound) return H(need, 'not_found', `${need.kind} from ${seller}: ${read.reason}`);
    const why = `the answer of ${need.kind} from ${seller} could not be read: ${read.reason}`;
    const rq = recordBreak({ side: 'output', need, seller, reason: why, rawPath: fullResultPath, noSave, shapeOf: JSON.stringify(skeleton(result)).slice(0, 1500), cost });
    return H(need, 'output_break', `${why}. It is paid${fullResultPath ? ' and saved' : ', and its terms do not allow saving it, so the next run reads it with the repaired mapping'}. ${rq.created ? 'Repair request' : 'Repair request (already written)'} ${rq.id} (J repair show ${rq.id})`, env || undefined);
  }
  return { ok: true, status: 'fulfilled', cost, via: read.via, ingest: { need: need.kind, query: need.query, status: 'fulfilled', fullResultPath, cost, ...read.adapted } };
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

// Delete raw paid result JSON files older than maxAgeDays that are no longer referenced by any open repair or pending ingest.
export function pruneResults(state = {}, now = Date.now(), { maxAgeDays = 14, dir = path.join(stateDir(), 'results') } = {}) {
  if (!fs.existsSync(dir)) return { removed: 0 };
  const keep = new Set();
  for (const r of Object.values((state.repairs || {}).requests || {})) {
    if (r && r.status !== 'applied' && r.rawPath) keep.add(path.resolve(r.rawPath));
  }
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

const SEARCH_KINDS = new Set(['job_postings', 'x_hiring_posts', 'web_search', 'event_web', 'event_posts_x', 'event_posts_linkedin']);
export const isPaid404 = (r) => Boolean(r && !r.ok && (r.status === 'paid_404' || /\b404\b/.test(`${r.status} ${r.reason}`) || r.status === 'not_found'));

// A whole round: serialized across sibling processes on the shared wallet channel, one process, needs one at a time, then shutdown.
// Once a paid search kind answers 404, later needs of that same kind in the same round are held without paying again.
export async function runRound(needs, { client = new RouterClient(), save, onResult = null, lock } = {}) {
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
            r = held(need, 'paid_404', `${need.kind} already answered 404 in this round; held without paying again`);
          } else {
            r = await runNeed(client, need, { save });
            if (SEARCH_KINDS.has(need.kind) && isPaid404(r)) paid404Kinds.add(need.kind);
          }
          out.push(r);
          if (onResult) await onResult(need, r); // the caller keeps a paid result at once, before the next need is started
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
