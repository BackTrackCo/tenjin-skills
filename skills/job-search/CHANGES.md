# Changes

## 0.1.0

First release. Job Search finds jobs that fit a person, checks that each is still open, ranks them and prepares the application.

- **Searches:** watched company boards you ask for (Greenhouse, Lever, Ashby), Hacker News hiring threads searched by your role words (only matching comments are reviewed), public Y Combinator job pages (logged out, discovery only), free web searches, and with Tenjin routed searches in code (job postings, board search). Every job is resolved to the employer's own application page; sites whose terms ban automation are never automated.
- **Apply:** through Claude in Chrome, attended with a yes on each application or unattended under your own rules, consents and a dry run first, plus fill-only and open-the-page modes. New writing has its own separate consent.
- **Contacts and events:** hiring managers or team leads for target jobs, with example intros you send and Gmail outreach only to addresses published word for word in hiring posts, plus opt-in tracking of upcoming company events.
- **Safety:** no hook; gates live in `SKILL.md` and code enforces batch locks, URL/host deny lists, upload staging and consents. Your data stays on your computer.
- **Review:** a Haiku check reads each job's own text (the start and the end of the posting, pay from Ashby too), your facts and your note (`J prefs`, at most 200 words, old versions kept). It marks the job fit, possible (one real doubt, named) or no (skipped, with a reason) and scores it; lists show fit before possible. Unattended submits take only a fit job scored 90 or more. The people search uses the titles of the job's own team. Word, pay and job-type rules are gone: say them in the note. Only a named company is dropped in code, on its whole name.
- **Company boards by words:** `J boards add`, `J boards sweep --words <file>` and `J boards read <link>` read company boards for title and place words (with a remote filter that knows the country, a filter on the posting text, a limit for each company and a warning on recruiter boards). The board list comes from a public Stapply data set (`kalil0321/ats-scrapers`, MIT code, CC0 data): its board lists and the daily job file are an index that says which boards have a match, fetched at most one time a day, read by range with a vendored Parquet reader (`hyparquet` 1.33.2, MIT) and ZSTD from `node:zlib`. Each job is read from the employer's own board before you see it. Without ZSTD (Node 20) or with a missing file the sweep goes on with the last copy, the model's picks and the found boards, and says so in one line.
- **One reader:** every routed answer, from any seller, is read by one generic reader by the usual field names (a raw JSON excerpt when a post's text names are unfamiliar); unseen services fill inputs from the spec.

The search sources, the search rounds and the contact rules build on [vraspar/find-jobs](https://github.com/vraspar/find-jobs).
