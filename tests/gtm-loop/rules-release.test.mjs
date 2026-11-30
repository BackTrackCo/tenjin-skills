import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from './helpers/env.mjs';

tmpHome();
const ov = await import('../../skills/gtm-loop/scripts/lib/overlay.mjs');
const prof = await import('../../skills/gtm-loop/scripts/lib/profile.mjs');

test('a rule keeps the person\'s words and an effect from the vocabulary; nothing else is accepted', () => {
  assert.throws(() => ov.addRule({ effect: 'lesson', value: 1, words: 'x' }), /vocabulary/);
  assert.throws(() => ov.addRule({ effect: 'min_score', value: 50 }), /words/);
  assert.throws(() => ov.addRule({ effect: 'min_score', value: 500, words: 'x' }), /1 to 100/);
  assert.throws(() => ov.addRule({ effect: 'emails_per_day', value: 'many', words: 'x' }), /whole number/);
  const r = ov.addRule({ effect: 'min_score', value: 60, words: 'only strong leads' });
  assert.equal(ov.ruleValue(ov.loadOverlay(), 'min_score'), 60);
  assert.equal(ov.removeRule(r.id), 1);
  assert.equal(ov.ruleValue(ov.loadOverlay(), 'min_score'), undefined);
});

test('there is no default cap: a cap exists only as the person\'s rule', () => {
  assert.equal(ov.capOf(ov.loadOverlay(), 'emails_per_day'), null);
  ov.addRule({ effect: 'emails_per_day', value: 5, words: 'five emails a day' });
  assert.equal(ov.capOf(ov.loadOverlay(), 'emails_per_day'), 5);
  assert.equal(ov.followUpDays(ov.loadOverlay()), null);
  ov.addRule({ effect: 'follow_up', value: '', words: 'follow up once after 4 days' });
  assert.equal(ov.followUpDays(ov.loadOverlay()), 4);
});

test('the rules hash changes with the sender and the rules that decide who is written to, not with caps', () => {
  const p = { sender: { name: 'A', company: 'B', postal: 'Street 1' }, offer: { name: 'Thing' } };
  const o = { rules: [{ effect: 'exclude_domain', value: 'a.com' }] };
  const h = ov.rulesHash(p, o);
  assert.equal(ov.rulesHash(p, { rules: [...o.rules, { effect: 'emails_per_day', value: 3 }, { effect: 'note', value: 'x' }] }), h);
  assert.notEqual(ov.rulesHash(p, { rules: [...o.rules, { effect: 'exclude_term', value: 'x' }] }), h);
  assert.notEqual(ov.rulesHash({ ...p, sender: { ...p.sender, postal: 'Other 2' } }, o), h);
});

test('the profile is checked when set: a bad shape is refused, null removes a field, an object merges', () => {
  assert.throws(() => prof.setProfile({ offer: { name: 'x' } }), /offer needs/);
  assert.throws(() => prof.setProfile({ sources: ['myspace'] }), /sources must/);
  prof.setProfile({ offer: { name: 'Thing', what: 'does a thing', link: 'https://example.org/thing' }, sender: { name: 'Sam' } });
  const p = prof.setProfile({ sender: { company: 'Co' } });
  assert.deepEqual(p.sender, { name: 'Sam', company: 'Co' });
  assert.equal(prof.setProfile({ sender: null }).sender, undefined);
});

test('batch open refuses offers set and start record alongside profile and phrases changes', async () => {
  const batch = await import('../../skills/gtm-loop/scripts/lib/batch.mjs');
  for (const [cmd, sub] of [['offers', 'set'], ['start', 'record'], ['profile', 'set'], ['phrases', 'set']]) {
    assert.equal(batch.isBatchDenied(cmd, sub, 'attended'), true, `${cmd} ${sub} denied in attended batch`);
    assert.equal(batch.isBatchDenied(cmd, sub, 'unattended'), true, `${cmd} ${sub} denied in unattended batch`);
  }
});
