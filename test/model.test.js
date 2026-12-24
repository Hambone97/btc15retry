const {test}=require('node:test');
const assert=require('node:assert/strict');
const M=require('../model');
const minute=60000, base=Date.UTC(2026,11,24,20,30), venue='Coinbase';
const bars=(boundary,entry=92500,step=25)=>new Map(Array.from({length:60},(_,i)=>{const t=boundary-(60-i)*minute;return [t,{time:t,close:entry-(59-i)*step}];}));
const addClose=(series,boundary,close)=>series.set(boundary-minute,{time:boundary-minute,close});
const open=(s,h,t=base,entry=92500,source=venue)=>M.createRound(s,h,bars(t,entry),t+1000,source);
test('5m and 15m indicators and predictions have separate horizons',()=>{
  const s=M.init(),candles=[...bars(base).values()];
  const p=M.predict(s,5,candles,92500),q=M.predict(s,15,candles,92500);
  assert.equal(p.h,5);assert.equal(q.h,15);assert.notEqual(p.features.momentum,q.features.momentum);assert.ok(Number.isFinite(p.score));
});
test('3:30 Eastern starts both rounds; 3:35 resets only 5m',()=>{
  const s=M.init();assert.equal(M.roundStart(base+1234,5),base);assert.equal(M.roundStart(base+1234,15),base);
  for(const h of M.H)assert.equal(open(s,h),true);
  assert.equal(s.pending[0].entry,s.pending[1].entry);
  const next=base+5*minute,nextBars=bars(next,92600);
  assert.equal(M.resolveRounds(s,nextBars,venue,next+1000),true);
  assert.equal(M.createRound(s,5,nextBars,next+1000,venue),true);
  assert.equal(M.createRound(s,15,nextBars,next+1000,venue),false);
  assert.equal(M.roundContext(s,5,nextBars,next+1000,venue).price,92600);
  assert.equal(M.roundContext(s,15,nextBars,next+1000,venue).price,92500);
  assert.equal(M.roundContext(s,15,nextBars,next+1000,venue).target,base+15*minute);
});
test('fixed forecasts and targets survive reload, changed candles and venue',()=>{
  let s=M.init();assert.equal(open(s,5),true);s=JSON.parse(JSON.stringify(s));
  assert.equal(M.createRound(s,5,bars(base,93000),base+2000,'Kraken'),false);
  const r=M.roundContext(s,5,bars(base,93000),base+2000,'Kraken');
  assert.equal(r.price,92500);assert.equal(r.venue,venue);assert.equal(s.pending.length,1);
});
test('no lookahead, missing candle, or retroactive forecast',()=>{
  const s=M.init(),m=bars(base);m.set(base,{time:base,close:30000});
  const q=M.init();assert.equal(open(q,5),true);
  assert.equal(M.createRound(s,5,m,base+M.ROUND_GRACE,venue),true);
  assert.equal(s.pending[0].score,q.pending[0].score);assert.equal(s.pending[0].entry,92500);
  const late=m;const h=M.init();assert.equal(M.createRound(h,5,late,base+M.ROUND_GRACE+1,venue),false);
  assert.equal(M.roundContext(h,5,late,base+minute,venue).price,92500);
  const missing=bars(base);missing.delete(base-2*minute);assert.equal(M.createRound(h,5,missing,base+1000,venue),false);
});
test('settle horizons independently at their exact ending close, even if recovered late',()=>{
  const s=M.init();for(const h of M.H)assert.equal(open(s,h),true);
  const m=bars(base);addClose(m,base+5*minute,92501);addClose(m,base+15*minute,92499);
  assert.equal(M.resolveRounds(s,m,venue,base+5*minute-1),false);
  assert.equal(M.resolveRounds(s,m,venue,base+5*minute),true);
  assert.equal(s.models[5].stats.correct,1);assert.equal(s.pending.length,1);
  assert.equal(M.resolveRounds(s,m,venue,base+20*minute),true);
  assert.equal(s.models[15].stats.incorrect,1);assert.equal(s.pending.length,0);
  assert.equal(s.history[0].exit,92499);assert.equal(s.history[0].resolvedAt,base+15*minute);
});
test('factor updates reward actual alignment even when forecast was wrong',()=>{
  const s=M.init();open(s,5);const p=s.pending[0];p.direction=-1;p.factors={ema:1,rsi:-1};p.pattern='+-?????';
  const m=new Map();addClose(m,base+5*minute,92600);M.resolveRounds(s,m,venue,base+5*minute);
  assert.equal(s.history[0].result,'INCORRECT');assert.ok(s.models[5].weights.ema>1);assert.equal(s.models[5].observations.rsi.wrong,1);
});
test('cross-venue or missing closes never score false outcomes; expire after four hours',()=>{
  const s=M.init();open(s,5);const m=new Map();addClose(m,base+5*minute,93000);
  assert.equal(M.resolveRounds(s,m,'Kraken',base+5*minute),false);
  const after=new Map();addClose(after,base+6*minute,93000);
  assert.equal(M.resolveRounds(s,after,venue,base+10*minute),false);assert.equal(s.pending.length,1);
  M.resolveRounds(s,after,venue,base+245*minute+1);
  assert.equal(s.history[0].result,'EXPIRED');assert.equal(s.models[5].stats.correct,0);
});
test('exact ties neutral, not directional accuracy credit',()=>{
  const s=M.init();open(s,5);const m=new Map();addClose(m,base+5*minute,92500);M.resolveRounds(s,m,venue,base+5*minute);
  assert.equal(s.models[5].stats.neutral,1);assert.equal(s.models[5].stats.correct,0);
});
test('legacy learning preserved; historical rolling results kept separately',()=>{
  const old=M.init();old.version=5;old.models[5].stats.correct=14;old.models[5].weights.ema=1.3;old.models[5].observations.ema.right=19;
  old.pending.push({h:5,time:base,entry:92500});old.history.push({h:15,result:'CORRECT'});
  const s=M.migrate(old);assert.equal(s.version,6);assert.equal(s.models[5].weights.ema,1.3);assert.equal(s.models[5].observations.ema.right,19);
  assert.equal(s.models[5].stats.correct,0);assert.equal(s.legacyStats[5].correct,14);assert.equal(s.history[0].result,'EXPIRED');assert.equal(s.history[1].mode,'rolling');assert.equal(s.pending.length,0);
});
