(() => {
  "use strict";

  const state = {
    benchmark: null,
    leaderboard: null,
    tools: null,
    lbMode: "solver",
    exploreMode: "codes",
    lbParadigm: "all",
    highlightNew: false,
    family: "all",
    search: "",
    selected: null,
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

  function statusBadge(status) {
    const s = (status || "").toLowerCase();
    if (s === "ok") return `<span class="status status-ok">OK</span>`;
    if (s === "timeout") return `<span class="status status-timeout">timeout</span>`;
    return `<span class="status status-other">${escapeHtml(status || "—")}</span>`;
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
    if (code.reported_d != null) return String(code.reported_d);
    const lo = code.best_lower;
    const hi = code.best_upper;
    if (lo != null && hi != null) return `≥${lo} / ≤${hi}`;
    if (lo != null) return `≥${lo}`;
    if (hi != null) return `≤${hi}`;
    return "?";
  }

  async function loadData() {
    const [benchmark, leaderboard, tools] = await Promise.all([
      fetch("data/benchmark.json").then((r) => {
        if (!r.ok) throw new Error(`benchmark.json ${r.status}`);
        return r.json();
      }),
      fetch("data/leaderboard.json").then((r) => {
        if (!r.ok) throw new Error(`leaderboard.json ${r.status}`);
        return r.json();
      }),
      fetch("data/tools.json").then((r) => {
        if (!r.ok) throw new Error(`tools.json ${r.status}`);
        return r.json();
      }),
    ]);
    state.benchmark = benchmark;
    state.leaderboard = leaderboard;
    state.tools = tools;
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
    const unknown = state.benchmark.challenges.length;
    $("#protocolChips").innerHTML = [
      `${m.n_codes} codes`,
      `${m.n_solvers} solvers`,
      `${m.n_configs} configs`,
      `${m.timeout_s}s timeout`,
      `${unknown} open challenges`,
    ]
      .map((t) => `<span class="chip">${escapeHtml(t)}</span>`)
      .join("");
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
  }

  function currentLbRows() {
    const rows =
      state.lbMode === "config"
        ? state.leaderboard.by_config
        : state.leaderboard.by_solver;
    return rows.filter((r) => {
      if (state.lbParadigm !== "all" && r.paradigm !== state.lbParadigm) return false;
      if (state.highlightNew && !r.is_new_tool) return false;
      return true;
    });
  }

  function renderLeaderboard() {
    const tbody = $("#leaderboardTable tbody");
    const rows = currentLbRows();
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="muted">No tools match these filters.</td></tr>`;
      drawCactus();
      return;
    }
    tbody.innerHTML = rows
      .map((r, idx) => {
        const rank = idx + 1;
        const name =
          state.lbMode === "config"
            ? `${escapeHtml(r.solver)} <span class="muted">/${escapeHtml(r.strategy)}</span>`
            : escapeHtml(r.solver);
        const newBadge =
          state.highlightNew && r.is_new_tool
            ? `<span class="badge-new">new</span>`
            : r.is_new_tool
              ? `<span class="badge-new">new</span>`
              : "";
        const frac = r.solved_frac || 0;
        return `<tr data-tool="${escapeHtml(r.solver)}" data-strategy="${escapeHtml(r.strategy || "")}">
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
        const first = $(`#exploreTable tbody tr[data-id="${CSS.escape(tr.dataset.tool)}"]`);
        if (first) first.click();
        document.getElementById("explore").scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    drawCactus();
  }

  function cactusSeries() {
    // Top 6 solvers by solved count; build cumulative solves vs time
    const top = state.leaderboard.by_solver.slice(0, 6);
    return top.map((row) => {
      const times = [];
      for (const code of state.benchmark.codes) {
        const ok = code.runs
          .filter(
            (r) =>
              r.solver === row.solver &&
              r.status === "ok" &&
              r.result_kind === "exact" &&
              r.time_s != null
          )
          .map((r) => r.time_s);
        if (ok.length) times.push(Math.min(...ok));
      }
      times.sort((a, b) => a - b);
      const points = times.map((t, i) => ({ t, n: i + 1 }));
      return { name: row.solver, points, colorIndex: row.rank - 1 };
    });
  }

  function drawCactus() {
    const canvas = $("#cactusChart");
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 960;
    const cssH = 320;
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pad = { l: 44, r: 16, t: 18, b: 36 };
    const w = cssW - pad.l - pad.r;
    const h = cssH - pad.t - pad.b;
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = "#030604";
    ctx.fillRect(0, 0, cssW, cssH);

    const series = cactusSeries();
    const maxN = Math.max(1, ...series.map((s) => s.points.length));
    const maxT = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.t)), 1);
    const minT = Math.min(...series.flatMap((s) => s.points.map((p) => p.t)).concat([0.001]));
    const logMin = Math.log10(Math.max(minT, 1e-3));
    const logMax = Math.log10(maxT);

    const xOf = (t) => pad.l + ((Math.log10(Math.max(t, 1e-3)) - logMin) / (logMax - logMin || 1)) * w;
    const yOf = (n) => pad.t + h - (n / maxN) * h;

    // grid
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

    // axes labels
    ctx.fillStyle = "#94b39f";
    ctx.font = "11px JetBrains Mono, monospace";
    ctx.fillText("0", pad.l - 18, pad.t + h + 4);
    ctx.fillText(String(maxN), pad.l - 28, pad.t + 10);
    ctx.fillText("time (log s)", pad.l + w / 2 - 30, cssH - 8);
    ctx.fillText("solved", 6, pad.t + h / 2);

    // legend
    let lx = pad.l;
    const ly = 12;
    series.forEach((s, i) => {
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect(lx, ly - 7, 10, 10);
      ctx.fillStyle = "#e6f4ea";
      ctx.fillText(s.name, lx + 14, ly + 2);
      lx += ctx.measureText(s.name).width + 34;
    });
  }

  function renderChallenges() {
    const grid = $("#challengeGrid");
    const list = state.benchmark.challenges;
    if (!list.length) {
      grid.innerHTML = `<p class="muted">No open challenges in this snapshot.</p>`;
      return;
    }
    grid.innerHTML = list
      .map((c) => {
        const code = state.benchmark.codes.find((x) => x.stem === c.stem);
        const boundBits = [];
        if (c.best_lower != null) boundBits.push(`≥${c.best_lower}`);
        if (c.best_upper != null) boundBits.push(`≤${c.best_upper}`);
        const bound = boundBits.length ? boundBits.join(" · ") : "no certified bound in table";
        return `<article class="challenge-card" data-stem="${escapeHtml(c.stem)}">
          <h3 class="challenge-stem">${escapeHtml(c.stem)}</h3>
          <p class="challenge-meta">${escapeHtml(c.family)} · n=${c.n ?? "?"} · solved configs ${c.n_solved_configs}</p>
          <div class="challenge-bound">${escapeHtml(bound)} · ${escapeHtml(c.reason.replaceAll("_", " "))}</div>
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

  function filteredTools() {
    const q = state.search.trim().toLowerCase();
    return state.leaderboard.by_solver.filter((t) => {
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
        <th>Code</th><th>Family</th><th class="num">n</th><th>d</th><th class="num">Solved</th><th>Fastest</th>
      </tr>`;
      const rows = filteredCodes();
      tbody.innerHTML = rows
        .map((c) => {
          const fast = c.best_config
            ? `${escapeHtml(c.best_config.solver)} (${fmtTime(c.best_config.time_s)})`
            : "—";
          return `<tr data-id="${escapeHtml(c.stem)}" data-kind="code">
            <td>${escapeHtml(c.stem)}</td>
            <td>${escapeHtml(c.family)}</td>
            <td class="num">${c.n ?? "—"}</td>
            <td>${escapeHtml(distanceLabel(c))}</td>
            <td class="num">${c.n_solved_configs}/${c.n_runs}</td>
            <td>${fast}</td>
          </tr>`;
        })
        .join("");
    } else {
      thead.innerHTML = `<tr>
        <th>#</th><th>Tool</th><th>Paradigm</th><th class="num">Solved</th><th class="num">Median t</th><th class="num">PAR-2</th>
      </tr>`;
      const rows = filteredTools();
      tbody.innerHTML = rows
        .map((t) => `<tr data-id="${escapeHtml(t.solver)}" data-kind="tool">
          <td>${t.rank}</td>
          <td>${escapeHtml(t.solver)}${t.is_new_tool ? '<span class="badge-new">new</span>' : ""}</td>
          <td>${escapeHtml(t.paradigm || "—")}</td>
          <td class="num">${t.solved}/${t.n_codes}</td>
          <td class="num">${fmtTime(t.median_time_s)}</td>
          <td class="num">${fmtNum(t.par2, 0)}</td>
        </tr>`)
        .join("");
    }

    tbody.querySelectorAll("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        tbody.querySelectorAll("tr").forEach((x) => x.classList.remove("active"));
        tr.classList.add("active");
        if (tr.dataset.kind === "code") showCodeDetail(tr.dataset.id);
        else showToolDetail(tr.dataset.id);
      });
    });

    // Keep selection if still visible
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
      const ao = a.status === "ok" ? 0 : 1;
      const bo = b.status === "ok" ? 0 : 1;
      if (ao !== bo) return ao - bo;
      return (a.time_s ?? 1e18) - (b.time_s ?? 1e18);
    });

    $("#detailPanel").innerHTML = `
      <h3 class="detail-title">${escapeHtml(code.stem)}</h3>
      <p class="detail-sub muted">
        ${escapeHtml(code.family)} · n=${code.n ?? "?"} · k=${code.k ?? "?"} · d=${escapeHtml(distanceLabel(code))}
      </p>
      <div class="detail-stats">
        <span class="chip">${code.n_solved_configs} exact configs</span>
        ${code.best_config ? `<span class="chip">fastest ${escapeHtml(code.best_config.solver)} ${fmtTime(code.best_config.time_s)}</span>` : ""}
        ${code.best_lower != null ? `<span class="chip">best LB ≥${code.best_lower}</span>` : ""}
      </div>
      <div class="detail-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Solver</th><th>Strategy</th><th class="num">Time</th><th>Result</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${runs
              .map(
                (r) => `<tr>
              <td>${escapeHtml(r.solver)}${r.is_new_tool ? '<span class="badge-new">new</span>' : ""}</td>
              <td>${escapeHtml(r.strategy)}</td>
              <td class="num">${fmtTime(r.time_s)}</td>
              <td>${escapeHtml(r.result ?? "—")}</td>
              <td>${statusBadge(r.status)}</td>
            </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  }

  function showToolDetail(solver) {
    const tool = state.leaderboard.by_solver.find((t) => t.solver === solver);
    if (!tool) return;
    state.selected = { kind: "tool", id: solver };

    const perCode = state.benchmark.codes
      .map((code) => {
        const runs = code.runs.filter((r) => r.solver === solver);
        const ok = runs.filter((r) => r.status === "ok" && r.result_kind === "exact" && r.time_s != null);
        const best = ok.length ? ok.reduce((a, b) => (a.time_s < b.time_s ? a : b)) : null;
        const any = best || runs[0] || null;
        return {
          stem: code.stem,
          family: code.family,
          n: code.n,
          distance: distanceLabel(code),
          best,
          any,
        };
      })
      .sort((a, b) => {
        const ao = a.best ? 0 : 1;
        const bo = b.best ? 0 : 1;
        if (ao !== bo) return ao - bo;
        return (a.best?.time_s ?? 1e18) - (b.best?.time_s ?? 1e18);
      });

    const displayName = toolMeta(solver)?.name || solver;
    $("#detailPanel").innerHTML = `
      <h3 class="detail-title">${escapeHtml(displayName)}</h3>
      <p class="detail-sub muted"><span class="mono">${escapeHtml(solver)}</span> · ${escapeHtml(tool.paradigm || "—")} · rank #${tool.rank}</p>
      ${renderToolLinks(solver)}
      <div class="detail-stats">
        <span class="chip">${tool.solved}/${tool.n_codes} solved</span>
        <span class="chip">median ${fmtTime(tool.median_time_s)}</span>
        <span class="chip">PAR-2 ${fmtNum(tool.par2, 0)}</span>
      </div>
      <div class="detail-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Code</th><th>d</th><th>Strategy</th><th class="num">Time</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${perCode
              .map((row) => {
                const r = row.best || row.any;
                return `<tr>
                  <td>${escapeHtml(row.stem)}</td>
                  <td>${escapeHtml(row.distance)}</td>
                  <td>${escapeHtml(r?.strategy ?? "—")}</td>
                  <td class="num">${fmtTime(r?.time_s)}</td>
                  <td>${statusBadge(r?.status)}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>`;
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
    renderChips();
    fillFilters();
    bindControls();
    syncExploreModeButtons();
    renderLeaderboard();
    renderChallenges();
    renderExplore();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
