import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { JOBS, mkJob, noReferrals, runJobs, tmpHome } from './helpers/env.mjs';

// Better writing: with the feature on and Tenjin ready, the round's writer call goes through the Tenjin subagent tool's paid-writer door;
// otherwise, and on any failure, Opus writes it. The parent makes the calls; code prints them, takes the results and keeps the ledger.
const home = tmpHome();
const S = '../../skills/job-search/scripts/lib/';
const store = await import(`${S}store.mjs`);
const money = await import(`${S}money.mjs`);
const prices = await import(`${S}prices.mjs`);
const writing = await import(`${S}writing.mjs`);
const prep = await import(`${S}prepare.mjs`);
const J = (...a) => runJobs(home, a);
// work_status is saved at setup: without it, a sheet the writer still has to map waits.
const profile = { facts: { first_name: 'Ada', email: 'ada@example.test', work_status: 'Fine in Germany.' }, eeoText: 'Decline every voluntary demographic question (test placeholder).', frequency: 'daily', search: { role: 'engineer', place: 'Berlin' } };
const text = (label, extra = {}) => ({ label, required: true, type: 'input_text', ...extra });
const QS = [text('First name'), text('Why this team?', { type: 'textarea', maxLength: 300 })];

// A round with one sheet that needs writing: the writer maps and writes in one call.
async function round(i = 1, over = {}) {
  const j = mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${700 + i}`, status: 'shortlisted', questions: QS, fieldMap: { 'first name': { source: 'first_name' } }, ...over });
  store.updateState((s) => { s.jobs[j.key] = j; });
  await prep.prepareInCode({ fetch: null, profile });
  return j;
}
const fresh = async (status, features) => {
  store.updateState((s) => { for (const k of ['money', 'contactsPlan', 'writing', 'roundParts']) delete s[k]; Object.assign(s, store.emptyState(), { tenjin: { status, balanceCents: 500 }, ...(features ? { money: { answer: 'pick', features } } : {}) }); });
  noReferrals();
  J('profile', 'set', JSON.stringify(profile));
  return round();
};
const result = (j, name = 'round.json') => {
  const file = path.join(home, name);
  fs.writeFileSync(file, JSON.stringify({ map: { [j.key]: { 'Why this team?': 'none' } }, answers: { [j.key]: { 'Why this team?': 'I like compilers.' } } }));
  return file;
};

test('writing off, or Tenjin not ready: J write-prompt --round prints today\'s Opus call, and an unready paid writer says why', async () => {
  const j = await fresh('ready', []);
  const off = J('write-prompt', '--round').json;
  assert.deepEqual([off.writer, off.model, off.description], ['opus', 'opus', 'One writer call for the round']);
  assert.match(off.prompt, /"map":\[/);
  assert.equal(off.parts, undefined);
  assert.equal(off.fallback, undefined);
  assert.equal(writing.WRITER_MODEL, 'opus');
  // better writing on, but Tenjin is not ready: Opus writes, with its cause named for J write-result
  await fresh('unfunded', ['writing']);
  const unready = J('write-prompt', '--round').json;
  assert.deepEqual([unready.writer, unready.model, unready.fallback], ['opus', 'opus', 'not_ready']);
  assert.match(unready.next, /--writer opus --fallback not_ready/);
  assert.ok(j);
});

test('writing on and Tenjin ready: writer neon, the same prompt as the Opus call, one part that fits 80% of the per-call limit, Opus as the fallback', async () => {
  await fresh('ready', []);
  const opus = J('write-prompt', '--round').json;
  await fresh('ready', ['writing']);
  const r = J('write-prompt', '--round').json;
  assert.equal(r.writer, 'neon');
  assert.equal(r.parts.length, 1);
  assert.equal(r.parts[0].prompt, opus.prompt, 'the prompt is the Opus call\'s, so only the writer changes');
  assert.equal(r.parts[0].model, undefined, 'a paid-writer call carries no model field');
  assert.deepEqual(r.parts[0].counts, opus.counts);
  assert.ok(r.parts[0].estimateCents > 0 && r.parts[0].estimateCents <= writing.roundLimitCents());
  assert.equal(writing.roundLimitCents(), 80, '80% of the $1 per-call limit');
  assert.equal(r.opus.model, 'opus');
  assert.match(r.next, /Tenjin `?subagent`? tool|Tenjin subagent tool|subagent tool/);
  assert.match(r.next, /\{neon: \{prompt, description\}\} and no other field/);
  assert.match(r.next, /no follow-up message to a worker/);
  assert.equal(JSON.stringify(r).includes('subagent_type'), false, 'the worker type is left out, as the Opus call leaves it');
});

test('a round that is too large splits by job into parts that each fit the limit, with no work lost or doubled', () => {
  const sheets = Array.from({ length: 130 }, (_, i) => ({ job: mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${i}` }), fields: [], map: [] }));
  const leads = Array.from({ length: 9 }, (_, i) => ({ url: `https://x.test/${i}` }));
  const intros = Array.from({ length: 4 }, (_, i) => ({ job: mkJob({ key: `https://boards.greenhouse.io/acme/jobs/i${i}` }), contacts: [{ name: 'A' }, { name: 'B' }] }));
  const parts = writing.splitRound({ sheets, leads, intros });
  assert.ok(parts.length >= 3, 'about 40 applications fit one part');
  for (const p of parts) assert.ok(p.estimateCents <= writing.roundLimitCents(), `${p.estimateCents}`);
  assert.equal(parts.flatMap((p) => p.sheets).length, 130);
  assert.equal(parts.flatMap((p) => p.leads).length, 9);
  assert.equal(parts.flatMap((p) => p.intros).length, 4);
  assert.equal(new Set(parts.flatMap((p) => p.sheets.map((s) => s.job.key))).size, 130);
  // a normal round at the default plan is one part of about 30 cents
  const one = writing.splitRound({ sheets: sheets.slice(0, 3), leads: [], intros: [{ job: mkJob(), contacts: [{ name: 'A' }] }] });
  assert.equal(one.length, 1);
  assert.equal(one[0].estimateCents, prices.writerJobCents({ applications: 3, intros: 1, extraInTokens: writing.promptExtraTokens() }));
  assert.ok(one[0].estimateCents > 29 && one[0].estimateCents < 30.5, `with the humanizer guide in the prompt: ${one[0].estimateCents}`);
  // the shipped prompt at the two measured shapes: 5 sheets, 10 leads and 3 contacts cost $0.467 to $0.537 (mean $0.506) in three live rounds; 2 sheets and 1 contact cost $0.264737
  const extra = writing.promptExtraTokens();
  const large = prices.writerJobCents({ applications: 5, intros: 13, extraInTokens: extra });
  const small = prices.writerJobCents({ applications: 2, intros: 1, extraInTokens: extra });
  assert.ok(Math.abs(large - 50.6) < 2, `the three-run mean: 50.6 cents, estimated ${large}`);
  assert.ok(Math.abs(small - 26.5) < 1, `the small round: 26.5 cents, estimated ${small}`);
});

