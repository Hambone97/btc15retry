'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Model=require('../model'),Markets=require('../market-targets'),Learn=require('../continuous-learning'),Patterns=require('../pattern-learning'),Quality=require('./forecast-quality');
const M=60000,start=1800000000000;
function harness(){
 let now=start+120000,mono=100;const elements=new Map(),frames=[],timers=[];
 class Clock extends Date{static now(){return now;}}
 const context={console,Map,Set,Date:Clock,performance:{now:()=>mono},Intl,AbortController,fetch:async()=>{throw Error('unexpected network')},document:{hidden:false,getElementById(id){if(!elements.has(id))elements.set(id,{textContent:'',value:id==='range'?'60':'',innerHTML:'',className:'',hidden:false});return elements.get(id);}},window:{BTCQuality:Quality,BTCPatternLearning:Patterns,addEventListener(){},requestAnimationFrame(fn){frames.push(fn);return frames.length;}},BTCModel:Model,BTCMarketTargets:Markets,BTCContinuousLearning:Learn,localStorage:{getItem:()=>null,setItem(){}},setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},clearTimeout(){},setInterval(){},clearInterval(){}};
 vm.createContext(context);
 vm.runInContext(fs.readFileSync(require.resolve('./app'),'utf8').split("$('marketSelect').onchange")[0],context);
 context.rows=Array.from({length:60},(_,i)=>({time:now-(59-i)*M,open:50000+i,close:50000+i,high:50002+i,low:49998+i,volume:10+i}));
 const run=code=>vm.runInContext(code,context);
 run('candles=rows; confirmed=new Map(rows.slice(0,-1).map(c=>[c.time,c]));for(const s of activeMarkets(Date.now()))Markets.ingest(marketState,{...s,marketId:s.slug,entry:50000,sourceRank:2},Date.now()-1000)');
 return {context,frames,timers,elements,run,advance(ms){now+=ms;mono+=ms;},frame(){assert(frames.length);frames.shift()(mono);}};
}
test('5m predicts on every tick and paints the latest forecast on one paced animation-frame queue',()=>{
 const h=harness();
 h.run('trade(50070,Date.now(),"Coinbase","t1")');h.advance(1);
 h.run('trade(50071,Date.now(),"Coinbase","t2")');h.advance(1);
 h.run('trade(50072,Date.now(),"Coinbase","t3")');
 assert.equal(h.run('tickSeq'),3);assert.equal(h.run('Object.keys(marketForecasts).length'),1);
 assert.equal(h.frames.length,1);assert(!h.elements.get('price'));
 h.advance(14);h.frame();
 assert.match(h.elements.get('price').textContent,/50,072/);
 assert.equal(h.run('displayDelaySamples.length'),1);assert.equal(h.run('displayDelaySamples[0]'),14);assert.equal(h.frames.length,0);
 h.advance(1);h.run('trade(50073,Date.now(),"Coinbase","t4")');
 h.advance(15);h.frame(); // too early for next 33ms presentation
 assert.equal(h.frames.length,1);assert.match(h.elements.get('price').textContent,/50,072/);
 h.advance(17);h.frame();assert.match(h.elements.get('price').textContent,/50,073/);
 assert.equal(h.frames.length,0);assert.equal(h.run('tickSeq'),4);assert.equal(h.run('processingSamples.length'),4);
});
test('quote-only updates use at most a single 16ms coalescing timer without a synthetic BTC tick',()=>{
 const h=harness();h.run('trade(50070,Date.now(),"Coinbase","t1")');h.frame();
 h.advance(1);h.run('markQuoteDirty(); markQuoteDirty();markQuoteDirty()');
 const timers=h.timers.filter(t=>t.ms===16);assert.equal(timers.length,1);assert.equal(h.frames.length,1);
 h.advance(16);timers[0].fn();
 assert.equal(h.run('quoteDirty'),false);assert.equal(h.run('tickSeq'),1);assert.equal(h.run('processingSamples.length'),2);
 h.advance(16);h.frame();assert.equal(h.run('processingSamples.length'),2);assert.equal(h.frames.length,0);
});
test('hidden dashboard avoids animation callbacks but continues accepting ticks and can recover when visible',()=>{
 const h=harness();h.context.document.hidden=true;
 h.run('trade(50070,Date.now(),"Coinbase","t1")');assert.equal(h.frames.length,0);assert.equal(h.run('tickSeq'),1);
 h.context.document.hidden=false;h.advance(5);h.run('trade(50071,Date.now(),"Coinbase","t2")');h.frame();
 assert.match(h.elements.get('price').textContent,/50,071/);
});

