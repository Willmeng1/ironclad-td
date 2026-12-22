import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { io } from "socket.io-client";

function waitFor(socket, name, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(name, handler); reject(new Error(`Timed out waiting for ${name}`)); }, timeout);
    function handler(...args) { clearTimeout(timer); socket.off(name, handler); resolve(args); }
    socket.on(name, handler);
  });
}

test("server victory sends results and disbands the room for every player", { timeout: 15000 }, async () => {
  process.env.PORT = "0";
  process.env.DATABASE_URL = "";
  process.env.IRONCLAD_ACCOUNT_FILE = join(tmpdir(), `ironclad-result-test-${randomUUID()}.json`);
  const { server, rooms } = await import("../server.js");
  const sockets = [];
  try {
    if (!server.listening) await once(server, "listening");
    async function connect() {
      const socket = io(`http://127.0.0.1:${server.address().port}`, { transports: ["websocket"], reconnection: false });
      sockets.push(socket);
      await waitFor(socket, "connect");
      return socket;
    }
    const host = await connect(), guest = await connect();
    const created = waitFor(host, "room:created");
    host.emit("room:create", { username: "Host", loadout: ["dart"], highestStage: 1 });
    const [room] = await created;
    const joined = waitFor(guest, "room:joined");
    guest.emit("room:join", { code: room.code, username: "Guest", loadout: ["dart"], highestStage: 1 });
    await joined;
    const started = waitFor(guest, "game:start");
    const voting = new Promise(resolve => host.on("room:update", r => { if (r.voting) resolve(); }));
    host.emit("room:ready");
    guest.emit("room:ready");
    await voting;
    host.emit("room:vote", { stageId: 1 });
    guest.emit("room:vote", { stageId: 1 });
    await started;
    const results = [waitFor(host, "game:result"), waitFor(guest, "game:result"), waitFor(host, "room:closed"), waitFor(guest, "room:closed")];
    const game = rooms.get(room.code).game;
    game.simulation.state.currentLevel.waves = 1;
    game.simulation.state.wave = 1;
    game.simulation.state.runningWave = true;
    game.wave = 1;
    game.waveRunning = true;
    for (const [result] of await Promise.all(results)) assert.equal(result.result, "won");
    assert.equal(rooms.has(room.code), false);
    const rejected = waitFor(guest, "room:error");
    guest.emit("room:join", { code: room.code });
    assert.match((await rejected)[0], /not found/i);
  } finally {
    sockets.forEach((socket) => socket.disconnect());
    await new Promise((resolve) => server.close(resolve));
  }
});
