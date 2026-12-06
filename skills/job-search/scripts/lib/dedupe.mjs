import crypto from 'node:crypto';
import { bump, companyTitleKey, normLabel } from './store.mjs';
import { parseBoardUrl } from './boards.mjs';

// gh_jid is kept: on an employer's own page it names the job.
const TRACKING = /^(utm_.*|gh_src|lever-source|lever-origin|ref|source|src|gclid|fbclid|mc_.*)$/i;

// A link that names one posting by its own id (a board link with a job id) is proven: it keeps its identity whatever the title wording.
const proven = (base) => { try { return Boolean(parseBoardUrl(base) && parseBoardUrl(base).jobId); } catch { return false; } };
// A link that more than one role uses (a generic application page): the store keeps the later roles under `link#hash` keys. The link
// is shared when the jobs on it, or the imported applications on it, name more than one company and title. One job and one import on a
// link with different wording are the same posting, reworded. A proven posting link is never shared.
const baseOf = (key) => String(key).split('#')[0];
export function sharedLink(state, base) {
  if (proven(base)) return false;
  const jobs = new Set();
  const imports = new Set();
  for (const j of Object.values(state.jobs || {})) if (baseOf(j.key) === base) jobs.add(companyTitleKey(j));
  for (const a of state.applications || []) if (a.source === 'import' && baseOf(a.key) === base && a.companyKey) imports.add(a.companyKey);
  return jobs.size > 1 || imports.size > 1;
}
// The import entry (never the skill's own applications) that matches a job, or null. The company and title always match; the link matches
// for a proven posting, and for a link no other role shares.
export function importedMatch(state, job) {
  const k = companyTitleKey(job);
  const base = baseOf(job.key);
  const byLink = proven(base) || (!String(job.key).includes('#') && !sharedLink(state, base));
  return (state.applications || []).find((a) => a.source === 'import' && (a.companyKey === k || (byLink && baseOf(a.key) === base))) || null;
}
// importedMatch for many jobs of one state that does not change in between (a work list, a board view): the same answer, with the
// imports, the roles on each link and each link's shared test read once, so thousands of jobs cost one pass and not one each.
export function importMatcher(state) {
  const apps = state.applications || [];
  const first = (m, k, i) => { if (!m.has(k)) m.set(k, i); };
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
  const byTitle = new Map();
  const byBase = new Map();
  const importsAt = new Map();
  apps.forEach((a, i) => {
    if (a.source !== 'import') return;
    first(byTitle, a.companyKey, i);
    first(byBase, baseOf(a.key), i);
    if (a.companyKey) add(importsAt, baseOf(a.key), a.companyKey);
  });
  if (!byTitle.size) return () => null;
  const jobsAt = new Map();
  for (const j of Object.values(state.jobs || {})) add(jobsAt, baseOf(j.key), companyTitleKey(j));
  const known = new Map();
  const once = (m, k, f) => { if (!m.has(k)) m.set(k, f()); return m.get(k); };
  const provenAt = new Map();
  const isProven = (b) => once(provenAt, b, () => proven(b));
  const isShared = (b) => once(known, b, () => !isProven(b) && ((jobsAt.get(b) || new Set()).size > 1 || (importsAt.get(b) || new Set()).size > 1));
  return (job) => {
    const base = baseOf(job.key);
    const byLink = isProven(base) || (!String(job.key).includes('#') && !isShared(base));
    const i = Math.min(byTitle.get(companyTitleKey(job)) ?? Infinity, byLink ? byBase.get(base) ?? Infinity : Infinity);
    return i === Infinity ? null : apps[i];
  };
}
// A job that matches an import is marked once, as skipped (applied before), and keeps the status it had for an undo.
export function markAppliedBefore(job, match) {
  if (!match || ['skipped', 'closed', 'submitted', 'confirmed', 'interview', 'offer'].includes(job.status)) return false;
  job.appliedImport = { importId: match.importId, prevStatus: job.status };
  job.status = 'skipped';
  return true;
}
// Marks are decided for the whole set of jobs, after a batch is in and after an import lands: the identity of a link is only known once
// every role on it is. A job the import skipped that no longer matches (a later result showed the link is shared) is restored.
export function reconcileImports(state) {
  for (const j of Object.values(state.jobs || {})) {
    const m = importedMatch(state, j);
    if (m) markAppliedBefore(j, m);
    else if (j.appliedImport && j.status === 'skipped') { j.status = j.appliedImport.prevStatus; delete j.appliedImport; }
    else if (j.appliedImport && j.status !== 'skipped') delete j.appliedImport;
  }
}

export function sha(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

export function normalizeUrl(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    return String(u).trim(); // a link with no scheme is kept as it came, never thrown on
  }
  url.hash = '';
  for (const k of [...url.searchParams.keys()]) if (TRACKING.test(k)) url.searchParams.delete(k);
  url.hostname = url.hostname.toLowerCase();
  let s = url.toString();
  s = s.replace(/\/application\/?$/, '/application').replace(/\/+$/, '');
  return s;
}

