import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, fixture, runGtm, tmpHome } from './helpers/env.mjs';
import { fake, runAnswer, specAnswer } from './helpers/fake-router.mjs';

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
const threads = await import(`${S}threads.mjs`);
const qs = await import(`${S}queryset.mjs`);
const queries = await import(`${S}queries.mjs`);
const qc = await import(`${S}querycheck.mjs`);
const hn = await import(`${S}hn.mjs`);
const search = await import(`${S}search.mjs`);
const fit = await import(`${S}fit.mjs`);
const geo = await import(`${S}geo.mjs`);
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

test('withRouterLock refreshes its timestamp during a long round and cleans up cleanly', async () => {
  const lockFile = path.join(process.env.TENJIN_SKILLS_DIR, 'refresh-test.lock');
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.rmSync(lockFile, { force: true });
  let firstAt = 0;
  let laterAt = 0;
  let contenderBlocked = false;
  await router.withRouterLock(async () => {
    firstAt = JSON.parse(fs.readFileSync(lockFile, 'utf8')).at;
    await new Promise((r) => setTimeout(r, 90));
    laterAt = JSON.parse(fs.readFileSync(lockFile, 'utf8')).at;
    // Even though 90ms > staleMs (60ms), periodic refresh kept the lock live so a contender cannot steal it.
    await assert.rejects(
      () => router.withRouterLock(async () => 'stolen', { lockFile, staleMs: 60, timeoutMs: 30, pollMs: 10 }),
      (e) => e instanceof router.RouterError && e.code === 'router_busy',
    );
    contenderBlocked = true;
  }, { lockFile, staleMs: 60, refreshMs: 20, timeoutMs: 200, pollMs: 10 });
  assert.ok(laterAt > firstAt, `lock timestamp refreshed (${firstAt} -> ${laterAt})`);
  assert.equal(contenderBlocked, true);
  assert.equal(fs.existsSync(lockFile), false, 'refreshed lock unlinked in finally');
});

test('searchStep, identity reads, company profiles, and fit recent posts do not permanently park on router_busy', async () => {
  reset();
  store.updateState((s) => {
    s.tenjin = { status: 'ready' };
    dd.addPosts(s, [{ url: 'https://x.com/busy_user/status/1', author: 'busy_user', text: 'Anyone know how to find customers?', postedAt: new Date(NOW - 3600000).toISOString(), source: 'x' }], { profile, overlay: { rules: [] }, phrase: 'how to find customers', offerId: 'gtm', now: NOW });
    const k = Object.keys(s.leads)[0];
    s.leads[k].status = 'reviewed';
    s.companies['busy.example'] = { domain: 'busy.example', name: null, offerId: 'gtm', source: 'person', foundAt: new Date(NOW).toISOString(), peopleDoneAt: null };
    const fp = dd.resolvePerson(s, ['linkedin:fit-busy'], { name: 'Fit Busy', now: new Date(NOW).toISOString() });
    dd.addFitLead(s, { key: 'fit:busy.example:fit-busy', person: { ...fp, name: 'Fit Busy', profileUrl: 'https://www.linkedin.com/in/fit-busy' }, source: 'people', text: '', phrase: null, offerId: 'gtm', now: NOW });
  });
  const lockFile = path.join(process.env.TENJIN_SKILLS_DIR, 'router.lock');
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'busy', at: Date.now() }));
  const busyLock = { lockFile, timeoutMs: 25, pollMs: 10 };
  try {
    const stepOut = await search.searchStep({ profile, overlay: { rules: [] }, now: NOW, routerClient: new router.RouterClient({ bin: null }), lock: busyLock });
    assert.equal(stepOut.routed.busy, true);
    assert.equal(store.loadState().search.lastAt, null, 'searchStep does not stamp search.lastAt when routed search is router_busy');

    await routed.runIdentityReads({ client: new router.RouterClient({ bin: null }), now: NOW, lock: busyLock });
    const postKey = Object.keys(store.loadState().leads).find((k) => !k.startsWith('fit:'));
    assert.equal(store.loadState().leads[postKey].identityHeld, undefined, 'identityHeld not permanently set on router_busy');

    await fit.runCompanyProfiles({ client: new router.RouterClient({ bin: null }), now: NOW, lock: busyLock });
    assert.equal(store.loadState().companies['busy.example'].profileHeld, undefined, 'profileHeld not permanently set on router_busy');

    await fit.runRecentPosts({ client: new router.RouterClient({ bin: null }), now: NOW, lock: busyLock });
    assert.equal(store.loadState().leads['fit:busy.example:fit-busy'].postsRead, undefined, 'postsRead not permanently set on router_busy');
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
});

