#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { gatesHash } from './lib/release.mjs';
import { SKILL_DIR } from './lib/paths.mjs';
import { loadState, updateState, view, applyOps } from './lib/store.mjs';
import { addRule, loadOverlay, removeRule } from './lib/overlay.mjs';
import { readProfile, setProfile, validateProfile } from './lib/profile.mjs';
import { hintState } from './lib/tenjin.mjs';
import { isBatchDenied, batchMode, cleanupStale, isActive, touchBatch } from './lib/batch.mjs';
import { runWatcher } from './lib/watcher.mjs';
import { watcherStatus } from './lib/lease.mjs';
import { workList, leave, askFirst } from './lib/work.mjs';
import { frequencyOf, periodStart } from './lib/schedule.mjs';
import { logRun } from './lib/runlog.mjs';
import './lib/steps.mjs';
import { checkPostFile, ingestPostFile, reviewHandout, checkReview, applyReview, summarizeReview, batchesOf } from './lib/ingest.mjs';
import { searchPlan, searchDone } from './lib/search.mjs';
import { runHn } from './lib/hn.mjs';
import { runPostRound, runIdentityReads } from './lib/routed.mjs';
import { runThreadReads } from './lib/threads.mjs';
import { report } from './lib/report.mjs';
import { startQuestions, tenjinAsk, validateAsk, EMAIL_MODE_OF, SOURCES_OF } from './lib/questions.mjs';
import { pushSettings } from './lib/pushsettings.mjs';
import { hintLines, outdatedLine, tenjinOffer } from './lib/prices.mjs';
import { offersOf, isLegacy } from './lib/offers.mjs';
import { buildRoundRequest, parseRoundResult, applyWriteResult } from './lib/writing.mjs';
import { pickQuestions, pickLead, openPlan, markSentSocial } from './lib/outreach.mjs';
import { openPage, copyToClipboard } from './lib/open.mjs';
import { runFitRound, addCompanies, unprocessed } from './lib/fit.mjs';
import { buildCandidate, approveEmail, nextEmail, markSent, resolveUnknown, repliesDue, recordReply, unknownList, MODES, viaOf, emailState } from './lib/email.mjs';
import { resolveAddress } from './lib/lookup.mjs';
import { recordEmailConsent, revokeConsent, confirmDryRun, consentStatus } from './lib/consent.mjs';
import { suppressPerson, suppressDomain, resolvePerson, compact } from './lib/dedupe.mjs';
import { emailQuestion, rcAtPush, rcReminder, skipRuleQuestion } from './lib/questions.mjs';
import { pruneResults } from './lib/router.mjs';
import { followUpCandidates, startFollowUp, skipFollowUp, followUpQuestions, recordSocialReply } from './lib/followup.mjs';
import { prepUnattended } from './lib/email-prep.mjs';
import { checkRelease, applyUpdate, recordRelease } from './lib/release.mjs';
import { openBatch, closeBatch } from './lib/batch.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dropStaleHolds, staleHoldsLine } from './lib/codeid.mjs';
import { checkQueries, checkQuery, normalizeQuerySpec, SOURCES as QUERY_SOURCES } from './lib/querycheck.mjs';
import { testQuery, testQueries } from './lib/qtest.mjs';
import { addQuery, removeQuery, pinQuery, queriesTable } from './lib/queryset.mjs';
import { searchOptions } from './lib/searchopts.mjs';
import { showRepair, applyRepair, listRepairs } from './lib/repairs.mjs';
import { writeDrafts, syncDrafts, checkDraftsDir, draftsDir, parked, approvedReplies, recordSkipReason, skipRuleProposals, markSkipRuleAdopted, dismissSkipProposal } from './lib/drafts.mjs';

// G is this file. Every command prints one JSON object. State, rules and profile live in ~/.tenjin-skills/gtm-loop/.
export function parseArgs(argv) {
  const _ = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[k] = true;
      else { flags[k] = next; i++; }
    } else _.push(a);
  }
  return { _, flags };
}

const out = (o) => { process.stdout.write(`${JSON.stringify(o, null, 2)}\n`); };
export class CliError extends Error {}
const fail = (msg) => { throw new CliError(msg); };
export const readJsonFile = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    return fail(`cannot read ${f}: ${e.message}`);
  }
};

// Command handlers: name -> (ctx) => result. Each step of the build adds its commands with `register`.
export const commands = {};
export const register = (name, fn) => { commands[name] = fn; };

