(() => {
  "use strict";

  // Keep in sync with index.html asset query, RELEASE, and data/version.json.
  const RELEASE = "20261208r4";
  const asset = (path) => `${path}?v=${encodeURIComponent(RELEASE)}`;

  const state = {
    benchmark: null,
    leaderboard: null,
    tools: null,
    lbMode: "config",
    lbBudget: "7200",
    exploreMode: "codes",
    lbParadigm: "all",
    highlightNew: false,
    family: "all",
    search: "",
    selected: null,
    cmpA: null,
    cmpB: null,
    cmpFilter: "all",
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  function fmtTime(t) {
    if (t == null || Number.isNaN(t)) return "—";
    if (t < 1) return `${t.toFixed(3)}s`;
    if (t < 60) return `${t.toFixed(2)}s`;
    if (t < 3600) return `${(t / 60).toFixed(1)}m`;
    return `${(t / 3600).toFixed(2)}h`;
  }

  function fmtNum(n, digits = 1) {
    if (n == null || Number.isNaN(n)) return "—";
    if (Math.abs(n) >= 1000) return n.toFixed(0);
    return Number(n).toFixed(digits);
  }

  function statusBadge(status, timingStatus) {
    const s = (status || "").toLowerCase();
    let badge;
    if (s === "ok") badge = `<span class="status status-ok">OK</span>`;
    else if (s === "timeout") badge = `<span class="status status-timeout">timeout</span>`;
    else if (s === "error" || s === "fail" || s === "failed")
      badge = `<span class="status status-error">${escapeHtml(status)}</span>`;
    else badge = `<span class="status status-other">${escapeHtml(status || "—")}</span>`;
    if (timingStatus === "missing_wall_time") {
      badge += `<span class="status status-missing" title="Time cell blank in appendix table">no wall time</span>`;
    }
    return badge;
  }

  function kindBadge(kind) {
    if (!kind) return "";
    const map = {
      exact: "exact",
      lower: "LB",
      upper: "UB",
      interval: "interval",
      none: "—",
    };
    return `<span class="kind-pill">${escapeHtml(map[kind] || kind)}</span>`;
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function distanceLabel(code) {
    if (code.distance != null) return String(code.distance);
    const lo = code.best_lower;
    const hi = code.best_upper;
    if (lo != null && hi != null) {
      if (lo === hi) return String(lo);
      return `[${lo}, ${hi}]`;
    }
    if (lo != null) return `≥${lo}`;
    if (hi != null) return `≤${hi}`;
    if (code.published_d != null) return `pub ${code.published_d}`;
    if (code.reported_d != null) return `pub ${code.reported_d}`;
    return "?";
  }

  function boundsCaption(code) {
    if (code.distance != null) return "";
    if (code.best_lower == null && code.best_upper == null) return "";
    return "best across all recorded runs";
  }

  function boardForBudget() {
    const boards = state.leaderboard.budgets || {};
    return boards[state.lbBudget] || state.leaderboard;
  }

  function budgetSeconds() {
    return Number(state.lbBudget) || state.leaderboard.primary_budget_s || 7200;
  }

  function configKey(solver, strategy, target) {
    return `${solver}::${strategy || "—"}::${target || "d"}`;
  }

  function parseConfigKey(key) {
    const [solver, strategy, target] = String(key || "").split("::");
    return { solver, strategy, target: target || "d" };
  }

  function configLabel(solver, strategy, target) {
    const t = target && target !== "d" ? ` · ${target}` : "";
    return `${solver} / ${strategy || "—"}${t}`;
  }

  function listComparableConfigs() {
    const seen = new Map();
    for (const code of state.benchmark.codes) {
      for (const r of code.runs) {
        const key = configKey(r.solver, r.strategy, r.target || "d");
        if (!seen.has(key)) {
          seen.set(key, {
            key,
            solver: r.solver,
            strategy: r.strategy,
            target: r.target || "d",
            paradigm: r.paradigm,
            is_new_tool: !!r.is_new_tool,
            label: configLabel(r.solver, r.strategy, r.target || "d"),
          });
        }
      }
    }
    return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label));
  }

  function runForConfig(code, cfg) {
    return code.runs.find(
      (r) =>
        r.solver === cfg.solver &&
        r.strategy === cfg.strategy &&
        (r.target || "d") === (cfg.target || "d")
    );
  }

  function isEligibleSolve(run, budget) {
    if (!run) return false;
    if (run.status !== "ok" || run.result_kind !== "exact") return false;
    if (run.time_s == null || Number.isNaN(run.time_s)) return false;
    return run.time_s <= budget + 1e-9;
  }

  function compareOutcome(runA, runB, budget) {
    const aOk = isEligibleSolve(runA, budget);
    const bOk = isEligibleSolve(runB, budget);
    let edge = "—";
    if (aOk && !bOk) edge = "A only";
    else if (!aOk && bOk) edge = "B only";
    else if (!aOk && !bOk) edge = "neither";
    else if (aOk && bOk) {
      const ta = runA.time_s;
      const tb = runB.time_s;
      if (Math.abs(ta - tb) < 1e-6) edge = "tie";
      else if (ta < tb) edge = "A faster";
      else edge = "B faster";
      // Flag incompatible exact claims (same target)
      if (
        runA.result_value != null &&
        runB.result_value != null &&
        runA.result_value !== runB.result_value &&
        (runA.target || "d") === (runB.target || "d")
      ) {
        edge = "value split";
      }
    }
    return { aOk, bOk, edge };
  }

  function fillCompareSelectors() {
    const configs = listComparableConfigs();
    const aSel = $("#cmpA");
    const bSel = $("#cmpB");
    if (!aSel || !bSel || !configs.length) return;

    const preferred = [
      "maxcdcl::maxsat::d",
      "cd-gurobi::GurobiDist::dZ",
      "cd-m4ri-cc::dist_m4ri_CC::dZ",
      "distqldpc-cc::cc::d",
      "open-wbo::maxsat::d",
    ];
    if (!state.cmpA) {
      state.cmpA = preferred.find((k) => configs.some((c) => c.key === k)) || configs[0].key;
    }
    if (!state.cmpB) {
      state.cmpB =
        preferred.find((k) => k !== state.cmpA && configs.some((c) => c.key === k)) ||
        configs.find((c) => c.key !== state.cmpA)?.key ||
        configs[0].key;
    }

    const opts = configs
      .map(
        (c) =>
          `<option value="${escapeHtml(c.key)}">${escapeHtml(c.label)}${
            c.is_new_tool ? " · new" : ""
          }</option>`
      )
      .join("");
    aSel.innerHTML = opts;
    bSel.innerHTML = opts;
    aSel.value = state.cmpA;
    bSel.value = state.cmpB;
    if (!aSel.value) aSel.value = configs[0].key;
    if (!bSel.value) bSel.value = configs.find((c) => c.key !== aSel.value)?.key || configs[0].key;
    state.cmpA = aSel.value;
    state.cmpB = bSel.value;
  }

  function cmpResultCell(run) {
    if (!run) return "—";
    const value = run.result ?? "—";
    // Keep exact cells compact so B columns stay on-screen on narrow layouts.
    if (run.result_kind === "exact") return `<span title="exact">${escapeHtml(String(value))}</span>`;
    return `${escapeHtml(String(value))} ${kindBadge(run.result_kind)}`;
  }

  function cmpTimeCell(run, ok) {
    if (ok) return fmtTime(run.time_s);
    if (!run) return "—";
    const s = (run.status || "").toLowerCase();
    if (s === "timeout") return `<span class="cmp-miss" title="timeout">t/o</span>`;
    if (s === "error" || s === "fail" || s === "failed") {
      return `<span class="cmp-miss" title="${escapeHtml(run.status)}">err</span>`;
    }
    if (run.timing_status === "missing_wall_time") {
      return `<span class="cmp-miss" title="no wall time">n/a</span>`;
    }
    if (run.time_s != null && !Number.isNaN(run.time_s)) {
      return `<span class="cmp-miss" title="outside eligibility budget">${fmtTime(run.time_s)}</span>`;
    }
    return "—";
  }

  function renderCompare() {
    const summary = $("#cmpSummary");
    const tbody = $("#compareTable tbody");
    if (!summary || !tbody || !state.benchmark) return;

    const cfgA = parseConfigKey(state.cmpA);
    const cfgB = parseConfigKey(state.cmpB);
    const budget = budgetSeconds();

    if (!cfgA.solver || !cfgB.solver) {
      summary.innerHTML = `<span class="chip">Select two tools to compare.</span>`;
      tbody.innerHTML = "";
      return;
    }
    if (state.cmpA === state.cmpB) {
      summary.innerHTML = `<span class="chip">Pick two different configurations.</span>`;
      tbody.innerHTML = "";
      return;
    }

    const rows = [];
    let aOnly = 0;
    let bOnly = 0;
    let both = 0;
    let neither = 0;
    let aFaster = 0;
    let bFaster = 0;
    let ties = 0;
    let splits = 0;

    for (const code of state.benchmark.codes) {
      const runA = runForConfig(code, cfgA);
      const runB = runForConfig(code, cfgB);
      const { aOk, bOk, edge } = compareOutcome(runA, runB, budget);
      if (edge === "A only") aOnly += 1;
      else if (edge === "B only") bOnly += 1;
      else if (edge === "neither") neither += 1;
      else if (edge === "A faster") {
        both += 1;
        aFaster += 1;
      } else if (edge === "B faster") {
        both += 1;
        bFaster += 1;
      } else if (edge === "tie") {
        both += 1;
        ties += 1;
      } else if (edge === "value split") {
        both += 1;
        splits += 1;
      }

      rows.push({
        stem: code.stem,
        family: code.family,
        runA,
        runB,
        aOk,
        bOk,
        edge,
      });
    }

    summary.innerHTML = [
      `<span class="chip cmp-a">A ${escapeHtml(configLabel(cfgA.solver, cfgA.strategy, cfgA.target))}</span>`,
      `<span class="chip cmp-b">B ${escapeHtml(configLabel(cfgB.solver, cfgB.strategy, cfgB.target))}</span>`,
      `<span class="chip">budget ${budget}s</span>`,
      `<span class="chip cmp-a">A only ${aOnly}</span>`,
      `<span class="chip cmp-b">B only ${bOnly}</span>`,
      `<span class="chip cmp-tie">both ${both}</span>`,
      `<span class="chip">neither ${neither}</span>`,
      `<span class="chip cmp-a">A faster ${aFaster}</span>`,
      `<span class="chip cmp-b">B faster ${bFaster}</span>`,
      ties ? `<span class="chip cmp-tie">ties ${ties}</span>` : "",
      splits ? `<span class="chip">value splits ${splits}</span>` : "",
    ]
      .filter(Boolean)
      .join("");

    const filter = state.cmpFilter || "all";
    const visible = rows.filter((r) => {
      if (filter === "all") return true;
      if (filter === "a_only") return r.edge === "A only";
      if (filter === "b_only") return r.edge === "B only";
      if (filter === "both") return r.aOk && r.bOk;
      if (filter === "neither") return r.edge === "neither";
      if (filter === "diff") {
        return (
          r.edge === "A only" ||
          r.edge === "B only" ||
          r.edge === "A faster" ||
          r.edge === "B faster" ||
          r.edge === "value split"
        );
      }
      return true;
    });

    if (!visible.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">No codes match this filter.</td></tr>`;
      return;
    }

    tbody.innerHTML = visible
      .map((r) => {
        const edgeClass =
          r.edge === "A only" || r.edge === "A faster"
            ? "edge-a"
            : r.edge === "B only" || r.edge === "B faster"
              ? "edge-b"
              : r.edge === "value split"
                ? "edge-split"
                : "edge-tie";
        return `<tr data-stem="${escapeHtml(r.stem)}">
          <td><span class="mono">${escapeHtml(r.stem)}</span></td>
          <td>${cmpResultCell(r.runA)}</td>
          <td class="num">${cmpTimeCell(r.runA, r.aOk)}</td>
          <td>${cmpResultCell(r.runB)}</td>
          <td class="num">${cmpTimeCell(r.runB, r.bOk)}</td>
          <td><span class="${edgeClass}">${escapeHtml(r.edge)}</span></td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("tr[data-stem]").forEach((tr) => {
      tr.addEventListener("click", () => {
        state.exploreMode = "codes";
        syncExploreModeButtons();
        state.search = tr.dataset.stem || "";
        $("#exploreSearch").value = state.search;
        renderExplore();
        showCodeDetail(tr.dataset.stem);
        document.getElementById("explore")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  async function loadData() {
    const [benchmark, leaderboard, tools] = await Promise.all([
      fetch(asset("data/benchmark.json")).then((r) => {
        if (!r.ok) throw new Error(`benchmark.json ${r.status}`);
        return r.json();
      }),
      fetch(asset("data/leaderboard.json")).then((r) => {
        if (!r.ok) throw new Error(`leaderboard.json ${r.status}`);
        return r.json();
      }),
      fetch(asset("data/tools.json")).then((r) => {
        if (!r.ok) throw new Error(`tools.json ${r.status}`);
        return r.json();
      }),
    ]);
    state.benchmark = benchmark;
    state.leaderboard = leaderboard;
    state.tools = tools;
    state.lbBudget = String(Math.round(leaderboard.primary_budget_s || 7200));
    const metaRelease = benchmark?.meta?.release_id;
    if (metaRelease && metaRelease !== RELEASE) {
      console.warn(
        `RanQECC asset release ${RELEASE} differs from data release ${metaRelease}; hard-refresh if UI looks stale.`
      );
    }
  }

  function toolMeta(solver) {
    return state.tools?.tools?.[solver] || null;
  }

  function renderToolLinks(solver) {
    const meta = toolMeta(solver);
    if (!meta?.repo) return "";
    return `<div class="tool-links">
      <a class="tool-link" href="${escapeHtml(meta.repo)}" target="_blank" rel="noopener noreferrer">Repository ↗</a>
    </div>`;
  }

  function renderChips() {
    const m = state.benchmark.meta;
    const unresolved = (state.benchmark.unresolved || state.benchmark.challenges || []).length;
    const disagree = m.n_codes_with_disagreements || 0;
    const pub = m.provenance?.published_paper;
    $("#protocolChips").innerHTML = [
      `release ${m.release_id || RELEASE}`,
      `${m.n_codes} codes (extended draft)`,
      pub ? `arXiv snapshot: ${pub.n_codes} codes / ${pub.n_configs} configs` : null,
      `${m.n_configs_joint ?? m.n_configs ?? "—"} joint configs here`,
      `eligibility ${state.lbBudget}s`,
      `${unresolved} unresolved`,
      disagree ? `${disagree} disputed` : null,
    ]
      .filter(Boolean)
      .map((t) => `<span class="chip">${escapeHtml(t)}</span>`)
      .join("");
  }

  function renderBudgetNote() {
    const el = $("#lbBudgetNote");
    if (!el) return;
    const board = boardForBudget();
    if (state.lbBudget === "21600") {
      const q = board.six_hour_qualification || {};
      el.hidden = false;
      el.textContent =
        q.note ||
        "6h view rescores recorded times against 21600s; it is not a uniform six-hour experiment.";
    } else {
      el.hidden = false;
      el.textContent =
        board.budget_interpretation ||
        "2h is the primary protocol from arXiv:2606.12445. Timeouts with blank time cells are marked separately from untested configs.";
    }
  }

  function fillFilters() {
    const paradigms = state.benchmark.meta.paradigms || [];
    const lbSel = $("#lbParadigm");
    lbSel.innerHTML =
      `<option value="all">All</option>` +
      paradigms.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("");

    const families = state.benchmark.meta.families || [];
    const fam = $("#familyFilter");
    fam.innerHTML =
      `<option value="all">All</option>` +
      families.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("");

    const budgetSel = $("#lbBudget");
    if (budgetSel) {
      const budgets = (state.benchmark.meta.budgets_s || [7200, 21600]).map((b) => String(Math.round(b)));
      budgetSel.innerHTML = budgets
        .map((b) => {
          const label = Number(b) >= 3600 ? `${Number(b) / 3600}h (${b}s)` : `${b}s`;
          return `<option value="${escapeHtml(b)}">${escapeHtml(label)}</option>`;
        })
        .join("");
      budgetSel.value = state.lbBudget;
    }

    fillCompareSelectors();
  }

  function currentLbRows() {
    const board = boardForBudget();
    let rows;
    if (state.lbMode === "config") rows = board.by_config || [];
    else if (state.lbMode === "oracle") rows = board.by_best_config_per_instance || [];
    else rows = board.by_sector_dZ_config || [];
    return rows.filter((r) => {
      if (state.lbParadigm !== "all" && r.paradigm !== state.lbParadigm) return false;
      if (state.highlightNew && !r.is_new_tool) return false;
      return true;
    });
  }

  function lbModeLabel() {
    if (state.lbMode === "config") return "config";
    if (state.lbMode === "oracle") return "oracle";
    return "dZ sector";
  }

  function renderLeaderboard() {
    const tbody = $("#leaderboardTable tbody");
    const note = $("#lbViewNote");
    const board = boardForBudget();
    const notes = board.ranking_notes || state.leaderboard.ranking_notes || {};
    if (note) {
      const tip =
        state.lbMode === "config"
          ? notes.by_config
          : state.lbMode === "oracle"
            ? notes.by_best_config_per_instance
            : notes.by_sector_dZ_config;
      note.textContent =
        tip ||
        (state.lbMode === "config"
          ? "Single configuration; full d only; time ≤ budget."
          : state.lbMode === "oracle"
            ? "Best joint-d config per solver per instance (oracle). TropiDist uses t(dX)+t(dZ)."
            : "Sector d_Z only — not full code distance.");
    }

    renderBudgetNote();

    const rows = currentLbRows();
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="muted">No tools match these filters.</td></tr>`;
      drawCactus();
      return;
    }
    tbody.innerHTML = rows
      .map((r) => {
        const rank = r.rank ?? 0;
        let name;
        if (state.lbMode === "config" || state.lbMode === "sector") {
          name = `${escapeHtml(r.solver)} <span class="muted">/${escapeHtml(r.strategy || "—")}</span>`;
        } else {
          name = escapeHtml(r.solver);
          if (r.strategies?.length) {
            name += ` <span class="muted mono">[${escapeHtml(r.strategies.join(", "))}]</span>`;
          }
        }
        const newBadge = r.is_new_tool ? `<span class="badge-new">new</span>` : "";
        const frac = r.solved_frac || 0;
        const target = r.target || (state.lbMode === "sector" ? "dZ" : "d");
        return `<tr data-tool="${escapeHtml(r.solver)}" data-strategy="${escapeHtml(r.strategy || "")}" data-target="${escapeHtml(target)}" data-from-mode="${escapeHtml(state.lbMode)}">
          <td><span class="rank-pill ${rank <= 3 ? "top3" : ""}">${rank}</span></td>
          <td>${name}${newBadge}</td>
          <td>${escapeHtml(r.paradigm || "—")}</td>
          <td class="num">${r.solved}/${r.n_codes}</td>
          <td class="num">${fmtTime(r.median_time_s)}</td>
          <td class="num">${fmtNum(r.par2, 0)}</td>
          <td>
            <div class="coverage" title="${(frac * 100).toFixed(1)}%">
              <div class="coverage-bar"><div class="coverage-fill" style="width:${(frac * 100).toFixed(1)}%"></div></div>
              <span>${Math.round(frac * 100)}%</span>
            </div>
          </td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        state.exploreMode = "tools";
        syncExploreModeButtons();
        state.search = tr.dataset.tool || "";
        $("#exploreSearch").value = state.search;
        renderExplore();
        showToolDetail(tr.dataset.tool, {
          target: tr.dataset.target || (state.lbMode === "sector" ? "dZ" : "d"),
          strategy: tr.dataset.strategy || null,
          fromMode: tr.dataset.fromMode || state.lbMode,
        });
        const exploreBody = $("#exploreTable tbody");
        const first = exploreBody?.querySelector(`tr[data-id="${CSS.escape(tr.dataset.tool)}"]`);
        if (first && exploreBody) {
          exploreBody.querySelectorAll("tr").forEach((x) => x.classList.remove("active"));
          first.classList.add("active");
        }
        document.getElementById("explore").scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    drawCactus();
  }

  function tropidistPairTime(code, budget) {
    const dx = code.runs.filter(
      (r) =>
        r.solver === "tropidist" &&
        r.target === "dX" &&
        r.status === "ok" &&
        r.result_kind === "exact" &&
        r.time_s != null &&
        r.time_s <= budget + 1e-9
    );
    const dz = code.runs.filter(
      (r) =>
        r.solver === "tropidist" &&
        r.target === "dZ" &&
        r.status === "ok" &&
        r.result_kind === "exact" &&
        r.time_s != null &&
        r.time_s <= budget + 1e-9
    );
    if (!dx.length || !dz.length) return null;
    const bestX = dx.reduce((a, b) => (a.time_s < b.time_s ? a : b));
    const bestZ = dz.reduce((a, b) => (a.time_s < b.time_s ? a : b));
    return bestX.time_s + bestZ.time_s;
  }

  function cactusSeries() {
    const budget = budgetSeconds();
    const mode = state.lbMode;
    const chartTitle = $("#cactusTitle");
    const top = currentLbRows().slice(0, 6);

    if (chartTitle) {
      chartTitle.textContent =
        mode === "config"
          ? "Solved-count cactus (filtered top configs, full d)"
          : mode === "sector"
            ? "Solved-count cactus (filtered top d_Z configs)"
            : "Solved-count cactus (filtered oracle tools)";
    }

    return top.map((row, idx) => {
      const times = [];
      for (const code of state.benchmark.codes) {
        if (mode === "oracle" && row.solver === "tropidist") {
          const t = tropidistPairTime(code, budget);
          if (t != null) times.push(t);
          continue;
        }
        const target = mode === "sector" ? "dZ" : "d";
        const ok = code.runs
          .filter((r) => {
            if (r.solver !== row.solver) return false;
            if (r.target !== target) return false;
            if (r.status !== "ok" || r.result_kind !== "exact" || r.time_s == null) return false;
            if (r.timing_status === "missing_wall_time") return false;
            if (r.time_s > budget + 1e-9) return false;
            if ((mode === "config" || mode === "sector") && row.strategy && r.strategy !== row.strategy)
              return false;
            return true;
          })
          .map((r) => r.time_s);
        if (ok.length) times.push(Math.min(...ok));
      }
      times.sort((a, b) => a - b);
      const points = times.map((t, i) => ({ t, n: i + 1 }));
      const name =
        mode === "config" || mode === "sector"
          ? `${row.solver}/${row.strategy || "?"}`
          : row.solver;
      return { name, points, colorIndex: idx };
    });
  }

  function niceLogTicks(logMin, logMax) {
    const candidates = [0.001, 0.01, 0.1, 1, 10, 60, 600, 3600, 7200, 21600];
    const ticks = candidates.filter((t) => {
      const lt = Math.log10(t);
      return lt >= logMin - 1e-9 && lt <= logMax + 1e-9;
    });
    if (!ticks.length) {
      ticks.push(Math.pow(10, logMin), Math.pow(10, logMax));
    }
    return ticks;
  }

  function fmtTick(t) {
    if (t < 1) return t.toString();
    if (t < 60) return `${t}s`;
    if (t < 3600) return `${t / 60}m`;
    return `${t / 3600}h`;
  }

  function drawCactus() {
    const canvas = $("#cactusChart");
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 960;
    const cssH = 360;
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pad = { l: 48, r: 16, t: 44, b: 52 };
    const w = cssW - pad.l - pad.r;
    const h = cssH - pad.t - pad.b;
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = "#030604";
    ctx.fillRect(0, 0, cssW, cssH);

    const series = cactusSeries();
    const maxN = Math.max(1, ...series.map((s) => s.points.length));
    const allT = series.flatMap((s) => s.points.map((p) => p.t));
    const maxT = Math.max(1, ...allT, 1);
    const minT = allT.length ? Math.min(...allT) : 0.001;
    const logMin = Math.log10(Math.max(minT, 1e-3));
    const logMax = Math.log10(maxT);

    const xOf = (t) => pad.l + ((Math.log10(Math.max(t, 1e-3)) - logMin) / (logMax - logMin || 1)) * w;
    const yOf = (n) => pad.t + h - (n / maxN) * h;

    ctx.strokeStyle = "rgba(0,255,65,0.12)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (h * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + w, y);
      ctx.stroke();
    }

    const colors = ["#22d3ee", "#34d399", "#fbbf24", "#f472b6", "#a78bfa", "#fb7185"];
    series.forEach((s, i) => {
      if (!s.points.length) return;
      ctx.strokeStyle = colors[i % colors.length];
      ctx.lineWidth = 2;
      ctx.beginPath();
      s.points.forEach((p, j) => {
        const x = xOf(p.t);
        const y = yOf(p.n);
        if (j === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });

    ctx.fillStyle = "#94b39f";
    ctx.font = "11px JetBrains Mono, monospace";
    ctx.fillText("0", pad.l - 18, pad.t + h + 4);
    ctx.fillText(String(maxN), pad.l - 28, pad.t + 10);
    ctx.fillText("solved", 6, pad.t + h / 2);

    // Numerical time ticks on log axis
    ctx.strokeStyle = "rgba(148, 179, 159, 0.25)";
    niceLogTicks(logMin, logMax).forEach((t) => {
      const x = xOf(t);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + h);
      ctx.stroke();
      ctx.fillStyle = "#94b39f";
      const label = fmtTick(t);
      ctx.fillText(label, x - ctx.measureText(label).width / 2, pad.t + h + 16);
    });
    ctx.fillStyle = "#94b39f";
    ctx.fillText("time (log s)", pad.l + w / 2 - 36, cssH - 8);

    // Wrapped legend
    let lx = pad.l;
    let ly = 14;
    const legendRight = cssW - 8;
    series.forEach((s, i) => {
      const need = ctx.measureText(s.name).width + 28;
      if (lx + need > legendRight) {
        lx = pad.l;
        ly += 14;
      }
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect(lx, ly - 7, 10, 10);
      ctx.fillStyle = "#e6f4ea";
      ctx.fillText(s.name, lx + 14, ly + 2);
      lx += need;
    });
  }

  function renderChallenges() {
    const grid = $("#challengeGrid");
    const list = state.benchmark.unresolved || state.benchmark.challenges || [];
    if (!list.length) {
      grid.innerHTML = `<p class="muted">No unresolved instances in this snapshot.</p>`;
      return;
    }
    grid.innerHTML = list
      .map((c) => {
        const boundBits = [];
        if (c.best_lower != null) boundBits.push(`≥${c.best_lower}`);
        if (c.best_upper != null) boundBits.push(`≤${c.best_upper}`);
        const bound = boundBits.length
          ? `${boundBits.join(" · ")} (all recorded runs)`
          : "no certified bound in table";
        const disputed = c.disagreements?.length
          ? `<div class="challenge-dispute">disputed: ${escapeHtml(
              c.disagreements.map((d) => d.target).join(", ")
            )}</div>`
          : "";
        const cardClass = c.disagreements?.length ? "challenge-card disputed" : "challenge-card";
        return `<article class="${cardClass}" data-stem="${escapeHtml(c.stem)}">
          <h3 class="challenge-stem">${escapeHtml(c.stem)}</h3>
          <p class="challenge-meta">${escapeHtml(c.family)} · n=${c.n ?? "?"} · joint exact ${c.n_solved_configs}</p>
          <div class="challenge-bound">${escapeHtml(bound)} · ${escapeHtml((c.reason || "").replaceAll("_", " "))}</div>
          ${disputed}
        </article>`;
      })
      .join("");

    grid.querySelectorAll(".challenge-card").forEach((card) => {
      card.addEventListener("click", () => {
        state.exploreMode = "codes";
        syncExploreModeButtons();
        state.search = card.dataset.stem;
        $("#exploreSearch").value = state.search;
        renderExplore();
        const row = $(`#exploreTable tbody tr[data-id="${CSS.escape(card.dataset.stem)}"]`);
        if (row) row.click();
        document.getElementById("explore").scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function syncExploreModeButtons() {
    $$("[data-explore-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.exploreMode === state.exploreMode);
    });
    $("#familyFilterWrap").style.display = state.exploreMode === "codes" ? "" : "none";
  }

  function filteredCodes() {
    const q = state.search.trim().toLowerCase();
    return state.benchmark.codes.filter((c) => {
      if (state.family !== "all" && c.family !== state.family) return false;
      if (!q) return true;
      return (
        c.stem.toLowerCase().includes(q) ||
        String(c.distance ?? "").includes(q) ||
        c.family.toLowerCase().includes(q)
      );
    });
  }

  function allToolRows() {
    const board = boardForBudget();
    const bySolver = new Map();
    for (const t of board.by_best_config_per_instance || []) {
      bySolver.set(t.solver, { ...t, detail_kind: "oracle" });
    }
    for (const t of board.by_sector_dZ_config || []) {
      if (!bySolver.has(t.solver)) {
        bySolver.set(t.solver, {
          ...t,
          detail_kind: "sector_dZ",
          note: t.note || "Sector d_Z config only — not in the full-d oracle list.",
        });
      }
    }
    return [...bySolver.values()].sort((a, b) => (a.rank || 99) - (b.rank || 99) || a.solver.localeCompare(b.solver));
  }

  function filteredTools() {
    const q = state.search.trim().toLowerCase();
    return allToolRows().filter((t) => {
      if (!q) return true;
      return (
        t.solver.toLowerCase().includes(q) ||
        (t.paradigm || "").toLowerCase().includes(q)
      );
    });
  }

  function renderExplore() {
    const thead = $("#exploreTable thead");
    const tbody = $("#exploreTable tbody");

    if (state.exploreMode === "codes") {
      thead.innerHTML = `<tr>
        <th>Code</th><th>Family</th><th class="num">n</th><th>d</th><th class="num">Joint exact</th><th>Fastest</th>
      </tr>`;
      const rows = filteredCodes();
      tbody.innerHTML = rows
        .map((c) => {
          const fast = c.best_config
            ? `${escapeHtml(c.best_config.solver)} (${fmtTime(c.best_config.time_s)})`
            : "—";
          const flag = c.disagreements?.length ? `<span class="badge-dispute">disputed</span>` : "";
          const dlab = distanceLabel(c);
          const bnote = boundsCaption(c);
          return `<tr data-id="${escapeHtml(c.stem)}" data-kind="code">
            <td>${escapeHtml(c.stem)}${flag}</td>
            <td>${escapeHtml(c.family)}</td>
            <td class="num">${c.n ?? "—"}</td>
            <td>${escapeHtml(dlab)}${bnote ? ` <span class="muted mono" title="${escapeHtml(bnote)}">*</span>` : ""}</td>
            <td class="num">${c.n_solved_configs}</td>
            <td>${fast}</td>
          </tr>`;
        })
        .join("");
    } else {
      thead.innerHTML = `<tr>
        <th>#</th><th>Tool</th><th>Paradigm</th><th class="num">Solved</th><th class="num">Median t</th><th class="num">Σ pen. time (s)</th>
      </tr>`;
      const rows = filteredTools();
      tbody.innerHTML = rows
        .map(
          (t) => {
            const target = t.target || (t.detail_kind === "sector_dZ" ? "dZ" : "d");
            return `<tr data-id="${escapeHtml(t.solver)}" data-kind="tool" data-target="${escapeHtml(target)}" data-from-mode="${escapeHtml(
              t.detail_kind === "sector_dZ" ? "sector" : "oracle"
            )}" data-strategy="${escapeHtml(t.strategy || "")}">
          <td>${t.rank ?? "—"}</td>
          <td>${escapeHtml(t.solver)}${t.is_new_tool ? '<span class="badge-new">new</span>' : ""}${
            t.detail_kind === "sector_dZ" ? '<span class="badge-sector">dZ</span>' : ""
          }</td>
          <td>${escapeHtml(t.paradigm || "—")}</td>
          <td class="num">${t.solved}/${t.n_codes}</td>
          <td class="num">${fmtTime(t.median_time_s)}</td>
          <td class="num">${fmtNum(t.par2, 0)}</td>
        </tr>`;
          }
        )
        .join("");
    }

    tbody.querySelectorAll("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        tbody.querySelectorAll("tr").forEach((x) => x.classList.remove("active"));
        tr.classList.add("active");
        if (tr.dataset.kind === "code") showCodeDetail(tr.dataset.id);
        else
          showToolDetail(tr.dataset.id, {
            target: tr.dataset.target || "d",
            strategy: tr.dataset.strategy || null,
            fromMode: tr.dataset.fromMode || "oracle",
          });
      });
    });

    if (state.selected) {
      const sel = tbody.querySelector(`tr[data-id="${CSS.escape(state.selected.id)}"]`);
      if (sel) {
        sel.classList.add("active");
      } else {
        $("#detailPanel").innerHTML = `<p class="muted">Select a code or tool to inspect runs.</p>`;
      }
    }
  }

  function showCodeDetail(stem) {
    const code = state.benchmark.codes.find((c) => c.stem === stem);
    if (!code) return;
    state.selected = { kind: "code", id: stem };
    const runs = [...code.runs].sort((a, b) => {
      const ao = a.status === "ok" && a.result_kind === "exact" ? 0 : a.status === "ok" ? 1 : 2;
      const bo = b.status === "ok" && b.result_kind === "exact" ? 0 : b.status === "ok" ? 1 : 2;
      if (ao !== bo) return ao - bo;
      return (a.time_s ?? 1e18) - (b.time_s ?? 1e18);
    });

    const disputeHtml = code.disagreements?.length
      ? `<div class="detail-dispute">
          <strong>Disagreement</strong>
          ${code.disagreements
            .map(
              (d) =>
                `<div class="mono">${escapeHtml(d.target)}: ${escapeHtml(JSON.stringify(d.values))}${
                  d.reason ? ` (${escapeHtml(d.reason)})` : ""
                }</div>`
            )
            .join("")}
        </div>`
      : "";

    const src = code.distance_source ? ` · source ${escapeHtml(code.distance_source)}` : "";
    const may = code.in_may2026_paper_suite
      ? `<span class="chip">in May 2026 arXiv suite</span>`
      : `<span class="chip">extended-draft only</span>`;
    const boundsNote =
      code.distance == null && (code.best_lower != null || code.best_upper != null)
        ? `<p class="detail-sub muted">Bounds below are best across all recorded runs, not the selected eligibility budget.</p>`
        : "";

    $("#detailPanel").innerHTML = `
      <h3 class="detail-title">${escapeHtml(code.stem)}</h3>
      <p class="detail-sub muted">
        ${escapeHtml(code.family)} · n=${code.n ?? "?"} · k=${code.k ?? "?"} · d=${escapeHtml(distanceLabel(code))}${src}
      </p>
      ${boundsNote}
      <div class="detail-stats">
        <span class="chip">${code.n_solved_configs} joint exact</span>
        ${may}
        ${code.best_config ? `<span class="chip">fastest ${escapeHtml(code.best_config.solver)} ${fmtTime(code.best_config.time_s)}</span>` : ""}
        ${code.best_lower != null ? `<span class="chip">LB ≥${code.best_lower}</span>` : ""}
        ${code.best_upper != null ? `<span class="chip">UB ≤${code.best_upper}</span>` : ""}
        ${code.exact_dX_values?.length ? `<span class="chip">dX ${escapeHtml(code.exact_dX_values.join(","))}</span>` : ""}
        ${code.exact_dZ_values?.length ? `<span class="chip">dZ ${escapeHtml(code.exact_dZ_values.join(","))}</span>` : ""}
      </div>
      ${disputeHtml}
      <div class="detail-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Solver</th><th>Strategy</th><th>Target</th><th class="num">Time</th><th>Limit</th><th>Result</th><th>Kind</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${runs
              .map(
                (r) => `<tr>
              <td>${escapeHtml(r.solver)}${r.is_new_tool ? '<span class="badge-new">new</span>' : ""}</td>
              <td>${escapeHtml(r.strategy)}</td>
              <td><span class="target-pill">${escapeHtml(r.target || "d")}</span></td>
              <td class="num">${fmtTime(r.time_s)}</td>
              <td class="num">${r.timeout_budget_s != null ? Math.round(r.timeout_budget_s) + "s" : "—"}</td>
              <td>${escapeHtml(r.result ?? "—")}</td>
              <td>${kindBadge(r.result_kind)}</td>
              <td>${statusBadge(r.status, r.timing_status)}</td>
            </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  }

  function resolveToolRow(solver, opts = {}) {
    const board = boardForBudget();
    const fromMode = opts.fromMode || null;
    const wantTarget = opts.target || null;
    if (fromMode === "sector" || wantTarget === "dZ") {
      const sector = (board.by_sector_dZ_config || []).find(
        (t) =>
          t.solver === solver &&
          (!opts.strategy || t.strategy === opts.strategy)
      ) || (board.by_sector_dZ_config || []).find((t) => t.solver === solver);
      if (sector) {
        return { ...sector, detail_kind: "sector_dZ", view_target: "dZ" };
      }
    }
    if (fromMode === "config" || (wantTarget === "d" && opts.strategy)) {
      const cfg = (board.by_config || []).find(
        (t) =>
          t.solver === solver &&
          (!opts.strategy || t.strategy === opts.strategy)
      );
      if (cfg) return { ...cfg, detail_kind: "config", view_target: "d" };
    }
    const oracle = (board.by_best_config_per_instance || []).find((t) => t.solver === solver);
    if (oracle) return { ...oracle, detail_kind: "oracle", view_target: "d" };
    const sectorFallback = (board.by_sector_dZ_config || []).find((t) => t.solver === solver);
    if (sectorFallback) {
      return { ...sectorFallback, detail_kind: "sector_dZ", view_target: "dZ" };
    }
    return null;
  }

  function showToolDetail(solver, opts = {}) {
    const tool = resolveToolRow(solver, opts);
    if (!tool) return;
    const viewTarget = opts.target || tool.view_target || tool.target || "d";
    const preferStrategy = opts.strategy || tool.strategy || null;
    const fromMode = opts.fromMode || tool.detail_kind || "oracle";
    const sectorView = viewTarget === "dZ" || fromMode === "sector" || tool.detail_kind === "sector_dZ";
    const configView = fromMode === "config" || tool.detail_kind === "config";
    const oracleView = !sectorView && !configView;
    // Config and sector drilldowns are locked to one executable configuration.
    // Only the oracle view may choose across strategies.
    const lockStrategy = !oracleView && !!preferStrategy;
    state.selected = {
      kind: "tool",
      id: solver,
      target: viewTarget,
      strategy: preferStrategy,
      fromMode,
    };
    const budget = budgetSeconds();

    const perCode = state.benchmark.codes
      .map((code) => {
        const runsAll = code.runs.filter((r) => r.solver === solver);
        if (!runsAll.length) {
          return {
            stem: code.stem,
            distance: distanceLabel(code),
            best: null,
            any: {
              status: "untested",
              strategy: lockStrategy ? preferStrategy : "—",
              target: sectorView ? "dZ" : "d",
              time_s: null,
            },
            note: "untested",
          };
        }
        // Full-d oracle for TropiDist only when not opened from the sector/config board.
        if (solver === "tropidist" && oracleView && viewTarget === "d") {
          const pair = tropidistPairTime(code, budget);
          return {
            stem: code.stem,
            distance: distanceLabel(code),
            best: pair != null ? { time_s: pair, strategy: "dX+dZ", status: "ok", target: "d" } : null,
            any: runsAll[0] || null,
            note: pair != null ? "sum" : null,
          };
        }
        const target = sectorView ? "dZ" : viewTarget || "d";
        let runs = runsAll.filter((r) => r.target === target);
        if (lockStrategy) {
          runs = runs.filter((r) => r.strategy === preferStrategy);
        }
        if (!runs.length) {
          return {
            stem: code.stem,
            distance: distanceLabel(code),
            best: null,
            any: {
              status: "untested",
              strategy: lockStrategy ? preferStrategy : "—",
              target,
              time_s: null,
            },
            note: "untested",
          };
        }
        const ok = runs.filter(
          (r) =>
            r.status === "ok" &&
            r.result_kind === "exact" &&
            r.time_s != null &&
            r.timing_status !== "missing_wall_time" &&
            r.time_s <= budget + 1e-9
        );
        const best = ok.length ? ok.reduce((a, b) => (a.time_s < b.time_s ? a : b)) : null;
        const any = best || runs[0] || null;
        return {
          stem: code.stem,
          distance: distanceLabel(code),
          best,
          any,
        };
      })
      .sort((a, b) => {
        const ao = a.best ? 0 : a.any?.status === "untested" ? 2 : 1;
        const bo = b.best ? 0 : b.any?.status === "untested" ? 2 : 1;
        if (ao !== bo) return ao - bo;
        return (a.best?.time_s ?? 1e18) - (b.best?.time_s ?? 1e18);
      });

    const displayName = toolMeta(solver)?.name || solver;
    const noteBits = [];
    if (tool.note) noteBits.push(tool.note);
    if (sectorView) {
      noteBits.push("Detail view locked to sector target d_Z from the selected leaderboard row.");
    } else if (configView && lockStrategy) {
      noteBits.push(`Detail view locked to configuration ${solver}/${preferStrategy}.`);
    }
    const note = noteBits.length
      ? `<p class="detail-sub muted">${escapeHtml(noteBits.join(" "))}</p>`
      : "";
    const rankLabel = sectorView
      ? `dZ-sector rank #${tool.rank}`
      : configView
        ? `config rank #${tool.rank}`
        : `oracle rank #${tool.rank}`;
    $("#detailPanel").innerHTML = `
      <h3 class="detail-title">${escapeHtml(displayName)}</h3>
      <p class="detail-sub muted"><span class="mono">${escapeHtml(solver)}</span> · ${escapeHtml(tool.paradigm || "—")} · ${rankLabel} · eligibility ${budget}s · target ${escapeHtml(viewTarget)}${lockStrategy ? ` · strategy ${escapeHtml(preferStrategy)}` : ""}</p>
      ${note}
      ${renderToolLinks(solver)}
      <div class="detail-stats">
        <span class="chip">${tool.solved}/${tool.n_codes} solved</span>
        <span class="chip">median ${fmtTime(tool.median_time_s)}</span>
        <span class="chip">Σ pen. time ${fmtNum(tool.par2, 0)}s</span>
        <span class="chip">target ${escapeHtml(viewTarget)}</span>
      </div>
      <div class="detail-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Code</th><th>d</th><th>Strategy</th><th>Target</th><th class="num">Time</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${perCode
              .map((row) => {
                const r = row.best || row.any;
                return `<tr>
                  <td>${escapeHtml(row.stem)}</td>
                  <td>${escapeHtml(row.distance)}</td>
                  <td>${escapeHtml(r?.strategy ?? "—")}${row.note ? ` <span class="muted">(${escapeHtml(row.note)})</span>` : ""}</td>
                  <td><span class="target-pill">${escapeHtml(r?.target ?? "—")}</span></td>
                  <td class="num">${fmtTime(r?.time_s)}</td>
                  <td>${statusBadge(r?.status, r?.timing_status)}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>`;
  }

  function renderProvenance() {
    const el = $("#ranProvenance");
    if (!el) return;
    const m = state.benchmark.meta;
    const pub = m.provenance?.published_paper;
    const site = m.provenance?.this_site_dataset;
    const dq = m.data_quality || {};
    const lim = (m.limitations || []).map((x) => `<li>${escapeHtml(x)}</li>`).join("");
    el.innerHTML = `
      <p>
        <strong>Published paper snapshot:</strong>
        ${
          pub
            ? `<a href="${escapeHtml(pub.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(pub.id)}</a>
               (${escapeHtml(pub.snapshot)}; tag <span class="mono">${escapeHtml(pub.artifact_tag)}</span>;
               commit <span class="mono">${escapeHtml((pub.commit || "").slice(0, 7))}</span>) —
               ${pub.n_codes} codes, ${pub.n_configs} configs, ${pub.timeout_s}s timeout.`
            : "arXiv:2606.12445 May 2026 (27 codes / 46 configs)."
        }
      </p>
      <p>
        <strong>This site’s dataset:</strong>
        ${escapeHtml(site?.description || m.source || "extended draft tables")}.
        Currently ${m.n_codes} codes / ${m.n_configs_joint} joint configs
        (${site?.n_codes_overlapping_may2026_suite ?? "?"} overlap the May suite).
        Later tools: <span class="mono">${escapeHtml((site?.later_tools || []).join(", ") || "—")}</span>.
        Release <span class="mono">${escapeHtml(m.release_id || RELEASE)}</span>
        (assets <span class="mono">?v=${escapeHtml(RELEASE)}</span>).
        Extracted ${escapeHtml(m.extracted_on || "?")}.
        ${
          site?.public_archive
            ? `Download tables:
               <a href="${escapeHtml(site.public_archive)}" target="_blank" rel="noopener noreferrer">zip archive</a>
               (SHA-256 <span class="mono">${escapeHtml((site.archive_sha256 || "").slice(0, 12))}…</span>;
               content <span class="mono">${escapeHtml((site.content_sha256 || "").slice(0, 12))}…</span>).
               <a href="${escapeHtml(site.public_manifest || "data/source/MANIFEST.json")}" target="_blank" rel="noopener noreferrer">MANIFEST</a>.`
            : ""
        }
      </p>
      <p>
        Ranking uses single-config full <span class="mono">d</span>; column
        <span class="mono">Σ penalised time (s)</span> is the PAR-2 <em>sum</em> over codes (2×budget if unsolved).
        Bounds shown on codes are best across all recorded runs.
        Timeouts: ${dq.n_timeout ?? "?"} total, of which ${dq.n_timeout_missing_wall_time ?? "?"} lack a wall-time cell;
        ${dq.n_runs_with_21600s_allotment ?? "?"} runs on ${dq.n_codes_with_any_21600s_run ?? "?"} codes have a 21600s allotment.
        Harness:
        <a href="${escapeHtml(m.harness || "https://github.com/guluchen/QDistSAT")}" target="_blank" rel="noopener noreferrer">QDistSAT</a>.
      </p>
      ${lim ? `<ul class="provenance-list muted">${lim}</ul>` : ""}
    `;
  }

  function bindControls() {
    $$("[data-lb-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.lbMode = btn.dataset.lbMode;
        $$("[data-lb-mode]").forEach((b) => b.classList.toggle("active", b === btn));
        renderLeaderboard();
      });
    });

    $("#lbParadigm").addEventListener("change", (e) => {
      state.lbParadigm = e.target.value;
      renderLeaderboard();
    });

    $("#lbNewOnly").addEventListener("change", (e) => {
      state.highlightNew = e.target.checked;
      renderLeaderboard();
    });

    const budgetSel = $("#lbBudget");
    if (budgetSel) {
      budgetSel.addEventListener("change", (e) => {
        state.lbBudget = e.target.value;
        renderChips();
        renderLeaderboard();
        renderCompare();
        if (state.exploreMode === "tools") renderExplore();
        if (state.selected?.kind === "tool") {
          showToolDetail(state.selected.id, {
            target: state.selected.target,
            strategy: state.selected.strategy,
            fromMode: state.selected.fromMode,
          });
        }
      });
    }

    const cmpA = $("#cmpA");
    const cmpB = $("#cmpB");
    const cmpFilter = $("#cmpFilter");
    if (cmpA) {
      cmpA.addEventListener("change", (e) => {
        state.cmpA = e.target.value;
        renderCompare();
      });
    }
    if (cmpB) {
      cmpB.addEventListener("change", (e) => {
        state.cmpB = e.target.value;
        renderCompare();
      });
    }
    if (cmpFilter) {
      cmpFilter.addEventListener("change", (e) => {
        state.cmpFilter = e.target.value;
        renderCompare();
      });
    }

    $$("[data-explore-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.exploreMode = btn.dataset.exploreMode;
        syncExploreModeButtons();
        renderExplore();
      });
    });

    $("#exploreSearch").addEventListener("input", (e) => {
      state.search = e.target.value;
      renderExplore();
    });

    $("#familyFilter").addEventListener("change", (e) => {
      state.family = e.target.value;
      renderExplore();
    });

    window.addEventListener("resize", () => drawCactus());
  }

  async function init() {
    try {
      await loadData();
    } catch (err) {
      $("#protocolChips").innerHTML = `<span class="chip">Failed to load data: ${escapeHtml(err.message)}</span>`;
      console.error(err);
      return;
    }
    // Default active: config
    $$("[data-lb-mode]").forEach((b) => b.classList.toggle("active", b.dataset.lbMode === state.lbMode));
    renderChips();
    fillFilters();
    bindControls();
    syncExploreModeButtons();
    renderLeaderboard();
    renderCompare();
    renderChallenges();
    renderExplore();
    renderProvenance();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
