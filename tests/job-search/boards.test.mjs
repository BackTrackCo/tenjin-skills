import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, fakeFetch, fixture } from './helpers/env.mjs';
import { parseCareersUrl, boardApiUrl, fetchBoard, hostedUrl, normalizeAshby, normalizeGreenhouse, normalizeLever, parseBoardUrl, payOf } from '../../skills/job-search/scripts/lib/boards.mjs';
import { normalizeUrl } from '../../skills/job-search/scripts/lib/dedupe.mjs';
import { maxPay } from '../../skills/job-search/scripts/lib/overlay.mjs';
import { ALLOWED_HOSTS, guardedFetch } from '../../skills/job-search/scripts/lib/net.mjs';

test('board URLs parse for each host, including gh_jid pages', () => {
  assert.deepEqual(parseBoardUrl('https://boards.greenhouse.io/figma/jobs/123?gh_src=x'), { ats: 'greenhouse', region: 'us', token: 'figma', jobId: '123' });
  assert.deepEqual(parseBoardUrl('https://job-boards.eu.greenhouse.io/acme/jobs/9'), { ats: 'greenhouse', region: 'eu', token: 'acme', jobId: '9' });
  assert.deepEqual(parseBoardUrl('https://www.example.com/careers/role?gh_jid=555'), { ats: 'greenhouse', region: 'us', token: null, jobId: '555' });
  assert.deepEqual(parseBoardUrl('https://jobs.lever.co/1inch/abc-123/apply'), { ats: 'lever', region: 'us', token: '1inch', jobId: 'abc-123' });
  assert.deepEqual(parseBoardUrl('https://jobs.ashbyhq.com/Linear/uuid/application'), { ats: 'ashby', region: 'us', token: 'Linear', jobId: 'uuid' });
  assert.equal(parseBoardUrl('https://example.com/jobs/1'), null);
  assert.equal(hostedUrl({ ats: 'greenhouse', token: 'figma', jobId: '123' }), 'https://boards.greenhouse.io/figma/jobs/123');
});

test('tracking parameters and fragments never change the job key', () => {
  assert.equal(normalizeUrl('https://boards.greenhouse.io/figma/jobs/1?gh_src=a&utm_source=b#top'), 'https://boards.greenhouse.io/figma/jobs/1');
  assert.equal(normalizeUrl('https://jobs.lever.co/x/1/?lever-source=li'), 'https://jobs.lever.co/x/1');
});

test('recorded fixtures normalize to postings with the fields the sweep needs', () => {
  const gh = normalizeGreenhouse(fixture('greenhouse-figma.json'), { token: 'figma', name: 'Figma', region: 'us' });
  const lv = normalizeLever(fixture('lever-1inch.json'), { token: '1inch', name: '1inch', region: 'us' });
  const ab = normalizeAshby(fixture('ashby-linear.json'), { token: 'Linear', name: 'Linear' });
  for (const list of [gh, lv, ab]) {
    assert.ok(list.length > 0);
    for (const j of list) { assert.ok(j.title && j.url && j.company); assert.ok(Array.isArray(j.applyLinks) && j.applyLinks.length); assert.equal(typeof j.remote, 'boolean'); }
  }
  assert.match(gh[0].url, /^https:\/\/boards\.greenhouse\.io\/figma\/jobs\/\d+$/);
  assert.match(lv[0].url, /^https:\/\/jobs\.lever\.co\/1inch\//);
  assert.match(ab[0].applyLinks[0], /^https:\/\/jobs\.ashbyhq\.com\/linear/i);
});

test('fetchBoard: ok, 429 and empty answers become holds, never throws', async () => {
  const entry = { ats: 'greenhouse', token: 'figma', name: 'Figma', region: 'us' };
  const ok = await fetchBoard(entry, fakeFetch({ 'https://boards-api.greenhouse.io/': fixture('greenhouse-figma.json') }));
  assert.equal(ok.ok, true);
  assert.equal((await fetchBoard(entry, fakeFetch({ 'https://boards-api.greenhouse.io/': 429 }))).reason, 'rate limited (429)');
  assert.equal((await fetchBoard(entry, fakeFetch({ 'https://boards-api.greenhouse.io/': { jobs: [] } }))).reason, 'no postings returned');
  assert.throws(() => boardApiUrl({ ats: 'greenhouse', token: '../evil' }), /bad board token/);
});

test('the network door refuses every host outside the list', async () => {
  await assert.rejects(guardedFetch('https://www.linkedin.com/jobs', {}, async () => ({})), /never-automated host refused/);
  await assert.rejects(guardedFetch('https://example.com/', {}, async () => ({})), /host not allowed/);
});

test('network host check: scripts name no host beyond the allowed list and documented pages', () => {
  const dir = path.join(ROOT, 'skills', 'job-search', 'scripts');
  const docs = ['tenjin.sh', 'github.com', 'creativecommons.org', 'x.com', 'www.linkedin.com', 'luma.com', 'www.ycombinator.com']; // x.com: only the profile link code gives the person, never fetched
  docs.push('127.0.0.1'); // the board's own local server (J board), never fetched
  const files = [path.join(dir, 'jobs.mjs'), ...fs.readdirSync(path.join(dir, 'lib'), { recursive: true }).filter((f) => f.endsWith('.mjs')).map((f) => path.join(dir, 'lib', f))];
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
      const host = m[1].toLowerCase();
      const ok = ALLOWED_HOSTS.includes(host) || docs.includes(host) || /greenhouse\.io$|lever\.co$|ashbyhq\.com$/.test(host);
      assert.ok(ok, `${path.basename(f)} names ${host}`);
    }
  }
});

