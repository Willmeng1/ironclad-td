import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("server tower and stage data stays aligned with the browser game", () => {
  const source = readFileSync(new URL("../game.js", import.meta.url), "utf8");
  const maps = readFileSync(new URL("../stage-maps-v3.js", import.meta.url), "utf8");
  const serverData = JSON.parse(readFileSync(new URL("../simulation-data.json", import.meta.url), "utf8"));
  const between = (start, end) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert(from >= 0 && to > from, `Missing game data section: ${start}`);
    return source.slice(from, to);
  };
  const script = [
    "const window = {};",
    maps,
    between("const BASE_POINT =", "const BASE_SPRITE ="),
    between("function startCoinsForStage(", "const state ="),
    between("const towers = [", "function createSoundSystem("),
    between("const stageMonsters = [", "function route("),
    between("function mapArtworkRoute(", "const BIOMES ="),
    "function makeFeatures() { return []; }",
    between("function allIndexMonsters(", "function discoveryReward("),
    between("const levelData =", "state.unlocked ="),
    between("const TOWER_ATTACK_TYPES =", "function mobResistances("),
    `JSON.stringify({
      towers,
      levels: levelData.map(({ id, name, rewardGems, rewardXp, baseHp, startCoins, waves, paths, boss, monsters }) =>
        ({ id, name, rewardGems, rewardXp, baseHp, startCoins, waves, paths, boss, monsters })),
      resistances: MOB_RESISTANCES_BY_NAME,
      attackTypes: TOWER_ATTACK_TYPES,
    });`,
  ].join("\n");
  assert.deepEqual(serverData, JSON.parse(runInNewContext(script, {})));
});
