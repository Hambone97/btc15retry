const {test}=require('node:test'),assert=require('node:assert/strict'),T=require('../market-targets');
const base=Date.UTC(2026,11,24,20,30),M=60000;
const poly=(h=5,start=base)=>T.spec('Polymarket',h,start);
const payload=(s,entry=92503,exit=null)=>({slug:s.slug,endDate:new Date(s.target).toISOString(),eventMetadata:{priceToBeat:entry,finalPrice:exit}});
test('active market discovery uses only Polymarket; 5m remains internal context',()=>{
  const specs=T.active(base+1000);assert.equal(specs.length,2);assert.deepEqual(specs.map(s=>[s.market,s.h]),[['Polymarket',5],['Polymarket',15]]);
  assert.equal(T.spec('Kalshi',5,base),null);assert.equal(T.spec('Kalshi',15,base),null);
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
test('legacy Kalshi parser validates exact series, closing time and official result without activating a market',()=>{
  const s={market:'Kalshi',h:15,time:base,target:base+15*M,id:'legacy'},market={ticker:'KXBTC15M-TEST',close_time:new Date(s.target).toISOString(),floor_strike:92508,yes_bid_dollars:'0.53',status:'active'};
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
test('manual target cannot override provider; only a fresh post-verification call is scored',()=>{
  const state=T.init(),s=poly();assert.equal(T.manualTarget(state,s,92503,base+1000),true);
  let r=state.rounds[s.id];assert.equal(r.manual,true);r.prediction={direction:1,result:'PENDING'};
  assert.equal(T.manualTarget(state,poly(5,base+5*M),92503,base+1000),false);
  assert.equal(T.ingest(state,T.parse(s,payload(s,92503),base+2000),base+2000),true);
  r=state.rounds[s.id];assert.equal(r.manual,false);assert.equal(r.prediction,null);assert.equal(state.history[0].prediction.result,'INVALIDATED');assert.equal(T.manualTarget(state,s,93000,base+3000),false);
  assert(T.updatePrediction(r,{direction:1,agreement:60},{now:base+3000,eventTime:base+3000,receivedAt:base+3000,venue:'Coinbase',price:92504}));
  assert.equal(T.ingest(state,T.parse(s,payload(s,92503,92504),s.target),s.target),true);
  assert.equal(state.stats['Polymarket|5'].prediction.correct,1);assert.equal(state.verifiedStats['Polymarket|5'].prediction.correct,1);
  const later=poly(5,base+5*M);T.manualTarget(state,later,92503,later.time);state.rounds[later.id].lock={direction:1,result:'PENDING'};
  T.ingest(state,T.parse(later,payload(later,92504),later.time+1000),later.time+1000);
  assert.equal(state.stats['Polymarket|5'].lock.invalidated,1);
});
test('page opening arrives independently from a delayed Gamma request',async()=>{
  const s=poly(),now=base+1000;let release;const slow=new Promise(r=>release=r),seen=[];
  const request=T.fetchTarget(s,u=>u.includes('gamma-api')?slow:Promise.resolve({openPrice:92503,timestamp:now,completed:false,incomplete:true}),now,r=>seen.push(r));
  await new Promise(setImmediate);assert.equal(seen[0].entry,92503);assert.equal(seen[0].source,'Polymarket page');
  release({slug:s.slug,eventMetadata:{}});const result=await request;assert.equal(result.entry,92503);
});
test('page endpoint requires the exact window, and close must be completed',()=>{
  const s=poly(),raw={openPrice:92503,closePrice:92505,timestamp:base+1000,completed:false,incomplete:true};
  assert.equal(T.parseWebPrice(s,raw,base+1000).entry,92503);
  assert.equal(T.parseWebPrice(s,raw,s.target).actual,null);
  assert.equal(T.parseWebPrice(s,{...raw,completed:true,incomplete:false},s.target).actual,1);
  assert.equal(T.parseWebPrice(s,{...raw,timestamp:base-1000},base+1000),null);
  assert.equal(T.parseWebPrice(s,{...raw,eventStartTime:new Date(base-M).toISOString()},base+1000),null);
  assert.equal(new URL(T.webPriceUrl(poly(15))).searchParams.get('variant'),'fifteen');
});
test('canonical Gamma target wins even if page response arrives later',()=>{
  const s=poly(),state=T.init(),now=base+1000;
  T.ingest(state,T.parse(s,payload(s,92503),now),now);
  T.ingest(state,T.parseWebPrice(s,{openPrice:92500,timestamp:now},now),now);
  assert.equal(state.rounds[s.id].entry,92503);
});
test('Polymarket quotes and token IDs are independent of a missing target and match labels',()=>{
  const s=poly(),event={slug:s.slug,endDate:new Date(s.target).toISOString(),markets:[{slug:s.slug,active:true,outcomes:'["Down","Up"]',outcomePrices:'["0.68","0.32"]',clobTokenIds:'["222","111"]'}]};
  const r=T.parse(s,event,base+1000);assert.equal(r.entry,null);assert.equal(r.quote.up,.32);assert.equal(r.quote.down,.68);assert.equal(r.quote.tokens.up,'111');
  assert.equal(T.parse(s,event,s.target).quote,null);
  const st=T.init();assert.equal(T.ingest(st,r,base+1000),false);
});
test('legacy Kalshi helper constructs exact Eastern close-time ticker without activating a market',()=>{
  const time=Date.UTC(2026,11,25,4,45),s={market:'Kalshi',h:15,time,target:time+15*M,id:'legacy'};assert.equal(T.kalshiTicker(s),'KXBTC15M-26DEC250000-00');
  const m={ticker:T.kalshiTicker(s),close_time:new Date(s.target).toISOString(),status:'active',floor_strike:null,yes_bid_dollars:'.4',yes_ask_dollars:'.42',no_bid_dollars:'.58',no_ask_dollars:'.6'};
  const r=T.parse(s,{market:m},s.time+1000);assert.equal(r.entry,null);assert.ok(Math.abs(r.quote.up-.41)<1e-8);assert.equal(r.quote.downAsk,.6);
});
test('CLOB snapshots validate exact outcome asset and freshness, socket changes keep timestamp',()=>{
  const now=base+1000,raw={asset_id:'111',timestamp:String(now),bids:[{price:'.35',size:'2'},{price:'.4',size:'3'}],asks:[{price:'.5',size:'1'},{price:'.42',size:'3'}]};
  const q=T.parseBook(raw,'111',now);assert.equal(q.bid,.4);assert.equal(q.ask,.42);
  assert.equal(T.parseBook(raw,'222',now),null);assert.equal(T.parseBook(raw,'111',now+31000),null);
  const stream=T.parseSocketQuotes({event_type:'price_change',timestamp:String(now),price_changes:[{asset_id:'111',best_bid:'.51',best_ask:'.53'},{asset_id:'222',best_bid:'.49',best_ask:'.48'}]},now);
  assert.equal(stream.length,1);assert.equal(stream[0].mid,.52);
});
test('public page and Gamma list fallback independently recover exact target',async()=>{
  const s=poly(),now=base+1000,got=[];
  const result=await T.fetchTarget(s,async u=>{got.push(u);if(u===T.url(s))throw Error('endpoint down');if(u===T.gammaQuery(s))return [payload(s)];return {};},now);
  assert.equal(result.entry,92503);assert.ok(got.includes(T.gammaQuery(s)));
});
test('provisional same-boundary provider close is never an official record or scored',()=>{
  const s=poly(),old=poly(5,base-5*M),source='https://data.chain.link/streams/btc-usd-twap-60s-streams';
  const current={...payload(s,null),resolutionSource:source},previous={...payload(old,92510,92503),resolutionSource:source};
  const p=T.boundaryFallback(s,current,previous,base+1000);assert.equal(p.provisionalEntry,92503);assert.equal(p.entry,null);assert.equal(T.ingest(T.init(),p,base+1000),false);
  assert.equal(T.boundaryFallback(s,current,{...previous,resolutionSource:'https://data.chain.link/streams/btc-usd'},base+1000),null);
  assert.equal(T.boundaryFallback(s,current,{...previous,endDate:new Date(base-M).toISOString()},base+1000),null);
});
