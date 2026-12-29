'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Markets=require('../market-targets'),Model=require('../model'),Learn=require('../continuous-learning');
const M=60000,start=Date.UTC(2026,11,28,19,0),price=50000;
const spec=(t=start)=>Markets.spec('Polymarket',15,t);
const target=(s,entry=price)=>({...s,marketId:s.slug,entry,source:'Gamma',sourceRank:2});
const call=(st,s,direction=1)=>{
  Markets.ingest(st,target(s),s.time+1000);
  assert(Markets.updatePrediction(st.rounds[s.id],{direction,agreement:80},{now:s.time+2000,eventTime:s.time+2000,receivedAt:s.time+2000,venue:'Coinbase',price:price+direction*100}));
  st.rounds[s.id].lock={direction,at:s.time+3000,result:'PENDING'};
};
const outcome=(s,dir,{resolved=true,closed=true,entry=null}={})=>({slug:s.slug,endDate:new Date(s.target).toISOString(),eventMetadata:{priceToBeat:entry},markets:[{slug:s.slug,closed,umaResolutionStatus:resolved?'resolved':'proposed',outcomes:'["Down","Up"]',outcomePrices:JSON.stringify(dir===1?[0,1]:[1,0])}]});
test('exact final winner with no repeated opening target scores previously verified call; unresolved odds do not',()=>{
 const s=spec(),st=Markets.init();call(st,s);
 for(const raw of [outcome(s,1,{resolved:false}),outcome(s,1,{closed:false})]){
  const r=Markets.parse(s,raw,s.target+1000);assert.equal(r.actual,null);assert.equal(Markets.ingest(st,r,s.target+1000),false);
 }
 const final=Markets.parse(s,outcome(s,1),s.target+1000);
 assert.equal(final.entry,null);assert.equal(final.actual,1);
 assert(Markets.ingest(st,final,s.target+1000));
 assert.equal(st.history[0].prediction.result,'CORRECT');
 assert.equal(st.verifiedStats['Polymarket|15'].prediction.correct,1);
 assert.equal(st.cohortStats['Polymarket|15'].prediction.correct,1);
 assert.equal(Markets.ingest(st,final,s.target+5000),false);
 assert.equal(Markets.ingest(Markets.init(),final,s.target+6000),false);
});
test('missing finalPrice is recovered from nested metadata or completed-price endpoint only',()=>{
 const s=spec(),st=Markets.init();call(st,s,-1);
 const raw={slug:s.slug,endDate:new Date(s.target).toISOString(),markets:[{slug:s.slug,eventMetadata:{finalPrice:price+10}}]};
 const r=Markets.parse(s,raw,s.target+1000);assert.equal(r.entry,null);assert.equal(r.exit,price+10);
 assert(Markets.ingest(st,r,s.target+1000));assert.equal(st.verifiedStats['Polymarket|15'].prediction.incorrect,1);
});
test('settlement polling checks alternate Gamma route when direct endpoint omits final result',async()=>{
 const s=spec(),seen=[];
 const result=await Markets.fetchTarget(s,async u=>{
  seen.push(u);
  if(u===Markets.url(s))return {slug:s.slug,eventMetadata:{priceToBeat:price}};
  if(u===Markets.gammaQuery(s))return [outcome(s,-1)];
  return {};
 },s.target+1000);
 assert(seen.includes(Markets.gammaQuery(s)));assert.equal(result.actual,-1);
});
test('expired verified calls recover exactly once, survive reload and never backdate',()=>{
 const s=spec(),st=Markets.init();call(st,s,-1);
 const late=s.target+Markets.RECOVERY+1000;
 assert(Markets.expire(st,late));assert.equal(st.stats['Polymarket|15'].prediction.expired,1);
 const restored=Markets.restore(JSON.parse(JSON.stringify(st)));
 assert.equal(Markets.settlementCandidates(restored,late).length,1);
 const result=Markets.parse(s,outcome(s,1),late);
 assert(Markets.ingest(restored,result,late));
 assert.equal(restored.stats['Polymarket|15'].prediction.expired,0);
 assert.equal(restored.cohortStats['Polymarket|15'].prediction.incorrect,1);
 assert.equal(restored.verifiedStats['Polymarket|15'].lock.incorrect,1);
 assert.equal(Markets.settlementCandidates(restored,late).length,0);
 assert.equal(Markets.ingest(restored,result,late+1000),false);
 assert.equal(Markets.restore(restored).cohortStats['Polymarket|15'].prediction.incorrect,1);
});
test('cohort migration retains lifetime results and accumulates even when recent history is pruned',()=>{
 const st=Markets.init(),older=spec(Markets.COHORT_START-15*M),recent=spec();
 call(st,older);Markets.ingest(st,{...target(older),actual:1,exit:price+1},older.target+1000);
 call(st,recent);Markets.ingest(st,{...target(recent),actual:-1,exit:price-1},recent.target+1000);
 const legacy=JSON.parse(JSON.stringify(st));delete legacy.cohortStats;delete legacy.cohortStart;
 const migrated=Markets.restore(legacy);
 assert.deepEqual(migrated.verifiedStats['Polymarket|15'].prediction,{correct:1,incorrect:1});
 assert.deepEqual(migrated.cohortStats['Polymarket|15'].prediction,{correct:0,incorrect:1});
 migrated.history=[];
 assert.deepEqual(Markets.restore(migrated).cohortStats['Polymarket|15'].prediction,{correct:0,incorrect:1});
});
const code=fs.readFileSync(require.resolve('../app'),'utf8');
function harness(){
 let now=start+2000;class Clock extends Date{static now(){return now;}}
 const els=new Map(),strokes=[],ctx=new Proxy({stroke(){strokes.push(this.strokeStyle)}},{get:(o,k)=>k in o?o[k]:()=>{}});
 const document={getElementById(id){if(!els.has(id))els.set(id,{value:id==='range'?'60':'',innerHTML:'',textContent:'',checked:id==='overlaySR'?false:undefined,getBoundingClientRect:()=>({width:365,height:265}),getContext:()=>ctx});return els.get(id);}};
 const sandbox=vm.createContext({Date:Clock,Intl,document,window:{addEventListener(){}},performance,BTCModel:Model,BTCMarketTargets:Markets,BTCContinuousLearning:Learn,localStorage:{getItem:()=>null,setItem(){}},setTimeout(){},clearTimeout(){},devicePixelRatio:1});
 vm.runInContext(code.split("$('marketSelect').onchange")[0],sandbox);
 vm.runInContext(code.slice(code.indexOf('function chartIndicators('),code.indexOf("$('range').onchange")),sandbox);
 return {els,strokes,sandbox,run:code=>vm.runInContext(code,sandbox),setNow:t=>now=t};
}
test('dashboard shows pending, then actual right and wrong totals and refreshed history without a reload',()=>{
 const h=harness(),st=Markets.init(),s=spec();call(st,s);h.sandbox.fixture=st;
 h.run('marketState=fixture;renderAccuracy()');
 assert.match(h.els.get('settlementStatus').textContent,/1 active round/);
 h.setNow(s.target+1000);h.run('renderAccuracy()');
 assert.match(h.els.get('settlementStatus').textContent,/1 awaiting official settlement/);
 Markets.ingest(st,{...target(s),actual:1,exit:price+1},s.target+1000);
 h.run('renderAccuracy()');
 assert.match(h.els.get('accuracyTotals').innerHTML,/1 settled predictions/);assert.match(h.els.get('accuracyHistory').innerHTML,/CORRECT/);
 const next=spec(s.target);call(st,next);Markets.ingest(st,{...target(next),actual:-1,exit:price-1},next.target+1000);
 h.setNow(next.target+1000);h.run('renderAccuracy()');
 assert.match(h.els.get('accuracyTotals').innerHTML,/2 settled predictions/);assert.match(h.els.get('accuracyTotals').innerHTML,/50\.0%/);assert.match(h.els.get('accuracyHistory').innerHTML,/WRONG/);
});
test('chart plots spot-candle EMAs, regression and optional range lines; gaps reset indicators',()=>{
 const h=harness();
 h.sandbox.sample=Array.from({length:60},(_,i)=>({time:start+(i-59)*M,open:price+2*i,close:price+2*i+1,high:price+2*i+2,low:price+2*i-1}));
 const ind=h.run('chartIndicators(sample)');assert(Math.abs(ind.trend.slope-2)<1e-10);assert.equal(ind.rsi,100);assert(Number.isFinite(ind.macd));assert(ind.points.at(-1).ema9>ind.points.at(-1).ema21);
 h.run('candles=sample;price=sample.at(-1).close;dirty=true;draw()');
 for(const c of ['#ffb35c','#70e1d5','#f1f5f9'])assert(h.strokes.includes(c));
 assert(!h.strokes.includes('#6dd8aa'));assert.match(h.els.get('rsiReadout').textContent,/100\.0/);
 h.els.get('overlaySR').checked=true;h.run('dirty=true;draw()');assert(h.strokes.includes('#6dd8aa'));assert(h.strokes.includes('#e988a2'));
 const gap=h.run('chartIndicators(sample.filter((_,i)=>i!==57))');assert.equal(gap.rsi,null);assert.equal(gap.trend,null);assert.equal(gap.points.at(-1).ema9,null);
});