register('gates', ({ flags }) => {
  const h = gatesHash(SKILL_DIR);
  if (flags.write) {
    const f = path.join(SKILL_DIR, 'manifest.json');
    const m = readJsonFile(f);
    fs.writeFileSync(f, `${JSON.stringify({ ...m, gatesHash: h }, null, 2)}\n`);
  }
  return { gatesHash: h };
});
register('tenjin', ({ sub, args }) => {
  if (sub === 'ask-done') {
    const answer = args[1];
    if (!['yes', 'no'].includes(answer)) return fail('tenjin ask-done yes|no');
    return updateState((s) => {
      const nowIso = new Date().toISOString();
      s.tenjin = { ...(s.tenjin || {}), askedAt: nowIso, ...(answer === 'no' ? { declinedAt: nowIso } : {}) };
      if (answer === 'yes') {
        s.tenjinSetup = { at: nowIso, period: periodStart(Date.now(), frequencyOf(readProfile())) };
        if (!s.held.some((h) => h.reason === 'tenjin_setup')) s.held.push({ reason: 'tenjin_setup', detail: 'waiting for Tenjin to be ready' });
      }
      return { asked: true, answer };
    });
  }
  const h = hintState();
  updateState((s) => {
    if (h.status === 'ready') {
      s.tenjinSetup = null;
      s.held = (s.held || []).filter((x) => x.reason !== 'tenjin_setup');
    }
    s.tenjin = { ...s.tenjin, status: h.status, version: h.version || null, checkedAt: new Date().toISOString() };
  });
  return {
    ...h,
    next: h.status === 'ready'
      ? 'Tenjin is funded and ready. Use live G query test and routed searches (G hn, G search route, G fit route); do not offer a free-only search round first.'
      : 'Tenjin is not ready. Before any step that uses Tenjin or any free fallback, ask the person to set up, update or fund Tenjin via G ask tenjin (naming its benefits and estimated costs) and record G tenjin ask-done yes|no.',
  };
});
register('profile', ({ sub, args, flags }) => {
  if (!sub) return { profile: readProfile() };
  if (sub !== 'set') return fail('profile takes no sub-command or set');
  if (flags.json === undefined && flags.file === undefined && args[1] === 'drafts.dir') return { profile: setProfile({ drafts: { dir: checkDraftsDir(args[2] || fail('profile set drafts.dir <folder>')) } }) };
  const patch = flags.json ? JSON.parse(flags.json) : flags.file ? readJsonFile(flags.file) : fail('profile set needs --json or --file');
  const bad = validateProfile(patch);
  if (bad.length) return fail(bad.join('; '));
  return { profile: setProfile(patch) };
});
register('rules', ({ sub, rest, flags }) => {
  if (!sub) return { rules: loadOverlay().rules };
  if (sub === 'add') {
    if (!flags.effect || !flags.words) return fail('rules add needs --effect and --words');
    const rule = addRule({ effect: flags.effect, value: flags.value === undefined ? null : flags.value, words: flags.words, offerId: typeof flags.offer === 'string' ? flags.offer : null });
    updateState((s) => markSkipRuleAdopted(s, rule));
    return { rule };
  }
  if (sub === 'dismiss-skip') {
    if (!rest[0]) return fail('rules dismiss-skip <proposal id>');
    return { dismissed: updateState((s) => dismissSkipProposal(s, rest[0])) };
  }
  if (sub === 'remove') return { removed: removeRule(rest[0]) };
  return fail('rules, rules add, rules remove <id>, rules dismiss-skip <id>');
});
register('state', () => view(loadState()));
register('work', ({ flags }) => {
  cleanupStale();
  // A turn the watcher woke is unattended: nobody can say yes in it, so code refuses every command that needs a person's yes.
  if (flags.unattended) openBatch({ mode: 'unattended' });
  // Old finished leads and aged logs go; the suppression lists and the contacted ledger never do.
  const compacted = updateState((s) => { compact(s); return s; });
  try { pruneResults(compacted); } catch {}
  const staleHolds = updateState((s) => dropStaleHolds(s));
  // Drafts from before the file existed (or written by a round that did not reach it) get their section first, then the marks are read.
  updateState((s) => writeDrafts(s, readProfile()));
  const synced = updateState((s) => syncDrafts(s, readProfile()));
  const wl = workList({ commit: Boolean(flags.commit) });
  const st = loadState();
  const profile = readProfile();
  const ss = startStatus(profile, st);
  updateState((s) => logRun(s, 'work', wl.items.length));
  return { items: wl.items, handed: wl.handed.map((i) => i.key), notify: wl.notify, loop: ss.loop, ...(staleHolds ? { note: staleHoldsLine(staleHolds) } : {}), ...(synced.synced || synced.notes ? { drafts_synced: synced } : {}) };
});
register('leave', ({ args, flags }) => leave(args[0], flags.reason));

register('phrases', ({ sub, rest, flags }) => {
  const profile = readProfile();
  if (sub !== 'set') return { offers: offersOf(profile).map((o) => ({ id: o.id, phrases: o.phrases })) };
  const list = (flags.json ? JSON.parse(flags.json) : rest.join(' ').split('|')).map((x) => String(x).trim()).filter(Boolean);
  if (!list.length) return fail('phrases set needs phrases: G phrases set [--offer <id>] "first phrase|second phrase" or --json \'["a","b"]\'');
  if (!Array.isArray(profile.offers)) return { profile: setProfile({ phrases: list }) };
  const id = typeof flags.offer === 'string' ? flags.offer : profile.offers.length === 1 ? profile.offers[0].id : fail('phrases set --offer <id>: the profile has more than one offer');
  if (!profile.offers.some((o) => o.id === id)) return fail(`no offer with id ${id}`);
  return { profile: setProfile({ offers: profile.offers.map((o) => (o.id === id ? { ...o, phrases: list } : o)) }) };
});

// The offers: each with its own line, who it helps, link, phrases, subreddits and an optional buyer. Setting the list replaces the
// fields of an older profile (one offer, phrases and buyer at the top).
register('offers', ({ sub, flags }) => {
  const profile = readProfile();
  if (sub !== 'set') return { legacy: isLegacy(profile), offers: offersOf(profile) };
  const list = flags.json ? JSON.parse(flags.json) : flags.file ? readJsonFile(flags.file) : fail('offers set needs --json or --file: a list of offers');
  const nextProfile = setProfile({ offers: list, offer: null, phrases: null, buyer: null, subreddits: null });
  return { profile: nextProfile, ...setupFollowup(nextProfile, loadState()) };
});

export function loopStatus(state, { done = true, missingCount = 0 } = {}, now = Date.now()) {
  const ws = watcherStatus(state, now);
  if (ws.running) {
    return { running: true, state: 'running', pid: ws.pid, detail: 'Loop is running in the background (G watch).' };
  }
  if (!done) {
    return {
      running: false,
      state: 'setup_incomplete',
      why: ws.why,
      detail: `Loop is not running yet (setup still needs ${missingCount} item${missingCount === 1 ? '' : 's'}).`,
    };
  }
  return {
    running: false,
    state: 'stopped',
    why: ws.why,
    detail: 'Loop is not running yet (no background watcher active; start G watch in Claude Code, or run manual rounds / set up a recurring schedule).',
  };
}

