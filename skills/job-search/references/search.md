# Search

With Tenjin ready, a writer plans the search and code runs it. Without a funded Tenjin, `search_due` hands out the free web search (section 1).

## The search writer (Tenjin ready)

`J work` lists `search_due` as the writer when it is due: the first run; a changed note (it comes first, so that it can drop rows before they are paid again); a later day after code ran each saved row that was due and the check read the new jobs, when that day's fit jobs are below the person's number (`why: short`; with no number set the writer is not called on a later day); or the next batch after the last batch ran and was checked. One Agent call with `model: "sonnet"` and effort `medium`. The writer runs no search. It reads `J search facts`, writes one rows file, and runs `J search rows --file <file>`. Code stores the file, runs the rows, the companies and the words, and the check reads each job. Then `search_due` comes again with the new counts, until the writer stops.

**`J search facts`** prints: the note; `number` (`thisPeriod` and `daily`, fit jobs; null means the person set none); the role, role words, places, remote terms and freelance mode; `jobsSeen`; `counts` (fit, possible, waiting for the check, fit this period); `writer` (`why` you are called: `first`, `note`, `short` or `batch`, the batches so far, the earlier `why` lines); every earlier row with `lastRun` (`found`, `new`, `posts`) and `fit` and `possible` (what its jobs became in the check); and `sweep`, `hn` and `yc` the same way. A row that is marked held (`lastRun.status` not `ok`) found nothing: do not repeat it. `sweep.stopped`, when set, says the words selected too many boards and nothing was read: narrow them.

**The rows file:**

```json
{"rows": [
   {"tool": "exa-search", "host": "boards", "query": "senior backend engineer go kubernetes", "remote": false, "why": "the three board hosts, the main tools"},
   {"tool": "exa-search", "host": ["myworkdayjobs.com", "jobs.smartrecruiters.com"], "query": "senior backend engineer go toronto", "why": "other job hosts"},
   {"tool": "openwebninja-jsearch", "query": "senior backend engineer jobs in toronto", "country": "ca", "remote": false, "why": "job listings"},
   {"tool": "anyapi-x-search", "query": "hiring (\"backend engineer\" OR golang) toronto", "why": "hiring posts"}],
 "companies": ["Wealthsimple", {"name": "Clio", "board": "greenhouse:clio"}],
 "words": {"title": ["backend", "platform"], "place": ["toronto"], "remote": true, "countries": ["CA", "Canada"], "perCompany": 3},
 "hnWords": ["golang", "kubernetes"],
 "why": "first batch, from the resume and the note", "last": false}
```