test('careers URLs: every documented pattern gives the system and the token', () => {
  const cases = [
    ['https://boards.greenhouse.io/acme', 'greenhouse', 'acme', 'us'],
    ['https://job-boards.greenhouse.io/acme/jobs/123', 'greenhouse', 'acme', 'us'],
    ['https://job-boards.eu.greenhouse.io/acme', 'greenhouse', 'acme', 'eu'],
    ['https://boards.greenhouse.io/embed/job_app?for=acme&token=999', 'greenhouse', 'acme', 'us'],
    ['https://jobs.lever.co/acme', 'lever', 'acme', 'us'],
    ['https://jobs.lever.co/acme/0b0b0b0b-1111-2222-3333-444444444444/apply', 'lever', 'acme', 'us'],
    ['https://jobs.eu.lever.co/acme', 'lever', 'acme', 'eu'],
    ['https://jobs.ashbyhq.com/Acme', 'ashby', 'Acme', 'us'],
    ['https://jobs.ashbyhq.com/Acme/uuid-1/application', 'ashby', 'Acme', 'us'],
  ];
  for (const [url, ats, token, region] of cases) {
    const p = parseCareersUrl(url);
    assert.deepEqual([p.ats, p.token, p.region], [ats, token, region], url);
  }
  assert.equal(parseCareersUrl('https://www.example.com/careers'), null);
});

test('a page with only ?gh_jid= has no token: the report asks for the board link', async () => {
  const p = parseCareersUrl('https://www.acme.test/careers/role?gh_jid=555');
  assert.deepEqual(p, { needsBoard: true, ats: 'greenhouse', jobId: '555' });
  const { resolveWatchList, runSweep } = await import('../../skills/job-search/scripts/lib/sweep.mjs');
  const r = resolveWatchList({ watch: [{ url: 'https://www.acme.test/careers/role?gh_jid=555', name: 'Acme' }] });
  assert.deepEqual(r.entries, []);
  assert.deepEqual(r.unresolved, ['Acme']);
  const { emptyState } = await import('../../skills/job-search/scripts/lib/store.mjs');
  const p2 = await runSweep({ state: emptyState(), profile: { watch: [{ url: 'https://www.acme.test/x?gh_jid=5', name: 'Acme' }] }, overlay: { rules: [], lessons: [] }, fetch: fakeFetch({}), now: Date.now() });
  assert.match(p2.held[0].detail, /Acme: no board link found, paste the board link/);
});

test('no cap: every watched company is read, in turn', async () => {
  const { resolveWatchList } = await import('../../skills/job-search/scripts/lib/sweep.mjs');
  const watch = Array.from({ length: 120 }, (_, i) => ({ url: `https://boards.greenhouse.io/co${i}` }));
  assert.equal(resolveWatchList({ watch }).entries.length, 120);
  assert.equal(resolveWatchList({ watch: [...watch, { url: 'https://boards.greenhouse.io/co0/jobs/1' }] }).entries.length, 120, 'the same board twice is read once');
});

