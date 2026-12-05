# Track and follow up

- **Application statuses:** `submitted`, `confirmed`, `interview`, `offer`, `rejected`, `withdrawn`, `closed` (record transitions via `J ops`).
- **Skip reasons** start with `work`, `level`, `place`, `pay`, `company`, `closed` or `not a job` (references/review.md).
- **Follow-up (`follow_up_due`, attended only):** 14 days after `submitted`, ask the person what happened via `J ask follow_up --json '{"company","title"}'` and record the outcome via `J outcome <key> --status reply|interview|rejected|offer|no_reply|withdrawn` (it records the outcome; interview, rejected, offer and withdrawn also set the status). Never contact an employer on the person's behalf.
- **Board (`J board`):** when the person asks to see their search, start `J board` with the Bash tool's `run_in_background` and give the `url` it prints, with its `next` note. The board shows what waits on them, their jobs, their applications and their settings. Their clicks there run `J` commands: a yes is bound to the sheet hash the page showed. Never open or click the board for the person. When it stops, start it again for a new link.
