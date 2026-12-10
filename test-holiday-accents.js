"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { install } = require("./holiday-accents.js");
const { startFixtureServer } = require("./test-fixtures.js");
const { version } = require("./version.json");

const firstDay = Date.parse("2026-12-01T06:00:00Z");
const end = Date.parse("2026-12-26T06:00:00Z");

function fakeBrowser(start) {
  let now = start, nextId = 0;
  const classes = new Set();
  const timers = new Map();
  const events = new Map();
  install({
    Date: { now: () => now },
    setTimeout(callback, delay) {
      timers.set(++nextId, { callback, at: now + delay, delay });
      return nextId;
    },
    clearTimeout: (id) => timers.delete(id),
    addEventListener: (event, fn) => events.set(event, fn),
    document: {
      addEventListener: (event, fn) => events.set(event, fn),
      documentElement: { classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } } }
    }
  });
  return {
    active: () => classes.has("christmas-active"),
    timers: () => [...timers.values()],
    advance(to) {
      for (const [id, timer] of timers) {
        if (timer.at > to) break;
        now = timer.at;
        timers.delete(id);
        timer.callback();
      }
      now = to;
    },
    wake(to, event) { now = to; events.get(event)(); }
  };
}

test("Christmas visibility follows the 2026 Central time boundaries, even while the page remains open", () => {
  const session = fakeBrowser(firstDay - 1);
  assert.equal(session.active(), false);
  session.advance(firstDay);
  assert.equal(session.active(), true);
  session.advance(end - 1);
  assert.equal(session.active(), true);
  session.advance(end);
  assert.equal(session.active(), false);
  assert.equal(session.timers().length, 0);
});

test("a sleeping/offline tab removes accents when opened and they never recur next year", () => {
  for (const event of ["focus", "pageshow", "visibilitychange"]) {
    const session = fakeBrowser(end - 500);
    assert.equal(session.active(), true);
    session.wake(end + 3600000, event);
    assert.equal(session.active(), false);
    assert.equal(session.timers().length, 0);
  }
  assert.equal(fakeBrowser(Date.parse("2027-12-25T22:00:00Z")).active(), false);
  assert.equal(fakeBrowser(Date.parse("2026-12-26T05:59:59.999Z")).active(), true);
  assert.equal(fakeBrowser(end).active(), false);
});

test("holiday artwork and clock are served and available to the offline app", async (t) => {
  const base = await startFixtureServer(t);
  const offline = await (await fetch(base + "/service-worker.js")).text();
  const assets = [`holiday-accents.js?v=${version}`, "christmas-holly.svg", "christmas-hat.svg", "christmas-baubles.svg"];
  for (const asset of assets) {
    const reply = await fetch(`${base}/${asset}`);
    assert.equal(reply.status, 200, asset);
    assert.match(reply.headers.get("Content-Type"), asset.endsWith(".svg") ? /image\/svg\+xml/ : /text\/javascript/);
    assert.ok(offline.includes(`"./${asset}"`), `Missing offline asset: ${asset}`);
  }
});
