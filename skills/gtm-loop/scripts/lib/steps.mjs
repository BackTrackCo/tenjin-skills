import { registerCollector } from './work.mjs';
import { registerStep } from './watcher.mjs';
import { loadOverlay } from './overlay.mjs';
import { reviewItems, searchItems, searchStep } from './search.mjs';
import { approveItems, openItems, writeItems } from './outreach.mjs';
import { runIdentityReads } from './routed.mjs';
import { runThreadReads } from './threads.mjs';
import { needVariants } from './queryset.mjs';
import { emailItems } from './email-items.mjs';
import { followUpItems } from './followup.mjs';
import { prepUnattended } from './email-prep.mjs';
import { readProfile } from './profile.mjs';
import { loadState } from './store.mjs';
import { repairItems } from './repairs.mjs';
import { skipRuleProposals } from './drafts.mjs';

// Everything the CLI adds to the work list and the watcher tick. Imported by gtm.mjs, so a command and the watcher always agree.
registerCollector(searchItems);
registerCollector(reviewItems);
registerStep('search', ({ profile, now, fetchImpl, routerClient }) => searchStep({ profile, overlay: loadOverlay(), fetchImpl, now, routerClient }));
registerCollector(writeItems);
registerCollector(approveItems);
registerCollector(openItems);
// The profile reads and kept-thread comment reads run in code once review keeps leads.
registerStep('reads', async ({ profile, routerClient, fetchImpl, now }) => {
  if (loadState().tenjin.status === 'ready') await runIdentityReads({ client: routerClient, now });
  await runThreadReads({ profile, overlay: loadOverlay(), fetch: fetchImpl, client: routerClient, now });
});
registerCollector(emailItems);
registerCollector(followUpItems);
// A need whose service changed its input or its answer: the agent is told once, with the new fields and a small sample.
registerCollector(repairItems);
// After a round, where no query kept a lead, the main model writes variants from the offer, the phrases and the count table, with no yes.
registerCollector(({ state, profile }) => {
  const n = needVariants(state, profile);
  return n.length ? [{ key: 'queries', reason: 'queries_due', v: (state.rounds || []).length * 100 + n.length, count: n.length, detail: n.map((x) => `${x.offerId}:${x.source}`).join(', ') }] : [];
});
// A repeated skip reason proposes one rule in plain words; waits for the person and never saves automatically (Gate 10).
registerCollector(({ state, profile, overlay }) => skipRuleProposals(state, profile, overlay).map((p) => ({
  key: `rule:${p.id}`,
  reason: 'rule_due',
  v: p.count,
  waitsForPerson: true,
  proposal: p,
  detail: `${p.question} (${p.count} skips)`,
})));
// With the person's email consent current, emails are prepared and approved on the consent in code; the model only hands out.
registerStep('email', async ({ routerClient, now }) => {
  await prepUnattended({ profile: readProfile(), overlay: loadOverlay(), client: routerClient, now });
});
