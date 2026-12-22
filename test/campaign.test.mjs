import test from 'node:test';
import assert from 'node:assert/strict';
import {createSimulation,towerDefinition} from '../server-simulation.js';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const rules=globalThis.IroncladSimulationRules;

test('every campaign loss grows with progress, ending at exactly four fifths of each clear reward',()=>{
  for(let id=1;id<=15;id++){
    const level=createSimulation(id).state.currentLevel;
    const full=rules.payout(level,level.waves,true);
    let prior=rules.payout(level,0,false);
    for(let wave=1;wave<=level.waves;wave++){
      const reward=rules.payout(level,wave,false);
      assert(reward.coins>prior.coins && reward.xp>prior.xp && reward.gems>=prior.gems);
      for(const key of ['gems','coins','xp']){
        assert(Number.isSafeInteger(reward[key]));
        if(wave<=level.waves/2)assert(reward[key]<=Math.ceil(full[key]/5));
        if(wave===level.waves)assert.equal(reward[key]*5,full[key]*4);
      }
      prior=reward;
    }
  }
});

test('stage previews, retries and co-op use the same wave plan, with identical difficulty on retries',()=>{
  for(let id=1;id<=15;id++){
    const level=createSimulation(id).state.currentLevel;
    const replay=createSimulation(id,{losses:100}).state.currentLevel;
    assert.deepEqual(replay,level);
    const solo=rules.wavePlan(level,level.waves,1);
    for(let wave=1;wave<=level.waves;wave++){
      for(const players of [1,2,3,4]){
        const plan=rules.wavePlan(level,wave,players);
        const legacy=rules.wavePlan({...replay,aid:.99},wave,players);
        assert.deepEqual(legacy,plan);
      }
    }
    assert.equal(solo.at(-1).hp,rules.chapter(id).bossHp);
    assert(rules.powers[solo.at(-1).power]);
    const coop=createSimulation(id,{playerCount:3});
    coop.state.wave=level.waves-1;
    coop.startWave();
    assert.deepEqual(coop.state.spawns,rules.wavePlan(level,level.waves,3));
    assert(coop.state.spawns.at(-1).hp>solo.at(-1).hp);
  }
  const dart=towerDefinition('dart');
  const basic=rules.towerStatsAtLevel(dart,1,1),advanced=rules.towerStatsAtLevel(dart,1,10);
  assert(advanced.damage>basic.damage && advanced.range>basic.range && advanced.reload<basic.reload);
});

test('wave one has no hidden protection against lethal leaks',()=>{
  for(const playerCount of [1,2,3,4]){
    const sim=createSimulation(15,{playerCount});
    sim.state.baseHp=1;
    sim.startWave();
    for(let n=0;n<3600 && !sim.state.ended;n++)sim.step(rules.combatStep);
    assert.equal(sim.state.wave,1);
    assert.equal(sim.state.baseHp,0);
    assert.equal(sim.state.ended,true);
  }
});

test('Endless spawns one boss every tenth wave, scales health and only pays for completed waves',()=>{
  const level=createSimulation(1,{endless:true,week:0,losses:9}).state.currentLevel;
  assert.equal('aid' in level,false);
  assert.equal(rules.bossWave(level,0),false);
  for(const players of [1,2,4]){
    let hp=0;
    for(let wave=1;wave<=160;wave++){
      const spawns=rules.wavePlan(level,wave,players);
      const bosses=spawns.filter(m=>m.boss);
      assert.equal(bosses.length,Number(wave%10===0));
      if(bosses.length){
        assert(bosses[0].hp>hp && rules.powers[bosses[0].power]);
        const stage=(wave/10-1)%15+1;
        assert.equal(bosses[0].bossName,createSimulation(stage).state.currentLevel.boss.name);
        assert.equal(bosses[0].power,rules.chapter(stage).power);
        hp=bosses[0].hp;
      }
      assert(spawns.every(m=>Number.isFinite(m.hp) && m.speed>0));
    }
  }
  assert.equal(rules.payout(level,1,false).coins,0);
  assert.equal(rules.payout(level,11,false).coins,180);
  assert.equal(createSimulation(1,{endless:true,week:2}).state.currentLevel.startCoins,level.startCoins+180);
});

