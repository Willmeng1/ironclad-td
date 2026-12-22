import test from "node:test";
import assert from "node:assert/strict";
import { createSimulation, towerDefinition } from "../server-simulation.js";

function advance(simulation, seconds, step = 0.05) {
  for (let elapsed = 0; elapsed < seconds; elapsed += step) simulation.step(step);
}

function makeMob(simulation, overrides = {}) {
  const path = simulation.state.currentLevel.paths[0];
  return {
    uid: 1, x: path[0][0], y: path[0][1], hp: 1000, maxHp: 1000, speed: 0, reward: 17,
    baseDamage: 1, pathIndex: 0, waypoint: 1, progress: 0, dot: 0, slowTimer: 0,
    slowFactor: 1, poisonTimer: 0, burnTimer: 0, shockTimer: 0, voidTimer: 0,
    resistances: {}, ...overrides,
  };
}

test("all stages create independent server simulations with valid waves", () => {
  for (let stage = 1; stage <= 15; stage++) {
    const simulation = createSimulation(stage, { playerCount: 4 });
    assert(simulation.startWave(), `stage ${stage}`);
    assert(simulation.state.spawns.length > 0);
    advance(simulation, 1);
    assert(simulation.state.mobs.length > 0);
    assert.equal(simulation.state.wave, 1);
    assert.equal(simulation.startWave(), false);
  }
  assert.throws(() => createSimulation(16), /Invalid stage/);
});

test("server towers damage enemies and credit the tower owner", () => {
  const events = [];
  const simulation = createSimulation(1, { emit: (name, event) => events.push({ name, ...event }) });
  const mob = makeMob(simulation, { hp: 1, maxHp: 1 });
  simulation.state.mobs.push(mob);
  simulation.state.wave = 1;
  simulation.state.runningWave = true;
  simulation.placeTower({ type: "dart", uid: "one", ownerId: "owner", x: mob.x + 20, y: mob.y, level: 1 });
  simulation.step(0.02);
  assert.equal(simulation.state.kills, 1);
  assert(events.some((event) => event.name === "kill" && event.ownerId === "owner" && event.amount === 17));
  assert(events.some((event) => event.name === "waveEnd" && event.bonus === 90));
});

test("bank income is directed to its owner and only occurs during a wave", () => {
  const events = [];
  const simulation = createSimulation(1, { emit: (name, event) => events.push({ name, ...event }) });
  simulation.placeTower({ type: "bank", uid: "bank", ownerId: "owner", x: 100, y: 100, level: 1 });
  advance(simulation, 1);
  assert.equal(events.length, 0);
  simulation.state.mobs.push(makeMob(simulation));
  simulation.state.wave = 1;
  simulation.state.runningWave = true;
  simulation.step(0.02);
  assert(events.some((event) => event.name === "income" && event.ownerId === "owner" && event.amount === 39));
});

test("damage over time credits its owner and can finish a wave", () => {
  const events = [];
  const simulation = createSimulation(1, { emit: (name, event) => events.push({ name, ...event }) });
  simulation.state.mobs.push(makeMob(simulation, { hp: 1, maxHp: 1, dot: 100, dotOwnerId: "poison-owner" }));
  simulation.state.wave = 1;
  simulation.state.runningWave = true;
  simulation.step(0.02);
  assert(events.some((event) => event.name === "kill" && event.ownerId === "poison-owner"));
});

test("a boss reaching the base ends the match and final wave victory emits a result", () => {
  const lost = [];
  const simulation = createSimulation(1, { emit: (name, event) => lost.push({ name, ...event }) });
  const path = simulation.state.currentLevel.paths[0];
  const last = path.at(-1);
  simulation.state.mobs.push(makeMob(simulation, { x: last[0], y: last[1], waypoint: path.length, boss: true }));
  simulation.state.wave = 2;
  simulation.state.runningWave = true;
  simulation.step(0.02);
  assert(lost.some((event) => event.name === "result" && event.result === "lost"));

  const won = [];
  const final = createSimulation(1, { emit: (name, event) => won.push({ name, ...event }) });
  final.state.wave = final.state.currentLevel.waves;
  final.state.runningWave = true;
  final.step(0.02);
  assert(won.some((event) => event.name === "result" && event.result === "won"));
  assert.equal(final.state.ended, true);
});

test("all tower types can be simulated with their original definitions", () => {
  for (const type of ["dart", "ice", "spark", "sniper", "venom", "bank", "tesla", "ember", "haste", "power", "barracks", "void", "ranger", "rail", "orbital"]) {
    const simulation = createSimulation(1);
    const mob = makeMob(simulation);
    simulation.state.mobs.push(mob);
    simulation.state.wave = 1;
    simulation.state.runningWave = true;
    assert(simulation.placeTower({ type, uid: type, ownerId: "owner", x: mob.x + 20, y: mob.y, level: 3 }));
    advance(simulation, 5);
    assert(towerDefinition(type));
    if (!["bank", "haste", "power", "barracks"].includes(type)) assert(mob.hp < 1000, type);
    if (type === "barracks") assert(simulation.state.soldiers.length > 0);
  }
});

test("all stages can progress through every wave to a server-side victory", () => {
  for (let stage = 1; stage <= 15; stage++) {
    const events = [];
    const simulation = createSimulation(stage, { playerCount: 4, emit: (name, event) => events.push({ name, ...event }) });
    for (let wave = 1; wave <= simulation.state.currentLevel.waves; wave++) {
      assert(simulation.startWave(), `stage ${stage}, wave ${wave}`);
      simulation.state.spawns.forEach((spawn) => { spawn.t = 0; });
      simulation.step(0.02);
      simulation.state.mobs.forEach((mob) => { mob.hp = 0; mob.killOwnerId = "owner"; });
      simulation.step(0.02);
      assert.equal(simulation.state.runningWave, false);
    }
    assert(events.some((event) => event.name === "result" && event.result === "won"));
  }
});
