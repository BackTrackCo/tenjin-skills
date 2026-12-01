import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runJobs, tmpHome } from './helpers/env.mjs';

const noteFile = (text) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'note-')), 'note.txt'); fs.writeFileSync(f, text); return f; };
const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

test('prefs set stores the whole note, show prints it, and the same text again changes nothing', () => {
  const home = tmpHome();
  assert.equal(runJobs(home, ['prefs', 'show']).json.note, '', 'no note yet');
  const set = runJobs(home, ['prefs', 'set', '--file', noteFile('Backend roles in Go. Never fintech. At least 180k CAD.')]);
  assert.equal(set.code, 0);
  assert.equal(set.json.saved, true);
  assert.equal(set.json.words, 10);
  const show = runJobs(home, ['prefs', 'show']).json;
  assert.equal(show.note, 'Backend roles in Go. Never fintech. At least 180k CAD.');
  assert.equal(show.cap, 200);
  assert.equal(runJobs(home, ['prefs', 'set', '--file', noteFile('Backend roles in Go. Never fintech. At least 180k CAD.\n')]).json.unchanged, true, 'the same note after trimming is no new version');
  assert.equal(runJobs(home, ['prefs', 'history']).json.versions.length, 1);
});

test('prefs set keeps dated old versions, newest first', () => {
  const home = tmpHome();
  runJobs(home, ['prefs', 'set', '--file', noteFile('first note')]);
  runJobs(home, ['prefs', 'set', '--file', noteFile('second note')]);
  runJobs(home, ['prefs', 'set', '--file', noteFile('third note')]);
  const h = runJobs(home, ['prefs', 'history']).json.versions;
  assert.deepEqual(h.map((v) => v.note), ['third note', 'second note', 'first note']);
  assert.equal(h[0].current, true);
  assert.ok(h[1].at && h[1].replacedAt, 'an old version has the date it was written and the date it was replaced');
  assert.equal(runJobs(home, ['prefs', 'show']).json.versions, 3);
});

test('prefs set refuses a note over 200 words and keeps the old note', () => {
  const home = tmpHome();
  runJobs(home, ['prefs', 'set', '--file', noteFile('keep me')]);
  assert.equal(runJobs(home, ['prefs', 'set', '--file', noteFile(words(200))]).code, 0, '200 words is allowed');
  const over = runJobs(home, ['prefs', 'set', '--file', noteFile(words(201))]);
  assert.equal(over.code, 2);
  assert.match(over.json.error, /201 words and the most is 200/);
  assert.equal(runJobs(home, ['prefs', 'show']).json.note, words(200), 'the old note was not changed');
  assert.equal(runJobs(home, ['prefs', 'history']).json.versions.length, 2);
  assert.equal(runJobs(home, ['prefs', 'set', '--file', noteFile('  \n')]).code, 2, 'an empty note is refused');
  assert.equal(runJobs(home, ['prefs', 'set']).code, 2, 'a file is needed');
});

test('a word rule cannot be added: it points to the note, and the other rules still work', () => {
  const home = tmpHome();
  for (const effect of ['require_term', 'exclude_term', 'min_pay', 'employment_type']) {
    const r = runJobs(home, ['rules', 'add', '--effect', effect, '--value', 'x', '--words', 'the person said so']);
    assert.equal(r.code, 2, effect);
    assert.match(r.json.error, /J prefs set/);
  }
  assert.equal(runJobs(home, ['rules', 'add', '--effect', 'exclude_company', '--value', 'Acme', '--words', 'never Acme']).code, 0);
});

test('a job left for a low score comes back when the note changes, and for no other note change', async () => {
  tmpHome();
  const work = await import('../../skills/job-search/scripts/lib/work.mjs');
  const prefs = await import('../../skills/job-search/scripts/lib/prefs.mjs');
  const { mkJob } = await import('./helpers/env.mjs');
  const job = mkJob();
  const hash = (reason) => work.inputsHash({}, job, { rules: [] }, {}, reason);
  const before = hash('low_score');
  const other = hash('no_match');
  prefs.setNote('Go backend only.');
  assert.notEqual(hash('low_score'), before, 'the person changed what they want');
  assert.equal(hash('no_match'), other, 'a leave that rests on the posting data does not');
  const same = hash('low_score');
  prefs.setNote('Go backend only.');
  assert.equal(hash('low_score'), same);
});
