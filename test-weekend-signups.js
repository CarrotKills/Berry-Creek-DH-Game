"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const PlayerDatabase = require("./player-database.js");
const { WeekendSignups, CAPACITY, INITIAL_PRIORITY_NAMES, upcomingGames } = require("./weekend-signups.js");
const { centralClock } = require("./index-update-schedule.js");

assert.equal(CAPACITY, 20);
assert.equal(INITIAL_PRIORITY_NAMES.length, 12);
assert.deepEqual(upcomingGames("2026-11-30"), ["2026-12-05", "2026-12-06", "2026-12-12", "2026-12-13"]);
assert.equal(centralClock(new Date("2026-12-05T05:59:00Z")).date, "2026-12-04");
assert.equal(centralClock(new Date("2026-12-05T06:00:00Z")).date, "2026-12-05");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "berry-creek-weekend-"));
const file = path.join(temp, "players.sqlite");
let directory = new PlayerDatabase(file);
try {
  let signups = new WeekendSignups(directory.db);
  const today = "2026-11-30";
  const saturday = "2026-12-05";
  const sunday = "2026-12-06";
  const create = (name) => directory.create({ name, teeKey: "championship", ghin: 10 });
  const regular = Array.from({ length: 22 }, (_, index) => create(`Regular ${index + 1}`));
  const priority = create("Roy Faltesek");
  const alias = create("Les (Lester) Ruedesal");
  const ambiguousOne = create("Allan Teitelbaum");
  const ambiguousTwo = create("Allan Teitelbaum");
  const view = (p, admin = false) => signups.dashboard(today, p?.id, admin, directory.list());
  const game = (p, date = saturday, admin = false) => view(p, admin).games.find((entry) => entry.date === date);
  const admin = view(null, true);
  assert.equal(admin.priorityPlayers.find((p) => p.id === alias.id).priority, true);
  assert.equal(admin.priorityPlayers.find((p) => p.id === ambiguousOne.id).priority, false);
  assert.equal(admin.priorityPlayers.find((p) => p.id === ambiguousTwo.id).priority, false);
  assert.ok(admin.unmatched.includes("Allan Teitelbaum"));
  assert.equal(view(null).games[2].status, "upcoming");

  regular.forEach((player) => signups.setSignup(saturday, player, true));
  signups.setSignup(saturday, regular[0], true); // Retries don't create a second entry or lose the original timestamp.
  signups.setSignup(sunday, regular[19], true);
  assert.equal(game(regular[19]).mine.status, "confirmed");
  assert.equal(game(regular[20]).mine.position, 1);
  assert.equal(game(regular[19], sunday).confirmed.length, 1);
  signups.setSignup(saturday, priority, true);
  assert.equal(game(priority).mine.status, "confirmed");
  assert.deepEqual(game(regular[19]).mine, { status: "waitlisted", position: 1, priority: false });
  assert.equal(game(regular[20]).mine.position, 2);
  assert.equal(game(regular[18]).mine.status, "confirmed");
  assert.equal(game(regular[19], sunday).mine.status, "confirmed");
  assert.equal(game(regular[19]).confirmed.length, CAPACITY);
  assert.deepEqual(Object.keys(game(regular[19]).confirmed[0]), ["name"], "Non-admin dashboards don't expose saved-player IDs");
  signups.setSignup(saturday, regular[0], false);
  assert.equal(game(regular[19]).mine.status, "confirmed", "The bumped player should retain their place ahead of newer waitlist members");

  directory.update(priority.id, { name: "Roy Renamed" });
  assert.equal(game(priority).mine.priority, true, "Priority follows the profile ID across name edits");
  assert.equal(signups.setClosed(saturday, true), true);
  signups.setPriority(priority.id, false);
  assert.equal(game(priority).mine.priority, true, "Closing preserves the roster's priority order");
  const backup = signups.exportAll();
  directory.close();
  directory = new PlayerDatabase(file);
  signups = new WeekendSignups(directory.db);
  assert.equal(game(priority).status, "closed");
  assert.deepEqual(signups.exportAll(), backup);
  signups.setClosed(saturday, false);
  assert.equal(game(priority).mine.status, "waitlisted");
  signups.replaceAll(backup);
  assert.equal(game(priority).mine.status, "confirmed");
  assert.equal(game(priority).status, "closed");
  assert.equal(game(regular[19], sunday).mine.status, "confirmed");

  const extraPriority = [...regular.slice(0, 20), alias];
  extraPriority.forEach((p) => { signups.setPriority(p.id, true); signups.setSignup(sunday, p, true); });
  assert.equal(game(alias, sunday).mine.position, 1, "A late priority player can't bump an existing priority player");
  assert.equal(game(regular[19], sunday).mine.status, "confirmed");
} finally {
  directory.close();
}

console.log("Weekend signup, waitlist, priority, and persistence tests passed.");
