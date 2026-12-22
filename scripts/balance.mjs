// Deterministic playtests using normal income, real cooldowns and legal sites.
// Usage: node scripts/balance.mjs [firstStage] [lastStage] [numberOfBuilds] [--campaign]
// --campaign carries real earnings and purchases forward from a starter profile.
// Otherwise each stage starts fresh at its suggested inventory level.
// B = remaining boss HP, W = wave lost, / separates attempts. No abilities used.
import {createSimulation,towerDefinition} from '../server-simulation.js';
const rules=globalThis.IroncladSimulationRules;
const sites=new Map();
function candidates(level){
  if(sites.has(level.id))return sites.get(level.id);
  const points=level.paths.map(path=>{
    const out=[];
    for(let p=0;p<rules.pathLength(path);p+=8)out.push(rules.pointOnPath(path,p));
    return out;
  });
  const list=[];
  for(let x=45;x<966;x+=22)for(let y=72;y<625;y+=22){
    const scores=points.map(row=>row.reduce((score,p)=>{
      const d=Math.hypot(p.x-x,p.y-y+8);
      return d<60 ? -Infinity : score+Math.max(0,1-d/175);
    },0));
    if(Math.max(...scores)>0 && Math.min(...scores)>=0)list.push({x,y,scores});
  }
  sites.set(level.id,list);
  return list;
}
function play(stage,variant,profile,attempt){
  const meta=Math.min(10,rules.chapter(stage).recommended);
  let coins=0,result,remaining=0,full=0;
  const sim=createSimulation(stage,{emit:(n,e)=>{
    if(n==='kill'||n==='income')coins+=e.amount;
    if(n==='waveEnd')coins+=e.bonus;
    if(n==='result')result=e.result;
  }});
  const s=sim.state,level=s.currentLevel;
  coins=level.startCoins;
  const available=candidates(level).slice();
  const layout=['ddidddisddididddiddi','siddddsidddiddiiddsd','ddididddididddididid','dsidisdddsididssddid','idddsiddddisdddiddid','sdddiddsdiddddididid'][variant%6];
  // Vary placement between attempts, never the enemies. Try a new build
  // after two failures, without granting towers or additional currency.
  let seed=stage*100+variant+(attempt-1)*1039+Number(process.env.BALANCE_SEED||0);
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const roster=[...layout].slice(0,stage>10?20:15).map((v,i)=>{
    if(stage>=6 && i%6===3 && variant%3!==0)return 'sniper';
    if(stage>=8 && i===7 && variant%2===0 && stage<11)return 'venom';
    if(stage>=11 && i===9 && variant%2===1 && variant!==3)return 'tesla';
    if(stage>=13 && i===12 && variant===3)return 'ember';
    return {d:'dart',s:'spark',i:'ice'}[v];
  });
  // In a continuous run, buy only towers affordable at this player level.
  if (profile.continuous) {
    for(const type of new Set(roster)){
      const tower=towerDefinition(type);
      if(profile.owned.has(type)||tower.unlockLevel>profile.level||tower.gems>profile.gems)continue;
      profile.gems-=tower.gems;
      profile.owned.add(type);
    }
    for(let i=0;i<roster.length;i++)if(!profile.owned.has(roster[i]))roster[i]='dart';
  }
  // Spend the actual loss payout on affordable inventory upgrades before retries.
  const levels=profile.levels,deployed=[];
  const types=[...new Set(roster)];
  for (const type of types) levels[type] ??= profile.continuous?1:meta;
  while (true) {
    const type=types.reduce((a,b)=>levels[a]<=levels[b]?a:b);
    const cost=Math.round(100*1.45**(levels[type]-1));
    if (cost>profile.bank || levels[type]>=10)break;
    profile.bank-=cost;
    levels[type]++;
  }
  let allMaxed=false;
  function shop(){
    if (allMaxed)return;
    while(roster.length){
      const i=deployed.length,type=roster[0],price=towerDefinition(type).cost;
      if(coins<price)return;
      const lane=i%level.paths.length;
      const rank=p=>p.scores[lane]+.55*p.scores.reduce((a,b)=>a+b);
      const valid=available.filter(p=>deployed.every(t=>Math.hypot(t.x-p.x,t.y-p.y)>=66)).sort((a,b)=>rank(b)-rank(a));
      if(!valid.length)break;
      const {x,y}=valid[Math.floor(random()*Math.min(valid.length,4+variant*2))];
      coins-=price;roster.shift();
      sim.placeTower({uid:'t'+i,type,x,y,meta:levels[type]||meta,level:1,ownerId:'p',mode:type==='sniper'?'Boss':'First'});
      deployed.push(s.placed.at(-1));
    }
    allMaxed=deployed.every(t=>t.level>=5);
    for(const t of [...deployed].sort((a,b)=>a.level-b.level)){
      const cost=Math.floor(t.cost*(1.05+t.level*.9));
      if(t.level<5 && cost<=coins){coins-=cost;t.level++;}
    }
  }
  const fps=1/rules.combatStep;
  for(let f=0;f<4500*fps&&!result;f++){
    if(!s.runningWave){shop();sim.startWave();}
    if(f%(1.2*fps)===0)shop();
    const boss=s.mobs.find(m=>m.boss);
    if(boss){remaining=Math.round(boss.hp);full=boss.maxHp;}
    sim.step(1/fps);
  }
  if(!result)throw Error('simulation stalled');
  const pay=rules.payout(level,s.wave,result==='won');
  profile.bank+=pay.coins;
  profile.gems+=pay.gems;
  profile.xp+=pay.xp;
  while(profile.xp>=profile.level*120)profile.xp-=profile.level++*120;
  return result==='won'?'win':full?'B'+remaining:'W'+s.wave;
}
const continuous=process.argv.includes('--campaign');
const profiles=new Map();
const counts=[];
let locked=0;
for(let id=+(process.argv[2]||1);id<=+(process.argv[3]||15);id++){
  const rows=[];
  for(let v=0;v<+(process.argv[4]||6);v++){
    const run=[], profile=profiles.get(v)??{
      continuous,level:1,xp:0,gems:0,owned:new Set(['dart','ice','spark']),bank:0,levels:{}
    };
    if(continuous)profiles.set(v,profile);
    if(profile.stuck){locked++;rows.push('locked');continue;}
    for(let a=1;a<=8;a++){
      run.push(play(id,(v+Math.floor((a-1)/2))%6,profile,a));
      if(run.at(-1)==='win')break;
    }
    profile.stuck=run.at(-1)!=='win';
    counts.push(profile.stuck?null:run.length);
    rows.push(run.join('/'));
  }
  console.log(id,...rows);
}

const wins=counts.filter(Boolean);
console.log({
  continuous, clears:wins.length, attempted:counts.length, locked,
  meanAttemptsPerClear:wins.length?wins.reduce((a,b)=>a+b,0)/wins.length:null,
  byThird:wins.filter(n=>n<=3).length
});
if(locked || wins.length!==counts.length || !wins.length)process.exitCode=1;
