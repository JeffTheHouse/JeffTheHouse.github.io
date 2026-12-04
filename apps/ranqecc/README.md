# RanQECC

Exact QLDPC distance benchmark & leaderboard for JeffTheHouse GitHub Pages.

## Live URLs (after push to `main`)

- App: https://jeffthehouse.github.io/apps/ranqecc/
- Blue Pill card: https://jeffthehouse.github.io/blue.html
- Red Pill card: https://jeffthehouse.github.io/red.html

## Contents

| Path | Role |
|------|------|
| `index.html` / `styles.css` / `app.js` | Static frontend |
| `data/benchmark.json` | Per-code appendix runs |
| `data/leaderboard.json` | Solver / config rankings |
| `data/tools.json` | Owner repo links (omit if none) |
| `scripts/build_data.py` | Rebuild JSON from paper `.tex` tables |

## Refresh benchmark data

```bash
python3 scripts/build_data.py \
  --tables /path/to/paper/2606.12445/tables \
  --out data
```

## Ranking

1. Exact solved count  
2. PAR-2 tie-break (timeout = `2 × 7200s`)
