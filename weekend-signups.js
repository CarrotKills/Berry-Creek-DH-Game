"use strict";

const CAPACITY = 20;
const INITIAL_PRIORITY_NAMES = Object.freeze([
  "Allan Teitelbaum", "Bryan Baker", "Chris Thoms", "Dan Ruiz", "Donnie Prather", "Gabaral Rhodes",
  "Gary Delz", "Jim Loerwald", "Les Rudesal", "Paul McCarthy", "Roy Faltesek", "Tyler Pate"
]);
const nameKey = (name) => name.replace(/\([^)]*\)/g, " ").trim().toLowerCase().replace(/\s+/g, " ");
const seedNames = new Set(INITIAL_PRIORITY_NAMES.map(nameKey));
const aliases = new Map([["les ruedesal", "les rudesal"]]);
const seedKey = (name) => aliases.get(nameKey(name)) ?? nameKey(name);

function isWeekendDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value && [0, 6].includes(date.getUTCDay());
}

function offsetDate(date, days) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

function upcomingGames(today) {
  return Array.from({ length: 14 }, (_, index) => offsetDate(today, index)).filter(isWeekendDate);
}

class WeekendSignups {
  constructor(db) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS weekend_priority_profiles (
        player_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)), seed_key TEXT UNIQUE
      );
      CREATE TABLE IF NOT EXISTS weekend_signup_closures (date TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS weekend_signup_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, player_id TEXT NOT NULL,
        name TEXT NOT NULL, locked_priority INTEGER CHECK(locked_priority IN (0, 1)), UNIQUE(date, player_id)
      );
    `);
    this.rules = db.prepare("SELECT player_id, enabled, seed_key FROM weekend_priority_profiles");
    this.seed = db.prepare("INSERT OR IGNORE INTO weekend_priority_profiles VALUES (?, 1, ?) ON CONFLICT(player_id) DO UPDATE SET seed_key = excluded.seed_key WHERE weekend_priority_profiles.seed_key IS NULL");
    this.setRule = db.prepare("INSERT INTO weekend_priority_profiles VALUES (?, ?, NULL) ON CONFLICT(player_id) DO UPDATE SET enabled = excluded.enabled");
    this.join = db.prepare("INSERT OR IGNORE INTO weekend_signup_entries(date, player_id, name) VALUES (?, ?, ?)");
    this.leave = db.prepare("DELETE FROM weekend_signup_entries WHERE date = ? AND player_id = ?");
    this.isClosed = db.prepare("SELECT date FROM weekend_signup_closures WHERE date = ?");
    this.entries = db.prepare(`
      SELECT e.player_id AS id, CASE WHEN e.locked_priority IS NOT NULL THEN e.name ELSE p.name END AS name,
             COALESCE(e.locked_priority, r.enabled, 0) AS priority
      FROM weekend_signup_entries e
      LEFT JOIN players p ON p.id = e.player_id
      LEFT JOIN weekend_priority_profiles r ON r.player_id = e.player_id
      WHERE e.date = ? AND (p.id IS NOT NULL OR e.locked_priority IS NOT NULL)
      ORDER BY priority DESC, e.seq ASC
    `);
  }

  seedPriority(players) {
    const rules = this.rules.all();
    const linked = new Map(rules.filter((rule) => rule.seed_key).map((rule) => [rule.seed_key, rule.player_id]));
    const missing = [];
    for (const name of INITIAL_PRIORITY_NAMES) {
      const key = nameKey(name);
      const matches = players.filter((player) => seedKey(player.name) === key);
      if (linked.has(key)) {
        if (!players.some((player) => player.id === linked.get(key))) missing.push(name);
      } else if (matches.length === 1) {
        this.seed.run(matches[0].id, key);
      } else {
        missing.push(name);
      }
    }
    return missing;
  }

  priorityIds(players) {
    const rules = this.rules.all();
    const linked = new Set(rules.map((rule) => rule.seed_key).filter(Boolean));
    const explicit = new Set(rules.map((rule) => rule.player_id));
    const priority = new Set(rules.filter((rule) => rule.enabled).map((rule) => rule.player_id));
    // Same defaults as weekend signups, without writing anything on a standings GET.
    for (const key of seedNames) {
      if (linked.has(key)) continue;
      const matches = players.filter((player) => seedKey(player.name) === key);
      if (matches.length === 1 && !explicit.has(matches[0].id)) priority.add(matches[0].id);
    }
    return priority;
  }

  dashboard(today, playerId, isAdmin, players) {
    const unmatched = this.seedPriority(players);
    const games = upcomingGames(today).map((date) => {
      const opens = offsetDate(date, -7);
      const closed = Boolean(this.isClosed.get(date));
      const ordered = this.entries.all(date);
      const index = ordered.findIndex((entry) => entry.id === playerId);
      const confirmed = ordered.slice(0, CAPACITY).map((entry) => isAdmin ? { id: entry.id, name: entry.name } : { name: entry.name });
      return {
        date, opens, status: closed ? "closed" : today < opens ? "upcoming" : "open", capacity: CAPACITY,
        confirmed, waitlistCount: Math.max(0, ordered.length - CAPACITY),
        mine: index < 0 ? null : { status: index < CAPACITY ? "confirmed" : "waitlisted", position: Math.max(0, index - CAPACITY + 1), priority: Boolean(ordered[index].priority) },
        ...(isAdmin && { waitlist: ordered.slice(CAPACITY).map(({ name }) => ({ name })) })
      };
    });
    const flags = isAdmin ? new Map(this.rules.all().map((rule) => [rule.player_id, Boolean(rule.enabled)])) : null;
    return { canJoin: Boolean(playerId), games, ...(isAdmin && { priorityPlayers: players.map(({ id, name }) => ({ id, name, priority: flags.get(id) ?? false })), unmatched }) };
  }

  setSignup(date, player, joining) {
    if (joining) this.join.run(date, player.id, player.name);
    else this.leave.run(date, player.id);
  }

  setPriority(playerId, priority) { this.setRule.run(playerId, Number(priority)); }

  setClosed(date, closed) {
    if (Boolean(this.isClosed.get(date)) === closed) return false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (closed) {
        this.db.prepare("INSERT INTO weekend_signup_closures VALUES (?)").run(date);
        this.db.prepare(`UPDATE weekend_signup_entries
          SET locked_priority = COALESCE((SELECT enabled FROM weekend_priority_profiles WHERE player_id = weekend_signup_entries.player_id), 0),
              name = (SELECT name FROM players WHERE id = weekend_signup_entries.player_id)
          WHERE date = ? AND player_id IN (SELECT id FROM players)`).run(date);
      } else {
        this.db.prepare("DELETE FROM weekend_signup_closures WHERE date = ?").run(date);
        this.db.prepare("UPDATE weekend_signup_entries SET locked_priority = NULL WHERE date = ?").run(date);
      }
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  exportAll() {
    return {
      entries: this.db.prepare("SELECT date, player_id, name, locked_priority FROM weekend_signup_entries ORDER BY seq").all(),
      priority: this.rules.all(),
      closed: this.db.prepare("SELECT date FROM weekend_signup_closures ORDER BY date").all().map((row) => row.date)
    };
  }

  static validateBackup(value) {
    const id = (value) => typeof value === "string" && value.length > 0 && value.length <= 100;
    const flag = (value) => value === 0 || value === 1;
    if (!value || !Array.isArray(value.entries) || !Array.isArray(value.priority) || !Array.isArray(value.closed) ||
        !value.closed.every(isWeekendDate) || value.entries.some((row) => !row || !isWeekendDate(row.date) || !id(row.player_id) || typeof row.name !== "string" || row.name.length > 40 || (row.locked_priority !== null && !flag(row.locked_priority))) ||
        value.priority.some((row) => !row || !id(row.player_id) || !flag(row.enabled) || (row.seed_key !== null && !seedNames.has(row.seed_key)))) throw new Error("The weekend signup data in the backup is invalid");
    return value;
  }

  replaceAll(value) {
    WeekendSignups.validateBackup(value);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM weekend_signup_entries; DELETE FROM weekend_priority_profiles; DELETE FROM weekend_signup_closures;");
      const insertEntry = this.db.prepare("INSERT INTO weekend_signup_entries(date, player_id, name, locked_priority) VALUES (?, ?, ?, ?)");
      const insertPriority = this.db.prepare("INSERT INTO weekend_priority_profiles VALUES (?, ?, ?)");
      const insertClosed = this.db.prepare("INSERT INTO weekend_signup_closures VALUES (?)");
      value.entries.forEach((row) => insertEntry.run(row.date, row.player_id, row.name, row.locked_priority));
      value.priority.forEach((row) => insertPriority.run(row.player_id, row.enabled, row.seed_key));
      value.closed.forEach((date) => insertClosed.run(date));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

module.exports = { WeekendSignups, CAPACITY, INITIAL_PRIORITY_NAMES, upcomingGames, offsetDate };