// A review the merge made stale: the posting text changed after the review and the merge dropped its place verdict. It stays stale
// until a new rank replaces the verdict, also when a later read brings back the old text (`reviewAgain`).
export { reviewStale } from './store.mjs';

// The whole place text (`rawLocation`) counts too: a board that drops a second place changes the job, so its old place verdict goes.
// A job with no place text keeps the hash it had before the place text counted.
export function contentHash(job) {
  return sha([job.title, job.company, job.city, job.region, job.country, job.remote, job.type, job.salary, job.desc, ...(job.rawLocation ? [job.rawLocation] : [])].join('\u0001')).slice(0, 16);
}

// What a resolved job keeps when the same link comes back from a search that did not resolve it.
const RESOLVED = ['employerPosting', 'openConfirmed', 'ats', 'board', 'sourceId', 'applyLinks', 'employerWebsite', 'employerWebsiteSource', 'unresolved', 'otherSystem', 'workAtStartupUrl', 'siteLinks'];
const sameJobOnBoard = (a, b) => a.board && a.board === b.board && a.sourceId && a.sourceId === b.sourceId;

// Merge freshly swept jobs into state. A job dropped earlier never comes back.
export function mergeJobs(state, swept, nowIso) {
  const added = [];
  for (const j of swept) {
    let key = normalizeUrl(j.url);
    let existing = state.jobs[key];
    // Another job under the same link (a generic apply link, one comment that lists several roles, no link at all) is its own
    // record: only the same posting on the same board may change a title and a company.
    if (existing && companyTitleKey(existing) !== companyTitleKey(j) && !sameJobOnBoard(existing, j)) {
      key = `${key}#${sha(companyTitleKey(j)).slice(0, 10)}`;
      existing = state.jobs[key];
    }
    if (existing) {
      // A read with no place text keeps the stored one. Pay follows payAfter: a read with no pay keeps a hiring post's range (one
      // posting read two ways keeps its hash, its place verdict and its review), and the employer board's own pay field has the last
      // word over a copy of its listing. A hash stored before the place text counted still matches while the place text is the same
      // (or was not kept then), so an unchanged job keeps its hash and its review after the upgrade.
      const loc = j.rawLocation !== undefined ? j.rawLocation : existing.rawLocation;
      const pay = payAfter(existing, j);
      const { salary } = pay;
      const h = contentHash({ ...j, salary, rawLocation: loc });
      const changed = h !== existing.hash && !(contentHash({ ...j, salary, rawLocation: '' }) === existing.hash && (existing.rawLocation === undefined || existing.rawLocation === loc));
      const kept = {};
      // A repeat that carries no employer posting does not wipe the one a careers page or a board probe confirmed.
      if (!j.employerPosting && existing.employerPosting) for (const f of RESOLVED) if (existing[f] !== undefined) kept[f] = existing[f];
      // A job two searches found is one job: it keeps the search that found it first, and names the others.
      const other = j.foundBy && existing.foundBy && j.foundBy !== existing.foundBy ? [...new Set([...(existing.alsoFoundBy || []), j.foundBy])] : existing.alsoFoundBy;
      const prevSlice = existing.slice; // how the job was first stored stays
      Object.assign(existing, { ...j, key, hash: changed ? h : existing.hash, lastSeen: nowIso, foundBy: existing.foundBy || j.foundBy, ...(other ? { alsoFoundBy: other } : {}), status: existing.status, firstSeen: existing.firstSeen, parked: existing.parked, fit: existing.fit, mark: existing.mark, contactTitles: existing.contactTitles, fitLine: existing.fitLine, warnings: existing.warnings, reviewedHash: existing.reviewedHash, drafts: existing.drafts, verifiedAt: nowIso, statusAt: existing.statusAt, ...kept });
      // how the job was first stored stays; a pasted link or the post review clears the flag (the person's job, or a post's, is read first)
      if (j.slice === false) existing.slice = false; else if (prevSlice === undefined) delete existing.slice; else existing.slice = prevSlice;
      setPay(existing, pay);
      delete existing.payField;
      delete existing.postPay;
      if (changed) {
        delete existing.placeFit;
        delete existing.placeFitFor;
        if (existing.reviewedHash) existing.reviewAgain = true;
        bump(existing); // new data for this job: a changed posting
      }
      continue;
    }
    // The same posting found again under another link: a job whose employer posting is this link, or the same company, title and
    // place already live (looked for after the first kind). A different opening on the same board (another job id) and a repost
    // after a close are separate jobs.
    const postedHere = (x) => x.employerPosting && normalizeUrl(x.employerPosting.url) === key;
    const twin = Object.values(state.jobs).find(postedHere) || Object.values(state.jobs).find((x) => (companyTitleKey(x) === companyTitleKey(j) && x.place === j.place && x.status !== 'closed' && !(x.sourceId && j.sourceId && x.sourceId !== j.sourceId) && !(x.board && j.board && x.board === j.board && x.sourceId !== j.sourceId)));
    if (twin) {
      // only the same posting (its employer posting is this link, or the same board job) changes its pay, never a look-alike opening
      if (postedHere(twin) || sameJobOnBoard(twin, j)) reconcileBoardPay(twin, j);
      twin.alsoAt = [...new Set([...(twin.alsoAt || []), key])];
      if (j.foundBy && twin.foundBy && j.foundBy !== twin.foundBy) twin.alsoFoundBy = [...new Set([...(twin.alsoFoundBy || []), j.foundBy])];
      twin.lastSeen = nowIso;
      continue;
    }
    const pay = payAfter({}, j);
    state.jobs[key] = { ...j, salary: pay.salary, v: 1, key, hash: contentHash({ ...j, salary: pay.salary }), employerPosting: j.employerPosting !== undefined ? j.employerPosting : derivePosting(j, nowIso), openConfirmed: j.openConfirmed !== undefined ? j.openConfirmed : Boolean(j.sourceId && j.board && ['greenhouse', 'lever', 'ashby'].includes(j.ats)), status: 'new', firstSeen: nowIso, lastSeen: nowIso, verifiedAt: nowIso, warnings: j.warnings || [], parked: null };
    setPay(state.jobs[key], pay);
    delete state.jobs[key].payField;
    delete state.jobs[key].postPay;
    added.push(key);
  }
  reconcileImports(state);
  return added;
}

