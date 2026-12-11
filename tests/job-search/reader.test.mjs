import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FIX, SKILL, reader, tmpHome } from './helpers/env.mjs';

// One generic reader for every seller's answer. Each recorded answer reads to what the per-seller readers gave before it replaced them
// (fixtures/router/reads.golden.json), with the same `fields` the loop passes.
tmpHome();
const { read, readResult } = await reader();
const load = (n) => JSON.parse(fs.readFileSync(path.join(FIX, 'router', n), 'utf8'));
const res = (n, step = 'step2') => { const r = load(n)[step].envelope.result; return typeof r === 'string' ? JSON.parse(r) : r; };
const GOLDEN = load('reads.golden.json');
const plain = (v) => JSON.parse(JSON.stringify(v));

function cases() {
  const out = [];
  const add = (name, kind, supplier, result, fields = {}) => out.push({ name, kind, supplier, result, fields });
  add('careers', 'careers_page', 'careers', res('careers-page.json'), { jobKey: 'k', website: 'https://www.anthropic.com' });
  add('careers-bare-site', 'careers_page', 'careers', res('careers-page.json'), { jobKey: 'k', website: 'anthropic.com' });
  add('company', 'company_lookup', 'company', res('company-lookup.json'), { jobKey: 'k', company: 'Vercel' });
  add('exa', 'web_search', 'web', res('exa-search.json'), { role: 'software engineer' });
  add('exa-events', 'event_web', 'eventsWeb', res('exa-search.json'), { company: 'Acme' });
  add('jobs', 'job_postings', 'jobs', res('job-postings.json'), { role: 'software engineer' });
  add('li-author', 'event_posts_people', 'eventsPeople', load('linkedin-author-posts.json'), { url: 'https://www.linkedin.com/in/x' });
  add('li-history', 'linkedin_profile', 'linkedinHistory', load('linkedin-profile-history.json'), { url: 'https://www.linkedin.com/in/x' });
  add('li-thin', 'linkedin_profile', 'linkedin', res('linkedin-profile.json'), { url: 'https://www.linkedin.com/in/x' });
  add('li-search', 'event_posts_linkedin', 'eventsLinkedin', load('linkedin-search-posts.json'), { company: 'Acme' });
  for (const [n, step] of [['people-search.json', 'step2'], ['people-search.json', 'step2_non_empty'], ['people-search-by-name.json', 'step2']]) {
    const r = res(n, step);
    for (const [fname, fields] of Object.entries({ bare: { jobKey: 'k' }, names: { jobKey: 'k', names: ['Vercel'] }, site: { jobKey: 'k', website: 'vercel.com' }, siteStripe: { jobKey: 'k', website: 'https://stripe.com/about' }, city: { jobKey: 'k', names: ['Vercel'], city: 'New York' }, li: { jobKey: 'k', names: ['Somebody'], linkedinUrl: 'https://www.linkedin.com/company/vercel' } })) add(`people-${n}-${step}-${fname}`, 'people_search', 'people', r, fields);
  }
  add('x-events', 'event_posts_x', 'eventsX', res('x-posts.json'), { company: 'Acme' });
  add('x-search-events', 'event_posts_x', 'eventsXSearch', load('x-search.json'), { company: 'Acme' });
  // the shapes the tests build by hand
  add('li-search-found-false', 'event_posts_linkedin', 'eventsLinkedin', { output: { found: false } }, {});
  add('people-empty', 'people_search', 'people', { success: true, total: 0, leads: [] }, { jobKey: 'k' });
  add('careers-not-found', 'careers_page', 'careers', { result: { found: false } }, { jobKey: 'k', website: 'https://acme.test' });
  add('careers-lever', 'careers_page', 'careers', { result: { found: true, careers_page: { url: 'https://acme.test/careers' }, open_positions: { vendor: 'Lever', board: 'acme' } } }, { jobKey: 'k', website: 'https://acme.test' });
  add('careers-workday', 'careers_page', 'careers', { result: { found: true, careers_page: { url: 'https://acme.test/careers' }, open_positions: { vendor: 'Workday', board: 'acme' } } }, { jobKey: 'k', website: 'https://acme.test' });
  add('exa-wrapped', 'web_search', 'web', { data: { results: [{ url: 'https://jobs.lever.co/acme/123', title: 'Engineer', publishedDate: '6 days ago', retrieved_at: '2026-11-25T00:00:00Z' }, { url: 'https://example.com/x', title: 'no' }] } }, {});
  add('company-url-domain', 'company_lookup', 'company', { name: 'Vercel', domain: 'https://www.Vercel.com/x', socials: { linkedin_url: 'https://www.linkedin.com/company/vercel' }, employees: '501-1K' }, { jobKey: 'k' });
  return out;
}