function setupFollowup(profile, state) {
  const st = startStatus(profile, state);
  const next = st.done
    ? st.next || 'Setup is complete. Run the first search round, G report, and start G watch last (or state plainly that the loop is ready for manual rounds with no recurring schedule running yet).'
    : `Do not stop here: setup is not complete yet (${st.missing.length} remaining). Continue immediately with the next missing step (${st.missing[0]}), and tell the person the loop is not running yet until setup finishes.`;
  return { setupDone: st.done, missing: st.missing, loop: st.loop, next };
}

// What still needs setup. A profile from an older run still loads; the new fields are proposed once.
export function startStatus(profile, state) {
  const missing = [];
  const offers = offersOf(profile);
  let needsOffer = !offers.length;
  if (!offers.length) missing.push('what you sell: an offer name and what it does (G offers set)');
  if (isLegacy(profile)) missing.push('the new shape: show the person once that the old single offer, phrases and subreddits are replaced by offers (each with its own phrases, subreddits and buyer), propose them from the old ones, and save the confirmed list with G offers set');
  for (const o of offers) {
    if (!o.name.trim() || (!o.what.trim() && !o.phrases.length)) {
      needsOffer = true;
      missing.push(`offer details for "${o.name || o.id}": add the offer name or enough detail to search (G offers set)`);
    }
    if (!o.phrases.length) missing.push(`phrases for "${o.name || o.id}": short, first person, as a buyer writes a post (G phrases set --offer ${o.id})`);
    if ((!profile.sources || profile.sources.includes('reddit')) && !o.subreddits.length) missing.push(`subreddits for "${o.name || o.id}": propose five to eight where its buyer asks, the person edits them`);
    if (o.phrases.length && !Object.keys(o.queries).length && !o.queriesAsked) missing.push(`queries for "${o.name || o.id}": write a set of short keyword queries (2 to 5 words each, about 10 to 20 per offer across X, Reddit, LinkedIn, web, Hacker News, with optional window/sort for rare words) in the same step as the phrases, test them in one batch with G query test, and show them with their cost for the person's yes (G queries set), noting they can always ask to edit, add, pin or remove queries later; or G queries decline --offer ${o.id} to use the loose queries code builds`);
    if (o.who && !o.buyer && !o.buyerAsked) missing.push(`a buyer for "${o.name || o.id}": propose a role, company type and place from "${o.who}" and ask once whether, alongside finding public posts asking for "${o.name || o.id}", they also want outbound company and role lookup for matching buyers who have not posted (${hintLines(profile).fit.replace(/^With Tenjin, I can also find people who fit your buyer: /, '').replace(/\.$/, '')}), or start with public asks only (save as buyer, or buyerAsked: true if declined)`);
  }
  if (!state.start) missing.push('the start question (G ask start, then G start record)');
  const done = missing.length === 0;
  const loop = loopStatus(state, { done, missingCount: missing.length });
  const tenjinStatus = (state.tenjin && state.tenjin.status) || 'unknown';
  const next = needsOffer
    ? 'Use the product or source the person already gave. If you need a source, briefly explain that you find leads and draft a first message for review. Offer the current workspace, a repo path or link, or a product link. Then use the chosen source to propose the offer and buyer signals. See references/setup.md.'
    : !done
      ? tenjinStatus === 'ready'
        ? 'Continue with the outstanding offer and search setup in references/setup.md (do not stop mid-setup before G ask start and G start record). Tenjin is funded and ready: run live G query test and routed searches (G hn, G search route, G fit route); do not offer a free-only search round first. State plainly that the loop is not running yet until setup finishes.'
        : ['missing', 'outdated', 'unfunded'].includes(tenjinStatus)
          ? 'Continue with setup in references/setup.md (do not stop mid-setup before G ask start and G start record). Tenjin is not ready: before any query test, routed search or free fallback, ask the person to set up, update or fund Tenjin via G ask tenjin (naming its benefits and estimated costs) and record G tenjin ask-done yes|no. State plainly that the loop is not running yet until setup finishes.'
          : 'Continue with the outstanding offer and search setup in references/setup.md (do not stop mid-setup before G ask start and G start record), and state plainly that the loop is not running yet until setup finishes.'
      : tenjinStatus === 'ready'
        ? 'Setup is complete and Tenjin is funded and ready. Run the routed round (G hn, G search route, G fit route if buyer is set), then G review next and G report; do not offer a free-only search round first. Start G watch last (or state manual / schedule loop status in Codex) and tell the person whether the loop is running.'
        : ['missing', 'outdated', 'unfunded'].includes(tenjinStatus)
          ? 'Setup is complete and Tenjin is not ready. Before falling back to free search, ask the person to set up, update or fund Tenjin via G ask tenjin (naming its benefits and estimated costs) and record G tenjin ask-done yes|no. Tell the person whether the loop is running.'
          : null;
  return { done, missing, legacy: isLegacy(profile), tenjin: tenjinStatus, loop, next };
}
register('start', ({ sub, flags }) => {
  const profile = readProfile();
  if (sub === 'record') {
    const patch = {};
    if (flags['email-mode']) patch.emailMode = flags['email-mode'];
    if (flags.frequency) patch.frequency = flags.frequency;
    if (flags['searches-per-round'] !== undefined) {
      const v = String(flags['searches-per-round']);
      if (!(v === 'all' || /^[1-9]\d*$/.test(v))) return fail('searches-per-round is all or a whole number');
      for (const r of loadOverlay().rules.filter((x) => x.effect === 'searches_per_round')) removeRule(r.id);
      if (v !== 'all') addRule({ effect: 'searches_per_round', value: Number(v), words: `chosen at the start: at most ${v} searches a round` });
      if (!Object.keys(patch).length) {
        updateState((s) => { s.start = { ...(s.start || {}), at: (s.start && s.start.at) || new Date().toISOString(), searchesPerRound: v }; });
        const st = loadState();
        return { recorded: st.start, reminder: rcReminder({ rc: st.rc || 'unknown', pushSent: st.pushSent === true, settings: pushSettings() }), ...setupFollowup(readProfile(), st) };
      }
    }
    if (flags.sources) patch.sources = flags.sources === 'all' ? ['x', 'reddit', 'linkedin', 'hn', 'web'] : flags.sources === 'social' ? ['x', 'reddit', 'linkedin'] : flags.sources === 'free' ? ['hn', 'web'] : fail('sources is all, social or free');
    if (!Object.keys(patch).length) return fail('start record needs --email-mode, --frequency or --sources');
    const next = setProfile(patch);
    updateState((s) => { s.start = { at: new Date().toISOString(), emailMode: next.emailMode || null, frequency: next.frequency || null, sources: next.sources || null }; });
    const st = loadState();
    return { recorded: st.start, reminder: rcReminder({ rc: st.rc || 'unknown', pushSent: st.pushSent === true, settings: pushSettings() }), ...setupFollowup(next, st) };
  }
  const stale = updateState((s) => dropStaleHolds(s));
  updateState((s) => writeDrafts(s, profile));
  updateState((s) => syncDrafts(s, profile));
  return { ...startStatus(profile, loadState()), ...(stale ? { note: staleHoldsLine(stale) } : {}) };
});
register('ask', ({ sub, args, flags }) => {
  if (sub === 'start') {
    const st = loadState();
    const ask = startQuestions({ rc: st.rc, pushSent: st.pushSent, settings: pushSettings(), searchOptions: searchOptions(readProfile(), st) });
    const bad = validateAsk(ask);
    if (bad.length) return fail(bad.join('; '));
    return ask;
  }
  if (sub === 'tenjin') {
    const st = loadState();
    if (isActive(Date.now(), st) && batchMode(st) === 'unattended') return fail('no questions in an unattended turn');
    const profile = readProfile();
    const moment = typeof flags.moment === 'string' ? flags.moment : 'search';
    const status = typeof flags.status === 'string' ? flags.status : (st.tenjin && st.tenjin.status) || 'missing';
    if (status === 'ready') return { ready: true, note: 'Tenjin is already funded and ready; no setup ask is needed.' };
    const line = typeof flags.line === 'string' ? flags.line : tenjinOffer(moment, { ...st, tenjin: { ...(st.tenjin || {}), status } }, frequencyOf(profile), profile);
    const ask = tenjinAsk({ line, status });
    const bad = validateAsk(ask);
    if (bad.length) return fail(bad.join('; '));
    return { ...ask, status, moment, next: 'Ask with AskUserQuestion (or present these choices), then record G tenjin ask-done yes|no. On yes, follow tenjin.sh (or tenjin fund if unfunded) and re-run G tenjin; only fall back to free search if the person chooses Not now.' };
  }
  if (sub === 'email') {
    const st = loadState();
    const lead = st.leads[args[1]];
    if (!lead) return fail('ask email <lead key>');
    const cand = buildCandidate(st, lead, readProfile());
    const ask = emailQuestion({ cand, via: viaOf(st, cand) });
    const bad = validateAsk(ask);
    if (bad.length) return fail(bad.join('; '));
    return { ...ask, id: cand.id, exact: { to: cand.to, subject: cand.subject, text: cand.text }, note: 'Show the exact text to the person in the question. On yes: G email approve <lead key> --id <id>. On no: G pick is unchanged; run G leave or skip it.' };
  }
  if (sub === 'pick') {
    const groups = pickQuestions(loadState());
    if (!groups.length) return { groups: [], note: 'no drafts wait for a pick' };
    for (const g of groups) { const bad = validateAsk(g); if (bad.length) return fail(bad.join('; ')); }
    return { groups, note: 'Make one AskUserQuestion call per group, in order. Record each answer with G pick <key> <channel|skip>: the channel is labels[key][<the label without (Recommended)>].' };
  }
  if (sub === 'rule') {
    const st = loadState();
    if (isActive(Date.now(), st) && batchMode(st) === 'unattended') return fail('no questions in an unattended turn');
    const proposals = skipRuleProposals(st, readProfile(), loadOverlay());
    if (!proposals.length) return { proposals: [], note: 'no skip-reason rule proposals waiting' };
    const p = proposals[0];
    const ask = skipRuleQuestion(p);
    const bad = validateAsk(ask);
    if (bad.length) return fail(bad.join('; '));
    return { ...ask, proposal: p, remaining: proposals.length - 1, next: `On yes: G rules add --effect ${p.suggestedRule.effect} --value "${p.suggestedRule.value}" --offer "${p.suggestedRule.offerId}" --words "${p.suggestedRule.words}". On no: G rules dismiss-skip "${p.id}".` };
  }
  return fail(`unknown ask: ${sub}`);
});

