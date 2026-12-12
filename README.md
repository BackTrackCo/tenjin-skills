# Tenjin skills

Agent skills for Tenjin, installed with `npx skills add`.

- [Reddit Scout](#reddit-scout): find Reddit threads you can help with and draft replies.
- [Job Search](#job-search): find, rank and apply to jobs, with your yes on each application.

## Reddit Scout

Find recent Reddit threads you can help with. Scout reads the replies and drafts a comment if there’s something useful to add. You decide what to post.

[![View the Reddit Scout skill](https://img.shields.io/badge/Agent%20Skill-View%20SKILL.md-24292f?logo=github)](skills/reddit-scout/SKILL.md)

### Quickstart

1. **Set up Tenjin.** If you’re new to Tenjin, paste this into Claude Code. [Setup guide](https://github.com/BackTrackCo/tenjin-agent#install)

   ```text
   Install Tenjin from tenjin.sh
   ```

2. **Install Reddit Scout** from your project directory.

   ```sh
   npx skills add BackTrackCo/tenjin-skills \
     --skill reddit-scout -a claude-code
   ```

3. **Try it** in a fresh Claude Code session.

   > Find Reddit threads from the past week about editing video with an agent. Read the replies and draft a short comment for each thread where I could help.

Use `/reddit-scout` to invoke it directly. Give it a topic to discover subreddits, name communities to narrow the search, or paste a thread link to check its replies. You can include a time window, result count, or budget.

For Codex, replace `-a claude-code` with `-a codex`. Tenjin’s Codex integration is experimental. Calls paid through Tenjin follow your spending limits. Connected providers bill their own accounts.

### Example output

The current skill replayed a post and nine replies saved during a live run. [Reddit thread](https://www.reddit.com/r/ClaudeCode/comments/1xvektq/looking_for_help_setting_up_claude_code_for_ai/) · [How we tested Reddit Scout](docs/reddit-search-comparison.md)

```text
1 thread worth joining from the November 14 capture. The open
angle is testing highlight selection against moments the creator
actually wants; existing replies cover tools, signals, and
candidate shortlists.

Looking for Help Setting Up Claude Code for AI Video Editing
· r/ClaudeCode · November 13

Editable comment:

Before paying for a full setup, try marking 3–5 moments you’d
actually use from one recording, with timestamps and why each
works. Give those examples to Claude, then test its shortlist on
a different recording against your own picks. That should help
separate whether it needs a clearer definition of “best” or
whether the transcript/audio signals are missing the on-screen
action.

Reviewed only the supplied post and all nine captured comments.
Posting status is unknown; check before replying.
```

## Job Search

Every day, Job Search reads the public job boards of the companies you watch (Greenhouse, Lever and Ashby), checks and ranks what is new, and tells you what fits. For the ones you like it prepares answers and, through Claude in Chrome, fills the application with you saying yes to each one. It never hides that it is automation and never goes around a CAPTCHA or bot check: it stops and hands that step to you.

[![View the Job Search skill](https://img.shields.io/badge/Agent%20Skill-View%20SKILL.md-24292f?logo=github)](skills/job-search/SKILL.md)

### Install

Claude Code only, for now. Job Search moved to [BackTrackCo/everjobs](https://github.com/BackTrackCo/everjobs) and now installs as a Claude Code plugin. For a fresh install, ask your agent to install the everjobs plugin from the eververb catalog (Claude Code calls it a marketplace), BackTrackCo/eververb, or run `claude plugin install everjobs --marketplace BackTrackCo/eververb`. An install from this branch needs no new command. At the first turn your own message starts after `npx skills update`, the skill asks you first, and on your yes it installs the plugin in its own scope, turns on updates for the eververb catalog, and then removes this copy; "Not now" brings the question back in 7 days. Start a new Claude Code session after that, and run `/everjobs-start`.

Run `/everjobs-start` in Claude Code (or `/everjobs:everjobs-start` if another command already uses `/everjobs-start`). It asks you to share your resume (a file, a link or the text), then one question with a plan it read from your resume and the first note (you approve each application, a search every day, 20 jobs now and then up to 5 in each round, on the employer's own site), with each option's month with Tenjin. "Looks good" confirms it, "As many as possible" removes the number, and "Change something" asks only the part you name. The interval can be any interval from every hour to every 30 days, and the number of positions counts for each round. If you built job skills of your own in Claude Code, it offers once to bring them over: your applied jobs (never applied to twice, with an undo), your rules and your answers. The first search and report follow in the same session: with a funded Tenjin and More job sources on, routed search runs across job boards and company boards; everyone makes one money choice first, with Tenjin ready or not (nothing paid runs before the pick, and a ready Tenjin keeps its install and its settings; when the skill installs Tenjin itself it also turns off Tenjin's hook offers once, if the installed version is new enough for that to leave its request tool working, so Tenjin makes no offers in your other work until you ask your agent to turn them on, while the skill keeps using it for its own searches): pick any of "More job sources", "Hiring managers" and "Better writing", each with its own month at your pace, or none to keep everything free (you add the money once and nothing renews; the amount makes your balance last about 3 months of what you picked, and it counts what is already in your balance), before the free search. Later it asks again at most twice, a week apart, only where your own numbers show that Tenjin's paid sources would add jobs, and says how many. An update of an install from this branch (the `skills` installer) needs Node 22.20 or later, and the skill itself runs on Node 20 or later (the daily job file of the board list needs ZSTD in Node, which Node 20 lacks: there that part turns itself off with one line and the rest works).

### What it does

- **Watched companies, free.** There is no watch-list question and the skill never builds a list itself. When you ask for a company in your own message, by name or with a careers link, its board is added and stays until you remove it. Code reads each listed board every sweep, with no model tokens and no limit on the list. Free search starts with a board sweep, except for freelance-only searches. Apart from that list, the model writes title and place words and runs `J boards sweep`: code finds the company boards that have a match in a public data set from Stapply (`kalil0321/ats-scrapers`, MIT code, CC0 data; fetched at most one time a day, the last good copy kept) and reads each of them live, 10 at a time, so every job comes from the employer's own board with its text and its open state. This needs no Tenjin and no model tokens for the reads.
- **Daily search.** At your search frequency, code reads watched boards, Hacker News "Who is hiring?" (this month's thread queried by your role words via Algolia so only matching comments go to review, plus Firebase job stories) and public Y Combinator job pages (logged out, discovery only). With Tenjin, your Claude session plans each search round from its need (your number for each round, or 50 initially then 10 for each round when unset, minus fit jobs waiting) and runs Haiku slice subagents in waves using the skill's commands: company boards by words, Hacker News, job listings, other job sites, and X and LinkedIn posts through the router (about 0.2¢ to 0.4¢ per paid search, within your spend limits). Planning and checking use some Claude usage. Every search is logged in history, a paid search that was paid and failed (held) is named in the report, and any search requiring approval is never resent. Slice finder scores only sort new jobs so the full check reviews top candidates first in batches while the round still needs fit jobs; they never mark a job fit or enable unattended submits. Without Tenjin, one Haiku step runs free web searches of the three board hosts and X. Code validates shapes, deduplicates, keeps older postings only when confirmed open on their board, and queues only employer-owned postings (direct board apply link or verified careers page); all other postings appear as "apply yourself" with their link. Linkless hiring posts for your kind of role become reach-out leads ("People hiring") with a draft intro. Contacts run only when you ask.
- **Review.** A Haiku subagent reads each job's own text (the whole posting, as the source gave it, from a file that `J review show` writes; a web search result may give only a snippet), your facts and your note, and marks the job fit, possible (one real doubt or two small ones, named) or no (skipped, with a reason). It scores each job and adds warnings. Lists show fit jobs first, then possible ones, each by score. An unattended submit goes only to a fit job scored 90 or more; a possible job always waits for you.
- **Your note.** What you want and refuse is kept as a short note (at most 200 words, old versions kept with their dates; `J prefs`). The check reads it with each job, so a new wish needs no new rule. The only job code drops by your word is a company you name, matched on its whole name.
- **Prepare and write.** Answers come from your profile and saved answers. Free-text answers and messages are written by an Opus subagent from your resume, the job text and your own writing rules. With better writing on and Tenjin ready, a paid writer model writes the round instead (the same prompt and the same result); if it fails or the balance runs out, Opus writes that round and the report says so in one line. The writer follows six default rules, one of them the open-source humanizer guide against AI writing patterns (blader/humanizer, MIT) (`J writing rules` lists them, and you can remove any), and your own rules, which the `writing` skill keeps in one Markdown file that starts empty, with no size limit. You can also share a sample of your own writing once (`J writing sample add`): the writer matches its style (measured traits and a short summary) and takes no fact from it. Emails greet a person by name only when their post or record gives it, and end with your first name.
- **Jobs found on job sites.** With Tenjin, the search finds jobs on LinkedIn, Indeed, Glassdoor and ZipRecruiter through paid job sources. With or without it, it finds hiring posts on X. It never applies on those sites, because their terms ban automated use: it finds the same job on the employer's own site and applies there; the Y Combinator job sites are never opened in the skill's browser or filled either, but code reads their public job pages, logged out, for discovery only (the role page, the company page and the job page, one request at a time, slowly, on paths that YC's robots.txt allows), and each job is then found on the employer's own board like any other; "Just open the pages" and the job-site apply option open the job's page in your own Chrome for you, and the skill does nothing on that site. The skill finds the employer's own posting instead: from an apply link, from a board that code confirms is the employer's and matches the job, or from the employer's careers page. If it cannot, the report says why and gives you the link. Hacker News "Who is hiring?" posts and YC job stories come in through Hacker News's official API only. On any other hiring system the skill reads the live form and applies the same way; it never makes an account, and a form that needs a sign-in stops.
- **Fill only.** Choose fill-only for a job, or with a `fill_only` rule for every job or named companies: the form is filled and read back, nothing is submitted, the tab stays open, and you get one notification. You check it, press submit, and say so.
- **Apply.** A Haiku subagent drives your real Chrome through Claude in Chrome, in parallel with one job per host at a time, on any employer application page except a short deny list of sites whose terms ban automation, only from the sheet you saw. Attended is the default: nothing is submitted without your yes for that job and that sheet. Unattended is opt-in, with your own rules, a recorded consent and a dry run first. New writing in an unattended submit needs its own separate consent: without it, unattended runs only upload your resume and reuse answers you gave or approved before, and anything new waits for your yes.
- **Safety, with no hook.** Job Search's code changes one Claude Code setting, and only after your yes: it turns on auto-update for the eververb marketplace. The one-time move installs the everjobs plugin with Claude Code's own command, which adds the plugin and its marketplace to your settings. In code: a job is handed out only in an open batch, only as the employer's own posting, and the commands that change what a submit may do (rules, consents, the profile, answers, writing approval) are refused while a batch is open. The rest is a rule in the browser subagent's task, because nothing in code sees its clicks. Every consent change and writing approval shows in your next report and in a notification.
- **Rules and lessons.** Your rules (a company to skip, a place, remote, limits and notifications) keep your own words and date. The skill adds lessons only about its own work, and they only make it more careful and expire.
- **Uploads.** Files a form takes (your resume copy, under its own name) live in `~/.tenjin-skills/job-search/uploads/`, apart from the state files. Because Claude in Chrome can upload only from folders the session may read, the skill copies the file into a hidden `.job-search-upload` folder in the session's working folder just before each upload and deletes the copy and the folder right after, on success or failure. It never asks you to grant a folder. If a crash leaves a copy behind, the next apply step removes it, and that exact folder name is the only thing the skill ever touches there. If the working folder cannot be written, the job is filled without the file and the report says so once.
- **Events.** When you say yes, the skill finds coming events (meetups, talks, hackathons, office hours, demo days, recruiting events) by the companies you want to work at, in the next 60 days, near you or online. Code reads public Luma pages and the Y Combinator events page, logged out and slowly, plus a company's own events page; with Tenjin it also searches the web and public X posts. Each event is confirmed on its own page where possible, and you judge nothing: the model only checks that the company is really behind it. The report lists them and one push comes for new ones. The skill never registers for an event; `J events open` opens its page in your Chrome.
- **Notifications.** One line, under 200 characters, when something waits for you. With Remote Control on and both push settings in `/config` turned on ("Push when actions required" and "Push when Claude decides"), it reaches your phone.
- **No default limits.** There is no application cap or usage budget unless you set one as a rule, for example "at most 5 a day". Jobs are prepared and applied in sets of 10, best first, so the first application goes in early. The sets pace the work and never lower the total.

### When a service changes

The Tenjin router picks the service behind each routed search and passes that service's own input fields and answer straight through. Job Search keeps a reader for each service it has seen. A service it has no reader for is filled and read by the usual field names, and a check on the parsed result decides if that worked. No model reads a normal answer.

When the check fails, or the input lacks a field the service requires (found before anything is paid), the loop holds that one search, keeps the paid answer, and writes one repair request. The next Claude Code step is told once, writes a small mapping file (data, never a script), and the loop checks it against the saved answer and stores it. The saved answer is read the next time that search runs, so nothing is paid twice, and later runs use the mapping with no model step. Measured on a changed answer of nine posts, one repair reads about 700 tokens of request, writes about 30 tokens of mapping, and the apply call adds about 150. Limits: an answer that parses but means something else is not detected, a service whose terms allow immediate use only is paid once and not saved, and a run with no Claude Code session holds the broken search until the next session. This works with the router as it answers today: the service's required input fields are read from the spec answer's text. What waits for the router's coming operation calls is reading those fields as data and calling an operation by name.

### Where your data goes

Your resume, profile, rules, saved answers and application records stay in `~/.tenjin-skills/` on your computer. Searches send only search terms (your role and place), through Tenjin. To write, the skill gives your resume, the job text, your answers and your writing rules to a Claude Opus subagent, so they go to your Claude model provider, as all Claude Code work does. Each application sends what the form asks for to that employer. With Remote Control on, the session transcript is stored on Anthropic's servers to sync your devices.

### Credit

The search sources, the search rounds and the contact rules build on [vraspar/find-jobs](https://github.com/vraspar/find-jobs).

### Develop and test

```sh
npm test            # node --test, no dependencies, no network
npm run check:dashes
```

Tests use recorded board responses in `tests/job-search/fixtures/` and a temporary `HOME`; they never touch real settings, state or Tenjin config. The Greenhouse application-questions fixture is hand-built from the documented response shape.
