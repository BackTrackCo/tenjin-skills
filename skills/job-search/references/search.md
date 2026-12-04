# Search

Runs when `J work` lists `search_due`. When Tenjin is ready and paid job sources are on (`routed: true`), you plan the round (section 1) and Haiku subagents run its slices (section 2). Otherwise (Tenjin not ready, no money pick yet, or paid job sources off), use the free path (section 3). In attended runs, report one line per wave (for example, `wave 2: 14 new jobs, 6 marked 80+`).

## 1. Plan the round (with Tenjin and paid job sources on)

Planning needs Opus (medium effort or higher) or Fable. Start with `J search facts` for the note, profile, `need`, `counts.awaitingCheck`, `history`, `paid.tools` with prices, and `harness`.

### Need, check order and stop rules
- **Need:** `need.need` is the target for the round (the person's number for each round, or the recommended 50 first / 10 each round when unset; `need.sizeFrom` says which) minus `need.fitWaiting`. It sizes the search, never caps applying. **`sizeFrom: "all"`** ("As many as possible"): there is no number and `need.need` is null. Plan wider than a number would, sized by what the sources hold, and stop on the rule that ends every search: when a wave finds little that is new, or new searches find nothing new. A number keeps the person's number; a skipped question keeps the recommended 50 and 10.
- **Check backlog first, then alternate waves:** `J work` hands out direct sources (`noNumberOther`: watched boards, `J boards read`, watcher HN/YC, post review) first, then numbered jobs highest-first, then unmarked slice jobs (`noNumberSlice`) last; `--check <n>` is the count of numbered and unmarked slice jobs, taken in that order; the direct sources come in addition. With no `--check`, `J work` hands out only the direct sources and prints a hint line when the need is above 0 and jobs at 70 or more wait. If `noNumberOther` or `atLeast80` jobs already wait, check them first (`J work --commit --check <n> --groups`) and search only for remaining `need`. After each search wave, run a check wave (20 jobs per subagent, plus `post_review` in parallel), then `J search facts`: only the check confirms fit, so check before searching again. The check wave reads the jobs at 70 or more (`atLeast80` + `from70to79`): fit rates drop sharply below 70, so a new search wave beats digging under 70.
- **Stop:** a need of 0 means stop: `J search round --done` (add `--waves <n>` for the count). Also stop when a search wave finds little new (for example, fewer new jobs than half of the wave before, and `counts.awaitingCheck` at 70 or more did not grow); `--done` ends the round then too. Only a parent that is cut off leaves `search_due` open, and then the next wake resumes from `history`. `history` counts: `new` is jobs only, `posts` is posts or pages that went to the post review, `fromPosts` is the jobs made from them, `marked` is the marks its slices gave (counted under each search that found the job).

### Waves, slices and sources
- **Front-load wave 1:** wave latency is the slowest slice plus prompt time, not slice count. For a large `need`, launch all useful slices in wave 1 up to `harness.subagentsAtOnce` (shared across all active subagents; a limit, not a target). No wave, slice or search count is fixed in code.
- **Split bottlenecks:** split generic titles ("engineer", "developer") by title group up front so one sweep does not stall the wave. For 300+ kept jobs or unmarked slice output, split marking across parallel subagents via `J search jobs --search <id> --unmarked --offset <n> --limit <n>`, passing the box's `text` words in their prompt (output lines omit them).
- **Repeat what worked, then expand:** in a new period, repeat `history` searches that yielded `fit` jobs first (code never replays them; `J search input <id>` prints the full stored input of a search), then add new slices. Never resend a search whose history status is `held`, in a later period too. Same-period repeats find nothing new: vary titles, companies or queries (identical paid searches only read postings since their last successful run, at least one day).
- **Source mix:** broad board sweeps (many title variants, country in `place`, `perCompany: 50`) drive volume; targeted company lists (`J boards sweep --only <file>`; `J boards add` alone does not narrow a sweep) give the highest fit share; the box sweep misses a posting that names the person's country only as a second place, and paid searches reach jobs that are not on the three board hosts. Spread sweeps across waves if Greenhouse returns 429s; rerunning the same words retries only failed boards.
- **Freelance (`person.freelance` is `also` or `only`):** follow Freelance below before planning. In `only`, skip board sweeps and permanent roles; one check wave reads each job that the round found (`J work --check <n>` for all of them), and stop on low yield even if `need > 0`.

### Paid searches
Call `J search paid --file <file>` with `[{"tool": "<id from paid.tools>", "input": {"query": "...", "host": "boards", "remote": true, "country": "us", "days": 7}}]`: `host` for `exa-search` (host, list, or `"boards"`), `country` for `openwebninja-jsearch`, `days` for look-back. Keep queries short (long JSearch queries return empty and still charge); reserve X and LinkedIn posts for startup or freelance hunts. Code blocks unlisted tools and personal data (name, email, phone, handle) before paying, then runs sequentially: `ok` (`keys`, `knownKeys`), `empty` (valid zero-hit), `not_run` (unpaid; retry `router_busy` once), `held` (paid, failed; never resend), `needs_approval` (stops the file; tell the person and send no more paid searches). Posts/pages go to `post_review`; board links are read directly.

## 2. Subagent prompts

Keep every prompt to 1-2 lines so parent generation does not stall the wave; full instructions live in `references/slice.md`, `references/review.md` and each post-review batch's `gate`. Launch each subagent with Agent `model: "haiku"`. Write the real path of the skill folder in the prompt in place of `${CLAUDE_SKILL_DIR}` (subagents cannot expand that variable).

**Search slice** (include paths to any words, company-names or paid JSON files you wrote):

```
J is node ${CLAUDE_SKILL_DIR}/scripts/jobs.mjs. Read ${CLAUDE_SKILL_DIR}/references/slice.md and follow it.
Slice: <one or two lines naming the words file, company names file, paid file, or web search topic>.
```

**Check wave:** `J work --commit --check <n> --groups [dir]` writes 20-key group files (`groups`) and any post-review batch files (`postReview`, with `gate` and posts). `--groups` may be added to a `J work --commit` that you already ran without it (items stay claimed; files cover the same list). Start one Agent `model: "haiku"` per file:

```
J is node ${CLAUDE_SKILL_DIR}/scripts/jobs.mjs. Read ${CLAUDE_SKILL_DIR}/references/review.md, then run J review show --file <path>, mark each job and hand the result in with J ops.
```

**Post review:**

```
J is node ${CLAUDE_SKILL_DIR}/scripts/jobs.mjs. Read the post review batch <path>, follow its gate, write one ingest file and run J ingest on it.
```

## How paid searches run

`scripts/lib/router.mjs` spawns one `tenjin mcp` process per entry under the router lock (serializing wallet channel updates), fetches a free spec first, runs each offer once, saves raw results (`fullResultPath`) and parses via one generic reader (`reads.json`). Only `fulfilled` delivers; payment status comes strictly from the router's own fields, never provider payloads; a provider 429 retries once with a fresh offer. Answers are recorded on arrival (or ingested immediately with the lock released when seller terms forbid saving) so crashes never double-pay. `J route` requires Tenjin `ready` with paid job sources on (`J contacts route` requires Tenjin `ready`); unseen services fill inputs from the spec's Inputs list or leave `need_due`.

## Freelance and contract work (`person.freelance` is `also` or `only`)

- **JSearch:** keep queries short (2-3 role words + one contract word); set location only via `"jobs in <city>"` or `remote`/`country` (long queries return empty).
- **Exa:** pass `host` as a list of freelance/contract sites: `upwork.com`, `toptal.com`, `arc.dev`, `contra.com`, `gun.io`, `freelancermap.com`, `a.team`, `flexiple.com`, `weworkremotely.com`, `remoteok.com`, `dice.com`, `wellfound.com` (plus `dribbble.com` and `workingnotworking.com` for design). Skip the three board hosts and Reddit; never apply on freelance marketplaces.
- **X:** one or two searches per round are enough (in the live runs most of six were empty); useful for design/product leads, low yield for backend roles. Use a client ask with a quoted role (`"looking for" (freelance OR contractor) "product designer"`) or skill + contract OR-groups (`(golang OR "go developer") (freelance OR contractor OR "contract role") remote`). Avoid `hiring <skill> contractor` phrasing.
- **LinkedIn posts:** low yield; skip or use sparingly.
- **Hacker News:** the Freelancer thread ended, so pair a contract word with a role word in one two-word entry (`"contract designer"`).
- **Mode scope:** `only` skips board sweeps (they return permanent roles that merely mention contract work) and permanent-role searches; check all found jobs in one wave since lists are small and most score 40 to 79. `also` adds these slices to a normal round.

## Free sources run in code

- **Watched boards (`profile.watch`):** read free every round (~2,000 chars: start and end, plus pay when given). Managed only via `J watch add` / `J watch remove`. Report shows "Watched boards checked" only when non-empty.
- **Hacker News (`J hn --words <word...>`):** queries this month's "Ask HN: Who is hiring?" thread via Algolia (`hn.algolia.com`, one request per word, top-level comments newer than last read; never fetches `news.ycombinator.com` or reads the thread whole). Defaults to role words; with `--words` the run is a search of its own (the watcher's words and cursor stay) and reads the thread from its start. Also reads Firebase job stories (`hacker-news.firebaseio.com`, 1 req/s, 90s `--budget`, saved every 20 items; watcher continues 60s/tick). Drops `SEEKING WORK`; two-word entries (`"contract designer"`) run as one query; `J hn --words` records a search id. Extracts Greenhouse/Lever/Ashby links, handles and emails verbatim; remaining posts go to `post_review` in batches of 100 (`not_hiring` with `reason: unreadable`, repeats `no_fit` with `reason: duplicate`, linkless hiring posts become "People hiring" leads).
- **Y Combinator (`J yc`, disable with `profile.yc: false`):** logged-out discovery via `guardedFetch` (1 req per 5s `ycRead.paceMs`; no cookies, sign-in or browser; never `workatastartup.com`). Reads only `/jobs/role/<search.ycRole>`, `/jobs/role/<role>/<place>` (exact city), `/companies/<slug>` (`props.company.website` only when `props.company.name` matches; never founder data), and `/companies/<slug>/jobs/<id>`. Ignores relative dates, logs failed/changed pages once, and resolves to an employer posting or keeps as "apply yourself" with its YC link.

