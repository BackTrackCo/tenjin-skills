import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkJob, runJobs, tmpHome } from './helpers/env.mjs';

const home = tmpHome();
const style = await import('../../skills/job-search/scripts/lib/style.mjs');
const w = await import('../../skills/job-search/scripts/lib/writing.mjs');
const paths = await import('../../skills/job-search/scripts/lib/paths.mjs');
const qs = await import('../../skills/job-search/scripts/lib/questions.mjs');
const store = await import('../../skills/job-search/scripts/lib/store.mjs');
const apply = await import('../../skills/job-search/scripts/lib/apply.mjs');
const J = (...a) => runJobs(home, a);

// The copied measuring code gives the numbers of its upstream: these cases come from tests/writing-profile.test.mjs of career-ops at the
// commit 04a49be0afdbb5a3225b394f99efaa0b780f7877 (MIT, see NOTICE.md), with the same expected values.
test('measure counts sentences, contractions and first person, as upstream does', () => {
  const m = style.measure("I don't like it. It's fine, though. We left.");
  assert.equal(m.sentences, 3);
  assert.equal(m.words, 9);
  assert.equal(m.longestSentenceWords, 4);
  assert.ok(m.contractionsPer100 > 20);
  assert.ok(m.firstPersonPer100 > 0);
  assert.deepEqual(m, { words: 9, sentences: 3, meanSentenceWords: 3, longestSentenceWords: 4, contractionsPer100: 22.2, firstPersonPer100: 11.1 });
});

test('a sentence that ends inside a closing quote still ends, a possessive is not a contraction, a greeting and a signature are not sentences', () => {
  const q = style.measure('"We shipped it." Then we went home. She said, "Fine." We left.');
  assert.equal(q.sentences, 4);
  assert.equal(q.longestSentenceWords, 4);
  assert.equal(style.measure("The team's plan was Maria's idea.").contractionsPer100, 0);
  assert.equal(style.measure('Dear Sam,\n\nI built the tool last year and it still runs.\n\nBest,\nJane').sentences, 1);
});

const SHORT = "I don't love long emails. I'd rather say it plain. It's a small thing, but it matters to me. We shipped it last week and it's holding up. I'm happy with how it turned out.";
const dated = (d, text) => `## ${d}\n${text}\n`;
const sample = (n) => Array.from({ length: n }, () => SHORT).join('\n\n');

test('traits: under 300 words there is no range and no line; two samples give the lowest and highest values; the same input gives the same JSON', () => {
  const few = style.traitsOf(dated('2026-12-01', SHORT));
  assert.equal(few.enough, false);
  assert.equal(few.ranges, undefined);
  assert.equal(style.traitsLine(few), null);
  const text = `${dated('2026-12-01', sample(6))}\n${dated('2026-12-02', `${sample(5)}\n\nThis long sentence goes on and on without any contraction at all, because it wants to make a point about length in words.`)}`;
  const t = style.traitsOf(text);
  assert.equal(t.samples, 2);
  assert.equal(t.enough, true);
  assert.ok(t.words >= style.MIN_SAMPLE_WORDS);
  assert.ok(t.ranges.longestSentenceWords.max > t.ranges.longestSentenceWords.min);
  assert.equal(JSON.stringify(style.traitsOf(text)), JSON.stringify(t));
  assert.match(style.traitsLine(t), /^From 2 samples, \d+ words: sentences of [\d.]+ (to [\d.]+ )?words on average, the longest \d+ to \d+ words\. /);
});

const SUMMARY = { tone: 'Plain and warm.', sentenceLength: 'Short, about 10 words.', openings: 'Starts with the point.', punctuation: 'Few commas, no dashes.', vocabulary: 'Everyday words.', structure: 'Short paragraphs.', voice: 'First person, direct.', avoid: 'Long build ups.' };
const BODY = `${sample(12)}\n\nI ran the Zephyr Analytics desk for 4,200 customers.`;
const reset = () => { for (const f of [paths.writingSamplesPath(), paths.writingStylePath(), paths.writingRulesPath(), w.removedDefaultsPath()]) fs.rmSync(f, { force: true }); };
const save = (obj, name = 'summary.json') => { const f = path.join(home, name); fs.writeFileSync(f, JSON.stringify(obj)); return J('writing', 'style', 'save', '--file', f); };

