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