test('boss powers apply once at their thresholds, shield damage counts and recovery is capped',()=>{
  const boss={boss:true,power:'rage',hp:30,maxHp:100,speed:100,age:0,x:0,y:0};
  const state={mobs:[boss],placed:[]};
  const tick=dt=>rules.tickBoss(state,dt);
  tick(.1);tick(.1);assert.equal(boss.speed,118);
  boss.power='shield';boss.age=6;tick(.1);
  const stats=rules.newStats();
  rules.damageMob(boss,10,'p',stats);
  assert.equal(stats.damage,5);assert.equal(boss.hp,25);
  tick(2);assert.equal(boss.shielded,false);
  boss.power='mend';boss.hp=99.9;tick(1);assert.equal(boss.hp,100);
  for(const power of ['quake','emp']){
    Object.assign(boss,{power,age:8.9,pulse:0});
    state.placed=[1,2,3,4,200].map(x=>({x,y:0}));
    state.placed.unshift({kind:'support',x:0,y:0});
    tick(power==='quake'?.2:1.2);
    assert.equal(state.placed.filter(t=>t.stun).length,power==='quake'?4:3);
    assert(!state.placed[0].stun);
    tick(2);assert(!state.placed.some(t=>t.stun));
  }
});

test('reinforcements arrive on their boss lane, twice, without adding bounty',()=>{
  const sim=createSimulation(4);
  const {state}=sim;
  state.wave=state.currentLevel.waves-1;
  sim.startWave();
  state.spawns=[{...state.spawns.at(-1),t:0}];
  for(let i=0;i<50;i++)sim.step(.05);
  const boss=state.mobs[0];
  boss.hp=boss.maxHp*.69;sim.step(.05);
  assert.equal(state.mobs.length,3);
  boss.hp=boss.maxHp*.34;sim.step(.05);sim.step(.05);
  assert.equal(state.mobs.length,5);
  assert(state.mobs.slice(1).every(m=>m.pathIndex===boss.pathIndex && m.progress<boss.progress && m.reward===0));
  boss.hp=0;sim.step(.05);
  assert.equal(state.stats.bosses,1);
  assert(state.runningWave);
});

test('star rewards and missions persist, cannot double-pay, and reset on the next day',()=>{
  const source=readFileSync(new URL('../game.js',import.meta.url),'utf8');
  const part=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
  let action,day='2026-12-20';
  const state={stageStars:{1:3,2:3,3:3},starClaims:[],gems:0,kills:233,stats:{bosses:1},baseHp:2,currentLevel:{baseHp:2}};
  const noop=()=>{};
  const ctx={state,multiplayer:{active:false},levelData:[{id:1},{id:2},{id:3}],dateKey:()=>day,
    guestCurrent:()=>true,save:noop,renderHome:noop,sound:{coins:noop},toast:noop,briefing:(k,t,b,l,fn)=>{action=fn;}};
  runInNewContext(part('function starProgress()', 'function renderLevelList()')+
    part('const dailyMissions=', 'function drawMissions()'),ctx);
  ctx.showStarRewards();action();action();assert.equal(state.gems,45);
  assert.equal(ctx.starProgress().amount,0);
  ctx.trackMissions(false);
  assert.equal(state.missions.kills,200);assert.equal(state.missions.bosses,1);
  assert.equal(state.missions.wins,0);
  day='2026-12-21';ctx.trackMissions(true);
  assert.equal(state.missions.perfect,1);
  assert.equal(state.missions.wins,1);
  assert.equal(state.missions.day,day);
});
