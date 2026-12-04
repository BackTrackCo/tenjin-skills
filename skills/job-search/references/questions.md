# Asking the questions

In an attended turn, every choice question goes through Claude Code's AskUserQuestion tool using the exact payload code prints (never a prose list). Most come from `J ask <kind>`; the LinkedIn install question comes from `J resume set --url`. Never ask in an unattended turn: hold, notify, and ask when the person returns (`J ask` refuses in an unattended batch).

## Shape and grouping

- Short option labels with one-line descriptions; default first labelled `"(Recommended)"` or `"(from your resume)"`. No question or option text names the tool's own free-text option; code refuses one that does.
- Group questions for one moment into one call: 1 to 4 questions, 2 to 4 options each.
- **Start flow:** ask for the resume in a plain message (`J start status` `next`). For `ask: "linkedin_install"`, use the printed `question` and follow references/setup.md. Then one `J ask plan` call (the plan with its note and each option's month; `--part` asks one part), then the `/rc` reminder if printed. The referral message is not part of the start: it comes with the first attended approval. Auto modes follow with `J ask auto`.
- **Other choice calls:** `J ask approve` / `J ask approve-pick` (groups of 12), `J ask resume`, `J ask money`, `J ask optional-writing`, `J ask yes`, `J ask contacts`, `J ask follow_up`, `J ask email` (over 16 drafts: groups of 16 via `--group <n>`), and `J ask acknowledge` (legal terms with text and link).

## When to use plain text vs choices

- **Typed answers:** use a plain question with your guess in its text (`J ask place`, `J ask role`, phone, pay, address, name, and optional follow-up detail `J ask follow_up_detail`).
- **Form facts (`J ask facts`, never write your own list):**
  - Code merges identical missing facts across all prepared jobs (already-known profile/resume/saved answers fill automatically).
  - Fixed-option fields become choice calls (`calls`, max 4 questions per call, sent in order): 2 to 4 options shown verbatim (plus skip for 2-3 options); > 4 options show the first 3 plus any decline option (else the 4th), never naming "Other". Differing option lists across jobs split into separate questions.
  - Dates, names and free text come in one plain message (`plain`). Each question names its jobs.
  - Record with `J facts answer <id> <value>` or `J facts skip <id>`. Facts and approvals never share a call. Woken turns hold and push a count.
- **Rules from choices:** ask rules as choice calls and record via `J rules add --from-choice "<option label>" --effect <e> --value <v>` (typed custom text uses `--words`).
- **Voluntary demographic fields (EEO):** never a choice (`J ask eeo` is refused). Ask one plain question via `J eeo question --key <job>`, save text with `J eeo set`, match to future forms via `J eeo answer`, ask missing fields plainly (`J eeo add`), and skip optional fields with `J eeo skip <key> <field>` (required fields cannot be skipped).

## Tenjin hints and asks: say what `J work` prints

- Code computes `hint` on work items and reports at four moments (search round while Tenjin is missing/outdated/unfunded, a job with no free employer posting, a job with no free contact, a LinkedIn resume link). Say the hint line once, as printed; never quote prices yourself.
- The feature choice at setup is `J ask money` (references/setup.md, "Money"). After it, ask about Tenjin only when code says so: a work item or command that prints `{ask: "money", kind: "free_path", question}` is asked with the question tool exactly as printed, then `J tenjin ask-done yes|no|never`. A woken turn never asks: the report carries one line.
- On a yes to a free-path ask, follow the install steps in references/setup.md ("On a yes"). Name no seller or model. In unattended runs, mention only in the report.

## Referrals

- **Referral question (plain message):** `J ask approval` prints it as `referral` at the first attended approval, once (in an auto mode the `referral_list` item asks it before the first unattended submit; never reads or opens LinkedIn). The freelance question comes at the first freelance post: the `post_review` item carries `askFreelance`. Record via `J referral list set --words "<their words>" --json '[{"company","referrer"}]'`: you read the companies and any referrer names from their words (`[]` for none), since "Acme, Inc." is one company. Read it back in one line. Update anytime with `J referral add|remove|list`.
- **Holds & timing:** auto modes hold until answered (`referral_list_unanswered`) and hold listed companies (`referral_pending`, also "Meta Platforms" for a listed "Meta": a hold fails closed, while a referrer's name is filled only on an exact name); attended approvals show the pending referral with "Wait for the referral"; fill-only/open-only show the note without holding. After 7 days (overridable via `referral_delay_days`), `J ask referral` asks `"Is your referral at <company> in?"` -> `J referral in|notyet|without <company>`.
- **Forms & outreach:** a field mapped to `referral` takes the referrer's name the person gave; a choice the writer picked is asked again once a referral appears or goes. Employee referral links are applied by the person (`J submitted <key> --referral-link`). Draft a referrer ask with `J referral draft <company>` -> `J referral draft-save <company> --text <file>`. Sending by email (`J referral email <company> <address>`) accepts only an address typed by the person in this session and always requires its own `J email approve` (never unattended or looked-up).
- **"Also worked at" hints (`J contacts warm`):** past employers with titles and dates from the resume or LinkedIn read (50 or fewer people: anyone who also worked there; bigger: overlapping dates, with both titles, so judge from them whether they likely worked together before mentioning it). Hints only, never contacted or treated as referrals unless the person says so.
