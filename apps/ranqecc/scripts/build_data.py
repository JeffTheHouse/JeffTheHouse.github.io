#!/usr/bin/env python3
"""Parse appendix longtables into RanQECC JSON payloads."""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
from collections import defaultdict
from pathlib import Path

TIMEOUT_S = 7200.0
PAR2_PENALTY = 2.0 * TIMEOUT_S

NEW_TOOLS = {
    "distqldpc-cc",
    "distqldpc-maxsat",
    "qubitserf",
    "tropidist",
}

PARADIGM_BY_SOLVER = {
    "z3py": "SMT",
    "cvc5": "SMT",
    "minisat22": "CDCL SAT",
    "glucose3": "CDCL SAT",
    "glucose4": "CDCL SAT",
    "glucose42": "CDCL SAT",
    "cadical103": "CDCL SAT",
    "cadical153": "CDCL SAT",
    "cadical195": "CDCL SAT",
    "lingeling": "CDCL SAT",
    "maplesat": "CDCL SAT",
    "mergesat3": "CDCL SAT",
    "minicard": "Native Card SAT",
    "gluecard3": "Native Card SAT",
    "gluecard4": "Native Card SAT",
    "cryptosat": "XOR SAT",
    "rc2-g3": "Core MaxSAT",
    "rc2-g4": "Core MaxSAT",
    "rc2-minisat22": "Core MaxSAT",
    "rc2-cadical195": "Core MaxSAT",
    "rc2-cryptosat": "Core MaxSAT",
    "rc2-glucose42": "Core MaxSAT",
    "cashw-coreplus": "Core MaxSAT",
    "cashw-coreplus-mse22": "Core MaxSAT",
    "evalmaxsat": "Core MaxSAT",
    "maxcdcl": "BnB MaxSAT",
    "open-wbo": "Core MaxSAT",
    "distqldpc": "BnB MaxSAT",
    "distqldpc-cc": "Connected Cluster",
    "distqldpc-maxsat": "BnB MaxSAT",
    "cd-gurobi": "MIP",
    "cd-mip-scip": "MIP",
    "cd-m4ri-cc": "Connected Cluster",
    "cd-magma": "Magma",
    "qubitserf": "Connected Cluster",
    "tropidist": "Tropical / DP",
}

COLOR_RE = re.compile(r"\\textcolor\{[a-zA-Z]+\}\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}")
TEXTT_RE = re.compile(r"\\texttt\{([^{}]+)\}")
CAPTION_RE = re.compile(
    r"\\caption\{(?P<body>.*?)\}\\s*\\\\?\\s*\\label\{tab:bench-(?P<label>[^}]+)\}",
    re.S,
)
CAPTION_ALT_RE = re.compile(
    r"\\caption\{(?P<body>.*?)\}\\s*\\label\{tab:bench-(?P<label>[^}]+)\}",
    re.S,
)
N_RE = re.compile(r"\$n=(\d+)\$")
SCAN_RE = re.compile(r"scan\s+\$d\s*\\leq\s*(\d+)\$")
TIMEOUT_RE = re.compile(r"timeout\s+(\d+)")
STEM_IN_CAPTION_RE = re.compile(r"\\texttt\{([^}]+)\}")
MULTICOL_RE = re.compile(r"\\multicolumn")
FASTEST_RE = re.compile(r"Fastest:\s*(.+?)\s+in\s+([0-9.]+)s", re.I)
COMPLETED_RE = re.compile(r"Completed:\s*(\d+)/(\d+)", re.I)


def strip_tex(s: str) -> str:
    prev = None
    while prev != s:
        prev = s
        s = COLOR_RE.sub(r"\1", s)
    s = TEXTT_RE.sub(r"\1", s)
    s = s.replace(r"\,", " ")
    s = s.replace(r"\textasciitilde{}", "~")
    s = s.replace(r"\geq", ">=")
    s = s.replace(r"\leq", "<=")
    s = s.replace("$", "")
    s = s.replace(r"\_", "_")
    s = re.sub(r"\\[a-zA-Z]+\s*", "", s)
    return s.strip()