register('write-prompt', () => {
  const { request, keys, dropped } = buildRoundRequest({ state: loadState(), profile: readProfile(), overlay: loadOverlay() });
  if (!request) return { request: null, dropped, note: 'nothing to write this round' };
  updateState((s) => { s.writeHand = keys; for (const d of dropped) if (s.leads[d.key] && d.reason.startsWith('suppressed')) s.leads[d.key].status = 'suppressed'; logRun(s, 'writer', keys.length); });
  return { ...request, keys, dropped, note: 'Run this as one Agent call with the model and prompt given, save its reply text to a file, then run G write-result --file <file>.' };
});
register('write-result', ({ flags }) => {
  if (!flags.file) return fail('write-result needs --file');
  const parsed = parseRoundResult(fs.readFileSync(flags.file, 'utf8'));
  if (!parsed.ok) return fail(`the result was refused: ${parsed.problem}`);
  const profile = readProfile();
  return updateState((s) => {
    const r = applyWriteResult(s, parsed, { keys: s.writeHand || [], profile });
    const d = writeDrafts(s, profile);
    return { ...r, drafts: d, say: `${parked(s).length} draft${parked(s).length === 1 ? '' : 's'} in ${d.file}. Nothing waits: read and edit them on your own time, tick send or skip, then say you reviewed them.` };
  });
});
register('drafts', ({ sub }) => {
  const profile = readProfile();
  if (sub === 'sync') return updateState((s) => syncDrafts(s, profile));
  if (sub === 'write') return updateState((s) => writeDrafts(s, profile));
  const st = loadState();
  return { dir: draftsDir(profile), parked: parked(st).length, approvedReplies: approvedReplies(st).length };
});
register('pick', ({ args, flags }) => {
  const [key, channel] = args;
  if (!key || !channel) return fail('pick <key> <channel|skip>');
  return updateState((s) => {
    const r = pickLead(s, key, channel);
    if (channel === 'skip' && typeof flags.reason === 'string' && flags.reason.trim()) {
      const why = flags.reason.trim().slice(0, 160);
      if (s.leads[key]) s.leads[key].skipReason = why;
      recordSkipReason(s, s.leads[key], why);
    }
    return r;
  });
});
register('open', ({ args, flags }) => {
  // --approved: the next reply the person ticked in the drafts file. Attended turns only; the person presses send.
  const key = flags.approved ? ((approvedReplies(loadState())[0] || {}).key || fail('no approved replies to open')) : args[0];
  if (!key) return fail('open <key> or open --approved');
  const plan = openPlan(loadState(), key);
  const clip = copyToClipboard(plan.text);
  const r = openPage(plan.url, { web: plan.channel === 'web_reply' }); // a discussion page found by search: the person opens it and answers there
  if (!r.ok) return { opened: false, why: r.why, text: plan.text, clipboard: clip, say: 'The page did not open. Show the person the text and the link.', link: plan.url };
  return { opened: true, browser: r.browser, line: r.line || null, clipboard: clip, link: plan.url, text: plan.text, say: `The page is open in your Chrome${clip ? ' and the text is on your clipboard' : ''}. Press send yourself, then tell me: G sent ${key}.`, remaining: approvedReplies(loadState()).length - 1 };
});
register('sent', ({ args }) => {
  if (!args[0]) return fail('sent <key>');
  return updateState((s) => markSentSocial(s, args[0]));
});

