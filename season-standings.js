"use strict";

const E = require("./score-engine.js");
const R = require("./round-state.js");

const FIRST_YEAR = 2027;
const nameKey = (name) => String(name ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

function seasonWindow(requested, today) {
  const lastYear = Math.max(FIRST_YEAR, Number(today.slice(0, 4)));
  const year = requested === null ? lastYear : /^\d{4}$/.test(requested) ? Number(requested) : 0;
  if (year < FIRST_YEAR || year > lastYear) return null;
  const start = `${year}-01-01`;
  return { year, firstYear: FIRST_YEAR, lastYear, start, through: today < `${year}-12-31` ? today : `${year}-12-31` };
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

// The archive supplies one latest completed snapshot per round, newest round date first.
function summarizeRounds(rounds) {
  const performances = new Map();
  const recentRounds = [];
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
        recentNet: [null, null]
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
    });
  }
  return { roundsCounted, tips, recentRounds, rows: [...performances.values()] };
}

function standingsReport(window, summary, savedPlayers, associates) {
  const profiles = new Map(savedPlayers.map((player) => [player.id, player]));
  const rows = summary.rows.map(({ directoryId, guest, ...stats }) => {
    const skill = stats.eagleTics + stats.birdies + stats.sandies + stats.kps;
    const handicap = stats.skins + stats.netTics;
    const totalTics = skill + handicap;
    return {
      ...stats,
      name: profiles.get(directoryId)?.name || stats.name,
      division: guest ? "guests" : associates.has(directoryId) ? "associates" : "apprentices",
      winRate: stats.wins / stats.rounds,
      totalTics, skillShare: totalTics ? skill / totalTics : null, sandbagShare: totalTics ? handicap / totalTics : null,
      averageTics: totalTics / stats.rounds
    };
  });
  return { ...window, roundsCounted: summary.roundsCounted, tips: summary.tips, recentRounds: summary.recentRounds, rows };
}

module.exports = { seasonWindow, summarizeRounds, standingsReport };
