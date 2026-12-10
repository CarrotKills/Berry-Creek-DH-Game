(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.BerryCreekLiveSync = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  function snapshot(round) {
    const { auditLog, undoStack, ...live } = round;
    return { ...live, hasMeaningfulHistory: Boolean(auditLog?.some((entry) => entry.type !== "CLEAR_ROUND")) };
  }

  // Only these two reducers are guaranteed to touch just one player's hole
  // and group activity (in addition to the server-only audit and undo data).
  function scorePatch(before, after, action) {
    if (!["SET_SCORE", "SET_SANDY"].includes(action.type)) return null;
    const { playerId, holeIndex: rawHole } = action.payload;
    const player = after.players.find((item) => item.id === playerId);
    const holeIndex = Number(rawHole);
    if (!player || !Number.isInteger(holeIndex) || holeIndex < 0 || holeIndex >= 18 ||
        before.roundId !== after.roundId || before.scoreEpoch !== after.scoreEpoch ||
        ![before.revision, before.revision + 1].includes(after.revision)) return null;
    return {
      roundId: after.roundId, scoreEpoch: after.scoreEpoch,
      fromRevision: before.revision, revision: after.revision,
      playerId, holeIndex, score: player.scores[holeIndex], sandy: player.sandies[holeIndex],
      groupActivity: after.groupActivity[player.group] || null
    };
  }

  function applyScorePatch(round, patch) {
    if (!round || !patch || round.roundId !== patch.roundId || round.scoreEpoch !== patch.scoreEpoch ||
        !Number.isSafeInteger(patch.revision)) return { status: "gap" };
    if (patch.revision <= round.revision) return { status: "covered" };
    if (patch.fromRevision !== round.revision || patch.revision !== round.revision + 1) return { status: "gap" };
    const { playerId, holeIndex, score, sandy, groupActivity } = patch;
    const index = round.players.findIndex((player) => player.id === playerId);
    if (index < 0 || !Number.isInteger(holeIndex) || holeIndex < 0 || holeIndex >= 18 ||
        !(score === "" || Number.isInteger(score)) || typeof sandy !== "boolean") return { status: "gap" };
    const player = round.players[index];
    const players = [...round.players];
    const scores = [...player.scores];
    const sandies = [...player.sandies];
    scores[holeIndex] = score;
    sandies[holeIndex] = sandy;
    players[index] = { ...player, scores, sandies };
    return { status: "applied", round: {
      ...round, players, revision: patch.revision, hasMeaningfulHistory: true,
      groupActivity: groupActivity ? { ...round.groupActivity, [player.group]: groupActivity } : round.groupActivity
    } };
  }

  return { snapshot, scorePatch, applyScorePatch };
});