test('a weak verified model reading commits at 1:35, stays fixed, and does not pretend to meet the 71% threshold',()=>{
 const h=harness(),r='marketState.rounds[activeMarkets(Date.now())[0].id]';
 // No directional reading yet, then deadline falls within the same round.
 h.advance(84999);
 h.run('eventTime=receivedAt=Date.now();price=50000;tickSeq++;');
 const invoke='makeDeadlineCall(activeMarkets(Date.now())[0],'+r+',{h:5,score:-.08,direction:0,agreement:8},{now:Date.now(),eventTime,receivedAt,venue,price,seq:tickSeq},null)';
 assert.equal(h.run(invoke),false);
 assert.equal(h.run(r+'.prediction'),null);
 h.advance(1);
 assert.equal(h.run(invoke),true);
 assert.equal(h.run(r+'.prediction.direction'),-1);
 assert.equal(h.run(r+'.prediction.deadlinePolicy'),'deadline-low-confidence');
 assert.equal(h.run(r+'.target-'+r+'.prediction.at'),95000);
 assert(h.run(r+'.prediction.estimatedProbability')<.71);
 assert.equal(h.run(r+'.lock'),null);
 const call=h.run('JSON.stringify(deadlineCalls)');
 h.advance(1000);h.run('eventTime=receivedAt=Date.now();price=52000;tickSeq++');
 h.run(invoke.replace('score:-.08,direction:0,agreement:8','score:.99,direction:1,agreement:99'));
 assert.equal(h.run('JSON.stringify(deadlineCalls)'),call);
 assert.match(h.run('deadlineReading(activeMarkets(Date.now())[0],'+r+',Date.now()).detail'),/1:35 left.*lower-confidence/);
});
test('when the official target or candle history is missing, only a fresh current-market quote can create a provisional deadline call',()=>{
 const h=harness();h.advance(85000);
 h.run('marketState.rounds={};const slot=activeMarkets(Date.now())[0];marketQuotes.set(slot.id,{up:.61,down:.39,at:Date.now(),kind:"book"});recalc();');
 assert.equal(h.run('deadlineCalls[slot.id].direction'),1);
 assert.equal(h.run('deadlineCalls[slot.id].kind'),'provisional');
 assert.equal(h.run('deadlineCalls[slot.id].target-deadlineCalls[slot.id].at'),95000);
 assert.equal(h.run('Object.keys(marketState.rounds).length'),0);
 assert.match(h.run('deadlineReading(slot,null,Date.now()).detail'),/unverified, not scored/);
 // Later publication in the same round must not swap in a different "early" call.
 h.run('Markets.ingest(marketState,{...slot,marketId:slot.slug,entry:50001,sourceRank:2},Date.now());eventTime=receivedAt=Date.now();price=50000;tickSeq++;makeDeadlineCall(slot,marketState.rounds[slot.id],{h:5,score:-.9,direction:-1,agreement:90},{now:Date.now(),eventTime,receivedAt,venue,price,seq:tickSeq},null);');
 assert.equal(h.run('marketState.rounds[slot.id].prediction'),null);
 assert.equal(h.run('deadlineCalls[slot.id].direction'),1);
 // Every subsequent market starts with its own independent call.
 h.advance(95000);assert.equal(h.run('deadlineCalls[activeMarkets(Date.now())[0].id]'),undefined);
});
test('absent, stale and tied quotes do not manufacture a call; exact 1:30 and later are rejected',()=>{
 const h=harness();h.advance(85000);
 h.run('marketState.rounds={};const slot=activeMarkets(Date.now())[0];marketQuotes.set(slot.id,{up:.8,down:.2,at:Date.now()-5001,kind:"book"});recalc();');
 assert.equal(h.run('deadlineCalls[slot.id]'),undefined);
 h.run('marketQuotes.set(slot.id,{up:.5,down:.5,at:Date.now(),kind:"book"});recalc()');
 assert.equal(h.run('deadlineCalls[slot.id]'),undefined);
 h.advance(5000);h.run('marketQuotes.set(slot.id,{up:.8,down:.2,at:Date.now(),kind:"book"});recalc()');
 assert.equal(h.run('deadlineCalls[slot.id]'),undefined);
 assert.equal(h.run('deadlineReading(slot,null,Date.now()).title'),'DEADLINE MISSED');
 h.advance(1000);h.run('recalc()');assert.equal(h.run('deadlineCalls[slot.id]'),undefined);
});
test('deadline is evaluated even without a new trade or quote tick by the idle render',()=>{
 const h=harness();h.advance(84990);
 h.run('marketState.rounds={};const slot=activeMarkets(Date.now())[0];marketQuotes.set(slot.id,{up:.39,down:.61,at:Date.now(),kind:"book"});');
 assert.equal(h.run('deadlineDue(Date.now())'),false);
 h.advance(10);assert.equal(h.run('deadlineDue(Date.now())'),true);
 h.run('renderFast()');assert.equal(h.run('deadlineCalls[slot.id].direction'),-1);
 assert.equal(h.run('deadlineDue(Date.now())'),false);
});
test('a pending quote timer is harmless after a new trade clears the dirty flag',()=>{
 const h=harness();h.run('markQuoteDirty()');const timer=h.timers.find(t=>t.ms===16);
 h.run('trade(50070,Date.now(),"Coinbase","tick")');const n=h.run('processingSamples.length');
 h.advance(16);assert.doesNotThrow(()=>timer.fn());assert.equal(h.run('processingSamples.length'),n);
});

