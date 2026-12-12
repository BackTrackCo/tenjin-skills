# hyparquet (vendored)

- Name: hyparquet, a Parquet file reader with no dependency.
- Version: 1.33.2 (MIT, see `LICENSE`).
- Source: the npm package `hyparquet@1.33.2` (`npm pack`), repository https://github.com/hyparam/hyparquet. The tarball's integrity matched `npm view hyparquet@1.33.2 dist.integrity` (`sha512-ShBSTCzDKG+ruyf2LpZ8DkNjYSmMA/VoBiFBQKi3lpQbste0NFGQfrAobgtnqLA+k+WU9dnXYM0wtIxmuid5Cg==`).
- Copied on: 2026-12-01.
- Kept: every `src/*.js` file that `src/index.js` imports (the read path).
- Left out: `src/node.js` (reads local files), `src/types.d.ts`, the `types/` folder, `package.json` and the package README.
- Changed: no code. Three comment lines in `rowgroup.js` and `bloom.js` had an em dash, which `npm run check:dashes` refuses, so each became a plain hyphen.
- Used only by `../../jobindex.mjs`, which loads it on demand and decodes ZSTD pages with `node:zlib`.
