"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { startFixtureServer } = require("./test-fixtures.js");
const R = require("./round-state.js");

function browserTools() {
  try { return require("playwright"); }
  catch (cause) { throw new Error("Install Playwright and Chromium using the Browser regression tests instructions in README.md.", { cause }); }
}

test("mobile scoring, archive persistence, and readable season standings", { timeout: 60000 }, async (t) => {
  const { chromium, devices } = browserTools();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const fixture = { ...R.defaultState(), date: "2027-01-01", roundName: "Browser Fixture Round", players: [
    { id: "first", name: "First Golfer", group: "A", scores: ["", ...R.HOLE_PARS.slice(1)] },
    { id: "second", name: "Second Golfer", group: "A", scores: ["", ...R.HOLE_PARS.slice(1)] }
  ] };
  const base = await startFixtureServer(t, fixture, { now: "2027-01-01T18:00:00Z" });
  const namedAdmin = await fetch(`${base}/api/admins`, { method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Pin": "2468" },
    body: JSON.stringify({ name: "Fixture Admin", pin: "5742" }) });
  assert.equal(namedAdmin.status, 201);

  const phone = await browser.newContext({ ...devices["Pixel 7"], serviceWorkers: "block" });
  const scorer = await phone.newPage();
  const spectatorContext = await browser.newContext({ serviceWorkers: "block" });
  const spectator = await spectatorContext.newPage();
  const errors = [];
  scorer.on("pageerror", (error) => errors.push(error.message));
  spectator.on("pageerror", (error) => errors.push(error.message));
  await scorer.goto(base);
  await spectator.goto(`${base}/?spectator=1`);
  await spectator.locator("#leaderboardBody").getByText("First Golfer", { exact: true }).waitFor();
  await scorer.locator("#syncStatus.is-live").waitFor();
  await scorer.getByRole("button", { name: "Sign in", exact: true }).click();
  await scorer.locator("#adminDialog").getByLabel("Username", { exact: false }).fill("fixture.admin");
  await scorer.locator("#adminDialog").getByLabel("Private PIN").fill("5742");
  await scorer.locator("#adminDialog").getByRole("button", { name: "Sign in", exact: true }).click();
  await scorer.getByRole("button", { name: "Sign out Fixture Admin" }).waitFor();

  const first = scorer.getByLabel("First Golfer's gross score for Hole 1", { exact: true });
  const second = scorer.getByLabel("Second Golfer's gross score for Hole 1", { exact: true });
  await first.waitFor();
  let finishFirst;
  let firstRequested;
  const pending = new Promise((resolve) => { finishFirst = resolve; });
  const started = new Promise((resolve) => { firstRequested = resolve; });
  await scorer.route(/\/api\/action\?sync=2$/, async (route) => {
    if (route.request().postDataJSON()?.payload?.playerId === "first") {
      firstRequested();
      await pending;
    }
    await route.continue();
  });
  const initialSecond = await second.elementHandle();
  try {
    await first.selectOption("4");
    await started;
    await second.selectOption("5");
    assert.equal(await first.inputValue(), "4");
    assert.equal(await second.inputValue(), "5");
  } finally { finishFirst(); }

  const liveRows = spectator.locator("#leaderboardBody tr");
  await liveRows.filter({ hasText: "First Golfer" }).locator(".thru-cell.is-finished").waitFor();
  await liveRows.filter({ hasText: "Second Golfer" }).locator(".thru-cell.is-finished").waitFor();
  assert.equal(await liveRows.filter({ hasText: "First Golfer" }).getByRole("cell").nth(4).textContent(), "72");
  assert.equal(await liveRows.filter({ hasText: "Second Golfer" }).getByRole("cell").nth(4).textContent(), "73");
  assert.equal(await initialSecond.evaluate((node) => node.isConnected), true, "A live score did not replace the second player's dropdown");
  assert.equal(await second.inputValue(), "5");

  await scorer.getByRole("button", { name: "Settings", exact: true }).click();
  await scorer.locator("#toggleRoundLockBtn").click();
  await scorer.locator("#finalizeConfirmBtn").click();
  await scorer.locator("#roundStatusText").filter({ hasText: "locked and saved" }).waitFor();
  await scorer.reload();
  await scorer.getByRole("button", { name: "Sign out Fixture Admin" }).waitFor();
  await scorer.getByRole("button", { name: "Settings", exact: true }).click();
  await scorer.locator("#roundStatusText").filter({ hasText: "locked and saved" }).waitFor();
  await scorer.getByText("Saved Rounds Archive", { exact: true }).click();
  await scorer.getByRole("button", { name: "View results", exact: true }).click();
  await scorer.locator("#savedRoundDialog").getByText("Browser Fixture Round", { exact: true }).waitFor();
  assert.match(await scorer.locator("#savedRoundHistoryList").textContent(), /First Golfer · Hole 1: blank → 4/);
  await scorer.locator("#savedRoundDialog").getByRole("button", { name: "Close saved round", exact: true }).click();
  await scorer.getByText("Change history", { exact: true }).click();
  await scorer.locator("#auditList").getByText(/saved .* to round history/i).waitFor();
  for (const [mode, textColor, paper] of [
    ["normal", "rgb(0, 0, 0)", "rgb(255, 255, 255)"],
    ["outdoor", "rgb(0, 0, 0)", "rgb(255, 255, 255)"],
    ["dark", "rgb(255, 255, 255)", "rgb(29, 29, 29)"]
  ]) {
    await scorer.getByRole("button", { name: "Settings", exact: true }).click();
    await scorer.getByLabel("Display mode").selectOption(mode);
    await scorer.getByRole("button", { name: "Leaderboard", exact: true }).click();
    const seasonMode = scorer.getByRole("button", { name: "Season Standings", exact: true });
    if (await seasonMode.getAttribute("aria-pressed") !== "true") await seasonMode.click();
    await scorer.getByRole("rowheader", { name: "First Golfer", exact: true }).waitFor();
    assert.deepEqual(await scorer.locator("#seasonTable").evaluate((table) => {
      const color = (selector) => getComputedStyle(table.querySelector(selector)).color;
      return {
        colors: [color(".season-player-name"), color(".season-column-label"), color(".season-division-row th")],
        nameBackground: getComputedStyle(table.querySelector(".season-player")).backgroundColor,
        nameWrapping: getComputedStyle(table.querySelector(".season-player-name")).whiteSpace
      };
    }), { colors: [textColor, textColor, textColor], nameBackground: paper, nameWrapping: "normal" });
    const trophy = scorer.getByRole("img", { name: "Bowling trophy", exact: true });
    await trophy.waitFor();
    assert.equal(await trophy.evaluate((img) => {
      const badge = img.parentElement;
      const name = badge.previousElementSibling;
      return name?.classList.contains("season-player-name") && name.textContent === "Second Golfer" &&
        badge.getBoundingClientRect().left >= name.getBoundingClientRect().right;
    }), true);
    assert.deepEqual(await scorer.locator(".season-column-label").evaluateAll((labels) => labels.filter((label) => {
      const lineHeight = parseFloat(getComputedStyle(label).lineHeight);
      const cell = label.closest("th");
      return label.getBoundingClientRect().height > 2 * lineHeight + 1 || label.getBoundingClientRect().right > cell.getBoundingClientRect().right;
    }).map((label) => label.textContent)), []);
  }
  const expand = scorer.getByRole("button", { name: "Expand standings" });
  await expand.click();
  const expanded = scorer.getByRole("dialog", { name: "2027 Season standings" });
  await expanded.waitFor();
  await expanded.getByRole("button", { name: "Fit whole report", pressed: true }).waitFor();
  assert.equal(await expanded.locator("#seasonExpandedScroll").evaluate((viewport) => {
    const report = viewport.querySelector("#seasonReportContent").getBoundingClientRect();
    const visible = viewport.getBoundingClientRect();
    return report.width > 0 && report.height > 0 && report.right <= visible.right + 1 && report.bottom <= visible.bottom + 1;
  }), true);
  await expanded.getByRole("button", { name: "Full size" }).click();
  await expanded.getByRole("button", { name: "YTD Summary" }).click();
  assert.equal(await expanded.locator('th[aria-sort="descending"] button').textContent(), "YTD Summary↓");
  await expanded.getByRole("button", { name: "Close", exact: true }).click();
  await scorer.locator("#seasonReportHome #seasonTable").waitFor();
  assert.equal(await scorer.locator('#seasonTable th[aria-sort="descending"] button').textContent(), "YTD Summary↓");

  const [exportFile] = await Promise.all([scorer.waitForEvent("download"), scorer.getByRole("button", { name: "Download season spreadsheet" }).click()]);
  assert.equal(exportFile.suggestedFilename(), "berry-creek-season-2027-week-of-2026-12-28.csv");
  const csv = await readFile(await exportFile.path(), "utf8");
  assert.match(csv, /^\uFEFF"Section","Name \(nickname\)"/);
  assert.match(csv, /"2027-01-01 Net \$"/);
  assert.match(csv, /"First Golfer"/);
  assert.match(csv, /"BCCC Tips"/);
  assert.deepEqual(errors, []);
});