test('runIdentityReads deduplicates same-person leads in one round and caches identityReadAt across rounds', async () => {
  reset();
  const xp = fixture('router/x-profile.json');
  const result = { user: { ...xp.result.user, username: 'same_person', name: 'Pat Rivera', location: 'San Francisco, CA' } };
  const f = fake({ answers: [specAnswer(xp.host), runAnswer(xp.host, result)] });
  const cli = (fk) => new router.RouterClient({ bin: fk.bin, timeouts: { ...router.TIMEOUTS, shutdown: 500, collect: 40, poll: 10 } });
  store.updateState((s) => {
    dd.addPosts(s, [
      { url: 'https://x.com/same_person/status/1', author: 'same_person', text: 'Anyone know how to find customers for offer A?', postedAt: new Date(NOW - 3600000).toISOString(), source: 'x' },
      { url: 'https://x.com/same_person/status/2', author: 'same_person', text: 'Anyone know how to find customers for offer B?', postedAt: new Date(NOW - 1800000).toISOString(), source: 'x' },
    ], { profile, overlay: { rules: [] }, phrase: 'how to find customers', offerId: 'gtm', now: NOW });
    for (const l of Object.values(s.leads)) l.status = 'reviewed';
  });
  const r1 = await routed.runIdentityReads({ client: cli(f), now: NOW });
  assert.equal(r1.reads, 1, 'two leads for the same person produce one identity lookup');
  assert.equal(r1.ok, 1, 'single lookup succeeded');
  const st1 = store.loadState();
  const leads1 = Object.values(st1.leads);
  assert.equal(leads1.length, 2);
  assert.ok(leads1.every((l) => l.identityRead), 'both leads marked identityRead');
  const p = st1.people[leads1[0].personKey];
  assert.equal(p.country, 'US', 'San Francisco, CA parsed as US');
  assert.ok(p.identityReadAt, 'person records identityReadAt cache timestamp');
  assert.equal(st1.spend.length, 1, 'spend counted once for shared person lookup');

  // A third lead for the same person in a later round reuses cached identity without paying again.
  store.updateState((s) => {
    dd.addPosts(s, [
      { url: 'https://x.com/same_person/status/3', author: 'same_person', text: 'Anyone know how to find customers again?', postedAt: new Date(NOW - 600000).toISOString(), source: 'x' },
    ], { profile, overlay: { rules: [] }, phrase: 'how to find customers', offerId: 'gtm', now: NOW });
    for (const l of Object.values(s.leads)) if (l.status === 'new') l.status = 'reviewed';
  });
  const r2 = await routed.runIdentityReads({ client: cli(fake({ answers: [] })), now: NOW + 60000 });
  assert.equal(r2.reads, 0, 'cached person skips paid lookup on later round');
  assert.ok(Object.values(store.loadState().leads).every((l) => l.identityRead), 'new lead marked identityRead from cache');
});

test('geo.countryFrom handles US states, CA/AU provinces, and avoids CA/DE/IN/IL false collisions', () => {
  assert.equal(geo.countryFrom('San Francisco, CA'), 'US');
  assert.equal(geo.countryFrom('Palo Alto, CA'), 'US');
  assert.equal(geo.countryFrom('Los Angeles, CA'), 'US');
  assert.equal(geo.countryFrom('Austin, TX 78701'), 'US');
  assert.equal(geo.countryFrom('Denver, CO'), 'US');
  assert.equal(geo.countryFrom('Wilmington, DE'), 'US');
  assert.equal(geo.countryFrom('Indianapolis, IN'), 'US');
  assert.equal(geo.countryFrom('Remote (US)'), 'US');
  assert.equal(geo.countryFrom('Waterloo, ON'), 'CA');
  assert.equal(geo.countryFrom('Victoria, BC'), 'CA');
  assert.equal(geo.countryFrom('Toronto, CA'), 'CA');
  assert.equal(geo.countryFrom('Adelaide, SA'), 'AU');
  assert.equal(geo.countryFrom('Newcastle, NSW'), 'AU');
  assert.equal(geo.countryFrom('Berlin, DE'), 'DE');
  assert.equal(geo.countryFrom('Stuttgart, DE'), 'DE');
  assert.equal(geo.countryFrom('Mumbai, IN'), 'IN');
  assert.equal(geo.countryFrom('Remote (UK)'), 'GB');
  // Ambiguous or non-matching strings safely return null (never misclassified).
  assert.equal(geo.countryFrom('SmallTown, CA'), null);
  assert.equal(geo.countryFrom('Tel Aviv, IL'), null);
  assert.equal(geo.countryFrom('Built for us'), null);
  assert.equal(geo.countryFrom('Paris, or London'), null);
  assert.equal(geo.countryFrom('Berlin / Toronto'), null);
});

