"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const R = require("./round-state.js");
const app = fs.readFileSync("app.js", "utf8");
const section = (first, next) => app.slice(app.indexOf(first), app.indexOf(next));
const baseline = R.normalizeState({
  roundId: "test-round", revision: 10,
  players: [{ id: "first", group: "A" }, { id: "next", group: "A" }, { id: "other", group: "B" }]
});
const disk = new Map();
const requests = [];
let id = 0;
function mount(base = baseline) {
  const client = vm.createContext({
    R, LiveSync: require("./live-round-sync.js"), roundBase: base, state: base, latestRoundSnapshot: base, SCORE_OUTBOX_KEY: "scores",
    submittingScores: false, submittingScoreId: "", scoreRetryTimer: undefined, scoreStorageAvailable: true,
    connectionMode: "live", spectatorMode: false, selectedGroup: "A", groupWasChosen: true,
    publicLeaderboard: null, scoreOwner: () => "player:scorekeeper", makeId: () => String(++id),
    readLocalItem: (key) => disk.get(key), writeLocalItem: (key, value) => { disk.set(key, value); return true; },
    setTimeout: () => 1, clearTimeout() {}, AbortController, showToast() {}, setScoreSyncStatus() {},
    document: { body: { dataset: { activeView: "score" } } },
    render() {}, renderGroupScoring() {}, saveLocal() {}, applyUserGroupDefault() {},
    refreshState: async () => { throw new Error("Unexpected full refresh"); },
    postAction: (action, _, options) => new Promise((resolve, reject) => requests.push({ action, options, resolve, reject }))
  });
  vm.runInContext(section("  function loadScoreOutbox(", "  function scoreOwner(") +
    section("  function rebuildVisibleScores(", "  function loadPreferences(") +
    section("  function acceptServerState(", "  async function refreshState(") +
    section("  function acceptScorePatch(", "  function scheduleLiveScoreRender(") +
    section("  function scoreDraftFor(", "  async function reviewScore(") +
    "\nscoreOutbox = loadScoreOutbox(); rebuildVisibleScores();", client);
  return client;
}
const scores = (client) => Array.from(client.state.players, (player) => player.scores[0]);
const tick = () => new Promise(setImmediate);

(async () => {
  const client = mount();
  client.queueScore("first", 0, 4, "");
  client.queueScore("next", 0, 5, "");
  assert.deepEqual(scores(client), [4, 5, ""]);
  assert.equal(requests.length, 1, "Do not send the second score before the first reply");
  assert.equal(JSON.parse(disk.get("scores")).length, 2, "Both taps must be on disk while the first request is still in flight");
  assert.equal(client.acceptServerState(baseline), true);
  assert.deepEqual(scores(client), [4, 5, ""], "An older broadcast must not clear either pending score");
  client.selectedGroup = "B";
  const firstSaved = R.applyAction(baseline, requests[0].action);
  const firstPatch = require("./live-round-sync.js").scorePatch(baseline, firstSaved, requests[0].action);
  assert.equal(client.acceptScorePatch(firstPatch), true, "The SSE update may arrive before the POST ack");
  requests[0].resolve({ patch: firstPatch });
  await tick();
  assert.deepEqual(scores(client), [4, 5, ""], "The first acknowledgement must not clear the next score");
  assert.equal(client.acceptServerState(baseline), false, "Reject a response older than the acknowledged server revision");
  assert.equal(requests[1].options.group, "A", "Retain the group where the score was entered");
  assert.equal(requests[1].action.payload.expectedRoundId, "test-round");
  requests[1].reject(new TypeError("Network dropped after submitting"));
  await tick();
  assert.deepEqual(scores(client), [4, 5, ""]);
  const resumed = mount(firstSaved);
  assert.deepEqual(scores(resumed), [4, 5, ""], "An unacknowledged score survives re-opening the app");
  const syncing = resumed.flushScoreOutbox();
  assert.equal(requests[2].action.payload.score, 5);
  const serverConflict = R.applyAction(firstSaved, { type: "SET_SCORE", payload: { playerId: "next", holeIndex: 0, score: 6 } });
  requests[2].reject(Object.assign(new Error("Score changed on another device"), { serverRejected: true, state: serverConflict }));
  await syncing;
  assert.deepEqual(scores(resumed), [4, 6, ""], "A genuine server conflict must not be overwritten");
  assert.equal(JSON.parse(disk.get("scores"))[0].score, 5, "Keep the attempted score for review");
  assert.match(JSON.parse(disk.get("scores"))[0].error, /another device/);
  resumed.queueScore("next", 0, 5, 6);
  requests[3].resolve({ state: R.applyAction(serverConflict, requests[3].action) });
  await tick();
  assert.equal(JSON.parse(disk.get("scores")).length, 0);
  assert.deepEqual(scores(resumed), [4, 5, ""]);

  resumed.connectionMode = "offline";
  resumed.queueScore("other", 0, 7, "");
  resumed.queueScore("other", 0, 8, 7);
  assert.equal(JSON.parse(disk.get("scores")).length, 1);
  assert.equal(JSON.parse(disk.get("scores"))[0].expectedScore, "", "Offline edits to the same cell should retain the original server value for conflict detection");
  assert.deepEqual(scores(resumed), [4, 5, 8]);
  const reset = { ...R.applyAction(resumed.roundBase, { type: "RESET_SCORES" }), scoreEpoch: "after-reset" };
  assert.equal(resumed.acceptServerState(reset), true);
  assert.deepEqual(scores(resumed), ["", "", ""], "A deliberate reset does not replay drafts from before it");
  await resumed.flushScoreOutbox();
  assert.equal(requests.length, 4);
  console.log("Rapid score entry, stale snapshots, offline restart, and conflict recovery tests passed.");
})().catch((error) => { console.error(error); process.exitCode = 1; });