test('every recorded answer reads to what the per-seller readers gave, for every need and the fields the loop passes', () => {
  const all = cases();
  assert.deepEqual(all.map((c) => c.name).sort(), Object.keys(GOLDEN).filter((k) => k !== '_note').sort());
  for (const c of all) assert.deepEqual(plain(read(c.kind, c.result, c.fields)), GOLDEN[c.name], c.name);
});

test('an unseen seller: fields by their usual names wherever they sit, and a post with unfamiliar text names keeps a raw excerpt', () => {
  const r = read('event_posts_x', { page: { items: [{ permalink: 'https://x.com/a/status/1', body: 'Hiring a platform engineer https://jobs.lever.co/acme/1', screenName: 'a', timestamp: 1795567571 }] } });
  assert.deepEqual(r.posts, [{ url: 'https://x.com/a/status/1', author: 'a', postedAt: '2026-11-25T00:46:11.000Z', text: 'Hiring a platform engineer https://jobs.lever.co/acme/1', links: ['https://jobs.lever.co/acme/1'], source: 'x' }]);
  const odd = read('event_posts_x', { results: [{ url: 'https://x.com/b/status/2', message: { words: 'hiring now' } }] }).posts[0];
  assert.match(odd.text, /hiring now/, 'review can still read it');
  assert.deepEqual(read('event_posts_x', { output: { found: false } }).posts, [], 'found nothing is an empty answer');
  assert.deepEqual(read('people_search', { leads: [] }).contacts, []);
  assert.equal(readResult('event_posts_x', { results: [{ url: 'https://x.com/b/status/2' }, { title: 'no link' }, { title: 'no link either' }] }).ok, false, 'too few items hold the required fields');
  assert.equal(readResult('linkedin_profile', { output: { found: false } }).notFound, true);
  assert.equal(readResult('nope_need', {}).ok, false);
});

test('a job posting with pay and no currency reads as US dollars only in the US or in no named country', () => {
  const currencyIn = (country) => read('job_postings', { data: [{ job_title: 'Engineer', employer_name: 'Acme', job_country: country, job_min_salary: 2500000, job_max_salary: 3000000, job_salary_period: 'YEAR' }] }).postings[0].salary.currency;
  assert.deepEqual(['IN', 'US', null, 'United States of America', 'U.S.'].map(currencyIn), ['', 'USD', 'USD', 'USD', 'USD']);
  assert.equal(read('job_postings', { data: [{ job_title: 'Engineer', employer_name: 'Acme', job_country: 'IN', job_min_salary: 2500000, job_max_salary: 3000000, job_salary_currency: 'INR' }] }).postings[0].salary.currency, 'INR', 'a named currency is kept');
});

test('the supplier modules hold only inputs: no per-seller reader is left, and reads.json names no seller', () => {
  const dir = SKILL;
  for (const f of fs.readdirSync(path.join(dir, 'scripts', 'lib', 'suppliers'))) assert.doesNotMatch(fs.readFileSync(path.join(dir, 'scripts', 'lib', 'suppliers', f), 'utf8'), /export (function|const) adapter|\badapter\(/, f);
  const reads = fs.readFileSync(path.join(dir, 'reads.json'), 'utf8');
  assert.doesNotMatch(reads, /canonHost|\.(com|ai|sh)\b/);
});
