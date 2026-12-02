# Changes

## 0.1.0

First release. Job Search finds jobs that fit a person, checks that each is still open, ranks them and prepares the application.

- **Searches:** watched company boards you ask for (Greenhouse, Lever, Ashby), Hacker News hiring threads, public Y Combinator job pages, free web searches, and with Tenjin routed searches. Every job is resolved to the employer's own application page; sites that ban automation are never automated.
- **Apply:** through Claude in Chrome, attended with your yes on each application or unattended under your own rules, consents and a dry run, plus fill-only and open-the-page modes.
- **Contacts and events:** hiring managers for target jobs, example intros you send, and opt-in tracking of company events.
- **Safety:** gates live in `SKILL.md`, and code enforces batch locks, host deny lists, upload staging and consents. Your data stays on your computer.
- **Review:** a Haiku check reads each job's own text, your facts and your note (`J prefs`, short, old versions kept), and marks the job fit, possible (one real doubt, named) or no (skipped, with a reason). Unattended submits take only a fit job scored 90 or more; in an auto mode any other job asks for your yes. Words in a posting, pay and job type are no longer rules: say them in the note. A company you name is skipped by its whole name ("Meta" matches "Meta Platforms", not "Metabase").
- **Company boards by words:** `J boards add`, `J boards sweep --words <file>` and `J boards read <link>` search company boards by title and place words, with a remote filter that knows the country and a limit for each company. The board list comes from a public data set, fetched at most one time a day, and each job is read from the employer's own board before you see it. If the data is missing, the sweep goes on with the last copy and says so.
- **Search:** with Tenjin, your session plans each search round from the round's need (your period target, or 50 initially then 10 daily when unset, minus fit jobs waiting) and runs Haiku slice subagents in waves across company boards, Hacker News, job listings, X and LinkedIn posts, and other job sites (`J search facts`, `J search paid`, `J search mark`). Each search gets a history entry. Slice finder scores sort new jobs for the full check (`J work --check <n>`: with no count none is handed out and one hint line says so), which runs in batches while the round still needs fit jobs; finder scores never mark a job fit or open unattended submits. Planning and checking use some Claude usage; paid searches cost about 0.2¢ to 0.4¢ each. Sweeps over 13,000 boards stop before reading unless `--past-limit` is passed.
- **One reader:** every routed answer is read by one generic reader; unseen services fill inputs from the spec.

The search sources, the search rounds and the contact rules build on [vraspar/find-jobs](https://github.com/vraspar/find-jobs).
