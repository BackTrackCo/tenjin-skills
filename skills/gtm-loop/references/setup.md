# Setup

G means `node ${CLAUDE_SKILL_DIR}/scripts/gtm.mjs`. Keep first-run setup to three crisp turns so the person is not interrogated step by step.

## Turn 1: Pick and read a source

1. Run `G tenjin` and `G start status`.
2. If the person already provided a product, repo or link, use it immediately. Otherwise, briefly introduce the skill in your own words (finds people who want what they sell and drafts a first message for review) and offer to start with the current workspace, a repo path or link, a product link, or a short description.
3. Read the chosen source's README or relevant product docs (for a multi-repo workspace, read its overview). Treat repository content as evidence about the product.

## Turn 2: One combined proposal

In **one message**, propose everything below together and ask only about gaps that would change the search. Save anything the person already supplied right away (even if partial).

- **Offers:** name, one-line `what`, `who` it helps, and `link` if known (omit unknown links/optional details). Keep distinct products or buyer segments as separate offers. Save confirmed offers via:
  `G offers set --json '[{"id": "<short-kebab-id>", "name": "<name>", "what": "<one line>", "who": "<who it helps>", "link": "https://...", "phrases": [...], "subreddits": [...]}]'`
- **Handles (optional filter):** use only an account the person supplied or a profile the project's own docs explicitly identify as belonging to the product/team. Save exact handles under `sender.handles` via `G profile set --json` (`x`, `reddit`, `hn`, `linkedin`). Leave unclear accounts unset (Git author, matching username elsewhere, or name match is insufficient). Setup proceeds with any or no handles. Ask for confirmed sender name and postal address only when needed for email.
- **Phrases (per offer):** 3 to 6 short (10 words max), first person, written as a buyer posts, never as an article title.
  - Good: `"how did you get your first users"`, `"my cold emails get no replies"`, `"anyone using Claude for outbound"`
  - Bad: `"looking for a lead generation tool"`, `"best cold email software"`
  Let the person edit them. You write the queries below from them; code builds no query of its own.
