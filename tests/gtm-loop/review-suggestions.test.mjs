import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, runGtm, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const S = '../../skills/gtm-loop/scripts/lib/';
const store = await import(`${S}store.mjs`);
const ov = await import(`${S}overlay.mjs`);
const dr = await import(`${S}drafts.mjs`);
const dd = await import(`${S}dedupe.mjs`);
const ing = await import(`${S}ingest.mjs`);
const wk = await import(`${S}work.mjs`);
const rep = await import(`${S}report.mjs`);
const router = await import(`${S}router.mjs`);
const routed = await import(`${S}routed.mjs`);
const w = await import(`${S}writing.mjs`);
await import(`${S}steps.mjs`);

const G = (...a) => runGtm(home, a);
const NOW = Date.parse('2026-11-29T12:00:00Z');
const profile = {
  offers: [
    { id: 'gtm', name: 'LoopA', what: 'finds buyers asking for tools', who: 'founders', link: 'https://example.org/a', phrases: ['how to find customers'], subreddits: ['startups'] },
    { id: 'other', name: 'LoopB', what: 'monitors uptime', who: 'devops', link: 'https://example.org/b', phrases: ['uptime alert tool'], subreddits: ['devops'] },
  ],
  sender: { name: 'Sam Rivera', company: 'PayCo', postal: '1 Main Street, Springfield, 00000, USA' },
  sources: ['x', 'web'],
};

function reset() {
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'gtm-loop', 'rules.json'), { force: true });
  fs.rmSync(path.join(process.env.TENJIN_SKILLS_DIR, 'gtm-loop', 'drafts'), { recursive: true, force: true });
  store.updateState((s) => Object.assign(s, store.emptyState()));
  G('profile', 'set', '--json', JSON.stringify(profile));
}

function seedDraftLeads(n, offerId = 'gtm') {
  const keys = [];
  store.updateState((s) => {
    for (let i = 1; i <= n; i++) {
      const url = `https://x.com/user_${offerId}_${i}/status/190000000000000010${i}`;
      const added = dd.addPosts(s, [{ url, author: `user_${offerId}_${i}`, source: 'x', text: `Anyone know how to find customers ${i}?` }], { offerId });
      const k = added.added[0];
      Object.assign(s.leads[k], { status: 'reviewed', quote: 'find customers', line: 'Asks how to find customers', channelProposed: 'x_reply' });
      w.applyWriteResult(s, { leads: { [k]: { x_reply: { text: `We built LoopA to help with this ${i}.` } } } }, { keys: [k], profile, now: NOW });
      keys.push(k);
    }
  });
  let out;
  store.updateState((s) => { out = dr.writeDrafts(s, profile, NOW); });
  return { file: out.file, keys };
}

function markSkip(file, leadKey, reason) {
  const id = dr.idOf(leadKey);
  const t = fs.readFileSync(file, 'utf8');
  const i = t.indexOf(`(id: ${id})`);
  const line = reason ? `Decision: [ ] send  [x] skip: ${reason}` : 'Decision: [ ] send  [x] skip';
  const next = t.slice(i).replace('Decision: [ ] send  [ ] skip', line);
  fs.writeFileSync(file, t.slice(0, i) + next);
}