test('graph.json carries the paid writer\'s price rule, its tokens and what is assumed', () => {
  const w = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'graph.json'), 'utf8')).prices.writing;
  assert.deepEqual([w.inPerMillionUsd, w.outPerMillionUsd, w.tool], [3.15, 15.75, 'x402inference-gemini-4-neon']);
  assert.deepEqual([w.job.inTokens, w.job.reasoningTokens], [17714, 7319]);
  assert.deepEqual([w.application.inTokens, w.application.outTokens], [1800, 600]);
  assert.equal(w.newWritingShare.value, 0.3);
  assert.match(w.newWritingShare.basis, /^assumed/);
  assert.match(w.priceCheckedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(w.job.reasoningPerItem, 784, 'reasoning grows with each text, fitted through two round shapes');
  assert.equal(prices.writerJobCents({}), 17.1, 'the fixed part of a job, fitted to two live shapes on the shipped prompt');
  assert.equal(Math.round((prices.writerJobCents({ applications: 1 }) - 17.1) * 10) / 10, 2.8, 'about 2.8 cents for each application, its reasoning included');
});

test('a paid writer result goes through J write-result as the Opus result does, and its spend is recorded', async () => {
  const j = await fresh('ready', ['writing']);
  J('write-prompt', '--round');
  const r = J('write-result', '--round', '--result', result(j), '--writer', 'neon', '--spent', '240000');
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json.writer, 'neon');
  const s = store.loadState();
  assert.ok(s.jobs[j.key].drafts && s.jobs[j.key].drafts['Why this team?'] === 'I like compilers.' || s.jobs[j.key].sheet, 'the answer enters the sheet as an Opus answer does');
  assert.equal(s.jobs[j.key].needsWriting, false);
  const [entry] = s.writing.rounds;
  assert.deepEqual([entry.writer, entry.answers, entry.applications, entry.cents, entry.fallback], ['neon', 1, 1, 24, null]);
  assert.deepEqual(s.paidCalls.map((c) => [c.need, c.cents]), [['writing', 24]], 'the measured month reads it');
  assert.equal(store.writingWeek(s, Date.now()).neon.cents, 24);
  // the same result as an Opus call goes through the same path
  const j2 = await round(2);
  const o = J('write-result', '--round', '--result', result(j2, 'o.json'));
  assert.equal(o.json.writer, 'opus');
  assert.equal(store.loadState().writing.rounds[1].writer, 'opus');
});

test('a paid writer result that does not parse is not recorded: the part goes to Opus', async () => {
  const j = await fresh('ready', ['writing']);
  const bad = path.join(home, 'bad.json');
  fs.writeFileSync(bad, 'this is not json');
  const r = J('write-result', '--round', '--result', bad, '--writer', 'neon', '--spent', '10000');
  assert.equal(r.code, 4);
  assert.deepEqual([r.json.ok, r.json.fallback], [false, 'parse']);
  assert.match(r.json.next, /--writer opus --fallback parse --spent 10000/);
  assert.equal((store.loadState().writing || { rounds: [] }).rounds.length, 0, 'nothing recorded');
  assert.equal(store.loadState().jobs[j.key].needsWriting, true, 'the job still waits for its writer');
});

