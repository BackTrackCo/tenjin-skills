# Prepare

Every planned job (`exact` or `confirmed` employer posting, above any score floor, within `period_max`) is prepared automatically in every apply mode. A Greenhouse job whose fields are all its standard ones (name, email, phone, resume) goes straight to `apply_ready` in `J work`. `J work` emits `prepare_due` when a job needs a Pass 1 browser form read (every system other than Greenhouse), field mapping or new writing.

## Steps

1. **Collect form questions:**
   - **Greenhouse:** save the public board API `questions=true` JSON response to a file.
   - **Lever, Ashby and other employer systems:** Pass 1 of the browser subagent reads the live form (`references/apply.md`) and returns `[{"label","required","type","maxLength","options"}]`.
   - Record real option labels word for word (never summarized ranges like `"1..12"`, which `sheet build` and `sheet check --live` refuse). Multi-control dates use `"type":"date"` and `"parts":[{"name":"Month","options":[...]},{"name":"Year","options":[...]}]`.
2. **Build the sheet:** run `J sheet build <key> --questions <file>`. Code fills a field only from the writer's mapping (step 3) or an exact earlier answer, tags it (`fact`, `upload`, `answer`, `record`, `ack`, `new_writing`; untagged required fields fail `sheet check`), lists unanswered required fields, and stops on forbidden, legal and demographic labels.
3. **Map and draft (one Opus call per round):** run `J write-prompt --round` (every sheet with unmapped fields or new writing, plus the round's lead and contact intros), make one Agent `model: "opus"` call with the returned `model` and `prompt`, save the reply, and run `J write-result --round --result <file>`. The writer says what fills each unmapped field (a profile fact key, `resume`, `referral`, `heard_about`, `sensitive` or `none`), because only a model can tell a referrer's email from the person's own; code checks each answer and fills only the exact stored value. A field still unmapped after that is asked of the person. Code validates drafts, rebuilds and checks sheets, and advances passing jobs (failed or empty answers stop the job). Single-job fallback, writing only: `J write-prompt <key> --questions <file>` / `J write-result <key> ...`. Always prepare before opening forms for filling.
4. **Resolve unknown required fields:** ask the person once and save via `J answer add --label L --value V --key <job>` (stored in `answers.json`). Code reuses an earlier answer only on exact normalized question match, matching field type, valid option and length fit; anything else is new writing, and near matches go to the person.
5. **Final check:** rebuild if needed, then run `J sheet check <key>`. Passing jobs move to `apply_ready`; failing jobs park with a reason and wait for the person.
