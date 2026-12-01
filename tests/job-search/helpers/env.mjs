import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const SKILL = path.join(ROOT, 'skills', 'job-search');
export const JOBS = path.join(SKILL, 'scripts', 'jobs.mjs');
export const FIX = path.join(ROOT, 'tests', 'job-search', 'fixtures');
export const fixture = (n) => JSON.parse(fs.readFileSync(path.join(FIX, n), 'utf8'));

// Every test that touches settings or state runs in a temporary HOME. Never the real one.
export function tmpHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobsearch-test-'));
  process.env.HOME = dir;
  process.env.TENJIN_SKILLS_DIR = path.join(dir, '.tenjin-skills');
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  return dir;
}

export function runJobs(home, args, { input, cwd } = {}) {
  const r = spawnSync(process.execPath, [JOBS, ...args], { encoding: 'utf8', input, cwd, env: { ...process.env, HOME: home, TENJIN_SKILLS_DIR: path.join(home, '.tenjin-skills'), PATH: '/usr/bin:/bin' } });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch {}
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
}

export function fakeFetch(map) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    const hit = Object.entries(map).filter(([k]) => url.startsWith(k)).sort((a, b) => b[0].length - a[0].length)[0];
    if (!hit) return { ok: false, status: 404, url, text: async () => '', json: async () => ({}) };
    const v = hit[1];
    if (typeof v === 'number') return { ok: v < 400, status: v, url, text: async () => '', json: async () => ({}) };
    if (typeof v === 'string') return { ok: true, status: 200, url, text: async () => v, json: async () => JSON.parse(v) };
    if (v && v.__page) return { ok: v.status < 400, status: v.status, url: v.url || url, text: async () => v.text, json: async () => ({}) };
    return { ok: true, status: 200, url, text: async () => JSON.stringify(v), json: async () => v };
  };
  f.calls = calls;
  return f;
}

// What the round's writer call would map the test forms' labels to (a fact key, the resume, the referrer, where they heard of the job,
// or none). A test job carries it unless it sets its own fieldMap; the map is keyed by the normalized label, as the skill keeps it.
export const TEST_SOURCES = {
  'First Name': 'first_name', 'First name': 'first_name', 'Last Name': 'last_name', Email: 'email', Phone: 'phone', 'Phone?': 'phone',
  'Resume/CV': 'resume', Resume: 'resume', 'Location (City)': 'location', LinkedIn: 'linkedin', GitHub: 'github', 'Cover letter': 'none',
  'Are you legally authorized to work in the US?': 'authorized_to_work', 'Work authorization': 'authorized_to_work',
  'Visa?': 'requires_sponsorship', 'Will you now or in the future require sponsorship?': 'requires_sponsorship',
  'When can you start?': 'start_date', 'When can you start a new role?': 'start_date', 'Preferred start date': 'start_date', 'Available from': 'start_date',
  'Do you hold a security clearance?': 'security_clearance', 'Are you a US citizen?': 'us_citizen', 'Expected salary in euros': 'salary_expectation',
  'Referred by': 'referral', 'How did you hear about this role?': 'heard_about', 'How did you hear about this job?': 'heard_about',
  'Why us?': 'none', 'Why do you want to work here?': 'none', 'Tell us': 'none', 'Anything else?': 'none', 'Pick one': 'none', 'Status?': 'none',
  'Current company': 'current_company', 'Current employer': 'current_company', School: 'school', 'Earliest start date': 'start_date', 'Notice period': 'notice_period',
  'Export control?': 'none', 'Work history with job titles': 'none', 'Previous employers and job titles': 'none', 'Favourite colour': 'none',
};
const normLabel = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const fieldMapOf = (sources = TEST_SOURCES) => Object.fromEntries(Object.entries(sources).map(([k, v]) => [normLabel(k), typeof v === 'string' ? { source: v } : v]));

export function mkJob(over = {}) {
  const ats = over.ats === undefined ? 'greenhouse' : over.ats;
  const key = over.key || `https://boards.greenhouse.io/acme/jobs/${Math.floor(Math.random() * 1e9)}`;
  const epUrl = { greenhouse: /^https:/.test(key) ? key : 'https://boards.greenhouse.io/acme/jobs/1', lever: 'https://jobs.lever.co/acme/abc-1', ashby: 'https://jobs.ashbyhq.com/acme/abc-1' }[ats] || key;
  const employerPosting = ats ? { url: epUrl, system: ats, token: 'acme', jobId: '1', source: 'apply_link', confidence: 'exact', checkedAt: new Date().toISOString() } : null;
  return { key, url: key, employerPosting, openConfirmed: true, ats: 'greenhouse', board: 'greenhouse:acme', title: 'Software Engineer', company: 'Acme', city: 'Berlin', region: '', country: '', remote: false, posted: new Date().toISOString(), type: 'Full-time', salary: null, desc: 'build things', place: 'Berlin|', hash: 'h1', status: 'new', firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString(), verifiedAt: new Date().toISOString(), warnings: [], parked: null, fieldMap: fieldMapOf(), contactTitles: ['Engineering Manager', 'Head of Engineering'], ...(over.fit !== undefined && over.mark === undefined ? { mark: 'fit' } : {}), ...over };
}

// A person who answered the referral question with "none": an answered, empty list, so no company waits for a referral.
export function noReferrals() {
  const file = path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'profile.json');
  let p = {};
  try { p = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...p, referrals: {}, referralList: { answeredAt: '2026-11-25T00:00:00.000Z', words: 'none' } }));
}

// The one generic reader of routed answers: the ingest shape for a need, or a thrown reason, as the old per-seller readers did.
export async function reader() {
  const { readResult } = await import('../../../skills/job-search/scripts/lib/reader.mjs');
  const read = (kind, result, fields = {}) => { const r = readResult(kind, result, fields); if (!r.ok) throw new Error(r.reason); return r.ingest; };
  return { read, readResult };
}

// A plan of search rows in the state, as `J search rows --file` stores it: `file` is the writer's file. Returns the stored row ids.
export async function seedPlan(file, { now = Date.now(), profile = {}, overlay = { rules: [] } } = {}) {
  const eng = await import('../../../skills/job-search/scripts/lib/engine.mjs');
  const { updateState } = await import('../../../skills/job-search/scripts/lib/store.mjs');
  const v = eng.validateRowsFile({ why: 'a test plan', ...file });
  if (v.faults) throw new Error(v.faults.join('; '));
  const ctx = eng.contextOf(profile, overlay, now);
  updateState((s) => eng.applyRowsFile(s, v.plan, { now, noteHash: ctx.noteHash, frequency: ctx.frequency }));
  return updateState((s) => s.search.rows.map((r) => r.id));
}