- **`tool` and `query`** (each row): `exa-search` (type `lite`, 10 results, no date filter), `openwebninja-jsearch` (short queries, three pages for one price, the date from the row's last run), `anyapi-x-search` and `anyapi-linkedin-search-posts` (posts; code adds the date). The query is words, not a sentence, and holds the place words too. `why` is one short line.
- **`host`** (only `exa-search`): `"boards"` is the three board hosts (Greenhouse, Lever, Ashby; code reads each job from the employer's own board). A list of other job hosts (Workday, Workable, SmartRecruiters, Rippling, Jobvite, iCIMS, BambooHR, Recruitee, Teamtailor, Personio, Join, Y Combinator pages and others, at most 20) reaches jobs outside the three. No `host`: any page.
- **`remote`**: true only for a row that asks for remote jobs. It is the row's own flag: it hides city jobs for JSearch, so a person with a city and remote work gets two rows. **`country`** (only `openwebninja-jsearch`): the two-letter code of the job market; outside the US include the place in the query.
- **`companies`**: names of companies that hire for the need; code finds their boards (`J boards add`) and the sweep reads them. **`words`**: the box of `J boards sweep` (below). **`hnWords`**: the words for the Hacker News thread. Both replace the earlier ones when given.
- **`drop`**: a list of row ids (`"drop": ["r4", "r5"]`). Code takes those rows out of the daily run and keeps their counts in the history (`dropped` in the facts). Code never drops a row by itself: you decide. Drop a row that found nothing new in its last runs (`empty`, or `new: 0`), or that the changed note no longer fits. A row that is held (`held` in the facts: it failed after its payment, so code does not pay it again) is dropped or written again in a new form; the same row again is refused as a duplicate, so drop it first.
- Code checks the shape and refuses a bad file with the fault named (the tool, a field, a host list over 20, a name, an email or a phone number of the person in a query, a company or the words): rewrite it. A file that adds nothing new (no new row, no new company, no new words, no drop) is a stop, and the answer says so. A file with only new `words` or `hnWords` is not a stop unless it has `"last": true`: code runs them and the writer comes back.

**How to write rows.** Read the note first: what the person wants and refuses. A search tool matches words, so a query with a tool or topic word finds more than the role alone ("backend engineer kubernetes", "backend engineer fintech", a company name). Use the person's own places, one row for each place, and the remote flag for the remote ones. Start with the three board hosts and one JSearch row for each place, then add rows for other job hosts, for no host filter, and for posts. A post query (X, LinkedIn) is short: two or three words, with one OR group for the alternatives (`hiring (golang OR "backend engineer")`). Each bare word must match on X, and a long query on LinkedIn matches nothing. Put the place in only when the short query finds too much. A row that is `empty` matched nothing: write it again with fewer words, and do not run it again as it is (drop it). Add rows where the counts show a source finds fit jobs that the earlier rows missed; do not repeat a row that found no new job. For a startup or founding need, use Hacker News by word, the YC pages (`search.ycRole`), X posts and a narrow sweep: a wide sweep found no fit job for that need. When `person.freelance` is `also` or `only`, add rows for freelance and contract work (the words "freelance contract" in the query); `only` means no other rows. The jobs from X and LinkedIn posts, and from pages with no company, go to `post_review`.

**No fixed count.** Write the rows the facts show missing, and no more. Stop (`"last": true`, or a file that adds nothing new) when the facts show the person's number of fit jobs is met, or the last rows found no new job. Possible jobs show after the fit jobs and do not count toward the number. Code counts and never decides: it adds no count of rows and no cap on spend, and the person's own rules (`J rules`) are the limits.

**What code does** (`J route`, or the watcher on its next tick): the companies (`J boards add`), the box sweep, Hacker News by word, the YC pages, then each row, one after the other. Each row has its own look-back, a month on its first run and then from its last good run, and its own remote flag. A job records the row that found it (`foundBy`); a job two rows found is stored once. Each saved row, the sweep words and the Hacker News words have their own due time by the person's search frequency, so on a later day code runs each saved row that is due, old and new, and only new postings go to the check. A row that failed before any payment (no wallet, the router busy) did not run: it is due again after a few minutes. The writer plans again when the note changes (before any row is paid again), and after the check of a day that ended short of the person's number. A first `J route` can run for minutes (the sweep, Hacker News, then the rows): run it in the background, or let the watcher do it. A sweep that was stopped goes on where it stopped: a board read in this period for the same words is not read again.

## Free sources run in code

- **Watched boards (`profile.watch`):** read free every round (a board keeps the start and the end of each posting, about 2,000 characters, with the pay when the board gives it) (added only via `J watch add`, removed only via `J watch remove`). The report shows "Watched boards checked" only when non-empty.
- **Hacker News (`J hn --words <word...>`):** searches this month's "Ask HN: Who is hiring?" thread by the caller's words through Algolia (`hn.algolia.com`, one request for each word, top-level comments newer than the last read). Only matching comments go to review, which judges role and place fit; the thread is never read whole. With no words, the person's role words are used; words a caller gave stay for the watcher's later reads, and new words read the thread again from its start. It also reads job stories via Firebase (`hacker-news.firebaseio.com`, 1 req/s, 90s default `--budget`, saved every 20 items; watcher continues 60s per tick). When `profile.freelance` is `also` or `only`, it also reads the monthly "Ask HN: Freelancer? Seeking freelancer?" thread (by the same words, skipping `SEEKING WORK` comments, as that thread's rules require). Code extracts Greenhouse/Lever/Ashby links, author handles and emails word for word; remaining posts go to `post_review` in batches of 100 (one Haiku subagent, one ingest file). Unreadable posts become `not_hiring` (`reason: unreadable`), a repeat of another post `no_fit` (`reason: duplicate`); hiring posts with no posting become reach-out leads ("People hiring", never sent). Never fetch `news.ycombinator.com`.
- **Y Combinator job pages (`J yc`, disable with `profile.yc: false`):** logged-out discovery only via `guardedFetch`, 1 request every `ycRead.paceMs` (5s), no cookies/sign-in/browser, never `workatastartup.com`. Reads only `/jobs/role/<search.ycRole>` (none named: no read), `/jobs/role/<role>/<place>` (only a place page named exactly like the person's city), `/companies/<slug>` (extracting only `props.company.website` when `props.company.name` matches; never founder/person data) and `/companies/<slug>/jobs/<id>`. Skips failed or changed pages with one report line; ignores relative dates; resolves each job to an employer posting or keeps it as "apply yourself" with its YC link.

## Company boards by words

The engine runs the sweep with the writer's `words`, on its first run and again when its own due time comes. The watcher tick calls the engine (`routedRounds`), so the tick runs it; the commands can also be called by hand.

- **The box:** the board list lives in `state.search.boards` (`from` is `data`, `model` or `found`), apart from `profile.watch`. Write the words as a JSON file, `{"title": [...], "place": [...], "remote": true, "countries": ["DE", "Germany"], "text": [...], "perCompany": 3}`. Title words are required. With place words, a job needs a place word, or it is remote and remote is allowed. With no place words and `remote: true`, only remote jobs stay, and `countries` applies to them. With neither, a job in any place stays. Give each country as a code and as a name; a code is compared whole, a name as whole words, and a job with no country field stays for the check to decide (Greenhouse gives no country). The `text` words are looked for in the whole posting, though the state keeps only the start and the end.
- **`J boards sweep --words <file> [--show]`:** finds the boards that have a match, reads each live (10 at a time, free), keeps the jobs whose title and place match, and stores them like any board job, after each batch of 50 boards. Before it reads, it prints the count of boards that the words select and about how long the reads take (215 to 280 boards a minute). Above 13,000 boards (about 60 minutes of reads) it stops before it reads and prints one line that says to narrow the words; `--past-limit` reads them all. Then it prints the boards that have a match (open jobs, matched, kept), a count of the boards with no match, and `unread` with a count and the first few reasons. Widen the words when the counts are low. It never removes or closes a job. A wide box can need many minutes: run it with a long timeout or in the background.
- **Other commands:** `J boards add --file <file>` takes company names (or `{"name", "board"}` with a guess) and lists each name with no board. `J boards read <job link>` reads one job live from its board and, when it is open, stores it as a new job. `J boards list` counts the list. A board joins the list as `found` when a search, a Hacker News post or a YC page finds a job on it. A job from a recruiter board (Clera, Jobgether; the names are in `graph.json`) carries a warning, since its company may not be the employer and its remote mark may be wrong.
- **Where the board list comes from:** a public data set from Stapply (`kalil0321/ats-scrapers`: MIT code, CC0 data). Code fetches its three board lists (Greenhouse, Ashby, Lever) and the daily job files at most one time a day and keeps the last good copy; a failed fetch is tried again after 10 minutes. The job file is only an index (the title, place and link columns, read by range, never the posting text): it says which boards have a match. Each job is then read from the employer's own board before the person sees it. Without ZSTD in Node (Node 20), or with a list or file missing or changed, the sweep goes on with the last copy, the model's picks and the found boards, and every run prints one line that says so. The Parquet files are read by range with a vendored reader (`hyparquet` 1.33.2, MIT) and ZSTD from `node:zlib`. An EU Lever board is read on the EU API and Greenhouse always on the US API. A country code is compared whole and a country name as whole words.

## 0. With Tenjin, in code

- `scripts/lib/router.mjs` spawns one `tenjin mcp` process per run and calls each row by catalog tool id (`graph.json` `rows.tools` holds the tool ids and their fixed inputs): a free spec first, then the run with `{id, input}`. A fresh offer for every call (an offer pays once), no seller named, no `{query}` route. It saves a paid answer (`fullResultPath`) except where the seller's terms allow immediate use only (the board search), reads every answer through one generic reader (`reads.json`), and ingests it as it lands. Only `fulfilled` delivers; any other status holds that one row with its reason. One retry on a 429 answer, never on another status. Router spend limits and `needs_approval` govern.
- **Board search** (`exa-search`): results are never saved; a job link on a board is confirmed on its employer board; a result on another host has no company, so it goes to `post_review` as a post with its title and the text the search found. The review reads the first 1,000 characters of a post (a page's title comes first, so the title and the company are in them); code keeps the whole text (up to 6,000 characters) on the post and puts it on the job record that the review makes (the start and the end, 2,000 characters, as for a board job), so the check can judge it. The review never copies the text. **X and LinkedIn posts** go through the same `post_review` path: a Haiku step reads the post and makes the job record.
- **Unseen services:** one held or broken need never stops others. A `{query}` need (the careers page finder, the people search) with an unseen service fills its inputs from the spec's Inputs list and is read like any other, or leaves `need_due` when its inputs cannot be filled. Runs take a lock and save each paid answer before its ingest, so a crash does not pay for it again. The one exception is the board search (`exa-search`): the seller's terms allow immediate use only, so its answer is never saved, and a run killed between that payment and the end of that row can pay that one row again. `J route` and `J contacts route` run only when Tenjin is `ready`. With Tenjin ready, there is no model web search.

## 1. Free web searches (without a funded Tenjin, fallback only)

**Ask first:** free web search is only for people without a funded Tenjin (`missing`, `outdated`, `unfunded`) or if they explicitly ask for free-only. Never offer or default to a free manual search when `J tenjin` is `ready`. In an attended turn while `askDue` holds (Tenjin not ready, session ask unanswered), `J search plan`, `J resume set --url`, `J work` (`employer_page`) and `J leave contacts:<key> --reason none_found` return `{ask: "tenjin", moment, hint, question}` before handing out a free path. Ask with AskUserQuestion, then `J tenjin ask-done yes|no`. On yes, follow Tenjin install/funding and hold as `tenjin_setup` for this period; on "Not now", run the free path and do not ask again this session. Unattended turns run the free path and put the hint in the report.

Run one Agent `model: "haiku"` step with the exact queries from `J search plan` (`site:jobs.ashbyhq.com`, `site:job-boards.greenhouse.io`, `site:boards.greenhouse.io`, `site:jobs.lever.co`, `site:x.com "hiring" "<role>"`, plus freelance/contract X, Reddit and marketplace search queries when `profile.freelance` is `also` or `only`) and return raw results in one file for `J ingest <file>`:

```json
{"need":"web_search","query":{"role":"..","place":"..","remote":false,"since":"2026-11-16"},
 "status":"fulfilled",
 "raw":[{"query":"site:jobs.lever.co ...","results":[
   {"url":"https://job-boards.greenhouse.io/acme/jobs/1","title":"..","snippet":".."},
   {"url":"https://www.linkedin.com/jobs/view/1","title":"..","snippet":"..","company":"..","city":"..","remote":false},
   {"url":"https://x.com/someone/status/1","title":"..","snippet":"<the post text from the result>","author":"someone"}]}]}
```

Fill `company`, `place` and `remote` only for job-platform results from the snippet alone (drop platform results with no company; invent nothing). Never fetch platform pages, open X, or search/fetch YC sites yourself.

## 2. Model fallback for an unmapped need (`need_due`)

If Tenjin's `request` tool is unavailable, run `J routed skip <why>` or `J leave need:<kind> --reason no_web_search`. Otherwise state the need in plain words naming no seller (`job_postings`), leaving `needs_approval`, funding, limits and failures to the router. Never resend a need whose router call was already paid. Write one ingest file in the skill's own shape (reading `fullResultPath` if a field is missing), run `J ingest <file>`, then `J search done <kind>`:

```json
{"need":"job_postings","query":{"role":"..","place":"..","remote":false,"since":"2026-11-16"},
 "status":"<the envelope status word, copied exactly>","fullResultPath":"..","cost":"<cost as reported>",
 "postings":[{"title":"","employer":"","employerWebsite":"","city":"","region":"","country":"","remote":false,"postedAt":"2026-11-20T00:00:00Z",
   "employmentType":"","salary":{"min":0,"max":0,"currency":"USD","period":"year"},"applyLinks":[{"url":"","publisher":""}],
   "description":"at most 2000 characters","sourceUrl":""}]}
```

Use `"salary": null` when absent. Reviewed post batches (`post_review`) use the shape below. A post with a posting is `job`; a hiring post with no posting and no contact is `no_fit` with a `reason`; a post that is not a hiring post is `not_hiring`. `J leads mark <url> done|not_interested` covers only a post that you marked `lead`: it records that the person dealt with that lead.

```json
{"need":"hn_hiring_posts","status":"fulfilled","query":{"role":"..","place":"..","remote":false,"since":"2026-11-16"},
 "batch":["<every post link in the batch>"],
 "outcomes":[{"url":"..","outcome":"job|lead|not_hiring|no_fit","reason":"unreadable"}],
 "postings":[],"leads":[]}
```

**Status word rule:** every ingest file uses `fulfilled` for a delivered result. Any other status (`ok`, `unverified`, `running`, `needs_approval`, `needs_input`, `unpaid`, `failed`, `native`) or schema failure or empty list holds that source for the round. Rewrite refused files; never `sed` them. Older routed postings stay only if their board confirms them open (`"posted <date>, still open"`); unconfirmed postings stay `"not confirmed open"` and never enter the apply queue. Searches wait while an unattended apply batch is open.

## Finding the employer's own posting

Jobs found on platforms (LinkedIn, Indeed, Glassdoor, ZipRecruiter, etc.) or X are never automated (`J open` opens them for the person as `open_ready`). Include `employerWebsite` when present. Resolution order:

1. **Apply link (`exact`):** direct Greenhouse, Lever or Ashby apply link.
2. **Board probe (`confirmed`):** code probes up to 3 board slug guesses (max 9 requests) and accepts only an employer-owned board with one job of exactly the same normalized title, the same city (or both remote) and a date within 60 days; anything less stays unresolved, never a near match.
3. **Careers page (`employer_page`):** for reviewed jobs with no match yet, code tries the routed careers-page finder first with Tenjin; otherwise Haiku finds and reads the employer's careers page via web search (code never fetches it) and ingests:
   `{"need":"careers_page","jobKey":"<key>","careersUrl":"https://...","status":"fulfilled","boardLinks":[...],"otherLinks":[...],"listings":[{"title":"..","url":"<application page>","city":"..","remote":false}],"signIn":false}` (plus optional `"linkedinUrl"`).
   Linked boards or matching listings on the employer's own domain (off the deny list) become `confirmed`; deny-listed hosts become `"apply yourself"` (`other_system`); `signIn: true` stops. `reverify` re-reads the page to confirm the listing is still open.

Only `exact` and `confirmed` postings reach the apply queue; all others appear as "apply yourself" with one reason (YC jobs carry their YC link).
