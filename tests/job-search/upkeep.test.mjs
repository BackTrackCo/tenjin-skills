import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const J = (...a) => runJobs(home, a);
const dir = path.join(home, '.tenjin-skills', 'job-search');
const profileFile = path.join(dir, 'profile.json');
const writeProfile = (p) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(profileFile, JSON.stringify(p)); };
const readProfile = () => JSON.parse(fs.readFileSync(profileFile, 'utf8'));
const reset = () => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); store.updateState((s) => { Object.assign(s, store.emptyState()); }); };
const patchState = (fn) => { const f = path.join(dir, 'state.json'); const s = JSON.parse(fs.readFileSync(f, 'utf8')); fn(s); fs.writeFileSync(f, JSON.stringify(s)); };

test('with nothing needed, start status prints no upkeep', () => {
  reset();
  writeProfile({ resumeText: 'Ana Rivera\nPM', facts: { first_name: 'Ana', last_name: 'Rivera' } });
  const r = J('start', 'status');
  assert.equal(r.code, 0);
  assert.equal(r.json.upkeep, undefined);
});

test('an email in the resume is saved as a fact by code, once', () => {
  reset();
  writeProfile({ resumeText: 'Ana Rivera\nana@example.com', facts: { first_name: 'Ana', last_name: 'Rivera' } });
  assert.match(J('start', 'status').json.upkeep.did[0], /ana@example\.com/);
  assert.equal(readProfile().facts.email, 'ana@example.com');
  assert.equal(J('start', 'status').json.upkeep, undefined);
});

test('an old state field no longer stops the skill: code removes it and says so once, then it is gone', () => {
  reset();
  writeProfile({ facts: { first_name: 'Ana' } });
  patchState((s) => { s.found = ['x']; s.uploads = true; s.jobs = { a: { key: 'a', linkedinShownAt: 5, applyVia: 'linkedin' } }; });
  const r = J('start', 'status');
  assert.equal(r.code, 0);
  assert.match(r.json.upkeep.did[0], /moved saved job records/);
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(st.found, undefined);
  assert.equal(st.jobs.a.siteShownAt, 5);
  assert.equal(st.jobs.a.applyVia, 'site');
  assert.equal(J('start', 'status').json.upkeep, undefined, 'a finished item is not listed again');
});

test('an old profile field no longer stops the skill; a write that saves one is still refused', () => {
  reset();
  writeProfile({ careerOps: true, apply: { where: 'linkedin', source: 'person' }, facts: { first_name: 'Ana' } });
  const r = J('start', 'status');
  assert.equal(r.code, 0);
  assert.match(r.json.upkeep.did.join(' '), /profile fields/);
  const p = readProfile();
  assert.equal(p.careerOps, undefined);
  assert.equal(p.apply.where, 'site');
  const again = J('profile', 'set', JSON.stringify({ careerOps: true }));
  assert.equal(again.code, 2);
  assert.match(again.json.error, /old field/);
});

test('the missing name is an agent item that names the command, and it leaves when the name is saved', () => {
  reset();
  writeProfile({ resumeText: 'Ana Rivera\nProduct manager' });
  const r = J('start', 'status');
  const item = r.json.upkeep.todo.find((t) => t.id === 'name');
  assert.match(item.do, /J resume show/);
  assert.match(r.json.upkeep.next, /no question to the person and no wait/);
  writeProfile({ resumeText: 'Ana Rivera\nProduct manager', facts: { first_name: 'Ana', last_name: 'Rivera' } });
  assert.equal(J('start', 'status').json.upkeep, undefined);
});

test('old rules are an agent item, not a notice in the report', () => {
  reset();
  writeProfile({ resumeText: 'x', facts: { first_name: 'Ana', last_name: 'Rivera' } });
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ rules: [{ id: 'r1', effect: 'exclude_term', value: 'clearance', words: 'no clearance jobs', date: '2026-01-01' }] }));
  const r = J('start', 'status');
  const item = r.json.upkeep.todo.find((t) => t.id === 'old_rules');
  assert.match(item.do, /"no clearance jobs" \(r1\)/);
  assert.match(item.do, /J prefs set --file <file>.*J rules remove <id>/);
  const rep = J('report');
  assert.doesNotMatch(rep.stdout, /Old rules/);
});

test('saved work answers reused across jobs are removed by code', () => {
  reset();
  writeProfile({ facts: { first_name: 'Ana', last_name: 'Rivera' } });
  fs.writeFileSync(path.join(dir, 'answers.json'), JSON.stringify({ entries: [
    { q: 'are you legally authorized to work in the united states', answer: 'Yes', how: 'typed', type: 'input_text' },
    { q: 'are you legally authorized to work in the united states', answer: 'No', how: 'approved', type: 'input_text', perJob: true, source: 'k1' },
    { q: 'favourite colour', answer: 'Blue', how: 'typed', type: 'input_text' },
  ] }));
  const r = J('start', 'status');
  assert.match(r.json.upkeep.did.join(' '), /removed 1 saved answer about the right to work/);
  const kept = JSON.parse(fs.readFileSync(path.join(dir, 'answers.json'), 'utf8')).entries;
  assert.deepEqual(kept.map((e) => e.answer).sort(), ['Blue', 'No']);
});

test('an update (a changed stamp) puts the unseen notes and the needed items in one command output', () => {
  reset();
  writeProfile({ resumeText: 'Ana Rivera', facts: {} });
  patchState((s) => { s.notesSeen = 3; s.upkeepStamp = 'old'; });
  const r = J('tenjin');
  assert.ok(r.json.upkeep, 'upkeep rides on a non-start command after an update');
  assert.match(r.json.upkeep.notes, /What changed in this update:/);
  assert.match(r.json.upkeep.notes, /your balance/);
  assert.match(r.json.upkeep.notesNext, /J notes seen/);
  assert.ok(r.json.upkeep.todo.some((t) => t.id === 'name'));
});

test('the update stamp is the watcher code hash, and a finished upkeep saves it so a quiet command prints none', () => {
  reset();
  writeProfile({ resumeText: 'x', facts: { first_name: 'Ana', last_name: 'Rivera' } });
  const { codeHash } = awaitPaths;
  J('start', 'status');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).upkeepStamp, codeHash());
});
const awaitPaths = await import('../../skills/job-search/scripts/lib/paths.mjs');
const watcher = await import('../../skills/job-search/scripts/lib/watcher.mjs');
test('one hash: the watcher and upkeep share it', () => {
  assert.equal(watcher.watcherCodeHash(), awaitPaths.codeHash());
});

test('note 4 says what #28 changed in plain statements, and note 1 no longer asks the person to start a repair', async () => {
  const { NOTES, LATEST_NOTE } = await import('../../skills/job-search/scripts/lib/notes.mjs');
  assert.equal(LATEST_NOTE, 4);
  assert.equal(NOTES.find((n) => n.id === 4).lines.length > 3, true);
  for (const n of NOTES) for (const l of n.lines) assert.doesNotMatch(l, /ask me to (check|fix)/i, l);
});