test('skip reasons count per offer, propose one rule at 3 skips, save only on explicit G rules add, and pass that rule to review', () => {
  reset();
  const { file, keys } = seedDraftLeads(4, 'gtm');

  // 1st and 2nd skips: count increments, no proposal yet, no rule added automatically.
  markSkip(file, keys[0], 'agency, not a founder');
  markSkip(file, keys[1], 'agencies, wrong ICP');
  const sync1 = store.updateState((s) => dr.syncDrafts(s, profile, NOW));
  assert.equal(sync1.synced, 2);
  assert.equal(store.loadState().skipReasons['gtm|agency'].count, 2);
  assert.deepEqual(dr.skipRuleProposals(store.loadState(), profile, ov.loadOverlay()), []);
  assert.deepEqual(ov.loadOverlay().rules, [], 'Gate 10: never adds a rule by itself');

  // 3rd skip with the same kind of reason: one proposal surfaces in work, report and G ask rule.
  markSkip(file, keys[2], 'Agency');
  const sync2 = store.updateState((s) => dr.syncDrafts(s, profile, NOW));
  assert.equal(sync2.synced, 1);
  assert.equal(store.loadState().skipReasons['gtm|agency'].count, 3);
  assert.match(fs.readFileSync(file, 'utf8'), /Outcome: skipped \(Agency\): the lead is left\./);

  const items = wk.itemsOf(store.loadState(), profile, ov.loadOverlay(), NOW);
  const ruleItem = items.find((i) => i.reason === 'rule_due');
  assert.ok(ruleItem, 'rule_due surfaced');
  assert.equal(ruleItem.waitsForPerson, true, 'waits for the person; never wakes unattended');
  assert.equal(ruleItem.proposal.question, 'Skip agency leads for LoopA?');
  assert.match(wk.notifyLine(items, ov.loadOverlay()), /rule suggestion from repeated skips/);
  assert.match(rep.report(store.loadState(), profile, NOW, ov.loadOverlay()).text, /Rule suggestion: Skip agency leads for LoopA\? \(skipped 3 times; G ask rule\)\./);

  const ask = G('ask', 'rule');
  assert.equal(ask.code, 0, ask.stdout);
  assert.equal(ask.json.questions[0].header, 'Rule');
  assert.match(ask.json.questions[0].question, /Skip agency leads for LoopA\?/);
  assert.deepEqual(ov.loadOverlay().rules, [], 'still no rule until person approves');

  // Person approves via existing G rules add path (Gate 10).
  const added = G('rules', 'add', '--effect', 'exclude_term', '--value', 'agency', '--offer', 'gtm', '--words', 'Skip agency leads for LoopA');
  assert.equal(added.code, 0, added.stdout);
  assert.equal(added.json.rule.offerId, 'gtm');
  assert.deepEqual(dr.skipRuleProposals(store.loadState(), profile, ov.loadOverlay()), [], 'proposal cleared after adoption');
  assert.equal(G('ask', 'rule').json.proposals.length, 0);

  // Review handout gets that ONE confirmed rule for offer gtm (not for other, and never raw skipReasons).
  store.updateState((s) => {
    dd.addPosts(s, [{ url: 'https://x.com/new_gtm/status/1900000000000000201', author: 'new_gtm', source: 'x', text: 'Any recommendations for how to find customers?' }], { offerId: 'gtm' });
    dd.addPosts(s, [{ url: 'https://x.com/new_other/status/1900000000000000202', author: 'new_other', source: 'x', text: 'Any recommendations for an uptime alert tool?' }], { offerId: 'other' });
  });
  const handout = G('review', 'next').json;
  const allLeads = handout.batches.flatMap((b) => b.leads);
  const gtmLead = allLeads.find((l) => l.offer.id === 'gtm');
  const otherLead = allLeads.find((l) => l.offer.id === 'other');
  assert.deepEqual(gtmLead.rules, [{ effect: 'exclude_term', value: 'agency', words: 'Skip agency leads for LoopA' }]);
  assert.equal(otherLead.rules, undefined, 'offer-scoped rule does not leak to other offers');
  assert.doesNotMatch(JSON.stringify(handout), /skipReasons|wrong ICP/, 'raw skip history never enters review prompt');

  // Code filter honors offer-scoped exclude_term too.
  const s = store.emptyState();
  const dropped = dd.addPosts(s, [{ url: 'https://x.com/ag/status/1900000000000000203', author: 'ag', source: 'x', text: 'Our agency is looking for how to find customers?' }], { offerId: 'gtm', overlay: ov.loadOverlay() });
  assert.equal(dropped.added.length, 0);
  assert.match(dropped.dropped[0].reason, /^rule:exclude_term:/);
  const keptOther = dd.addPosts(s, [{ url: 'https://x.com/ag2/status/1900000000000000204', author: 'ag2', source: 'x', text: 'Our agency needs an uptime alert tool, any ideas?' }], { offerId: 'other', overlay: ov.loadOverlay() });
  assert.equal(keptOther.added.length, 1);

  // Dismissing a proposal hides it without adding any rule.
  store.updateState((st) => {
    for (let i = 0; i < 3; i++) dr.recordSkipReason(st, { offerId: 'gtm' }, 'recruiter', NOW);
  });
  assert.equal(dr.skipRuleProposals(store.loadState(), profile, ov.loadOverlay()).length, 1);
  assert.equal(G('rules', 'dismiss-skip', 'gtm|recruiter').code, 0);
  assert.equal(dr.skipRuleProposals(store.loadState(), profile, ov.loadOverlay()).length, 0);
});

