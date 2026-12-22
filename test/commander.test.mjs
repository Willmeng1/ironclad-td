import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createSimulation,towerDefinition} from '../server-simulation.js';
const rules=globalThis.IroncladSimulationRules;
const source=readFileSync(new URL('../game.js',import.meta.url),'utf8');
function block(a,b) {
  const start=source.indexOf(a),end=source.indexOf(b,start);
  assert(start>=0 && end>start);
  return source.slice(start,end);
}
test('only the four stage-exclusive victory drops pass the exact 10% boundary',()=>{
  assert.deepEqual(rules.orders.map(o=>o.id),[9,11,13,15]);
  assert.deepEqual(rules.orders.map(o=>[o.name,o.cooldown,o.duration]),[
    ['Freeze',60,5],['Airstrike',90,0],['Overdrive',75,8],['Emergency Shield',120,6]
  ]);
  for(let id=1;id<=15;id++){
    const level={id};
    let count=0;
    for(let i=0;i<1000;i++){
      const result=rules.orderDrop(level,true,[],()=>i/1000);
      if(result!==null){assert.equal(result,id);count++;}
    }
    assert.equal(count,[9,11,13,15].includes(id)?100:0);
    for(const [won,endless,owned] of [[false,false,[]],[true,true,[]],[true,false,[id]]]){
      assert.equal(rules.orderDrop({id,endless},won,owned,()=>assert.fail('invalid roll')),null);
    }
  }
});

test('new and legacy profiles start empty, win rolls once and saves only earned abilities',()=>{
  const state={},noop=()=>{};
  let rolls=0,saved;
  const ctx={campaign:{...rules,orderDrop:(...args)=>rules.orderDrop(...args,()=>{rolls++;return .05;})},
    state,STARTER_TOWER_IDS:['dart','ice','spark'],towerById:towerDefinition,cleanDailyRewards:()=>({}),
    sound:{result:noop},trackMissions:noop,addXp:noop,showResult:noop,endMultiplayerRoom:noop,
    save:()=>{saved=JSON.parse(JSON.stringify(ctx.saveDataFromState()));}};
  runInNewContext(block('function saveDataFromState()', 'function save()')+block('function winLevel()', 'function showResult('),ctx);
  ctx.applySaveData({orders:[9,15],clearedStages:[8,9],attempts:{8:30}});
  assert.deepEqual(state.abilities,[]);
  assert.deepEqual(state.orders,[]);
  Object.assign(state,{stats:rules.newStats(),currentLevel:{id:9,waves:15,baseHp:20},wave:15,baseHp:20});
  ctx.winLevel();ctx.winLevel();
  assert.equal(rolls,1);assert.deepEqual(saved.abilities,[9]);assert.deepEqual(saved.orders,[]);
  assert(!('attempts' in saved));
  ctx.applySaveData({...saved,abilities:[8,9,10,12,14],orders:[8,9,9,15]});assert.deepEqual(state.orders,[9]);
  assert.deepEqual(state.abilities,[9]);
  state.levelEnded=false;ctx.winLevel();
  assert.equal(rolls,1);assert.deepEqual(saved.abilities,[9]);
  ctx.applySaveData({});assert.deepEqual(state.abilities,[]);assert.deepEqual(state.orders,[]);
  state.levelEnded=false;ctx.loseLevel();assert.equal(rolls,1);
});

function battle(){
  const sim=createSimulation(9);
  sim.startWave();
  sim.step(rules.combatStep);
  const s=sim.state,m=s.mobs[0];
  return {sim,s,m,cast:(id,point)=>rules.castOrder(s,1,[id],id,point,'pilot')};
}

test('cooldowns use exact combat seconds per ability and pause between waves',()=>{
  for(const order of rules.orders){
    const {sim,s,cast}=battle();
    const use=()=>cast(order.id,{x:500,y:325});
    assert(use());assert(!use());
    assert.equal(sim.snapshot().commands.casts[0].left,order.cooldown);
    s.runningWave=false;sim.step(.05);
    assert.equal(s.commands.casts[0].left,order.cooldown);
    s.runningWave=true;
    for(let i=1;i<order.cooldown*60;i++){
      rules.tickCommands(s.commands,1/60);
      if(i===order.duration*60) {
        assert.equal(s.commands.slow,0);assert.equal(s.commands.haste,0);assert(!s.commands.shield);
      }
    }
    assert(!use());
    rules.tickCommands(s.commands,1/60);
    assert(use());
  }
});

