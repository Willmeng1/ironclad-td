import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import "../simulation-rules.js";

const { multiplayerWaveDifficulty, damageMob, towerStatsAtLevel } = globalThis.IroncladSimulationRules;
const { moveMob, pathLength, pointOnPath, calculateMobPathProgress } = globalThis.IroncladSimulationRules;
const { updateRemoteMobPosition } = globalThis.IroncladSimulationRules;

test("solo difficulty remains unchanged throughout a stage", () => {
  for (const wave of [1, 5, 10, 25]) {
    assert.deepEqual(multiplayerWaveDifficulty(wave, 25, 1),
      { total: 1, count: 1, hp: 1, speed: 1, bossHp: 1, bossSpeed: 1 });
  }
});

test("co-op waves start at solo difficulty and reach the configured final pressure", () => {
  for (const [players, expected] of [[2, 1.7], [3, 2.4], [4, 3.2]]) {
    const first = multiplayerWaveDifficulty(1, 10, players);
    const middle = multiplayerWaveDifficulty(5, 10, players);
    const last = multiplayerWaveDifficulty(10, 10, players);
    assert.equal(first.total, 1);
    assert(middle.total > 1 && middle.total < expected);
    assert.equal(last.total, expected);
    assert(Math.abs(last.count * last.hp - expected) < 1e-12);
    assert.equal(last.bossHp, expected);
  }
});

test("only the player responsible for lethal damage receives kill ownership", () => {
  const mob = { hp: 15 };
  damageMob(mob, 10, "first");
  assert.equal(mob.hp, 5);
  assert.equal(mob.killOwnerId, undefined);
  damageMob(mob, 5, "finisher");
  assert.equal(mob.hp, 0);
  assert.equal(mob.killOwnerId, "finisher");
  damageMob(mob, 5, "later");
  assert.equal(mob.killOwnerId, "finisher");
});

test("unowned lethal damage does not credit a player", () => {
  const mob = { hp: 1 };
  damageMob(mob, 2);
  assert.equal(mob.killOwnerId, null);
});

test("tower upgrades preserve damage, chain, support, income, and guard rules", () => {
  const dart = { id: "dart", kind: "basic", damage: 11, range: 118, fire: 0.72 };
  assert.equal(towerStatsAtLevel(dart, 1, 1).damage, 11);
  assert(Math.abs(towerStatsAtLevel(dart, 2, 1).damage - 11 * 1.36) < 1e-10);
  assert.equal(towerStatsAtLevel(dart, 1, 3).damage, 11 * 1.1);
  assert.equal(towerStatsAtLevel({ id: "spark", kind: "chain", damage: 16, range: 128, fire: 1.2 }, 4, 1).chainTargets, 2);
  assert.equal(towerStatsAtLevel({ id: "bank", kind: "income", damage: 0, range: 0, fire: 6.5 }, 1, 1).income, 39);
  const support = towerStatsAtLevel({ id: "haste", kind: "support", damage: 0, range: 120, fire: 0, aura: { fireRate: 0.1, fireRateStep: 0.04 } }, 2, 1);
  assert(Math.abs(support.fireRateBoost - 0.14) < 1e-10);
  const guard = towerStatsAtLevel({ id: "barracks", kind: "summon", damage: 24, soldierHp: 60, soldierSpeed: 32 }, 3, 1);
  assert.equal(guard.soldierRange, 120);
  assert.equal(guard.reload, 13);
});

test("enemies follow corners and escape only after reaching the path end", () => {
  const path = [[0, 0], [10, 0], [10, 20]];
  const mob = { x: 0, y: 0, waypoint: 1 };
  moveMob(mob, path, 15);
  assert.deepEqual(mob, { x: 10, y: 5, waypoint: 2 });
  assert.equal(calculateMobPathProgress(mob, path), 15);
  moveMob(mob, path, 15);
  assert.deepEqual(mob, { x: 10, y: 20, waypoint: 3, escaped: true });
  assert.equal(calculateMobPathProgress(mob, path), 30);
});

test("path positions clamp to the road and handle repeated points", () => {
  const path = [[0, 0], [0, 0], [3, 4], [3, 9]];
  assert.equal(pathLength(path), 10);
  assert.deepEqual(pointOnPath(path, -5), { x: 0, y: 0 });
  assert.deepEqual(pointOnPath(path, 7), { x: 3, y: 6 });
  assert.deepEqual(pointOnPath(path, 20), { x: 3, y: 9 });
});

