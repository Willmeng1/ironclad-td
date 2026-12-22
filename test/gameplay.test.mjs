import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { installMultiplayer } from "../room-engine.js";
import { createSimulation } from "../server-simulation.js";

const rules = globalThis.IroncladSimulationRules;

test("save retries are idempotent and a stale device cannot erase progress", async t => {
  const dir = mkdtempSync(join(tmpdir(), "ironclad-save-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  process.env.IRONCLAD_ACCOUNT_FILE = join(dir, "accounts.json");
  const { createAccountStore } = await import("../account-store.js");
  const db = await createAccountStore("");
  await db.create("pilot", { save: { username:"Pilot", gems:1 } });
  const first = await db.save("pilot", {gems:20}, 0, "a");
  assert.equal(first.save.revision, 1);
  assert.equal((await db.save("pilot", {gems:20}, 0, "a")).save.revision, 1);
  assert.equal((await db.save("pilot", {gems:3}, 0, "b")).conflict, true);
  const loaded = await (await createAccountStore("")).get("pilot");
  assert.equal(loaded.previous.gems, 1);
  assert.equal(loaded.save.gems, 20);
});

test("all six targeting modes exclude dead and distant enemies", () => {
  const mobs = [[23,3,4],[65,10,55],[54,2,92],[1,8,72],[33,22,16],[125,50,2],[3,0,0]]
    .map(([x,hp,remaining],i) => ({x,y:0,hp,remaining,boss:i===1}));
  for (const [mode,idx] of Object.entries({First:0,Last:2,Strongest:4,Weakest:2,Closest:3,Boss:1})) {
    assert.equal(rules.chooseTarget({x:0,y:0,mode}, mobs, 100, m=>m.remaining), mobs[idx], mode);
  }
  const stats = rules.newStats();
  rules.damageMob(mobs[0], 800, "a", stats, {uid:"one",id:"dart",slot:1});
  assert.deepEqual(stats.players[1], {damage:3,kills:1});
  assert.equal(stats.towers.one.kills, 1);
});

function harness() {
  const rooms = new Map(), events = [], peers = new Map();
  let connect;
  const io = {
    on(name, fn) { if (name === "connection") connect = fn; },
    sockets:{sockets:peers},
    to(id) { return { emit: (name, data) => events.push({id,name,data}) }; },
  };
  const tick = installMultiplayer(io, rooms);
  function player(id) {
    const actions = {};
    const socket = { id, data:{}, join(){}, leave(){}, to:io.to,
      on(name,fn){actions[name] = fn;},
      emit(name,data,token){events.push({id,name,data,token});},
    };
    peers.set(id,socket);
    connect(socket);
    return (name, data) => actions[name](data);
  }
  return {player,events,rooms,tick};
}

test("ready, voting, shared unlocks, owner levels, wave gating, reconnect and team result", () => {
  const {player,events,rooms,tick} = harness();
  const a=player("a"), b=player("b"), c=player("c");
  a("room:create",{highestStage:6,loadout:["dart"],towerLevels:{dart:2}});
  const [room] = rooms.values(), code = room.code;
  b("room:join",{code,highestStage:3,loadout:["dart"],towerLevels:{dart:9}});
  const token = events.find(e=>e.name==="room:joined").token;
  c("room:join",{code,highestStage:4,loadout:["dart"]});
  a("room:ready"); b("room:ready");
  assert(!room.voting);
  c("room:ready");
  assert(room.voting);
  a("room:vote",{stageId:4});
  assert(!room.players.get("a").vote);
  a("room:vote",{stageId:1});
  b("disconnect");
  assert(!room.voting);
  const d=player("d");
  d("room:reconnect",{code,playerId:"b",reconnectToken:token});
  assert.equal(room.players.get("d").slot,2);
  for (const p of [a,c,d]) p("room:ready");
  a("room:vote",{stageId:1}); c("room:vote",{stageId:2});
  assert(!room.game);
  d("room:vote",{stageId:2});
  const game=room.game;
  assert.equal(game.stageId,2);
  a("tower:place",{type:"dart",x:100,y:100});
  d("tower:place",{type:"dart",x:300,y:300});
  const [one,two]=game.simulation.state.placed;
  assert.equal(one.meta,2);
  assert.equal(two.meta,9);
  a("tower:target",{uid:two.uid,mode:"Last"});
  assert.notEqual(two.mode,"Last");
  d("tower:target",{uid:two.uid,mode:"Boss"});
  assert.equal(two.mode,"Boss");
  a("wave:start"); d("wave:start");
  assert.equal(game.wave,0);
  c("wave:start");
  assert.equal(game.wave,1);
  assert([...room.players.values()].every(p=>!p.ready));
  game.pendingWaveAt=Date.now()-1;
  tick();
  assert.equal(game.simulation.state.wave,1);
  a("room:leave");
  assert.equal(room.players.size,2);
  const sim=game.simulation.state;
  sim.currentLevel.waves=1;
  sim.mobs=[]; sim.spawns=[];
  game.lastTick-=50;
  tick();
  assert.equal(events.filter(e=>e.name==="game:result" && e.data.stats && e.data.result==="won").length,1);
  assert.equal(rooms.size,0);
});

test("late co-op wave keeps boss intel without transmitting the full spawn queue", () => {
  const sim = createSimulation(15,{playerCount:4});
  sim.state.wave=sim.state.currentLevel.waves-1;
  sim.startWave();
  const snap = sim.snapshot();
  assert.equal(snap.spawns.length,1);
  assert(snap.spawns[0].boss);
  const full = JSON.stringify({...snap,spawns:sim.state.spawns}).length;
  const lite = JSON.stringify(snap).length;
  assert(lite < full * .1);
});

test("vote deadline resolves a draw, an empty ballot and a partial majority without a host",()=>{
  for(const votes of [[2,3,null],[null,null,null],[1,1,null],[1,2,1],[16,16,16]]){
    const {player,rooms,tick,events}=harness();
    const players=["a","b","c"].map(player);
    const profile={highestStage:4,loadout:["dart"]};
    players[0]("room:create",profile);
    const [room]=rooms.values();
    for(const p of players.slice(1))p("room:join",{...profile,code:room.code});
    for(const p of players)p("room:ready");
    assert(room.voting && room.deadline>Date.now());
    votes.forEach((stageId,i)=>{if(stageId)players[i]("room:vote",{stageId});});
    if(votes.includes(null)){
      assert(!room.game);
      room.deadline=Date.now()-1;
      tick();
    }
    const game=room.game;
    assert(game && !room.voting);
    if(votes[0]===16)assert(game.endless && game.simulation.state.currentLevel.endless);
    else if(votes[0]===2)assert(game.tie && [2,3].includes(game.stageId));
    else if(votes[0]===null)assert(game.stageId>=1 && game.stageId<=4);
    else assert.equal(game.stageId,1);
    tick();
    assert.equal(events.filter(e=>e.name==="game:start").length,1);
  }
});

test('co-op commander casts are slot-bound, limited to equipped abilities and persist across reconnects',()=>{
  const {player,rooms,events,tick}=harness();
  const a=player("a"), b=player("b");
  a("room:create",{highestStage:15,abilities:[11,13,15],orders:[11,13,15],loadout:["dart"]});
  const [room]=rooms.values(),code=room.code;
  b("room:join",{code,highestStage:15,abilities:[9],orders:[15],loadout:["dart"]});
  assert.deepEqual(room.players.get("a").orders,[11,13]);
  assert.deepEqual(room.players.get("b").orders,[]);
  const token=events.find(e=>e.name==="room:created").token;
  a("room:ready");b("room:ready");a("room:vote",{stageId:1});b("room:vote",{stageId:1});
  const {game}=room, state=game.simulation.state;
  a("order:cast",13);
  assert.deepEqual(state.commands.casts,[]);
  a("wave:start");b("wave:start");game.pendingWaveAt=Date.now()-1;game.lastTick-=60;tick();
  b("order:cast",15);a("order:cast",15);a("order:cast",11);
  a("order:cast",{id:11,x:5000,y:12});assert.deepEqual(state.commands.casts,[]);
  const {hp,x,y}=state.mobs[0];
  const strike={id:11,x:Math.max(0,x),y:Math.max(0,y)};
  a("order:cast",strike);a("order:cast",strike);
  assert(Math.abs(state.mobs[0].hp-.55*hp)<1e-7);
  assert.equal(state.commands.casts.length,1);
  assert.equal(state.stats.players[1].damage,hp-state.mobs[0].hp);
  a("disconnect");const c=player("c");c("room:reconnect",{code,playerId:"a",reconnectToken:token});
  c("order:cast",strike);c("order:cast",13);
  assert.equal(state.commands.casts.length,2);
  assert.equal(state.commands.haste,50);
  assert.equal(events.filter(e=>e.name==="order:used").length,2);
  game.lastTick-=50;tick();
  assert.equal(game.lastSnapshot.commands.casts.length,2);
});
