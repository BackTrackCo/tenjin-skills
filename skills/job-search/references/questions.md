# Asking the questions

In an attended turn, every choice question goes through Claude Code's AskUserQuestion tool using the exact payload code prints (never a prose list): most come from `J ask <kind>`, the LinkedIn install question from `J resume set --url`. Two you build yourself, in the same shape: the bring-your-setup offer (references/setup.md) and rule questions (below). Never ask in an unattended turn: hold, notify, and ask when the person returns.

## Shape and grouping

- Short option labels with one-line descriptions; default first labelled `"(Recommended)"` or `"(from your resume)"`. No question or option text names the tool's own free-text option; code refuses one that does.
- Group questions for one moment into one call: 1 to 4 questions, 2 to 4 options each.
- **Start flow:** ask for the resume in a plain message (`J start status` `next`). For `ask: "linkedin_install"`, use the printed `question` and follow references/setup.md. Then one `J ask plan` call (`--part` asks one part), then the `/rc` reminder if printed. Auto modes follow with `J ask auto`.
- **Later, each at its moment:** the referral list comes once, right after the first report (Referrals below). The freelance question comes once, at the first freelance or contract post: the `post_review` item carries `askFreelance` (`J ask freelance`, then `J freelance set off|also|only`).
- **Other choice calls:** `J ask approve` / `J ask approve-pick` (groups of 12), `J ask resume`, `J ask money`, `J ask optional-writing`, `J ask yes`, `J ask contacts`, `J ask follow_up`, `J ask email` (over 16 drafts: groups of 16 via `--group <n>`), and `J ask acknowledge` (legal terms with text and link).

## When to use plain text vs choices

- **Typed answers:** use a plain question with your guess in its text (`J ask place`, `J ask role`, phone, pay, address, name, and optional follow-up detail `J ask follow_up_detail`).
- **Form facts:** `J ask facts` merges the missing facts of every prepared job; never write your own list. Make its `calls` in order with the question tool, then send its `plain` part as one message. Record with `J facts answer <id> <value>` or `J facts skip <id>`. Facts and approvals never share a call.
- **Rules from choices:** ask rules as choice calls and record via `J rules add --from-choice "<option label>" --effect <e> --value <v>` (typed custom text uses `--words`).
- **Voluntary demographic fields (EEO):** one plain question, never a choice: `J eeo question --key <job>`. If it prints `saved: true`, first match the saved words to this form's options with `J eeo answer <key> <field label> <option>`, and ask in plain text only for a field they do not answer (`J eeo add`). Otherwise ask it and follow each `next`. Skip an optional field with `J eeo skip <key> <field label>`. A woken turn holds the job as `eeo_missing`.

## Tenjin hints and asks

- Say a `hint` line once, as printed; never quote prices yourself.
- The money choice, every later Tenjin ask and the install on a yes follow references/setup.md, "Money" (`install.steps`): ask each with the question tool exactly as printed, and name no seller or model. A woken turn never asks: the report carries one line.

## Referrals

- **The list (plain message):** in every apply mode, the first `J report` while the list is unanswered prints it once, after the report: ask it as its own plain message. It blocks nothing outside an auto mode. Auto modes hold every unattended submit until it is answered (`referral_list_unanswered`): ask it when the `referral_list` item appears in an attended turn that has not asked it yet; a woken turn holds. The board shows it on Today until it is answered. Never read or open LinkedIn for it. Record via `J referral list set --words "<their words>" --json '[{"company":"Acme","referrer":"Jo"}]'`: you read the companies and any referrer names from their words (`[]` for none), since "Acme, Inc." is one company. Read it back in one line. Update anytime with `J referral add|remove|list`.
- **Holds & follow-up:** auto modes hold listed companies (`referral_pending`; a near name such as "Meta Platforms" for a listed "Meta" holds too, while a referrer's name is filled only on an exact name); attended approvals show the pending referral; fill-only/open-only show the note without holding. When the person says they asked the referrer, run `J referral asked <company>`: it starts the follow-up clock. The board shows the message on Today and on each held job (Copy message runs `J referral asked`), and the follow-up on Today when it is due. After 7 days from then (with no ask on record, from the first planned job there; a `referral_delay_days` rule changes the days), `J ask referral` asks `"Is your referral at <company> in?"` -> `J referral in|notyet|without <company>`.
- **Forms & outreach:** a field mapped to `referral` takes the referrer's name the person gave; a choice the writer picked is asked again once a referral appears or goes. Employee referral links are applied by the person (`J submitted <key> --referral-link`). The message to the referrer is built in code, with no model: `J referral message <company>` prints it (the role title and the link of the best planned job there, at most 300 characters). Show it as printed. Only when the person asks for other words, `J referral draft <company>` -> `J referral draft-save <company> --text <file>`; the saved draft replaces the built message. The person sends it themselves, in any channel (LinkedIn, a text, Slack, email); the skill never sends it.
- **"Also worked at" hints (`J contacts warm`):** past employers with titles and dates from the resume or LinkedIn read (50 or fewer people: anyone who also worked there; bigger: overlapping dates, with both titles, so judge from them whether they likely worked together before mentioning it). Hints only, never contacted or treated as referrals unless the person says so.
