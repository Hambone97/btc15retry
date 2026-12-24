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
  const s=M.migrate(old);assert.equal(s.version,7);assert.equal(s.models[5].weights.ema,1.3);assert.equal(s.models[5].observations.ema.right,19);
  assert.equal(s.models[5].stats.correct,0);assert.equal(s.legacyStats[5].correct,14);assert.equal(s.history[0].result,'EXPIRED');assert.equal(s.history[1].mode,'rolling');assert.equal(s.pending.length,0);
});
const strong=(h,d,score=.95)=>({h,score:d*score,agreement:Math.round(score*100),direction:d,factors:{ema:d,rsi:d,macd:d,momentum:d},features:{meanMove:20}});
const observe=(s,h,tracker,dir,offset,seq,overrides={},forecast=strong(h,dir))=>M.observeRound(s,h,tracker,forecast,{now:base+offset,eventTime:base+offset,receivedAt:base+offset,seq,price:92500+dir*80,venue,...overrides});
const startMonitor=(s,h=5,offset=1000)=>{open(s,h);assert.equal(M.ensureMonitor(s,h,bars(base),base+offset,venue),true);return s.monitors[h+'|'+base];};
test('high-agreement lock requires distinct sustained fresh trades; opening and lock never change',()=>{
  const s=M.init(),tracker={},m=startMonitor(s);const opening={...s.pending[0]};
  for(let i=0;i<20;i++)observe(s,5,tracker,1,1000+i,1);
  assert.equal(m.lock,null,'redraws do not count');
  observe(s,5,tracker,1,2000,2);assert.equal(m.lock,null,'only two distinct observations');
  assert.equal(observe(s,5,tracker,1,3000,3),true);
  assert.equal(m.lock.direction,1);assert.equal(m.lock.at,base+3000);assert.equal(m.lock.agreement,95);
  const locked={...m.lock};for(let i=4;i<=6;i++)observe(s,5,tracker,-1,i*1000,i);
  assert.deepEqual(m.lock,locked);assert.equal(m.flipCount,1);assert.equal(m.flips[0].from,1);assert.equal(m.flips[0].to,-1);assert.deepEqual(s.pending[0],opening);
  for(let i=7;i<10;i++)observe(s,5,tracker,-1,i*1000,i);assert.equal(m.flipCount,1,'no repeat in same direction');
  for(let i=10;i<=12;i++)observe(s,5,tracker,1,i*1000,i);assert.equal(m.flipCount,2);assert.equal(m.flips.at(-1).to,1);
});
test('weak opposing readings and one-tick reversals do not flip',()=>{
  const s=M.init(),t={},m=startMonitor(s);
  for(let i=1;i<=3;i++)observe(s,5,t,-1,i*1000,i,{},strong(5,-1,.25));
  assert.equal(m.flipCount,0);observe(s,5,t,-1,4000,4);observe(s,5,t,1,5000,5);observe(s,5,t,-1,6000,6);observe(s,5,t,-1,7000,7);
  assert.equal(m.flipCount,0);observe(s,5,t,-1,8000,8);assert.equal(m.flipCount,1);
});
test('lock is blocked by weak agreement, too few core indicators, target buffer, or late entry',()=>{
  for(const [forecast,override,offset] of [
    [strong(5,1,.79),{},1000],
    [{...strong(5,1),factors:{ema:1,rsi:1,macd:-1,momentum:-1}}, {},1000],
    [strong(5,1),{price:92501},1000],
    [strong(5,1),{price:92400},1000],
    [strong(5,1),{},291000]
  ]){
    const s=M.init(),t={},m=startMonitor(s);
    for(let i=0;i<3;i++)observe(s,5,t,1,offset+i*1000,i+1,override,forecast);
    assert.equal(m.lock,null);
  }
});
test('stale and cross-venue trades and gaps reset confirmation; delayed bursts do not lock',()=>{
  const s=M.init(),t={},m=startMonitor(s);
  observe(s,5,t,1,1000,1);observe(s,5,t,1,2000,2);
  observe(s,5,t,1,3000,3,{venue:'Kraken'});assert.equal(m.lock,null);
  observe(s,5,t,1,4000,4);observe(s,5,t,1,5000,5);
  observe(s,5,t,1,12000,6,{eventTime:base+5000});assert.equal(m.lock,null);
  observe(s,5,t,1,13000,7);observe(s,5,t,1,14000,8);observe(s,5,t,1,23000,9);assert.equal(m.lock,null);
  observe(s,5,t,1,24000,10);observe(s,5,t,1,25000,11);assert.ok(m.lock);
  const s2=M.init(),m2=startMonitor(s2),t2={};
  for(let i=0;i<3;i++)observe(s2,5,t2,1,5000,1+i,{eventTime:base+1000+i*1000,receivedAt:base+5000});
  assert.equal(m2.lock,null);
});
test('late join pins reference, creates a live lock but does not invent opening accuracy',()=>{
  let s=M.init(),t={};const late=base+minute;
  assert.equal(M.createRound(s,5,bars(base),late,venue),false);
  assert.equal(M.ensureMonitor(s,5,bars(base),late,venue),true);
  let m=s.monitors['5|'+base];
  for(let i=0;i<3;i++)observe(s,5,t,1,minute+i*1000,i+1);
  assert.ok(m.lock);assert.equal(s.pending.length,0);
  const lock=JSON.parse(JSON.stringify(m.lock));s=M.migrate(JSON.parse(JSON.stringify(s)));m=s.monitors['5|'+base];
  assert.deepEqual(m.lock,lock);assert.equal(M.roundContext(s,5,bars(base,93000),late+3000,'Kraken').price,92500);
  const ends=new Map();addClose(ends,base+5*minute,92400);
  assert.equal(M.resolveMonitors(s,ends,'Kraken',base+5*minute),false);
  assert.equal(M.resolveMonitors(s,ends,venue,base+5*minute),true);assert.equal(s.lockStats[5].incorrect,1);assert.equal(s.models[5].stats.incorrect,0);assert.equal(s.signalHistory[0].lock.result,'INCORRECT');
  assert.equal(M.resolveMonitors(s,ends,venue,base+5*minute+1000),false);assert.equal(s.lockStats[5].incorrect,1);
});
test('5m lock settles independently, 15m lock persists and expires if same-venue close absent',()=>{
  const s=M.init(),t={};const a=startMonitor(s,5),b=startMonitor(s,15);
  for(let i=1;i<=3;i++)for(const h of M.H)observe(s,h,t,1,i*1000,i);
  assert.ok(a.lock);assert.ok(b.lock);const closing=new Map();addClose(closing,base+5*minute,92500);
  M.resolveRounds(s,closing,venue,base+5*minute);M.resolveMonitors(s,closing,venue,base+5*minute);
  assert.equal(s.lockStats[5].neutral,1);assert.equal(s.models[5].stats.neutral,1);assert.ok(s.monitors['15|'+base].lock);
  assert.equal(M.roundContext(s,5,bars(base+5*minute,92510),base+5*minute,venue).monitor,null);
  M.resolveMonitors(s,new Map(),'Kraken',base+255*minute+1);assert.equal(s.lockStats[15].expired,1);assert.equal(s.models[15].stats.correct,0);
});
test('v6 saves preserve pending opening, learned weights, historic results without fake locks',()=>{
  const old=M.init();old.version=6;open(old,5);old.models[5].stats.correct=19;old.models[5].weights.macd=1.75;old.models[15].observations.macd.right=70;
  const s=M.migrate(JSON.parse(JSON.stringify(old)));
  assert.equal(s.version,7);assert.equal(s.models[5].stats.correct,19);assert.equal(s.models[5].weights.macd,1.75);assert.equal(s.models[15].observations.macd.right,70);assert.equal(s.pending.length,1);assert.equal(s.lockStats[5].correct,0);
  assert.equal(M.ensureMonitor(s,5,bars(base,93000),base+1000,'Kraken'),true);const m=s.monitors['5|'+base];
  assert.equal(m.entry,92500);assert.equal(m.venue,venue);assert.equal(m.lock,null);
});