// Where a job's pay came from (`salaryFrom`): 'board', the employer board's own pay field (Lever, Ashby: `payField`), also when it
// shows none; 'post', an HN "Who is hiring" post (the post review's `postSource`), which the company writes; 'other', a job-board
// copy of the listing, a search result, an X post (a newsletter or a recruiter can quote a range the employer removed) or another
// page. A record saved before this has none.
// HN pay also records its post (`salaryPost`): the same post read again without pay withdraws it.
const fromHiringPost = (j) => j.postSource === 'hn';
const postWithdrew = (existing, j) => existing.salaryFrom === 'post' && fromHiringPost(j) && j.fromPost === existing.salaryPost && !j.salary && !j.postPay;
function payAfter(existing, j) {
  const post = (salary) => ({ salary, salaryFrom: 'post', salaryPost: j.fromPost });
  const keep = { salary: existing.salary || null, salaryFrom: existing.salaryFrom, salaryPost: existing.salaryPost };
  if (j.payField === true) {
    if (j.salary) return { salary: j.salary, salaryFrom: 'board' };
    // the board shows no pay: a hiring post's range (this read's `postPay`, or the saved one while its post still states it) stays;
    // pay the board gave, a copy's or one of unknown source goes
    if (j.postPay && fromHiringPost(j)) return post(j.postPay);
    return existing.salary && existing.salaryFrom === 'post' && !postWithdrew(existing, j) ? keep : { salary: null, salaryFrom: 'board' };
  }
  // an HN post fills pay that the board's own field does not show, never a range that the board shows
  if (j.salary && fromHiringPost(j)) return existing.salaryFrom === 'board' && existing.salary ? keep : post(j.salary);
  if (postWithdrew(existing, j)) return { salary: null, salaryFrom: undefined };
  // a copy never overrides the board's own pay field (a range, or none) or a hiring post's range
  if (j.salary && !['board', 'post'].includes(existing.salaryFrom)) return { salary: j.salary, salaryFrom: 'other' };
  return keep;
}
// Saves the pay and where it came from on a job record.
function setPay(job, { salary, salaryFrom, salaryPost }) {
  job.salary = salary;
  if (salaryFrom) job.salaryFrom = salaryFrom; else delete job.salaryFrom;
  if (salaryFrom === 'post' && salaryPost) job.salaryPost = salaryPost; else delete job.salaryPost;
}

// A board read that meets a job saved under another link (its twin, or a job a careers page confirmed): the same pay rule. A pay
// change is a posting change, so the job is reviewed again.
export function reconcileBoardPay(job, b) {
  if (!b || b.payField !== true) return;
  const pay = payAfter(job, b);
  const before = job.salary || null;
  setPay(job, pay);
  if ((pay.salary || null) === before) return;
  const h = contentHash(job);
  if (h === job.hash) return;
  job.hash = h;
  delete job.placeFit;
  delete job.placeFitFor;
  if (job.reviewedHash) job.reviewAgain = true;
  bump(job);
}

// A job read from a Greenhouse, Lever or Ashby board is the employer's own posting.
function derivePosting(j, nowIso) {
  if (!j.sourceId || !j.board || !['greenhouse', 'lever', 'ashby'].includes(j.ats)) return null;
  return { url: j.url, system: j.ats, token: j.board.split(':')[1], jobId: j.sourceId, source: 'apply_link', confidence: 'exact', checkedAt: nowIso };
}

export function duplicateWithin(state, job, now, days) {
  const k = companyTitleKey(job);
  const cutoff = now - days * 86400000;
  return state.applications.some((a) => a.companyKey === k && Date.parse(a.at) >= cutoff);
}

export { normLabel };
