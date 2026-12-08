import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SKILL } from './helpers/env.mjs';

const dir = path.join(SKILL, 'scripts', 'lib', 'vendor', 'humanizer');
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');

test('the vendored humanizer guide and its licence are unedited: both SHA-256 hashes match the README', () => {
  assert.match(readme, new RegExp(`SHA-256 of \`humanizer.md\`: ${sha256('humanizer.md')}`));
  assert.match(readme, new RegExp(`SHA-256 of \`LICENSE\`: ${sha256('LICENSE')}`));
  assert.match(readme, /a32f24407364c74c812b43c15926d638bee1e072/, 'pinned to one commit');
});

test('the licence holds the copyright line and the MIT notice', () => {
  const t = fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8');
  assert.match(t, /^MIT License\n\nCopyright \(c\) 2025 Siqi Chen/);
  assert.match(t, /Permission is hereby granted, free of charge/);
  assert.match(t, /THE SOFTWARE IS PROVIDED "AS IS"/);
});

test('no tool that looks for SKILL.md can take the guide for a skill', () => {
  assert.equal(fs.existsSync(path.join(dir, 'SKILL.md')), false);
  assert.ok(fs.existsSync(path.join(dir, 'humanizer.md')));
});

test('NOTICE.md ships in the skill folder and lists each third-party source with its copyright line and licence text', () => {
  const t = fs.readFileSync(path.join(SKILL, 'NOTICE.md'), 'utf8');
  assert.match(t, /^- Copyright line: Copyright \(c\) 2025 Siqi Chen$/m, 'humanizer');
  assert.match(t, /Copyright \(c\) 2026 Santiago Fernández de Valderrama/, 'career-ops');
  assert.match(t, /Copyright line: none upstream either\. The `LICENSE` file of hyparquet 1.33\.2 .*has the title "The MIT License \(MIT\)" and no copyright line\. The `author` field of its `package\.json` at 1\.33\.2 reads `\{"name": "Hyperparam"\}`/, 'hyparquet has no copyright line in its LICENSE');
  for (const sha of ['a32f24407364c74c812b43c15926d638bee1e072', '04a49be0afdbb5a3225b394f99efaa0b780f7877']) assert.ok(t.includes(sha), sha);
  // each permission notice is the upstream text, copied: the vendored licences appear whole
  for (const f of ['humanizer', 'hyparquet']) {
    const lic = fs.readFileSync(path.join(SKILL, 'scripts', 'lib', 'vendor', f, 'LICENSE'), 'utf8');
    assert.ok(t.includes(lic.slice(lic.indexOf('Permission is hereby granted')).trimEnd()), `${f} permission notice`);
  }
  assert.equal(t.split('Permission is hereby granted').length - 1, 3);
});