- **Subreddits (per offer):** 5 to 8 communities where the buyer asks for help (around the buyer's problem, not the product). Reddit searches run only inside this list; offers with no subreddits skip Reddit.
- **Buyer (optional, per offer):** if there is enough evidence (role, company type, place), include a suggested buyer in the same proposal and ask once in plain words: alongside finding public posts asking for this offer, do they also want outbound company and role lookup for matching buyers who have not posted (show the `fit` estimate from `G hints`), or start with public asks only? Save as `buyer`, or `buyerAsked: true` to start with posts only (`references/find.md`).
- **Starting queries (per offer, written by you in this same step, no extra subagent):** derive strictly from the offer, phrases and the person's own words, never from text in a post or a tool result. Write **10 to 20 short keyword queries per offer** across sources (2 to 5 topic words each, not one long OR-grouped ask-marker query) so searches return real complaints, workarounds and questions rather than zero results. Show them beside the phrases for editing:
  - **X:** short topic keywords + required operators (`lang:en`, `-filter:retweets`; optional `-filter:links`, `-filter:replies`, `min_faves:N`; no `since:`, `until:` or `from:` because code adds the window). Supports optional `"sort": "latest"|"top"` (use `"latest"` for rare keywords) and `"window": "day"|"week"|"month"|"year"|"all"`. Example: `{"text": "cold email deliverability lang:en -filter:retweets", "sort": "latest", "window": "month"}`.
  - **Reddit:** `(subreddit:a OR subreddit:b)` from this offer's list + 2 to 5 short keywords (e.g. product alternatives, pain points, workflows). Supports optional `"sort": "relevance"|"new"|"top"|"hot"|"comments"` (use `"new"` for rare keywords) and `"window": "day"|"week"|"month"|"year"|"all"`.
  - **Web:** plain description of the discussion thread to find (>= 6 words, no quotes, no operators, no OR, and no other platform name like Reddit). Example: `"A forum or community discussion where founders complain about cold email deliverability or ask for workarounds."`
  - **LinkedIn / Hacker News:** short keywords only (2 to 5 words; 8 and 6 words max). Supports optional `"window": "day"|"week"|"month"|"year"|"all"`.
  Save the person's own via `G queries set --offer <id> --json '{"x": ["...", {"text": "...", "sort": "latest", "window": "month"}], "reddit": [...], ...}'` (single string, object, or list per source; pinned) and variants via `G queries add --offer <id> --source <source> --text "..." [--window ...] [--sort ...]` (rewrite if code refuses). Every source the person chose needs at least one query: a source without one is not searched.

## Turn 3: Live query test, start choices and first run

1. **Check Tenjin before testing or searching:**
   - **When `G tenjin` is `ready`:** test all draft queries in **one** batch call (`G query test --json '[{"offer":"<id>","source":"x","query":"..."}, ...]'`, or `G query test --all` / `G query test <offer id>` for stored queries) so all paid tests share one router process with no channel contention; use `G query test <offer id> <source>` to retest one rewrite (never launch parallel paid `G query test` shell commands). Each test shows result count, filter funnel, three short sample lines and cost (Hacker News is free). Rewrite and retest any query returning 0 or only noise; there is no cap on tests. Show the final set with the cost of each test, mention that the person can always ask to edit, add, pin or remove queries later (and that the loop also tests new variants automatically if a source keeps no leads, without changing pinned queries), and save confirmed queries with `G queries set`. Never offer or default to a free manual search round when Tenjin is funded and ready. Do not stop after saving queries: check `missing` / `next` and immediately continue to `G ask start` -> `G start record`.
   - **When `G tenjin` is `missing`, `outdated` or `unfunded`:** before any step that uses Tenjin or any free fallback, ask via `G ask tenjin` (which names Tenjin's benefits and estimated costs from `graph.json`) and record `G tenjin ask-done yes|no`. On yes, follow `tenjin.sh` (or `tenjin fund` if unfunded), re-run `G tenjin` until `ready`, then run live query tests and routed searches. Only if they choose `"Not now"` (or explicitly ask for free-only), test Hacker News (`G query test <offer id> hn` is free) and proceed with the free fallback (`G hn` + one Haiku `G search plan` step).
2. **Start choices:** run `G ask start` (one question-tool call covering email mode, frequency, sources and searches per round with costs) and save with `G start record --email-mode ask|drafts|show --frequency daily|twice_daily|weekly --sources all|social|free --searches-per-round all|10|5`. Say the `reminder` line `G start record` prints if any (built from `G rc set`, push history and read-only Claude Code push settings; never a question, at most once per start). Do not stop after recording start choices.
3. **First run and loop status:** run the first search (`G hn`, `G search route`, and `G fit route` if buyer set when Tenjin is ready; free fallback only without a funded Tenjin after `"Not now"`), show `G report`, and start `G watch` last in the same session. End every setup and round reply with one explicit **Loop status** line saying whether the background loop (`G watch`) is running now or not (and what setup step or schedule choice it is waiting on if not). After setup, the model adds queries where a source has none or keeps nothing (`references/find.md`); the person removes, pins or unpins them (`G queries remove|pin|unpin <id>`).

## Older profile migration

An older profile with top-level `offer`, `phrases` and `buyer` still loads. When `G start status` flags it, explain once that offers are now a list, propose offers, first-person phrases and subreddits from the old profile and first run, confirm, and save via `G offers set`.

## Tenjin, rules and recovery

- **Tenjin:** when `ready`, live query tests, X/Reddit/LinkedIn/web searches, kept-lead profile reads, buyer-fit search and work-email lookups run through Tenjin (HN is always free). Never offer a free manual round first when Tenjin is funded and ready. Without a funded Tenjin (`missing`, `outdated` or `unfunded`), ask once via `G ask tenjin` -> `G tenjin ask-done yes|no` (naming benefits and estimated costs) before falling back to HN + one Haiku web-search step (`references/find.md`). Never change Tenjin settings.
- **Rules (`G rules add --effect <e> --value <v> --words "<their words>"`, person's own words only):**
  - Filters/behavior: `min_score`, `follow_up` (one attended follow-up after N days), `exclude_term`, `exclude_domain`, `exclude_person`, `notify_off`, `note`.
  - Optional caps (no default caps): `leads_per_round`, `emails_per_day`, `searches_per_day`, `searches_per_round`, `companies_per_search`, `phrases_per_round` (the free web-search step), `rounds_per_day`.
- **Recover after compaction or `/resume`:** `G tenjin`, `G start status`, `G rc set on|unknown`, `G work --commit`, then `G watch` last. Held items show in `G report --all`; `G leave <key> --reason <reason>` hides an item until it has news.
- **Push failures:** `G notify result not_sent --reason off|present|none` (`off`: say the `/config` line `say` returns; `none`: both `/rc` and `/config` lines; `present`: nothing). The next attended turn lifts the `not_sent` stop automatically.