test('writing passes grounded buyer title/company context and warns non-blockingly on generic drafts', () => {
  reset();
  let key;
  store.updateState((s) => {
    s.companies['acme-data.example'] = { domain: 'acme-data.example', name: 'Acme Data', size: '50-200', country: 'US', foundAt: new Date(NOW).toISOString(), peopleDoneAt: new Date(NOW).toISOString() };
    const p = dd.resolvePerson(s, ['linkedin:vp-eng'], { name: 'Dana Chen', now: new Date(NOW).toISOString() });
    p.company = 'Acme Data';
    p.domain = 'acme-data.example';
    key = 'fit:acme-data.example:vp-eng';
    dd.addFitLead(s, { key, person: { ...p, name: 'Dana Chen', profileUrl: 'https://www.linkedin.com/in/vp-eng' }, source: 'people', text: '', phrase: null, offerId: 'gtm', now: NOW });
    s.leads[key].title = 'VP of Platform Engineering';
    s.leads[key].status = 'reviewed';
    s.leads[key].channelProposed = 'linkedin_note';
    s.leads[key].identityRead = true;
  });
  const s = store.loadState();
  const { request } = w.buildRoundRequest({ state: s, profile, now: NOW });
  assert.match(request.prompt, /VP of Platform Engineering/, 'grounded title passed in writer prompt');
  assert.match(request.prompt, /acme-data\.example/, 'grounded company_info passed in writer prompt');
  assert.match(request.prompt, /50-200/, 'company size passed in writer prompt');

  // Generic draft (>80 chars, mentions neither Acme Data nor Platform Engineering) gets a non-blocking warning, still saved.
  const genericText = 'Hi there, I wanted to share LoopA with you because our team builds software that helps growing businesses reach more buyers every single week.';
  const outGeneric = w.applyWriteResult(s, { leads: { [key]: { linkedin_note: { text: genericText }, email: { subject: 'LoopA', text: genericText } } } }, { keys: [key], profile, now: NOW });
  assert.deepEqual(outGeneric.written, [key], 'generic draft is not blocked');
  assert.ok((outGeneric.warnings[key] || []).some((msg) => /generic draft/.test(msg)), `expected generic warning, got ${JSON.stringify(outGeneric.warnings)}`);

  // Tailored draft mentioning company / role triggers zero warnings.
  const tailored = 'Hi Dana, we built LoopA for teams like Acme Data doing Platform Engineering outreach without manual digging every week.';
  assert.deepEqual(w.draftSpecificityWarnings(s.leads[key], 'linkedin_note', { text: tailored }, s, profile), []);
});

test('cross-post text deduplication merges identical X and Reddit posts into one lead with alsoAt', () => {
  reset();
  const s = store.emptyState();
  const body = 'Our whole outbound workflow broke when the old Reddit research tool shut down last week and we still have no replacement.';
  const r1 = dd.addPosts(s, [
    { url: 'https://x.com/founder_x/status/1900000000000001001', author: 'founder_x', source: 'x', text: body, postedAt: new Date(NOW - 3600000).toISOString() },
  ], { profile, overlay: { rules: [] }, phrase: 'reddit research', offerId: 'gtm', now: NOW });
  assert.equal(r1.added.length, 1);

  const r2 = dd.addPosts(s, [
    { url: 'https://www.reddit.com/r/startups/comments/abc123/broken_workflow/', author: 'founder_rd', source: 'reddit', subreddit: 'startups', text: `Broken workflow\n${body}`, postedAt: new Date(NOW - 1800000).toISOString() },
  ], { profile, overlay: { rules: [] }, phrase: 'reddit research', offerId: 'gtm', subreddits: ['startups'], now: NOW });
  assert.equal(r2.added.length, 0, 'cross-post on Reddit is deduplicated against existing X lead');
  assert.equal(r2.repeated, 1);
  const existing = s.leads[r1.added[0]];
  assert.ok((existing.alsoAt || []).includes('https://www.reddit.com/r/startups/comments/abc123/broken_workflow/'), 'duplicate URL preserved in alsoAt');

  // Short generic posts from different people are NOT falsely merged.
  const r3 = dd.addPosts(s, [
    { url: 'https://x.com/p1/status/1900000000000001002', author: 'p1', source: 'x', text: 'Anyone know a good CRM tool?' },
    { url: 'https://x.com/p2/status/1900000000000001003', author: 'p2', source: 'x', text: 'Anyone know a good CRM tool?' },
  ], { profile, overlay: { rules: [] }, phrase: 'crm', offerId: 'gtm', now: NOW });
  assert.equal(r3.added.length, 2, 'short generic asks stay distinct');
});

