#!/usr/bin/env python3
"""Parse appendix longtables into scientifically labeled RanQECC JSON."""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
from collections import defaultdict
from datetime import date
from pathlib import Path

TIMEOUT_DEFAULT = 7200.0
BUDGETS = [7200.0, 21600.0]  # 2h primary paper protocol; 6h eligibility rescoring

# Published arXiv:2606.12445 May~2026 snapshot (tag paper-arxiv-2606.12445-may2026).
# Stems use the appendix naming of that snapshot (? → _unknown in table filenames).
MAY2026_PAPER_STEMS = {
    "LP_34_20_2",
    "LP_136_32_4",
    "LP_238_44_6",
    "LP_340_56_8",
    "LP_442_68_10",
    "LP_544_80_12",
    "LP_714_100_unknown",
    "LP_1768_224_unknown",
    "BB_108_8_10",
    "BB_144_12_12",
    "BB_144_14_14",
    "BB_288_12_unknown",
    "BB_360_12_unknown",
    "BB_72_12_6",
    "BB_90_8_10",
    "GB_144_12_8",
    "GB_144_12_12",
    "TN_200_10_10",
    "TN_250_10_15",
    "TN_36_8_3",
    "TN_54_11_4",
    "TN_72_14_4",
    "TN_108_2_12",
    "TN_144_2_13",
    "TN_360_4_unknown",
    "TN_36_8_4",
    "TN_72_8_8",
}

NEW_TOOLS = {
    "distqldpc-cc",
    "distqldpc-maxsat",
    "qubitserf",
    "tropidist",
}

