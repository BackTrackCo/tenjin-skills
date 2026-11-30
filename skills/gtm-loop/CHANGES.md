# Changes

## 0.1.0

First release. GTM Loop finds people who want what you sell, writes the first message in your voice, and sends it after your yes.

- **Finding leads:** posts asking for what you sell on X, Reddit, LinkedIn, Hacker News (free) and the web, plus buyer-fit company and people search. With Tenjin, searches run in code in the background; without it, Hacker News stays free and one Haiku web-search step covers the rest.
- **Deduplication and safety:** one lead per post and one person per identity (linked only on evidence). Opted-out, bounced, already contacted and rule-excluded leads drop before review; a post review flags as giving orders to an AI reader stops.
- **Review and writing:** parallel Haiku batches score fit, intent and timing with a verbatim quote; one Opus call per round drafts first messages from the signal, the offer and your own writing rules, with no style default of its own. Code checks the platform's length limit, links, offer disclosure and no-ask rules.
- **Parked drafts and social replies:** drafts park in a dated Markdown file (`drafts/YYYY-MM-DD.md` or a custom folder) where you edit and tick `send` or `skip`. Approved replies on X, Reddit, LinkedIn or Hacker News open in your own Chrome when you say so, with text on the clipboard; you press send. The skill never fetches, scripts or acts on those sites.
- **Email:** uses your connected Gmail tool only after your yes on the exact address and text, with a code-built footer, verified company-domain addresses only, draft-only handling for Germany, Austria, Canada, Australia and any unknown country, single-use handouts, thread-scoped reply/opt-out tracking and domain suppression. Unattended email and follow-ups are opt-in under your own rules and consent.
- **Generic supplier reader:** code fills inputs from small templates or the spec's own field list and reads answers through one generic reader (passing a compact raw JSON excerpt for unfamiliar list shapes so Haiku review can still read them).
- **Base and installer:** tooling base copied from Job Search (`8f22498`) with its own `~/.tenjin-skills/gtm-loop/` state folder; `skills/writing/SKILL.md` is byte-identical.