test('each fallback cause gives the Opus round, one report line with its cause, no waiting job, and the spend of a stopped job', async () => {
  const causes = { not_ready: /Tenjin is not set up and funded yet/, refused: /Tenjin could not start the writer/, needs_approval: /a limit stopped the writer call/, stopped: /the writer stopped before it finished/, payment: /the Tenjin balance ran out/, parse: /the writer's answer could not be read/ };
  for (const [cause, re] of Object.entries(causes)) {
    const j = await fresh('ready', ['writing']);
    const r = J('write-result', '--round', '--result', result(j), '--writer', 'opus', '--fallback', cause, ...(cause === 'stopped' ? ['--spent', '50000'] : []));
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual([r.json.writer, r.json.fallback], ['opus', cause]);
    const s = store.loadState();
    assert.equal(s.jobs[j.key].needsWriting, false, `${cause}: no job waits`);
    assert.equal(s.writing.rounds[0].fallback, cause);
    assert.equal(s.writing.rounds[0].cents, cause === 'stopped' ? 5 : null, 'money spent on a stopped job stays in the ledger');
    assert.deepEqual((s.paidCalls || []).map((c) => c.cents), cause === 'stopped' ? [5] : []);
    const lines = money.writingLines(s);
    assert.equal(lines.length, 1);
    assert.match(lines[0], re);
    assert.match(lines[0], /^Opus wrote this round's answers, because /);
    // the report says it once
    const rep = J('report', '--all').stdout;
    assert.ok(rep.includes(lines[0]), `${cause}: the report line`);
    assert.equal(J('report', '--all').stdout.includes(lines[0]), false, 'once');
  }
  // a limit is named only when a limit stopped the call
  for (const cause of Object.keys(causes).filter((c) => c !== 'needs_approval')) assert.doesNotMatch(money.fallbackLine(cause), /limit/i, cause);
  assert.match(money.fallbackLine('needs_approval'), /limit/);
  assert.match(money.fallbackLine('weird'), /did not finish/);
});

test('J write-result rejects what it cannot place: an unknown writer or cause, a cause with the paid writer, a bad spend', async () => {
  const j = await fresh('ready', ['writing']);
  const f = result(j);
  assert.equal(J('write-result', '--round', '--result', f, '--writer', 'gpt').code, 2);
  assert.equal(J('write-result', '--round', '--result', f, '--writer', 'opus', '--fallback', 'because').code, 2);
  assert.equal(J('write-result', '--round', '--result', f, '--writer', 'neon', '--fallback', 'parse').code, 2);
  assert.equal(J('write-result', '--round', '--result', f, '--writer', 'neon', '--spent', 'lots').code, 2);
  assert.equal(store.loadState().jobs[j.key].needsWriting, true, 'nothing was applied');
});

test('the scripts only print the paid writer\'s call: nothing under scripts/ makes it', () => {
  const root = path.join(import.meta.dirname, '..', '..', 'skills', 'job-search', 'scripts');
  const jobs = fs.readFileSync(path.join(root, 'jobs.mjs'), 'utf8');
  assert.doesNotMatch(jobs, /\bsubagent\(|tools\/call/);
});

test('the writing ledger keeps the week: who wrote it, what it cost, and Opus rounds that a paid writer would have written', () => {
  const s = store.emptyState();
  const NOW = Date.now();
  store.recordWriting(s, { writer: 'opus', answers: 6, applications: 3, intros: 1 }, NOW - 8 * 86400000);
  store.recordWriting(s, { writer: 'opus', answers: 4, applications: 2, intros: 2 }, NOW - 2 * 86400000);
  store.recordWriting(s, { writer: 'neon', answers: 3, applications: 1, intros: 0, cents: 24 }, NOW - 86400000);
  const w = store.writingWeek(s, NOW);
  assert.deepEqual(w.opus, { rounds: 1, answers: 4, applications: 2, intros: 2 }, 'a round older than a week is not this week\'s');
  assert.deepEqual([w.neon.rounds, w.neon.cents], [1, 24]);
  for (let i = 0; i < 400; i++) store.recordWriting(s, { writer: 'opus', answers: 1, applications: 1 }, NOW);
  assert.ok(s.writing.rounds.length <= 300, 'the ledger stays small');
});

// ---- every other writer path goes through the same chooser ---------------------------------------------------------------------------------
const LEAD = { url: 'https://x.com/someone/status/1', key: 'x:1', channel: 'x', author: 'someone', employer: 'Acme', role: 'Engineer', excerpt: 'hiring', status: 'new', intro: null };
async function pathsSetup(status, features) {
  const j = await fresh(status, features);
  store.updateState((s) => { s.leads = [{ ...LEAD }]; s.contacts[j.key] = [{ name: 'Person A', title: 'CTO', sourceUrl: 'https://example.test/a', how: 'DM', cares: 'speed', channel: 'x' }]; });
  J('referral', 'list', 'set', '--words', 'Acme Placeholder', '--json', '[{"company": "Acme Placeholder"}]');
  J('referral', 'name', 'acme placeholder', 'Pat Placeholder');
  return j;
}
const qfile = () => { const f = path.join(home, 'questions.json'); fs.writeFileSync(f, JSON.stringify(QS)); return f; };
const promptPaths = (j) => [
  ['answers', ['write-prompt', j.key, '--questions', qfile()], { applications: 1 }],
  ['intros', ['write-prompt', '--intros', j.key], { intros: 1 }],
  ['contacts', ['write-prompt', '--contacts', j.key], { intros: 1 }],
  ['leads', ['write-prompt', '--leads'], { intros: 1 }],
  ['referral', ['referral', 'draft', 'acme placeholder'], { intros: 1 }],
];

test('writing off: every writer path prints its prompt as it was, with no writer key', async () => {
  const j = await pathsSetup('ready', []);
  for (const [name, args] of promptPaths(j)) {
    const r = J(...args);
    assert.equal(r.code, 0, `${name}: ${r.stdout}`);
    assert.equal(r.json.writer, undefined, name);
    assert.equal(r.json.parts, undefined, name);
    assert.ok(r.json.prompt, name);
  }
});

test('writing on and Tenjin ready: every writer path prints the paid writer\'s call with one part, and the estimate is the cost model\'s', async () => {
  const j = await pathsSetup('ready', ['writing']);
  for (const [name, args, counts] of promptPaths(j)) {
    const r = J(...args).json;
    assert.equal(r.writer, 'neon', name);
    assert.equal(r.parts.length, 1, name);
    assert.equal(r.parts[0].estimateCents, prices.writerJobCents({ ...counts, extraInTokens: writing.promptExtraTokens() }), name);
    assert.ok(r.parts[0].estimateCents <= writing.roundLimitCents(), name);
    assert.equal(r.opus.model, 'opus', name);
    assert.match(r.next, /\{neon: \{prompt, description\}\} and no other field/, name);
    if (name === 'referral') assert.match(r.prompt, /at most 300 characters/, 'the referral prompt stays in the output');
    else assert.ok(r.parts[0].prompt, name);
  }
});

test('writing on, Tenjin not ready: every writer path prints the Opus call with the not_ready cause', async () => {
  const j = await pathsSetup('unfunded', ['writing']);
  for (const [name, args] of promptPaths(j)) {
    const r = J(...args).json;
    assert.deepEqual([r.writer, r.fallback], ['opus', 'not_ready'], name);
    assert.match(r.next, /--writer opus --fallback not_ready/, name);
    assert.ok(r.prompt, name);
  }
});

test('each result command records the writer, the spend and the fallback like the round does', async () => {
  const j = await pathsSetup('ready', ['writing']);
  const file = path.join(home, 'x.json');
  const intro = JSON.stringify({ 'Person A': { text: 'Hello Person A.' } });
  // a paid result on the intros path: the ledger and the spend
  fs.writeFileSync(file, intro);
  assert.equal(J('intros', 'save', j.key, '--result', file, '--writer', 'neon', '--spent', '200000').code, 0);
  let s = store.loadState();
  assert.deepEqual([s.writing.rounds.at(-1).writer, s.writing.rounds.at(-1).intros, s.writing.rounds.at(-1).cents], ['neon', 1, 20]);
  assert.deepEqual(s.paidCalls.map((c) => [c.need, c.cents]), [['writing', 20]]);
  // a paid result that does not read is not recorded and goes to Opus
  fs.writeFileSync(file, 'not json');
  const bad = J('intros', 'save', j.key, '--result', file, '--writer', 'neon', '--spent', '10000');
  assert.equal(bad.code, 4);
  assert.deepEqual([bad.json.ok, bad.json.fallback], [false, 'parse']);
  assert.equal(store.loadState().writing.rounds.length, 1, 'nothing recorded for the unread result');
  // the Opus fallback on the leads path, and on the referral draft
  fs.writeFileSync(file, JSON.stringify({ 'https://x.com/someone/status/1': { text: 'Hi, I saw your post.' } }));
  assert.equal(J('leads', 'save', '--result', file, '--writer', 'opus', '--fallback', 'payment').code, 0);
  s = store.loadState();
  assert.deepEqual([s.writing.rounds.at(-1).writer, s.writing.rounds.at(-1).fallback], ['opus', 'payment']);
  assert.match(money.writingLines(s).join(' '), /Opus wrote this round's answers, because the Tenjin balance ran out\./);
  const text = path.join(home, 'ref.txt');
  fs.writeFileSync(text, 'Hi Pat Placeholder, would you be willing to refer me for the engineering role at Acme Placeholder? Thank you.');
  assert.equal(J('referral', 'draft-save', 'acme placeholder', '--text', text, '--writer', 'neon', '--spent', '190000').code, 0);
  assert.equal(store.loadState().writing.rounds.at(-1).writer, 'neon');
  // bad flags are refused
  assert.equal(J('intros', 'save', j.key, '--result', file, '--writer', 'gpt').code, 2);
  assert.equal(J('leads', 'save', '--result', file, '--writer', 'neon', '--fallback', 'parse').code, 2);
});

test('the writing month counts the hiring-manager intros that ride in the round and the referral requests, each with its own fixed part', () => {
  const p = { frequency: 'daily' };
  const e = { rules: [], lessons: [] };
  const plain = prices.featureMonths(p, e, Date.now()).writing;
  const withManagers = prices.featureMonths(p, prices.withContacts(e), Date.now()).writing;
  assert.ok(withManagers > plain, 'weekly hiring-manager intros add to the writer jobs');
  const more = prices.featureMonths(p, { rules: [{ effect: 'contact_count', value: 40 }] }, Date.now()).writing;
  assert.ok(more > withManagers, 'a bigger count adds more');
  const rounds = 30; // a daily plan in a 30-day month
  const noReferrals = plain - 2 * prices.writerJobCents({ intros: 1 });
  assert.ok(noReferrals > 0 && noReferrals < plain, 'two referral requests a month, each a writer job with its fixed part');
  assert.ok(rounds > 0);
  assert.equal(money.fundAmount(p, e, ['writing'], Date.now()), Math.max(5, Math.ceil((3 * plain) / 100)), 'the amount follows the writing month');
  assert.equal(money.fundAmount(p, e, ['writing', 'contacts'], Date.now()), Math.max(5, Math.ceil((3 * (withManagers + prices.featureMonths(p, prices.withContacts(e), Date.now()).contacts)) / 100)));
});

// ---- review findings: a failed paid result, the live per-call limit, and no top-up with no paid feature on ---------------------------------
const limitStubCall = (call) => {
  const dir = path.join(home, '.local', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'tenjin'), `#!/bin/sh\ncase "$1" in --version) echo "9.9.9";; balance) echo '{"ok":true,"data":{"balance":{"atomic":"500000000","usd":"500"}}}';; config) echo '{"ok":true,"data":{"value":{"atomic":"0","usd":"${call}"},"source":"file"}}';; install) echo '--fund <usd>';; *) exit 1;; esac\n`, { mode: 0o755 });
};
const dropLimitStub = () => fs.rmSync(path.join(home, '.local', 'bin', 'tenjin'), { force: true });

test('a paid result that is not JSON, or has no usable work, goes to Opus before any job changes state, on every path', async () => {
  const j = await fresh('ready', ['writing']);
  const qf = path.join(home, 'qs.json');
  fs.writeFileSync(qf, JSON.stringify(QS));
  const bad = path.join(home, 'bad2.json');
  for (const body of ['this is not json', '{"error":"the call failed"}', '{}']) {
    fs.writeFileSync(bad, body);
    // the single-job path: the job is not stopped and nothing is recorded
    const one = J('write-result', j.key, '--questions', qf, '--result', bad, '--writer', 'neon', '--spent', '244059');
    assert.equal(one.code, 4, body);
    assert.equal(one.json.fallback, 'parse');
    assert.match(one.json.next, /--writer opus --fallback parse --spent 244059/, 'the settled spend is carried into the Opus retry');
    const st = store.loadState();
    assert.equal(st.jobs[j.key].status, 'shortlisted', `${body}: the job is not stopped`);
    assert.equal(st.jobs[j.key].needsWriting, true);
    assert.deepEqual(st.held.filter((h) => h.reason === 'stopped'), []);
    // the round path: an error object or an empty result is not a success with zero work
    const round = J('write-result', '--round', '--result', bad, '--writer', 'neon', '--spent', '244059');
    assert.equal(round.code, 4, body);
    assert.equal(round.json.fallback, 'parse');
    assert.equal((store.loadState().writing || { rounds: [] }).rounds.length, 0, 'not counted as a success');
    // intros and leads
    assert.equal(J('intros', 'save', j.key, '--result', bad, '--writer', 'neon', '--spent', '244059').code, 4);
    assert.equal(J('leads', 'save', '--result', bad, '--writer', 'neon', '--spent', '244059').code, 4);
  }
  // the Opus retry records the carried spend once, and the job then moves on
  const good = result(j, 'good2.json');
  const retry = J('write-result', '--round', '--result', good, '--writer', 'opus', '--fallback', 'parse', '--spent', '244059');
  assert.equal(retry.code, 0, retry.stdout);
  const s = store.loadState();
  assert.deepEqual([s.writing.rounds[0].writer, s.writing.rounds[0].fallback, s.writing.rounds[0].cents], ['opus', 'parse', 24.4059]);
  assert.deepEqual(s.paidCalls.map((c) => c.cents), [24.4059], 'the spend is in the record exactly once');
});

test('parts are sized from the live per-call limit: work that cannot fit one part goes straight to Opus, and a limit the person kept is never changed', async () => {
  await fresh('ready', ['writing']);
  limitStubCall(1);
  assert.equal(J('write-prompt', '--round').json.writer, 'neon', 'a $1 limit takes the part');
  limitStubCall(0.2);
  const r = J('write-prompt', '--round').json;
  assert.deepEqual([r.writer, r.fallback], ['opus', 'needs_approval'], 'the smallest part is 22.6 cents, over 80% of $0.20');
  assert.match(r.next, /--writer opus --fallback needs_approval/);
  assert.ok(r.prompt, 'the Opus call is printed');
  // the single-prompt paths use the same live limit
  const j = Object.values(store.loadState().jobs)[0];
  store.updateState((s) => { s.contacts[j.key] = [{ name: 'Person A', title: 'CTO', sourceUrl: 'https://example.test/a', how: 'DM', cares: 'speed', channel: 'x' }]; });
  const intros = J('write-prompt', '--intros', j.key).json;
  assert.deepEqual([intros.writer, intros.fallback], ['opus', 'needs_approval']);
  // a larger limit is read live too
  limitStubCall(0.3);
  assert.equal(J('write-prompt', '--round').json.writer, 'neon', 'a $0.30 limit holds a 22.6 cent part');
  // splitRound takes the limit it is given
  const sheets = Array.from({ length: 30 }, (_, i) => ({ job: mkJob({ key: `https://boards.greenhouse.io/acme/jobs/${i}` }), fields: [], map: [] }));
  assert.ok(writing.splitRound({ sheets }, writing.roundLimitCents(0.3)).length > writing.splitRound({ sheets }, writing.roundLimitCents(1)).length);
  assert.equal(writing.roundLimitCents(0.2), 16);
  assert.equal(writing.roundLimitCents(undefined), 80, 'unreadable: the default limit');
  dropLimitStub();
});

test('with no paid feature on there is no runway, no top-up ask and no runway line, whatever the balance', () => {
  const none = { ...store.emptyState(), tenjin: { status: 'ready', balanceCents: 30 }, money: { answer: 'pick', features: [], asks: [] } };
  const p = { frequency: 'daily' };
  const e = { rules: [], lessons: [] };
  assert.equal(money.runwayOf(none, p, e, Date.now()), null);
  assert.equal(money.runwayAsk(none, p, e, Date.now(), { attended: true }), null);
  assert.deepEqual(money.moneyLines(none, p, e, Date.now()).lines.filter((l) => /left|days/.test(l)), []);
  assert.equal(money.monthCents(none, p, e, Date.now()).cents, 0, 'nothing is projected');
  // with a paid feature on, the same balance asks
  const on = { ...none, money: { ...none.money, features: ['sources'] } };
  assert.equal(money.runwayAsk(on, p, e, Date.now(), { attended: true }).kind, 'runway');
  assert.equal(money.runwayAsk(on, p, e, Date.now(), { attended: true }).amount, 5);
  // the projected spend follows the features that run
  assert.ok(money.monthCents({ ...on, money: { ...on.money, features: ['writing'] } }, p, e, Date.now()).cents > money.monthCents(on, p, e, Date.now()).cents);
});

// ---- review round 2: results checked against the requested work, and one source of truth for the features ---------------------------------
test('a paid round result is checked against the work asked: an empty answer object or a missing required field goes to Opus whole, an optional field may be empty', async () => {
  const j = await fresh('ready', ['writing']);
  const bad = path.join(home, 'gap.json');
  // an empty answer object for a requested job: not a success, the job is not stopped, nothing is recorded
  fs.writeFileSync(bad, JSON.stringify({ map: { [j.key]: {} }, answers: { [j.key]: {} } }));
  const r = J('write-result', '--round', '--result', bad, '--writer', 'neon', '--spent', '244059');
  assert.equal(r.code, 4, r.stdout);
  assert.equal(r.json.fallback, 'parse');
  assert.ok(r.json.incomplete.length > 0, 'the gaps are named');
  assert.match(r.json.next, /--writer opus --fallback parse --spent 244059/, 'the settled spend is carried into the retry');
  let s = store.loadState();
  assert.equal(s.jobs[j.key].status, 'shortlisted', 'the job is not stopped');
  assert.equal((s.writing || { rounds: [] }).rounds.length, 0);
  assert.deepEqual(s.paidCalls || [], []);
  // a required answer that is missing from an otherwise written job
  fs.writeFileSync(bad, JSON.stringify({ map: { [j.key]: { 'Why this team?': 'none' } }, answers: { [j.key]: { 'Something else': 'x' } } }));
  assert.equal(J('write-result', '--round', '--result', bad, '--writer', 'neon', '--spent', '244059').code, 4);
  // the complete result goes through; an explicit null for a field the writer cannot answer is its answer, not a gap
  assert.equal(J('write-result', '--round', '--result', result(j, 'full.json'), '--writer', 'neon', '--spent', '244059').code, 0);
  assert.equal(store.loadState().writing.rounds.length, 1);
  // an optional field left empty is not a failure
  const opt = await round(5, { questions: [text('First name'), text('Why this team?', { type: 'textarea', maxLength: 300 }), text('Anything else?', { type: 'textarea', required: false })] });
  const okFile = path.join(home, 'opt.json');
  fs.writeFileSync(okFile, JSON.stringify({ map: { [opt.key]: { 'Why this team?': 'none', 'Anything else?': 'none' } }, answers: { [opt.key]: { 'Why this team?': 'I like compilers.' } } }));
  const o = J('write-result', '--round', '--result', okFile, '--writer', 'neon', '--spent', '244059');
  assert.equal(o.code, 0, o.stdout);
});

test('a paid single-job result with one answer and a required one missing goes to Opus, and the job is not stopped', async () => {
  const j = await fresh('ready', ['writing']);
  const qf = path.join(home, 'qs2.json');
  const two = [text('Why this team?', { type: 'textarea', maxLength: 300 }), text('What excites you?', { type: 'textarea', maxLength: 300 })];
  fs.writeFileSync(qf, JSON.stringify(two));
  const part = path.join(home, 'part.json');
  fs.writeFileSync(part, JSON.stringify({ 'Why this team?': 'I like compilers.' }));
  const r = J('write-result', j.key, '--questions', qf, '--result', part, '--writer', 'neon', '--spent', '244059');
  assert.equal(r.code, 4, r.stdout);
  assert.equal(r.json.fallback, 'parse');
  assert.match(r.json.next, /--writer opus --fallback parse --spent 244059/);
  const s = store.loadState();
  assert.equal(s.jobs[j.key].status, 'shortlisted');
  assert.deepEqual(s.held.filter((h) => h.reason === 'stopped'), []);
  assert.equal((s.writing || { rounds: [] }).rounds.length, 0);
});

test('a paid single-job result with an explicit null keeps the job: the field is asked of the person, as in a round, and no Opus retry runs', async () => {
  const j = await fresh('ready', ['writing']);
  const qf = path.join(home, 'qs3.json');
  fs.writeFileSync(qf, JSON.stringify([text('Why this team?', { type: 'textarea', maxLength: 300 }), text('Your zip code?', { type: 'textarea', maxLength: 300 })]));
  const part = path.join(home, 'null.json');
  fs.writeFileSync(part, JSON.stringify({ 'Why this team?': 'I like compilers.', 'Your zip code?': null }));
  const r = J('write-result', j.key, '--questions', qf, '--result', part, '--writer', 'neon', '--spent', '244059');
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json.fallback, undefined, 'no Opus retry');
  const s = store.loadState();
  assert.deepEqual(s.jobs[j.key].drafts, { 'Why this team?': 'I like compilers.', 'Your zip code?': null }, 'the null field waits for the person');
  assert.equal(s.jobs[j.key].status, 'shortlisted', 'the job is not stopped');
  assert.deepEqual(s.writing.rounds.map((x) => [x.writer, x.cents]), [['neon', 24.4059]], 'the paid call is counted once');
});

test('J sources off for a person who already had funded Tenjin leaves no paid feature on: no runway ask and no top-up with $0.30 left', () => {
  store.updateState((s) => { for (const k of ['money', 'contactsPlan', 'writing']) delete s[k]; Object.assign(s, store.emptyState(), { tenjin: { status: 'ready', balanceCents: 30 }, money: { answer: 'pick', features: ['sources'] } }); });
  assert.deepEqual(money.runningFeatures(store.loadState()), ['sources'], 'the pick runs the sources');
  assert.equal(money.runwayAsk(store.loadState(), { frequency: 'daily' }, { rules: [], lessons: [] }, Date.now(), { attended: true }).kind, 'runway');
  J('sources', 'off');
  const s = store.loadState();
  assert.deepEqual(money.runningFeatures(s), [], 'the saved choice wins over the default');
  assert.equal(money.sourcesOff(s), true);
  assert.equal(money.runwayAsk(s, { frequency: 'daily' }, { rules: [], lessons: [] }, Date.now(), { attended: true }), null);
  assert.equal(J('tenjin').json.kind, undefined, 'no top-up ask');
  assert.equal(money.monthCents(s, { frequency: 'daily' }, { rules: [], lessons: [] }, Date.now()).cents, 0);
  J('sources', 'on');
  assert.deepEqual(money.runningFeatures(store.loadState()), ['sources'], 'back on');
});

test('a free choice stays free when the shared balance is funded elsewhere: no paid search path, no routed round', async () => {
  const work = await import(`${S}work.mjs`);
  store.updateState((s) => { for (const k of ['money', 'contactsPlan', 'writing']) delete s[k]; Object.assign(s, store.emptyState(), { tenjin: { status: 'missing' }, start: { moneyEligible: true } }); });
  assert.equal(J('money', 'pick', 'none').code, 0);
  // the balance is funded elsewhere: Tenjin is ready now
  store.updateState((s) => { s.tenjin = { status: 'ready', balanceCents: 5000 }; });
  const s = store.loadState();
  assert.deepEqual(money.runningFeatures(s), []);
  assert.equal(money.sourcesOff(s), true, 'the saved free choice, not the balance, decides');
  const item = work.buildWorkList(s, { rules: [], lessons: [] }, Date.now(), profile).items.find((i) => i.reason === 'search_due');
  assert.equal(item.routed, false);
  assert.equal(money.runwayAsk(s, { frequency: 'daily' }, { rules: [], lessons: [] }, Date.now(), { attended: true }), null);
});

test('with no choice at all a ready Tenjin runs nothing paid, whatever the weekly plan says', () => {
  const s = { ...store.emptyState(), tenjin: { status: 'ready', balanceCents: 5000 } };
  assert.equal(money.hasChoice(s), false);
  assert.deepEqual(money.runningFeatures(s), []);
  assert.equal(money.sourcesOff(s), true);
  assert.deepEqual(money.runningFeatures({ ...s, contactsPlan: { on: true } }), [], 'no hiring-manager carry-over');
  assert.equal(money.featuresOf(s).includes('writing'), false);
  assert.deepEqual(money.runningFeatures({ ...s, tenjin: { status: 'missing' } }), []);
  // any choice wins, also an empty one
  assert.equal(money.hasChoice({ ...s, money: { features: [] } }), true);
  assert.deepEqual(money.runningFeatures({ ...s, money: { features: [] } }), []);
});

// ---- review round 3: a part is checked against its own saved work; a dropdown left for the person needs no answer ----------------------------
test('three one-job parts: three complete results saved in order are all accepted, and a part that misses its own work still goes to Opus', async () => {
  const j1 = await fresh('ready', ['writing']);
  const j2 = await round(2);
  const j3 = await round(3);
  // a limit where one job fits a part and two do not
  let call = null;
  for (let c = 0.24; c < 1; c += 0.005) {
    const w = writing.splitRound(await roundWorkOf(), writing.roundLimitCents(c));
    if (w.length === 3 && w.every((x) => x.sheets.length === 1 && x.estimateCents <= writing.roundLimitCents(c))) { call = c; break; }
  }
  assert.ok(call, 'a limit that makes three one-job parts exists');
  limitStubCall(call);
  const p = J('write-prompt', '--round').json;
  assert.equal(p.writer, 'neon');
  assert.equal(p.parts.length, 3);
  // part 2 and part 3 each miss their own work first: Opus gets the whole part and nothing is recorded
  const empty = path.join(home, 'p-empty.json');
  fs.writeFileSync(empty, JSON.stringify({ map: {}, answers: {} }));
  assert.equal(J('write-result', '--round', '--result', empty, '--writer', 'neon', '--part-id', p.parts[1].id).code, 4, 'a part that misses its own work goes to Opus');
  // the complete results go through in order: saving part 1 does not change what part 2 and part 3 are checked against
  const order = [j1, j2, j3];
  const jobsOfPart = p.parts.map((x) => x.part);
  assert.deepEqual(jobsOfPart, [1, 2, 3]);
  const saved = store.loadState().roundParts.issued;
  assert.deepEqual(saved.map((x) => x.id), p.parts.map((x) => x.id), 'each issued part has a stable id');
  for (let i = 0; i < 3; i++) {
    const key = saved[i].work.sheets[0].key;
    const job = order.find((x) => x.key === key);
    const r = J('write-result', '--round', '--result', result(job, `part${i + 1}.json`), '--writer', 'neon', '--part-id', saved[i].id, '--spent', '80000');
    assert.equal(r.code, 0, `part ${i + 1}: ${r.stdout}`);
  }
  assert.equal(store.loadState().writing.rounds.length, 3);
  dropLimitStub();
});

async function roundWorkOf() {
  const st = store.loadState();
  const sheets = Object.values(st.jobs).filter((j) => j.status === 'shortlisted' && j.needsWriting && j.sheet && j.questions).map((j) => ({ job: j, fields: j.questions.filter((q) => (j.sheet.unanswered || []).some((u) => u.label === q.label)), map: [] }));
  return { sheets, leads: [], intros: [] };
}

test('a required dropdown mapped to none needs no answer; a required free-text field mapped to none still does (one function for the prompt and the check)', async () => {
  const dropdown = { label: 'Which office would you prefer?', required: true, type: 'select', options: ['Berlin', 'London'] };
  const j = await fresh('ready', ['writing']);
  assert.equal(writing.mapNoneNeedsAnswer(dropdown), false);
  assert.equal(writing.mapNoneNeedsAnswer(text('Why this team?', { type: 'textarea' })), true);
  const k = await round(7, { questions: [text('First name'), dropdown, text('Why this team?', { type: 'textarea', maxLength: 300 })] });
  const prompt = J('write-prompt', '--round').json;
  const body = JSON.stringify(prompt.parts ? prompt.parts : prompt);
  const full = prompt.parts && prompt.parts[0].prompt ? prompt.parts[0].prompt : prompt.prompt;
  assert.match(full, /Which office would you prefer\?/);
  const file = path.join(home, 'map-only.json');
  fs.writeFileSync(file, JSON.stringify({ map: { [k.key]: { 'Which office would you prefer?': 'none', 'Why this team?': 'none' }, [j.key]: { 'Why this team?': 'none' } }, answers: { [k.key]: { 'Why this team?': 'I like compilers.' }, [j.key]: { 'Why this team?': 'I like compilers.' } } }));
  const r = J('write-result', '--round', '--result', file, '--writer', 'neon', '--spent', '244059');
  assert.equal(r.code, 0, r.stdout);
  assert.ok(body.length > 0);
});

// ---- review round 4: issued parts keep their id and their work across a refresh and a replay ----------------------------------------------
async function threeParts() {
  const j1 = await fresh('ready', ['writing']);
  const j2 = await round(2);
  const j3 = await round(3);
  let call = null;
  for (let c = 0.24; c < 1; c += 0.005) {
    const w = writing.splitRound(await roundWorkOf(), writing.roundLimitCents(c));
    if (w.length === 3 && w.every((x) => x.sheets.length === 1 && x.estimateCents <= writing.roundLimitCents(c))) { call = c; break; }
  }
  limitStubCall(call);
  const p = J('write-prompt', '--round').json;
  const byKey = { [j1.key]: j1, [j2.key]: j2, [j3.key]: j3 };
  const issued = store.loadState().roundParts.issued.map((x) => ({ id: x.id, job: byKey[x.work.sheets[0].key] }));
  return { p, issued };
}
const save = (job, id, extra = []) => J('write-result', '--round', '--result', result(job, `r-${id}.json`), '--writer', 'neon', '--part-id', id, '--spent', '80000', ...extra);

test('a refreshed prompt adds new parts and leaves the issued ones valid: part 2 saved after part 1 and a refresh is checked against its own job', async () => {
  const { issued } = await threeParts();
  assert.equal(save(issued[0].job, issued[0].id).code, 0);
  const refreshed = J('write-prompt', '--round').json;
  assert.equal(refreshed.parts.length, 2, 'the new issue covers the two jobs still waiting');
  assert.ok(refreshed.parts.every((x) => !issued.some((o) => o.id === x.id)), 'new ids, none reused');
  const all = store.loadState().roundParts.issued;
  assert.ok(issued.every((o) => all.some((x) => x.id === o.id)), 'the issued parts are kept');
  assert.equal(save(issued[1].job, issued[1].id).code, 0, 'the original part 2 is still valid');
  assert.equal(save(issued[2].job, issued[2].id).code, 0, 'and so is part 3');
  dropLimitStub();
});

test('an old part id after a refresh is checked against the work it was issued for, not the part with the same number', async () => {
  const { issued } = await threeParts();
  assert.equal(save(issued[0].job, issued[0].id).code, 0);
  J('write-prompt', '--round');
  // the latest issue's part 2 is job 3; the old part 2 (job 2) must not be checked against it
  const wrong = J('write-result', '--round', '--result', result(issued[1].job, 'num.json'), '--writer', 'neon', '--part', '2', '--spent', '80000');
  assert.equal(wrong.code, 4, 'by number it is the latest issue: job 3 is missing');
  assert.equal(save(issued[1].job, issued[1].id).code, 0, 'by its own id the old part 2 is complete');
  dropLimitStub();
});

test('a replay of a saved part changes nothing and adds no spend, and says it was already saved', async () => {
  const { issued } = await threeParts();
  assert.equal(save(issued[0].job, issued[0].id).code, 0);
  const before = store.loadState();
  const again = save(issued[0].job, issued[0].id);
  assert.equal(again.code, 0, again.stdout);
  assert.equal(again.json.alreadySaved, true);
  assert.match(again.json.next, /already saved/);
  const after = store.loadState();
  assert.deepEqual(after.paidCalls.map((c) => c.cents), before.paidCalls.map((c) => c.cents), 'the spend is recorded once');
  assert.equal(after.writing.rounds.length, before.writing.rounds.length);
  assert.equal(after.roundParts.issued.find((x) => x.id === issued[0].id).done, true);
  dropLimitStub();
});


test('simultaneous hand-ins of the same part record the result and settled spend once', async (t) => {
  const job = await fresh('ready', ['writing']);
  const { id } = J('write-prompt', '--round').json.parts[0];
  const file = result(job, 'simultaneous.json');
  const barrier = fs.mkdtempSync(path.join(home, 'hand-in-'));
  t.after(() => fs.rmSync(barrier, { recursive: true, force: true }));
  const preload = path.join(barrier, 'barrier.mjs');
  // Both CLI processes read the result before either saves. This forces the old race without timing guesses.
  fs.writeFileSync(preload, `
    import fs from 'node:fs';
    import path from 'node:path';
    const read = fs.readFileSync;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    fs.readFileSync = (file, ...args) => {
      if (file === ${JSON.stringify(file)}) {
        const barrier = ${JSON.stringify(barrier)};
        fs.writeFileSync(path.join(barrier, String(process.pid) + '.ready'), '');
        const by = Date.now() + 5000;
        while (fs.readdirSync(barrier).filter((entry) => entry.endsWith('.ready')).length < 2) {
          if (Date.now() > by) throw new Error('both results did not reach the barrier');
          Atomics.wait(pause, 0, 0, 5);
        }
      }
      return read(file, ...args);
    };
  `);
  const run = promisify(execFile);
  const args = ['--import', preload, JOBS, 'write-result', '--round', '--result', file, '--part-id', id, '--writer', 'neon', '--spent', '212000'];
  const results = await Promise.all([
    run(process.execPath, args, { timeout: 10000 }),
    run(process.execPath, args, { timeout: 10000 }),
  ]);
  const replies = results.map(({ stdout }) => JSON.parse(stdout));
  assert.equal(replies.filter(({ alreadySaved }) => alreadySaved).length, 1);
  const state = store.loadState();
  assert.equal(state.roundParts.issued.find((part) => part.id === id).done, true);
  assert.equal(state.writing.rounds.length, 1);
  assert.deepEqual(state.paidCalls.map(({ cents, n }) => [cents, n]), [[21.2, 1]]);
});

test('an incomplete or unreadable Neon part names the same part id in the Opus retry', async () => {
  const job = await fresh('ready', ['writing']);
  const { id } = J('write-prompt', '--round').json.parts[0];
  const badFile = path.join(home, 'fallback-part.json');
  for (const body of ['not JSON', '{}']) {
    fs.writeFileSync(badFile, body);
    const retry = J('write-result', '--round', '--result', badFile, '--part-id', id, '--writer', 'neon', '--spent', '212000');
    assert.equal(retry.code, 4, retry.stdout);
    assert.equal(retry.json.fallback, 'parse');
    assert.match(retry.json.next, /--part-id (r\d+p\d+) --writer opus --fallback parse --spent 212000/);
    assert.equal(retry.json.next.match(/--part-id (\S+)/)[1], id);
    assert.deepEqual(store.loadState().paidCalls, []);
  }

  const retry = J('write-result', '--round', '--result', badFile, '--part-id', id, '--writer', 'neon', '--spent', '212000');
  const opusFlags = retry.json.next.split(' --result <file> ')[1].split(' ');
  const file = result(job, 'opus-retry.json');
  const saveOpus = () => J('write-result', '--round', '--result', file, ...opusFlags);
  assert.equal(saveOpus().code, 0);
  assert.equal(saveOpus().json.alreadySaved, true);
  const state = store.loadState();
  assert.equal(state.roundParts.issued.find((part) => part.id === id).done, true);
  assert.deepEqual(state.writing.rounds.map(({ writer, fallback, cents }) => [writer, fallback, cents]), [['opus', 'parse', 21.2]]);
  assert.deepEqual(state.paidCalls.map(({ cents, n }) => [cents, n]), [[21.2, 1]]);
});

test('an Opus round that leaves a lead out hands back what is missing, the lead stays pending, and the prompt asks for every lead', async () => {
  const j = await fresh('ready', ['writing']);
  store.updateState((s) => { s.leads = [{ url: 'hn:777', key: 'hn:777', source: 'hn', channel: 'email', author: 'poster', handle: null, email: 'jobs@acme.test', emailFromPost: true, employer: 'Acme', role: 'PM', place: '', excerpt: 'Acme hires.', postText: 'Acme hires.', status: 'new', intro: null, joinedJob: null }]; });
  const p = J('write-prompt', '--round').json;
  assert.match(p.parts[0].prompt, /Write one text for every lead and every contact/);
  const saved = J('write-result', '--round', '--result', result(j, 'noleads.json'), '--part-id', p.parts[0].id, '--writer', 'opus');
  assert.equal(saved.code, 0, saved.stdout);
  assert.ok(saved.json.missing.some((m) => /hn:777/.test(m)), JSON.stringify(saved.json));
  assert.equal(store.loadState().leads.find((l) => l.url === 'hn:777').intro ?? null, null);
});

test('with no first name saved, the Neon parts and the gap check leave out the same messages, and a message command waits with one next', async () => {
  const j = await fresh('ready', ['writing']);
  store.updateState((s) => { s.leads = [{ url: 'hn:777', key: 'hn:777', source: 'hn', channel: 'email', author: 'poster', handle: null, email: 'jobs@acme.test', emailFromPost: true, employer: 'Acme', role: 'PM', place: '', excerpt: 'Acme hires.', postText: 'Acme hires.', status: 'new', intro: null, joinedJob: null }]; });
  const withName = J('write-prompt', '--round').json;
  assert.equal(withName.parts[0].counts.leads, 1);
  J('profile', 'set', JSON.stringify({ ...profile, facts: { email: 'ada@example.test', work_status: profile.facts.work_status } }));
  const noName = J('write-prompt', '--round').json;
  assert.deepEqual([noName.parts[0].counts.sheets, noName.parts[0].counts.leads], [1, 0]);
  assert.match(noName.next, /first name/);
  assert.match(noName.next, /J fact set first_name/);
  // the gap check reads the same work: a result with answers only is complete
  const saved = J('write-result', '--round', '--result', result(j, 'noname.json'), '--part-id', noName.parts[0].id, '--writer', 'neon');
  assert.equal(saved.code, 0, saved.stdout);
  for (const flag of ['--leads', '--intros']) {
    const r = J('write-prompt', flag, flag === '--intros' ? j.key : 'x').json;
    assert.equal(r.nothing, true);
    assert.match(r.next, /J fact set first_name/);
  }
});
