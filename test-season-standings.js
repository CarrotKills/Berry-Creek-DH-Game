"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const E = require("./score-engine.js");
const R = require("./round-state.js");
const S = require("./season-standings.js");
const View = require("./season-view.js");
const RoundHistory = require("./round-history-database.js");
const { DatabaseSync } = require("node:sqlite");
const { WeekendSignups } = require("./weekend-signups.js");
const { startFixtureServer } = require("./test-fixtures.js");

const pars = E.COURSE.holes.map((hole) => hole.par);
const player = (id, name, extras = {}) => ({ id, name, group: "A", scores: [...pars], ghin: 0, ...extras });
const round = (roundId, date, players) => R.normalizeState({ ...R.defaultState(), roundId, date, roundName: `Fixture ${roundId}`, players });
const saved = (id, state, savedAt, completed = true) => ({ id, state, date: state.date, savedAt, completed });
const fixturePlayers = [
  player("a", "Fixture Old Name", { directoryId: "a-directory", scores: [2, ...pars.slice(1)] }),
  player("b", "Fixture Apprentice", { directoryId: "b-directory" }),
  player("c", "Fixture Guest One", { isGuest: true }),
  player("d", "Fixture Guest Two", { isGuest: true }),
  player("e", "Fixture Not Playing", { inGame: false, scores: Array(18).fill(1) })
];

test("opens January 1, 2027 and preserves distinct calendar-year windows", () => {
  const before = S.seasonWindow(null, "2026-12-31");
  assert.equal(before.year, 2027);
  assert.ok(before.through < before.start);
  assert.deepEqual(S.seasonWindow("2027", "2028-01-02"), {
    year: 2027, firstYear: 2027, lastYear: 2028, start: "2027-01-01", through: "2027-12-31"
  });
  assert.equal(S.seasonWindow("2026", "2027-01-01"), null);
  assert.equal(S.seasonWindow("20207", "2027-01-01"), null);
  assert.equal(S.seasonWindow("2028", "2027-01-01"), null);
});

test("keeps one completed copy per round and filters by played date, not save date", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "berry-season-test-"));
  const db = new RoundHistory(path.join(dir, "archive.sqlite"));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const date = "2027-01-02";
  db.replaceAll([
    saved("old-year", round("2026-r", "2026-12-31", fixturePlayers), "2027-01-01T21:00:00Z"),
    saved("copy1", round("a", date, fixturePlayers), "2027-01-02T20:00:00Z"),
    saved("copy2", round("a", date, fixturePlayers), "2027-01-02T21:00:00Z"),
    saved("unfinished-copy", round("a", date, fixturePlayers), "2027-01-02T22:00:00Z", false),
    saved("second-same-day", round("b", date, fixturePlayers), "2027-01-02T20:00:00Z"),
    saved("date-original", round("c", date, fixturePlayers), "2027-01-02T20:00:00Z"),
    saved("corrected-date", round("c", "2026-12-30", fixturePlayers), "2027-01-02T22:00:00Z"),
    saved("future", round("d", "2027-02-01", fixturePlayers), "2027-01-02T22:00:00Z")
  ]);
  assert.deepEqual([...db.seasonRounds("2027-01-01", "2027-01-05")].map(({ id }) => id), ["copy2", "second-same-day"]);
  assert.deepEqual([...db.seasonRounds("2027-01-01", "2026-12-31")], []);
  const revision = db.changeVersion;
  db.remove("copy2");
  assert.equal(db.changeVersion, revision + 1);
  assert.deepEqual([...db.seasonRounds("2027-01-01", "2027-01-05")].map(({ id }) => id), ["second-same-day", "copy1"]);
});