test("remote enemy prediction follows road corners instead of crossing terrain", () => {
  const path = [[0, 0], [10, 0], [10, 20]];
  const mob = { x: 9, y: 0, displayProgress: 9, targetProgress: 12, pathVelocity: 10, receivedAt: 1000 };
  for (let i = 1; i <= 30; i++) {
    updateRemoteMobPosition(mob, path, 1 / 60, 1000 + i * 1000 / 60);
    assert(mob.y === 0 || Math.abs(mob.x - 10) < 1e-10);
  }
  assert(mob.y > 0);
  assert(mob.y <= 3.2 + 1e-10);
});

test("wave and stage pressure preserve the existing progression", () => {
  const { midGamePressure, lateStageBossHpScale, earlyStagePressure, stageEase, baseMobHpForStage, waveHealthScale } = globalThis.IroncladSimulationRules;
  assert.deepEqual(midGamePressure(1, 10), { count: 1, hp: 1, speed: 1 });
  assert(midGamePressure(5, 10).hp > 1);
  assert.equal(lateStageBossHpScale(9), 1);
  assert.equal(lateStageBossHpScale(15), 0.65);
  assert.equal(earlyStagePressure(1).bossHp, 1.55);
  assert.deepEqual(stageEase(4), { count: 0.95, hp: 0.95, speed: 0.98, spacing: 1.03 });
  assert.equal(baseMobHpForStage(1), 19 * 1.12);
  assert.equal(waveHealthScale(1, 1, 10), 1);
  assert(waveHealthScale(1, 10, 10, 3) > waveHealthScale(1, 10, 10));
});

test("wave generation matches the original game across stages, waves, and party sizes", () => {
  const { createWaveSpawns } = globalThis.IroncladSimulationRules;
  const results = [];
  for (const stage of [1, 4, 10, 15]) {
    for (const wave of [1, 5, 10]) {
      for (const players of [1, 2, 4]) {
        const monster = { name: "test", shape: "armored", hp: 1.2, speed: 1.1, damage: 2, reward: 1.3, tier: 2 };
        const level = { id: stage, waves: 10, paths: [[[0, 0], [100, 0]], [[0, 0], [200, 0]]], boss: { name: "boss", color: "red" } };
        results.push(createWaveSpawns(level, wave, players, () => monster));
      }
    }
  }
  const hash = createHash("sha256").update(JSON.stringify(results)).digest("hex");
  assert.equal(hash, "4677adebacf183d0481d284c321edcd5cd2e5a6895425fbfc4b940f6c3b707e3");
});

test("enemy selection is deterministic and limits early waves to starter enemies", () => {
  const { monsterForSpawn } = globalThis.IroncladSimulationRules;
  const level = { id: 3, waves: 10, monsters: Array.from({ length: 8 }, (_, index) => ({ name: String(index) })) };
  const first = Array.from({ length: 40 }, (_, index) => monsterForSpawn(level, 1, index).name);
  assert(first.every((name) => name === "0" || name === "1"));
  const final = Array.from({ length: 40 }, (_, index) => monsterForSpawn(level, 10, index).name);
  assert.deepEqual(final, Array.from({ length: 40 }, (_, index) => monsterForSpawn(level, 10, index).name));
  assert(final.some((name) => Number(name) >= 5));
  assert.equal(monsterForSpawn({ id: 1, waves: 10, monsters: [] }, 1, 0).name, "Creep");
});

test("support towers affect nearby combat towers but not distant or income towers", () => {
  const { supportBonusesForTower, combatStatsForTower } = globalThis.IroncladSimulationRules;
  const dart = { id: "dart", kind: "basic", x: 0, y: 0, level: 1, damage: 10, range: 100, fire: 1 };
  const haste = { id: "haste", kind: "support", x: 10, y: 0, level: 1, damage: 0, range: 100, fire: 0, aura: { fireRate: 0.1 } };
  const power = { id: "power", kind: "support", x: 15, y: 0, level: 1, damage: 0, range: 100, fire: 0, aura: { damage: 0.12 } };
  const distant = { ...power, x: 500 };
  const towers = [dart, haste, power, distant];
  const meta = () => 1;
  assert.deepEqual(supportBonusesForTower(dart, towers, meta), { fireRate: 1.1, damage: 1.12 });
  const stats = combatStatsForTower(dart, towers, meta);
  assert.equal(stats.damage, 10 * 1.12);
  assert(Math.abs(stats.reload - (1 / 1.16 / 1.1)) < 1e-12);
  assert.deepEqual(supportBonusesForTower({ kind: "income" }, towers, meta), { fireRate: 1, damage: 1 });
});
