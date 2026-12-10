# Search

Searches wait while an unattended apply batch is open. Runs when `J work` lists `search_due`. When Tenjin is ready and paid job sources are on (`routed: true`), you plan the round (section 1) and Haiku subagents run its slices (section 2). Otherwise (Tenjin not ready, no money pick yet, or paid job sources off), or when the person asks for free-only, use the free path (section 3). In attended runs, report one line per wave (for example, `wave 2: 14 new jobs, 6 marked 80+`).

## 1. Plan the round (with Tenjin and paid job sources on)

Start with `J search facts` for the note, profile, `need`, `counts.awaitingCheck`, `history`, `paid.tools` with prices, and `harness`.

### Need, check order and stop rules
- **Need:** `need.need` is the target for the round (the person's number for each round, or the recommended size when unset; `need.sizeFrom` says which) minus `need.fitWaiting`. It sizes the search; in unattended mode the person's own number also caps applying (the recommended size never does). **`sizeFrom: "all"`** ("As many as possible"): there is no number and `need.need` is null. Plan wider than a number would, sized by what the sources hold, and stop on the rule that ends every search: when a wave finds little that is new, or new searches find nothing new.
- **Check backlog first, then alternate waves:** `J work` hands out direct sources (`noNumberOther`: watched boards, `J boards read`, watcher HN/YC, post review) first, then numbered jobs highest-first, then unmarked slice jobs (`noNumberSlice`) last; `--check <n>` is the count of numbered and unmarked slice jobs, taken in that order; the direct sources come in addition. With no `--check`, `J work` hands out only the direct sources. If `noNumberOther` or `atLeast80` jobs already wait, check them first (`J work --commit --check <n> --groups`) and search only for remaining `need`. After each search wave, run a check wave (20 jobs per subagent, plus `post_review` in parallel), then `J search facts`: only the check confirms fit, so check before searching again. The check wave reads the jobs at 70 or more (`atLeast80` + `from70to79`): fit rates drop sharply below 70, so a new search wave beats digging under 70.
- **Stop:** a need of 0 means stop: `J search round --done` (add `--waves <n>` for the count). Also stop when a search wave finds little new (for example, fewer new jobs than half of the wave before, and `counts.awaitingCheck` at 70 or more did not grow); `--done` ends the round then too. Only a parent that is cut off leaves `search_due` open, and then the next wake resumes from `history`. `history` counts: `new` is jobs only, `posts` is posts or pages that went to the post review, `fromPosts` is the jobs made from them, `marked` is the marks its slices gave (counted under each search that found the job).

### Waves, slices and sources
- **Front-load wave 1:** wave latency is the slowest slice plus prompt time, not slice count. For a large `need`, launch all useful slices in wave 1 up to `harness.subagentsAtOnce` (shared across all active subagents; a limit, not a target).
- **Split bottlenecks:** split generic titles ("engineer", "developer") by title group up front so one sweep does not stall the wave. For 300+ kept jobs or unmarked slice output, split marking across parallel subagents via `J search jobs --search <id> --unmarked --offset <n> --limit <n>`, passing the box's `text` words in their prompt (output lines omit them).
- **Repeat what worked, then expand:** in a new period, repeat `history` searches that yielded `fit` jobs first (code never replays them; `J search input <id>` prints the full stored input of a search), then add new slices. Never resend a search whose history status is `held`, in a later period too. Same-period repeats find nothing new: vary titles, companies or queries (a repeated paid search reads only postings since its last good run, one day at least).
- **Source mix:** broad board sweeps (many title variants, country in `place`, `perCompany: 50`) drive volume; targeted company lists (`J boards sweep --only <file>`; `J boards add` alone does not narrow a sweep) give the highest fit share. The index may omit secondary locations. The live board check reads all locations it gets. Paid searches reach jobs that are not on the three board hosts. Spread sweeps across waves if Greenhouse returns 429s; rerunning the same words retries only failed boards.
- **Freelance (`person.freelance` is `also` or `only`):** plan with "Freelance and contract work" below.

### Paid searches
Run `J search paid --file <file>` with Bash `run_in_background: true`, start the turn's Agent calls at once and read its output after the notification (a foreground routed round makes the agents of the turn wait and show "Initializing..."). Write the file for it as `[{"tool": "<id from paid.tools>", "input": {"query": "...", "host": "boards", "remote": true, "country": "us", "days": 7}}]`: `host` only for `exa-search` (a host, a list, or `"boards"`), `country` only for `openwebninja-jsearch` (two letters), `days` for look-back. A query never names the person (no name, email, phone or handle).
- **Queries:** keep them short (long JSearch queries return empty and still charge). Use X and LinkedIn post searches only for startup or freelance hunts. Posts and pages go to `post_review`; board links are read directly.
- **Results:** `ok` (`keys`, `knownKeys`), `empty` (valid zero-hit), `not_run` (nothing paid; retry `router_busy` once), `held` (paid and failed), `needs_approval` (stops the file: tell the person and send no more paid searches).

## 2. Subagent prompts

Keep every prompt to 1-2 lines so parent generation does not stall the wave; full instructions live in `references/slice.md`, `references/review.md` and each post-review batch's `gate`. Launch each subagent with Agent `model: "haiku"`. Write the real path of the skill folder in the prompt in place of `${CLAUDE_SKILL_DIR}` (subagents cannot expand that variable).

**Search slice** (include paths to any words, company-names or paid JSON files you wrote). A slice changes state only through `J` commands; a web slice also uses the web search tool.

```
J is node ${CLAUDE_SKILL_DIR}/scripts/jobs.mjs. Read ${CLAUDE_SKILL_DIR}/references/slice.md and follow it.
Slice: <one or two lines naming the words file, company names file, paid file, or web search topic>.
```

**Check wave:** `J work --commit --check <n> --groups [dir]` writes 20-key group files (`groups`); the jobs in them are not listed again in `items`. `--groups` may be added to a `J work --commit` that you already ran without it (items stay claimed; files cover the same list). Start one Agent `model: "haiku"` per file:

```
J is node ${CLAUDE_SKILL_DIR}/scripts/jobs.mjs. Read ${CLAUDE_SKILL_DIR}/references/review.md, then run J review show --file <path>, read the whole file it names, mark each job and hand the result in with J ops.
```

**Post review:** each `post_review` item names its batch file (`file`, with the gate, the role of the person, the posts and, until the person answers the freelance question, `freelanceCheck`; `lines`, its line count) and its `count`.

```
J is node ${CLAUDE_SKILL_DIR}/scripts/jobs.mjs. Read the post review batch <path>, follow its gate, write one ingest file and run J ingest on it.
```

## Freelance and contract work (`person.freelance` is `also` or `only`)

- **Mode:** `also` adds these slices to a normal round. `only` skips board sweeps (they return permanent roles that merely mention contract work) and permanent-role searches; one check wave with the number of jobs the round found as n (`J work --check <n>`: lists are small and most score 40 to 79). The count takes the highest-ranked jobs that wait for review, old or new; stop on low yield even if `need > 0`.
- **JSearch:** 2-3 role words + one contract word; set location only via `"jobs in <city>"` or `remote`/`country`.
- **Exa:** pass `host` as a list of freelance/contract sites: `upwork.com`, `toptal.com`, `arc.dev`, `contra.com`, `gun.io`, `freelancermap.com`, `a.team`, `flexiple.com`, `weworkremotely.com`, `remoteok.com`, `dice.com`, `wellfound.com` (plus `dribbble.com` and `workingnotworking.com` for design). Skip the three board hosts and Reddit; never apply on freelance marketplaces.
- **X:** one or two searches per round are enough; useful for design and product leads, low yield for backend roles. Use a client ask with a quoted role (`"looking for" (freelance OR contractor) "product designer"`) or skill + contract OR-groups (`(golang OR "go developer") (freelance OR contractor OR "contract role") remote`). Avoid `hiring <skill> contractor` phrasing.
- **LinkedIn posts:** low yield; skip them or use them sparingly.
- **Hacker News:** pair a contract word with a role word in one two-word entry (`"contract designer"`).

## Free sources run in code

- **Watched boards (`profile.watch`):** read free every round. Change the list only with `J watch add` / `J watch remove`.
- **Hacker News (`J hn --words <word...>`):** searches this month's "Ask HN: Who is hiring?" thread and reads the HN job stories (`--budget <seconds>`, 90 by default). Defaults to role words; with `--words` the run is a search of its own with a search id (the watcher's words and cursor stay) and reads the thread from its start. A two-word entry (`"contract designer"`) runs as one query. Board links in posts are read directly; the other hiring posts go to `post_review` in batches of up to 100 (fewer when the posts are long).
- **Y Combinator (`J yc`, off with `profile.yc: false`):** logged-out reads of the YC role page that `search.ycRole` names (and its exact-city page) and of company pages; never `workatastartup.com`, a sign-in or founder data. Each job resolves to an employer posting or stays "apply yourself" with its YC link.