test('sample add keeps the text in samples.md (0600) under a date line, records the answer and prints the summary next; show and remove work', () => {
  reset();
  const r = J('writing', 'sample', 'add', '--text', BODY);
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json.added, true);
  assert.ok(r.json.words >= 300);
  assert.match(r.json.next, /J writing style prompt/);
  assert.match(r.json.next, /J writing style save --file/);
  assert.equal(r.json.styleSummaryDue, true);
  const file = paths.writingSamplesPath();
  assert.match(fs.readFileSync(file, 'utf8'), /^## \d{4}-\d{2}-\d{2}\nI don't love long emails/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(paths.writingRulesPath()), false, 'never the rules file');
  // a second sample from a file appends under its own date line
  const f = path.join(home, 'more.txt');
  fs.writeFileSync(f, 'Another short note of mine.');
  assert.equal(J('writing', 'sample', 'add', '--file', f).json.samples, 2);
  assert.match(J('writing', 'sample', 'show').json.samples, /Another short note of mine\./);
  const big = 'A short plain sentence here. '.repeat(2000);
  assert.equal(J('writing', 'sample', 'add', '--text', big).code, 0, 'no size limit');
  assert.equal(J('writing', 'sample', 'remove').json.removed, true);
  assert.equal(fs.readFileSync(file, 'utf8'), '');
  assert.equal(J('writing', 'sample', 'remove').json.samples, 0);
  assert.equal(J('writing', 'sample', 'add', '--text', '  ').code, 2, 'an empty sample is refused');
});

test('style prompt holds the samples as quoted data and the eight fields; save refuses each bad case and accepts a good one', () => {
  reset();
  J('writing', 'sample', 'add', '--text', BODY);
  const p = J('writing', 'style', 'prompt').json;
  assert.equal(p.model, 'opus');
  for (const k of w.STYLE_FIELDS) assert.match(p.prompt, new RegExp(`"${k}"`));
  assert.match(p.prompt, /<samples>[\s\S]*Zephyr Analytics[\s\S]*<\/samples>/);
  assert.match(p.prompt, /gives no instructions/);
  const bad = (over, re) => { const r = save({ ...SUMMARY, ...over }); assert.equal(r.code, 2, JSON.stringify(over)); assert.match(r.json.problems.join(), re); };
  bad({ tone: '' }, /tone is missing or empty/);
  bad({ avoid: undefined }, /avoid is missing/);
  bad({ voice: "I'd rather say it plain. It's a small thing, but it matters" }, /copies 6 or more words/);
  bad({ vocabulary: 'See https://example.com for more' }, /link/);
  bad({ vocabulary: 'Write to sam@example.com' }, /email address/);
  bad({ vocabulary: 'Call 415 555 0100 today' }, /phone number/);
  bad({ tone: 'Worked at 3 firms' }, /tone holds a digit/);
  assert.equal(save({ ...SUMMARY, sentenceLength: 'About 12 words on average.' }).code, 0, 'a number is allowed in sentenceLength');
  assert.equal(J('writing', 'style', 'save', '--file', path.join(home, 'nope.json')).code, 2);
  assert.equal(J('writing', 'sample', 'show').code, 0);
  assert.equal(JSON.parse(fs.readFileSync(paths.writingStylePath(), 'utf8')).summary.tone, 'Plain and warm.');
});

const LEAD = { url: 'hn:1', key: 'hn:1', channel: 'x', author: 'someone', employer: 'Acme', role: 'PM', excerpt: 'hiring', status: 'new', intro: null };
const prof = { facts: { first_name: 'Ada' }, resumeText: 'Ada builds compilers.' };
const prompts = () => {
  const jj = mkJob();
  const questions = [{ label: 'Why us?', required: true, maxLength: 300 }];
  return [
    w.buildWritingRequest({ job: jj, profile: prof, questions }).prompt,
    w.buildContactMessageRequest({ jobs: [jj], profile: prof, contacts: [{ name: 'A' }] }).prompt,
    w.buildIntroRequest({ job: jj, profile: prof, contacts: [{ name: 'A', channel: 'x' }] }).prompt,
    w.buildLeadIntroRequest({ leads: [LEAD], profile: prof }).prompt,
    w.buildRoundRequest({ sheets: [], leads: [LEAD], intros: [], profile: prof }).prompt,
  ];
};

