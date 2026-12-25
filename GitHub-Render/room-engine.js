import crypto from "node:crypto";
import { createSimulation, towerDefinition } from "./server-simulation.js";

export function installMultiplayer(io, rooms) {
  const rules=globalThis.IroncladSimulationRules;
  const newToken = () => crypto.randomBytes(32).toString("hex");
  const RECONNECT_MS = 30000;
  const TOWER_IDS = new Set(["dart", "ice", "spark", "sniper", "venom", "bank", "tesla", "ember", "haste", "power", "barracks", "void", "ranger", "rail", "orbital"]);
  const profileFor = (socket, profile = {}) => ({
    id: socket.id,
    orders:rules.cleanOrders(profile.orders,rules.cleanOrders(profile.abilities)).filter(id=>id<=Number(profile.highestStage)).slice(0,2),
    name: String(profile.username || "Player").trim().slice(0, 32) || "Player",
    loadout: Array.isArray(profile.loadout) ? [...new Set(profile.loadout.filter((id) => TOWER_IDS.has(id)))].slice(0, 5) : [],
    highestStage: Math.min(15, Math.max(1, Math.floor(Number(profile.highestStage) || 1))),
    connected: true,
    reconnectToken: newToken(),
    towerLevels: Object.fromEntries(Object.entries(profile.towerLevels || {}).filter(([id]) => TOWER_IDS.has(id)).map(([id, level]) => [id, Math.max(1, Math.min(10, Math.floor(Number(level) || 1)))])),
  });
  function snapshot(room) {
    return { endless:room.endless, voteMs: Math.max(0,(room.deadline||0)-Date.now()), voting: Boolean(room.voting), code: room.code, hostId: room.hostId, maxStage: Math.min(...[...room.players.values()].map((player) => player.highestStage)), players: [...room.players.values()].map(({ reconnectToken, timer, coins, towerLevels, ...player }) => player) };
  }
  function currentRoom(socket) { return rooms.get(socket.data.roomCode); }
  function sendRoom(room) { io.to(room.code).emit("room:update", snapshot(room)); }
  function connectedPlayers(room) { return [...room.players.values()].filter((player) => player.connected); }
  function resetReady(room) {
    room.voting = false; room.deadline=0;
    for (const player of room.players.values()) { player.ready = false; player.vote = null; }
  }

  function removePlayer(room, id) {
    const player = room.players.get(id);
    if (!player) return;
    clearTimeout(player.timer);
    room.players.delete(id);
    resetReady(room);
    io.to(room.code).emit("player:left", { id });
    if (!room.players.size) { rooms.delete(room.code); return; }
    if (room.hostId === id) {
      room.hostId = connectedPlayers(room)[0]?.id || room.players.keys().next().value;
      io.to(room.code).emit("host:changed", { hostId: room.hostId });
    }
    sendRoom(room);
  }

  function finishVote(room,expired=false) {
      const players = [...room.players.values()];
      if (!expired && !players.every(p => p.connected && p.vote)) return sendRoom(room);
      const tally = new Map();
      for (const p of players) if(p.vote) tally.set(p.vote, (tally.get(p.vote) || 0) + 1);
      const highest = Math.max(0,...tally.values());
      const winners = !highest ? Array.from({length:snapshot(room).maxStage},(_,i)=>i+1) : [...tally.keys()].filter(id => tally.get(id) === highest);
      const pick = winners[crypto.randomInt(winners.length)];
      startMatch(room,pick,highest,winners.length>1);
  }

  function startMatch(room,stageId,voteCount=0,tie=false) {
      const endless=room.endless, week=Math.floor((Date.now()+259200000)/604800000);
      resetReady(room);
      sendRoom(room);
      room.game = { endless, week, stageId, voteCount, tie, simOwnerId: "server", towers: [], wave: 0, waveRunning: false, pendingWaveAt: 0, lastSnapshot: null };
      const events = [];
      const simulation = createSimulation(stageId, {
        endless, week, playerCount: room.players.size,
        playerMeta: (ownerId, towerId) => room.players.get(ownerId)?.towerLevels[towerId] || 1,
        emit: (name, data) => events.push({ name, data }),
      });
      room.players.forEach((player) => { player.coins = simulation.state.currentLevel.startCoins; });
      Object.defineProperties(room.game, {
        simulation: { value: simulation },
        events: { value: events },
        discoveries: { value: new Map() },
        lastTick: { value: performance.now(), writable: true },
        remainder: { value: 0, writable: true },
        nextSnapshot: { value: 0, writable: true },
      });
      room.game.lastSnapshot = simulation.snapshot();
      io.to(room.code).emit("game:start", room.game);
  }

  io.on("connection", (socket) => {
    socket.on("room:create", (profile = {}) => {
      if (currentRoom(socket)) return socket.emit("room:error", "Leave your current room first.");
      let code; do { code = crypto.randomBytes(4).toString("hex").slice(0, 5).toUpperCase(); } while (rooms.has(code));
      const player = profileFor(socket, profile);
      const endless=profile.endless===true;
      if(endless && player.highestStage<4)return socket.emit("room:error","Clear Stage 3 to unlock Endless.");
      const room = { code, endless, hostId: socket.id, players: new Map([[socket.id, player]]), game: null };
      player.slot = 1;
      rooms.set(code, room); socket.join(code); socket.data.roomCode = code;
      socket.emit("room:created", snapshot(room), player.reconnectToken);
      sendRoom(room);
    });
    socket.on("room:join", (profile = {}) => {
      if (currentRoom(socket)) return socket.emit("room:error", "Leave your current room first.");
      const room = rooms.get(String(profile.code || "").toUpperCase());
      if (!room) return socket.emit("room:error", "Room not found.");
      if(room.endless !== (profile.endless===true))return socket.emit("room:error",
        room.endless ? "Open Endless to join this room." : "Open Multiplayer to join this campaign room.");
      if (room.game || room.voting) return socket.emit("room:error", "Voting or play has already started.");
      if (room.players.size >= 4) return socket.emit("room:error", "This room is full.");
      const player = profileFor(socket, profile);
      if(room.endless && player.highestStage<4)return socket.emit("room:error","Clear Stage 3 to unlock Endless.");
      player.slot = [1,2,3,4].find(n => ![...room.players.values()].some(p => p.slot === n));
      room.players.set(socket.id, player); socket.join(room.code); socket.data.roomCode = room.code;
      socket.emit("room:joined", snapshot(room), player.reconnectToken); sendRoom(room);
    });
    socket.on("room:reconnect", ({ code, playerId, reconnectToken } = {}) => {
      if (currentRoom(socket)) return;
      const room = rooms.get(String(code || "").toUpperCase());
      const player = room?.players.get(playerId);
      if (!player || player.connected || !reconnectToken || player.reconnectToken !== reconnectToken) return socket.emit("room:reconnectFailed", "Could not rejoin the room. Please create or join a new room.");
      clearTimeout(player.timer); room.players.delete(playerId); player.id = socket.id; player.connected = true; player.reconnectToken = newToken(); room.players.set(socket.id, player);
      if (room.hostId === playerId) room.hostId = socket.id;
      if (room.game) {
        room.game.towers.forEach((tower) => { if (tower.ownerId === playerId) tower.ownerId = socket.id; });
        room.game.simulation.state.placed.forEach((tower) => { if (tower.ownerId === playerId) tower.ownerId = socket.id; });
        room.game.simulation.state.mobs.forEach((mob) => {
          if (mob.dotOwnerId === playerId) mob.dotOwnerId = socket.id;
          if (mob.killOwnerId === playerId) mob.killOwnerId = socket.id;
        });
      }
      socket.join(room.code); socket.data.roomCode = room.code;
      socket.emit("room:reconnected", { oldPlayerId: playerId, newPlayerId: socket.id, room: snapshot(room), game: room.game, coins: player.coins, discoveries: room.game ? [...room.game.discoveries.values()] : [], reconnectToken: player.reconnectToken });
      socket.to(room.code).emit("player:reconnected", { oldPlayerId: playerId, newPlayerId: socket.id });
      sendRoom(room);
    });
    socket.on("room:ready", () => {
      const room = currentRoom(socket);
      if (!room || room.game || room.voting || (!room.endless && room.players.size < 2)) return;
      const player = room.players.get(socket.id);
      player.ready = !player.ready;
      if ([...room.players.values()].every(p => p.connected && p.ready)) {
        if(room.endless)return startMatch(room,1);
        room.voting = true;
        room.deadline = Date.now()+20000;
      }
      sendRoom(room);
    });
    socket.on("room:vote", ({ stageId } = {}) => {
      const room = currentRoom(socket);
      if (!room?.voting || room.game || !Number.isInteger(stageId) || stageId < 1 || stageId > snapshot(room).maxStage) return;
      room.players.get(socket.id).vote = stageId;
      finishVote(room);
    });
    socket.on("order:cast", request=>{
      const id=typeof request==="number"?request:request?.id;
      const room=currentRoom(socket),player=room?.players.get(socket.id);
      if(!room?.game || !player?.connected)return;
      const state=room.game.simulation.state;
      if(!rules.castOrder(state,player.slot,player.orders,id,request,socket.id))return;
      room.game.nextSnapshot=0;
      io.to(room.code).emit("order:used",{slot:player.slot,id});
    });
    socket.on("tower:target", ({ uid, mode } = {}) => {
      const room = currentRoom(socket);
      const tower = room?.game?.towers.find(t => t.uid === uid && t.ownerId === socket.id);
      if (!tower || !globalThis.IroncladSimulationRules.targetModes.includes(mode)) return;
      tower.mode = mode;
      const simulated = room.game.simulation.state.placed.find(t => t.uid === uid);
      if (simulated) simulated.mode = mode;
      io.to(room.code).emit("tower:target", { uid, mode });
    });
    socket.on("tower:place", ({ type, x, y } = {}) => {
      const room = currentRoom(socket); const player = room?.players.get(socket.id);
      const definition = towerDefinition(type);
      if (!room?.game || !definition || !player?.loadout.includes(type) || player.coins < definition.cost || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1000 || y < 0 || y > 650 || room.game.towers.filter((tower) => tower.ownerId === socket.id).length >= 15 || room.game.towers.some((tower) => Math.hypot(tower.x - x, tower.y - y) < 38)) return;
      player.coins -= definition.cost;
      const tower = { uid: crypto.randomUUID(), type, x, y, meta: player.towerLevels[type] || 1, slot: player.slot, level: 1, ownerId: socket.id };
      room.game.towers.push(tower);
      room.game.simulation.placeTower(tower);
      io.to(room.code).emit("tower:placed", tower);
    });
    socket.on("tower:upgrade", ({ uid } = {}) => {
      const room = currentRoom(socket); const tower = room?.game?.towers.find((item) => item.uid === uid && item.ownerId === socket.id);
      if (!tower || tower.level >= 5) return;
      const player = room.players.get(socket.id);
      const definition = towerDefinition(tower.type);
      const baseCost = definition.cost * (1.05 + tower.level * 0.9);
      const cost = Math.floor(tower.type === "barracks" ? baseCost * 0.84 : tower.type === "bank" ? baseCost * 1.22 : baseCost);
      if (player.coins < cost) return;
      player.coins -= cost;
      tower.level += 1;
      const simulated = room.game.simulation.state.placed.find((item) => item.uid === uid);
      if (simulated) simulated.level = tower.level;
      io.to(room.code).emit("tower:upgraded", { uid });
    });
    socket.on("tower:sell", ({ uid } = {}) => {
      const room = currentRoom(socket); const tower = room?.game?.towers.find((item) => item.uid === uid && item.ownerId === socket.id);
      if (!tower) return;
      room.players.get(socket.id).coins += Math.floor(towerDefinition(tower.type).cost * (0.48 + tower.level * 0.2));
      room.game.towers = room.game.towers.filter((item) => item !== tower); io.to(room.code).emit("tower:sold", { uid });
      const simulated = room.game.simulation.state.placed.find((item) => item.uid === uid);
      room.game.simulation.state.placed = room.game.simulation.state.placed.filter((item) => item !== simulated);
      room.game.simulation.state.soldiers = room.game.simulation.state.soldiers.filter((soldier) => soldier.owner !== simulated);
    });
    socket.on("wave:start", () => {
      const room = currentRoom(socket); if (!room?.game || room.game.waveRunning || room.game.simulation.state.ended || room.game.wave >= room.game.simulation.state.currentLevel.waves) return;
      const player = room.players.get(socket.id);
      player.ready = !player.ready;
      const start = [...room.players.values()].every(p => p.connected && p.ready);
      if (start) resetReady(room);
      sendRoom(room);
      if (!start) return;
      room.game.waveRunning = true; room.game.wave += 1;
      room.game.pendingWaveAt = Date.now() + 800;
      io.to(room.code).emit("wave:start", { wave: room.game.wave, startsAt: room.game.pendingWaveAt });
    });
    socket.on("room:leave", () => { const room = currentRoom(socket); if (!room) return; socket.leave(room.code); socket.data.roomCode = null; removePlayer(room, socket.id); });
    socket.on("disconnect", () => {
      const room = currentRoom(socket); const player = room?.players.get(socket.id); if (!player) return;
      player.connected = false;
      resetReady(room);
      player.timer = setTimeout(() => removePlayer(room, player.id), RECONNECT_MS);
      sendRoom(room);
    });
  });

  function tickRooms() {
    const now = performance.now();
    for (const room of rooms.values()) {
      if(room.voting && Date.now()>=room.deadline) finishVote(room,true);
      const game = room.game;
      if (!game?.simulation) continue;
      let elapsed = Math.min(0.25, Math.max(0, (now - game.lastTick) / 1000));
      game.lastTick = now;
      if (game.pendingWaveAt && Date.now() >= game.pendingWaveAt) {
        game.pendingWaveAt = 0;
        game.simulation.state.playerCount = room.players.size;
        game.simulation.startWave();
        if (game.simulation.state.spawns.some(s=>s.boss)) {
          const boss = game.simulation.state.spawns.find((spawn) => spawn.boss);
          if (boss) {
            const message = game.simulation.state.currentLevel.paths.length > 1
              ? `${boss.bossName} is coming - Lane ${boss.pathIndex + 1}`
              : `${boss.bossName} is coming`;
            io.to(room.code).emit("room:notice", { message, kind: "boss" });
          }
        }
      }
      rules.advanceCombat(game,elapsed,game.simulation.step);
      if ((game.waveRunning && !game.pendingWaveAt && now >= game.nextSnapshot) || game.events.length) {
        game.lastSnapshot = game.simulation.snapshot();
        game.nextSnapshot = now + 65;
        io.to(room.code).emit("mobs:sync", game.lastSnapshot);
      }
      for (const event of game.events.splice(0)) {
        if (event.name === "kill") {
          if (event.data.ownerId && room.players.has(event.data.ownerId)) {
            room.players.get(event.data.ownerId).coins += event.data.amount;
            io.to(event.data.ownerId).emit("coins:reward", { amount: event.data.amount, kind: "kill" });
          }
          const discovery = { boss: event.data.mob.boss, bossName: event.data.mob.bossName, monsterName: event.data.mob.monsterName };
          const discoveryKey = discovery.boss ? discovery.bossName : discovery.monsterName;
          if (discoveryKey && !game.discoveries.has(discoveryKey)) {
            game.discoveries.set(discoveryKey, discovery);
            io.to(room.code).emit("mob:discovered", discovery);
          }
        } else if (event.name === "income") {
          if (event.data.ownerId && room.players.has(event.data.ownerId)) {
            room.players.get(event.data.ownerId).coins += event.data.amount;
            io.to(event.data.ownerId).emit("coins:reward", { amount: event.data.amount, kind: "income" });
          }
        } else if (event.name === "waveEnd") {
          game.waveRunning = false;
          room.players.forEach((player) => { player.coins += event.data.bonus; });
          io.to(room.code).emit("wave:ended", { wave: event.data.wave });
          io.to(room.code).emit("coins:reward", { amount: event.data.bonus, kind: "waveBonus" });
        } else if (event.name === "result") {
          io.to(room.code).emit("game:result", { ...event.data, stats: game.simulation.state.stats });
          io.to(room.code).emit("room:closed", event.data);
          for (const player of room.players.values()) {
            clearTimeout(player.timer);
            const peer = io.sockets.sockets.get(player.id);
            if (peer) { peer.data.roomCode = null; peer.leave(room.code); }
          }
          rooms.delete(room.code);
        }
      }
    }
  }
  return tickRooms;
}
