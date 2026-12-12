# humanizer (vendored)

- Name: humanizer, a writing guide against the patterns of AI-written text (a Claude Code skill).
- Version: 4.0.0 (MIT, see `LICENSE`).
- Source: https://github.com/blader/humanizer at the commit a32f24407364c74c812b43c15926d638bee1e072 (committed 2026-11-19).
- Copied on: 2026-12-08.
- Files: `humanizer.md` is the upstream `SKILL.md` at that commit, and `LICENSE` is the upstream `LICENSE` at that commit. Both are copied byte for byte.
- SHA-256 of `humanizer.md`: 3013910ef5433dab12f0d2b86d9cf9e3421a253ef986518a68ef07aa29629bdc
- SHA-256 of `LICENSE`: 4ac4810254ab36d45419141aeb8e69bf50652cfafe5b2dab947d06d44e5cbf96
- Changed: nothing. `SKILL.md` was renamed to `humanizer.md`, so that no tool that looks for `SKILL.md` files can take it for another skill.
- The guide holds two em dashes (the rule against them and its example), so `npm run check:dashes` and the em dash test skip this one file.
- Used only by `../../writing.mjs`, as the `humanizer` default writing rule.
- A later version is a new change: copy the new commit's files, update this file and the hashes, and run the writer side-by-side test again.