## Company boards by words (`J boards`, agent-triggered only, never scheduled)

The free search runs a sweep as its first step (section 3); a slice runs one when its prompt names a words file.

- **Box JSON:** `{"title": [...], "place": [...], "remote": true, "countries": ["DE", "Germany"], "text": [...], "perCompany": 3}`. `title` is required; a title word matches with hyphens and spaces left out (`backend` finds "Back-End" and "Back End"). With `place`, matching place text keeps a job regardless of `countries`; `countries` only judges a job that stays because it is remote and remote is allowed. With no `place` and `remote: true`, only remote jobs stay (filtered by `countries`); with neither, any location stays. Give each country as code and name (codes match whole, names match whole words; postings without a country field, such as Greenhouse, match full place text or stay when place is blank). `text` matches the full posting before truncation.
- **`J boards sweep --words <file> [--show] [--past-limit]`:** selects matching boards and reads each live (free); over 13,000 boards needs `--past-limit`. With `--show` it prints one line per kept job, ending in its key. Same-period reruns skip already-read boards (`skipped`) and retry only failures; never removes or closes jobs. Give wide boxes a long timeout or run in background.
- **Other commands:** `J boards add --file <file>` adds companies (names or `{"name", "board"}`) and lists unmatched names; `J boards read <url>` reads and stores one live board job (stdout gives no posting text; the check reads it from `J review show`); `J boards list` counts `state.search.boards` (`data`, `model`, `found`). Recruiter boards (such as Clera, Jobgether and Hirehire) carry a warning: their employer and remote fields may be wrong. Code never stores a job of a vendor demo board (graph.json `demoBoards`, a Lever `leverdemo` board), of a board that lists no jobs (`nonJobBoards`, such as paid studies), or a job whose title starts with "DEMO JOB", from any read, a watched board too.
- **Index source:** a public dataset (Stapply), fetched at most once a day, selects boards by title, place and link only; each job is then read live from the employer's board.

