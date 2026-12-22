import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { io } from "socket.io-client";

function waitFor(socket, name, predicate = () => true, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(name, handler); reject(new Error(`Timed out waiting for ${name}`)); }, timeout);
    function handler(...args) {
      if (!predicate(...args)) return;
      clearTimeout(timer);
      socket.off(name, handler);
      resolve(args);
    }
    socket.on(name, handler);
  });
}

test("server runs multiplayer after the host leaves and restores a reconnecting player", { timeout: 25000 }, async () => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: String(port), DATABASE_URL: "", IRONCLAD_ACCOUNT_FILE: join(tmpdir(), `ironclad-test-${randomUUID()}.json`) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const sockets = [];
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        server.stdout.on("data", (data) => { if (String(data).includes("Server is running")) resolve(); });
        server.once("exit", (code) => reject(new Error(`Server exited: ${code}`)));
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Server did not start")), 10000).unref()),
    ]);
    async function connect() {
      const socket = io(`http://127.0.0.1:${port}`, { transports: ["websocket"], reconnection: false });
      sockets.push(socket);
      await waitFor(socket, "connect");
      return socket;
    }
    const host = await connect(), guest = await connect();
    const created = waitFor(host, "room:created");
    host.emit("room:create", { username: "Host", loadout: ["dart"], highestStage: 1 });
    const [room] = await created;
    const joined = waitFor(guest, "room:joined");
    guest.emit("room:join", { code: room.code, username: "Guest", loadout: ["dart", "bank"], highestStage: 1 });
    const [, reconnectToken] = await joined;
    const hostStart = waitFor(host, "game:start"), guestStart = waitFor(guest, "game:start");
    const voting = new Promise(resolve => host.on("room:update", r => { if (r.voting) resolve(); }));
    host.emit("room:ready");
    guest.emit("room:ready");
    await voting;
    host.emit("room:vote", { stageId: 1 });
    guest.emit("room:vote", { stageId: 1 });
    const [hostGame] = await hostStart;
    const [guestGame] = await guestStart;
    assert.equal(hostGame.simOwnerId, "server");
    assert.equal(guestGame.simOwnerId, "server");

    const hostTower = waitFor(guest, "tower:placed", (tower) => tower.ownerId === host.id);
    host.emit("tower:place", { type: "dart", x: 300, y: 300 });
    const [placedByHost] = await hostTower;
    const guestTower = waitFor(guest, "tower:placed", (tower) => tower.ownerId === guest.id);
    guest.emit("tower:place", { type: "bank", x: 200, y: 200 });
    const [placedByGuest] = await guestTower;
    const firstWave = waitFor(guest, "mobs:sync", (state) => state.wave === 1 && state.mobs.length > 0);
    const income = waitFor(guest, "coins:reward", (reward) => reward.kind === "income");
    host.emit("wave:start");
    guest.emit("wave:start");
    const [initial] = await firstWave;
    assert.equal((await income)[0].amount, 39);
    const uid = initial.mobs[0].uid;
    const progress = initial.mobs[0].progress;
    const afterForgedSnapshot = waitFor(guest, "mobs:sync", (state) => state.wave === 1 && state.mobs.some((mob) => mob.uid === uid));
    host.emit("mobs:sync", { wave: 99, mobs: [], baseHp: 0 });
    assert.equal((await afterForgedSnapshot)[0].wave, 1);

    const other = await connect();
    const otherCreated = waitFor(other, "room:created");
    other.emit("room:create", { username: "Other room", loadout: ["dart"], highestStage: 1 });
    const [otherRoom] = await otherCreated;
    assert.notEqual(otherRoom.code, room.code);
    const partner = await connect();
    const partnerJoined = waitFor(partner, "room:joined");
    partner.emit("room:join", { code: otherRoom.code, loadout: ["dart"] });
    await partnerJoined;
    const otherStart = waitFor(other, "game:start");
    const poll = waitFor(other, "room:update", r => r.voting);
    other.emit("room:ready");
    partner.emit("room:ready");
    await poll;
    other.emit("room:vote", { stageId: 1 });
    partner.emit("room:vote", { stageId: 1 });
    await otherStart;
    const isolated = waitFor(other, "mobs:sync", (state) => state.wave === 1 && state.mobs.length > 0);
    other.emit("wave:start");
    partner.emit("wave:start");
    await isolated;
    assert.equal((await waitFor(guest, "mobs:sync", (state) => state.wave === 1))[0].wave, 1);
    other.disconnect();

    const roster = waitFor(guest, "room:update", (update) => update.players.length === 1);
    host.emit("room:leave");
    await roster;
    const [later] = await waitFor(guest, "mobs:sync", (state) => state.mobs.some((mob) => mob.uid === uid && mob.progress > progress + 5));
    assert(later.mobs.some((mob) => mob.uid === uid));

    const oldGuestId = guest.id;
    guest.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 8000));
    const returned = await connect();
    const reconnected = waitFor(returned, "room:reconnected");
    returned.emit("room:reconnect", { code: room.code, playerId: oldGuestId, reconnectToken });
    const [restored] = await reconnected;
    assert.equal(restored.game.simOwnerId, "server");
    assert(restored.game.towers.some((tower) => tower.uid === placedByHost.uid));
    assert(restored.game.towers.some((tower) => tower.uid === placedByGuest.uid && tower.ownerId === returned.id));
    assert(restored.coins >= 440 - 185 + 39 * 2, "bank income earned while disconnected is restored");
    assert(restored.game.lastSnapshot.mobs.length > 0);
  } finally {
    sockets.forEach((socket) => socket.disconnect());
    server.kill("SIGTERM");
    if (server.exitCode === null && server.signalCode === null) await once(server, "exit");
  }
});