test('web discussion filter excludes dev.to tutorials and Product Hunt launches while keeping real discussions', () => {
  assert.equal(queries.DISCUSSION_HOSTS.includes('dev.to'), false, 'dev.to removed from DISCUSSION_HOSTS');
  assert.equal(queries.isDiscussion('https://dev.to/alice/7-best-ai-tools-for-outbound'), false);
  assert.equal(queries.isDiscussion('https://www.producthunt.com/posts/some-launch'), false);
  assert.equal(queries.isDiscussion('https://www.producthunt.com/discussions/looking-for-outbound-tool'), true);
  assert.equal(queries.isDiscussion('https://github.com/org/repo'), false);
  assert.equal(queries.isDiscussion('https://github.com/org/repo/issues/42'), true);
  assert.equal(queries.isDiscussion('https://www.indiehackers.com/post/how-we-get-users-123'), true);
});

test('first-round backlog window is 90 days, and per-query window and sort flow to routed inputs', async () => {
  reset();
  const s = store.emptyState();
  const firstSince = routed.sinceOf(s, NOW);
  assert.equal(firstSince, new Date(NOW - 90 * 86400000).toISOString().slice(0, 10), 'first round uses 90-day backlog');
  const firstHnDays = Math.round((NOW - hn.sinceTsOf(s, NOW) * 1000) / 86400000);
  assert.equal(firstHnDays, 90, 'HN first round uses 90-day backlog');

  s.routed.lastSearchAt = new Date(NOW - 30 * 86400000).toISOString();
  const laterSince = routed.sinceOf(s, NOW);
  assert.equal(laterSince, new Date(NOW - 14 * 86400000).toISOString().slice(0, 10), 'later rounds cap catch-up at 14 days');

  const multiProfile = {
    ...profile,
    sources: ['x', 'reddit'],
    offers: [{
      ...profile.offers[0],
      queries: {
        x: [
          { text: 'reddit research tool lang:en -filter:retweets', sort: 'latest', window: 'month' },
          'outbound workflow lang:en -filter:retweets',
        ],
        reddit: [
          { text: 'subreddit:startups gummysearch alternative', sort: 'new', window: 'year' },
        ],
      },
    }],
  };
  const needs = routed.postNeeds({ profile: multiProfile, overlay: { rules: [] }, state: s, now: NOW });
  assert.equal(needs.length, 3, 'multiple short queries per source all schedule');
  const rdNeed = needs.find((n) => n.kind === 'reddit_posts');
  assert.equal(rdNeed.fields.sort, 'new');
  assert.equal(rdNeed.fields.window, 'year');
  const xLatest = needs.find((n) => n.kind === 'x_posts' && n.fields.sort === 'latest');
  assert.equal(xLatest.fields.window, 'month');

  // addQuery also accepts window and sort.
  const addedQ = qs.addQuery(s, multiProfile, { offerId: 'gtm', source: 'reddit', text: 'subreddit:startups cold outreach', window: 'all', sort: 'new', now: NOW });
  assert.equal(addedQ.window, 'all');
  assert.equal(addedQ.sort, 'new');
});