test('the EU API hosts are allowed, and the comments say what is known', () => {
  assert.match(boardApiUrl({ ats: 'greenhouse', region: 'eu', token: 'acme' }), /^https:\/\/boards-api\.eu\.greenhouse\.io\//);
  assert.match(boardApiUrl({ ats: 'lever', region: 'eu', token: 'acme' }), /^https:\/\/api\.eu\.lever\.co\//);
  const src = fs.readFileSync(path.join(ROOT, 'skills', 'job-search', 'scripts', 'lib', 'net.mjs'), 'utf8');
  assert.match(src, /boards-api\.eu\.greenhouse\.io', \/\/ does not resolve/);
  assert.match(src, /api\.eu\.lever\.co', \/\/ verified/);
});

test('board text keeps the whole posting, however long: a deciding line in the middle of a long posting is kept', () => {
  // a usual posting, longer than the old 2,000-character cut, is kept whole: the check reads all of it
  const usual = `START ${'middle words '.repeat(400)}END`;
  assert.equal(normalizeLever([{ id: 'u', text: 'Usual', categories: {}, descriptionPlain: usual }], { token: 'acme', name: 'Acme', region: 'us' })[0].desc, usual);
  const intro = `START-OF-POSTING ${'intro words '.repeat(1000)}`;
  const reqs = `<li>${'requirement words '.repeat(600)}</li>`;
  const raw = [{ id: 'a-1', text: 'Backend Engineer', categories: { location: 'Toronto, ON', commitment: 'Full-time' }, descriptionPlain: intro, lists: [{ text: 'Requirements', content: reqs }], additionalPlain: 'Pay range $190K - $240K. Remote in Canada. END-OF-POSTING', workplaceType: 'onsite' }];
  const [j] = normalizeLever(raw, { token: 'acme', name: 'Acme', region: 'us' });
  assert.ok(j.desc.length > 22000, `kept ${j.desc.length}`);
  assert.ok(j.desc.includes('requirement words '.repeat(600).trim()), 'the requirements in the middle are kept whole');
  // Greenhouse: a 60,000-character posting with its deciding requirement in the middle, far past the old cut, is kept whole
  const middle = 'Requires an active security clearance.';
  const content = `<p>${'Build things. '.repeat(2000)}</p><p>${middle}</p><p>${'Benefits text. '.repeat(2000)}</p>`;
  const [g] = normalizeGreenhouse({ jobs: [{ id: 7, title: 'Engineer', company_name: 'Acme', location: { name: 'Berlin' }, content }] }, { token: 'acme', name: 'Acme', region: 'us' });
  assert.ok(g.desc.length > 55000 && g.desc.includes(middle), `kept ${g.desc.length}`);
  assert.ok(j.desc.startsWith('START-OF-POSTING'));
  assert.ok(j.desc.endsWith('END-OF-POSTING'));
  assert.match(j.desc, /Pay range \$190K - \$240K\. Remote in Canada\./, 'the end holds the pay and the place terms from additionalPlain');
  assert.match(j.desc, /requirement words/, 'the requirements from the lists are in the text');
  assert.equal(normalizeLever([{ id: 'b', text: 'Short', categories: {}, descriptionPlain: 'a short posting' }], { token: 'acme', name: 'Acme', region: 'us' })[0].desc, 'a short posting', 'a short text is kept whole');
});

test('a Greenhouse answer carries its HTML entity-escaped: the text is decoded and the tags are removed', () => {
  const [j] = normalizeGreenhouse({ jobs: [{ id: 7, title: 'Engineer', company_name: 'Acme', location: { name: 'Berlin' }, content: '&lt;p&gt;Build &amp; ship things.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Pay: 120k&lt;/li&gt;&lt;/ul&gt;' }] }, { token: 'acme', name: 'Acme', region: 'us' });
  assert.equal(j.desc, 'Build & ship things. Pay: 120k');
});

test('an Ashby job with no workplaceType and no isRemote is remote when its place says Remote', () => {
  // real jobs of the oneleet, kimarutalent and camunda boards (2026-12-05), trimmed
  const jobs = [
    { id: 'b59426eb-f58e-4814-98b0-b22570679d3b', title: 'Senior Product Designer', location: 'US/EU - Remote', secondaryLocations: [], workplaceType: null, isRemote: null, isListed: true },
    { id: '10d498c2-16e6-4398-9182-80d831fbd0db', title: 'Senior Product Manager', location: 'Remote (Global)', secondaryLocations: [], workplaceType: null, isRemote: null, isListed: true },
    { id: 'ffd8bcc4-f714-48cc-91a0-ad14e57bde98', title: 'Senior Software Engineer, Backend - Data Streaming', location: 'Remote', secondaryLocations: [{ location: 'EMEA' }, { location: 'Canada' }], workplaceType: null, isRemote: null, isListed: true },
    { id: '8e48fc26-68f2-4754-bfff-c29a100dfe90', title: 'Post Sales Engineer - North America', location: 'Wilmington', secondaryLocations: [], workplaceType: null, isRemote: null, isListed: true },
  ];
  assert.deepEqual(normalizeAshby({ jobs }, { token: 'acme', name: 'Acme' }).map((j) => j.remote), [true, true, true, false]);
  assert.equal(normalizeAshby({ jobs: [{ ...jobs[0], workplaceType: 'Hybrid' }] }, { token: 'acme', name: 'Acme' })[0].remote, false, 'a hybrid job stays not remote');
});

test('a Greenhouse answer with entities inside its escaped HTML loses no entity, and its pay range survives the cut', () => {
  // DoorDash Canada writes the range as "$149,500</span><span>&mdash;</span><span>$187,000 CAD", which the API escapes again
  const [j] = normalizeGreenhouse(fixture('greenhouse-doordashcanada.json'), { token: 'doordashcanada', name: 'DoorDash', region: 'us' });
  assert.match(j.desc, /\$149,500 \u2014 \$187,000 CAD/);
  assert.ok(j.desc.length > 2400 && !j.desc.includes(' ... '), 'a real posting is kept whole, not cut at the old 2,000 characters');
  assert.doesNotMatch(j.desc, /&[a-z]+;|&#\d+;/, 'no entity is left');
  assert.equal(normalizeGreenhouse({ jobs: [{ id: 1, title: 'T', location: { name: 'X' }, content: '&lt;p&gt;caf&amp;#233; &amp;amp; bar&amp;hellip;&amp;#99999999;&lt;/p&gt;' }] }, { token: 'x', name: 'X', region: 'us' })[0].desc, 'caf\u00e9 & bar\u2026&#99999999;', 'numeric entities too; a code that is no character stays as it is');
});

test('a Greenhouse job takes its pay from its text: the salary after a pay word, not an earlier budget; none when the text names no pay', () => {
  const read = (body, token) => normalizeGreenhouse(body, { token, name: token, region: 'us' })[0].salary;
  assert.equal(read(fixture('greenhouse-doordashcanada.json'), 'doordashcanada'), '$149,500 \u2014 $187,000 CAD', 'a range with no pay word next to it');
  const pay = fixture('greenhouse-pay.json');
  assert.equal(read(pay.raisin, 'raisin'), '$105,000 \u2014 $120,000 USD', 'the salary, not the development budget of $2,200 before it');
  assert.equal(read(pay.scaleops, 'scaleops'), null, '"$210M in funding" is no pay');
});

test('the pay of a posting text is a salary or nothing: no funding sum, stipend or fee, and an hourly amount says so', () => {
  assert.equal(payOf('Backed by $40B in funding. We pay well: the base salary range is $150,000 - $180,000 USD.'), '$150,000 - $180,000 USD');
  assert.equal(payOf('Compensation: we pay a $40 home office stipend each month.'), null, 'a stipend is not the pay');
  assert.equal(payOf('Our pay process: we pay $0 for the application.'), null);
  assert.equal(payOf('We raised $500 M. Base pay is not listed.'), null);
  assert.equal(payOf('Hourly rate: $28 \u2014 $32 USD'), '$28 \u2014 $32 USD per hour');
  assert.equal(payOf('Salary: \u20ac205.000 \u2014 \u20ac265.000 EUR'), '\u20ac205.000 \u2014 \u20ac265.000 EUR');
  assert.equal(payOf('The salary range is $240,000 - $300,000.'), '$240,000 - $300,000');
});

test('Ashby is asked for the pay, and a posting gives it as salary', () => {
  assert.match(boardApiUrl({ ats: 'ashby', token: 'Linear' }), /posting-api\/job-board\/Linear\?includeCompensation=true$/);
  const mk = (compensation) => normalizeAshby({ jobs: [{ id: 'u1', title: 'Engineer', location: 'Remote', isListed: true, descriptionPlain: 'x', compensation }] }, { token: 'acme', name: 'Acme' })[0];
  assert.equal(mk({ scrapeableCompensationSalarySummary: '$200K - $280K', compensationTierSummary: '$200K to $280K plus equity' }).salary, '$200K - $280K');
  assert.equal(mk({ compensationTierSummary: '$150K to $190K plus equity' }).salary, '$150K to $190K plus equity');
  assert.equal(mk({ summaryComponents: [{ compensationType: 'Salary', minValue: 150000, maxValue: 190000, currencyCode: 'USD', interval: '1 YEAR' }] }).salary, '150000-190000 USD/1 year');
  assert.equal(mk(undefined).salary, null, 'no compensation: no pay, never a guess');
});

test('an Ashby job with a pay range for each area keeps every range, named by its area', () => {
  // the compensation of ClickHouse's Langfuse Senior Product Designer in Germany (2026-12-05): the summary names only the US range
  const tier = (title, tierSummary, currencyCode, minValue, maxValue) => ({ title, tierSummary, components: [{ compensationType: 'EquityPercentage', interval: 'NONE' }, { compensationType: 'Salary', currencyCode, minValue, maxValue, interval: '1 YEAR' }] });
  const compensation = {
    scrapeableCompensationSalarySummary: '$142,200 - $216,500', compensationTierSummary: '$142.2K \u2013 $216.5K \u2022 Offers Equity \u2022 Multiple Ranges',
    compensationTiers: [tier('US Premium (NYC, SF, LA, Seattle)', '$158,000 \u2013 $216,500 \u2022 Offers Equity', 'USD', 158000, 216500), tier('All Other US Locations', '$142,200 \u2013 $194,850 \u2022 Offers Equity', 'USD', 142200, 194850), tier('Europe', '\u20ac90,000 \u2013 \u20ac160,000 \u2022 Offers Equity', 'EUR', 90000, 160000)],
    summaryComponents: [{ compensationType: 'Salary', minValue: 142200, maxValue: 216500, currencyCode: 'USD', interval: '1 YEAR' }],
  };
  const [j] = normalizeAshby({ jobs: [{ id: '2d3f9ad1-4471-4bf6-a13f-8a5636cacbc2', title: 'Langfuse - Senior Product Designer', location: 'Germany', isListed: true, descriptionPlain: 'x', compensation }] }, { token: 'clickhouse', name: 'ClickHouse' });
  assert.equal(j.salary, 'US Premium (NYC, SF, LA, Seattle): $158,000 \u2013 $216,500; All Other US Locations: $142,200 \u2013 $194,850; Europe: \u20ac90,000 \u2013 \u20ac160,000');
});

test('a Lever pay that is not by the year names its period', () => {
  // salaryRange of real Lever postings (anavationllc, lyrahealth, cscgeneration-2, 15five; 2026-12-05)
  const pay = (salaryRange) => normalizeLever([{ id: 'x', text: 'T', categories: {}, descriptionPlain: 'x', salaryRange }], { token: 'acme', name: 'Acme', region: 'us' })[0].salary;
  assert.equal(pay({ interval: 'per-hour-wage', currency: 'USD', min: 20, max: 25 }), '20-25 USD per hour');
  assert.equal(pay({ max: 17000, min: 15000, currency: 'MXN', interval: 'per-month-salary' }), '15000-17000 MXN per month');
  assert.equal(pay({ min: 24, max: 28, currency: 'USD', interval: 'bi-week-salary' }), '24-28 USD per two weeks');
  assert.equal(pay({ min: 98000, max: 115000, interval: 'per-year-salary', currency: 'USD' }), '98000-115000 USD', 'a pay by the year, as before');
});

test('a pay by the hour, day, week, two weeks or month keeps its period, and the pay floor never reads it as yearly', () => {
  const gh = (text) => normalizeGreenhouse({ jobs: [{ id: 7, title: 'Engineer', company_name: 'Acme', location: { name: 'Toronto' }, content: `<p>${text}</p>` }] }, { token: 'acme', name: 'Acme', region: 'us' })[0].salary;
  // the pay of two audited Greenhouse postings (2026-12-05), by the hour and by the month
  const hourly = 'The base rate for this role is $85/hr. This range is posted in compliance with state and municipal law.';
  const monthly = 'Because the format of this role is flexible, compensation will be set based on role, duration, and experience. Expected range for part-time/contract roles is $5,000 - $20,000/month, full time $150,000 - $250,000/annual commensurate with experience.';
  assert.equal(gh(hourly), '$85 per hour');
  assert.equal(gh(monthly), '$5,000 - $20,000 per month; $150,000 - $250,000', 'both ranges of the pay line');
  assert.equal(gh('Base pay: $5,000 monthly.'), '$5,000 per month', 'the m of monthly is not millions');
  assert.equal(gh('Monthly salary: \u20ac5,000 - \u20ac6,000.'), '\u20ac5,000 - \u20ac6,000 per month', 'a pay word right before names it');
  assert.equal(gh('Pay range: $4,000 - $5,000 every two weeks.'), '$4,000 - $5,000 per two weeks');
  assert.equal(gh('Salary: $150,000 - $180,000 USD per year.'), '$150,000 - $180,000 USD', 'a pay by the year, as before');
  for (const pay of [gh(hourly), gh(monthly), '24-28 USD per two weeks', '150000-190000 USD/1 month']) assert.equal(maxPay(pay, 'USD'), null, pay);
  assert.equal(maxPay('150000-190000 USD/1 year', 'USD'), 190000);
});

test('a weekly stipend keeps its period: after a list of the same pay in other currencies, or named in the phrase before the amount', () => {
  const gh = (text) => normalizeGreenhouse({ jobs: [{ id: 7, title: 'Fellow', company_name: 'Acme', location: { name: 'Toronto' }, content: `<p>${text}</p>` }] }, { token: 'acme', name: 'Acme', region: 'us' })[0].salary;
  // the pay line of the Anthropic Fellows postings (Greenhouse, saved 2026-12-05): "per week" comes after the last currency
  const fellows = gh('Compensation The expected base stipend for this role is 4,615 USD / 3,440 GBP / 6,470 CAD / 4,110 EUR per week, with an expectation of 40 hours per week, for 4 months.');
  assert.equal(fellows, '4,615 USD per week; 3,440 GBP per week; 6,470 CAD per week; 4,110 EUR per week');
  const weekly = gh('Compensation: Weekly stipend of US$4,615.');
  assert.equal(weekly, 'US$4,615 per week');
  assert.equal(gh('Pay per week: $4,615.'), '$4,615 per week');
  for (const pay of [fellows, weekly]) assert.equal(maxPay(pay, 'USD'), null, pay);
  assert.equal(gh('We meet weekly to plan the roadmap, and the salary is $150,000.'), '$150,000', 'a period word in another phrase names no period');
});

test('the writers\' short cut of a long posting keeps its pay line when the pay sits above a long closing text', async () => {
  const { cutEnds } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  const { WRITER_TEXT_KEEP: KEEP } = await import('../../skills/job-search/scripts/lib/writing.mjs');
  const filler = (w) => `${w} `.repeat(Math.ceil(KEEP / 10)).trim();
  const paid = { desc: cutEnds(`${filler('Build')} The annual base salary for this role is $180,000 to $220,000 USD. ${filler('Benefits')}`, KEEP) };
  assert.match(paid.desc, /\$180,000 to \$220,000/);
  assert.ok(paid.desc.length <= KEEP, `the kept text stays within the cut: ${paid.desc.length}`);
  // No pay in the middle: the start and the end only, as before.
  const plain = { desc: cutEnds(`${filler('Build')} We raised $100M last year. ${filler('Benefits')}`, KEEP) };
  assert.doesNotMatch(plain.desc, /\$100M/);
  assert.equal(plain.desc.split(' ... ').length, 2);
});

test('the kept pay line is the salary, not an earlier amount, and survives the edge of the kept end', async () => {
  const { cutEnds: cutAt } = await import('../../skills/job-search/scripts/lib/boards.mjs');
  const { WRITER_TEXT_KEEP: TEXT_KEEP } = await import('../../skills/job-search/scripts/lib/writing.mjs');
  const cutEnds = (t) => cutAt(t, TEXT_KEEP);
  const pad = 'Lorem ipsum dolor sit amet. '.repeat(Math.ceil((TEXT_KEEP * 0.84) / 28));
  const budget = cutEnds(`${pad}A training budget of $500 to $1,000 a year. ${'More text here. '.repeat(30)}Base salary: $180,000 per year. ${pad}`);
  assert.match(budget, /\$180,000/);
  assert.doesNotMatch(budget, /\$500/);
  assert.match(cutEnds(`${pad}Salary: 180,000 to 220,000 USD per year. ${pad}`), /180,000 to 220,000 USD/);
  // A range that starts in the cut middle and ends in the kept end stays whole, with one gap.
  const edge = cutEnds(`${'x '.repeat(TEXT_KEEP / 2)}Base Pay Range: Toronto $93,500 to $110,000 CAD. ${'y '.repeat(TEXT_KEEP * 0.24)}`);
  assert.match(edge, /\$93,500 to \$110,000 CAD/);
  assert.equal(edge.split(' ... ').length, 2);
  // A range with no pay word near it that the cut of the kept end would split, at each place of the cut: it stays whole, within the cap.
  const range = '$93,500 to $110,000 CAD.';
  for (let n = TEXT_KEEP / 2 - 400; n <= TEXT_KEEP / 2 + 10; n++) {
    const cut = cutEnds(`${'x '.repeat(TEXT_KEEP / 2)}The team offers Toronto ${range} ${'y'.repeat(n - range.length - 1)}`);
    assert.ok(cut.includes(range) && cut.length <= TEXT_KEEP, `cut at ${n}: ${cut.length}`);
  }
  // A range in thousands with no pay word near it is still the pay of the middle
  const k = `${pad}The team is hiring for this role at $180k - $220k depending on level. ${pad}`;
  assert.match(cutEnds(k), /\$180k - \$220k/);
  assert.equal(payOf(k), '$180k - $220k');
});

test('Greenhouse pay comes from the pay box data, with the unit from its title; a placeholder or no box falls back to the text', () => {
  assert.match(boardApiUrl({ ats: 'greenhouse', token: 'acme' }), /[?&]pay_transparency=true\b/, 'the board read asks for the pay box');
  const text = '<p>Build things.</p><p>The base salary for this role is $150,000 - $190,000 USD.</p>';
  const job = (id, ranges) => ({ id, title: 'Engineer', content: text, location: { name: 'Remote' }, ...(ranges ? { pay_input_ranges: ranges } : {}) });
  const [annual, hourly, intern, placeholder, none] = normalizeGreenhouse({ jobs: [
    job(1, [{ title: 'Annual Salary:', min_cents: 32000000, max_cents: 40500000, currency_type: 'USD' }]),
    job(2, [{ title: 'Hourly Base Pay Range:', min_cents: 2696, max_cents: 2696, currency_type: 'USD' }]),
    job(3, [{ title: 'Internship', min_cents: 4600, max_cents: 4600, currency_type: 'USD' }]),
    job(4, [{ title: 'Annual Salary:', min_cents: 100, max_cents: 200, currency_type: 'USD' }]),
    job(5),
  ] }, { token: 'acme', name: 'Acme', region: 'us' });
  assert.equal(maxPay(annual.salary, 'USD'), 405000, 'the box wins over the text');
  assert.equal(maxPay(hourly.salary), null, 'an hourly box is not a yearly pay');
  assert.match(hourly.salary, /per hour/);
  assert.match(intern.salary, /per hour/, 'a box under 1,000 with no unit in its title is by the hour');
  assert.doesNotMatch(intern.salary, /46-46/, 'a box with one amount shows it once');
  assert.equal(maxPay(placeholder.salary, 'USD'), 190000, 'a $1 to $2 yearly placeholder falls back to the text');
  assert.equal(maxPay(none.salary, 'USD'), 190000, 'a job with no box falls back to the text');
});

test('a word in capitals is a currency only next to an amount: "ALL US LOCATIONS" and "TOP performers" do not hold a US-dollar job', () => {
  for (const [pay, top] of [['ALL US LOCATIONS: $150,000', 150000], ['$120k + equity, TOP performers', 120000], ['ALL US LOCATIONS: 150000-200000 USD', 200000]]) assert.equal(maxPay(pay, 'USD'), top, pay);
  for (const pay of ['300000-400000 AED', 'AED 300,000 - 400,000', 'MXN $500,000']) assert.equal(maxPay(pay, 'USD'), null, `${pay}: another currency waits for a yes`);
  assert.equal(payOf('The base salary range for this role is $150,000 - $200,000. TOP performers are eligible for a bonus.'), '$150,000 - $200,000', 'the period ends the amount');
});