# Sector-only distance tools / strategies (compute d_Z or d_X, not full d)
SECTOR_SOLVERS = {
    "cd-gurobi": "dZ",
    "cd-mip-scip": "dZ",
    "cd-m4ri-cc": "dZ",
    "cd-magma": "dZ",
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
N_RE = re.compile(r"(?:\$)?n=(\d+)(?:\$)?")
SCAN_RE = re.compile(r"scan\s+(?:\$)?d\s*(?:\\leq|<=)\s*(\d+)(?:\$)?")
TIMEOUT_RE = re.compile(r"timeout\s+(\d+)")
STEM_IN_CAPTION_RE = re.compile(r"\\texttt\{([^}]+)\}")
MULTICOL_RE = re.compile(r"\\multicolumn")
FASTEST_RE = re.compile(r"Fastest:\s*(.+?)\s+in\s+([0-9.]+)s", re.I)
COMPLETED_RE = re.compile(r"Completed:\s*(\d+)/(\d+)", re.I)
TIMEOUT_MSG_RE = re.compile(r"timed out after\s+([0-9.]+)\s*s", re.I)
LABEL_RE = re.compile(r"\\label\{tab:bench-([^}]+)\}")


def extract_braced(text: str, command: str):
    """Extract the balanced {...} argument of \\command{...}, handling nesting."""
    token = "\\" + command + "{"
    start = text.find(token)
    if start < 0:
        return None
    i = start + len(token)
    depth = 1
    while i < len(text) and depth:
        ch = text[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        i += 1
    if depth != 0:
        return None
    return text[start + len(token) : i - 1]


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
        return {
            "raw": None,
            "kind": "none",
            "value": None,
            "lower": None,
            "upper": None,
        }
    m = re.fullmatch(r"\[\s*(\d+)\s*,\s*(\d+)\s*\]", text)
    if m:
        lo, hi = int(m.group(1)), int(m.group(2))
        return {
            "raw": text,
            "kind": "interval",
            "value": None,
            "lower": lo,
            "upper": hi,
        }
    m = re.fullmatch(r">=\s*(\d+)", text)
    if m:
        v = int(m.group(1))
        return {"raw": text, "kind": "lower", "value": v, "lower": v, "upper": None}
    m = re.fullmatch(r"<=\s*(\d+)", text)
    if m:
        v = int(m.group(1))
        return {"raw": text, "kind": "upper", "value": v, "lower": None, "upper": v}
    m = re.fullmatch(r"(\d+)", text)
    if m:
        v = int(m.group(1))
        return {"raw": text, "kind": "exact", "value": v, "lower": v, "upper": v}
    return {
        "raw": text,
        "kind": "other",
        "value": None,
        "lower": None,
        "upper": None,
    }


def infer_target(solver: str, strategy: str) -> str:
    s = (strategy or "").strip()
    sl = s.lower()
    if sl in {"dx", "d_x", "x"}:
        return "dX"
    if sl in {"dz", "d_z", "z"}:
        return "dZ"
    if solver in SECTOR_SOLVERS:
        return SECTOR_SOLVERS[solver]
    return "d"


def normalize_status(raw_status: str, time_s, caption_timeout: float):
    """Return status, detail, timeout_budget_s, inferred_limit_from_detail."""
    text = strip_tex(raw_status or "").strip().lower()
    detail = None
    budget = caption_timeout
    inferred_limit = None

    m = TIMEOUT_MSG_RE.search(text)
    if m:
        inferred_limit = float(m.group(1))
        budget = inferred_limit
        detail = text
        return "timeout", detail, budget, inferred_limit

    if text in {"ok", "timeout", "error", "fail", "unknown", "skipped"}:
        status = "fail" if text == "fail" else text
        return status, detail, budget, inferred_limit

    if "timeout" in text or "timed out" in text:
        return "timeout", text or None, budget, inferred_limit
    if "error" in text or "fail" in text:
        return "error", text or None, budget, inferred_limit
    if not text:
        return "unknown", None, budget, inferred_limit
    return "unknown", text, budget, inferred_limit


def classify_timing(time_s, status: str, inferred_limit):
    """recorded wall-clock vs missing cell vs limit inferred only from status text."""
    if time_s is not None:
        return "recorded", time_s
    if status == "timeout" and inferred_limit is not None:
        # Time cell was blank ("-"); status text states the allotted limit.
        return "missing_wall_time", None
    if time_s is None:
        return "missing_wall_time", None
    return "recorded", time_s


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
            reported_d = dpart

    k = None
    if len(parts) >= 4 and parts[1].isdigit() and parts[2].isdigit():
        k = int(parts[2])

    scan_max = None
    m = SCAN_RE.search(caption_body)
    if m:
        scan_max = int(m.group(1))
    timeout = TIMEOUT_DEFAULT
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
    caption_body = extract_braced(text, "caption") or ""
    lm = LABEL_RE.search(text)
    label = lm.group(1) if lm else path.stem

    stem = path.stem
    # Prefer timeout from stripped caption so nested \\textcolor braces do not hide it.
    meta = stem_meta(stem, strip_tex(caption_body) if caption_body else caption_body)
    # Also try raw caption for $n$ / scan patterns that strip_tex may alter
    if meta["timeout_s"] == TIMEOUT_DEFAULT and caption_body:
        mto = TIMEOUT_RE.search(caption_body.replace(r"\,", " "))
        if mto:
            meta["timeout_s"] = float(mto.group(1))
    meta["label"] = label
    meta["in_may2026_paper_suite"] = stem in MAY2026_PAPER_STEMS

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
        if "&" not in line:
            continue
        if line.startswith("\\toprule") or line.startswith("\\midrule") or line.startswith("\\bottomrule"):
            continue
        if "Solver & Strategy" in line:
            continue
        if line.startswith("\\end") or line.startswith("\\begin") or line.startswith("\\caption"):
            continue

        raw_cells = line.split("&")
        if len(raw_cells) < 7:
            continue
        raw_cells[-1] = re.sub(r"\\\\\s*$", "", raw_cells[-1]).strip()
        cells = [c.strip() for c in raw_cells[:7]]
        solver = strip_tex(cells[0])
        strategy = strip_tex(cells[1])
        if not solver or solver.lower() == "solver":
            continue

        is_new = "purple" in cells[0] or solver in NEW_TOOLS
        time_s = parse_optional_number(cells[2])
        vars_n = parse_optional_number(cells[3])
        clauses = parse_optional_number(cells[4])
        result = parse_result(cells[5])
        status, status_detail, run_budget, inferred_limit = normalize_status(
            cells[6], time_s, meta["timeout_s"]
        )
        timing_status, time_s = classify_timing(time_s, status, inferred_limit)
        # If recorded wall time is clearly a long-timeout stop (~6h) but caption
        # defaulted to 2h, promote the run budget.
        if (
            time_s is not None
            and time_s >= 21000
            and run_budget < 21000
            and status == "timeout"
        ):
            run_budget = 21600.0
        target = infer_target(solver, strategy)

        runs.append(
            {
                "solver": solver,
                "strategy": strategy,
                "config": f"{solver}::{strategy}",
                "target": target,
                "time_s": time_s,
                "timing_status": timing_status,
                "vars": vars_n,
                "clauses": clauses,
                "result": result["raw"],
                "result_kind": result["kind"],
                "result_value": result["value"],
                "bound_lower": result["lower"],
                "bound_upper": result["upper"],
                "status": status,
                "status_detail": status_detail,
                "timeout_budget_s": run_budget,
                "is_new_tool": is_new or solver in NEW_TOOLS,
                "is_later_addition": is_new or solver in NEW_TOOLS,
                "paradigm": PARADIGM_BY_SOLVER.get(solver, "Other"),
            }
        )

    return finalize_code(meta, runs, completed, fastest)


def finalize_code(meta, runs, completed, fastest):
    # Exact full-distance claims: target==d, exact OK
    exact_d = sorted(
        {
            r["result_value"]
            for r in runs
            if r["target"] == "d"
            and r["status"] == "ok"
            and r["result_kind"] == "exact"
            and r["result_value"] is not None
        }
    )
    # Sector exacts
    exact_dx = sorted(
        {
            r["result_value"]
            for r in runs
            if r["target"] == "dX"
            and r["status"] == "ok"
            and r["result_kind"] == "exact"
            and r["result_value"] is not None
        }
    )
    exact_dz = sorted(
        {
            r["result_value"]
            for r in runs
            if r["target"] == "dZ"
            and r["status"] == "ok"
            and r["result_kind"] == "exact"
            and r["result_value"] is not None
        }
    )

    # Consensus full d from joint formulations
    distance = None
    distance_source = None
    if exact_d:
        # majority / min unique set — if conflict, mark disputed
        if len(exact_d) == 1:
            distance = exact_d[0]
            distance_source = "joint"
        else:
            distance = None
            distance_source = "disputed_joint"

    # Bounds for full d from joint target only
    best_lower_d = None
    best_upper_d = None
    for r in runs:
        if r["target"] != "d":
            continue
        if r["bound_lower"] is not None:
            best_lower_d = r["bound_lower"] if best_lower_d is None else max(best_lower_d, r["bound_lower"])
        if r["bound_upper"] is not None:
            best_upper_d = r["bound_upper"] if best_upper_d is None else min(best_upper_d, r["bound_upper"])

    # Sector bound aggregation for implied full-d bounds:
    # d >= min(L_X, L_Z) only when both sides have lowers; d <= min(U_X, U_Z) when both have uppers
    lowers_x = [r["bound_lower"] for r in runs if r["target"] == "dX" and r["bound_lower"] is not None]
    lowers_z = [r["bound_lower"] for r in runs if r["target"] == "dZ" and r["bound_lower"] is not None]
    uppers_x = [r["bound_upper"] for r in runs if r["target"] == "dX" and r["bound_upper"] is not None]
    uppers_z = [r["bound_upper"] for r in runs if r["target"] == "dZ" and r["bound_upper"] is not None]
    sector_lower = None
    sector_upper = None
    if lowers_x and lowers_z:
        sector_lower = min(max(lowers_x), max(lowers_z))
    if uppers_x and uppers_z:
        sector_upper = min(min(uppers_x), min(uppers_z))
    # Also: if both sectors have exact values, d = min(dX,dZ)
    if exact_dx and exact_dz and distance is None:
        # use unique mins per side if no conflict within side
        if len(exact_dx) == 1 and len(exact_dz) == 1:
            distance = min(exact_dx[0], exact_dz[0])
            distance_source = "min_sectors"
        elif len(set(exact_dx)) == 1 and len(set(exact_dz)) == 1:
            distance = min(exact_dx[0], exact_dz[0])
            distance_source = "min_sectors"

    if distance is None and isinstance(meta["reported_d"], int) and not meta["unknown"]:
        # published stem parameter only — not established by these runs
        pass

    # Combine bound display for full d
    best_lower = best_lower_d
    best_upper = best_upper_d
    if sector_lower is not None:
        best_lower = sector_lower if best_lower is None else max(best_lower, sector_lower)
    if sector_upper is not None:
        best_upper = sector_upper if best_upper is None else min(best_upper, sector_upper)

    # Disagreements: conflicting exacts on the *same* target, or impossible
    # sector/joint relations. Note d = min(dX, dZ), so dZ > d or dX > d is fine.
    disagreements = []
    by_target_vals = defaultdict(lambda: defaultdict(set))
    for r in runs:
        if r["status"] == "ok" and r["result_kind"] == "exact" and r["result_value"] is not None:
            by_target_vals[r["target"]][r["result_value"]].add(r["config"])
    for target, valmap in by_target_vals.items():
        if len(valmap) > 1:
            disagreements.append(
                {
                    "target": target,
                    "values": {str(k): sorted(v) for k, v in sorted(valmap.items())},
                    "reason": "conflicting_exact_values_same_target",
                }
            )

    if distance is not None and exact_dz:
        for v in exact_dz:
            if v < distance:
                disagreements.append(
                    {
                        "target": "d_vs_dZ",
                        "values": {"d": [str(distance)], "dZ": [str(v)]},
                        "reason": "impossible_sector_below_joint_d",
                    }
                )
                break
    if distance is not None and exact_dx:
        for v in exact_dx:
            if v < distance:
                disagreements.append(
                    {
                        "target": "d_vs_dX",
                        "values": {"d": [str(distance)], "dX": [str(v)]},
                        "reason": "impossible_sector_below_joint_d",
                    }
                )
                break

    ok_joint = [
        r
        for r in runs
        if r["target"] == "d" and r["status"] == "ok" and r["result_kind"] == "exact" and r["time_s"] is not None
    ]
    best_run = min(ok_joint, key=lambda r: r["time_s"]) if ok_joint else None

    # n_solved_configs: exact joint d only (scientific default)
    n_solved_joint = len(ok_joint)

    unknown = meta["unknown"] or distance is None

    return {
        **meta,
        "unknown": unknown,
        "distance": distance,
        "distance_source": distance_source,
        "published_d": meta["reported_d"],
        "best_lower": best_lower,
        "best_upper": best_upper,
        "best_lower_joint": best_lower_d,
        "best_upper_joint": best_upper_d,
        "sector_lower": sector_lower,
        "sector_upper": sector_upper,
        "bounds_scope": "best_across_all_recorded_runs",
        "bounds_note": "Best lower/upper over every recorded run for this code, independent of the selected leaderboard budget.",
        "exact_d_values": exact_d,
        "exact_dX_values": exact_dx,
        "exact_dZ_values": exact_dz,
        "disagreements": disagreements,
        "n_runs": len(runs),
        "n_solved_configs": n_solved_joint,
        "completed_note": completed,
        "fastest_note": fastest,
        "best_config": (
            {
                "solver": best_run["solver"],
                "strategy": best_run["strategy"],
                "config": best_run["config"],
                "target": best_run["target"],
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


def run_eligible(r, budget: float, target: str = "d") -> bool:
    if r["target"] != target:
        return False
    if r["status"] != "ok" or r["result_kind"] != "exact":
        return False
    if r["time_s"] is None:
        return False
    return r["time_s"] <= budget + 1e-9


def tropidist_pair_time(code, budget: float):
    """Require both dX and dZ exact within budget; combined time = sum (sequential)."""
    dx = [
        r
        for r in code["runs"]
        if r["solver"] == "tropidist"
        and r["target"] == "dX"
        and r["status"] == "ok"
        and r["result_kind"] == "exact"
        and r["time_s"] is not None
        and r["time_s"] <= budget + 1e-9
    ]
    dz = [
        r
        for r in code["runs"]
        if r["solver"] == "tropidist"
        and r["target"] == "dZ"
        and r["status"] == "ok"
        and r["result_kind"] == "exact"
        and r["time_s"] is not None
        and r["time_s"] <= budget + 1e-9
    ]
    if not dx or not dz:
        return None
    best_x = min(dx, key=lambda r: r["time_s"])
    best_z = min(dz, key=lambda r: r["time_s"])
    d_full = min(best_x["result_value"], best_z["result_value"])
    return {
        "time_s": best_x["time_s"] + best_z["time_s"],
        "d": d_full,
        "dX": best_x["result_value"],
        "dZ": best_z["result_value"],
    }


def build_leaderboard(codes: list[dict], budget: float) -> dict:
    n_codes = len(codes)
    penalty = 2.0 * budget

    # Config rows: only full-d target configs
    by_config = defaultdict(
        lambda: {
            "solved": 0,
            "attempts": 0,
            "times": [],
            "par2": 0.0,
            "stems_ok": [],
        }
    )
    # Solver rows: best eligible full-d config per instance (oracle across strategies)
    # Plus synthetic tropidist_full portfolio
    solver_times = defaultdict(list)
    solver_stems = defaultdict(set)
    solver_meta = {}

    for code in codes:
        # Track which configs attempted this code
        configs_seen = set()
        for r in code["runs"]:
            if r["target"] != "d":
                continue
            cfg = r["config"]
            configs_seen.add(cfg)
            by_config[cfg]["solver"] = r["solver"]
            by_config[cfg]["strategy"] = r["strategy"]
            by_config[cfg]["paradigm"] = r["paradigm"]
            by_config[cfg]["is_new_tool"] = r["is_new_tool"]
            by_config[cfg]["target"] = "d"
            by_config[cfg]["attempts"] += 1

            if run_eligible(r, budget, "d"):
                by_config[cfg]["solved"] += 1
                by_config[cfg]["times"].append(r["time_s"])
                by_config[cfg]["stems_ok"].append(code["stem"])
                by_config[cfg]["par2"] += r["time_s"]
            else:
                by_config[cfg]["par2"] += penalty

        # Oracle best-per-instance among joint-d configs of each solver
        per_solver_best = {}
        for r in code["runs"]:
            if not run_eligible(r, budget, "d"):
                continue
            sol = r["solver"]
            cur = per_solver_best.get(sol)
            if cur is None or r["time_s"] < cur:
                per_solver_best[sol] = r["time_s"]
            solver_meta[sol] = {
                "paradigm": r["paradigm"],
                "is_new_tool": r["is_new_tool"],
            }

        for sol, t in per_solver_best.items():
            solver_stems[sol].add(code["stem"])
            solver_times[sol].append(t)

        # tropidist combined full-d
        pair = tropidist_pair_time(code, budget)
        if pair:
            solver_stems["tropidist"].add(code["stem"])
            solver_times["tropidist"].append(pair["time_s"])
            solver_meta["tropidist"] = {
                "paradigm": "Tropical / DP",
                "is_new_tool": True,
            }

        # Sector-only leaderboards built separately below

    # Fill PAR-2 for solvers (oracle)
    solver_rows = []
    all_solvers = set(solver_meta) | {r["solver"] for c in codes for r in c["runs"] if r["target"] == "d"}
    # Also include tropidist even if only via pairs
    all_solvers |= {"tropidist"}
    for sol in sorted(all_solvers):
        times = solver_times.get(sol, [])
        stems = solver_stems.get(sol, set())
        # attempts: codes where solver has a joint-d run OR tropidist sectors
        attempted = 0
        par2 = 0.0
        for code in codes:
            if sol == "tropidist":
                pair = tropidist_pair_time(code, budget)
                attempted += 1
                if pair and code["stem"] in stems:
                    par2 += pair["time_s"]
                else:
                    par2 += penalty
            else:
                has = any(r["solver"] == sol and r["target"] == "d" for r in code["runs"])
                if not has:
                    # still penalize if solver appears at all on this code? only joint configs
                    continue
                attempted += 1
                if code["stem"] in stems:
                    # use recorded best time
                    best = min(
                        r["time_s"]
                        for r in code["runs"]
                        if r["solver"] == sol and run_eligible(r, budget, "d")
                    )
                    par2 += best
                else:
                    par2 += penalty

        meta = solver_meta.get(sol, {"paradigm": PARADIGM_BY_SOLVER.get(sol, "Other"), "is_new_tool": sol in NEW_TOOLS})
        strategies = sorted(
            {
                r["strategy"]
                for c in codes
                for r in c["runs"]
                if r["solver"] == sol and r["target"] == "d"
            }
        )
        if sol == "tropidist":
            strategies = ["dX+dZ (sum time)"]
        solver_rows.append(
            {
                "id": sol,
                "kind": "best_config_per_instance",
                "solver": sol,
                "strategy": None,
                "target": "d",
                "paradigm": meta["paradigm"],
                "is_new_tool": meta["is_new_tool"],
                "solved": len(stems),
                "n_codes": n_codes if sol == "tropidist" else (attempted or n_codes),
                "solved_frac": len(stems) / n_codes if n_codes else 0,
                "median_time_s": median_or_none(times),
                "geomean_time_s": geomean_or_none(times),
                "par2": par2 if attempted or sol == "tropidist" else penalty * n_codes,
                "strategies": strategies,
                "note": "Oracle: fastest eligible joint-d configuration per instance"
                if sol != "tropidist"
                else "Full d via min(dX,dZ); runtime = t(dX)+t(dZ); both must finish within budget",
            }
        )

    # Fix n_codes for solvers that only attempt subset — use n_codes suite size for fair compare
    for row in solver_rows:
        row["n_codes"] = n_codes
        row["solved_frac"] = row["solved"] / n_codes if n_codes else 0

    config_rows = []
    for cfg, agg in by_config.items():
        config_rows.append(
            {
                "id": cfg,
                "kind": "config",
                "solver": agg["solver"],
                "strategy": agg["strategy"],
                "target": "d",
                "paradigm": agg["paradigm"],
                "is_new_tool": agg["is_new_tool"],
                "solved": agg["solved"],
                "n_codes": n_codes,
                "solved_frac": agg["solved"] / n_codes if n_codes else 0,
                "median_time_s": median_or_none(agg["times"]),
                "geomean_time_s": geomean_or_none(agg["times"]),
                "par2": agg["par2"],
            }
        )

    # Sector leaderboard (dZ): for codeDistance baselines etc.
    sector_rows = []
    sector_cfg = defaultdict(lambda: {"solved": 0, "times": [], "par2": 0.0, "attempts": 0})
    for code in codes:
        for r in code["runs"]:
            if r["target"] != "dZ":
                continue
            cfg = r["config"]
            sector_cfg[cfg]["solver"] = r["solver"]
            sector_cfg[cfg]["strategy"] = r["strategy"]
            sector_cfg[cfg]["paradigm"] = r["paradigm"]
            sector_cfg[cfg]["is_new_tool"] = r["is_new_tool"]
            sector_cfg[cfg]["attempts"] += 1
            if run_eligible(r, budget, "dZ"):
                sector_cfg[cfg]["solved"] += 1
                sector_cfg[cfg]["times"].append(r["time_s"])
                sector_cfg[cfg]["par2"] += r["time_s"]
            else:
                sector_cfg[cfg]["par2"] += penalty
    for cfg, agg in sector_cfg.items():
        sector_rows.append(
            {
                "id": cfg,
                "kind": "config",
                "solver": agg["solver"],
                "strategy": agg["strategy"],
                "target": "dZ",
                "paradigm": agg["paradigm"],
                "is_new_tool": agg["is_new_tool"],
                "solved": agg["solved"],
                "n_codes": n_codes,
                "solved_frac": agg["solved"] / n_codes if n_codes else 0,
                "median_time_s": median_or_none(agg["times"]),
                "geomean_time_s": geomean_or_none(agg["times"]),
                "par2": agg["par2"],
            }
        )

    def rank_rows(rows):
        rows = sorted(rows, key=lambda r: (-r["solved"], r["par2"], r.get("median_time_s") or 1e18))
        for i, r in enumerate(rows, 1):
            r["rank"] = i
        return rows

    return {
        "budget_s": budget,
        "par2_penalty": penalty,
        "n_codes": n_codes,
        "by_config": rank_rows(config_rows),
        "by_best_config_per_instance": rank_rows(solver_rows),
        "by_sector_dZ_config": rank_rows(sector_rows),
        "ranking_notes": {
            "by_config": "Single executable configuration; target=d only; recorded time_s <= budget.",
            "by_best_config_per_instance": "Oracle over a solver's joint-d strategies per instance; not one measured portfolio.",
            "by_sector_dZ_config": "Sector distance d_Z only; not full d.",
            "tropidist": "Full d counted only when both dX and dZ succeed within budget; time = sum.",
            "par2": "Column values are Σ penalised time (s): sum over codes of solve time or 2×budget.",
        },
    }


def unresolved_instances(codes: list[dict]) -> list[dict]:
    out = []
    for c in codes:
        if c["distance"] is None or c["disagreements"]:
            reason = "disputed" if c["disagreements"] else "unresolved_in_suite"
            if c.get("published_d") is not None and c["distance"] is None and not c["disagreements"]:
                reason = "unsolved_by_included_tools"
            out.append(
                {
                    "stem": c["stem"],
                    "family": c["family"],
                    "n": c["n"],
                    "k": c["k"],
                    "published_d": c.get("published_d"),
                    "distance": c["distance"],
                    "best_lower": c["best_lower"],
                    "best_upper": c["best_upper"],
                    "n_solved_configs": c["n_solved_configs"],
                    "best_config": c["best_config"],
                    "disagreements": c["disagreements"],
                    "reason": reason,
                }
            )
        elif c["n_solved_configs"] == 0:
            out.append(
                {
                    "stem": c["stem"],
                    "family": c["family"],
                    "n": c["n"],
                    "k": c["k"],
                    "published_d": c.get("published_d"),
                    "distance": c["distance"],
                    "best_lower": c["best_lower"],
                    "best_upper": c["best_upper"],
                    "n_solved_configs": 0,
                    "best_config": None,
                    "disagreements": [],
                    "reason": "unsolved_by_included_tools",
                }
            )
    out.sort(key=lambda x: (x["n"] or 0, x["stem"]))
    return out


def load_source_manifest(out_dir: Path) -> dict | None:
    path = out_dir / "source" / "MANIFEST.json"
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def main():
    ap = argparse.ArgumentParser()
    default_tables = Path(__file__).resolve().parents[1] / "data" / "source" / "tables"
    ap.add_argument(
        "--tables",
        type=Path,
        default=default_tables,
        help="Directory of appendix longtables (.tex). Defaults to the published bundled snapshot.",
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
    boards = {str(int(b)): build_leaderboard(codes, b) for b in BUDGETS}
    primary = boards[str(int(TIMEOUT_DEFAULT))]
    unresolved = unresolved_instances(codes)
    source_manifest = load_source_manifest(args.out)
    release_id = None
    release_path = Path(__file__).resolve().parents[1] / "RELEASE"
    if release_path.exists():
        release_id = release_path.read_text(encoding="utf-8").strip() or None
    if source_manifest and not release_id:
        release_id = source_manifest.get("release_id")

    families = sorted({c["family"] for c in codes})
    paradigms = sorted({r["paradigm"] for c in codes for r in c["runs"]})
    n_disagree = sum(1 for c in codes if c["disagreements"])

    all_runs = [r for c in codes for r in c["runs"]]
    n_timeout = sum(1 for r in all_runs if r["status"] == "timeout")
    n_timeout_missing_time = sum(
        1 for r in all_runs if r["status"] == "timeout" and r.get("timing_status") == "missing_wall_time"
    )
    n_budget_6h = sum(1 for r in all_runs if (r.get("timeout_budget_s") or 0) >= 21000)
    n_codes_6h = sum(
        1
        for c in codes
        if any((r.get("timeout_budget_s") or 0) >= 21000 for r in c["runs"])
    )
    n_later_tool_runs = sum(1 for r in all_runs if r.get("is_later_addition"))
    n_may_codes = sum(1 for c in codes if c.get("in_may2026_paper_suite"))

    for bkey, board in boards.items():
        board["par2_definition"] = (
            "Sum over codes of (solve time if eligible else 2×budget). Displayed values are totals, not means."
        )
        board["budget_interpretation"] = (
            "Eligibility rescoring of recorded wall times against this threshold. "
            "Not a claim that every configuration was allotted this limit."
            if bkey == "21600"
            else "Primary protocol used in arXiv:2606.12445 (2 hours per configuration)."
        )
        if bkey == "21600":
            board["six_hour_qualification"] = {
                "uniform_experiment": False,
                "n_runs_with_21600s_allotment": n_budget_6h,
                "n_codes_with_any_21600s_run": n_codes_6h,
                "note": (
                    "The 6h leaderboard re-scores existing table rows whose recorded time_s is ≤21600s. "
                    "Only rows whose caption or status text indicates a 21600s allotment actually received "
                    "six hours; most suite rows were run under a 7200s limit."
                ),
            }

    archive_name = (source_manifest or {}).get("archive")
    site_dataset = {
        "description": (
            "Extended draft appendix longtables (80 codes), including later purple-row tools "
            "not in the May 2026 arXiv snapshot. Bundled as a public immutable snapshot under "
            "apps/ranqecc/data/source/."
        ),
        "release_id": release_id or (source_manifest or {}).get("release_id"),
        "n_codes": len(codes),
        "n_codes_overlapping_may2026_suite": n_may_codes,
        "later_tools": sorted(NEW_TOOLS),
        "n_later_tool_runs": n_later_tool_runs,
        "tables_path": str(args.tables),
        "not_the_arxiv_may2026_snapshot": True,
        "public_archive": (
            f"https://jeffthehouse.github.io/apps/ranqecc/data/source/{archive_name}"
            if archive_name
            else None
        ),
        "public_manifest": "https://jeffthehouse.github.io/apps/ranqecc/data/source/MANIFEST.json",
        "content_sha256": (source_manifest or {}).get("content_sha256"),
        "archive_sha256": (source_manifest or {}).get("archive_sha256"),
        "n_table_files": (source_manifest or {}).get("n_table_files", len(files)),
    }

    benchmark = {
        "meta": {
            "name": "RanQECC",
            "title": "Exact QLDPC Distance Benchmark",
            "release_id": release_id,
            "extracted_on": date.today().isoformat(),
            "harness": "https://github.com/guluchen/QDistSAT",
            "provenance": {
                "published_paper": {
                    "id": "arXiv:2606.12445",
                    "title": "SAT, MaxSAT, and SMT for QLDPC Distance Computation: A Large-Scale Empirical Study",
                    "snapshot": "May 2026 evaluation",
                    "artifact_tag": "paper-arxiv-2606.12445-may2026",
                    "commit": "9fb224b0fa372161fb3933034016bc8dc423a5ab",
                    "n_codes": 27,
                    "n_configs": 46,
                    "timeout_s": 7200,
                    "url": "https://arxiv.org/abs/2606.12445",
                },
                "this_site_dataset": site_dataset,
            },
            "source": (
                "Extended draft appendix tables (80 codes) derived from the arXiv:2606.12445 line of work; "
                "not identical to the published May 2026 27-code / 46-config snapshot. "
                "Source tables are published under apps/ranqecc/data/source/ with content/archive SHA-256."
            ),
            "artifact_tag": release_id or "extended-draft-tables-not-may2026-arxiv-snapshot",
            "n_codes": len(codes),
            "n_configs_joint": len(primary["by_config"]),
            "n_solvers": len(primary["by_best_config_per_instance"]),
            "primary_budget_s": TIMEOUT_DEFAULT,
            "budgets_s": BUDGETS,
            "scan_note": "Many SAT/SMT configs scan weights up to 20 in captions",
            "families": families,
            "paradigms": paradigms,
            "n_codes_with_disagreements": n_disagree,
            "bounds_scope": "best_across_all_recorded_runs",
            "data_quality": {
                "n_runs": len(all_runs),
                "n_timeout": n_timeout,
                "n_timeout_missing_wall_time": n_timeout_missing_time,
                "n_runs_with_21600s_allotment": n_budget_6h,
                "n_codes_with_any_21600s_run": n_codes_6h,
                "timing_status_values": ["recorded", "missing_wall_time"],
                "untested_note": (
                    "A configuration with no row on a code is untested for that code; "
                    "it is distinct from timeout and from missing wall-time cells."
                ),
            },
            "ranking": {
                "primary_view": "by_config",
                "primary_target": "d",
                "eligibility": "status=ok, result_kind=exact, target=d, recorded time_s <= budget",
                "par2": "Σ over codes of (solve time if eligible else 2×budget); displayed totals are sums, not means",
                "tropidist_full_d": "min(dX,dZ) with t=tX+tZ; both within budget",
                "budget_21600": "Eligibility rescoring only — not a uniform six-hour experiment",
            },
            "limitations": [
                "This site parses extended draft appendix tables (80 codes), not the published May 2026 27-code arXiv snapshot alone.",
                "Purple-row tools (distqldpc-cc, distqldpc-maxsat, qubitserf, tropidist) are later additions relative to that snapshot.",
                "The 6h leaderboard rescores recorded times; only a subset of rows were allotted 21600s.",
                "Some timeout rows have blank time cells (timing_status=missing_wall_time); status text may still state the limit.",
                "Displayed distance bounds are best-across-all-recorded-runs, not budget-specific.",
                "Appendix tables are not a fresh re-run dump with full command logs.",
                "Hardware / thread counts are not recorded in the appendix cells.",
                "Matrix files and witness certificates are not bundled in this static site yet.",
            ],
        },
        "codes": codes,
        "unresolved": unresolved,
    }

    # Keep legacy key for older UI bits during transition
    benchmark["challenges"] = unresolved

    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "benchmark.json").write_text(json.dumps(benchmark, indent=2), encoding="utf-8")
    (args.out / "leaderboard.json").write_text(
        json.dumps(
            {
                "primary_budget_s": TIMEOUT_DEFAULT,
                "budgets": boards,
                # convenience aliases for primary budget
                **{k: primary[k] for k in primary},
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    print(f"Wrote {args.out / 'benchmark.json'} ({len(codes)} codes)")
    print(f"Wrote {args.out / 'leaderboard.json'}")
    print(f"Unresolved: {len(unresolved)}; disagreements: {n_disagree}")
    top = primary["by_config"][:5]
    for row in top:
        print(f"  config #{row['rank']} {row['id']}: {row['solved']}/{row['n_codes']}")
    topb = primary["by_best_config_per_instance"][:5]
    print("best-per-instance:")
    for row in topb:
        print(f"  #{row['rank']} {row['solver']}: {row['solved']}/{row['n_codes']}")


if __name__ == "__main__":
    main()
