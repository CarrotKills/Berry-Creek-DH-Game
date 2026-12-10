"use strict";

const E = require("./score-engine.js");
const R = require("./round-state.js");

const FIRST_YEAR = 2026;
const BASELINE_START = "2026-12-10";
const nameKey = (name) => String(name ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const baselineKey = (name) => {
  const key = String(name ?? "").replace(/\([^)]*\)/g, " ").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
  return key === "lesruedesal" ? "lesrudesal" : key;
};
const countFields = ["rounds", "wins", "net", "eagleTics", "birdies", "sandies", "kps", "skins", "netTics"];
const divisions = ["associates", "apprentices", "guests"];

function seasonWindow(requested, today) {
  const lastYear = Math.max(FIRST_YEAR, Number(today.slice(0, 4)));
  const year = requested === null ? lastYear : /^\d{4}$/.test(requested) ? Number(requested) : 0;
  if (year < FIRST_YEAR || year > lastYear) return null;
  const start = year === FIRST_YEAR ? BASELINE_START : `${year}-01-01`;
  return { year, firstYear: FIRST_YEAR, lastYear, start, through: today < `${year}-12-31` ? today : `${year}-12-31` };
}

function seasonClosesAt(year) {
  return new Date(`${year + 1}-01-01T00:00:00-06:00`).toISOString();
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

function validAmount(value, minimum = -1e7) { return Number.isSafeInteger(value) && value >= minimum && value <= 1e7; }

function validateBaseline(value, { allowLinks = false } = {}) {
  const invalid = () => { throw new Error("That file is not a valid 2026 DH Game opening standings import."); };
  if (value?.format !== "berry-creek-season-baseline" || value.version !== 1 || value.year !== FIRST_YEAR ||
      value.trackingFrom !== BASELINE_START || !validAmount(value.tips, 0) || typeof value.source !== "string" ||
      !value.source.trim() || value.source.length > 100 || !Array.isArray(value.recentDates) ||
      value.recentDates.length > 2 || value.recentDates.some((date, i) => !validDate(date) || !date.startsWith("2026-") ||
        date >= BASELINE_START || (i && date >= value.recentDates[i - 1]))) invalid();
  const seen = new Set();
  const groups = {};
  for (const division of divisions) {
    if (!Array.isArray(value[division]) || value[division].length > (division === "guests" ? 1 : 200)) invalid();
    groups[division] = value[division].map((tuple) => {
      if (!Array.isArray(tuple) || tuple.length < 10 || tuple.length > 10 + value.recentDates.length ||
          typeof tuple[0] !== "string" || !tuple[0].trim() || tuple[0].length > 100 ||
          !countFields.every((key, index) => validAmount(tuple[index + 1], key === "net" ? -1e7 : 0)) ||
          tuple[2] > tuple[1] || tuple.slice(10).some((amount) => amount !== null && !validAmount(amount))) invalid();
      const identity = baselineKey(tuple[0]);
      if (!identity || seen.has(identity) || (identity === "guests") !== (division === "guests")) invalid();
      seen.add(identity);
      return [tuple[0].trim(), ...tuple.slice(1)];
    });
  }
  if (!groups.associates.length && !groups.apprentices.length) invalid();
  const links = {};
  const used = new Set();
  if (allowLinks && value.links !== undefined) {
    if (!value.links || typeof value.links !== "object" || Array.isArray(value.links)) invalid();
    for (const [key, id] of Object.entries(value.links)) {
      if (!seen.has(key) || key === "guests" || typeof id !== "string" || !id || id.length > 100 || used.has(id)) invalid();
      Object.defineProperty(links, key, { value: id, enumerable: true });
      used.add(id);
    }
  }
  return { format: value.format, version: value.version, year: value.year, source: value.source,
    trackingFrom: value.trackingFrom, tips: value.tips, recentDates: value.recentDates.slice(), ...groups, links };
}

function linkBaseline(baseline, profiles) {
  const links = Object.create(null);
  for (const [name] of [...baseline.associates, ...baseline.apprentices]) {
    const key = baselineKey(name);
    const matches = profiles.filter((player) => baselineKey(player.name) === key);
    if (matches.length === 1) links[key] = matches[0].id;
  }
  return { ...baseline, links };
}

function addBaseline(summary, baseline, profiles) {
  const rows = summary.rows.map((row) => ({ ...row, recentNet: row.recentNet.slice(), dailyNet: { ...row.dailyNet } }));
  const unclaimed = new Set(rows);
  const indexedProfiles = new Map(profiles.map((profile) => [profile.id, profile]));
  const recentRounds = [...summary.recentRounds, ...baseline.recentDates.map((date) => ({ date, roundName: "2026 opening standings" }))].slice(0, 2);
  for (const division of divisions) for (const [name, ...values] of baseline[division]) {
    const guest = division === "guests";
    const key = baselineKey(name);
    const profileMatches = !guest ? profiles.filter((player) => baselineKey(player.name) === key) : [];
    const id = (Object.hasOwn(baseline.links, key) ? baseline.links[key] : "") ||
      (profileMatches.length === 1 ? profileMatches[0].id : "");
    let matches = [...unclaimed].filter((row) => guest ? row.guest : !row.guest && (id ?
      row.directoryId === id : !profileMatches.length && (baselineKey(row.name) === key || baselineKey(indexedProfiles.get(row.directoryId)?.name) === key)));
    if (!guest && id && !matches.length && profileMatches.length <= 1) matches = [...unclaimed].filter((row) => !row.guest && !row.directoryId && baselineKey(row.name) === key);
    // If the roster is ambiguous, leave the opening and new results separate instead of merging two golfers.
    const row = matches.length === 1 ? matches[0] : {
      name, directoryId: id, guest, ...Object.fromEntries(countFields.map((field) => [field, 0])), recentNet: [null, null], dailyNet: {}
    };
    if (matches.length !== 1) rows.push(row);
    unclaimed.delete(row);
    row.baselineName = name;
    row.baselineDivision = division;
    if (id && !row.directoryId) row.directoryId = id;
    countFields.forEach((field, index) => { row[field] += values[index]; });
    recentRounds.forEach((_, index) => {
      const baselineIndex = index - summary.recentRounds.length;
      if (baselineIndex >= 0) row.recentNet[index] = values[9 + baselineIndex] ?? null;
    });
    baseline.recentDates.forEach((date, index) => {
      if (values[9 + index] != null) row.dailyNet[date] = values[9 + index];
    });
  }
  return { ...summary, rows, tips: summary.tips + baseline.tips, recentRounds,
    playedDates: [...new Set([...summary.playedDates, ...baseline.recentDates])].sort() };
}

// The archive supplies one latest completed snapshot per round, newest round date first.
function summarizeRounds(rounds) {
  const performances = new Map();
  const recentRounds = [];
  const playedDates = new Set();
  let roundsCounted = 0;
  let tips = 0;
  for (const archived of rounds) {
    if (!validDate(archived.date)) continue;
    const round = R.normalizeState(archived.state);
    // Archive metadata is a filter, not a substitute for checking scores.
    if (!round.players.every((player) => player.scores.every((score) => Number(score) >= 1))) continue;
    const players = E.gamePlayers(round.players);
    if (!E.isRoundComplete(players)) continue;
    const tics = E.roundTicSummaries(players, E.COURSE, round.settings);
    const points = tics.map((item) => item.pointsEarned);
    const sum = points.reduce((a, b) => a + b, 0);
    // A player's points are earned against each other player; all other earned
    // points are owed once. Use the same settlement/rounding as the daily view.
    const settled = E.settlePointValues(points.map((own) => own * (players.length - 1) - (sum - own)));
    const recentIndex = recentRounds.length < 2 ? recentRounds.length : -1;
    if (recentIndex >= 0) recentRounds.push({ date: archived.date, roundName: round.roundName });
    playedDates.add(archived.date);
    tips += settled.tips;
    roundsCounted++;

    players.forEach((player, index) => {
      const name = player.name.trim() || "Unnamed player";
      const nameId = nameKey(player.name);
      // Stable directory IDs survive name changes. Legacy non-guest players with
      // no ID are tracked by exact normalized name, not fuzzy matches.
      const key = player.isGuest ? "guests" : player.directoryId ? `id:${player.directoryId}` : nameId ? `name:${nameId}` : `unlinked:${archived.id}:${index}`;
      if (!performances.has(key)) performances.set(key, {
        name: player.isGuest ? "Guests" : name,
        directoryId: player.isGuest ? "" : player.directoryId,
        guest: player.isGuest,
        rounds: 0, wins: 0, net: 0, eagleTics: 0, birdies: 0, sandies: 0, kps: 0, skins: 0, netTics: 0,
        recentNet: [null, null], dailyNet: {}
      });
      const row = performances.get(key);
      const item = tics[index];
      const net = settled.settledValues[index];
      row.rounds++;
      if (net > 0) row.wins++;
      row.net += net;
      row.eagleTics += item.eagles * 2;
      row.birdies += item.birdies - item.eagles; // Eagles already get both tics in their own column.
      row.sandies += item.sandies;
      row.kps += item.kps;
      row.skins += item.skins;
      row.netTics += item.frontWeight + item.backWeight + item.totalNetWeight;
      if (recentIndex >= 0) row.recentNet[recentIndex] = (row.recentNet[recentIndex] ?? 0) + net;
      row.dailyNet[archived.date] = (row.dailyNet[archived.date] ?? 0) + net;
    });
  }
  return { roundsCounted, tips, recentRounds, rows: [...performances.values()], playedDates: [...playedDates].sort() };
}

function standingsReport(window, summary, savedPlayers, associates, baseline = null) {
  if (baseline && window.year === FIRST_YEAR) summary = addBaseline(summary, baseline, savedPlayers);
  const profiles = new Map(savedPlayers.map((player) => [player.id, player]));
  const roster = summary.rows.map((row) => ({ ...row }));
  const represented = new Set(roster.map((row) => row.directoryId).filter(Boolean));
  for (const profile of profiles.values()) {
    if (represented.has(profile.id)) continue;
    const key = baselineKey(profile.name);
    const matchingProfiles = savedPlayers.filter((player) => baselineKey(player.name) === key);
    const matches = roster.filter((row) => !row.guest && !row.directoryId && baselineKey(row.name) === key);
    if (key && matchingProfiles.length === 1 && matches.length === 1) {
      matches[0].directoryId = profile.id;
    } else {
      roster.push({ name: profile.name, directoryId: profile.id, guest: false,
        ...Object.fromEntries(countFields.map((field) => [field, 0])), recentNet: [null, null], dailyNet: {} });
    }
  }
  const rows = roster.map(({ directoryId, guest, baselineName, baselineDivision, ...stats }) => {
    const skill = stats.eagleTics + stats.birdies + stats.sandies + stats.kps;
    const handicap = stats.skins + stats.netTics;
    const totalTics = skill + handicap;
    return {
      ...stats,
      name: baselineName || profiles.get(directoryId)?.name || stats.name,
      division: baselineDivision || (guest ? "guests" : associates.has(directoryId) ? "associates" : "apprentices"),
      winRate: stats.rounds ? stats.wins / stats.rounds : null,
      totalTics, skillShare: totalTics ? skill / totalTics : null, sandbagShare: totalTics ? handicap / totalTics : null,
      averageTics: stats.rounds ? totalTics / stats.rounds : null
    };
  });
  return { ...window, baseline: window.year === FIRST_YEAR && baseline ? { source: baseline.source, trackingFrom: BASELINE_START } : null,
    roundsCounted: summary.roundsCounted, tips: summary.tips, recentRounds: summary.recentRounds, playedDates: summary.playedDates, rows };
}

function shiftDate(date, days) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

function weekOf(date) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return shiftDate(date, -((day + 6) % 7));
}