test('rules stay consolidated (one active rule per decision with history) and writing SKILL checks for existing topic rules', () => {
  reset();
  const r1 = ov.addRule({ effect: 'min_score', value: 55, words: 'at least 55', date: '2026-11-20' });
  const r2 = ov.addRule({ effect: 'min_score', value: 70, words: 'raise bar to 70', date: '2026-11-28' });
  const minRules = ov.loadOverlay().rules.filter((r) => r.effect === 'min_score');
  assert.equal(minRules.length, 1, 'replaced instead of appended');
  assert.equal(minRules[0].value, 70);
  assert.equal(minRules[0].words, 'raise bar to 70');
  assert.equal(minRules[0].history.length, 1);
  assert.equal(minRules[0].history[0].words, 'at least 55');
  assert.equal(minRules[0].history[0].value, 55);
  assert.ok(r1.id && r2.id);

  // Cap rules consolidate too.
  ov.addRule({ effect: 'emails_per_day', value: 5, words: 'five a day', date: '2026-11-20' });
  ov.addRule({ effect: 'emails_per_day', value: 12, words: 'twelve a day', date: '2026-11-28' });
  const capRules = ov.loadOverlay().rules.filter((r) => r.effect === 'emails_per_day');
  assert.equal(capRules.length, 1);
  assert.equal(capRules[0].value, 12);
  assert.equal(capRules[0].history[0].value, 5);

  // Target-keyed exclude_term consolidates same target (case-insensitive) while keeping distinct targets separate.
  ov.addRule({ effect: 'exclude_term', value: 'agency', words: 'no agencies', date: '2026-11-20' });
  ov.addRule({ effect: 'exclude_term', value: 'Agency', words: 'definitely skip agencies', date: '2026-11-28' });
  ov.addRule({ effect: 'exclude_term', value: 'crypto', words: 'no crypto', date: '2026-11-28' });
  const exRules = ov.loadOverlay().rules.filter((r) => r.effect === 'exclude_term');
  assert.equal(exRules.length, 2);
  const agRule = exRules.find((r) => r.value.toLowerCase() === 'agency');
  assert.equal(agRule.words, 'definitely skip agencies');
  assert.equal(agRule.history[0].words, 'no agencies');

  // Writing SKILL.md requires checking for an existing rule on the same topic before adding.
  const writingMd = fs.readFileSync(path.join(ROOT, 'skills', 'writing', 'SKILL.md'), 'utf8');
  assert.match(writingMd, /check for an existing rule on the same topic/i);
  assert.match(writingMd, /replace.*merge.*keep both/i);
});