def parse_optional_number(raw: str):
    raw = strip_tex(raw).strip()
    if raw in {"", "-", "~", "—", "–"}:
        return None
    raw = raw.replace("~", "")
    try:
        if "." in raw:
            return float(raw)
        return int(raw)
    except ValueError:
        try:
            return float(raw)
        except ValueError:
            return None


def parse_result(raw: str):
    text = strip_tex(raw).strip()
    if text in {"", "-", "—", "–"}:
        return {"raw": None, "kind": "none", "value": None}
    m = re.fullmatch(r">=\s*(\d+)", text)
    if m:
        return {"raw": text, "kind": "lower", "value": int(m.group(1))}
    m = re.fullmatch(r"<=\s*(\d+)", text)
    if m:
        return {"raw": text, "kind": "upper", "value": int(m.group(1))}
    m = re.fullmatch(r"(\d+)", text)
    if m:
        return {"raw": text, "kind": "exact", "value": int(m.group(1))}
    return {"raw": text, "kind": "other", "value": None}


def stem_meta(stem: str, caption_body: str):
    parts = stem.split("_")
    family = parts[0] if parts else "UNK"
    n = None
    m = N_RE.search(caption_body)
    if m:
        n = int(m.group(1))
    elif len(parts) >= 2 and parts[1].isdigit():
        n = int(parts[1])

    unknown = "unknown" in stem.lower() or "?" in strip_tex(caption_body)
    reported_d = None
    if not unknown and len(parts) >= 3:
        dpart = parts[-1]
        if dpart.isdigit():
            reported_d = int(dpart)
        elif "to" in dpart:
            # e.g. 34to48 — keep as range string
            reported_d = dpart

    k = None
    if len(parts) >= 3 and parts[2].isdigit() and parts[2] != str(reported_d):
        # stems like BB_144_12_12 => n,k,d
        if len(parts) >= 4:
            k = int(parts[2]) if parts[2].isdigit() else None
        elif family in {"COLOR", "HGP"} and parts[1].isdigit() and parts[2].isdigit():
            # COLOR_7_1_3 => n,k,d
            k = int(parts[2]) if len(parts) > 3 else int(parts[2]) if False else None

    # Robust k parse for FAMILY_n_k_d
    if len(parts) >= 4 and parts[1].isdigit() and parts[2].isdigit():
        k = int(parts[2])

    scan_max = None
    m = SCAN_RE.search(caption_body)
    if m:
        scan_max = int(m.group(1))
    timeout = TIMEOUT_S
    m = TIMEOUT_RE.search(caption_body)
    if m:
        timeout = float(m.group(1))

    return {
        "stem": stem,
        "family": family,
        "n": n,
        "k": k,
        "reported_d": reported_d,
        "unknown": unknown,
        "scan_max_d": scan_max,
        "timeout_s": timeout,
    }


