const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const minute=60000,base=Date.UTC(2026,11,24,20,30);
test('dashboard renders both target guides and independent rounds using mocked exchange data',async()=>{
  let now=base+1000;const store=new Map(),ids=new Map(),strokes=[];
  const ctx=new Proxy({stroke(){strokes.push(this.strokeStyle);}},{
    get:(o,k)=>k in o?o[k]:()=>{}
  });
  for(const m of read('index.html').matchAll(/id="([^"]+)"/g))ids.set(m[1],{value:'',innerHTML:'',textContent:'',getBoundingClientRect:()=>({width:365,height:280}),getContext:()=>ctx});
  ids.get('range').value='60';
  const doc={getElementById:id=>ids.get(id),addEventListener(){}};
  class Clock extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
  const ws=class{constructor(){this.readyState=0;}close(){}};
  let holdNewPoly=false,webFallback=false,failHistory=false,quoteUp=.5;
  const fetch=async url=>{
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
    const sandbox=vm.createContext({Date:Clock,document:doc,window:{addEventListener(){}},URL,location:{hostname:'test.github.io',protocol:'https:'},devicePixelRatio:1,WebSocket:ws,fetch,AbortController,performance,console,setInterval(){},setTimeout(){},clearTimeout(){},localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)}});
    vm.runInContext(read('model.js'),sandbox);vm.runInContext(read('market-targets.js'),sandbox);vm.runInContext(read('continuous-learning.js'),sandbox);vm.runInContext(read('app.js'),sandbox);
    return sandbox;
  }
  const run=(s,code)=>vm.runInContext(code,s);
  let s=load();await new Promise(setImmediate);run(s,'render();draw()');
  assert.equal(run(s,'state.pending.length'),2);
  assert.equal(run(s,'learning.captured'),5);
  assert.ok(ids.get('continuousLearning').innerHTML.includes('Polymarket 5m'));
  run(s,'render();render()');assert.equal(run(s,'learning.captured'),5);
  assert.ok(ids.get('targetLegend').innerHTML.includes('$92,503.00'));
  assert.ok(ids.get('targetLegend').innerHTML.includes('$92,505.00'));
  assert.ok(ids.get('targetLegend').innerHTML.includes('$92,508.00'));
  assert.ok(!ids.get('targetLegend').innerHTML.includes('$92,500.00'));
  assert.ok(strokes.includes('#f2a05b'));
  assert.ok(strokes.includes('#53c9ff'));assert.ok(strokes.includes('#c694ff'));
  assert.ok(ids.get('chartStatus').textContent.includes('candles'));
  assert.ok(ids.get('marketForecast').innerHTML.includes('UP mid'));
  assert.ok(ids.get('feeds').innerHTML.includes('Polymarket 5m contract odds'));
  assert.equal((ids.get('marketForecast').innerHTML.match(/Live BTC spot/g)||[]).length,3);
  // An independent ticker remains visible even if history retrieval fails.
  failHistory=true;await run(s,'refresh(true)');failHistory=false;run(s,'render()');
  assert.ok(ids.get('connection').textContent.includes('History refresh failed'));
  assert.ok(ids.get('price').textContent.includes('$92,500'));
  ids.get('marketSelect').value='Polymarket|5';run(s,'syncManualTarget()');
  ids.get('manualPrice').value='92506';ids.get('manualApply').onclick();
  assert.ok(ids.get('targetLegend').innerHTML.includes('$92,506.00'));
  assert.equal(run(s,"marketState.rounds[Markets.active(Date.now())[0].id].entry"),92503);
  ids.get('manualClear').onclick();assert.ok(ids.get('targetLegend').innerHTML.includes('$92,503.00'));
  // Distinct trades only 10 ms apart must reach both models and all active
  // verified contract scopes immediately, without a full render or 200 ms wait.
  for(const id of ['liveSpotModel5','liveSpotModel15','liveSpotGap5','liveMarketSignalPolymarket5','liveMarketAgreementPolymarket5','liveMarketSpotPolymarket5','liveMarketGapPolymarket5'])ids.set(id,{textContent:'',className:''});
  const beforeEMA=run(s,'forecasts[5].features.e9');
  now+=10;run(s,"trade(92520,Date.now(),'Coinbase',70001)");
  assert.notEqual(run(s,'forecasts[5].features.e9'),beforeEMA);
  const firstEMA=run(s,'forecasts[5].features.e9'),firstMarket=run(s,'marketForecasts[Markets.active(Date.now())[0].id].score');
  now+=10;run(s,"trade(92540,Date.now(),'Coinbase',70002)");
  assert.notEqual(run(s,'forecasts[5].features.e9'),firstEMA);
  assert.notEqual(run(s,'marketForecasts[Markets.active(Date.now())[0].id].score'),firstMarket);
  assert.equal(run(s,'tracker[5].seq'),run(s,'tickSeq'));
  assert.equal(run(s,'tracker[15].seq'),run(s,'tickSeq'));
  assert.equal(run(s,"Markets.active(Date.now()).every(x=>marketTrackers[x.id][x.h].seq===tickSeq)"),true);
  assert.equal(run(s,'Object.values(state.monitors).some(m=>m.lock)'),false);
  assert.equal(run(s,'Object.values(marketState.rounds).some(m=>m.lock)'),false);
  const countBeforePaint=run(s,'learning.captured'),tickBeforePaint=run(s,'tickSeq');
  run(s,'renderFast();renderFast()');
  assert.equal(ids.get('price').textContent,'$92,540.00');
  assert.equal(ids.get('liveSpotModel5').textContent,run(s,"signal(forecasts[5].direction)+' · '+forecasts[5].agreement+'%'"));
  assert.equal(ids.get('liveMarketSpotPolymarket5').textContent,'$92,540.00');
  assert.equal(run(s,'learning.captured'),countBeforePaint);assert.equal(run(s,'tickSeq'),tickBeforePaint);
  // Drive actual app trade processing and model indicators, not prefilled UI.
  for(let i=2;i<=4;i++){now=base+i*1000;run(s,"trade(92600,Date.now(),'Coinbase',"+(100+i)+");render()");}
  assert.equal((ids.get('forecast').innerHTML.match(/HIGH AGREEMENT LOCK · UP/g)||[]).length,2);assert.equal((ids.get('marketForecast').innerHTML.match(/HIGH AGREEMENT LOCK · UP/g)||[]).length,3);
  for(let i=5;i<=7;i++){now=base+i*1000;run(s,"trade(91000,Date.now(),'Coinbase',"+(100+i)+");render()");}
  assert.equal((ids.get('forecast').innerHTML.match(/FLIP ALERT · UP → DOWN/g)||[]).length,2);assert.equal((ids.get('marketForecast').innerHTML.match(/FLIP ALERT · UP → DOWN/g)||[]).length,3);
  assert.equal((ids.get('forecast').innerHTML.match(/Live direction opposes the lock/g)||[]).length,2);
  assert.ok(ids.get('flipAnnouncement').textContent.includes('5 minute flip alert'));
  assert.ok(ids.get('flipAnnouncement').textContent.includes('15 minute flip alert'));
  assert.ok(ids.get('signalHistory').innerHTML.includes('UP → DOWN'));
  s=load();await new Promise(setImmediate);run(s,'render();draw()');
  assert.equal((ids.get('forecast').innerHTML.match(/HIGH AGREEMENT LOCK · UP/g)||[]).length,2);assert.equal((ids.get('marketForecast').innerHTML.match(/HIGH AGREEMENT LOCK · UP/g)||[]).length,3);
  assert.equal((ids.get('forecast').innerHTML.match(/FLIP ALERT · UP → DOWN/g)||[]).length,2);assert.equal((ids.get('marketForecast').innerHTML.match(/FLIP ALERT · UP → DOWN/g)||[]).length,3);
  now=base+5*minute+1000;holdNewPoly=true;await run(s,'refresh(true)');await run(s,'refreshMarketTargets(true)');run(s,'render();draw()');
  assert.ok(!ids.get('targetLegend').innerHTML.includes('$92,503.00'),'old 5m target cannot leak into new window');
  assert.ok(ids.get('targetLegend').innerHTML.includes('Waiting for provider'));
  assert.ok(run(s,'quoteFor(Markets.active(Date.now())[0])')?.up!==null);
  assert.ok(ids.get('targetLegend').innerHTML.includes('$92,505.00'));
  assert.ok(ids.get('marketStats').innerHTML.includes('1'),'official final outcome counted');
  assert.equal(run(s,"Learn.report(learning,'Spot|5').rounds"),1);
  assert.equal(run(s,"Learn.report(learning,'Polymarket|5').rounds"),1);
  webFallback=true;await run(s,'refreshMarketTargets(true)');run(s,'render();draw()');
  assert.ok(ids.get('targetLegend').innerHTML.includes('$92,603.00'));assert.ok(ids.get('targetLegend').innerHTML.includes('$92,505.00'));
  assert.equal(run(s,'marketState.rounds[Markets.active(Date.now())[0].id].source'),'Polymarket page');
  assert.ok(ids.get('stats').innerHTML.includes('1 CORRECT'));assert.ok(ids.get('lockStats').innerHTML.includes('1 CORRECT'));assert.equal((ids.get('forecast').innerHTML.match(/HIGH AGREEMENT LOCK · UP/g)||[]).length,1);
  s=load();await new Promise(setImmediate);run(s,'render();draw()');
  assert.equal(run(s,'state.pending.length'),2);
  assert.ok(ids.get('targetLegend').innerHTML.includes('$92,603.00'));assert.ok(ids.get('targetLegend').innerHTML.includes('$92,505.00'));
  now+=31000;run(s,'renderFast();draw()');assert.ok(ids.get('marketForecast').innerHTML.includes('Contract quote unavailable — retrying'));assert.ok(ids.get('chartStatus').textContent.includes('stale'));
});
