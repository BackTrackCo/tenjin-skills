import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FIX, mkJob, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const paths = await import('../../skills/job-search/scripts/lib/paths.mjs');

const seed = (jobs) => store.updateState((s) => { for (const j of jobs) s.jobs[j.key] = j; });

test('writes are atomic: no temp files linger, file is valid JSON, mode 0600', () => {
  store.updateState((s) => { s.chrome = 'x'; });
  const dir = paths.stateDir();
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp') || f.endsWith('.lock')), []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).chrome, 'x');
  assert.equal(fs.statSync(path.join(dir, 'state.json')).mode & 0o777, 0o600);
});

test('unknown ops are refused and land nothing', () => {
  assert.throws(() => store.applyOps([{ op: 'signal', kind: 'x' }, { op: 'delete_everything' }]), /unknown op/);
  assert.equal(store.loadState().signals.counts.x, undefined);
  assert.throws(() => store.applyOps([{ op: 'answer', label: 'a', value: '1' }]), /unknown op/, 'answers live in answers.json, not in ops');
});

test('every illegal transition is refused, every legal one lands', () => {
  const g = JSON.parse(fs.readFileSync(path.join(FIX, '..', '..', '..', 'skills', 'job-search', 'graph.json'), 'utf8'));
  for (const from of g.statuses) {
    for (const to of g.statuses) {
      const j = mkJob({ status: from });
      seed([j]);
      const legal = g.transitions[from].includes(to);
      if (legal) { store.applyOps([{ op: 'transition', key: j.key, to }]); assert.equal(store.loadState().jobs[j.key].status, to); }
      else assert.throws(() => store.applyOps([{ op: 'transition', key: j.key, to }]), /illegal transition/, `${from} -> ${to}`);
    }
  }
});

test('a contact needs a source link; an approval must name the current sheet hash', () => {
  const j = mkJob({ sheet: { hash: 'abc', passed: false } });
  seed([j]);
  assert.throws(() => store.applyOps([{ op: 'contact', key: j.key, name: 'A', title: 'VP' }]), /source link/);
  assert.throws(() => store.applyOps([{ op: 'approve', key: j.key, sheetHash: 'zzz' }]), /current sheet hash/);
  assert.throws(() => store.applyOps([{ op: 'approve', key: j.key, sheetHash: 'abc' }]), /passed its check/);
  store.updateState((st) => { st.jobs[j.key].sheet.passed = true; });
  store.applyOps([{ op: 'approve', key: j.key, sheetHash: 'abc' }]);
  assert.equal(store.loadState().approvals[j.key].sheetHash, 'abc');
});

test('view is bounded', () => {
  seed(Array.from({ length: 50 }, () => mkJob()));
  const v = store.view(store.loadState(), { limit: 10 });
  assert.equal(v.jobs.length, 10);
  assert.ok(v.truncated >= 40);
});

test('a newer schema is refused by older code', () => {
  const f = store.stateFile();
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  fs.writeFileSync(f, JSON.stringify({ ...s, schemaVersion: 99 }));
  assert.throws(() => store.loadState(), /newer than this code/);
  fs.writeFileSync(f, JSON.stringify(s));
});

test('two processes writing 100 ops each land all 200', async () => {
  store.updateState((s) => { s.signals.counts = {}; });
  const writer = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'writer.mjs');
  const run = (tag) => new Promise((res, rej) => {
    const p = spawn(process.execPath, [writer, tag, '100'], { env: { ...process.env, HOME: home, TENJIN_SKILLS_DIR: process.env.TENJIN_SKILLS_DIR }, stdio: 'inherit' });
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`writer exit ${c}`))));
  });
  await Promise.all([run('a'), run('b')]);
  assert.equal(Object.keys(store.loadState().signals.counts).length, 200);
});

test('a stale lock whose pid is gone is reclaimed', () => {
  fs.writeFileSync(path.join(paths.stateDir(), 'state.lock'), '999999');
  store.updateState((s) => { s.chrome = 'again'; });
  assert.equal(store.loadState().chrome, 'again');
});

test('an update note shows after the report to a state from before it until J notes seen, and never to a new state', async () => {
  const { runJobs } = await import('./helpers/env.mjs');
  const os = await import('node:os');
  const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jobsearch-notes-'));
  const fresh = mk();
  assert.doesNotMatch(runJobs(fresh, ['report']).stdout, /What changed in this update/, 'a new person has nothing to catch up on');
  const old = mk();
  const dir = path.join(old, '.tenjin-skills', 'job-search');
  fs.mkdirSync(dir, { recursive: true });
  const before = store.emptyState();
  delete before.notesSeen; // written before the notes
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(before), { mode: 0o600 });
  const first = runJobs(old, ['report']);
  assert.match(first.stdout, /What changed in this update:\n- I now answer visa and work-permit questions/, first.stderr);
  assert.match(first.stdout, /- I now apply in sets of 10, best first/, 'the note of the sets');
  assert.match(first.stdout, /write intros and emails only to people hiring for your kind of role/);
  assert.match(runJobs(old, ['report']).stdout, /What changed in this update/, 'a report alone does not mark it seen');
  assert.equal(runJobs(old, ['notes', 'seen']).code, 0);
  assert.doesNotMatch(runJobs(old, ['report']).stdout, /What changed in this update/, 'seen');
  // the writing note: a person who saw notes 1 and 2 sees only this one, until J notes seen
  const seen1 = mk();
  const dir1 = path.join(seen1, '.tenjin-skills', 'job-search');
  fs.mkdirSync(dir1, { recursive: true });
  fs.writeFileSync(path.join(dir1, 'state.json'), JSON.stringify({ ...store.emptyState(), notesSeen: 2 }), { mode: 0o600 });
  const second = runJobs(seen1, ['report']);
  const { NOTES } = await import('../../skills/job-search/scripts/lib/notes.mjs');
  assert.equal(NOTES.at(-1).id, 5, 'the latest note is note 5');
  assert.match(second.stdout, /What changed in this update:/, second.stderr);
  for (const line of [...NOTES[0].lines, ...NOTES[1].lines]) assert.equal(second.stdout.includes(line), false, 'a note the person has seen is not shown again');
  for (const line of [...NOTES[2].lines, ...NOTES[3].lines, ...NOTES[4].lines]) assert.ok(second.stdout.includes(line), 'the note shows its lines');
  assert.equal(runJobs(seen1, ['notes', 'seen']).code, 0);
  assert.doesNotMatch(runJobs(seen1, ['report']).stdout, /What changed in this update/, 'seen');
});
