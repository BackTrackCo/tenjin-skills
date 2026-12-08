// What changed in an update, for a person whose state is older than it: the next `J report` shows the notes they have not seen,
// once. A new state starts with every note seen (store.mjs loadState). When an update changes what a person should check, or what the
// skill does for them, add a note with the next id.
export const NOTES = [
  { id: 1, lines: [
    'Visa and work-permit questions are now answered for each job, from your note and the job\'s place. An application saved before this update can still hold one answer reused from another job: check its visa and work-permit answers before you approve or send it.',
    'Minimum pay is no longer a setting. If pay matters, put it in your note (for example "at least $150k"); I read it when I review each job.',
    'Referral messages are no longer emailed for you. Copy the message and send it, or ask me to send it.',
    'Fully auto now also accepts privacy notices and terms on forms, arbitration too.',
  ] },
];
export const LATEST_NOTE = NOTES[NOTES.length - 1].id;

export function notesText(state) {
  const lines = NOTES.filter((n) => n.id > (state.notesSeen || 0)).flatMap((n) => n.lines);
  return lines.length ? ['What changed in this update:', ...lines.map((l) => `- ${l}`)].join('\n') : null;
}