// Keep daily balances in the archive. Phones only receive columns for one week.
function standingsForWeek(report, requestedWeek) {
  const { playedDates = [], recentRounds, rows, ...base } = report;
  const available = [...new Set(playedDates.map(weekOf))].sort().reverse();
  const defaultWeek = report.archivedAt && available.length ? available[0] : weekOf(report.through);
  const weeks = [...new Set([defaultWeek, ...available])].sort().reverse();
  const week = weeks.includes(requestedWeek) ? requestedWeek : defaultWeek;
  const weekEnd = shiftDate(week, 6);
  const matchDates = playedDates.filter((date) => date >= week && date <= weekEnd);
  return { ...base, matchDates, week, defaultWeek, weekEnd,
    weeks: weeks.map((start) => ({ start, end: shiftDate(start, 6) })),
    rows: rows.map(({ dailyNet, recentNet, ...row }) => ({ ...row, matchNet: matchDates.map((date) => dailyNet?.[date] ?? null) }))
  };
}

function validateSeasonBackup(value) {
  if (!value || !Array.isArray(value.archives) || value.archives.length > 150) throw new Error("The backup season archive is invalid.");
  const seen = new Set();
  const archives = value.archives.map(({ year, archivedAt, report } = {}) => {
    if (!Number.isSafeInteger(year) || year < FIRST_YEAR || year > 9998 || seen.has(year) ||
        !Number.isFinite(Date.parse(archivedAt)) || report?.year !== year || report.through !== `${year}-12-31` ||
        !validAmount(report.roundsCounted, 0) || !validAmount(report.tips, 0) || !Array.isArray(report.rows) ||
        report.rows.length > 5000 || !Array.isArray(report.recentRounds) || report.recentRounds.length > 2 ||
        !Array.isArray(report.playedDates) || report.playedDates.length > 366 || report.playedDates.some((date) => !validDate(date)) ||
        report.recentRounds.some((round) => !round || !validDate(round.date) || typeof round.roundName !== "string") ||
        report.rows.some((row) => !row || typeof row.name !== "string" || !divisions.includes(row.division) ||
          !countFields.every((field) => validAmount(row[field], field === "net" ? -1e7 : 0)) || !Number.isSafeInteger(row.totalTics) ||
          ![row.winRate, row.skillShare, row.sandbagShare, row.averageTics].every((metric) => metric === null || Number.isFinite(metric)) ||
          !row.dailyNet || typeof row.dailyNet !== "object" || Array.isArray(row.dailyNet) ||
          Object.entries(row.dailyNet).some(([date, amount]) => !report.playedDates.includes(date) || !validAmount(amount)) ||
          !Array.isArray(row.recentNet) || row.recentNet.length !== 2 || row.recentNet.some((amount) => amount !== null && !validAmount(amount)))) {
      throw new Error("The backup contains an invalid season snapshot.");
    }
    seen.add(year);
    return { year, archivedAt, report };
  });
  return { baseline: value.baseline ? validateBaseline(value.baseline, { allowLinks: true }) : null, archives };
}

module.exports = { FIRST_YEAR, BASELINE_START, seasonWindow, seasonClosesAt, summarizeRounds, standingsReport, standingsForWeek, validateBaseline, linkBaseline, validateSeasonBackup };
