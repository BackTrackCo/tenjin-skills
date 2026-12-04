# Contacts (on request, Haiku subagent)

First time requested, ask how many jobs via `J ask contacts` ("5 jobs (Recommended)", "10 jobs", "Every job that passed review", or Other; no answer defaults to 5). Save as `contact_count` via `J contacts count <n|all> --words "<their words>"`; later requests reuse it. Never ask in an unattended turn.

The weekly hiring managers (5 best jobs, from the money choice or `J contacts on`) stop with `J contacts count 0` ("stop finding hiring managers"): no more weekly picks, and the automatic ones not started leave the queue. The count and the budget stay as they are, and a later `J contacts request` still works.

## Finding contacts

1. **Code first:** a hiring post's author (X handle or email in post text) is already a contact. With Tenjin, `J contacts route` runs company lookup and people search in code (no subagent), for the titles that the review gave for that job's own team (`contactTitles`), filtered by the job's city. A job ranked with no titles is not searched (`notSearched` names it): run `J review show <key>`, then `J ops` with a `rank` op for it (same mark and score, with `contactTitles`); a rank is accepted at any status. Never open `profileUrl` yourself.
2. **Free ways (Agent `model: "haiku"`):** team pages, talks, blog posts, GitHub and LinkedIn profile URLs visible in search snippets. Never fetch or sign in to LinkedIn, and never use YC company pages.

Every contact requires a source link, how to reach them, and one thing they care about (`J ops` refuses incomplete records):
`{"op":"contact","key":"..","name":"..","title":"..","sourceUrl":"..","how":"..","cares":"..","channel":"x|linkedin|email|other"}`

Mark inferred contacts `"basis":"likely","notConfirmed":true`. Never guess a name or address; if none are found, say so (`J leave contacts:<key> --reason none_found`).

## Company lookup before people search

- Before `J contacts route` runs people search, code resolves `employerWebsite` from: job record (`record`), routed posting (`posting`), board/posting homepage link (`board_page`), or with Tenjin a `company_lookup` by catalog tool id (spec fetched free first; bare `domain` is trusted only if `name` or `legalName` matches the job/board company name; registered address is never used as job city; LinkedIn company page is kept for matching).
- Without a website, people search runs by company name and city: people of another company are dropped, the rest are likely contacts, and one whose company nothing confirms is weak. Code reads no title, headline or place, so judge from them whether to suggest a contact.
- `J contacts route` lists unsearched jobs in `notSearched` with reasons; report them as `"not searched: <reason>"` and say `"returned nothing"` only when a search actually ran and came back empty.

## Example intros and sending

- **Drafting:** the round's one writer call (`J write-prompt --round`, `J write-result --round`; Opus, or the paid writer when `J write-prompt` says `neon`, `references/prepare.md`) drafts intros alongside sheets and leads (single job: `J write-prompt --intros <key>`, `J intros save <key> --result <file>`; contacts alone: `J write-prompt --contacts <key,key>`). Limits: X/LinkedIn under 300 chars; email subject + max 120 words. Intros need no writing consent and never hold as `writing_needs_yes`.
- **Published email only (Gmail connector):** code decides what may go; the model only sends what `J email next` hands out. Only addresses found word for word in the hiring post itself (HN comment or X post; X posts with both email and handle use email and still display the DM link) may be emailed by the skill. Addresses from people search or team pages stay drafts (`mailto:` link). Limit: 1 email per address per 90 days, no follow-ups, no attachments.
- **Approval & modes:**
  - **Default (batched yes):** `J email batch` lists ready drafts (first batch asks mode via `J ask email-mode` -> `J email mode ask` or `J consent record email`). `J ask email` builds the question call (up to 16 per group via `--group <n>`); `J email approve <ids> --skip-rest` locks approval to draft hashes; `J email next` hands out one at a time; record `J email sent <id> <message id>`.
  - **Unattended (opt-in):** separate `email` consent (bound to rules hash, refused in a batch, revocable via `J consent revoke email`) plus the person's own permission rule for the connector tool; uses `J email next --unattended`.
  - **Drafts-only or no connector:** `J email connector drafts` creates Gmail drafts (`J email sent <id> --drafted`); `J email connector none` shows text + `mailto:` link (`J email sent <id> --shown`).
- **X DMs & LinkedIn notes:** the person sends them manually from the profile link and draft text. Never open X or LinkedIn to send or read.