## Company boards by words (`J boards`, agent-triggered only)

Never scheduled; called only by the agent.

- **Box JSON:** `{"title": [...], "place": [...], "remote": true, "countries": ["DE", "Germany"], "text": [...], "perCompany": 3}`. `title` is required. With `place`, matching place text keeps a job regardless of `countries`; `countries` only judges a job that stays because it is remote and remote is allowed. With no `place` and `remote: true`, only remote jobs stay (filtered by `countries`); with neither, any location stays. Give each country as code and name (codes match whole, names match whole words; postings without a country field, such as Greenhouse, match full place text or stay when place is blank). `text` matches the full posting before truncation.
- **`J boards sweep --words <file> [--show] [--past-limit]`:** selects matching boards, prints count and time estimate, stops before reading if over 13,000 boards unless `--past-limit` is set, reads live (10 at a time, free) and persists every 50 boards. Prints search id, matched/unmatched counts, `leftOutByCountry`, `unread` summary, and with `--show` one line per kept job ending in its key. Same-period reruns skip already-read boards (`skipped`) and retry only failures; never removes or closes jobs. Give wide boxes a long timeout or run in background.
- **Other commands:** `J boards add --file <file>` adds companies (names or `{"name", "board"}`) and lists unmatched names; `J boards read <url>` reads and stores one live board job; `J boards list` counts `state.search.boards` (`data`, `model`, `found`). Recruiter boards (`graph.json`, such as Clera and Jobgether) carry a warning because employer and remote fields may be wrong.
- **Index source:** Stapply public dataset (`kalil0321/ats-scrapers`: MIT code, CC0 data), fetched at most once daily (retries after 10 min; keeps last copy). Range-read Parquet index (`hyparquet` 1.33.2, MIT; ZSTD via `node:zlib`) selects boards by title/place/link only; each job is read live from the employer's board (EU Lever on EU API, Greenhouse on US API). Without ZSTD (Node 20) or missing files, sweeps use the last copy plus `model`/`found` boards and note it once.