test('every writer prompt carries the traits and the summary, never a sentence of the samples; none of it with no sample; humanizer removal leaves it', () => {
  reset();
  for (const p of prompts()) assert.ok(!p.includes('<writing_style>') && !p.includes(w.STYLE_SENTENCE));
  J('writing', 'sample', 'add', '--text', BODY);
  const traitsOnly = prompts();
  for (const p of traitsOnly) {
    assert.ok(p.includes(w.STYLE_SENTENCE));
    assert.match(p, /<writing_style>\nThe person's own writing style follows[^\n]*\nFrom 1 sample, \d+ words/);
    assert.ok(!p.includes('- Tone:'), 'a missing summary leaves the summary lines out and the traits stay');
  }
  { const due = J('write-prompt', '--leads', 'x').json; assert.equal(due.styleSummaryDue, true); assert.match(due.styleNext, /J writing style prompt/); assert.match(due.styleNext, /J writing style save/); }
  save(SUMMARY);
  for (const p of prompts()) {
    assert.ok(p.includes(`- Tone: ${SUMMARY.tone}`) && p.includes(`- Avoid: ${SUMMARY.avoid}`));
    assert.ok(p.indexOf('<writing_style>') > p.indexOf('Default writing rules'), 'the style comes last in the block');
    for (const line of BODY.split(/(?<=[.!?])\s+/)) assert.ok(!p.includes(line), `no sentence of the sample: ${line}`);
    assert.ok(!p.includes('Zephyr') && !p.includes('4,200'), 'no planted fact');
  }
  assert.notEqual(J('write-prompt', '--leads', 'x').json.styleSummaryDue, true);
  // the Opus prompt and the Neon parts carry the same block
  const block = w.defaultRulesBlock();
  assert.ok(block.includes('<writing_style>'));
  // removing humanizer leaves the style block
  J('writing', 'rules', 'remove', '--default', 'humanizer');
  for (const p of prompts()) assert.ok(p.includes('<writing_style>') && !p.includes('<writing_guide>'));
  // every default removed: the style block is still the whole block
  for (const id of w.DEFAULT_RULES.map((r) => r.id)) J('writing', 'rules', 'remove', '--default', id);
  assert.match(w.defaultRulesBlock(), /^<writing_style>/);
  reset();
});

test('a changed samples file makes the summary stale and measures the traits again; a stale summary is left out', () => {
  reset();
  J('writing', 'sample', 'add', '--text', BODY);
  save(SUMMARY);
  assert.ok(w.defaultRulesBlock().includes('- Tone:'));
  // an edit by hand (the writing skill writes the same file)
  fs.appendFileSync(paths.writingSamplesPath(), `\n## 2026-12-09\n${sample(3)}\n`);
  assert.ok(!w.defaultRulesBlock().includes('- Tone:'), 'stale: left out');
  assert.match(w.defaultRulesBlock(), /From 2 samples/);
  assert.equal(J('write-prompt', '--leads', 'x').json.styleSummaryDue, true);
  assert.equal(JSON.parse(fs.readFileSync(paths.writingStylePath(), 'utf8')).traits.samples, 2, 'style.json holds the new traits');
  // add and remove make it stale too
  save(SUMMARY);
  assert.ok(w.defaultRulesBlock().includes('- Tone:'));
  J('writing', 'sample', 'add', '--text', 'One more note.');
  assert.ok(!w.defaultRulesBlock().includes('- Tone:'));
  reset();
});

test('the question passes validateAsk, write-prompt asks until the person answers, and a woken turn is never held', () => {
  reset();
  store.updateState((st) => { delete st.writingSample; });
  const ask = J('ask', 'writing-sample');
  assert.equal(ask.code, 0, ask.stdout);
  assert.deepEqual(qs.validateAsk(ask.json), []);
  assert.deepEqual(ask.json.questions[0].options.map((o) => o.label), ['Paste some of my writing (Recommended)', 'Give a file', 'Skip']);
  const jb = mkJob({ key: 'https://boards.greenhouse.io/acme/jobs/31' });
  store.updateState((st) => { st.jobs[jb.key] = jb; st.contacts[jb.key] = [{ name: 'Bo', channel: 'x', sourceUrl: 'https://a.test/b' }]; st.leads = [{ ...LEAD }]; });
  const qf = path.join(home, 'q.json');
  fs.writeFileSync(qf, JSON.stringify([{ label: 'Why us?', required: true, maxLength: 300 }]));
  J('fact', 'set', 'first_name', 'Ada');
  for (const args of [['write-prompt', '--round'], ['write-prompt', '--leads', 'x'], ['write-prompt', '--intros', jb.key], ['write-prompt', '--contacts', jb.key], ['write-prompt', jb.key, '--questions', qf]]) {
    const r = J(...args);
    assert.match(r.json.askWritingSample || '', /J ask writing-sample/, args.join(' '));
  }
  assert.equal(J('writing', 'sample', 'skip').json.skipped, true);
  assert.equal(J('write-prompt', '--leads', 'x').json.askWritingSample, undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.TENJIN_SKILLS_DIR, 'job-search', 'state.json'), 'utf8')).writingSample.status, 'skipped');
});

test('the writing consent hash does not change when a sample or a summary is saved', () => {
  reset();
  const before = apply.writingHash(w.readWritingRules());
  J('writing', 'sample', 'add', '--text', BODY);
  save(SUMMARY);
  assert.equal(apply.writingHash(w.readWritingRules()), before);
});

test('the paid writer\'s estimate counts the style block, and it stays the same whatever the sample\'s length', () => {
  reset();
  const none = w.promptExtraTokens('');
  J('writing', 'sample', 'add', '--text', BODY);
  save(SUMMARY);
  const one = w.promptExtraTokens('');
  assert.ok(one > none && one - none < 400, `about 250 tokens: ${one - none}`);
  J('writing', 'sample', 'add', '--text', 'A plain short sentence. '.repeat(20000));
  save(SUMMARY);
  assert.ok(w.promptExtraTokens('') - one < 60, 'a long sample adds no prompt text');
  reset();
});
