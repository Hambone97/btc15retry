const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const minute=60000,base=Date.UTC(2026,11,24,20,30);
test('five-minute dashboard uses its own targets, learning, chart and storage through rollover',async()=>{
  let now=base+1000;const store=new Map([['btcOfficialTargets_v1','KEEP ORIGINAL'],['btcAdaptivePredictor_learning_v7','KEEP ORIGINAL'],['btcContinuousLearning_v1','KEEP ORIGINAL'],['btc_shadow_v2','KEEP ORIGINAL']]),reads=[],writes=[],requests=[],ids=new Map(),strokes=[];
  const ctx=new Proxy({stroke(){strokes.push(this.strokeStyle);}},{
    get:(o,k)=>k in o?o[k]:()=>{}
  });
  for(const m of read('5m/index.html').matchAll(/id="([^"]+)"/g))ids.set(m[1],{value:'',innerHTML:'',textContent:'',getBoundingClientRect:()=>({width:365,height:280}),getContext:()=>ctx});
  ids.get('range').value='60';
  const doc={getElementById:id=>ids.get(id),addEventListener(){}};
  class Clock extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
  const ws=class{constructor(){this.readyState=0;}close(){}};
  let holdNewPoly=false,webFallback=false,failHistory=false,quoteUp=.5;
  const fetch=async url=>{
    requests.push(url);
    if(url.includes('gamma-api.polymarket.com')){
      const slug=new URL(url).searchParams.get('slug')||url.split('/').at(-1),parts=slug.match(/btc-updown-(5|15)m-(\d+)/),h=Number(parts[1]),start=Number(parts[2])*1000,end=start+h*minute;
      const entry=92503+(start-base)/minute*20+(h===15?2:0);
      return {ok:true,json:async()=>({slug,endDate:new Date(end).toISOString(),markets:[{slug,active:true,outcomes:'["Up","Down"]',outcomePrices:JSON.stringify([quoteUp,1-quoteUp]),clobTokenIds:JSON.stringify([String(start+h),String(start+h+100)])}],eventMetadata:holdNewPoly&&start>base?{}:{priceToBeat:entry,...(now>=end?{finalPrice:92490}:{})}})};
    }
    if(url.includes('polymarket.com/api/crypto/crypto-price')){
      const query=new URL(url).searchParams,start=Date.parse(query.get('eventStartTime')),h=query.get('variant')==='fiveminute'?5:15;
      return {ok:true,json:async()=>webFallback?{openPrice:92503+(start-base)/minute*20+(h===15?2:0),timestamp:now,completed:false,incomplete:true}:{}};
    }
    if(url.includes('clob.polymarket.com/book')){
      const asset=new URL(url).searchParams.get('token_id');return {ok:true,json:async()=>({asset_id:asset,timestamp:String(now),bids:[{price:'.49',size:'1'}],asks:[{price:'.51',size:'1'}]})};
    }
    if(url.includes('external-api.kalshi.com')){
      const end=(Number(url.match(/min_close_ts=(\d+)/)[1])+1)*1000;
      return {ok:true,json:async()=>({markets:[{ticker:'KXBTC15M-TEST-'+end,close_time:new Date(end).toISOString(),floor_strike:92508,status:'active',yes_bid_dollars:'.49',yes_ask_dollars:'.51',no_bid_dollars:'.49',no_ask_dollars:'.51'}]})};
    }
    if(failHistory&&url.includes('/candles'))throw Error('history offline');
    const rows=Array.from({length:100},(_,i)=>{
      const t=Math.floor(now/minute)*minute-(100-i)*minute,close=92500+(t-(base-minute))/minute*20;
      return [t/1000,close-15,close+10,close-12,close,1];
    });
    return {ok:true,json:async()=>url.includes('/candles')?rows:{price:String(92500+(now-base)/minute*20),time:new Date(now).toISOString(),trade_id:Math.floor(now/1000)}};
  };
  function load(){
    const sandbox=vm.createContext({Date:Clock,document:doc,addEventListener(){},URL,location:{hostname:'test.github.io',protocol:'https:'},devicePixelRatio:1,WebSocket:ws,fetch,AbortController,performance,console,setInterval(){},setTimeout(){},clearTimeout(){},localStorage:{getItem:k=>{reads.push(k);return store.get(k)||null},setItem:(k,v)=>{writes.push(k);store.set(k,v)}}});
    sandbox.window=sandbox;vm.runInContext(read('model.js'),sandbox);vm.runInContext(read('market-targets.js'),sandbox);vm.runInContext(read('continuous-learning.js'),sandbox);vm.runInContext(read('pattern-learning.js'),sandbox);vm.runInContext(read('5m/forecast-quality.js'),sandbox);vm.runInContext(read('5m/shadow-research.js'),sandbox);vm.runInContext(read('5m/app.js'),sandbox);
    return sandbox;
  }
  const run=(s,code)=>vm.runInContext(code,s);
  let s=load();await new Promise(setImmediate);run(s,'render();draw()');
  assert.equal(run(s,'state.pending.length'),2);
  assert.equal(run(s,'learning.captured'),3);
  run(s,'render();render()');assert.equal(run(s,'learning.captured'),3);
  assert.equal(run(s,'activeMarkets(Date.now()).length'),1);
  assert.equal(run(s,'Object.keys(marketState.rounds).length'),1);
  const card=ids.get('marketForecast').innerHTML;
  assert.ok(card.includes('Polymarket 5m prediction'));assert.ok(card.includes('$92,503.00'));
  assert.ok(!card.includes('Polymarket 15m prediction'));assert.ok(!card.includes('Kalshi'));
  assert.ok(strokes.includes('#53c9ff'));assert.ok(!strokes.includes('#c694ff'));assert.ok(!strokes.includes('#f2a05b'));
  assert.ok(ids.get('chartStatus').textContent.includes('candles'));
  assert.ok(card.includes('UP mid'));
  failHistory=true;await run(s,'refresh(true)');failHistory=false;run(s,'render()');
  assert.match(ids.get('connection').textContent,/History repair retrying/);
  assert.ok(ids.get('price').textContent.includes('$92,500'));
  ids.get('marketSelect').value='Polymarket|5';run(s,'syncManualTarget()');
  ids.get('manualPrice').value='92506';ids.get('manualApply').onclick();
  assert.equal(run(s,"chartCorrections[activeMarkets(Date.now())[0].id]"),92506);
  assert.equal(run(s,"marketState.rounds[activeMarkets(Date.now())[0].id].entry"),92503);
  ids.get('manualClear').onclick();assert.equal(run(s,"chartCorrections[activeMarkets(Date.now())[0].id]"),undefined);
  // Rapid distinct trades reach both numerical models; the visible 5m card
  // and internal 15m horizon share the same fresh observation.
  const beforeEMA=run(s,'forecasts[5].features.e9');
  now+=10;run(s,"trade(92520,Date.now(),'Coinbase',70001)");
  assert.notEqual(run(s,'forecasts[5].features.e9'),beforeEMA);
  const firstEMA=run(s,'forecasts[5].features.e9'),firstMarket=run(s,'marketForecasts[activeMarkets(Date.now())[0].id].score');
  now+=10;run(s,"trade(92540,Date.now(),'Coinbase',70002)");
  assert.notEqual(run(s,'forecasts[5].features.e9'),firstEMA);
  assert.notEqual(run(s,'marketForecasts[activeMarkets(Date.now())[0].id].score'),firstMarket);
  assert.equal(run(s,'tracker[5].seq'),run(s,'tickSeq'));assert.equal(run(s,'tracker[15].seq'),run(s,'tickSeq'));
  const countBeforePaint=run(s,'learning.captured'),tickBeforePaint=run(s,'tickSeq');
  ids.set('liveMarketSpotPolymarket5',{textContent:'',className:''});run(s,'renderFast();renderFast()');
  assert.equal(ids.get('price').textContent,'$92,540.00');
  assert.equal(ids.get('liveMarketSpotPolymarket5').textContent,'$92,540.00');
  assert.equal(run(s,'learning.captured'),countBeforePaint);assert.equal(run(s,'tickSeq'),tickBeforePaint);
  const oldId=run(s,'activeMarkets(Date.now())[0].id');
  assert.ok(run(s,'qualityState.pending['+JSON.stringify(oldId)+']'));
  const savedDeadline=run(s,'JSON.stringify(deadlineCalls['+JSON.stringify(oldId)+'])');
  assert.ok(savedDeadline);
  assert.equal(run(s,'deadlineCalls['+JSON.stringify(oldId)+'].kind'),'verified');
  now=base+5*minute+1000;holdNewPoly=true;await run(s,'refresh(true)');await run(s,'refreshMarketTargets(true)');run(s,'render();draw()');
  assert.equal(run(s,'marketState.rounds[activeMarkets(Date.now())[0].id]'),undefined);
  assert.ok(run(s,'quoteFor(activeMarkets(Date.now())[0])')?.up!==null);
  assert(run(s,'marketState.history.some(r=>r.id==='+JSON.stringify(oldId)+')'));
  assert.equal(run(s,"Learn.report(learning,'Spot|5').rounds"),1);
  assert.equal(run(s,"Learn.report(learning,'Polymarket|5').rounds"),1);
  assert.equal(run(s,"Learn.report(learning,'Polymarket|15').rounds"),0);
  const oldRecord=run(s,'marketState.history.find(r=>r.id==='+JSON.stringify(oldId)+')');
  assert.equal(oldRecord.h,5);assert.equal(oldRecord.actual,-1);
  assert.equal(run(s,"marketState.verifiedStats['Polymarket|5'].prediction.correct+marketState.verifiedStats['Polymarket|5'].prediction.incorrect"),1);
  assert.equal(run(s,'Model.MARKET_LOCK_PROBABILITY'),.71);
  assert.match(ids.get('marketForecast').innerHTML,/UNLOCKED|PAUSED/);
  assert.match(ids.get('marketForecast').innerHTML,/Waiting for a verified market target/);

  // The blocked website route is never called. Manual
  // references are local, never model-verified, and can be cleared.
  const newId=run(s,'activeMarkets(Date.now())[0].id');
  assert.match(ids.get('marketForecast').innerHTML,/PROVISIONAL · official target unavailable/);
  assert.ok(run(s,'openingReference(activeMarkets(Date.now())[0]).entry')>0);
  assert.equal(run(s,'openingReference(activeMarkets(Date.now())[0]).kind'),'candle-ohlc');
  assert.equal(run(s,'marketState.rounds[activeMarkets(Date.now())[0].id]'),undefined);
  ids.get('manualPrice').value='92601.23';ids.get('manualApply').onclick();
  assert.equal(run(s,'marketState.rounds['+JSON.stringify(newId)+'].entry'),92601.23);
  assert.equal(run(s,'marketState.rounds['+JSON.stringify(newId)+'].manual'),true);
  assert.equal(run(s,'marketState.rounds['+JSON.stringify(newId)+'].prediction'),null);
  assert.equal(run(s,'marketState.rounds['+JSON.stringify(newId)+'].lock'),null);
  assert.match(ids.get('marketForecast').innerHTML,/Manual reference · official target still unverified/);
  assert.equal(ids.get('manualClear').disabled,false);
  ids.get('manualClear').onclick();
  assert.equal(run(s,'marketState.rounds['+JSON.stringify(newId)+']'),undefined);
  assert.equal(ids.get('manualClear').disabled,true);
  webFallback=true;
  const websiteCalls=requests.filter(u=>u.includes('polymarket.com/api/crypto/crypto-price')).length;
  await run(s,'refreshMarketTargets(true)');
  assert.equal(requests.filter(u=>u.includes('polymarket.com/api/crypto/crypto-price')).length,websiteCalls);
  holdNewPoly=false;now+=15000;await run(s,'refresh(true)');await run(s,'refreshMarketTargets(true)');run(s,'render();draw()');
  assert.equal(run(s,'marketState.rounds[activeMarkets(Date.now())[0].id].entry'),92603);
  assert.equal(run(s,'marketState.rounds[activeMarkets(Date.now())[0].id].source'),'Gamma');
  assert.equal(websiteCalls,0);
  run(s,'flushQuality()'); // pagehide flushes the delayed quality write in the browser
  s=load();await new Promise(setImmediate);run(s,'render();draw()');
  assert.equal(run(s,'marketState.rounds[activeMarkets(Date.now())[0].id].entry'),92603);
  now+=2500;run(s,'render();flushQuality()');
  assert.equal(run(s,'qualityState.history.length'),1);
  assert.equal(run(s,"qualityState.history[0].h"),5);
  assert.equal(run(s,"marketState.history.length"),1);
  assert.equal(run(s,'JSON.stringify(deadlineCalls['+JSON.stringify(oldId)+'])'),savedDeadline);
  assert.ok(reads.every(k=>k.startsWith('btc5m:')),reads.join(', '));
  assert.ok(writes.every(k=>k.startsWith('btc5m:')),writes.join(', '));
  for(const k of ['btcOfficialTargets_v1','btcAdaptivePredictor_learning_v7','btcContinuousLearning_v1','btc_shadow_v2'])assert.equal(store.get(k),'KEEP ORIGINAL');
  assert.ok(requests.every(url=>!url.includes('btc-updown-15m-')&&!url.includes('variant=fifteen')));
  assert.equal(run(s,"Object.keys(marketForecasts).every(id=>id.startsWith('Polymarket|5|'))"),true);
  now+=31000;run(s,'renderFast();draw()');assert.equal(run(s,'quoteFor(activeMarkets(Date.now())[0])'),null);assert.ok(ids.get('chartStatus').textContent.includes('stale'));
});
