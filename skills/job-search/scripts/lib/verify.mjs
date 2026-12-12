import { graph } from './graph.mjs';
import { applyRulesToJob } from './overlay.mjs';

const DAY = 86400000;

// Code checks only exact facts and explicit user rules (plus flagging outside_date_window for ingest to mark older postings).
// Role fit, place fit and whether a job is a contract are judgments for Haiku review, not code hints or word/city lists.
// source "routed" (a search result, an HN post): outside_date_window is flagged for ingest to warn when unconfirmed open.
// source "watched" (an employer's own board): it lists only open jobs, so age never flags a drop, it only warns over 60 days.
export function screenJob(job, profile, rules, now, { source = 'routed' } = {}) {
  const drops = [];
  const warnings = [];
  const windowDays = profile.windowDays || 14;
  const age = job.posted ? now - Date.parse(job.posted) : null;
  if (age !== null) {
    if (source === 'routed' && age > windowDays * DAY && !profile.includeOld) drops.push('outside_date_window');
    else if (age > graph().staleListingDays * DAY) warnings.push('listed over 60 days');
  }
  const hasPlacePref = (Array.isArray(profile.places) && profile.places.length > 0) || Boolean((profile.search || {}).place);
  if (hasPlacePref) {
    const hay = `${job.rawLocation || ''} ${job.city || ''} ${job.region || ''} ${job.country || ''}`.toLowerCase().trim();
    if (!hay && !job.remote) warnings.push('no place named');
  }
  const byRules = applyRulesToJob(job, rules, now);
  drops.push(...byRules.drops);
  warnings.push(...byRules.warnings);
  return { drop: [...new Set(drops)], warnings: [...new Set(warnings)] };
}