test('identical stage and build give identical outcomes at different render rates and x2',()=>{
  function sample(fps,speed){
    const sim=createSimulation(3);
    sim.placeTower({uid:'x',type:'dart',level:2,meta:3,x:100,y:sim.state.currentLevel.paths[0][0][1]});
    sim.startWave();
    const clock={};
    for(let frame=0;frame<12*fps/speed;frame++)rules.advanceCombat(clock,speed/fps,sim.step);
    const {simTime,...outcome}=sim.snapshot();
    return outcome;
  }
  const baseline=sample(60,1);
  assert(baseline.kills>0);
  for(const hz of [20,30,60,90,120,144])for(const speed of [1,2])assert.deepEqual(sample(hz,speed),baseline);
});

test('mob index reads the actual stage, wave, HP, damage, speed and bounty',()=>{
  const levelData=Array.from({length:15},(_,i)=>createSimulation(i+1).state.currentLevel);
  const ctx={levelData,campaign:rules};
  runInNewContext(block('let encounterIndex;', 'function mobCardMarkup('),ctx);
  for(const level of levelData){
    for(const monster of level.monsters){
      const stats=ctx.mobBaselineStats(monster);
      assert(stats,monster.name);
      const reference=rules.wavePlan(levelData[stats.stage-1],stats.wave,1).find(s=>s.monster?.name===monster.name);
      assert.equal(stats.hp,Math.ceil(reference.hp));
      assert.equal(stats.speed,Math.round(reference.speed));
      assert.equal(stats.damage,reference.baseDamage);
      assert.equal(stats.bounty,reference.reward);
    }
  }
});

test('Freeze slows normal mobs and bosses by 60% for exactly five seconds, without stacking',()=>{
  const {sim,s,m,cast}=battle();
  const boss={...m,uid:2,boss:true};
  s.mobs.push(boss);
  const {x,y,speed}=m;
  assert(cast(9));assert(rules.castOrder(s,2,[9],9));
  sim.step(1/60);
  for(const enemy of [m,boss]){
    assert(Math.abs(Math.hypot(enemy.x-x,enemy.y-y)-speed*.4/60)<1e-7);
    assert.equal(enemy.speed,speed);
  }
  for(let i=1;i<299;i++)sim.step(1/60);
  assert.equal(s.commands.slow,60);
  sim.step(1/60);assert.equal(s.commands.slow,0);
});

test('Airstrike needs a valid point, applies only inside the circle and credits kills once',()=>{
  const {s,sim,m,cast}=battle();
  for(const p of [null,{}, {x:1,y:NaN},{x:-1,y:2},{x:1,y:651},{x:1001,y:4}])assert(!cast(11,p));
  Object.assign(m,{x:400,y:300,hp:100,maxHp:100});
  const edge={...m,uid:2,x:515,hp:20},outside={...m,uid:3,x:516},boss={...m,uid:4,boss:true};
  s.mobs.push(edge,outside,boss);
  assert(cast(11,{x:400,y:300}));
  assert.equal(m.hp,55);assert.equal(outside.hp,100);assert.equal(boss.hp,88);
  assert(edge.hp<=0);assert.equal(edge.killOwnerId,'pilot');
  assert.deepEqual(s.stats.players[1],{kills:1,damage:77});
  sim.step(1/60);assert.equal(s.kills,1);
});

test('Overdrive accelerates an existing reload and beam fire without changing hit damage or income',()=>{
  const {s,sim,m,cast}=battle();
  for(const type of ['dart','bank'])sim.placeTower({type,uid:type,x:m.x+60,y:m.y+60,level:1,meta:1});
  for(const t of s.placed)t.cooldown=1;
  assert(cast(13));
  for(let i=0;i<30;i++)sim.step(1/60);
  assert(Math.abs(s.placed[0].cooldown-.25)<1e-7);
  assert(Math.abs(s.placed[1].cooldown-.5)<1e-7);
  const stats={reload:3,damage:100,beamDamage:80};
  assert.deepEqual(rules.boostedStats(stats,s.commands,s.placed[0]),{reload:2,damage:100,beamDamage:120});
  assert.equal(rules.boostedStats(stats,s.commands,s.placed[1]),stats);
});

test('Emergency Shield absorbs leaks, holds bosses at the base, then expires',()=>{
  const {sim,s,m,cast}=battle();
  const boss={...m,boss:true,uid:2};
  s.mobs.push(boss);
  const hp=s.baseHp;
  for(const mob of s.mobs)mob.waypoint=s.currentLevel.paths[mob.pathIndex].length;
  assert(cast(15));
  for(let i=0;i<360;i++)sim.step(1/60);
  assert.equal(s.baseHp,hp);assert(!s.mobs.includes(m));assert(s.mobs.includes(boss));
  assert.equal(s.kills,0);
  sim.step(1/60);
  assert.equal(s.baseHp,0);assert(s.ended);
});