register('search', async ({ sub, flags }) => {
  const profile = readProfile();
  if (sub === 'plan') {
    const st = loadState();
    const unattended = flags.unattended === true || (isActive(Date.now(), st) && batchMode(st) === 'unattended');
    const ask = askFirst(st, 'search', { unattended, profile });
    if (ask) return ask;
    const plan = searchPlan(profile, loadOverlay());
    if ((st.tenjin || {}).status === 'ready') {
      return { ...plan, tenjinReady: true, note: 'Tenjin is funded and ready. Prefer live G query test and routed searches (G hn, G search route, G fit route) instead of the free manual web search unless the person explicitly asked for a free-only round.' };
    }
    return plan;
  }
  if (sub === 'done') return searchDone();
  if (sub === 'route') {
    if (loadState().tenjin.status !== 'ready') return fail('Tenjin is not ready: run G tenjin first; if missing, outdated or unfunded, ask via G ask tenjin and record G tenjin ask-done yes|no');
    const r = await runPostRound({ profile, overlay: loadOverlay(), only: typeof flags.need === 'string' ? flags.need : null });
    if (typeof flags.need === 'string') return r; // one search only: no profile reads, the schedule untouched
    const reads = flags['no-reads'] ? null : await runIdentityReads({});
    return { ...r, reads };
  }
  return fail('search plan, search route, search done');
});
register('fit', async ({ sub }) => {
  if (sub !== 'route') return fail('fit route');
  if (loadState().tenjin.status !== 'ready') return fail('Tenjin is not ready: run G tenjin first; if missing, outdated or unfunded, ask via G ask tenjin and record G tenjin ask-done yes|no');
  return runFitRound({ profile: readProfile(), overlay: loadOverlay() });
});
register('companies', ({ sub, args, flags }) => {
  if (sub === 'add') {
    if (args.length < 2) return fail('companies add <domain...>');
    return { added: updateState((s) => addCompanies(s, args.slice(1), Date.now(), typeof flags.offer === 'string' ? flags.offer : null)) };
  }
  const list = Object.values(loadState().companies);
  return { companies: list.map((c) => ({ domain: c.domain, name: c.name, source: c.source, peopleDone: Boolean(c.peopleDoneAt) })), waiting: unprocessed(loadState()).length };
});
register('email', async ({ sub, args, flags }) => {
  const profile = readProfile();
  const overlay = loadOverlay();
  if (sub === 'connector') {
    if (!MODES.includes(args[1])) return fail(`connector is one of ${MODES.join(', ')}`);
    return updateState((s) => { emailState(s).connector = args[1]; return { connector: args[1] }; });
  }
  if (sub === 'resolve') {
    if (!args[1]) return fail('email resolve <key>');
    const lead = loadState().leads[args[1]];
    if (!lead) return fail(`unknown lead: ${args[1]}`);
    if (lead.status !== 'picked' || !lead.pick || lead.pick.channel !== 'email') return fail('pick Email for this lead first (G pick <key> email)');
    if (loadState().tenjin.status !== 'ready' && !lead.emailFromPost) return fail('the address needs a lookup and Tenjin is not ready: ask via G ask tenjin --moment email (G tenjin ask-done yes|no), or say the send is the person\'s, with the lead\'s own contact');
    const r = lead.emailFromPost ? { lookups: 0 } : await resolveAddress({ leadKey: args[1] });
    const st = loadState();
    let cand;
    try {
      cand = buildCandidate(st, st.leads[args[1]], profile);
    } catch (e) {
      return { ...r, ready: false, why: e.message };
    }
    return { ...r, ready: true, id: cand.id, to: cand.to, subject: cand.subject, text: cand.text, source: cand.source, country: cand.country, notice: cand.notice, via: viaOf(st, cand), mustDraft: cand.mustDraft };
  }
  if (sub === 'approve') {
    if (!args[1] || !flags.id) return fail('email approve <lead key> --id <the id email resolve printed>');
    return updateState((s) => approveEmail(s, s.leads[args[1]] || fail(`unknown lead: ${args[1]}`), profile, { expectId: flags.id }));
  }
  if (sub === 'next') {
    const r = updateState((s) => nextEmail(s, { profile, overlay, unattended: Boolean(flags.unattended) }));
    return r;
  }
  if (sub === 'sent') {
    if (!args[1]) return fail('email sent <id> [message id] [--thread <id>] [--how sent|drafted|shown]');
    return updateState((s) => markSent(s, args[1], { messageId: args[2] || null, threadId: flags.thread || null, how: flags.how || 'sent' }));
  }
  if (sub === 'unknown') {
    if (!args[1] || !args[2]) return fail('email unknown <id> sent|not_sent');
    return updateState((s) => resolveUnknown(s, args[1], args[2]));
  }
  if (sub === 'prep') return prepUnattended({ profile, overlay });
  if (sub === 'status') {
    const e = emailState(loadState());
    return { connector: e.connector, drafts: Object.values(e.drafts).map((d) => ({ id: d.id, to: d.to, status: d.status })), unknown: unknownList(loadState()).map((d) => d.id) };
  }
  return fail('email connector|resolve|approve|next|prep|sent|unknown|status');
});
register('replies', ({ sub }) => {
  if (sub !== 'due') return fail('replies due');
  return { threads: repliesDue(loadState()), note: 'Read only these threads, with the Gmail tool\'s thread read. For each, G reply <id> replied|opt_out|bounce|not_interested [--text "<the reply>"] [--company].' };
});
register('reply', ({ args, flags }) => {
  if (!args[0] || !args[1]) return fail('reply <email id> replied|opt_out|bounce|not_interested [--text <reply>] [--company]');
  return updateState((s) => recordReply(s, args[0], args[1], { text: typeof flags.text === 'string' ? flags.text : '', company: Boolean(flags.company) }));
});
register('consent', ({ sub, args }) => {
  if (sub === 'status') return consentStatus(loadState(), readProfile(), loadOverlay());
  if (sub === 'record') {
    if (args[1] !== 'email') return fail('consent record email');
    return updateState((s) => recordEmailConsent(s, readProfile(), loadOverlay()));
  }
  if (sub === 'revoke') return updateState((s) => revokeConsent(s, args[1] || 'email'));
  return fail('consent status|record email|revoke email');
});
register('dryrun', ({ sub }) => {
  if (sub !== 'confirm') return fail('dryrun confirm');
  return updateState((s) => confirmDryRun(s, readProfile(), loadOverlay()));
});
register('suppress', ({ sub, flags }) => {
  if (sub !== 'add') return fail('suppress add --id <identity or email:addr> --reason <reason> | --domain <domain> --reason <reason>');
  const reason = typeof flags.reason === 'string' ? flags.reason : 'person_said_so';
  return updateState((s) => {
    if (flags.domain) return suppressDomain(s, String(flags.domain), reason);
    if (!flags.id) throw new Error('suppress add needs --id or --domain');
    const id = String(flags.id).toLowerCase();
    const p = resolvePerson(s, [id]);
    return suppressPerson(s, p.key, reason);
  });
});
register('follow-up', ({ sub, args }) => {
  const overlay = loadOverlay();
  if (sub === 'list' || !sub) return { due: followUpCandidates(loadState(), overlay).map((l) => ({ key: l.key, author: l.author, channel: l.pick && l.pick.channel })) };
  if (sub === 'ask') {
    const groups = followUpQuestions(loadState(), overlay);
    for (const g of groups) { const bad = validateAsk(g); if (bad.length) return fail(bad.join('; ')); }
    return { groups, note: 'One AskUserQuestion call per group. Yes: G follow-up start <key>. No: G follow-up skip <key>.' };
  }
  if (sub === 'start') return updateState((s) => startFollowUp(s, args[1] || fail('follow-up start <key>'), overlay));
  if (sub === 'skip') return updateState((s) => skipFollowUp(s, args[1] || fail('follow-up skip <key>')));
  return fail('follow-up list|ask|start <key>|skip <key>');
});
register('replied', ({ args, flags }) => {
  if (!args[0]) return fail('replied <lead key> [--opt-out]');
  return updateState((s) => {
    const r = recordSocialReply(s, args[0], { optOut: Boolean(flags['opt-out']) });
    if (flags['opt-out']) suppressPerson(s, s.leads[args[0]].personKey, 'opt_out');
    return r;
  });
});
register('notify', ({ sub, args, flags }) => {
  if (sub !== 'result' || !['sent', 'not_sent', 'unknown'].includes(args[1])) return fail('notify result sent|not_sent|unknown [--reason off|present|none]');
  const say = args[1] === 'not_sent' ? rcAtPush(flags.reason, pushSettings()) : null;
  updateState((s) => {
    s.watcher = { ...(s.watcher || {}), notifyResult: args[1] };
    if (args[1] === 'sent') s.pushSent = true;
  });
  return { recorded: args[1], say };
});
register('rc', ({ sub, args }) => {
  if (sub !== 'set' || !['on', 'unknown'].includes(args[1])) return fail('rc set on|unknown');
  return updateState((s) => {
    s.rc = args[1];
    if (args[1] === 'on' && s.watcher && s.watcher.notifyResult === 'not_sent') s.watcher.notifyResult = null;
    return { rc: args[1], reminder: rcReminder({ rc: args[1], pushSent: s.pushSent === true, settings: pushSettings() }) };
  });
});
register('release', async ({ sub, flags }) => {
  if (sub === 'check') {
    const r = await checkRelease({ fetchImpl: globalThis.fetch, runner, autoInstall: !flags['no-install'] });
    recordRelease(r);
    return r;
  }
  if (sub === 'apply') {
    const w = loadState().update.waiting;
    if (!w) return fail('no update is waiting');
    const m = readJsonFile(path.join(SKILL_DIR, 'manifest.json'));
    const r = await applyUpdate({ tag: w.tag, writingTag: w.writingTag, change: w.change, runner, previousTag: `gtm-loop-v${m.version}`, previousWriting: m.writing, version: w.tag.replace('gtm-loop-v', '') });
    recordRelease(r);
    return r;
  }
  return fail('release check|apply');
});
register('batch', ({ sub, flags }) => {
  if (sub === 'open') return openBatch({ mode: flags.mode === 'unattended' ? 'unattended' : 'attended' });
  if (sub === 'close') { closeBatch(); return { closed: true }; }
  return fail('batch open [--mode unattended]|close');
});
// The queries the model wrote for each offer and source. Written in an attended turn, from the person's words; code checks every one
// before it is saved and before every run, and refuses one that fails with the reason.
register('queries', ({ sub, args, flags }) => {
  const profile = readProfile();
  const offerId = typeof flags.offer === 'string' ? flags.offer : null;
  if (sub === 'set') {
    const offer = offersOf(profile).find((o) => o.id === offerId) || fail('queries set --offer <id> --json \'{"x": "...", "reddit": "...", "linkedin": "...", "web": "...", "hn": "..."}\'');
    const given = flags.json ? JSON.parse(flags.json) : fail('queries set needs --json');
    const bad = checkQueries(given, offer);
    if (bad.length) return fail(`refused, rewrite: ${bad.join('; ')}`);
    if (!Array.isArray(profile.offers)) return fail('save the offers list first (G offers set): queries are kept per offer');
    const nextProfile = setProfile({ offers: profile.offers.map((o) => (o.id === offerId ? { ...o, queries: { ...(o.queries || {}), ...given } } : o)) });
    return { queries: nextProfile.offers.find((o) => o.id === offerId).queries, ...setupFollowup(nextProfile, loadState()) };
  }
  if (sub === 'decline') {
    if (!Array.isArray(profile.offers) || !profile.offers.some((o) => o.id === offerId)) return fail('queries decline --offer <id>');
    const nextProfile = setProfile({ offers: profile.offers.map((o) => (o.id === offerId ? { ...o, queriesAsked: true } : o)) });
    return { declined: offerId, note: 'the queries code builds are used for this offer', ...setupFollowup(nextProfile, loadState()) };
  }
  if (sub === 'add') {
    const author = flags.author === 'person' ? 'person' : 'model';
    if (author === 'person' && isActive(Date.now(), loadState()) && batchMode(loadState()) === 'unattended') return fail('a query of the person\'s own is added only in an attended turn, from their words');
    if (typeof flags.source !== 'string' || typeof flags.text !== 'string') return fail('queries add --offer <id> --source <source> --text "<query>" [--window day|week|month|year|all] [--sort <sort>] [--author person]');
    return updateState((s) => ({
      added: addQuery(s, profile, {
        offerId,
        source: flags.source,
        text: flags.text,
        window: typeof flags.window === 'string' ? flags.window : null,
        sort: typeof flags.sort === 'string' ? flags.sort : null,
        author,
        pinned: Boolean(flags.pin),
      }),
    }));
  }
  if (sub === 'remove') return updateState((s) => ({ removed: removeQuery(s, flags.id || args[1] || fail('queries remove <id>')).id }));
  if (sub === 'pin' || sub === 'unpin') return updateState((s) => ({ [sub]: pinQuery(s, flags.id || args[1] || fail(`queries ${sub} <id>`), sub === 'pin').id }));
  // The table: the query text and the counts, never a post. The model writes variants from this and the offer.
  const st = loadState();
  return { offers: queriesTable(st, profile), tests: st.queryTests || {} };});
