# Notices of third-party material

The job-search skill uses the material below. Each project is MIT licensed. For each one: where it comes from, the version and commit, what the skill uses and where, the copyright line as upstream has it, and the permission notice copied from the upstream `LICENSE` file at that commit.

## humanizer

- Project: humanizer, by blader. https://github.com/blader/humanizer
- Version: 4.0.0, at the commit a32f24407364c74c812b43c15926d638bee1e072.
- Used: the whole guide, copied byte for byte, as `scripts/lib/vendor/humanizer/humanizer.md` (with its `LICENSE` and a `README.md` in the same folder). `scripts/lib/writing.mjs` puts it in every writer prompt as the removable default `humanizer`.
- Copyright line: Copyright (c) 2025 Siqi Chen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## career-ops

- Project: career-ops, from the career-ops-hq organization. https://github.com/career-ops-hq/career-ops
- Version: no release; the commit 04a49be0afdbb5a3225b394f99efaa0b780f7877.
- Used: code in `scripts/lib/style.mjs`, copied from `writing-profile.mjs` at that commit (the patterns and the functions that count words, sentences, contractions and uses of "I" in a writing sample), changed as the header of that file says. The eight fields of the style summary in `scripts/lib/writing.mjs` follow the shape of the `## Writing Style` block of `modes/_writing.md`; the summary prompt and the fixed sentence are our own words. Also the wording of some default writing rules in `scripts/lib/writing.mjs`, with no other file copied. `point_first` draws on `modes/contacto.md` and `modes/cover.md`. `job_words` draws on the shared cliche list in `modes/_writing.md` and on `modes/cover.md` and `modes/email.md`. `one_ask` draws on `modes/email.md`. One sentence of `fit_not_gaps` draws on `modes/auto-pipeline.md`, and one sentence of the fixed fact rule draws on `modes/apply.md`.
- Copyright line: Copyright (c) 2026 Santiago Fernández de Valderrama

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## hyparquet

- Project: hyparquet, a Parquet file reader with no dependency. https://github.com/hyparam/hyparquet
- Version: 1.33.2, from the npm package `hyparquet@1.33.2`. The package has no commit pin in its notes; see `scripts/lib/vendor/hyparquet/README.md` for the integrity hash of the tarball.
- Used: the read path of the source files, as `scripts/lib/vendor/hyparquet/` (with its `LICENSE`). `scripts/lib/jobindex.mjs` loads it on demand.
- Copyright line: none upstream either. The `LICENSE` file of hyparquet 1.33.2 (in the repository at the tag v1.33.2 and in the npm package) has the title "The MIT License (MIT)" and no copyright line. The `author` field of its `package.json` at 1.33.2 reads `{"name": "Hyperparam"}`; the package is published from https://github.com/hyparam/hyparquet.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
