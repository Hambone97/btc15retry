const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const minute=60000,base=Date.UTC(2026,11,28,20,30);
test('dashboard renders both market cards, overlays and separate verified results',async()=>{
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
    const rows=Array.from({length:180},(_,i)=>{
      const t=Math.floor(now/minute)*minute-(180-i)*minute,close=92500+(t-(base-minute))/minute*20;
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
  assert.equal(run(s,'learning.captured'),4);
  run(s,'render();render()');assert.equal(run(s,'learning.captured'),4);
  assert.equal(run(s,'Markets.active(Date.now()).length'),2);
  assert.equal(run(s,'Object.keys(marketState.rounds).length'),2);
  const card=ids.get('marketForecast').innerHTML;
  assert.ok(card.includes('Polymarket 15m prediction'));assert.ok(card.includes('$92,505.00'));
  assert.ok(card.includes('Polymarket 5m prediction'));assert.ok(card.includes('$92,503.00'));assert.ok(!card.includes('Kalshi'));
  assert.ok(strokes.includes('#c694ff'));assert.ok(strokes.includes('#53c9ff'));assert.ok(!strokes.includes('#f2a05b'));
  assert.ok(ids.get('chartStatus').textContent.includes('candles'));
  assert.ok(card.includes('UP mid'));
  assert.match(card,/liveCountdownPolymarket5/);
  assert.match(card,/liveCountdownPolymarket15/);
  for(const range of ['5','15','60','120']){
    strokes.length=0;ids.get('range').value=range;ids.get('range').onchange();
    assert.match(ids.get('chartStatus').textContent,new RegExp('^'+range+' one-minute'));
    for(const color of ['#53c9ff','#c694ff','#ffb35c','#70e1d5','#f1f5f9','#6dd8aa','#e988a2'])assert.ok(strokes.includes(color),'missing '+color+' in '+range+' minute chart');
  }
  assert.match(read('index.html'),/<option value="120">2 hours<\/option>/);
  assert.doesNotMatch(read('index.html'),/<option value="240">/);
  assert.match(read('index.html'),/<option value="15" selected>/);
  assert.match(ids.get('rsiReadout').textContent,/^\d/);
  assert.match(ids.get('trendReadout').textContent,/\$\/min/);

  failHistory=true;await run(s,'refresh(true)');failHistory=false;run(s,'render()');
  assert.match(ids.get('connection').textContent,/History repair retrying/);
  assert.ok(ids.get('price').textContent.includes('$92,500'));
  ids.get('marketSelect').value='Polymarket|15';run(s,'syncManualTarget()');
  ids.get('manualPrice').value='92506';ids.get('manualApply').onclick();
  assert.equal(run(s,"chartCorrections[Markets.active(Date.now())[1].id]"),92506);
  assert.equal(run(s,"marketState.rounds[Markets.active(Date.now())[1].id].entry"),92505);
  ids.get('manualClear').onclick();assert.equal(run(s,"chartCorrections[Markets.active(Date.now())[1].id]"),undefined);
  // Rapid distinct trades reach both numerical models; the visible 15m and 5m cards share the same fresh observation.
  const beforeEMA=run(s,'forecasts[5].features.e9');
  now+=10;run(s,"trade(92520,Date.now(),'Coinbase',70001)");
  assert.notEqual(run(s,'forecasts[5].features.e9'),beforeEMA);
  const firstEMA=run(s,'forecasts[5].features.e9'),firstMarket=run(s,'marketForecasts[Markets.active(Date.now())[1].id].score');
  now+=10;run(s,"trade(92540,Date.now(),'Coinbase',70002)");
  assert.notEqual(run(s,'forecasts[5].features.e9'),firstEMA);
  assert.notEqual(run(s,'marketForecasts[Markets.active(Date.now())[1].id].score'),firstMarket);
  assert.equal(run(s,'tracker[5].seq'),run(s,'tickSeq'));assert.equal(run(s,'tracker[15].seq'),run(s,'tickSeq'));
  const countBeforePaint=run(s,'learning.captured'),tickBeforePaint=run(s,'tickSeq');
  ids.set('liveMarketSpotPolymarket5',{textContent:'',className:''});ids.set('liveMarketSpotPolymarket15',{textContent:'',className:''});run(s,'renderFast();renderFast()');
  assert.equal(ids.get('price').textContent,'$92,540.00');
  assert.equal(ids.get('liveMarketSpotPolymarket15').textContent,'$92,540.00');assert.equal(ids.get('liveMarketSpotPolymarket5').textContent,'$92,540.00');
  assert.equal(run(s,'learning.captured'),countBeforePaint);assert.equal(run(s,'tickSeq'),tickBeforePaint);
  const oldId=run(s,'Markets.active(Date.now())[0].id');
  now=base+5*minute+1000;holdNewPoly=true;await run(s,'refresh(true)');await run(s,'refreshMarketTargets(true)');run(s,'render();draw()');
  assert.equal(run(s,'marketState.rounds[Markets.active(Date.now())[0].id]'),undefined);
  assert.equal(run(s,'marketState.rounds[Markets.active(Date.now())[1].id].entry'),92505);
  assert.ok(run(s,'quoteFor(Markets.active(Date.now())[0])')?.up!==null);
  assert(run(s,'marketState.history.some(r=>r.id==='+JSON.stringify(oldId)+')'));
  assert.equal(run(s,"Learn.report(learning,'Spot|5').rounds"),1);
  assert.equal(run(s,"Learn.report(learning,'Polymarket|5').rounds"),1);
  const verified=run(s,"Markets.spec('Polymarket',5,"+String(base-5*minute)+")");
  s.verifiedFixture=verified;
  run(s,"Markets.ingest(marketState,{...verifiedFixture,marketId:verifiedFixture.slug,entry:92500},verifiedFixture.time+1000);Markets.updatePrediction(marketState.rounds[verifiedFixture.id],{direction:1,agreement:80},{now:verifiedFixture.time+2000,receivedAt:verifiedFixture.time+2000,eventTime:verifiedFixture.time+2000,venue:'Coinbase',price:92520});Markets.ingest(marketState,{...verifiedFixture,marketId:verifiedFixture.slug,entry:92500,actual:-1,exit:92490},verifiedFixture.target+1000);renderAccuracy()");
  assert.match(ids.get('accuracyTotals5').innerHTML,/WRONG \/ INCORRECT<\/small><strong class="down">[1-9]/);
  assert.match(ids.get('accuracyHistory').innerHTML,/5m · DOWN/);
  assert.match(ids.get('accuracyTotals').innerHTML,/WRONG \/ INCORRECT<\/small><strong class="down">0/);
  webFallback=true;await run(s,'refreshMarketTargets(true)');run(s,'render();draw()');
  assert.equal(run(s,'marketState.rounds[Markets.active(Date.now())[0].id].entry'),92603);
  assert.equal(run(s,'marketState.rounds[Markets.active(Date.now())[0].id].source'),'Polymarket page');
  assert.equal(run(s,'marketState.rounds[Markets.active(Date.now())[1].id].entry'),92505);
  s=load();await new Promise(setImmediate);run(s,'render();draw()');
  assert.equal(run(s,'marketState.rounds[Markets.active(Date.now())[0].id].entry'),92603);
  assert.equal(run(s,'marketState.rounds[Markets.active(Date.now())[1].id].entry'),92505);
  now+=31000;run(s,'renderFast();draw()');assert.equal(run(s,'quoteFor(Markets.active(Date.now())[1])'),null);assert.ok(ids.get('chartStatus').textContent.includes('stale'));
});