// Query tests in the attended turn: one query (`query test <offer> <source> [--query "..."]`) or a whole batch in ONE router
// process (`query test <offer>`, `query test --all`, or `query test --json|--file '[{"offer","source","query"}]'`).
register('query', async ({ sub, args, flags }) => {
  if (sub !== 'test') return fail('query test <offer id> [<source>] [--query "<draft text>"] | query test --all | query test --json|--file <batch>');
  const profile = readProfile();
  const overlay = loadOverlay();
  if (flags.json || flags.file || flags.all || (args[1] && !args[2])) {
    let items;
    if (flags.json || flags.file) {
      items = flags.json ? JSON.parse(flags.json) : readJsonFile(flags.file);
      if (!Array.isArray(items) || !items.length) return fail('query test --json|--file takes a non-empty JSON array of {offer, source, query?}');
    } else {
      const targetOffers = flags.all ? offersOf(profile) : offersOf(profile).filter((o) => o.id === args[1]);
      if (!targetOffers.length) return fail(`no offer with id ${args[1]}`);
      const allowed = profile.sources && profile.sources.length ? profile.sources : QUERY_SOURCES;
      items = [];
      for (const o of targetOffers) {
        for (const s of QUERY_SOURCES) {
          if (!allowed.includes(s) || !o.queries[s]) continue;
          const list = Array.isArray(o.queries[s]) ? o.queries[s] : [o.queries[s]];
          for (const raw of list) {
            const spec = normalizeQuerySpec(raw);
            if (spec && spec.text) items.push({ offer: o.id, source: s, query: spec.text, ...(spec.window ? { window: spec.window } : {}), ...(spec.sort ? { sort: spec.sort } : {}) });
          }
        }
      }
      if (!items.length) return fail('no stored queries to test: pass --json \'[{"offer","source","query"}]\' or save queries first (G queries set)');
    }
    if (items.some((x) => x && x.source !== 'hn') && loadState().tenjin.status !== 'ready') return fail('Tenjin is not ready: run G tenjin first; if missing, outdated or unfunded, ask via G ask tenjin and record G tenjin ask-done yes|no');
    return testQueries({ profile, overlay, items, fetch: globalThis.fetch });
  }
  const [offerId, source] = [args[1], args[2]];
  if (!offerId || !QUERY_SOURCES.includes(source)) return fail(`query test <offer id> <${QUERY_SOURCES.join('|')}>`);
  if (source !== 'hn' && loadState().tenjin.status !== 'ready') return fail('Tenjin is not ready: run G tenjin first; if missing, outdated or unfunded, ask via G ask tenjin and record G tenjin ask-done yes|no');
  return testQuery({
    profile,
    overlay,
    offerId,
    source,
    query: typeof flags.query === 'string' ? flags.query : null,
    window: typeof flags.window === 'string' ? flags.window : null,
    sort: typeof flags.sort === 'string' ? flags.sort : null,
    fetch: globalThis.fetch,
  });
});
register('hn', async () => runHn({ fetch: globalThis.fetch, profile: readProfile(), overlay: loadOverlay() }));
register('reads', async ({ flags }) => {
  const identity = (loadState().tenjin || {}).status === 'ready' ? await runIdentityReads({}) : { reads: 0 };
  const threads = flags['no-threads'] ? null : await runThreadReads({ profile: readProfile(), overlay: loadOverlay(), fetch: globalThis.fetch });
  return { ...identity, ...(threads ? { threads } : {}) };
});
register('threads', async () => runThreadReads({ profile: readProfile(), overlay: loadOverlay(), fetch: globalThis.fetch }));
register('ingest', ({ flags }) => {
  if (!flags.file) return fail('ingest needs --file');
  const obj = readJsonFile(flags.file);
  const profile = readProfile();
  const bad = checkPostFile(obj, profile);
  if (bad.length) return fail(`the file was refused, rewrite it: ${bad.slice(0, 8).join('; ')}`);
  return updateState((s) => {
    const r = ingestPostFile(s, obj, { profile, overlay: loadOverlay() });
    const tally = {};
    for (const x of r.dropped) tally[x.reason.replace(/:.*$/, '')] = (tally[x.reason.replace(/:.*$/, '')] || 0) + 1;
    return { added: r.added.length, repeated: r.repeated, dropped: r.dropped, dropped_by_reason: tally };
  });
});
register('review', ({ sub, flags }) => {
  if (sub === 'next') {
    const leads = updateState((s) => reviewHandout(s, readProfile(), undefined, loadOverlay()));
    return { batches: batchesOf(leads), count: leads.length, note: 'Start every batch in ONE message as parallel Agent calls with model "haiku", one review file per batch. Each lead has its own offer: judge it against that offer only (and honor any active rules on it). Write {"reviews": [...]} per batch, then G review ingest --file <file> for each. Report the counts and reasons G prints; do not re-read the posts.' };
  }
  if (sub === 'ingest') {
    if (!flags.file) return fail('review ingest needs --file');
    const obj = readJsonFile(flags.file);
    const bad = checkReview(obj, loadState());
    if (bad.length) return fail(`the review was refused, rewrite it: ${bad.slice(0, 8).join('; ')}`);
    return updateState((s) => { const out = applyReview(s, obj, { overlay: loadOverlay() }); return { ...out, summary: summarizeReview(s, out) }; });
  }
  return fail('review next, review ingest --file <file>');
});
register('report', ({ flags }) => {
  const st = loadState();
  const profile = readProfile();
  const r = report(st, profile, Date.now(), loadOverlay(), { all: Boolean(flags.all) });
  const loop = startStatus(profile, st).loop;
  return flags.all ? { ...r, loop, held: st.held, recentDrops: st.recentDrops || [] } : { ...r, loop };
});
// A need whose service changed its input or its answer: the request, then the agent's mapping (data), checked against the saved answer.
register('repair', ({ sub, args, flags }) => {
  if (sub === 'list' || !sub) return { repairs: listRepairs() };
  if (sub === 'show') return args[1] ? showRepair(args[1]) : fail('repair show <id>');
  if (sub === 'apply') return args[1] && flags.file ? applyRepair(args[1], String(flags.file)) : fail('repair apply <id> --file <mapping file>');
  return fail('repair list, repair show <id>, repair apply <id> --file <file>');
});
register('hints', () => ({ ...hintLines(readProfile()), outdated: outdatedLine(loadState().tenjin.version) }));

