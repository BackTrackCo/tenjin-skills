// What changed in an update, for a person whose state is older than it. A running watcher stops when the code changes (this file
// too), and `J watch` does not start again until the agent has said the notes and run `J notes seen`; `J report` and `J work` in the
// person's turn show them too. A new state starts with every note seen (store.mjs). When an update changes what a person should
// check, or what the skill does for them, add a note with the next id.
export const NOTES = [
  { id: 1, lines: [
    'I now answer visa and work-permit questions for each job using your note and the job’s location. Older saved applications may have reused answers. Ask me to check and fix them with you.',
    'Minimum pay is no longer a setting. Tell me your minimum pay and I’ll add it to your note, which I read when I review each job.',
    'Fully auto apply now agrees to privacy notices and terms, including arbitration, without asking first.',
  ] },
  { id: 2, lines: [
    'I now apply in sets of 10, best first, so the first goes in early. The sets only pace the work; the total stays the same.',
    'I now email and ask for intros only with people hiring for your kind of role.',
  ] },
];
export const LATEST_NOTE = NOTES[NOTES.length - 1].id;
export const NOTES_NEXT = 'Say this list in the chat first, as printed, then run J notes seen.';
export const notesUnseen = (state) => NOTES.some((n) => n.id > (state.notesSeen || 0));

export function notesText(state) {
  const lines = NOTES.filter((n) => n.id > (state.notesSeen || 0)).flatMap((n) => n.lines);
  return lines.length ? ['What changed in this update:', ...lines.map((l) => `- ${l}`)].join('\n') : null;
}
