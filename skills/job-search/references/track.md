# Track and follow up

- **Application statuses:** `submitted`, `confirmed`, `interview`, `offer`, `rejected`, `withdrawn`, `closed` (record transitions via `J ops`).
- **Skip reasons** start with `work`, `level`, `place`, `pay`, `company`, `closed` or `not a job` (references/review.md).
- **Follow-up (`follow_up_due`, attended only):** 14 days after `submitted`, ask the person what happened via `J ask follow_up --json '{"company","title"}'` and record the outcome via `J outcome <key> --status reply|interview|rejected|offer|no_reply` (or `J ops` signal: `reply`, `interview`, `rejection`, `offer`). Never contact an employer on the person's behalf.
- **Board (`J board`):** when the person asks to see their search, start `J board` with the Bash tool's `run_in_background` and give the `url` it prints. In the Claude desktop app, tell them to open it in the side pane. The board shows what waits on them, their jobs, their applications and their settings. Their clicks there run `J` commands: a yes is bound to the sheet hash the page showed. Never open or click the board for the person. It stops after 30 minutes with no request; start it again for a new link.