test('free-mode rolling trade estimator uses exactly the prior 60 seconds and retains no tick history',()=>{
 const h=harness();
 const r=h.run(`(()=>{const t=makeOpeningTracker();let result;
  for(let i=-60;i<=0;i++)result=t.push(i< -30?50000:i<0?50100:99999,${start}+i*1000,'Coinbase',${start}+i*1000)||result;
  return result;})()`);
 assert.equal(r.time,start);assert.equal(r.entry,50050);assert.equal(r.kind,'tick-twap');
 // Missing more than 5s, different venue, or stale timestamps cannot fill gaps.
 assert.equal(h.run(`(()=>{const t=makeOpeningTracker();let r=null;for(let i=-60;i<=0;i++){if(i>=-30&&i<=-20)continue;r=t.push(50000,${start}+i*1000,'Coinbase',${start}+i*1000)||r;}return r;})()`),null);
 assert.equal(h.run(`(()=>{const t=makeOpeningTracker();let r=null;for(let i=-60;i<=0;i++)r=t.push(50000,${start}+i*1000,i< -10?'Coinbase':'Kraken',${start}+i*1000)||r;return r;})()`),null);
 assert.equal(h.run(`(()=>{const t=makeOpeningTracker();let r=null;for(let i=-60;i<=0;i++)r=t.push(50000,${start}+i*1000,'Coinbase',${start}+i*1000+6000)||r;return r;})()`),null);
});
test('free opening reference from exact closed candle is provisional, fixed, and never trains verified model',()=>{
 const h=harness();h.run('marketState.rounds={};const slot=activeMarkets(Date.now())[0];');
 const ref=h.run('openingReference(slot)');
 assert.equal(ref.kind,'candle-ohlc');assert.equal(ref.time,start);
 assert.match(ref.source,/coarse estimate/);
 h.run('confirmed.get(slot.time-60000).open=88888');
 assert.equal(h.run('openingReference(slot).entry'),ref.entry);
 h.run('trade(50070,Date.now(),"Coinbase","proxy1")');
 assert.equal(h.run('Object.keys(marketForecasts).length'),1);
 assert.equal(h.run('Object.keys(marketState.rounds).length'),0);
 assert.equal(h.run('marketCallout(slot,null,marketForecasts[slot.id],Date.now()).lockTitle'),'UNLOCKED');
 assert.match(h.run('marketCallout(slot,null,marketForecasts[slot.id],Date.now()).agreement'),/provisional/);
 assert.equal(h.run("Learn.report(learning,'Polymarket|5').rounds"),0);
 h.advance(85000);h.run('marketQuotes.set(slot.id,{up:.65,down:.35,at:Date.now(),kind:"book"});recalc()');
 assert.equal(h.run('deadlineCalls[slot.id].kind'),'provisional');
 assert.equal(h.run('deadlineCalls[slot.id].target-deadlineCalls[slot.id].at'),95000);
 assert.equal(h.run('Object.keys(marketState.rounds).length'),0);
 h.advance(95000);assert.equal(h.run('openingReference(activeMarkets(Date.now())[0])'),null);
});
test('a fresh public quote supplies a labeled direction even while spot history is missing',()=>{
 const h=harness();h.run('marketState.rounds={};const slot=activeMarkets(Date.now())[0];marketQuotes.set(slot.id,{up:.68,down:.32,at:Date.now(),kind:"book"});');
 assert.equal(h.run('marketReading(slot,null,null,Date.now()).quoteLean'),1);
 assert.match(h.run('marketCallout(slot,null,null,Date.now()).reading'),/quote leans UP/);
 h.advance(5001);assert.equal(h.run('marketReading(slot,null,null,Date.now()).quoteLean'),0);
});
test('free mode never requests the refused web price endpoint and public metadata is still ingested',async()=>{
 const h=harness();let calls=[];
 h.context.fetch=async uri=>{calls.push(uri);return {ok:true,json:async()=>({slug:'btc-updown-5m-'+start/1000,endDate:new Date(start+300000).toISOString(),eventMetadata:{priceToBeat:50123}})}};
 const out=await h.run('fetchFiveMinuteTarget(activeMarkets(Date.now())[0],Date.now(),()=>{})');
 assert.equal(out.entry,50123);assert.equal(calls.length,1);assert(!calls.some(x=>x.includes('/api/crypto/crypto-price')));
});