def parse_table(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    m = CAPTION_RE.search(text) or CAPTION_ALT_RE.search(text)
    if not m:
        # fallback: filename stem
        stem = path.stem
        caption_body = ""
        label = stem
    else:
        caption_body = m.group("body")
        label = m.group("label")
        stem_m = STEM_IN_CAPTION_RE.search(caption_body)
        stem = strip_tex(stem_m.group(1)).replace("?", "unknown") if stem_m else path.stem
        stem = stem.replace("\\_", "_")
        if stem.endswith("_?"):
            stem = stem[:-2] + "_unknown"
        # Prefer file stem for consistency with appendix filenames
        stem = path.stem

    meta = stem_meta(stem, caption_body)
    meta["label"] = label

    runs = []
    fastest = None
    completed = None

    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("%"):
            continue
        if MULTICOL_RE.search(line):
            plain = strip_tex(line)
            cm = COMPLETED_RE.search(plain)
            if cm:
                completed = {"ok": int(cm.group(1)), "total": int(cm.group(2))}
            fm = FASTEST_RE.search(plain)
            if fm:
                fastest = {"label": fm.group(1).strip(), "time_s": float(fm.group(2))}
            continue
        if "&" not in line or line.startswith("\\"):
            # still allow data rows that start without backslash
            if "&" not in line:
                continue
        if line.startswith("\\toprule") or line.startswith("\\midrule") or line.startswith("\\bottomrule"):
            continue
        if "Solver & Strategy" in line:
            continue
        if line.startswith("\\end") or line.startswith("\\begin") or line.startswith("\\caption"):
            continue

        # Data row: cells separated by &
        raw_cells = line.split("&")
        if len(raw_cells) < 7:
            continue
        # drop trailing \\
        raw_cells[-1] = re.sub(r"\\\\\s*$", "", raw_cells[-1]).strip()
        cells = [c.strip() for c in raw_cells[:7]]
        solver = strip_tex(cells[0])
        strategy = strip_tex(cells[1])
        if not solver or solver.lower() == "solver":
            continue

        # Detect color wrapper for new-tool highlighting
        is_new = "purple" in cells[0] or solver in NEW_TOOLS

        time_s = parse_optional_number(cells[2])
        vars_n = parse_optional_number(cells[3])
        clauses = parse_optional_number(cells[4])
        result = parse_result(cells[5])
        status = strip_tex(cells[6]).lower()
        status = status.replace("`", "")
        if status not in {"ok", "timeout", "error", "fail"}:
            # sometimes wrapped leftovers
            if "ok" in status:
                status = "ok"
            elif "timeout" in status:
                status = "timeout"
            else:
                status = status or "unknown"

        runs.append(
            {
                "solver": solver,
                "strategy": strategy,
                "config": f"{solver}::{strategy}",
                "time_s": time_s,
                "vars": vars_n,
                "clauses": clauses,
                "result": result["raw"],
                "result_kind": result["kind"],
                "result_value": result["value"],
                "status": status,
                "is_new_tool": is_new or solver in NEW_TOOLS,
                "paradigm": PARADIGM_BY_SOLVER.get(solver, "Other"),
            }
        )

    # Infer distance from exact OK runs
    exact_vals = sorted(
        {
            r["result_value"]
            for r in runs
            if r["status"] == "ok" and r["result_kind"] == "exact" and r["result_value"] is not None
        }
    )
    distance = None
    if exact_vals:
        distance = exact_vals[0]
        if not isinstance(meta["reported_d"], int):
            meta["reported_d"] = distance
        meta["unknown"] = False
    elif meta["unknown"]:
        distance = None
    elif isinstance(meta["reported_d"], int):
        distance = meta["reported_d"]

    # Best bounds on timeout
    best_lower = None
    best_upper = None
    for r in runs:
        if r["result_kind"] == "lower" and r["result_value"] is not None:
            best_lower = r["result_value"] if best_lower is None else max(best_lower, r["result_value"])
        if r["result_kind"] == "upper" and r["result_value"] is not None:
            best_upper = r["result_value"] if best_upper is None else min(best_upper, r["result_value"])

    ok_runs = [r for r in runs if r["status"] == "ok" and r["time_s"] is not None]
    best_run = min(ok_runs, key=lambda r: r["time_s"]) if ok_runs else None

    return {
        **meta,
        "distance": distance,
        "best_lower": best_lower,
        "best_upper": best_upper,
        "n_runs": len(runs),
        "n_solved_configs": len(ok_runs),
        "completed_note": completed,
        "fastest_note": fastest,
        "best_config": (
            {
                "solver": best_run["solver"],
                "strategy": best_run["strategy"],
                "time_s": best_run["time_s"],
                "result": best_run["result"],
            }
            if best_run
            else None
        ),
        "runs": runs,
    }


def median_or_none(vals):
    return float(statistics.median(vals)) if vals else None


def geomean_or_none(vals):
    vals = [v for v in vals if v is not None and v > 0]
    if not vals:
        return None
    return float(math.exp(sum(math.log(v) for v in vals) / len(vals)))


def build_leaderboard(codes: list[dict], timeout_s: float = TIMEOUT_S) -> list[dict]:
    # Aggregate by config (solver+strategy)
    by_config = defaultdict(lambda: {"solved": 0, "attempts": 0, "times": [], "par2": 0.0, "stems_ok": []})
    by_solver = defaultdict(lambda: {"solved": 0, "attempts": 0, "times": [], "par2": 0.0, "stems_ok": set(), "strategies": set()})

    n_codes = len(codes)
    for code in codes:
        seen_config = set()
        seen_solver = set()
        for r in code["runs"]:
            cfg = r["config"]
            solver = r["solver"]
            by_config[cfg]["attempts"] += 1
            by_config[cfg]["solver"] = solver
            by_config[cfg]["strategy"] = r["strategy"]
            by_config[cfg]["paradigm"] = r["paradigm"]
            by_config[cfg]["is_new_tool"] = r["is_new_tool"]

            by_solver[solver]["attempts"] += 1
            by_solver[solver]["paradigm"] = r["paradigm"]
            by_solver[solver]["is_new_tool"] = r["is_new_tool"]
            by_solver[solver]["strategies"].add(r["strategy"])

            t = r["time_s"]
            ok = r["status"] == "ok" and r["result_kind"] == "exact"
            if ok:
                by_config[cfg]["solved"] += 1
                by_config[cfg]["times"].append(t if t is not None else timeout_s)
                by_config[cfg]["stems_ok"].append(code["stem"])
                by_config[cfg]["par2"] += t if t is not None else PAR2_PENALTY
                if solver not in seen_solver:
                    by_solver[solver]["solved"] += 1  # will fix: count unique stems below
                # unique stem tracking
                by_solver[solver]["stems_ok"].add(code["stem"])
                if t is not None:
                    by_solver[solver]["times"].append(t)
            else:
                by_config[cfg]["par2"] += PAR2_PENALTY

            seen_config.add(cfg)
            seen_solver.add(solver)

        # For solvers that didn't appear? tables are complete so ignore.

    # Recompute solver PAR-2 over codes: for each code take best strategy time if any OK else penalty
    solver_rows = []
    for solver, agg in by_solver.items():
        solved_stems = set(agg["stems_ok"])
        solved = len(solved_stems)
        # per-code best time among strategies
        times = []
        par2 = 0.0
        for code in codes:
            ok_times = [
                r["time_s"]
                for r in code["runs"]
                if r["solver"] == solver and r["status"] == "ok" and r["result_kind"] == "exact" and r["time_s"] is not None
            ]
            if ok_times:
                best = min(ok_times)
                times.append(best)
                par2 += best
            else:
                # did this solver attempt this code?
                attempted = any(r["solver"] == solver for r in code["runs"])
                if attempted:
                    par2 += PAR2_PENALTY
                else:
                    par2 += PAR2_PENALTY
        solver_rows.append(
            {
                "id": solver,
                "kind": "solver",
                "solver": solver,
                "strategy": None,
                "paradigm": agg["paradigm"],
                "is_new_tool": agg["is_new_tool"],
                "solved": solved,
                "n_codes": n_codes,
                "solved_frac": solved / n_codes if n_codes else 0,
                "median_time_s": median_or_none(times),
                "geomean_time_s": geomean_or_none(times),
                "par2": par2,
                "strategies": sorted(agg["strategies"]),
            }
        )

    config_rows = []
    for cfg, agg in by_config.items():
        times = agg["times"]
        config_rows.append(
            {
                "id": cfg,
                "kind": "config",
                "solver": agg["solver"],
                "strategy": agg["strategy"],
                "paradigm": agg["paradigm"],
                "is_new_tool": agg["is_new_tool"],
                "solved": agg["solved"],
                "n_codes": n_codes,
                "solved_frac": agg["solved"] / n_codes if n_codes else 0,
                "median_time_s": median_or_none(times),
                "geomean_time_s": geomean_or_none(times),
                "par2": agg["par2"],
            }
        )

    def rank_rows(rows):
        rows = sorted(rows, key=lambda r: (-r["solved"], r["par2"], r.get("median_time_s") or 1e18))
        for i, r in enumerate(rows, 1):
            r["rank"] = i
        return rows

    return {
        "by_solver": rank_rows(solver_rows),
        "by_config": rank_rows(config_rows),
        "timeout_s": timeout_s,
        "par2_penalty": PAR2_PENALTY,
        "n_codes": n_codes,
    }


def open_challenges(codes: list[dict]) -> list[dict]:
    challenges = []
    for c in codes:
        if c["unknown"] or c["distance"] is None:
            challenges.append(
                {
                    "stem": c["stem"],
                    "family": c["family"],
                    "n": c["n"],
                    "k": c["k"],
                    "best_lower": c["best_lower"],
                    "best_upper": c["best_upper"],
                    "n_solved_configs": c["n_solved_configs"],
                    "best_config": c["best_config"],
                    "reason": "unknown_distance" if c["unknown"] or c["distance"] is None else "hard",
                }
            )
        elif c["n_solved_configs"] == 0:
            challenges.append(
                {
                    "stem": c["stem"],
                    "family": c["family"],
                    "n": c["n"],
                    "k": c["k"],
                    "best_lower": c["best_lower"],
                    "best_upper": c["best_upper"],
                    "n_solved_configs": 0,
                    "best_config": None,
                    "reason": "unsolved",
                }
            )
    challenges.sort(key=lambda x: (x["n"] or 0, x["stem"]))
    return challenges


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--tables",
        type=Path,
        default=Path("/home/reza/SINICA_Server/paper/2606.12445/tables"),
    )
    ap.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "data",
    )
    args = ap.parse_args()

    files = sorted(args.tables.glob("*.tex"))
    if not files:
        raise SystemExit(f"No .tex tables in {args.tables}")

    codes = [parse_table(p) for p in files]
    leaderboard = build_leaderboard(codes)
    challenges = open_challenges(codes)

    families = sorted({c["family"] for c in codes})
    paradigms = sorted({r["paradigm"] for c in codes for r in c["runs"]})

    benchmark = {
        "meta": {
            "name": "RanQECC",
            "title": "Exact QLDPC Distance Benchmark",
            "source": "paper appendix tables (arXiv-style 2606.12445)",
            "n_codes": len(codes),
            "n_configs": len(leaderboard["by_config"]),
            "n_solvers": len(leaderboard["by_solver"]),
            "timeout_s": TIMEOUT_S,
            "scan_note": "SAT/SMT weight scan typically d <= 20 in appendix captions",
            "families": families,
            "paradigms": paradigms,
            "ranking": {
                "primary": "exact solved count",
                "tie_break": "PAR-2 (timeout counts as 2x timeout)",
            },
        },
        "codes": codes,
        "challenges": challenges,
    }

    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "benchmark.json").write_text(json.dumps(benchmark, indent=2), encoding="utf-8")
    (args.out / "leaderboard.json").write_text(json.dumps(leaderboard, indent=2), encoding="utf-8")

    print(f"Wrote {args.out / 'benchmark.json'} ({len(codes)} codes)")
    print(f"Wrote {args.out / 'leaderboard.json'} ({len(leaderboard['by_solver'])} solvers, {len(leaderboard['by_config'])} configs)")
    print(f"Open challenges: {len(challenges)}")
    top = leaderboard["by_solver"][:5]
    for row in top:
        print(f"  #{row['rank']} {row['solver']}: {row['solved']}/{row['n_codes']}  PAR2={row['par2']:.1f}")


if __name__ == "__main__":
    main()
