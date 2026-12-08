// What changed in an update, for a person whose state is older than it. `J report` and `J work` in an attended turn show the notes
// they have not seen until the agent has said them and run `J notes seen`. Until then an auto mode submits
// nothing (apply.mjs, approval.mjs) and the person gets one notification. A new state starts with every note seen (store.mjs).
// When an update changes what a person should check, or what the skill does for them, add a note with the next id.
export const NOTES = [
  { id: 1, lines: [
    'Visa and work-permit questions are now answered for each job, from your note and the job\'s place. An application saved before this update can still hold one answer reused from another job: check its visa and work-permit answers before you approve or send it.',
    'Minimum pay is no longer a setting. If pay matters, put it in your note (for example "at least $150k"); I read it when I review each job.',
    'Referral messages are no longer emailed for you. Copy the message and send it, or ask me to send it.',
    'Fully auto now also accepts privacy notices and terms on forms, arbitration too.',
  ] },
  { id: 2, lines: [
    'Applications now go in sets of 10, best first, so the first one goes in early; the sets pace the work and never lower the total. Emails and intros now go only to people hiring for your kind of role.',
  ] },
];
export const LATEST_NOTE = NOTES[NOTES.length - 1].id;
export const NOTES_NEXT = 'With the person here: say this list first, as printed, then run J notes seen. In a wake: nothing to say or run; auto apply waits for the person.';
export const notesUnseen = (state) => NOTES.some((n) => n.id > (state.notesSeen || 0));

export function notesText(state) {
  const lines = NOTES.filter((n) => n.id > (state.notesSeen || 0)).flatMap((n) => n.lines);
  return lines.length ? ['What changed in this update:', ...lines.map((l) => `- ${l}`)].join('\n') : null;
}