test('compact prunes old done leads and logs into archived counts while keeping suppression and contacted forever, and pruneResults removes old unreferenced files', () => {
  const s = store.emptyState();
  const old100 = new Date(NOW - 100 * 86400000).toISOString();
  const recent = new Date(NOW - 5 * 86400000).toISOString();

  const added = dd.addPosts(s, [
    { url: 'https://x.com/old_skip/status/1900000000000000301', author: 'old_skip', source: 'x', text: 'Anyone know how to find customers 1?' },
    { url: 'https://x.com/old_sent/status/1900000000000000302', author: 'old_sent', source: 'x', text: 'Anyone know how to find customers 2?' },
    { url: 'https://x.com/old_sup/status/1900000000000000303', author: 'old_sup', source: 'x', text: 'Anyone know how to find customers 3?' },
    { url: 'https://x.com/fresh/status/1900000000000000304', author: 'fresh', source: 'x', text: 'Anyone know how to find customers 4?' },
  ], { now: NOW });
  assert.equal(added.added.length, 4);
  const [kSkip, kSent, kSup, kFresh] = added.added;
  s.leads[kSkip].status = 'skipped'; s.leads[kSkip].statusAt = old100;
  s.leads[kSent].status = 'contacted'; s.leads[kSent].statusAt = old100;
  dd.markContacted(s, s.leads[kSent].personKey, { channel: 'x_reply', leadKey: kSent, now: Date.parse(old100) });
  dd.suppressPerson(s, s.leads[kSup].personKey, 'opt_out', Date.parse(old100));
  s.leads[kSup].statusAt = old100;
  dd.suppressDomain(s, 'nevermail.example', 'company_opt_out', Date.parse(old100));
  s.draftIds = { deadid: kSkip, liveid: kFresh };
  s.emails.drafts = {
    oldDraft: { id: 'oldDraft', status: 'sent', at: old100, leadKey: kSent },
    freshDraft: { id: 'freshDraft', status: 'approved', at: recent, leadKey: kFresh },
  };
  s.emails.sent = { 'old@example.org': old100 };
  s.spend = [
    { at: old100, kind: 'x_posts', cents: 0.6, leads: 2, search: true },
    { at: recent, kind: 'x_posts', cents: 0.6, leads: 1, search: true },
  ];
  s.rounds = [{ at: old100, needs: 1, ok: 1, added: 2 }, { at: recent, needs: 1, ok: 1, added: 1 }];
  s.wakes = [{ at: old100, counts: {} }, { at: recent, counts: {} }];
  s.runs = [{ at: old100, kind: 'work', items: 1 }, { at: recent, kind: 'work', items: 1 }];
  s.companies = { 'oldco.example': { domain: 'oldco.example', peopleDoneAt: old100 }, 'liveco.example': { domain: 'liveco.example', peopleDoneAt: null } };

  const res = dd.compact(s, { now: NOW });
  assert.equal(res.dropped, 3, 'old skipped, suppressed and >90d contacted leads archived');
  assert.deepEqual(Object.keys(s.leads), [kFresh], 'only fresh lead remains in state.leads');
  assert.deepEqual(s.archived.leads, { skipped: 1, contacted: 1, suppressed: 1 });
  assert.equal(s.archived.spend.count, 1);
  assert.equal(s.archived.spend.cents, 0.6);
  assert.equal(s.archived.rounds, 1);
  assert.equal(s.archived.companies, 1);
  assert.equal(s.spend.length, 1);
  assert.equal(s.rounds.length, 1);
  assert.equal(s.wakes.length, 1);
  assert.equal(s.runs.length, 1);
  assert.deepEqual(Object.keys(s.companies), ['liveco.example']);
  assert.deepEqual(Object.keys(s.draftIds), ['liveid']);
  assert.deepEqual(Object.keys(s.emails.drafts), ['freshDraft']);
  // Suppression and contacted MUST stay forever.
  assert.ok(s.contacted['x:old_sent'], 'contacted ledger preserved forever');
  assert.ok(s.suppress.ids['x:old_sup'], 'identity suppression preserved forever');
  assert.ok(s.suppress.domains['nevermail.example'], 'domain suppression preserved forever');
  assert.equal(s.emails.sent['old@example.org'], old100, 'emails.sent preserved forever');

  // pruneResults
  const rdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtm-results-'));
  try {
    const fOld = path.join(rdir, 'old.json');
    const fFresh = path.join(rdir, 'fresh.json');
    const fRepair = path.join(rdir, 'repair.json');
    for (const f of [fOld, fFresh, fRepair]) fs.writeFileSync(f, '{}');
    const dOld = new Date(NOW - 20 * 86400000);
    const dFresh = new Date(NOW - 2 * 86400000);
    fs.utimesSync(fOld, dOld, dOld);
    fs.utimesSync(fRepair, dOld, dOld);
    fs.utimesSync(fFresh, dFresh, dFresh);
    s.repairs.requests.r1 = { id: 'r1', status: 'open', rawPath: fRepair };
    const pr = router.pruneResults(s, NOW, { dir: rdir });
    assert.equal(pr.removed, 1);
    assert.equal(fs.existsSync(fOld), false);
    assert.equal(fs.existsSync(fFresh), true);
    assert.equal(fs.existsSync(fRepair), true);
  } finally {
    fs.rmSync(rdir, { recursive: true, force: true });
  }
});

test('busy router.lock records router_busy hold without stamping lastSearchAt or logging a completed round', async () => {
  reset();
  const lockFile = path.join(process.env.TENJIN_SKILLS_DIR, 'router.lock');
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'busy', at: Date.now() }));
  try {
    const out = await routed.runPostRound({
      profile,
      overlay: { rules: [] },
      client: new router.RouterClient({ bin: null }),
      now: NOW,
      lock: { lockFile, timeoutMs: 30, pollMs: 10 },
    });
    assert.ok(out.held.length > 0 && out.held.every((h) => h.status === 'router_busy'), JSON.stringify(out));
    const st = store.loadState();
    assert.equal(st.routed.lastSearchAt, null, 'lastSearchAt not stamped on router_busy');
    assert.equal(st.rounds.length, 0, 'no completed round logged on router_busy');
    assert.ok(st.held.some((h) => h.status === 'router_busy'), 'held records router_busy');
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
});
