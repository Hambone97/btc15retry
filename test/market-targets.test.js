const {test}=require('node:test'),assert=require('node:assert/strict'),T=require('../market-targets');
const base=Date.UTC(2026,11,24,20,30),M=60000;
const poly=(h=5,start=base)=>T.spec('Polymarket',h,start);
const payload=(s,entry=92503,exit=null)=>({slug:s.slug,endDate:new Date(s.target).toISOString(),eventMetadata:{priceToBeat:entry,finalPrice:exit}});
test('choose exact current markets, no invented Kalshi 5m target',()=>{
  const specs=T.active(base+1000);assert.equal(specs.length,3);assert.equal(specs.filter(s=>s.market==='Kalshi')[0].h,15);
  assert.equal(T.spec('Kalshi',5,base),null);
  assert.equal(T.active(base+5*M)[0].time,base+5*M);assert.equal(T.active(base+5*M)[1].time,base);
});
test('Polymarket exact price to beat and window, never contract odds or stale price',()=>{
  const s=poly();assert.equal(T.parse(s,payload(s),base+1000).entry,92503);
  assert.equal(T.parse(s,{...payload(s),slug:'wrong'},base+1000),null);
  assert.equal(T.parse(s,{...payload(s),endDate:new Date(s.target+M).toISOString()},base+1000),null);
  assert.equal(T.parse(s,{slug:s.slug,markets:[{outcomePrices:'["0.45","0.55"]'}]},base+1000).entry,null);
  assert.equal(T.parse(s,payload(s,0),base+1000).entry,null);
  assert.equal(T.parse(s,payload(s,92503,92503),s.target).actual,1,'equal is UP on this market');
  assert.equal(T.parse(s,payload(s,92503,92502.99),s.target).actual,-1);
});
test('Kalshi exact series, closing time, confirmed strike and official result',()=>{
  const s=T.spec('Kalshi',15,base),market={ticker:'KXBTC15M-TEST',close_time:new Date(s.target).toISOString(),floor_strike:92508,yes_bid_dollars:'0.53',status:'active'};
  assert.equal(T.parse(s,{markets:[market]},base).entry,92508);
  assert.equal(T.parse(s,{markets:[{...market,is_provisional:true}]},base).entry,null);
  assert.equal(T.parse(s,{markets:[{...market,close_time:new Date(s.target+M).toISOString()}]},base),null);
  assert.equal(T.parse(s,{markets:[{...market,floor_strike:null}]},base).entry,null);
  assert.equal(T.parse(s,{markets:[{...market,status:'settled',result:'no',expiration_value:'92507.85'}]},s.target).actual,-1);
});
test('no previous-price fallback; each target and result independent, provider not spot scoring',()=>{
  let st=T.init(),s=poly(),p=T.parse(s,payload(s),base+1000);
  assert.equal(T.ingest(st,p,base+1000),true);
  let r=st.rounds[s.id];r.prediction={direction:1,result:'PENDING'};r.lock={direction:1,result:'PENDING'};
  st=T.restore(JSON.parse(JSON.stringify(st)));assert.equal(st.rounds[s.id].entry,92503);
  const next=poly(5,base+5*M);
  assert.equal(T.ingest(st,T.parse(next,payload(next,null),next.time+1000),next.time+1000),false);
  assert.equal(st.rounds[next.id],undefined);
  assert.equal(T.ingest(st,T.parse(s,payload(s,92503,92502),s.target),s.target),true);
  assert.equal(st.stats['Polymarket|5'].prediction.incorrect,1);assert.equal(st.stats['Polymarket|5'].lock.incorrect,1);
  assert.equal(T.ingest(st,T.parse(s,payload(s,92503,92502),s.target),s.target),false);
});
test('provider revisions invalidate old calls rather than silently changing their target',()=>{
  const st=T.init(),s=poly();T.ingest(st,T.parse(s,payload(s),base),base);
  st.rounds[s.id].prediction={direction:1,result:'PENDING'};T.ingest(st,T.parse(s,payload(s,92505),base+2000),base+2000);
  assert.equal(st.stats['Polymarket|5'].prediction.invalidated,1);assert.equal(st.history[0].entry,92503);assert.equal(st.rounds[s.id].entry,92505);assert.equal(st.rounds[s.id].prediction,null);
});
test('no backdated contract forecast or lock if target arrives after expiry',()=>{
  const st=T.init(),s=poly();assert.equal(T.ingest(st,T.parse(s,payload(s,92503,92500),s.target),s.target),false);assert.equal(st.rounds[s.id],undefined);
});
test('user-entered round target is clearly unverified, cannot override provider, and only scores after matching verification',()=>{
  const state=T.init(),s=poly();assert.equal(T.manualTarget(state,s,92503,base+1000),true);
  let r=state.rounds[s.id];assert.equal(r.manual,true);r.prediction={direction:1,result:'PENDING'};
  assert.equal(T.manualTarget(state,poly(5,base+5*M),92503,base+1000),false);
  assert.equal(T.ingest(state,T.parse(s,payload(s,92503),base+2000),base+2000),true);
  assert.equal(r.manual,false);assert.equal(T.manualTarget(state,s,93000,base+3000),false);
  assert.equal(T.ingest(state,T.parse(s,payload(s,92503,92504),s.target),s.target),true);
  assert.equal(state.stats['Polymarket|5'].prediction.correct,1);
  const later=poly(5,base+5*M);T.manualTarget(state,later,92503,later.time);state.rounds[later.id].lock={direction:1,result:'PENDING'};
  T.ingest(state,T.parse(later,payload(later,92504),later.time+1000),later.time+1000);
  assert.equal(state.stats['Polymarket|5'].lock.invalidated,1);
});
