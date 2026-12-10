"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

async function startFixtureServer(t, state, { now, prepare } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "berry-creek-test-"));
  if (prepare) {
    try { await prepare(dir); }
    catch (error) { fs.rmSync(dir, { recursive: true, force: true }); throw error; }
  }
  if (state) fs.writeFileSync(path.join(dir, "round.json"), JSON.stringify(state));
  // Don't inherit real database paths, scheduled jobs, or auth settings.
  const epoch = Date.parse(now);
  const args = Number.isFinite(epoch) ? ["-e", `const NativeDate = Date;
    globalThis.Date = class FixtureDate extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [${epoch}])); }
      static now() { return ${epoch}; }
    };
    require("./server.js");`] : ["server.js"];
  const server = spawn(process.execPath, args, {
    cwd: __dirname,
    env: { PATH: process.env.PATH, PORT: "0", HOST: "127.0.0.1", DATA_DIR: dir, ADMIN_PIN: "2468",
      AUTH_SECRET: "throwaway-test-secret-never-used-outside-fixtures", AUTO_INDEX_UPDATE_ENABLED: "false" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const exited = once(server, "exit").catch(() => []);
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("The fixture server did not start")), 8000);
    server.stderr.on("data", (chunk) => { output += chunk; });
    server.stdout.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/running at http:\/\/localhost:(\d+)/);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    server.once("error", (error) => { clearTimeout(timer); reject(error); });
    server.once("exit", () => { clearTimeout(timer); reject(new Error(`Fixture server exited: ${output}`)); });
  });
  return `http://127.0.0.1:${port}`;
}

module.exports = { startFixtureServer };