## 3. Free web searches (when paid job sources are off or Tenjin is not ready)

**Ask first:** free web search runs when Tenjin is not ready (`missing`, `outdated`, `unfunded`), when paid job sources are off (no choice yet, `none`, writing-only, contacts-only, or `J sources off`), or when the person explicitly asks for free-only. Never offer or default to free search when `J tenjin` is `ready` and paid job sources are on. While an ask is due in an attended turn (the setup choice before a pick, or a free-path ask at a moment with the person's own numbers), `J search plan`, `J work` (`employer_page`) and `J leave contacts:<key> --reason none_found` return `{ask: "money", kind, moment, hint}` first: for `kind: "setup"` call `J ask money` and record `J money pick <features>`; for `kind: "free_path"` ask the printed question, then `J tenjin ask-done yes|no|never` (yes -> install/fund and hold as `tenjin_setup`; "Not now" -> run free path, and code decides any later ask). Unattended turns run the free path and include the hint in the report.

Run one Agent `model: "haiku"` step with the exact queries from `J search plan` (`site:jobs.ashbyhq.com`, `site:job-boards.greenhouse.io`, `site:boards.greenhouse.io`, `site:jobs.lever.co`, `site:x.com "hiring" "<role>"`, plus freelance queries when `profile.freelance` is `also` or `only`) and pass raw results to `J ingest <file>`:

```json
{"need":"web_search","query":{"role":"..","place":"..","remote":false,"since":"2026-11-16"},
 "status":"fulfilled",
 "raw":[{"query":"site:jobs.lever.co ...","results":[
   {"url":"https://job-boards.greenhouse.io/acme/jobs/1","title":"..","snippet":".."},
   {"url":"https://www.linkedin.com/jobs/view/1","title":"..","snippet":"..","company":"..","city":"..","remote":false},
   {"url":"https://x.com/someone/status/1","title":"..","snippet":"<the post text from the result>","author":"someone"}]}]}
```

Fill `company`, `place` and `remote` for job-platform results from the snippet only (drop results without a company; invent nothing). Never fetch platform pages, open X, or search/fetch YC sites directly.

## 4. Model fallback for an unmapped need (`need_due`)

If Tenjin's `request` tool is unavailable, run `J routed skip <why>` or `J leave need:<kind> --reason no_web_search`. Otherwise state the need in plain words naming no seller (`job_postings`), leaving `needs_approval`, funding, limits and failures to the router. Never resend a need already paid by the router. Write one ingest file (reading `fullResultPath` if fields are missing), run `J ingest <file>`, then `J search done <kind>`:

```json
{"need":"job_postings","query":{"role":"..","place":"..","remote":false,"since":"2026-11-16"},
 "status":"<the envelope status word, copied exactly>","fullResultPath":"..","cost":"<cost as reported>",
 "postings":[{"title":"","employer":"","employerWebsite":"","city":"","region":"","country":"","remote":false,"postedAt":"2026-11-20T00:00:00Z",
   "employmentType":"","salary":{"min":0,"max":0,"currency":"USD","period":"year"},"applyLinks":[{"url":"","publisher":""}],
   "description":"at most 2000 characters","sourceUrl":""}]}
```

Use `"salary": null` when absent. Reviewed post batches (`post_review`) use:

```json
{"need":"hn_hiring_posts","status":"fulfilled","query":{"role":"..","place":"..","remote":false,"since":"2026-11-16"},
 "batch":["<every post link in the batch>"],
 "outcomes":[{"url":"..","outcome":"job|lead|not_hiring|no_fit","reason":"unreadable"}],
 "postings":[],"leads":[]}
```

**Status word rule:** every delivered ingest file uses `fulfilled`. Any other status (`unverified`, `running`, `needs_approval`, `needs_input`, `unpaid`, `failed`, `native`), schema error or empty list holds that source for the round. Rewrite refused files; never `sed` them. Older routed postings stay only if their board confirms them open (`"posted <date>, still open"`); unconfirmed ones stay `"not confirmed open"` and never enter the apply queue. Searches wait while an unattended apply batch is open.

## Finding the employer's own posting

Jobs found on platforms (LinkedIn, Indeed, Glassdoor, ZipRecruiter, etc.) or X are never automated (`J open` opens them as `open_ready`). Include `employerWebsite` when present. Resolution order:

1. **Apply link (`exact`):** direct Greenhouse, Lever or Ashby apply link.
2. **Board probe (`confirmed`):** code probes up to 3 board slug guesses (max 9 requests) and accepts only an employer-owned board with one job matching normalized title, city (or both remote) and date within 60 days; never a near match.
3. **Careers page (`employer_page`):** for reviewed unresolved jobs, code tries the routed careers-page finder first when Tenjin is ready with paid job sources on; otherwise Haiku locates and reads the employer's careers page via web search (code never fetches it) and ingests:
   `{"need":"careers_page","jobKey":"<key>","careersUrl":"https://...","status":"fulfilled","boardLinks":[...],"otherLinks":[...],"listings":[{"title":"..","url":"<application page>","city":"..","remote":false}],"signIn":false}` (optional `"linkedinUrl"`).
   Linked boards or matching listings on the employer's own domain (off the deny list) become `confirmed`; deny-listed hosts become `"apply yourself"` (`other_system`); `signIn: true` stops. `reverify` re-reads the page to confirm the listing is still open.

Only `exact` and `confirmed` postings reach the apply queue; all others appear as "apply yourself" with one reason (YC jobs carry their YC link).
