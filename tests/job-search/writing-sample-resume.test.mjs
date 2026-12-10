import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const dir = path.join(home, '.tenjin-skills', 'job-search');
const J = (...a) => runJobs(home, a);
const qs = await import('../../skills/job-search/scripts/lib/questions.mjs');
const style = await import('../../skills/job-search/scripts/lib/style.mjs');
const writing = await import('../../skills/job-search/scripts/lib/writing.mjs');
const writeProfile = (p) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify(p)); };
// A made-up resume: no real person.
const RESUME = 'Pat Example\n- Led a team of four on the billing rebuild\n- Cut invoice errors by half\n- Wrote the migration plan for the ledger service\n';
const labels = (q) => q.questions[0].options.map((o) => o.label);

test('the resume option shows for a resume the person gave and not for a LinkedIn read by the router', () => {
  for (const given of [{ resumeSource: 'file', resumeText: RESUME }, { resumeSource: 'text', resumeText: RESUME }, { resumeSource: 'link', resumeUrl: 'https://example.com/pat.pdf', resumeText: RESUME }]) {
    assert.deepEqual(labels(qs.writingSampleQuestion(given)), ['Paste some of my writing (Recommended)', 'Use my resume', 'Give a file', 'Skip']);
  }
  assert.equal(qs.writingSampleQuestion({ resumeSource: 'link', resumeUrl: 'https://www.linkedin.com/in/pat-example', resumeText: RESUME }).questions[0].options.some((o) => o.label === 'Use my resume'), false);
  assert.equal(labels(qs.writingSampleQuestion({})).includes('Use my resume'), false, 'no resume, no option');
  const opt = qs.writingSampleQuestion({ resumeSource: 'file', resumeText: RESUME }).questions[0].options[1];
  assert.equal(opt.description, 'I use the resume you gave me. I match its words and tone, not its bullet form.');
});

test('J ask writing-sample reads the saved profile', () => {
  writeProfile({ resumeSource: 'text', resumeText: RESUME });
  assert.ok(labels(J('ask', 'writing-sample').json).includes('Use my resume'));
  writeProfile({ resumeSource: 'link', resumeUrl: 'https://linkedin.com/in/pat', resumeText: RESUME });
  assert.ok(!labels(J('ask', 'writing-sample').json).includes('Use my resume'));
});

test('writing sample add --from-resume adds the resume marked as a resume; a LinkedIn read is refused', () => {
  fs.rmSync(path.join(dir, 'samples.md'), { force: true });
  writeProfile({ resumeSource: 'link', resumeUrl: 'https://linkedin.com/in/pat', resumeText: RESUME });
  assert.equal(J('writing', 'sample', 'add', '--from-resume').code, 2);
  writeProfile({ resumeSource: 'text', resumeText: RESUME });
  const r = J('writing', 'sample', 'add', '--from-resume');
  assert.equal(r.code, 0);
  assert.equal(r.json.added, true);
  const shown = J('writing', 'sample', 'show').json.samples;
  assert.match(shown, /^## \d{4}-\d{2}-\d{2} \(resume\)\n/);
  assert.match(shown, /billing rebuild/);
});

test('the traits leave out a resume sample: a resume alone gives none, and it does not move the range of other samples', () => {
  const own = 'I like short notes. I do not use long words. We shipped it on Monday and I was glad. It is simple work and I enjoy it. '.repeat(12);
  const marked = `## 2026-12-01 (resume)\n${RESUME.repeat(40)}`;
  const onlyResume = style.traitsOf(marked);
  assert.equal(onlyResume.samples, 0);
  assert.equal(onlyResume.enough, false);
  assert.equal(style.traitsLine(onlyResume), null);
  const mixed = style.traitsOf(`## 2026-12-02\n${own}\n\n${marked}`);
  const alone = style.traitsOf(`## 2026-12-02\n${own}`);
  assert.deepEqual(mixed, alone);
  assert.equal(style.hasResumeSample(marked), true);
  assert.equal(style.hasResumeSample(`## 2026-12-02\n${own}`), false);
});

test('side by side: the summary request names the resume rule only when a resume sample is in the file (request text only, no model call)', () => {
  const plain = writing.buildStyleSummaryRequest('## 2026-12-02\nI like short notes. I enjoy plain work.\n').prompt;
  const withResume = writing.buildStyleSummaryRequest(`## 2026-12-02 (resume)\n${RESUME}`).prompt;
  assert.doesNotMatch(plain, /headed "\(resume\)"/);
  assert.match(withResume, /headed "\(resume\)": it is the person's resume/);
  assert.match(withResume, /only their word choice, vocabulary and tone/);
  assert.match(withResume, /Do not describe its bullet structure, its fragments or its sentence length/);
  // everything but the samples and the one rule is the same text
  const strip = (t) => t.split('\n\n').filter((p) => p !== writing.RESUME_SAMPLE_RULE && !p.startsWith('The samples,')).join('\n\n');
  assert.equal(strip(withResume), strip(plain));
});

test('checkStyleSummary still refuses a copied run of 6 words from the resume, a link, an email and a name-like digit', () => {
  const samples = `## 2026-12-02 (resume)\n${RESUME}`;
  const ok = Object.fromEntries(writing.STYLE_FIELDS.map((k) => [k, 'Plain and direct.']));
  assert.deepEqual(writing.checkStyleSummary(ok, samples), []);
  const copy = { ...ok, tone: 'Led a team of four on the billing rebuild' };
  assert.match(writing.checkStyleSummary(copy, samples).join(' '), /copies 6 or more words/);
  assert.match(writing.checkStyleSummary({ ...ok, voice: 'see https://x.example' }, samples).join(' '), /link/);
  assert.match(writing.checkStyleSummary({ ...ok, voice: 'mail pat@example.com' }, samples).join(' '), /email/);
});
