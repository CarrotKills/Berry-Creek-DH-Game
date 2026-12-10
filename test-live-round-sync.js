"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("./round-state.js");
const Sync = require("./live-round-sync.js");
const { startFixtureServer } = require("./test-fixtures.js");

const fixture = R.normalizeState({
  ...R.defaultState(), roundId: "bandwidth-test", scoreEpoch: "test-epoch", revision: 1000,
  players: Array.from({ length: 30 }, (_, i) => ({
    id: `player-${i}`, name: `Fixture Golfer ${i}`, group: R.GROUPS[Math.floor(i / 5)], ghin: i,
    scores: Array(18).fill(4), sandies: Array.from({ length: 18 }, (_, hole) => hole === 0)
  })),
  auditLog: Array.from({ length: 1000 }, (_, i) => ({
    id: `change-${i}`, at: "2026-12-10T13:22:12.123Z", actor: "Fixture Scorekeeper",
    type: "SET_SCORE", detail: `Fixture Golfer ${i % 30} · Hole ${i % 18 + 1} · Score updated from 4 to 5`
  }))
});
const score = (value) => ({ type: "SET_SCORE", payload: { playerId: "player-0", holeIndex: 0, score: value } });
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));

test("score patches reproduce canonical scores, clear sandies, and detect skipped revisions", (t) => {
  const after = R.applyAction(fixture, score(5));
  const patch = Sync.scorePatch(fixture, after, score(5));
  const compact = Sync.snapshot(fixture);
  const result = Sync.applyScorePatch(compact, patch);
  assert.equal(result.status, "applied");
  assert.deepEqual(result.round, Sync.snapshot(after));
  assert.equal(result.round.players[0].sandies[0], false);
  assert.strictEqual(result.round.players[1], compact.players[1]);
  assert.deepEqual(Sync.applyScorePatch(result.round, patch), { status: "covered" });
  assert.deepEqual(Sync.applyScorePatch({ ...compact, revision: 999 }, patch), { status: "gap" });
  assert.deepEqual(Sync.applyScorePatch({ ...result.round, scoreEpoch: "reset" }, patch), { status: "gap" });
  const sandy = { type: "SET_SANDY", payload: { playerId: "player-0", holeIndex: 4, value: true } };
  const withSandy = R.applyAction(fixture, sandy);
  assert.equal(withSandy.players[0].sandies[4], true);
  assert.deepEqual(Sync.applyScorePatch(compact, Sync.scorePatch(fixture, withSandy, sandy)).round, Sync.snapshot(withSandy));
  assert.ok(bytes(patch) < 400);
  assert.ok(bytes(patch) * 100 < bytes(after));
  t.diagnostic(`30-player fixture with 1,000 audit entries: ${bytes(after)} bytes full, ${bytes(Sync.snapshot(after))} compact snapshot, ${bytes(patch)} score patch (JSON, before HTTP/SSE framing).`);
});

async function* events(response) {
  let buffer = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const [name, data] = buffer.slice(0, end).split("\n");
      buffer = buffer.slice(end + 2);
      yield { name: name.slice(7), body: JSON.parse(data.slice(6)) };
    }
  }
}

async function nextType(stream, name) {
  for (;;) {
    const entry = await stream.next();
    assert.equal(entry.done, false, `Expected event ${name}`);
    if (entry.value.name === name) return entry.value.body;
  }
}

test("lightweight scoring over the live server keeps history and old clients working", { timeout: 13000 }, async (t) => {
  const base = await startFixtureServer(t, fixture);
  const signal = AbortSignal.timeout(10000);
  const get = (path, headers) => fetch(base + path, { signal, headers });
  const [compact, legacy] = await Promise.all([
    get("/api/events?sync=2").then(events),
    get("/api/events").then(events)
  ]);
  const initial = await nextType(compact, "state");
  assert.ok(!Object.hasOwn(initial, "auditLog") && !Object.hasOwn(initial, "undoStack"));
  assert.equal((await nextType(legacy, "state")).auditLog.length, 1000);
  assert.equal((await get("/api/round-audit")).status, 401);
  const admin = { "X-Admin-Pin": "2468" };
  const post = (action, suffix = "?sync=2") => fetch(`${base}/api/action${suffix}`, { signal, method: "POST",
    headers: { ...admin, "X-Admin-Override": "1", "X-Scoring-Group": "A", "Content-Type": "application/json" }, body: JSON.stringify(action) });
  const response = await post(score(5));
  assert.equal(response.status, 200);
  const receipt = await response.json();
  assert.deepEqual(receipt.patch, await nextType(compact, "score"));
  assert.equal((await nextType(legacy, "state")).players[0].scores[0], 5);
  assert.deepEqual(Sync.applyScorePatch(initial, receipt.patch).round, await (await get("/api/state?sync=2")).json());
  const noOp = await (await post(score(5))).json();
  assert.equal(noOp.patch.revision, receipt.patch.revision);
  const conflict = await post({ ...score(6), payload: { ...score(6).payload, expectedScore: 4 } });
  assert.equal(conflict.status, 409);
  const rejected = await conflict.json();
  assert.equal(rejected.conflict.currentScore, 5);
  assert.ok(!Object.hasOwn(rejected.state, "undoStack"));
  const audit = await (await get("/api/round-audit?round=bandwidth-test", admin)).json();
  assert.equal(audit.auditLog.length, 1000);
  assert.equal(audit.auditLog.at(-1).type, "SET_SCORE");
  assert.equal((await post({ type: "UNDO_LAST", payload: { group: "A" } })).status, 200);
  const undo = await nextType(compact, "state");
  assert.equal(undo.players[0].scores[0], 4);
  assert.equal(undo.players[0].sandies[0], true);
  assert.ok(!Object.hasOwn(undo, "auditLog"));
  const previousClient = await (await post(score(5), "")).json();
  assert.ok(Array.isArray(previousClient.state.undoStack));
  assert.equal((await post({ type: "SET_LOCKED", payload: { locked: true } })).status, 200);
  const saved = await fetch(`${base}/api/rounds`, { signal, method: "POST",
    headers: { ...admin, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(saved.status, 201);
  const { round } = await saved.json();
  const archived = (await (await get(`/api/rounds/${round.id}`, admin)).json()).round;
  assert.equal(archived.state.settings.locked, true);
  assert.equal(archived.state.players[0].scores[0], 5);
  assert.ok(archived.state.auditLog.some((entry) => entry.type === "SET_SCORE"));
  assert.equal((await post({ type: "CLEAR_ROUND" })).status, 200);
  const publicRound = await (await get("/api/public-leaderboard?sync=2")).json();
  assert.equal(publicRound.source, "saved");
  assert.equal(publicRound.state.players[0].scores[0], 5);
  assert.ok(!Object.hasOwn(publicRound.state, "auditLog"));
});