test("skill/sandbag tics and final settles match the daily rules without double-counting eagles", () => {
  const first = round("latest", "2027-01-03", fixturePlayers);
  first.settings.kpClaims = { 2: ["a"] };
  first.players[0].sandies[0] = true;
  const secondPlayers = [player("renamed", "Fixture New Name", { directoryId: "a-directory" }), fixturePlayers[1], fixturePlayers[2]];
  const second = round("early", "2027-01-01", secondPlayers);
  const bad = round("broken", "2027-01-02", [player("x", "Fixture Incomplete", { scores: ["", ...pars.slice(1)] })]);
  const summary = S.summarizeRounds([saved("1", first), saved("2", bad), saved("3", second)]);
  const rounds = [R.normalizeState(first), second];
  rounds.forEach((state) => assert.deepEqual(E.roundTicSummaries(state.players, E.COURSE, state.settings),
    E.gamePlayers(state.players).map((player) => E.ticSummary(player, state.players, E.COURSE, state.settings))));
  const expected = rounds.map((state) => E.pointsSettlement(state.players, E.COURSE, state.settings));
  const report = S.standingsReport(S.seasonWindow(null, "2027-01-05"), summary, [{ id: "a-directory", name: "Fixture Current Name" }], new Set(["a-directory"]));
  assert.equal(report.roundsCounted, 2);
  assert.equal(report.tips, expected.reduce((sum, item) => sum + item.tips, 0));
  assert.equal(report.recentRounds[1].date, "2027-01-01");
  const a = report.rows.find((row) => row.division === "associates");
  const aPoints = expected.map((item, i) => item.entries.find((entry) => entry.playerId === ["a", "renamed"][i]));
  assert.equal(a.name, "Fixture Current Name");
  assert.equal(a.rounds, 2);
  assert.deepEqual(a.recentNet, aPoints.map((entry) => entry.settledNet));
  assert.equal(a.net, a.recentNet[0] + a.recentNet[1]);
  assert.equal(a.wins, aPoints.filter((entry) => entry.settledNet > 0).length);
  assert.equal(a.eagleTics, 2);
  assert.equal(a.birdies, 0);
  assert.equal(a.sandies, 1);
  assert.equal(a.kps, 1);
  assert.equal(a.totalTics, aPoints.reduce((sum, entry) => sum + entry.achievementPoints * 2, 0));
  assert.equal(a.totalTics / 2, a.averageTics);
  const guest = report.rows.find((row) => row.division === "guests");
  assert.equal(guest.rounds, 3);
  assert.equal(guest.recentNet[0], expected[0].entries.filter((entry) => ["c", "d"].includes(entry.playerId)).reduce((sum, entry) => sum + entry.settledNet, 0));
  assert.equal(report.rows.length, 3, "excluded golfers do not appear or affect settlement");
  assert.equal(report.rows.reduce((sum, row) => sum + row.net, 0) + report.tips, 0);
});

test("season divisions use the app's priority flags, including admin overrides", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE players (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
    const signups = new WeekendSignups(db);
    const profiles = [{ id: "one", name: "Les (Lester) Ruedesal" }, { id: "two", name: "Fixture Player" }];
    assert.deepEqual([...signups.priorityIds(profiles)], ["one"]);
    assert.equal(signups.rules.all().length, 0, "loading standings doesn't change signup data");
    signups.setPriority("one", false);
    signups.setPriority("two", true);
    assert.deepEqual([...signups.priorityIds(profiles)], ["two"]);
  } finally { db.close(); }
});

test("season sorting and export handle no-show rows, zero scores and untrusted names", () => {
  const rows = [{ name: "No show", recentNet: [null] }, { name: "Even", recentNet: [0] }, { name: "Winner", recentNet: [5] }];
  assert.deepEqual(View.sortRows(rows, "recent0", true).map((row) => row.name), ["Winner", "Even", "No show"]);
  assert.equal(View.csvCell("=1+1"), "\"'=1+1\"");
  assert.equal(View.csvCell(-2), "\"-2\"");
  assert.ok(View.reportColumns({ recentRounds: [{ date: "2027-01-01", roundName: "First Round" }] }).some((col) => col.label === "Jan 1"));
});

test("an authenticated season report updates after saves, survives a reset, and follows archive deletions", { timeout: 15000 }, async (t) => {
  const state = round("live", "2027-01-01", fixturePlayers);
  const base = await startFixtureServer(t, state, { now: "2027-01-02T02:00:00Z" });
  assert.equal((await fetch(base + "/api/season-standings")).status, 401);
  const create = await fetch(base + "/api/admins", { method: "POST", headers: { "Content-Type": "application/json", "X-Admin-Pin": "2468" },
    body: JSON.stringify({ name: "Fixture Season Admin", pin: "6059" }) });
  assert.equal(create.status, 201);
  const { admin } = await create.json();
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: admin.username, pin: "6059" }) });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const get = async () => {
    const response = await fetch(base + "/api/season-standings", { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await get()).roundsCounted, 0, "a complete but unsaved round does not count");
  assert.equal((await fetch(base + "/api/season-standings?year=2026", { headers })).status, 400);
  const save = async () => {
    const response = await fetch(base + "/api/rounds", { method: "POST", headers, body: "{}" });
    assert.equal(response.status, 201);
    return (await response.json()).round.id;
  };
  const id1 = await save();
  let report = await get();
  assert.equal(report.through, "2027-01-01", "the season uses Georgetown time, not the UTC date");
  assert.equal(report.roundsCounted, 1);
  assert.doesNotMatch(JSON.stringify(report), /auditLog|undoStack|directoryId|Fixture Guest One/);
  const id2 = await save();
  assert.deepEqual(await get(), report, "a repeated save isn't a second round");
  const clear = await fetch(base + "/api/action", { method: "POST", headers, body: JSON.stringify({ type: "CLEAR_ROUND" }) });
  assert.equal(clear.status, 200);
  assert.equal((await (await fetch(base + "/api/state")).json()).date, "2027-01-01", "new rounds default to the club's date");
  assert.deepEqual(await get(), report, "starting a new round keeps the saved season results");
  for (const id of [id2, id1]) {
    const response = await fetch(`${base}/api/rounds/${id}`, { method: "DELETE", headers });
    assert.equal(response.status, 200);
  }
  assert.equal((await get()).roundsCounted, 0);
});
