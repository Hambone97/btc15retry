'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Model=require('./model'),Markets=require('./market-targets'),Learn=require('./continuous-learning'),Patterns=require('./pattern-learning'),Quality=require('./forecast-quality');
const M=60000,start=1800000000000,entry=50000,now=start+120000;
const candle=(t,i)=>({time:t,close:entry+i,open:entry+i,high:entry+i+2,low:entry+i-2,volume:10+i});
const candles=Array.from({length:60},(_,i)=>candle(Math.floor(now/M)*M-(59-i)*M,i));
const slot=Markets.spec('Polymarket',15,start);
const data={...slot,marketId:slot.slug,entry,sourceRank:2,source:'Gamma'};
const obs=(at,seq=1)=>({now:at,eventTime:at,receivedAt:at,venue:'Coinbase',price:entry+20,seq});
const forecast={h:15,direction:1,score:.47,agreement:47,factors:{ema:1},features:{meanMove:1}};
test('live window tolerates a newer REST candle but never skips a missing minute',()=>{
 const newer=candle(candles.at(-1).time+M,61);
 assert.deepEqual(Model.liveWindow([...candles,newer],now).rows,candles);
 const missing=candles[20].time;
 const w=Model.liveWindow([...candles.filter((_,i)=>i!==20),newer],now);
 assert.equal(w.rows,null);assert.deepEqual(w.missing,[missing]);
 assert(Model.liveWindow([...candles.filter((_,i)=>i!==20),candles[20],newer],now).rows);
});
test('manual target cannot record or lock, matching verification permits a new real prediction',()=>{
 const state=Markets.init();
 Markets.manualTarget(state,slot,entry,start+1000);
 const old=state.rounds[slot.id];
 assert(!Markets.updatePrediction(old,forecast,obs(start+2000)));
 // Simulate an old v26 record that was issued while the target was manual.
 old.prediction={direction:-1,at:start+2000,result:'PENDING'};
 assert(Markets.ingest(state,data,start+3000));
 const r=state.rounds[slot.id];assert.equal(r.prediction,null);assert.equal(state.history[0].prediction.result,'INVALIDATED');
 assert(!Markets.updatePrediction(r,forecast,obs(start+2500)));
 assert(Markets.updatePrediction(r,forecast,obs(start+4000)));
 assert(Markets.ingest(state,{...data,actual:1,exit:entry+1},slot.target+100));
 assert.deepEqual(state.verifiedStats['Polymarket|15'].prediction,{correct:1,incorrect:0});
});
test('legacy pre-verification pending prediction is archived and becomes eligible again',()=>{
 const state=Markets.init();Markets.ingest(state,data,start+3000);
 const r=state.rounds[slot.id];r.prediction={direction:-1,at:start+2000,result:'PENDING'};
 const migrated=Markets.restore(state).rounds[slot.id];assert.equal(migrated.prediction,null);assert.equal(migrated.priorUnverifiedPrediction.result,'INVALIDATED');
 assert(Markets.updatePrediction(migrated,forecast,obs(start+4000)));
});
test('verified totals survive history pruning, restore, and exclude unverified/expired records',()=>{
 const state=Markets.init();
 for(let i=0;i<1200;i++){
  const h=i%4===0?15:5,s=Markets.spec('Polymarket',h,start+i*900000),d={...s,marketId:s.slug,entry,sourceRank:2};
  Markets.ingest(state,d,s.time+1000);Markets.updatePrediction(state.rounds[s.id],{...forecast,h},obs(s.time+2000));
  Markets.ingest(state,{...d,actual:1,exit:entry+1},s.target+1000);
 }
 assert.equal(state.history.filter(r=>r.h===15).length,250);assert.equal(state.verifiedStats['Polymarket|15'].prediction.correct,300);
 assert.equal(Markets.restore(JSON.parse(JSON.stringify(state))).verifiedStats['Polymarket|15'].prediction.correct,300);
 const legacy={...state};delete legacy.verifiedStats;const migrated=Markets.restore(legacy);assert.equal(migrated.verifiedStats['Polymarket|15'].prediction.correct,250);
 const last=migrated.history.find(r=>r.h===15);assert.equal(Markets.verifiedResult({...last,manual:true},last.prediction),null);
});
test('learning rejects stale and future book quotes and preserves fresh book features',()=>{
 const prepared=Learn.prepare(candles,entry+70),base=Model.predict(Model.init(),15,candles,entry+70),q={kind:'book',up:.8,upBid:.79,upAsk:.81,at:now},state=Learn.init();
 const evalQ=q=>Learn.evaluatePrepared(state,'Polymarket|15',base,prepared,{polymarket:q,now});
 const index=Learn.FEATURES.indexOf('polyPresent');
 assert.equal(evalQ(q).x[index],1);assert.equal(evalQ({...q,at:now-19000}).x[index],0);assert.equal(evalQ({...q,at:now+1}).x[index],0);
});
test('socket book preserves depth for validated deltas and never extends depth on top-only messages',()=>{
 const books=new Map(),allowed=new Set(['42']),send=(m,t)=>Markets.socketBookUpdates(books,{asset_id:'42',timestamp:t,...m},t,allowed)[0];
 const full=send({event_type:'book',bids:[{price:'.49',size:'100'}],asks:[{price:'.50',size:'44'}]},now);assert.equal(full.bidDepth,100);
 const top=send({event_type:'best_bid_ask',best_bid:'.49',best_ask:'.50'},now+1000);assert.equal(top.bidDepth,100);assert.equal(top.depthAt,now);
 const delta=send({event_type:'price_change',price_changes:[{asset_id:'42',price:'.49',size:'125',side:'BUY',best_bid:'.49',best_ask:'.50'}]},now+2000);assert.equal(delta.bidDepth,125);assert.equal(delta.depthAt,now+2000);
 const stale=send({event_type:'best_bid_ask',best_bid:'.49',best_ask:'.50'},now+6000);assert.equal(stale.bidDepth,undefined);
 const mismatch=send({event_type:'best_bid_ask',best_bid:'.48',best_ask:'.50'},now+7000);assert.equal(mismatch.bidDepth,undefined);assert(!books.has('42'));
});
test('71% market lock requires three distinct trades and two seconds of sustained evidence',()=>{
 const state=Markets.init();Markets.ingest(state,data,start+1000);
 const r=state.rounds[slot.id];Markets.updatePrediction(r,forecast,obs(start+2000));const tracker={},st={monitors:{['15|'+start]:r}};
 assert.equal(Model.MARKET_LOCK_PROBABILITY,.71);
 Model.observeRound(st,15,tracker,forecast,obs(start+2000,1),{officialMarket:true,directionalEstimate:.709});
 assert.equal(r.lock,null);
 Model.observeRound(st,15,tracker,forecast,obs(start+2100,2),{officialMarket:true,directionalEstimate:.71});
 assert.equal(r.lock,null);
 Model.observeRound(st,15,tracker,forecast,obs(start+3100,3),{officialMarket:true,directionalEstimate:.71});
 assert.equal(r.lock,null);
 assert(Model.observeRound(st,15,tracker,forecast,obs(start+4100,4),{officialMarket:true,directionalEstimate:.71}));
 assert.equal(r.lock.estimatedProbability,.71);assert.equal(r.lock.calibrated,false);
});
function appHarness(fetch){
 const elements=new Map(),getElementById=id=>{if(!elements.has(id))elements.set(id,{textContent:'',value:id==='range'?'60':'',innerHTML:'',className:'',hidden:false});return elements.get(id);};
 class MockDate extends Date{static now(){return now;}}
 const context={console,Map,Set,Date:MockDate,performance,Intl,AbortController,fetch,document:{getElementById},window:{BTCQuality:Quality,BTCPatternLearning:Patterns,addEventListener(){}},BTCModel:Model,BTCMarketTargets:Markets,BTCContinuousLearning:Learn,localStorage:{getItem:()=>null,setItem(){}},setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){}};
 vm.createContext(context);
 // Evaluate the actual engine and rendering functions, but do not start
 // browser sockets/timers or connect a real backend.
 const code=fs.readFileSync(require.resolve('./app'),'utf8').split("$('marketSelect').onchange")[0];
 vm.runInContext(code,context);
 context.rows=candles.map(x=>({...x}));
 return {context,run:expression=>vm.runInContext(expression,context),elements};
}
test('accepted tick calculates immediately, future REST candle does not suppress forecast',()=>{
 const {run}=appHarness(async()=>{throw Error('unexpected network')});
 run('candles=rows; candles.push({...rows.at(-1),time:rows.at(-1).time+60000}); trade(50070,Date.now(),"Coinbase","a")');
 assert.equal(run('Object.keys(baseForecasts).length'),2);assert(run('Number.isFinite(forecastProcessing)'));
});
test('missing history exposes exact gap and targeted REST repair restores predictions while live socket stays primary',async()=>{
 const requests=[],raw=candles.map(c=>[c.time/1000,c.low,c.high,c.open,c.close,c.volume]);
 const {run}=appHarness(async url=>{requests.push(url);return {ok:true,json:async()=>raw};});
 run('candles=rows.filter((_,i)=>i!==20); trade(50070,Date.now(),"Coinbase","a")');
 assert.equal(run('Object.keys(baseForecasts).length'),0);assert.match(run('historyIssue'),/1 missing minute/);
 await run('refresh(true)');
 assert.equal(requests.length,1);assert.match(requests[0],/candles\?granularity=60&start=/);assert.equal(run('Object.keys(baseForecasts).length'),2);assert.equal(run('historyIssue'),'');
});
test('live render keeps the same market-card DOM structure between ordinary price ticks',()=>{
 const {run,elements,context}=appHarness(async()=>{throw Error('unexpected network')});
 context.spec=slot;context.targetData=data;
 run('candles=rows; Markets.ingest(marketState,targetData,Date.now()-1000); trade(50070,Date.now(),"Coinbase","a");render()');
 const markup=elements.get('marketForecast').innerHTML;
 assert.match(markup,/liveUpQuotePolymarket15/);assert.match(markup,/liveCountdownPolymarket15/);
 run('trade(50071,Date.now(),"Coinbase","b");render()');
 assert.equal(elements.get('marketForecast').innerHTML,markup);
 assert.match(elements.get('price').textContent,/50,071/);
});
test('background recorder samples current round without serially waiting for pending settlements',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),research=require('./background-research');
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'btc-research-test-')),oldSlot=Markets.spec('Polymarket',15,start-900000),market=Markets.init();
 Markets.ingest(market,{...oldSlot,marketId:oldSlot.slug,entry,sourceRank:2},oldSlot.time+1000);
 fs.writeFileSync(path.join(temp,'btc-research-v1.json'),JSON.stringify({market,quality:Quality.init()}));
 const saveNow=Date.now;Date.now=()=>now;
 let release;const pending=new Promise(r=>{release=r});let sampled=false,service,timedOut=false;
 const gamma=s=>({slug:s.slug,endDate:new Date(s.target).toISOString(),eventMetadata:{priceToBeat:entry,...(s===oldSlot?{finalPrice:entry+1}:{})},markets:[]});
 try{
  let publish;const result=new Promise(resolve=>{publish=resolve});
  service=research({directory:temp,publish,benchmark:()=>null,fetchJson:async url=>{
   if(url.includes('/ticker')){sampled=true;release();return {time:new Date(now).toISOString(),price:String(entry+70)};}
   if(url.includes('/candles'))return candles.map(c=>[c.time/1000,c.low,c.high,c.open,c.close,c.volume]);
   if(url.includes(oldSlot.slug)||url.includes(encodeURIComponent(new Date(oldSlot.time).toISOString().replace('.000Z','Z')))){await pending;return url.includes('gamma')?gamma(oldSlot):{openPrice:entry,closePrice:entry+1,completed:true};}
   return url.includes('gamma')?gamma(slot):{openPrice:entry};
  }});
  const stopTimer=setTimeout(()=>{timedOut=true;release();},1000);
  const status=await result;clearTimeout(stopTimer);
  assert(sampled);assert(!timedOut,'pending settlement delayed current sampling');assert.equal(status.status,'Live research');
  const saved=JSON.parse(fs.readFileSync(path.join(temp,'btc-research-v1.json'),'utf8'));
  assert.equal(saved.quality.pending[slot.id].points.length,1);
 }finally{release();service?.stop();Date.now=saveNow;fs.rmSync(temp,{recursive:true,force:true});}
});
