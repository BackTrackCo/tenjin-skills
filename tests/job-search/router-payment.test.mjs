import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixture, tmpHome } from './helpers/env.mjs';

// Whether a payment was sent is decided from the router's own fields. A provider's 429 is sent one more time, with a fresh offer.
tmpHome();
const router = await import('../../skills/job-search/scripts/lib/router.mjs');
const FAKE = path.join(import.meta.dirname, 'helpers', 'fake-tenjin.mjs');
const JS = fixture('router/job-postings.json');
function fake(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faketenjin-'));
  const sf = path.join(dir, 'script.json');
  const lf = path.join(dir, 'log.jsonl');
  fs.writeFileSync(sf, JSON.stringify(script));
  const bin = path.join(dir, 'tenjin');
  fs.writeFileSync(bin, `#!/bin/sh\nFAKE_SCRIPT="${sf}" FAKE_LOG="${lf}" exec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const log = () => (fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { bin, calls: () => log().filter((l) => l.call).map((l) => l.call) };
}
const client = (f) => new router.RouterClient({ bin: f.bin, timeouts: { ...router.TIMEOUTS, shutdown: 300, contentionRetry: 5 } });
const jsearchRun = () => ({ ...JS.step2.envelope, result: JSON.stringify(JS.step2.envelope.result) });
const jsearchSpec = (id) => ({ ...JS.step1.json, id, __text: JS.step1.text });
const need = { kind: 'job_postings', tool: 'openwebninja-jsearch', text: null, fields: { query: 'backend engineer jobs in toronto', days: 3 }, query: { role: 'b', place: '', remote: false, since: null } };
const one = async (envelope) => {
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-000000000ca1'), envelope] });
  const [r] = await router.runRound([need], { client: client(f) });
  return r;
};

test('whether a payment was sent is decided from the router\'s own fields, never from the provider\'s result', async () => {
  const careers = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'router', 'careers-page.json'), 'utf8'));
  // paid and settled: an unverified answer with a settlementTxHash, whose result body says "no charge"
  const settled = { status: 'unverified', supplier: 'x402.openwebninja.com', cost: ['provider price 0.00146 USD'], settlementTxHash: '0x14e3abc', result: JSON.stringify({ jobs: [{ description: 'relocation at no charge' }], note: 'nothing was paid twice, not charged' }), resultCaveat: 'The result does not satisfy its success schema: x' };
  assert.equal((await one(settled)).unpaid, false);
  // payment sent, settlement not known: counts as paid, whatever the text says
  const unknown = { status: 'failed', reason: 'The endpoint answered 404 on the paid request; whether it settled is unknown. The signed payment already left the wallet.', cost: ['provider price 0.0022 USD'], settlement: 'unknown', providerStatus: 404, providerError: JSON.stringify({ error: 'the requested resource was not found (no charge)', code: 'provider_rejected_request' }) };
  assert.equal((await one(unknown)).unpaid, false);
  // not paid: the recorded refusal of the careers fixture (charged false, payment not accepted, before any payment, a cost of 0)
  assert.equal((await one(careers.step2_rejected.envelope)).unpaid, true);
  // the fields do not decide (no settlement field, a cost above 0, no words that say it): counted as paid
  assert.equal((await one({ status: 'failed', reason: 'upstream answered http 502', cost: ['provider price 0.003 USD'] })).unpaid, false);
  // a status that says no payment, and the approval answer that goes back to the caller
  const needs = await one({ status: 'needs_approval', reason: 'the limit of the person is reached' });
  assert.deepEqual([needs.unpaid, needs.needsApproval], [true, true]);
});

test('a request that was never sent is marked prePay; one that was sent is not', async () => {
  const f = fake({ answers: [{ status: 'spec', id: 'o', nextStep: 'Request: GET https://someone-else.test/x' }] });
  const [a] = await router.runRound([{ kind: 'careers_page', text: 'find the careers page of Acme', fields: { jobKey: 'k', website: 'acme.test', company: 'Acme' }, query: null }], { client: client(f) });
  assert.equal(a.prePay, true);
  const sent = await one({ status: 'failed', reason: 'upstream answered http 500', cost: ['provider price 0.003 USD'] });
  assert.equal(sent.prePay, undefined);
});

test('one retry on a 429 answer, with a fresh spec; no retry on another status', async () => {
  const f = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000d1'), { status: 'failed', reason: 'the provider answered 429: too many requests' }, jsearchSpec('00000000-0000-4000-8000-0000000000d2'), jsearchRun()] });
  const [r] = await router.runRound([need], { client: client(f) });
  assert.equal(r.ok, true, JSON.stringify(r));
  const calls = f.calls();
  assert.deepEqual(calls.map((c) => (c.tool ? 'spec' : 'run')), ['spec', 'run', 'spec', 'run']);
  assert.notEqual(calls[1].id, calls[3].id, 'an offer pays once: the second run has its own');
  const twice = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000d3'), { status: 'failed', reason: '429' }, jsearchSpec('00000000-0000-4000-8000-0000000000d4'), { status: 'failed', reason: 'again 429' }] });
  const [r2] = await router.runRound([need], { client: client(twice) });
  assert.equal(r2.ok, false);
  assert.equal(twice.calls().length, 4, 'one retry and no more');
  const other = fake({ answers: [jsearchSpec('00000000-0000-4000-8000-0000000000d5'), { status: 'failed', reason: 'upstream answered http 500' }] });
  await router.runRound([need], { client: client(other) });
  assert.equal(other.calls().length, 2, 'a 500 is not retried');
});
