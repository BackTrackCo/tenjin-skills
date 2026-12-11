// The measured traits of a person's own writing samples, in code with no model: how long their sentences run, how often they use
// contractions and "I". They are targets for the writer prompt, never a check that refuses a draft.
//
// Source: writing-profile.mjs of career-ops (https://github.com/career-ops-hq/career-ops), commit 04a49be0afdbb5a3225b394f99efaa0b780f7877,
// MIT licence, "Copyright (c) 2026 Santiago Fernández de Valderrama" (the full line is in NOTICE.md, next to SKILL.md).
//
// Copied byte for byte: MIN_SAMPLE_WORDS, WORD, CONTRACTION, round, sentencesOf, measure and rangeOf.
// Changed:
//   - toParagraphs lost its HTML branch and its call to stripMarkup (a sample is plain text or Markdown, and stripMarkup comes from a
//     much larger file). The rest of its steps are the same.
//   - The upstream file's command line, file reading, profile file, notes on a cover letter and their margins are not copied.
//   - rangesOf (new) puts the four ranges of buildProfile together; the upstream does it inside buildProfile.
//   - The doc comments of the copied code are kept as they are.

/** Fewer words than this across all samples is too little to call a habit. */
export const MIN_SAMPLE_WORDS = 300;

const WORD = /[\p{L}\p{N}]+(?:['\u2019][\p{L}]+)*/gu;
const CONTRACTION = /\b(?:[\p{L}]+n['\u2019]t|[\p{L}]+['\u2019](?:ll|re|ve|d|m)|(?:i|it|that|there|here|he|she|what|let|who|where)['\u2019]s)\b/giu;

function round(n, places = 1) {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

/** Plain text for measuring, from a sample. Paragraphs are kept. */
export function toParagraphs(text) {
  let body = String(text ?? '').replace(/\r\n?/g, '\n');
  body = body
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(?:^|\n)\s*(?:[-*]|\d+\.)\s+/g, '\n');
  return body
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/^(?:\.\s+)+/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function sentencesOf(paragraphs) {
  const out = [];
  for (const paragraph of paragraphs) {
    const pieces = paragraph.split(/(?<=[.!?]["'\u201D\u2019)]*)\s+(?=[\p{Lu}"'\u201C(\d])/u).map((s) => s.trim()).filter(Boolean);
    // A greeting or a signature line is not a sentence of the writer's.
    if (pieces.length === 1 && !/[.!?]["'\u201D)]*$/.test(pieces[0]) && (pieces[0].match(WORD) ?? []).length < 5) continue;
    out.push(...pieces);
  }
  return out;
}

/**
 * Plain counts for one text.
 *
 * @param {string} text
 * @returns {{words:number, sentences:number, meanSentenceWords:number, longestSentenceWords:number, contractionsPer100:number, firstPersonPer100:number}}
 */
export function measure(text) {
  const paragraphs = toParagraphs(text);
  const sentences = sentencesOf(paragraphs);
  const lengths = sentences.map((s) => (s.match(WORD) ?? []).length);
  const words = lengths.reduce((a, b) => a + b, 0);
  const all = paragraphs.join(' ');
  const contractions = (all.match(CONTRACTION) ?? []).length;
  const firstPerson = (all.match(/\bI(?:['\u2019](?:ll|m|ve|d))?\b/g) ?? []).length;
  const per100 = (n) => (words ? round((n / words) * 100) : 0);
  return {
    words,
    sentences: sentences.length,
    meanSentenceWords: sentences.length ? round(words / sentences.length) : 0,
    longestSentenceWords: lengths.length ? Math.max(...lengths) : 0,
    contractionsPer100: per100(contractions),
    firstPersonPer100: per100(firstPerson),
  };
}

function rangeOf(files, key) {
  const values = files.map((f) => f[key]);
  return { min: Math.min(...values), max: Math.max(...values) };
}

// The samples file holds each sample under a date line, "## <date>": each such part is one sample.
export const splitSamples = (text) => String(text || '').split(/^## \d{4}-\d{2}-\d{2}[^\n]*\n/m).map((s) => s.trim()).filter(Boolean);
// A sample that came from the person's resume has "(resume)" in its heading. A resume is bullets and fragments, so it never sets the
// measured traits (sentence length, contractions, "I"): code measures only the other samples.
export const RESUME_HEAD = /^## \d{4}-\d{2}-\d{2} \(resume\)[ \t]*$/m;
export const hasResumeSample = (text) => RESUME_HEAD.test(String(text || ''));
export const ownSamples = (text) => String(text || '').split(/^(?=## \d{4}-\d{2}-\d{2}[^\n]*$)/m).filter((part) => part.trim() && !RESUME_HEAD.test(part.split('\n')[0])).join('');

// The traits of a set of samples: each sample measured, then the lowest and highest of the four rates. Below MIN_SAMPLE_WORDS there is no
// range ("too little to call a habit").
export function traitsOf(samplesText) {
  const files = splitSamples(ownSamples(samplesText)).map((text) => measure(text)).filter((f) => f.words > 0);
  const totalWords = files.reduce((sum, f) => sum + f.words, 0);
  const out = { samples: files.length, words: totalWords, enough: totalWords >= MIN_SAMPLE_WORDS };
  if (out.enough) {
    out.ranges = {
      meanSentenceWords: rangeOf(files, 'meanSentenceWords'),
      longestSentenceWords: rangeOf(files, 'longestSentenceWords'),
      contractionsPer100: rangeOf(files, 'contractionsPer100'),
      firstPersonPer100: rangeOf(files, 'firstPersonPer100'),
    };
  }
  return out;
}

// The one line of traits that goes in the writer prompt; null when there is too little to measure.
export function traitsLine(t) {
  if (!t || !t.enough) return null;
  const r = t.ranges;
  const span = (x, unit) => (x.min === x.max ? `${x.min}${unit}` : `${x.min} to ${x.max}${unit}`);
  return `From ${t.samples} sample${t.samples === 1 ? '' : 's'}, ${t.words} words: sentences of ${span(r.meanSentenceWords, '')} words on average, the longest ${span(r.longestSentenceWords, '')} words. ${span(r.contractionsPer100, '')} contractions and ${span(r.firstPersonPer100, '')} uses of "I" per 100 words.`;
}
