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

test("starts in December 2026 and preserves distinct calendar-year windows", () => {
  const before = S.seasonWindow(null, "2026-12-31");
  assert.equal(before.year, 2026);
  assert.equal(before.start, "2026-12-10");
  assert.deepEqual(S.seasonWindow("2027", "2028-01-02"), {
    year: 2027, firstYear: 2026, lastYear: 2028, start: "2027-01-01", through: "2027-12-31"
  });
  assert.equal(S.seasonWindow("2026", "2027-01-01").through, "2026-12-31");
  assert.equal(S.seasonWindow("2025", "2027-01-01"), null);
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

test("the expanded standings fit every row and column without enlarging the table", () => {
  assert.equal(View.reportFitScale(360, 700, 1800, 2400), 0.2, "phone viewport constrained by width");
  assert.equal(View.reportFitScale(1800, 700, 1800, 2800), 0.25, "long roster constrained by height");
  assert.equal(View.reportFitScale(2000, 1000, 1600, 900), 1);
  assert.equal(View.reportFitScale(0, 0, 1600, 900), 1, "safe before the dialog is measured");
});

test("season sorting and export handle no-show rows, zero scores and untrusted names", () => {
  const rows = [{ name: "No show", matchNet: [null] }, { name: "Even", matchNet: [0] }, { name: "Winner", matchNet: [5] }];
  assert.deepEqual(View.sortRows(rows, "match0", true).map((row) => row.name), ["Winner", "Even", "No show"]);
  assert.equal(View.csvCell("=1+1"), "\"'=1+1\"");
  assert.equal(View.csvCell(-2), "\"-2\"");
  const cols = View.reportColumns({ matchDates: ["2027-01-01"] });
  assert.deepEqual(cols.map((col) => col.label), ["Name (nickname)", "Rounds Played", "Won $", "Win %", "YTD Summary", "1/1",
    "Eagles (E)", "Birdies (B)", "Sandies (SD)", "Closest to Pin", "Skins (S)", "Nets x2 FN,BN,TN", "Total Tics (YTD)", "Skill %", "Sandbag%", "Avg Tics/Round"]);
  assert.equal(cols.find((col) => col.label === "Closest to Pin").key, "kps");
  for (const col of cols.filter((col) => col.lines)) {
    assert.equal(col.lines.join(" "), col.label);
    assert.equal(col.lines.length, 2);
  }
  const csv = View.seasonCsv({ matchDates: ["2027-01-01"], tips: 3, rows: [
    { name: 'Élan "Ace" Test', division: "apprentices", net: -7, matchNet: [null], winRate: 0.5 },
    { name: "Guests", division: "guests", net: -2, matchNet: [0] }
  ] });
  const [header, apprentice, guests, tips] = csv.split("\r\n");
  assert.match(header, /^\uFEFF"Section",/);
  assert.match(header, /"YTD Summary","2027-01-01 Net \$"/);
  assert.match(apprentice, /^"DH Apprentices","Élan ""Ace"" Test","","","50%","-7","",/);
  assert.match(guests, /^"Guests","Guests","","","","-2","0",/);
  assert.match(tips, /^"BCCC Tips","","","","","3",/);
  assert.equal(tips.split(",").length, cols.length + 1);
});

async function namedAdminHeaders(base) {
  const create = await fetch(base + "/api/admins", { method: "POST", headers: { "Content-Type": "application/json", "X-Admin-Pin": "2468" },
    body: JSON.stringify({ name: "Fixture Season Admin", pin: "6059" }) });
  assert.equal(create.status, 201);
  const { admin } = await create.json();
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: admin.username, pin: "6059" }) });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