const obs=(s,offset=2000)=>({now:s.time+offset,eventTime:s.time+offset,receivedAt:s.time+offset,venue:'Coinbase',price:price+5});
test('missing opening target no longer prevents either horizon recording, restoring and scoring a real forecast',()=>{
  let st=Markets.init();
  const five=Markets.spec('Polymarket',5,start),fifteen=spec();
  for(const s of [five,fifteen]){
    assert(Markets.recordEarly(st,s,{direction:1,agreement:65},obs(s)));
    assert(!Markets.recordEarly(st,s,{direction:-1,agreement:95},obs(s,3000)));
  }
  st=Markets.restore(JSON.parse(JSON.stringify(st)));
  assert.equal(Markets.settlementCandidates(st,fifteen.target+1000).length,2);
  for(const [s,d] of [[five,1],[fifteen,-1]]){
    const final=Markets.parse(s,outcome(s,d),s.target+1000);
    assert(!Markets.ingest(st,Markets.parse(s,outcome(s,d,{resolved:false}),s.target+1000),s.target+1000));
    assert(!Markets.ingest(st,{...final,marketId:'wrong-contract'},s.target+1000));
    assert(Markets.ingest(st,final,s.target+1000));
    assert(!Markets.ingest(st,final,s.target+2000));
    assert.equal(st.earlyCalls[s.id].prediction.result,d===1?'CORRECT':'INCORRECT');
  }
  assert.deepEqual(st.recordedCohortStats['Polymarket|5'].prediction,{correct:1,incorrect:0});
  assert.deepEqual(st.recordedCohortStats['Polymarket|15'].prediction,{correct:0,incorrect:1});
  assert.equal(st.verifiedStats['Polymarket|5'].prediction.correct,0);
  assert.deepEqual(Markets.restore(st).recordedCohortStats,st.recordedCohortStats);
  assert.equal(Markets.settlementCandidates(st,fifteen.target+1000).length,0);
});
test('early forecast does not duplicate a later verified-target forecast or alter verified learning/lock scoring',()=>{
  const st=Markets.init(),s=spec();
  assert(Markets.recordEarly(st,s,{direction:-1,agreement:65},obs(s,1000)));
  call(st,s,1);
  Markets.ingest(st,Markets.parse(s,outcome(s,1),s.target+1000),s.target+1000);
  assert.deepEqual(st.recordedCohortStats['Polymarket|15'].prediction,{correct:0,incorrect:1});
  assert.deepEqual(st.cohortStats['Polymarket|15'].prediction,{correct:1,incorrect:0});
  assert.equal(st.cohortStats['Polymarket|15'].lock.correct,1);
  assert.equal(st.history[0].prediction.result,'CORRECT');
});
test('never backdate or create a prediction from settlement, stale ticks or HOLD',()=>{
  const st=Markets.init(),s=spec();
  assert(!Markets.recordEarly(st,s,{direction:0},obs(s)));
  assert(!Markets.recordEarly(st,s,{direction:1},{...obs(s),eventTime:s.time-1}));
  assert(!Markets.recordEarly(st,s,{direction:1},obs(s,s.target-s.time)));
  assert(!Markets.recordEarly(st,s,{direction:1},obs(s,s.target-s.time-5000)));
  assert(!Markets.ingest(st,Markets.parse(s,outcome(s,1),s.target+1000),s.target+1000));
  assert.equal(st.recordedStats['Polymarket|15'].prediction.correct,0);
});
test('dashboard records the visible target-pending call and updates both horizon counts after settlement',()=>{
  const h=harness(),st=Markets.init(),five=Markets.spec('Polymarket',5,start),s=spec();
  h.sandbox.fixture=st;h.run('marketState=fixture;price=50000;eventTime=receivedAt=Date.now();baseForecasts={5:{direction:1,score:.5,agreement:50},15:{direction:-1,score:-.5,agreement:50}};updateMarketPredictions(null,Date.now(),Markets.active(Date.now()),{5:{},15:{}});renderAccuracy()');
  assert.equal(st.earlyCalls[five.id].prediction.direction,1);
  assert.equal(st.earlyCalls[s.id].prediction.direction,-1);
  assert.match(h.els.get('settlementStatus5').textContent,/1 active round/);
  h.setNow(s.target+1000);h.run('renderAccuracy()');
  assert.match(h.els.get('settlementStatus5').textContent,/awaiting official settlement/);
  for(const r of [five,s])Markets.ingest(st,Markets.parse(r,outcome(r,1),s.target+1000),s.target+1000);
  h.run('renderAccuracy()');
  assert.match(h.els.get('accuracyTotals5').innerHTML,/100\.0%/);
  assert.match(h.els.get('accuracyTotals').innerHTML,/0\.0%/);
  assert.match(h.els.get('accuracyHistory').innerHTML,/Target pending at call/);
  assert.match(h.els.get('accuracyHistory').innerHTML,/CORRECT/);
  assert.match(h.els.get('accuracyHistory').innerHTML,/WRONG/);
});
test('migration keeps verified historical counts; valid late settlement remains scoreable after reload',()=>{
  const old=Markets.init(),s=spec();call(old,s);
  Markets.ingest(old,Markets.parse(s,outcome(s,1),s.target+1000),s.target+1000);
  delete old.recordedStats;delete old.recordedCohortStats;delete old.earlyCalls;
  const st=Markets.restore(old);
  assert.equal(st.recordedStats['Polymarket|15'].prediction.correct,1);
  const next=spec(s.target);Markets.recordEarly(st,next,{direction:1},obs(next));
  const delay=next.target+Markets.RECOVERY+1000;
  Markets.expire(st,delay);
  const reloaded=Markets.restore(st);assert.equal(Markets.settlementCandidates(reloaded,delay).length,1);
  assert(Markets.ingest(reloaded,Markets.parse(next,outcome(next,-1),delay),delay));
  assert.deepEqual(reloaded.recordedStats['Polymarket|15'].prediction,{correct:1,incorrect:1});
});
