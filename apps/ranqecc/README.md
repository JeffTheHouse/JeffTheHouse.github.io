# RanQECC

Exact QLDPC distance benchmark & leaderboard for JeffTheHouse GitHub Pages.

## Live URLs (after push to `main`)

- App: https://jeffthehouse.github.io/apps/ranqecc/
- Blue Pill card: https://jeffthehouse.github.io/blue.html
- Red Pill card: https://jeffthehouse.github.io/red.html
- Extended tables archive: https://jeffthehouse.github.io/apps/ranqecc/data/source/ranqecc-extended-tables-20261206r3.zip
- Source MANIFEST: https://jeffthehouse.github.io/apps/ranqecc/data/source/MANIFEST.json

## Releases / cache busting

Bump `RELEASE`, `index.html` `?v=` query strings, and `const RELEASE` in `app.js` together.
JSON fetches use the same release query. Current release: see `RELEASE` and `data/version.json`.

## Contents

| Path | Role |
|------|------|
| `index.html` / `styles.css` / `app.js` | Static frontend |
| `data/benchmark.json` | Per-code appendix runs |
| `data/leaderboard.json` | Solver / config rankings |
| `data/tools.json` | Owner repo links (omit if none) |
| `data/source/tables/` | Immutable 80-code extended longtables |
| `data/source/*.zip` + `MANIFEST.json` | Downloadable archive + SHA-256 |
| `scripts/build_data.py` | Rebuild JSON from bundled (or other) `.tex` tables |

## Refresh benchmark data

```bash
# Default: parse the published bundled snapshot
python3 scripts/build_data.py --out data

# Or point at another tables directory
python3 scripts/build_data.py --tables /path/to/tables --out data
```

## Ranking

1. Exact solved count on full `d` (single config by default)
2. Σ penalised time (PAR-2 sum; unsolved = `2 × budget`)

The May 2026 arXiv snapshot (`paper-arxiv-2606.12445-may2026`, 27 codes / 46 configs) is separate from this 80-code extended draft dataset.