export async function main(argv = process.argv.slice(2)) {
  const { _, flags } = parseArgs(argv);
  const [cmd, sub, ...rest] = _;
  const state = loadState();
  if (cmd && isActive(Date.now(), state) && isBatchDenied(cmd, sub, batchMode(state))) {
    out({ error: `refused: "${cmd}${sub ? ` ${sub}` : ''}" changes what a send may do, and a batch is open` });
    return 1;
  }
  if (!cmd || !commands[cmd]) {
    out({ error: `unknown command: ${cmd || ''}`, commands: Object.keys(commands) });
    return 2;
  }
  if (isActive(Date.now(), state)) touchBatch();
  try {
    const res = await commands[cmd]({ cmd, sub, rest, flags, args: _.slice(1) });
    // The person's next attended turn lifts the "not sent" stop on notify-only wakes.
    const unattended = flags.unattended === true || (isActive(Date.now(), state) && batchMode(state) === 'unattended');
    if (!unattended && ['report', 'start', 'ask', 'pick', 'open', 'sent', 'consent', 'offers', 'phrases', 'queries', 'rules', 'drafts'].includes(cmd)) {
      updateState((st) => { if (st.watcher && st.watcher.notifyResult === 'not_sent') st.watcher.notifyResult = null; });
    }
    out(res === undefined ? { ok: true } : res);
    return 0;
  } catch (e) {
    out({ error: e.message });
    return 1;
  }
}

// Runs a command for the release check (npx skills add), never through a shell.
const runner = (cmd, args) => new Promise((resolve) => {
  const p = spawn(cmd, args, { stdio: 'ignore' });
  p.on('exit', (code) => resolve({ code: code === null ? 1 : code }));
  p.on('error', () => resolve({ code: 1 }));
});
register('watch', async () => {
  closeBatch(); // the round is over; the next woken turn opens its own
  return runWatcher({ fetchImpl: globalThis.fetch, runner });
});
register('ops', ({ flags }) => applyOps(flags.file ? readJsonFile(flags.file) : fail('ops needs --file')));

// Run only when this file is the entry point. Both paths are resolved through symlinks: the installer links the skill folder.
const real = (f) => { try { return fs.realpathSync(f); } catch { return path.resolve(f); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}
