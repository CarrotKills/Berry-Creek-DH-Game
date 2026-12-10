(function (root) {
  "use strict";

  const divisions = { associates: "DH Associates", apprentices: "DH Apprentices", guests: "Guests" };
  const columns = [
    { key: "name", label: "Player", group: "Season results" },
    { key: "rounds", label: "Rounds Played", group: "Season results" },
    { key: "wins", label: "Won $", group: "Season results" },
    { key: "winRate", label: "Win %", group: "Season results", format: "percent" },
    { key: "net", label: "YTD Net $", group: "Season results", format: "money" }
  ];
  const ticColumns = [
    { key: "eagleTics", label: "E", meaning: "Eagle tics", group: "Skill tics", tone: "skill" },
    { key: "birdies", label: "B", meaning: "Birdies", group: "Skill tics", tone: "skill" },
    { key: "sandies", label: "SD", meaning: "Sandies", group: "Skill tics", tone: "skill" },
    { key: "kps", label: "KP", meaning: "Closest to the pin", group: "Skill tics", tone: "skill" },
    { key: "skins", label: "S", meaning: "Skins", group: "Sandbag tics", tone: "sandbag" },
    { key: "netTics", label: "Nets", meaning: "Weighted FN / BN / TN tics", group: "Sandbag tics", tone: "sandbag" },
    { key: "totalTics", label: "Total Tics", group: "Tic breakdown" },
    { key: "skillShare", label: "Skill %", group: "Tic breakdown", format: "percent", tone: "skill" },
    { key: "sandbagShare", label: "Sandbag %", group: "Tic breakdown", format: "percent", tone: "sandbag" },
    { key: "averageTics", label: "Avg Tics / Round", group: "Tic breakdown", format: "average" }
  ];
  const money = (value) => `${value < 0 ? "-" : ""}$${Math.abs(value).toLocaleString("en-US")}`;
  const dateLabel = (date, includeYear = false) => new Intl.DateTimeFormat("en-US",
    { timeZone: "UTC", month: "short", day: "numeric", ...(includeYear && { year: "numeric" }) }
  ).format(new Date(`${date}T00:00:00Z`));
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
  function csvCell(value) {
    const text = String(value ?? "");
    const safe = typeof value === "string" && /^\s*[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
  }
  function reportColumns(report) {
    return [...columns, ...report.recentRounds.map(({ date, roundName }, index) => ({
      key: `recent${index}`, label: dateLabel(date), meaning: `${roundName} · ${dateLabel(date, true)} final balance`,
      csv: `${date} · ${roundName} Net $`, group: "Recent rounds", format: "money"
    })), ...ticColumns];
  }
  function valueAt(row, key) { return key.startsWith("recent") ? row.recentNet[Number(key.slice(6))] : row[key]; }
  function displayValue(value, format) {
    if (value == null) return "—";
    if (format === "money") return money(value);
    if (format === "percent") return `${Math.round(value * 100)}%`;
    if (format === "average") return value.toFixed(1);
    return value;
  }
  function sortRows(rows, key, descending) {
    return [...rows].sort((a, b) => {
      const left = valueAt(a, key);
      const right = valueAt(b, key);
      const byName = a.name.localeCompare(b.name);
      if (left == null || right == null) return Number(left == null) - Number(right == null) || byName;
      const difference = typeof left === "string" ? left.localeCompare(right) : left - right;
      return (descending ? -difference : difference) || byName;
    });
  }

  function mount({ document, getToken, isVisible, signIn, showRound, download, afterRender, spectator }) {
    const $ = (id) => document.getElementById(id);
    let selected = false;
    let report = null;
    let request = null;
    let stale = true;
    let failure = "";
    let denied = false;
    let year = "";
    let order = { key: "net", descending: true };
    if (spectator) $("seasonStandingsMode").parentElement.hidden = true;

    function active() { return selected && isVisible(); }

    function yearOptions() {
      const select = $("seasonYear");
      const range = `${report.firstYear}-${report.lastYear}`;
      if (select.dataset.range !== range) {
        select.replaceChildren();
        for (let item = report.lastYear; item >= report.firstYear; item--) {
          const option = document.createElement("option");
          option.value = String(item);
          option.textContent = item;
          select.append(option);
        }
        select.dataset.range = range;
      }
      select.value = String(request && year ? year : report.year);
    }

    function drawTable(report, cols) {
      const head = $("seasonHead");
      const signature = JSON.stringify(cols.map(({ meaning, key }) => [key, meaning]));
      if (head.dataset.columns !== signature) {
        const headers = [];
        for (const col of cols) {
          if (headers.at(-1)?.label === col.group) headers.at(-1).count++;
          else headers.push({ label: col.group, count: 1, tone: col.tone || "" });
        }
        head.innerHTML = `<tr class="season-column-groups">${headers.map(({ label, count, tone }) => `<th class="season-tone-${tone}" scope="colgroup" colspan="${count}">${label}</th>`).join("")}</tr>
          <tr>${cols.map((col) => `<th class="season-tone-${col.tone || ""}" scope="col"><button type="button" data-season-sort="${col.key}" title="${escapeHtml(col.meaning || col.label)}">${col.label}<span aria-hidden="true"></span></button></th>`).join("")}</tr>`;
        head.dataset.columns = signature;
      }
      if (!cols.some((col) => col.key === order.key)) order = { key: "net", descending: true };
      head.querySelectorAll("[data-season-sort]").forEach((button) => {
        const cell = button.parentElement;
        if (button.dataset.seasonSort === order.key) cell.setAttribute("aria-sort", order.descending ? "descending" : "ascending");
        else cell.removeAttribute("aria-sort");
        button.lastElementChild.textContent = button.dataset.seasonSort === order.key ? order.descending ? "↓" : "↑" : "";
      });
      const filter = $("seasonDivision").value;
      const entries = Object.keys(divisions)
        .filter((division) => filter === "all" || filter === division)
        .map((division) => ({ division, rows: sortRows(report.rows.filter((row) => row.division === division), order.key, order.descending) }))
        .filter(({ rows }) => rows.length);
      const table = $("seasonTable");
      [...table.tBodies].forEach((body) => body.remove());
      for (const { division, rows } of entries) {
        table.insertAdjacentHTML("beforeend", `<tbody><tr class="season-division-row"><th scope="rowgroup" colspan="${cols.length}">${divisions[division]}</th></tr>
          ${rows.map((row) => `<tr>${cols.map((col) => {
            const value = valueAt(row, col.key);
            const style = col.format === "money" && value ? value > 0 ? " points-positive" : " points-negative" : "";
            return col.key === "name" ? `<th scope="row" class="season-player">${escapeHtml(value)}</th>` :
              `<td class="season-tone-${col.tone || ""}${style}">${displayValue(value, col.format)}</td>`;
          }).join("")}</tr>`).join("")}</tbody>`);
      }
      $("seasonTableArea").hidden = !entries.length;
      $("seasonNoDivisionRows").hidden = entries.length > 0 || !report.rows.length;
    }

    function draw() {
      const signedIn = Boolean(getToken()) && !denied;
      $("seasonSignInBtn").hidden = signedIn;
      $("seasonRetryBtn").hidden = !signedIn || !failure || Boolean(report);
      $("seasonFilters").hidden = !signedIn || !report;
      $("seasonResults").hidden = !signedIn || !report;
      $("refreshSeasonBtn").disabled = Boolean(request);
      $("seasonTitle").textContent = report ? `${report.year} Season standings` : "Season standings";
      $("seasonStatus").textContent = !signedIn ? "Sign in with your DH Game player or admin account to see year-to-date results." :
        failure ? failure : request ? "Loading season standings…" : !report ? "Standings are based on completed rounds saved to the archive." :
        report.through < report.start ? `The first season starts ${dateLabel(report.start, true)}. Completed rounds will appear here after they’re saved.` :
        !report.roundsCounted ? "No completed rounds have been saved for this season yet." :
        `Through ${dateLabel(report.through, true)} · Completed saved rounds only`;
      if (!signedIn || !report) {
        [...$("seasonTable").tBodies].forEach((body) => body.remove());
        $("seasonHead").replaceChildren();
        delete $("seasonHead").dataset.columns;
        $("seasonRoundCount").textContent = "0";
        $("seasonPlayerCount").textContent = "0";
        $("seasonTips").textContent = "$0";
        return afterRender();
      }
      yearOptions();
      $("seasonRoundCount").textContent = report.roundsCounted;
      $("seasonPlayerCount").textContent = report.rows.filter((row) => row.division !== "guests").length;
      $("seasonTips").textContent = money(report.tips);
      $("seasonCsvBtn").disabled = !report.roundsCounted;
      drawTable(report, reportColumns(report));
      afterRender();
    }

    function refresh(force = false) {
      if (force) { stale = true; request?.abort(); request = null; }
      if (!active()) return;
      const token = getToken();
      if (!token || request || (!stale && report)) { draw(); return; }
      const controller = new AbortController();
      request = controller;
      failure = "";
      denied = false;
      // Drawing the loading state must not remove the current season selector.
      draw();
      const query = year ? `?year=${encodeURIComponent(year)}` : "";
      fetch(`/api/season-standings${query}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal })
        .then(async (response) => {
          if (request !== controller || getToken() !== token) return;
          if (response.status === 401) {
            denied = true;
            report = null;
            return;
          }
          if (!response.ok) throw new Error("Could not load season standings. Check your connection and try again.");
          const next = await response.json();
          if (request !== controller || getToken() !== token) return;
          report = next;
          stale = false;
        }).catch((error) => {
          if (request === controller && error.name !== "AbortError") failure = error.message;
        }).finally(() => {
          if (request !== controller) return;
          request = null;
          draw();
        });
    }

    function toggle(open) {
      selected = open;
      $("roundLeaderboardPanel").hidden = open;
      $("seasonStandingsPanel").hidden = !open;
      $("roundResultsMode").setAttribute("aria-pressed", String(!open));
      $("seasonStandingsMode").setAttribute("aria-pressed", String(open));
      if (open) refresh();
      else showRound();
      afterRender();
    }

    function reset() {
      request?.abort();
      request = null;
      report = null;
      stale = true;
      failure = "";
      denied = false;
      year = "";
      draw();
    }

    $("seasonStandingsMode").addEventListener("click", () => toggle(true));
    $("roundResultsMode").addEventListener("click", () => toggle(false));
    $("seasonSignInBtn").addEventListener("click", signIn);
    $("refreshSeasonBtn").addEventListener("click", () => refresh(true));
    $("seasonRetryBtn").addEventListener("click", () => refresh(true));
    $("seasonYear").addEventListener("change", (event) => { year = event.target.value; refresh(true); });
    $("seasonDivision").addEventListener("change", draw);
    $("seasonHead").addEventListener("click", (event) => {
      const key = event.target.closest("[data-season-sort]")?.dataset.seasonSort;
      if (!key || !report) return;
      order = { key, descending: order.key === key ? !order.descending : key !== "name" };
      draw();
    });
    $("seasonCsvBtn").addEventListener("click", () => {
      if (!report?.roundsCounted) return;
      const cols = reportColumns(report);
      const lines = [["Division", ...cols.map((col) => col.csv || col.meaning || col.label)], ...Object.keys(divisions).flatMap((division) =>
        sortRows(report.rows.filter((row) => row.division === division), order.key, order.descending).map((row) => [divisions[division],
          ...cols.map((col) => col.format === "percent" ? displayValue(valueAt(row, col.key), col.format) : valueAt(row, col.key))])),
      ["BCCC Tips", "", "", "", "", report.tips]];
      download(lines.map((line) => line.map(csvCell).join(",")).join("\r\n"), "text/csv;charset=utf-8", `berry-creek-season-${report.year}.csv`);
    });
    return { active, selected: () => selected, refresh, reset };
  }

  if (typeof module === "object" && module.exports) module.exports = { sortRows, reportColumns, csvCell };
  else root.BerryCreekSeasonView = { mount };
})(globalThis);