## 3. Free web searches (when paid job sources are off or Tenjin is not ready)

**Board sweep first:** the free search starts with `J boards sweep --words <file>` (section "Company boards by words"). Write the words file from the item's `query`: the role and its title variants in `title`, the city in `place`, `remote` and `countries` when the person can work remote. It is free and reads only public board APIs. Skip it in the freelance `only` mode. Then run the web searches below. The sweep and the web searches store jobs with no finder's number, which the check takes only with a count: then run `J work --commit --check <n> --groups` with the item's `check` as n (none: the number of jobs they added) and start the check wave. The count takes the highest-ranked jobs that wait for review, old or new: jobs with a finder's number come before the jobs these searches added.

**Ask first:** in an attended turn, `J search plan`, `J work` (`employer_page`) and `J leave contacts:<key> --reason none_found` can carry an `ask: "money"` object (`kind`, `next`) before anything else. Follow its `next`; references/setup.md ("Money") has the rules. After a "Not now", run the free path. An unattended turn never asks and runs the free path.

Run one Agent `model: "haiku"` step with the exact queries from `J search plan` and pass raw results to `J ingest <file>`:

```json
{"need":"web_search","query":{"role":"..","place":"..","remote":false,"since":"2026-11-16"},
 "status":"fulfilled",
 "raw":[{"query":"site:jobs.lever.co ...","results":[
   {"url":"https://job-boards.greenhouse.io/acme/jobs/1","title":"..","snippet":".."},
   {"url":"https://www.linkedin.com/jobs/view/1","title":"..","snippet":"..","company":"..","city":"..","remote":false},
   {"url":"https://x.com/someone/status/1","title":"..","snippet":"<the post text from the result>","author":"someone"}]}]}
```

Its prompt says: fill `company`, `place` and `remote` for job-platform results from the snippet only (drop results without a company; invent nothing); never fetch a platform page or open a host on the deny list (copy gate 4's list into the prompt); never search or fetch YC sites directly.

## 4. Model fallback for an unmapped need (`need_due`)

Searches wait while an unattended apply batch is open. If Tenjin's `request` tool is unavailable, run `J routed skip <why>` or `J leave need:<kind> --reason no_web_search`. Otherwise state the need in plain words naming no seller (`job_postings`), leaving `needs_approval`, funding, limits and failures to the router. Never resend a need already paid by the router. Write one ingest file (reading `fullResultPath` if fields are missing), run `J ingest <file>`, then `J search done <kind>`:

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
 "outcomes":[{"url":"..","outcome":"job|lead|not_hiring|no_fit","reason":"unreadable|other_role|duplicate","role":"<the opening's title>"}],
 "postings":[],"leads":[]}
```

When the batch file has `freelanceCheck`, add `"freelanceOffer": true` if an employer or a client in the batch hires for freelance or contract work.

**Status word rule:** every delivered ingest file uses `fulfilled`. Any other status (`unverified`, `running`, `needs_approval`, `needs_input`, `unpaid`, `failed`, `native`), schema error or empty list holds that source for the round.

## Finding the employer's own posting

Jobs found on platforms (LinkedIn, Indeed, Glassdoor, ZipRecruiter, etc.) or X are never automated (`J open` opens them as `open_ready`). Include `employerWebsite` when present. Code resolves a job in this order: a direct Greenhouse, Lever or Ashby apply link (`exact`); a probed employer-owned board with one job matching normalized title, city (or both remote) and date within 60 days (`confirmed`; never a near match); then the careers page (`employer_page`). For a reviewed unresolved job, code tries the routed careers-page finder first when Tenjin is ready with paid job sources on; otherwise Haiku locates and reads the employer's careers page via web search (code never fetches it) and ingests:

`{"need":"careers_page","jobKey":"<key>","careersUrl":"https://...","status":"fulfilled","boardLinks":[...],"otherLinks":[...],"listings":[{"title":"..","url":"<application page>","city":"..","remote":false}],"signIn":false}` (optional `"linkedinUrl"`).

Linked boards or matching listings on the employer's own domain (off the deny list) become `confirmed`; deny-listed hosts become `"apply yourself"` (`other_system`); `signIn: true` stops. `reverify` re-reads the page to confirm the listing is still open. Only `exact` and `confirmed` postings reach the apply queue; all others appear as "apply yourself" with one reason (YC jobs carry their YC link).