test('runRound short-circuits remaining needs of the same search kind after one paid 404', async () => {
  reset();
  const li = fixture('router/linkedin-posts.json');
  const p2 = {
    ...profile,
    sources: ['linkedin'],
    offers: [
      { ...profile.offers[0], queries: { linkedin: ['reddit research tool', 'outbound automation'] } },
    ],
  };
  // Only ONE 404 answer is queued; if the second LinkedIn query tried calling the router, the fake would fail.
  const f = fake({ answers: [specAnswer(li.host), { status: 'failed', reason: 'upstream answered http 404' }] });
  const cli = new router.RouterClient({ bin: f.bin, timeouts: { ...router.TIMEOUTS, shutdown: 500, collect: 40, poll: 10 } });
  const res = await routed.runPostRound({ profile: p2, overlay: { rules: [] }, client: cli, now: NOW });
  assert.equal(res.needs, 2);
  assert.equal(res.ok, 0);
  assert.equal(f.calls().filter((c) => c.query).length, 1, 'second LinkedIn search did not call or pay router after first 404');
  const held404 = store.loadState().held.filter((h) => h.status === 'paid_404');
  assert.equal(held404.length, 2, 'both searches held as paid_404 so later rounds do not pay');
});

test('runThreadReads reads kept HN and Reddit threads once, attaches threadContext, and caps kept commenters at 2 per thread', async () => {
  reset();
  const rd = fixture('router/reddit-glim.json');
  const threadUrl = 'https://www.reddit.com/r/startups/comments/thr1/gummysearch_shutdown/';
  const hnUrl = 'https://news.ycombinator.com/item?id=55000001';
  store.updateState((s) => {
    s.tenjin = { status: 'ready' };
    const r = dd.addPosts(s, [
      { url: threadUrl, author: 'orig_poster', source: 'reddit', subreddit: 'startups', text: 'GummySearch is shutting down, what are folks using for Reddit research now?', postedAt: new Date(NOW - 7200000).toISOString() },
      { url: hnUrl, author: 'hn_op', source: 'hn', text: 'Ask HN: Best workflow for finding buyers on Reddit and HN?', postedAt: new Date(NOW - 7200000).toISOString() },
    ], { profile, overlay: { rules: [] }, phrase: 'reddit research', offerId: 'gtm', subreddits: ['startups'], now: NOW });
    for (const k of r.added) s.leads[k].status = 'reviewed';
  });

  const hnFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      id: 55000001,
      type: 'story',
      author: 'hn_op',
      children: [
        { id: 55000002, author: 'hn_op', text: 'OP follow-up comment that should be skipped because we already have OP.', created_at_i: 1795596100, points: 50 },
        { id: 55000003, author: 'shorty', text: 'same here', created_at_i: 1795596200, points: 20 },
        { id: 55000004, author: 'workflow_dev', text: 'My whole product ran on those Reddit searches and now I am hacking together scripts every night.', created_at_i: 1795596300, points: 40 },
      ],
    }),
  });
  const redditComments = {
    comment_count: 5,
    comments: [
      { id: 'c_op', author: 'orig_poster', body: 'Thanks everyone for the ideas so far, still checking options for my team.', score: 50 },
      { id: 'c_bot', author: 'AutoModerator', body: 'Please remember to follow the subreddit rules when posting links here.', score: 99 },
      { id: 'c1', author: 'commenter_one', body: 'I hate that none of the replacements can search Reddit comments cleanly for our outbound team.', score: 45, created_utc: 1795596400 },
      { id: 'c2', author: 'commenter_two', body: 'My whole workflow ran on them and now I manually check five subreddits every morning.', score: 30, created_utc: 1795596500 },
      { id: 'c3', author: 'commenter_three', body: 'We had to build a brittle scraper workaround just to monitor customer complaints each week.', score: 15, created_utc: 1795596600 },
    ],
  };
  const f = fake({ answers: [specAnswer(rd.host), runAnswer(rd.host, redditComments, { cost: ['provider price 0.005 USD'] })] });
  const cli = new router.RouterClient({ bin: f.bin, timeouts: { ...router.TIMEOUTS, shutdown: 500, collect: 40, poll: 10 } });

  const tr = await threads.runThreadReads({ profile, overlay: { rules: [] }, fetch: hnFetch, client: cli, now: NOW });
  assert.equal(tr.hn, 1);
  assert.equal(tr.reddit, 1);
  assert.equal(tr.added, 4, '1 HN commenter + 3 Reddit commenters sent to review (OP, bot, short comment filtered)');

  // A second run does not re-read either thread.
  const tr2 = await threads.runThreadReads({ profile, overlay: { rules: [] }, fetch: hnFetch, client: new router.RouterClient({ bin: fake({ answers: [] }).bin }), now: NOW + 1000 });
  assert.deepEqual(tr2, { hn: 0, reddit: 0, added: 0 });

  // Review handout attaches threadContext on comment leads; applyReview caps kept commenters at 2 per thread (highest scores win).
  const s = store.loadState();
  const hand = ing.reviewHandout(s, profile, 25, { rules: [] });
  const rdComments = hand.filter((h) => h.source === 'reddit' && h.isComment);
  assert.equal(rdComments.length, 3);
  assert.ok(rdComments.every((h) => h.threadContext && h.threadContext.includes('GummySearch')));
  const byAuthor = Object.fromEntries(rdComments.map((h) => [h.author, h]));
  const reviews = [
    { key: byAuthor.commenter_one.key, fit: 95, intent: 90, timing: 85, quote: 'none of the replacements can search Reddit comments', line: 'Strong pain', channel: 'reddit_comment', keep: true },
    { key: byAuthor.commenter_two.key, fit: 85, intent: 85, timing: 80, quote: 'manually check five subreddits every morning', line: 'Clear workaround', channel: 'reddit_comment', keep: true },
    { key: byAuthor.commenter_three.key, fit: 70, intent: 70, timing: 70, quote: 'build a brittle scraper workaround', line: 'Third commenter', channel: 'reddit_comment', keep: true },
    ...hand.filter((h) => h.source === 'hn' && h.isComment).map((h) => ({ key: h.key, fit: 90, intent: 85, timing: 80, quote: 'hacking together scripts every night', line: 'HN commenter workaround', channel: 'hn_reply', keep: true })),
  ];
  assert.deepEqual(ing.checkReview({ reviews }, s), []);
  const applied = ing.applyReview(s, { reviews }, { overlay: { rules: [] }, now: NOW });
  assert.equal(applied.kept.length, 3, '2 top Reddit commenters + 1 HN commenter kept');
  assert.equal(s.leads[byAuthor.commenter_three.key].status, 'skipped', '3rd commenter on same Reddit thread capped');
  assert.equal(s.leads[byAuthor.commenter_three.key].skipReason, 'thread_commenter_cap');
});

