(function (root) {
  "use strict";

  const divisions = { associates: "DH Associates", apprentices: "DH Apprentices", guests: "Guests" };
  const columns = [
    { key: "name", label: "Name (nickname)", group: "" },
    { key: "rounds", label: "Rounds Played", lines: ["Rounds", "Played"], group: "" },
    { key: "wins", label: "Won $", group: "" },
    { key: "winRate", label: "Win %", group: "", format: "percent" },
    { key: "net", label: "YTD Summary", lines: ["YTD", "Summary"], group: "", format: "money" }
  ];
  const ticColumns = [
    { key: "eagleTics", label: "Eagles (E)", meaning: "Two tics per eagle or better", group: "Skill Tics (YTD)", tone: "skill" },
    { key: "birdies", label: "Birdies (B)", group: "Skill Tics (YTD)", tone: "skill" },
    { key: "sandies", label: "Sandies (SD)", group: "Skill Tics (YTD)", tone: "skill" },
    { key: "kps", label: "Closest to Pin", lines: ["Closest", "to Pin"], meaning: "KPs won", group: "Skill Tics (YTD)", tone: "skill" },
    { key: "skins", label: "Skins (S)", group: "Sandbag Tics (YTD)", tone: "sandbag" },
    { key: "netTics", label: "Nets x2 FN,BN,TN", lines: ["Nets x2", "FN,BN,TN"], meaning: "Weighted Front, Back, and Total Net tics", group: "Sandbag Tics (YTD)", tone: "sandbag" },
    { key: "totalTics", label: "Total Tics (YTD)", lines: ["Total Tics", "(YTD)"], group: "" },
    { key: "skillShare", label: "Skill %", group: "", format: "percent", tone: "skill" },
    { key: "sandbagShare", label: "Sandbag%", group: "", format: "percent", tone: "sandbag" },
    { key: "averageTics", label: "Avg Tics/Round", lines: ["Avg", "Tics/Round"], group: "", format: "average" }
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
    return [...columns, ...report.matchDates.map((date, index) => ({
      key: `match${index}`, label: `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`,
      meaning: `${dateLabel(date, true)} match winnings and losses`,
      csv: `${date} Net $`, group: "This week’s matches", format: "money"
    })), ...ticColumns];
  }
  function valueAt(row, key) { return key.startsWith("match") ? row.matchNet[Number(key.slice(5))] : row[key]; }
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

  function seasonCsv(report, { key = "name", descending = false } = {}) {
    const cols = reportColumns(report);
    const lines = [["Section", ...cols.map((col) => col.csv || col.label)], ...Object.keys(divisions).flatMap((division) =>
      sortRows(report.rows.filter((row) => row.division === division), key, descending).map((row) => [divisions[division],
        ...cols.map((col) => {
          const value = valueAt(row, col.key);
          return col.format === "percent" && value != null ? displayValue(value, col.format) : value;
        })])),
    ["BCCC Tips", ...cols.map((col) => col.key === "net" ? report.tips : "")]];
    // The UTF-8 marker lets desktop Excel open names with accents without an import wizard.
    return "\uFEFF" + lines.map((line) => line.map(csvCell).join(",")).join("\r\n");
  }

  function lowestSeasonNet(rows) {
    let candidate = null;
    let tied = false;
    for (const row of rows) {
      if (row.division === "guests" || row.net >= 0 || !Number.isFinite(row.net)) continue;
      if (!candidate || row.net < candidate.net) { candidate = row; tied = false; }
      else if (row.net === candidate.net) tied = true;
    }
    return tied ? null : candidate;
  }

  function reportFitScale(availableWidth, availableHeight, reportWidth, reportHeight) {
    if (Math.min(availableWidth, availableHeight, reportWidth, reportHeight) <= 0) return 1;
    return Math.min(1, availableWidth / reportWidth, availableHeight / reportHeight);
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
    let week = "";
    let importing = false;
    let importMessage = "";
    let refreshDay = "";
    const localDate = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" });
    let order = { key: "name", descending: false };
    const expanded = $("seasonExpandedDialog");
    const expandedScroll = $("seasonExpandedScroll");
    const expandedFrame = $("seasonExpandedFrame");
    const reportContent = $("seasonReportContent");
    const inlineScroll = $("seasonTableArea").querySelector(".season-table-wrap");
    let inlinePosition = null;
    if (spectator) $("seasonStandingsMode").parentElement.hidden = true;

    function active() { return selected && isVisible(); }

    function fitExpandedReport() {
      if (!expanded.open || expanded.dataset.size !== "fit") return;
      const { offsetWidth: width, offsetHeight: height } = reportContent;
      const { clientWidth, clientHeight } = expandedScroll;
      const scale = reportFitScale(clientWidth, clientHeight, width, height);
      expandedFrame.style.setProperty("--season-fit-scale", String(scale));
      expandedFrame.style.width = `${Math.min(clientWidth, Math.ceil(width * scale))}px`;
      expandedFrame.style.height = `${Math.min(clientHeight, Math.ceil(height * scale))}px`;
    }

    const fitObserver = typeof root.ResizeObserver === "function" ? new root.ResizeObserver(fitExpandedReport) : null;
    if (!fitObserver) root.addEventListener("resize", fitExpandedReport);

    function setExpandedSize(fit) {
      expanded.dataset.size = fit ? "fit" : "full";
      $("seasonFitBtn").setAttribute("aria-pressed", String(fit));
      $("seasonActualBtn").setAttribute("aria-pressed", String(!fit));
      $("seasonExpandedHelp").textContent = fit ? "All rows and columns at a glance. Switch to Full size to read the details." :
        "Scroll in either direction to read the full table. Select a heading to sort.";
      if (fit) fitExpandedReport();
      else {
        expandedFrame.style.removeProperty("width");
        expandedFrame.style.removeProperty("height");
        expandedFrame.style.removeProperty("--season-fit-scale");
      }
      expandedScroll.scrollTo(0, 0);
    }

    function openExpandedReport() {
      if (!active() || !getToken() || denied || !report || (!report.rows.length && !report.tips) || expanded.open) return;
      inlinePosition = { left: inlineScroll.scrollLeft, top: inlineScroll.scrollTop };
      $("seasonExpandedTitle").textContent = `${report.year} Season standings${report.archivedAt ? " · Archived" : ""}`;
      expandedFrame.append(reportContent);
      setExpandedSize(true);
      expanded.showModal();
      fitExpandedReport();
      fitObserver?.observe(expandedScroll);
      fitObserver?.observe(reportContent);
    }

    expanded.addEventListener("close", () => {
      if (expanded.open || !inlinePosition) return;
      fitObserver?.disconnect();
      $("seasonReportHome").append(reportContent);
      inlineScroll.scrollTo(inlinePosition);
      inlinePosition = null;
      afterRender();
    });
    $("seasonExpandBtn").addEventListener("click", openExpandedReport);
    $("seasonExpandedClose").addEventListener("click", () => expanded.close());
    $("seasonFitBtn").addEventListener("click", () => setExpandedSize(true));
    $("seasonActualBtn").addEventListener("click", () => setExpandedSize(false));

    function yearOptions() {
      const select = $("seasonYear");
      const range = `${report.firstYear}-${report.lastYear}/${report.archivedYears?.join(",") || ""}`;
      if (select.dataset.range !== range) {
        select.replaceChildren();
        for (let item = report.lastYear; item >= report.firstYear; item--) {
          const option = document.createElement("option");
          option.value = String(item);
          option.textContent = report.archivedYears?.includes(item) ? `${item} · Archived` : String(item);
          select.append(option);
        }
        select.dataset.range = range;
      }
      select.value = String(request && year ? year : report.year);
      const weekSelect = $("seasonWeek");
      const signature = report.weeks.map(({ start }) => start).join(",");
      if (weekSelect.dataset.weeks !== signature) {
        weekSelect.replaceChildren(...report.weeks.map(({ start, end }) => {
          const option = document.createElement("option");
          option.value = start;
          option.textContent = `${dateLabel(start)} – ${dateLabel(end)}`;
          return option;
        }));
        weekSelect.dataset.weeks = signature;
      }
      weekSelect.value = request && week ? week : report.week;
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
          <tr>${cols.map((col) => `<th class="season-tone-${col.tone || ""}${col.key === "name" ? " season-name-heading" : ""}" scope="col"><button type="button" data-season-sort="${col.key}" title="${escapeHtml(col.meaning || col.label)}"><span class="season-column-label">${(col.lines || [col.label]).map((line) => `<span>${escapeHtml(line)}</span>`).join(" ")}</span><span aria-hidden="true"></span></button></th>`).join("")}</tr>`;
        head.dataset.columns = signature;
      }
      if (!cols.some((col) => col.key === order.key)) order = { key: "name", descending: false };
      head.querySelectorAll("[data-season-sort]").forEach((button) => {
        const cell = button.parentElement;
        if (button.dataset.seasonSort === order.key) cell.setAttribute("aria-sort", order.descending ? "descending" : "ascending");
        else cell.removeAttribute("aria-sort");
        button.lastElementChild.textContent = button.dataset.seasonSort === order.key ? order.descending ? "↓" : "↑" : "";
      });
      const entries = Object.keys(divisions)
        .map((division) => ({ division, rows: sortRows(report.rows.filter((row) => row.division === division), order.key, order.descending) }))
        .filter(({ rows }) => rows.length);
      const table = $("seasonTable");
      const seasonLoser = lowestSeasonNet(report.rows);
      [...table.tBodies].forEach((body) => body.remove());
      for (const { division, rows } of entries) {
        table.insertAdjacentHTML("beforeend", `<tbody>${division === "guests" ? "" : `<tr class="season-division-row"><th scope="rowgroup" colspan="${cols.length}">${divisions[division]}</th></tr>`}
          ${rows.map((row) => `<tr>${cols.map((col) => {
            const value = valueAt(row, col.key);
            const style = col.format === "money" && value ? value > 0 ? " points-positive" : " points-negative" : "";
            return col.key === "name" ? `<th scope="row" class="season-player"><div class="season-player-content"><span class="season-player-name">${escapeHtml(value)}</span>${row === seasonLoser ?
              '<span class="season-bowling-marker" title="Bowling trophy: most money lost this year after winnings"><img class="season-bowling-trophy" src="season-bowling-trophy.webp" width="26" height="26" alt="Bowling trophy"></span>' : ""}</div></th>` :
              `<td class="season-tone-${col.tone || ""}${style}">${displayValue(value, col.format)}</td>`;
          }).join("")}</tr>`).join("")}</tbody>`);
      }
      $("seasonTableArea").hidden = !entries.length;
    }

    function draw() {
      const signedIn = Boolean(getToken()) && !denied;
      const hasReport = signedIn && report && (report.rows.length > 0 || Boolean(report.tips));
      $("seasonExpandBtn").hidden = !hasReport;
      if (expanded.open && (!active() || !hasReport)) expanded.close();
      $("seasonSignInBtn").hidden = signedIn;
      $("seasonRetryBtn").hidden = !signedIn || !failure || Boolean(report);
      $("seasonFilters").hidden = !signedIn || !report;
      $("seasonResults").hidden = !signedIn || !report;
      $("seasonArchiveBadge").hidden = !signedIn || !report?.archivedAt;
      $("seasonBaselineImport").hidden = !signedIn || !report?.canImportBaseline;
      $("seasonBaselineFile").disabled = importing;
      $("refreshSeasonBtn").disabled = Boolean(request);
      $("seasonTitle").textContent = report ? `${report.year} Season standings` : "Season standings";
      $("seasonStatus").textContent = !signedIn ? "Sign in with your DH Game player or admin account to see year-to-date results." :
        importMessage || (failure ? failure : request ? "Loading season standings…" : !report ? "Standings are based on completed rounds saved to the archive." :
        report.archivedAt ? `Final standings through ${dateLabel(report.through, true)}.` :
        report.baseline ? `Opening spreadsheet totals plus completed matches from ${dateLabel(report.baseline.trackingFrom, true)}.` :
        report.year === 2026 ? "The 2026 opening spreadsheet has not been imported yet." :
        !report.roundsCounted ? "No completed rounds have been saved for this season yet." :
        `Through ${dateLabel(report.through, true)} · Completed saved rounds only`);
      if (!signedIn || !report) {
        [...$("seasonTable").tBodies].forEach((body) => body.remove());
        $("seasonHead").replaceChildren();
        delete $("seasonHead").dataset.columns;
        $("seasonTips").textContent = "$0";
        return afterRender();
      }
      yearOptions();
      $("seasonTips").textContent = money(report.tips);
      $("seasonWeekStatus").textContent = `${dateLabel(report.week)} – ${dateLabel(report.weekEnd)}${report.matchDates.length ? " · Match winnings and losses" : " · No saved match results for this week"}`;
      $("seasonCsvBtn").disabled = Boolean(request) || (!report.rows.length && !report.tips);
      drawTable(report, reportColumns(report));
      if (expanded.open) {
        $("seasonExpandedTitle").textContent = `${report.year} Season standings${report.archivedAt ? " · Archived" : ""}`;
        fitExpandedReport();
      }
      afterRender();
    }

    function refresh(force = false) {
      if (force) { stale = true; request?.abort(); request = null; }
      if (!active()) return;
      const token = getToken();
      if (!token || request || (!stale && report)) { draw(); return; }
      const controller = new AbortController();
      request = controller;
      refreshDay = localDate.format(new Date());
      failure = "";
      denied = false;
      // Drawing the loading state must not remove the current season selector.
      draw();
      const query = new URLSearchParams();
      if (year) query.set("year", year);
      if (week) query.set("week", week);
      fetch(`/api/season-standings?${query}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal })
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
          if (report?.week !== next.week && order.key.startsWith("match")) order = { key: "name", descending: false };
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
      else {
        if (expanded.open) expanded.close();
        showRound();
      }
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
      week = "";
      importMessage = "";
      draw();
    }

    $("seasonStandingsMode").addEventListener("click", () => toggle(true));
    $("roundResultsMode").addEventListener("click", () => toggle(false));
    $("seasonSignInBtn").addEventListener("click", signIn);
    $("refreshSeasonBtn").addEventListener("click", () => refresh(true));
    $("seasonRetryBtn").addEventListener("click", () => refresh(true));
    $("seasonYear").addEventListener("change", (event) => { year = event.target.value; week = ""; importMessage = ""; refresh(true); });
    $("seasonWeek").addEventListener("change", (event) => { week = event.target.value === report?.defaultWeek ? "" : event.target.value; refresh(true); });
    $("seasonBaselineFile").addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      const token = getToken();
      if (!file || !report?.canImportBaseline || !token || importing) return;
      if (file.size > 160000) { importMessage = "Choose the 2026 opening standings JSON file (under 160 KB)."; draw(); return; }
      if (!root.confirm("Import these 2026 opening standings? This adds the spreadsheet's totals once; it does not change any saved rounds.")) return;
      importing = true;
      importMessage = "Importing opening standings…";
      draw();
      try {
        const response = await fetch("/api/season-baseline", { method: "POST", headers: {
          Authorization: `Bearer ${token}`, "Content-Type": "application/json"
        }, body: await file.text() });
        if (getToken() !== token) return;
        if (!response.ok) throw new Error((await response.json()).error || "Could not import the opening standings.");
        importMessage = "";
        refresh(true);
      } catch (error) {
        if (getToken() === token) importMessage = error.message || "Could not import the opening standings.";
      } finally {
        importing = false;
        draw();
      }
    });
    $("seasonHead").addEventListener("click", (event) => {
      const key = event.target.closest("[data-season-sort]")?.dataset.seasonSort;
      if (!key || !report) return;
      order = { key, descending: order.key === key ? !order.descending : key !== "name" };
      draw();
    });
    $("seasonCsvBtn").addEventListener("click", () => {
      if (!getToken() || request || !report || (!report.rows.length && !report.tips)) return;
      download(seasonCsv(report, order), "text/csv;charset=utf-8", `berry-creek-season-${report.year}-week-of-${report.week}.csv`);
    });
    root.setInterval(() => {
      if (active() && getToken() && refreshDay !== localDate.format(new Date())) refresh(true);
    }, 60_000);
    return { active, selected: () => selected, refresh, reset };
  }

  if (typeof module === "object" && module.exports) module.exports = { sortRows, reportColumns, csvCell, lowestSeasonNet, seasonCsv, reportFitScale };
  else root.BerryCreekSeasonView = { mount };
})(globalThis);
