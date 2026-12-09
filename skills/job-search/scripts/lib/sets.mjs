import { graph } from './graph.mjs';
import { parkedNow, referralHeld, unattendedNeedsYes } from './apply.mjs';
import { yesNeeded } from './report.mjs';

// Sets of 10: pacing, never a cap. Code moves at most `prepare.setSize` planned jobs into prepare at a time, best first. A job holds one
// slot from its shortlist until it is done or waits on the person, and a freed slot is filled by the next best planned job. Every planned
// job is shortlisted in the end; the sets only decide when.
export const setSize = () => graph().prepare.setSize;

const IN_SET = ['shortlisted', 'prepared', 'apply_ready'];

// Whether a job in the set still holds its slot. It frees it when it is submitted, skipped, closed or stopped (it has left the set's
// statuses), or when it is parked on a hold, held for a referral, opened for the person (a job-site page or open only), filled and
// waiting for the person's submit, waiting for the person's yes after they were asked once, or (in an auto mode) in need of the person's yes.
export function holdsSlot(state, job, profile = {}, overlay = { rules: [] }) {
  if (!IN_SET.includes(job.status)) return false;
  if (parkedNow(job, profile, overlay) || referralHeld(job, profile, overlay)) return false;
  if (job.openedAt || job.siteShownAt || job.fillReady) return false;
  if (job.status === 'shortlisted') return true; // still being prepared: no sheet to ask about yet
  const asked = Boolean(job.approvalShown) || Boolean(state.shownApprove && state.shownApprove.sheets && job.key in state.shownApprove.sheets);
  if (yesNeeded(state, profile, job, overlay) && asked) return false;
  const auto = String(profile.applyMode || '').startsWith('auto');
  if (auto && !state.approvals[job.key] && unattendedNeedsYes(job, profile)) return false;
  return true;
}

export const slotsTaken = (state, profile, overlay) => Object.values(state.jobs).filter((j) => holdsSlot(state, j, profile, overlay)).length;

// The planned jobs that may be shortlisted now: reviewed and not parked, best first (the order of `planned`), as many as the set has room for.
export function nextSet(state, planned, profile, overlay) {
  const room = Math.max(0, setSize() - slotsTaken(state, profile, overlay));
  return planned.filter((j) => j.status === 'reviewed' && !j.parked).slice(0, room);
}