test('should-keep fixture (PR #4 review): realistic posts, blogs, short queries, question-first drafts, on-topic readThread, and no auto-retire', async () => {
  reset();
  const s = store.emptyState();
  // 1. All realistic signal posts (including launches with pain, Show HN, listicles, guides, Medium, Substack, founder blogs) reach review.
  const shouldKeepPosts = [
    { url: 'https://x.com/u1/status/2001', author: 'u1', source: 'x', text: 'Any recommendations? My app needs image generation and I do not want another monthly subscription.' },
    { url: 'https://x.com/u2/status/2002', author: 'u2', source: 'x', text: 'Has anyone solved this? Our tool calls four paid APIs and each one wants its own key and billing account.' },
    { url: 'https://x.com/u3/status/2003', author: 'u3', source: 'x', text: 'We just launched our agent tool. Hardest part by far: every API wants its own key, card and dashboard.' },
    { url: 'https://news.ycombinator.com/item?id=56000001', author: 'u4', source: 'hn', text: 'Show HN: a small coding agent. The worst part of building it was paying for six different search APIs.' },
    { url: 'https://www.reddit.com/r/startups/comments/p5/tools/', author: 'u5', source: 'reddit', subreddit: 'startups', text: '5 tools I tried to give my agent web search, and why none of them stuck' },
    { url: 'https://www.reddit.com/r/startups/comments/p6/guide/', author: 'u6', source: 'reddit', subreddit: 'startups', text: 'Guide to giving Claude Code web search (it took me 3 days and 4 API keys, never again)' },
    { url: 'https://medium.com/@founder/i-wasted-a-week-on-agent-api-keys', author: 'u7', source: 'web', text: 'I wasted a week on agent API keys and billing accounts just to add web search.' },
    { url: 'https://founder.substack.com/p/agent-api-keys', author: 'u8', source: 'web', text: 'Every paid API wants its own credit card and dashboard before our agent can call it.' },
    { url: 'https://acme.dev/blog/agent-api-keys', author: 'u9', source: 'web', text: 'I wasted a week on agent API keys while building our Claude Code workflow.' },
  ];
  const r = dd.addPosts(s, shouldKeepPosts, { profile, overlay: { rules: [] }, phrase: 'agent api keys', offerId: 'gtm', subreddits: ['startups'], now: NOW });
  assert.equal(r.added.length, shouldKeepPosts.length, `none of the ${shouldKeepPosts.length} should-keep posts may be dropped; dropped: ${JSON.stringify(r.dropped)}`);

  // 2. All short keyword / natural queries pass checkQuery without style refusals.
  const offer = profile.offers[0];
  for (const [src, qtext] of [
    ['web', 'agent API keys pain'],
    ['web', 'people on Reddit asking how to give Claude Code web search'],
    ['x', 'claude code image generation'],
    ['reddit', 'claude code api keys'],
    ['linkedin', 'how do you pay for APIs your AI agent uses'],
  ]) {
    assert.deepEqual(qc.checkQuery(src, qtext, offer), [], `${src} query "${qtext}" must pass`);
  }

  // 3. Question-first and work-first drafts with no product name or link pass checkDraft.
  const lead = { kind: 'post', offerId: 'gtm', url: 'https://x.com/u1/status/2001' };
  for (const draft of [
    'How are you handling image generation inside Claude Code right now, a separate API key or something else?',
    'Happy to run that exact search for you and paste what comes back, if that helps.',
  ]) {
    assert.deepEqual(w.checkDraft(lead, 'x_reply', { text: draft }, profile), [], `question-first draft must pass: ${draft}`);
  }

  // 4. On-topic thread marked readThread: true with keep: false still gets its comments read.
  const hnLeadKey = r.added.find((k) => s.leads[k].source === 'hn');
  const hand = ing.reviewHandout(s, profile, 25, { rules: [] });
  const batch0 = hand.filter((h) => h.batch === 0);
  const reviews = batch0.map((h) => (
    h.key === hnLeadKey
      ? { key: h.key, fit: 40, intent: 35, timing: 80, quote: 'paying for six different search APIs', line: 'Launch post on topic; read comments for buyers', channel: 'hn_reply', keep: false, readThread: true }
      : { key: h.key, fit: 30, intent: 30, timing: 50, quote: h.text.slice(0, 24), line: 'not buyer', channel: h.channels[0], keep: false }
  ));
  assert.deepEqual(ing.checkReview({ reviews }, s), []);
  ing.applyReview(s, { reviews }, { overlay: { rules: [] }, now: NOW });
  assert.equal(s.leads[hnLeadKey].status, 'skipped');
  assert.equal(s.leads[hnLeadKey].readThread, true);
  store.updateState((st) => Object.assign(st, s));
  const hnFetch = async () => ({
    ok: true, status: 200,
    json: async () => ({
      id: 56000001, type: 'story', author: 'u4',
      children: [{ id: 56000002, author: 'buyer_in_comments', text: 'Same pain here, we are looking for one wallet for all our agent API calls right now.', created_at_i: 1795596300, points: 25 }],
    }),
  });
  const tr = await threads.runThreadReads({ profile, overlay: { rules: [] }, fetch: hnFetch, client: new router.RouterClient({ bin: fake({ answers: [] }).bin }), now: NOW });
  assert.equal(tr.hn, 1, 'on-topic skipped HN thread still read for commenters');
  assert.equal(tr.added, 1);

  // 5. Model-added queries are NOT silently auto-retired after 2 dry rounds during runPostRound.
  reset();
  const xFx = fixture('router/x-posts.json');
  const addedQ = store.updateState((st) => {
    const q1 = qs.addQuery(st, profile, { offerId: 'gtm', source: 'x', text: 'claude code image generation', now: NOW });
    st.queryYield[`query:${q1.id}`] = { offerId: 'gtm', source: 'x', rounds: 5, found: 0, kept: 0, history: [] };
    return q1;
  });
  const f = fake({ answers: [specAnswer(xFx.host), runAnswer(xFx.host, { tweets: [] })] });
  const cli = new router.RouterClient({ bin: f.bin, timeouts: { ...router.TIMEOUTS, shutdown: 500, collect: 40, poll: 10 } });
  const res = await routed.runPostRound({ profile: { ...profile, offers: [profile.offers[0]], sources: ['x'] }, overlay: { rules: [] }, client: cli, now: NOW });
  assert.equal(res.needs, 1, 'dry model query was not silently auto-retired');
  assert.equal(store.loadState().queries[addedQ.id].status, 'active');
  assert.match(f.calls()[1].input.query, /lang:en.*-filter:retweets/, 'plain X query had lang:en -filter:retweets added in code');
});