test("an authenticated season report updates after saves, survives a reset, and follows archive deletions while open", { timeout: 15000 }, async (t) => {
  const state = round("live", "2027-01-01", fixturePlayers);
  const base = await startFixtureServer(t, state, { now: "2027-01-02T02:00:00Z" });
  assert.equal((await fetch(base + "/api/season-standings")).status, 401);
  const headers = await namedAdminHeaders(base);
  const get = async () => {
    const response = await fetch(base + "/api/season-standings", { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await get()).roundsCounted, 0, "a complete but unsaved round does not count");
  assert.equal((await fetch(base + "/api/season-standings?year=2025", { headers })).status, 400);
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

const opening = {
  format: "berry-creek-season-baseline", version: 1, year: 2026, source: "Test opening ledger", trackingFrom: "2026-12-10",
  tips: 74, recentDates: ["2026-12-06", "2026-12-03"],
  associates: [["Fixture (Nickname) Old Name", 11, 6, -21, 4, 11, 3, 7, 10, 11, 2, -5]],
  apprentices: [["Fixture Apprentice", 9, 4, 50, 0, 5, 0, 3, 2, 4, null, 3]],
  guests: [["Guests", 15, 6, -200, 0, 6, 2, 1, 3, 4, -9, 4]]
};
const buildArchive = (records) => (dir) => {
  const db = new RoundHistory(path.join(dir, "rounds.sqlite"));
  try { db.replaceAll(records); } finally { db.close(); }
};

test("2026 carry-in merges stable golfers and guests, only the selected week's dates appear, and YTD is unchanged by week selection", () => {
  const directory = [{ id: "a-directory", name: "Fixture Old Name" }];
  const baseline = S.linkBaseline(S.validateBaseline(opening), directory);
  directory[0].name = "Fixture Renamed";
  const today = "2026-12-12";
  const appRound = round("new", "2026-12-10", fixturePlayers);
  const summary = S.summarizeRounds([saved("today-1", appRound), saved("today-2", appRound)]);
  const report = S.standingsReport(S.seasonWindow(null, today), summary, directory, new Set(), baseline);
  const current = S.standingsForWeek(report, null);
  const last = S.standingsForWeek(report, "2026-11-30");
  assert.deepEqual(current.matchDates, ["2026-12-10"]);
  assert.deepEqual(last.matchDates, ["2026-12-03", "2026-12-06"]);
  assert.equal(current.rows.filter((row) => row.division === "guests").length, 1);
  const guests = last.rows.find((row) => row.division === "guests");
  const guestChanges = E.pointsSettlement(appRound.players, E.COURSE, appRound.settings).entries.filter((entry) => ["c", "d"].includes(entry.playerId))
    .reduce((sum, entry) => sum + entry.settledNet, 0) * 2;
  assert.equal(guests.net, -200 + guestChanges);
  assert.deepEqual(guests.matchNet, [4, -9]);
  assert.deepEqual(current.rows.find((row) => row.division === "guests").matchNet, [guestChanges]);
  assert.equal(last.rows.find((row) => row.division === "associates").rounds, 13);
  assert.deepEqual(current.rows.map(({ net }) => net), last.rows.map(({ net }) => net));
  assert.equal(S.standingsForWeek({ ...report, through: "2026-12-14" }, null).week, "2026-12-14");
  const reset = S.standingsReport(S.seasonWindow(null, "2027-01-01"), S.summarizeRounds([]), directory, new Set(), baseline);
  assert.equal(reset.rows.length, 1);
  assert.equal(reset.rows[0].name, "Fixture Renamed");
  assert.equal(reset.rows[0].rounds, 0);
  assert.equal(reset.rows[0].net, 0);
});

test("the by-name report lists each saved player even before a match", () => {
  const directory = [{ id: "id-z", name: "Zed Test" }, { id: "id-a", name: "April Test" }];
  const report = S.standingsReport(S.seasonWindow(null, "2027-01-01"), S.summarizeRounds([]), directory, new Set());
  const week = S.standingsForWeek(report, null);
  assert.deepEqual(View.sortRows(week.rows, "name", false).map((row) => row.name), ["April Test", "Zed Test"]);
  assert.ok(week.rows.every((row) => row.rounds === 0 && row.net === 0 && row.winRate === null));
});

test("the bowling trophy is for the unique lowest non-guest net below zero", () => {
  const roster = [{ division: "guests", net: -500 }, { division: "apprentices", net: -9 }, { division: "associates", net: -4 }];
  assert.equal(View.lowestSeasonNet(roster), roster[1]);
  assert.equal(View.lowestSeasonNet([...roster, { division: "associates", net: -9 }]), null);
  assert.equal(View.lowestSeasonNet([{ division: "guests", net: -500 }, { division: "associates", net: 0 }]), null);
});

test("named admin can import once; Central year turnover freezes 2026 and keeps 2027 independent", { timeout: 15000 }, async (t) => {
  const before = round("before-cutoff", "2026-12-06", fixturePlayers);
  const eligible = round("december", "2026-12-10", fixturePlayers);
  const late = round("late", "2026-12-31", fixturePlayers);
  const base = await startFixtureServer(t, undefined, { now: "2027-01-01T06:00:00Z", prepare: buildArchive([
    saved("december-early", before, "2026-12-07T01:00:00.000Z"),
    saved("december-match", eligible, "2026-12-10T21:00:00.000Z"),
    saved("late-save", late, "2027-01-01T06:00:00.000Z")
  ]) });
  const headers = await namedAdminHeaders(base);
  const post = (h = headers, data = opening) => fetch(base + "/api/season-baseline", { method: "POST", headers: h, body: JSON.stringify(data) });
  assert.equal((await post({ "Content-Type": "application/json" })).status, 403);
  assert.equal((await post(headers, { ...opening, trackingFrom: "2026-01-01" })).status, 400);
  assert.equal((await post()).status, 201);
  assert.equal((await post()).status, 409);
  const current = await (await fetch(base + "/api/season-standings", { headers })).json();
  assert.equal(current.year, 2027);
  assert.deepEqual(current.rows, []);
  const getArchived = async () => (await fetch(base + "/api/season-standings?year=2026", { headers })).json();
  const archived = await getArchived();
  assert.equal(archived.archivedAt, "2027-01-01T06:00:00.000Z");
  assert.equal(archived.roundsCounted, 1, "exclude rounds before handoff and saved after midnight");
  assert.deepEqual(archived.matchDates, ["2026-12-10"]);
  assert.match(View.seasonCsv(archived), /"2026-12-10 Net \$"/);
  assert.equal((await fetch(base + "/api/rounds/december-match", { method: "DELETE", headers })).status, 200);
  assert.deepEqual(await getArchived(), archived, "the closed report is not recomputed after archive changes");
  const backup = await (await fetch(base + "/api/system-backup", { headers })).json();
  const seasonData = backup.backup?.seasonData ?? backup.seasonData;
  assert.equal(S.validateSeasonBackup(seasonData).archives[0].year, 2026);
});

test("the server archives subsequent years and the resulting snapshot survives a database reopen", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "berry-season-archive-"));
  const file = path.join(dir, "rounds.sqlite");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new RoundHistory(file);
  const report = S.standingsReport(S.seasonWindow("2027", "2028-01-01"), S.summarizeRounds([]), [], new Set());
  assert.equal(db.storeSeasonArchive(2027, "2028-01-01T06:00:00.000Z", report), true);
  db.close();
  const reopened = new RoundHistory(file);
  try {
    assert.equal(reopened.storeSeasonArchive(2027, "2028-01-02T06:00:00.000Z", { ...report, tips: 999 }), false);
    assert.deepEqual(reopened.seasonArchive(2027).report, report);
    const data = S.validateSeasonBackup(reopened.exportSeasonData());
    reopened.replaceSeasonData(data);
    assert.deepEqual(reopened.archivedSeasonYears(), [2027]);
  } finally { reopened.close(); }
});
