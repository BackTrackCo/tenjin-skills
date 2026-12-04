# Prepare

Every planned job (`exact` or `confirmed` employer posting, above any score floor, within `period_max`) is prepared automatically in every apply mode. A Greenhouse job with only its standard fields (name, email, phone, resume) goes straight to `apply_ready`. `J work` emits `prepare_due` for a Pass 1 browser form read (systems other than Greenhouse), field mapping or new writing.

## Steps

1. **Collect form questions:**
   - **Greenhouse:** code reads the board API's questions.
   - **Lever, Ashby and other employer systems:** Pass 1 of the browser subagent reads the live form (`references/apply.md`) and returns `[{"label","required","type","maxLength","options"}]`.
   - Record real option labels word for word (never summarized ranges like `"1..12"`, which `sheet build` and `sheet check --live` refuse). Multi-control dates use `"type":"date"` and `"parts":[{"name":"Month","options":[...]},{"name":"Year","options":[...]}]`.
2. **Build the sheet:** `J sheet build <key> --questions <file>`. Code fills a field only from the writer's map or an exact earlier answer, and stops on forbidden, legal and demographic labels.
3. **Map and draft (one writer call per round):** `J write-prompt --round` covers every sheet with unmapped fields or new writing plus the round's intros, and prints `writer`. With `writer: "opus"`, make one Agent `model: "opus"` call with its `model` and `prompt`, then `J write-result --round --result <file>`. With `writer: "neon"` (better writing is on and Tenjin is ready), follow "The paid writer" below. The writer maps each new field to a fact key, `resume`, `referral`, `heard_about`, `sensitive` or `none`, since only a model can tell a referrer's email from the person's own; code fills only exact stored values, asks about anything unmapped, checks drafts and advances passing jobs (a failed answer stops the job). Writing-only fallback: `J write-prompt <key> --questions <file>` / `J write-result <key> ...`.
4. **Resolve unknown required fields:** ask the person once and save via `J answer add --label L --value V --key <job>` (stored in `answers.json`). Code reuses an earlier answer only on exact normalized question match, matching field type, valid option and length fit; anything else is new writing, and near matches go to the person.
5. **Final check:** rebuild if needed, then run `J sheet check <key>`. Passing jobs move to `apply_ready`; failing jobs park with a reason and wait for the person.

## The paid writer (`writer: "neon"`)

- **The call:** for each entry of `parts` (a round splits into parts only when it is large; a normal round is one part), call the Tenjin `subagent` tool with `{neon: {prompt, description}}` and no other field. Send all parts in one message. The prompt and the JSON result are the Opus call's, so only the writer changes.
- **A completed part:** write its `result` to a file and run `J write-result --round --result <file> --writer neon --spent <actualAtomic>` (`spend.actualAtomic` of the answer). A result that does not parse comes back as `fallback: parse`: send that part to Opus.
- **Any other answer** (`refused`, a `needs_approval` quote, a stopped or cancelled worker, a failed payment, a result that does not parse): do not wait, ask nobody to approve a quote and send no follow-up. Make one Agent `model: "opus"` call with that part's `prompt` in the same turn, then `J write-result --round --result <file> --writer opus --fallback <refused|needs_approval|stopped|payment|parse> [--spent <actualAtomic>]`. Money spent on a stopped job goes in `--spent`. The next report says in one line that Opus wrote the round and why.
- **Writing off, or Tenjin not ready:** `J write-prompt --round` prints `writer: "opus"` (and `fallback: "not_ready"` when writing is on but Tenjin is not ready: pass it to `J write-result`).
