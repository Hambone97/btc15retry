'use strict';
const $=id=>document.getElementById(id),M=60000,Model=BTCModel,Markets=BTCMarketTargets,Learn=BTCContinuousLearning,LEARN_KEY='btcContinuousLearning_v1',MARKET_KEY='btcOfficialTargets_v1',KEY='btcAdaptivePredictor_learning_v7',V6_KEY='btcAdaptivePredictor_learning_v6',LEGACY_KEY='btcAdaptivePredictor_learning_v5',H=Model.H;
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=x=>Number.isFinite(x)?usd.format(x):'—';
const et=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
const fmt=t=>Number.isFinite(t)?et.format(t):'—';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const status=(id,v)=>{const el=$(id);if(el&&el.textContent!==v)el.textContent=v;};
let state=Model.init(),storageOK=true;
try{
  for(const key of [KEY,V6_KEY,LEGACY_KEY]){
    let parsed;try{parsed=JSON.parse(localStorage.getItem(key)||'null');}catch{continue;}
    if(!parsed||![5,6,7].includes(parsed.version)||!parsed.models)continue;
    state=Model.migrate(parsed);if(key!==KEY)localStorage.setItem(KEY,JSON.stringify(state));break;
  }
}catch{storageOK=false;}
let quoteDirty=false,liveStructureDirty=true,lastRoundMaintenance=0,maintenanceBoundary=-1,lastLiveAlertFresh=null,forecastProcessing=null;
let learning=Learn.init(),learningStorageOK=true,baseForecasts={},marketForecasts={},lastLearningCheck=0;
const Patterns=window.BTCPatternLearning,BEHAVIOR_KEY='btcBehaviorPatternLearning_v1';
let behaviorLearning=Patterns?.init()||null,behaviorStorageOK=true;
if(Patterns)try{behaviorLearning=Patterns.restore(JSON.parse(localStorage.getItem(BEHAVIOR_KEY)||'null'));}catch{behaviorStorageOK=false;}
function saveBehavior(){if(!behaviorLearning)return;try{localStorage.setItem(BEHAVIOR_KEY,JSON.stringify(behaviorLearning));behaviorStorageOK=true;}catch{behaviorStorageOK=false;}}
try{learning=Learn.restore(JSON.parse(localStorage.getItem(LEARN_KEY)||'null'));}catch{learningStorageOK=false;}
function saveLearning(){try{localStorage.setItem(LEARN_KEY,JSON.stringify(learning));learningStorageOK=true;}catch{learningStorageOK=false;}}
function save(){try{localStorage.setItem(KEY,JSON.stringify(state));storageOK=true;}catch{storageOK=false;}}
let marketState=Markets.init(),marketTrackers={},marketStatus={},marketCursor=0,marketAnnounced={},marketPolls=new Map(),marketRequests=new Map(),backendCooldownUntil=0,manualSlotId='',chartCorrections={},marketQuotes=new Map(),marketBooks=new Map(),quotePolls=new Map(),quoteRequests=new Map(),provisionalTargets=new Map(),providerBenchmarks=new Map(),polySocket=null,polySocketKey='',polySocketRetry=0,polySocketHeartbeat=0,polySocketSeen=0,polyAssetQuotes=new Map();
try{chartCorrections=JSON.parse(localStorage.getItem('btcChartCorrections_v1')||'{}')||{};}catch{}
try{marketState=Markets.restore(JSON.parse(localStorage.getItem(MARKET_KEY)||'null'));}catch{}
function saveCorrections(){try{localStorage.setItem('btcChartCorrections_v1',JSON.stringify(chartCorrections));}catch{storageOK=false;}}
function saveMarkets(){try{localStorage.setItem(MARKET_KEY,JSON.stringify(marketState));}catch{storageOK=false;}}
function ingestTargets(items){
  let changed=false;const now=Date.now(),active=new Set(Markets.active(now).map(s=>s.id));
  for(const item of items||[]){
    if(!item||!item.id)continue;
    const d=item.data;
    if(active.has(item.id)&&d?.id===item.id){
      if(d.quote&&Number.isFinite(d.quote.at)&&d.quote.at<=now+5000){
        const old=marketQuotes.get(item.id);
        if(!old||d.quote.at>=old.at){marketQuotes.set(item.id,d.quote);quoteDirty=true;if(d.quote.tokens&&old?.tokens&&(old.tokens.up!==d.quote.tokens.up||old.tokens.down!==d.quote.tokens.down)){marketBooks.delete(item.id);quotePolls.delete(item.id);quoteRequests.delete(item.id);}}
      }
      if(Number.isFinite(d.provisionalEntry)&&d.provisionalEntry>0&&!marketState.rounds[item.id]){provisionalTargets.set(item.id,{entry:d.provisionalEntry,source:d.source});dirty=true;liveStructureDirty=true;}
      if(Number.isFinite(d.benchmarkPrice)&&d.benchmarkPrice>0&&Number.isFinite(d.benchmarkAt)&&d.benchmarkAt<=now+5000&&now-d.benchmarkAt<30000){
        const old=providerBenchmarks.get(item.id);if(!old||d.benchmarkAt>=old.at)providerBenchmarks.set(item.id,{price:d.benchmarkPrice,at:d.benchmarkAt});
      }
    }
    if(item.error){if(!marketState.rounds[item.id])marketStatus[item.id]='Provider request failed: '+(item.detail||'unknown error');}
    else if(d?.entry)marketStatus[item.id]='Official target received';
    else if(!marketState.rounds[item.id])marketStatus[item.id]=provisionalTargets.has(item.id)?'Boundary reference — awaiting verification':(item.data?.diagnostic||'Waiting for provider to publish target — retrying');
    changed=Markets.ingest(marketState,d,now)||changed;
    if(marketState.rounds[item.id]?.entry&&!marketState.rounds[item.id]?.manual&&provisionalTargets.delete(item.id))dirty=true;
  }
  if(changed){
    for(const r of Object.values(marketState.rounds))if(!r.manual&&Learn.invalidateChangedMarket(learning,{scope:r.market+'|'+r.h,time:r.time,entry:r.entry,marketId:r.marketId},now))saveLearning();
    if(Learn.resolveMarkets(learning,marketState.history,now))saveLearning();
    saveMarkets();dirty=true;liveStructureDirty=true;recalc();
  }
}
function quoteFor(s,now=Date.now()){
  if(now>=s.target)return null;
  const fresh=q=>q&&Number.isFinite(q.at)&&q.at<=now+5000&&now-q.at<=20000&&(Number.isFinite(q.up)||Number.isFinite(q.down));
  const book=marketBooks.get(s.id),snapshot=marketQuotes.get(s.id);
  const up=polyAssetQuotes.get(snapshot?.tokens?.up),down=polyAssetQuotes.get(snapshot?.tokens?.down);
  const valid=x=>x&&now-x.at<=20000&&x.at<=now+5000;
  if(s.market==='Polymarket'&&valid(up)&&valid(down)){
    const stream={up:up.mid,down:down.mid,upBid:up.bid,upAsk:up.ask,downBid:down.bid,downAsk:down.ask,at:Math.min(up.at,down.at),source:'Polymarket live order book',kind:'book'};
    if(!fresh(book)||stream.at>=book.at)return stream;
  }
  return fresh(book)?book:fresh(snapshot)?snapshot:null;
}
function connectPolyOrders(){
  const now=Date.now(),assets=[...new Set(Markets.active(now).filter(s=>s.market==='Polymarket').flatMap(s=>Object.values(marketQuotes.get(s.id)?.tokens||{})).filter(Boolean))].sort();
  const key=assets.join('|');
  for(const asset of polyAssetQuotes.keys())if(!assets.includes(asset))polyAssetQuotes.delete(asset);
  if(polySocket&&key===polySocketKey&&(polySocket.readyState===0||polySocket.readyState===1)&&now-polySocketSeen<25000){
    if(polySocket.readyState===1&&now-polySocketHeartbeat>=10000){try{polySocket.send('PING');polySocketHeartbeat=now;}catch{}}
    return;
  }
  if(polySocket){const old=polySocket;polySocket=null;try{old.close();}catch{}}
  if(!assets.length)return;
  if(key===polySocketKey&&now<polySocketRetry)return;
  polySocketKey=key;polySocketRetry=now+5000;polySocketSeen=now;
  let socket;try{socket=new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');polySocket=socket;}catch{return;}
  socket.onopen=()=>{if(polySocket!==socket)return;try{socket.send(JSON.stringify({type:'market',assets_ids:assets,custom_feature_enabled:true}));polySocketHeartbeat=Date.now();polySocketSeen=Date.now();}catch{}};
  socket.onmessage=e=>{if(polySocket!==socket)return;polySocketSeen=Date.now();if(e.data==='PONG')return;try{
    for(const q of Markets.parseSocketQuotes(JSON.parse(e.data),Date.now())){if(!assets.includes(q.asset))continue;const last=polyAssetQuotes.get(q.asset);if(!last||q.at>=last.at){polyAssetQuotes.set(q.asset,q);quoteDirty=true;}}
  }catch{}};
  socket.onerror=()=>{if(polySocket===socket)try{socket.close();}catch{}};
  socket.onclose=()=>{if(polySocket===socket){polySocket=null;polySocketRetry=Date.now()+5000;}};
}
async function refreshMarketBooks(force=false){
  const now=Date.now(),current=Markets.active(now),wanted=new Set(current.map(s=>s.id));
  for(const map of [marketQuotes,marketBooks,quotePolls,quoteRequests,provisionalTargets,providerBenchmarks])for(const id of map.keys())if(!wanted.has(id))map.delete(id);
  connectPolyOrders();
  await Promise.all(current.filter(s=>s.market==='Polymarket').map(async s=>{
    const tokens=marketQuotes.get(s.id)?.tokens,request=quoteRequests.get(s.id);
    if(!tokens?.up||!tokens?.down||request&&now-request.at<12000||!force&&now-(quotePolls.get(s.id)||0)<4000)return;
    const tag={at:now};quoteRequests.set(s.id,tag);quotePolls.set(s.id,now);
    try{const q=await Markets.fetchPolyBooks(tokens,json,Date.now);
      const latest=marketQuotes.get(s.id)?.tokens;
      if(q&&quoteRequests.get(s.id)===tag&&Date.now()<s.target&&latest?.up===tokens.up&&latest?.down===tokens.down){marketBooks.set(s.id,q);quoteDirty=true;}
    }catch{}
    finally{if(quoteRequests.get(s.id)===tag)quoteRequests.delete(s.id);}
  }));
}
async function refreshMarketTargets(force=false){
  const now=Date.now();
  if(Markets.expire(marketState,now)){saveMarkets();dirty=true;}
  const current=Markets.active(now),old=Object.values(marketState.rounds).filter(r=>r.target<=now);
  const tail=old.length?Array.from({length:Math.min(4,old.length)},(_,i)=>old[(marketCursor+i)%old.length]):[];
  marketCursor+=tail.length;
  const requests=[...current,...tail.map(r=>Markets.spec(r.market,r.h,r.time))];
  const currentIds=new Set(current.map(s=>s.id)),wanted=new Set([...currentIds,...old.map(r=>r.id)]);
  let corrected=false;for(const id of Object.keys(chartCorrections))if(!currentIds.has(id)){delete chartCorrections[id];corrected=true;}
  if(corrected){saveCorrections();dirty=true;}
  for(const id of Object.keys(marketStatus))if(!wanted.has(id))delete marketStatus[id];
  for(const id of marketPolls.keys())if(!wanted.has(id))marketPolls.delete(id);
  for(const [id,p] of marketRequests)if(!wanted.has(id)||now-p.at>19000){if(wanted.has(id)&&p.backend)backendCooldownUntil=now+30000;marketRequests.delete(id);}
  const due=requests.filter(r=>{
    const record=marketState.rounds[r.id],delay=r.target<=now?10000:!record||record.manual?2500:5000;
    return !marketRequests.has(r.id)&&(force||now-(marketPolls.get(r.id)||0)>=delay);
  });
  if(!due.length){refreshMarketBooks(force);return;}
  status('targetSync','Automatic target check · '+fmt(now));
  const viaBackend=now>=backendCooldownUntil&&backend?.readyState===1&&$('backendStatus').textContent==='Authenticated';
  for(const s of due){marketPolls.set(s.id,now);marketRequests.set(s.id,{at:now,backend:viaBackend});if(!marketState.rounds[s.id])marketStatus[s.id]='Checking provider automatically…';}
  if(viaBackend){
    try{backend.send(JSON.stringify({type:'market_targets',requests:due}));return;}catch{for(const s of due)marketRequests.set(s.id,{at:now,backend:false});}
  }
  await Promise.all(due.map(async r=>{
    const token=marketRequests.get(r.id),emit=data=>{if(marketRequests.get(r.id)===token){ingestTargets([{id:r.id,data}]);refreshMarketBooks();}};
    try{emit(await Markets.fetchTarget(r,json,Date.now(),emit));}
    catch(e){if(marketRequests.get(r.id)===token)ingestTargets([{id:r.id,error:true,detail:String(e?.message||e)}]);}
    finally{if(marketRequests.get(r.id)===token)marketRequests.delete(r.id);}
  }));
}
function releaseBackendRequests(){for(const [id,p] of marketRequests)if(p.backend){marketRequests.delete(id);marketPolls.delete(id);}}
function learningContext(h,entry,start,target,now,quotes){
  const q=quotes[h]||{};
  return {entry,remaining:target-now,span:target-start,otherScore:baseForecasts[h===5?15:5]?.score,polymarket:q.Polymarket,now};
}
// Convert the existing learned score to its internal probability estimate.
// This mapping is not an independently calibrated real-world probability.
function directionalEstimate(f){
  if(!f||![1,-1].includes(f.direction)||!Number.isFinite(f.score)||Math.sign(f.score)!==f.direction)return null;
  const up=Learn.baselineProbability(f.score);
  return f.direction===1?up:1-up;
}
function estimateText(p){
  return Number.isFinite(p)?(Math.floor((p+1e-12)*1000)/10).toFixed(1)+'%':'—';
}
function updateMarketPredictions(prepared,now,current,quotes){
  marketForecasts={};
  if(!alertFresh(now)){marketTrackers={};return;}
  let changed=false,learned=false,behaviorChanged=false;
  const obs={now,eventTime,receivedAt,venue,price,seq:tickSeq};
  const ids=new Set(current.map(r=>r.id));
  for(const id of Object.keys(marketTrackers))if(!ids.has(id))delete marketTrackers[id];
  for(const spec of current){
    const r=marketState.rounds[spec.id];if(!r)continue;
    const base=Markets.adjusted(baseForecasts[r.h],r,price,now);
    let f=base;
    if(base&&!r.manual&&r.verifiedAt<=now){
      const sample={kind:'market',scope:r.market+'|'+r.h,h:r.h,time:r.time,target:r.target,entry:r.entry,marketId:r.marketId,verified:true};
      learned=Learn.invalidateChangedMarket(learning,sample,now)||learned;
      const context=learningContext(r.h,r.entry,r.time,r.target,now,quotes);
      const evaluation=Learn.evaluatePrepared(learning,sample.scope,base,prepared,context);
      if(evaluation){f=evaluation.forecast;learned=Learn.capture(learning,sample,obs,evaluation)||learned;}
      // Independent pattern challenger learns only from verified Polymarket rounds.
      if(Patterns&&behaviorLearning&&r.market==='Polymarket'&&Number.isFinite(r.verifiedAt)&&r.verifiedAt>0){
        const pattern=Patterns.evaluate(behaviorLearning,r.h,f,prepared,context);
        if(pattern){behaviorChanged=Patterns.capture(behaviorLearning,sample,obs,pattern)||behaviorChanged;f=pattern.forecast;}
      }
    }
    if(window.BTCShadow)BTCShadow.capture(r,f,prepared,quotes[r.h]?.Polymarket,now);
    marketForecasts[r.id]=f;
    changed=Markets.updatePrediction(r,f,obs)||changed;
    if(!r.venue||!f)continue;
    const tracker=marketTrackers[r.id]||(marketTrackers[r.id]={});
    changed=Model.observeRound({monitors:{[r.h+'|'+r.time]:r}},r.h,tracker,f,obs,{officialMarket:true,directionalEstimate:directionalEstimate(f)})||changed;
  }
  if(learned)saveLearning();
  if(behaviorChanged)saveBehavior();
  if(changed){saveMarkets();dirty=true;liveStructureDirty=true;}
}

let candles=[],confirmed=new Map(),extraSamples=[],venue='Coinbase',price=null,eventTime=0,receivedAt=0,processing=null,ws=null,wsTimer=null,backend=null,backendTimer=null,backendGeneration=0,restBusy=false,lastSeed=0,dirty=true,lastUI=0,marketError='',forecasts={},sources={},seen=new Set(),lastTradeId=null,tickSeq=0,tracker={},announced={},recoveryBusy=false,lastRecovery=0;
const alertFresh=(now=Date.now())=>fresh(now)&&now-eventTime<=5000&&now-receivedAt<=5000;
const fresh=(now=Date.now())=>price>0&&now-eventTime<15000&&now-receivedAt<15000&&receivedAt<=now&&eventTime<=now+1000;
function validC(c){return [c.time,c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.time%M===0&&c.low>0&&c.high>=Math.max(c.open,c.close)&&c.low<=Math.min(c.open,c.close);}
function merge(rows,requestedAt){
  const map=new Map(candles.map(c=>[c.time,c]));
  for(const c of rows.filter(c=>validC(c)&&c.time<=Math.floor(Date.now()/M)*M)){
    const old=map.get(c.time),closed=c.time+M<=requestedAt;
    // Only REST candles whose entire minute ended before the request began
    // can establish a target or settle a forecast.
    if(closed)confirmed.set(c.time,c);
    if(closed||!old)map.set(c.time,c);
    else map.set(c.time,{...old,open:c.open,high:Math.max(c.high,old.high),low:Math.min(c.low,old.low)});
  }
  candles=[...map.values()].sort((a,b)=>a.time-b.time).slice(-300);
  confirmed=new Map([...confirmed.entries()].sort((a,b)=>a[0]-b[0]).slice(-300));
  dirty=true;
}
function switchVenue(v){if(venue===v)return;venue=v;candles=[];confirmed=new Map();price=null;eventTime=receivedAt=0;lastSeed=0;seen.clear();lastTradeId=null;tracker={};marketTrackers={};forecasts={};baseForecasts={};marketForecasts={};dirty=true;liveStructureDirty=true;}
function extras(h=15,now=Date.now(),active=Markets.active(now)){
  const out={};for(const k of ['polymarket','spy']){const s=sources[k];if(!s||!Number.isFinite(s.receivedAt)||now-s.receivedAt>30000||s.receivedAt>now+5000||!Number.isFinite(s.eventTime)||now-s.eventTime>30000||s.eventTime>now+5000||!s.status?.startsWith('Live'))continue;
    if(k==='spy'){if(Number.isFinite(s.change))out.spy=Math.max(-1,Math.min(1,s.change/.15));}
    else {const slot=active.find(r=>r.h===h&&r.market===(k==='kalshi'?'Kalshi':'Polymarket'));const expected=slot&&(k==='kalshi'?marketState.rounds[slot.id]?.marketId:marketQuotes.get(slot.id)?.tokens?.up);if(slot&&expected&&String(s.market)===String(expected)&&s.expiry===slot.target&&Number.isFinite(s.price)&&s.price>=0&&s.price<=1)out[k]=(s.price-.5)*2;}
  }
  // Public quotes are display-only for this bugfix: do not silently change the model's trained weights or lock criteria.
  // There is no Kalshi 5-minute contract. Do not apply its 15m quote there.

  return out;
}
function sampleExtras(now){
  const sample={time:now,values:Object.fromEntries(H.map(h=>[h,extras(h)]))};
  extraSamples.push(sample);extraSamples=extraSamples.filter(x=>now-x.time<=35000);
}
function boundaryExtras(start,h){
  // Previous-window prediction market quotes are not valid inputs for the new contract.
  const v=extraSamples.filter(x=>x.time<=start&&start-x.time<=1000).at(-1)?.values?.[h]||{};return Number.isFinite(v.spy)?{spy:v.spy}:{};
}
function processRounds(now=Date.now()){
  lastRoundMaintenance=now;maintenanceBoundary=Model.roundStart(now,5);
  let learned=Learn.resolveSpot(learning,confirmed,venue,now);
  if(now-lastLearningCheck>=2000){lastLearningCheck=now;if(window.BTCShadow){BTCShadow.resolve(marketState.history,now);BTCShadow.render();}learned=Learn.resolveMarkets(learning,marketState.history,now)||learned;if(Patterns&&behaviorLearning&&Patterns.resolve(behaviorLearning,marketState.history,now)){saveBehavior();liveStructureDirty=true;}}
  if(learned)saveLearning();
  let changed=Model.resolveRounds(state,confirmed,venue,now);
  changed=Model.resolveMonitors(state,confirmed,venue,now)||changed;
  for(const h of H){
    if(fresh()&&eventTime>=Model.roundStart(now,h))changed=Model.createRound(state,h,confirmed,now,venue,boundaryExtras(Model.roundStart(now,h),h))||changed;
    // A late-joining page can still make a live lock without backdating an opening forecast.
    if(fresh())changed=Model.ensureMonitor(state,h,confirmed,now,venue)||changed;
  }
  if(changed){save();dirty=true;liveStructureDirty=true;}
}
function recalc(){
  const started=performance.now(),now=Date.now();
  quoteDirty=false;
  // Every accepted tick receives the full model. Only the screen paint is
  // throttled. A stale or broken candle sequence still invalidates the signals.
  if(!fresh(now)||candles.length<60){forecasts={};baseForecasts={};marketForecasts={};tracker={};marketTrackers={};forecastProcessing=null;return;}
  const recent=candles.slice(-60);
  if(recent.at(-1).time!==Math.floor(eventTime/M)*M||recent.some((c,i)=>i&&c.time-recent[i-1].time!==M)){forecasts={};baseForecasts={};marketForecasts={};tracker={};marketTrackers={};forecastProcessing=null;return;}
  let changed=false,learned=false;
  const obs={now,eventTime,receivedAt,venue,price,seq:tickSeq},current=Markets.active(now),quotes={5:{},15:{}};
  // All five scopes see the same tick, quote snapshot and wall time. Common
  // EMA/MACD/RSI and learning features are calculated just once per tick.
  for(const slot of current)quotes[slot.h][slot.market]=quoteFor(slot,now);
  baseForecasts=Model.predictPair(state,recent,price,Object.fromEntries(H.map(h=>[h,extras(h,now,current)])));
  const prepared=Learn.prepare(recent,price);
  for(const h of H){
    const base=baseForecasts[h],r=Model.roundContext(state,h,confirmed,now,venue);
    let f=base;
    if(base&&r.venue===venue&&Number.isFinite(r.price)&&r.price>0){
      const sample={kind:'spot',scope:'Spot|'+h,h,time:r.start,target:r.target,entry:r.price,venue};
      const evaluation=Learn.evaluatePrepared(learning,sample.scope,base,prepared,learningContext(h,r.price,r.start,r.target,now,quotes));
      if(evaluation){f=evaluation.forecast;learned=Learn.capture(learning,sample,obs,evaluation)||learned;}
    }
    if(f)forecasts[h]=f;else delete forecasts[h];
    changed=Model.observeRound(state,h,tracker,f,obs)||changed;
  }
  if(learned)saveLearning();
  if(changed){save();dirty=true;liveStructureDirty=true;}updateMarketPredictions(prepared,now,current,quotes);
  forecastProcessing=performance.now()-started;
}

function trade(p,t,v,id){
  const started=performance.now(),now=Date.now();if(v!==venue||!Number.isFinite(p)||p<=0||!Number.isFinite(t)||t>now+1000||now-t>15000||t<eventTime)return;
  const dedup=v+'|'+(id==null?'t:'+t+'|'+p:'id:'+id);if(dedup&&seen.has(dedup))return;
  if(dedup){seen.add(dedup);if(seen.size>1000)seen.delete(seen.values().next().value);}
  price=p;eventTime=t;receivedAt=now;lastTradeId=id;tickSeq++;const minute=Math.floor(t/M)*M;
  const c=candles.at(-1);
  if(!c||c.time<minute)candles.push({time:minute,open:p,high:p,low:p,close:p});
  else if(c.time===minute){c.high=Math.max(c.high,p);c.low=Math.min(c.low,p);c.close=p;}
  if(candles.length>300)candles=candles.slice(-300);dirty=true;marketError='';
  if(now-lastRoundMaintenance>=200||Model.roundStart(now,5)!==maintenanceBoundary)processRounds(now);
  recalc();
  processing=performance.now()-started;
}
async function json(url){const c=new AbortController(),timer=setTimeout(()=>c.abort(),8000);try{const r=await fetch(url,{signal:c.signal,cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return await r.json();}finally{clearTimeout(timer);}}
const cb='https://api.exchange.coinbase.com/products/BTC-USD';
const coinbaseRows=raw=>raw.map(c=>({time:Number(c[0])*1000,low:Number(c[1]),high:Number(c[2]),open:Number(c[3]),close:Number(c[4]),volume:Number(c[5])}));
const krakenRows=raw=>raw.map(c=>({time:Number(c[0])*1000,open:Number(c[1]),high:Number(c[2]),low:Number(c[3]),close:Number(c[4]),volume:Number(c[6])}));
async function recoverOtherVenue(){
  const requestTime=Date.now();
  if(recoveryBusy||requestTime-lastRecovery<30000)return;
  const other=venue==='Coinbase'?'Kraken':'Coinbase';
  if(![...state.pending,...Object.values(state.monitors),...Object.values(learning.pending).filter(g=>g.spec.kind==='spot').map(g=>g.spec)].some(p=>p.venue===other&&p.target<=requestTime&&requestTime<=p.target+4*60*M))return;
  lastRecovery=requestTime;recoveryBusy=true;
  try{
    let rows;
    if(other==='Coinbase'){const raw=await json(cb+'/candles?granularity=60');if(!Array.isArray(raw))return;rows=coinbaseRows(raw);}
    else {const raw=await json('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1');if(raw.error?.length)return;const data=Object.entries(raw.result||{}).find(([k])=>k!=='last')?.[1];if(!Array.isArray(data))return;rows=krakenRows(data);}
    const history=new Map(rows.filter(c=>validC(c)&&c.time+M<=requestTime).map(c=>[c.time,c]));
    const now=Date.now(),a=Model.resolveRounds(state,history,other,now),b=Model.resolveMonitors(state,history,other,now);
    if(Learn.resolveSpot(learning,history,other,now))saveLearning();
    if(a||b){save();dirty=true;}
  }catch{ /* Keep the records pending until retry or recovery expiration. */ }
  finally{recoveryBusy=false;}
}
async function refresh(force=false){
  if(restBusy)return;restBusy=true;
  try{
    // Bulk candle history is seeded and repaired once per minute, not polled at 20 Hz.
    const requestTime=Date.now(),boundary=Model.roundStart(requestTime,5);
    const boundaryMissing=requestTime-boundary<=Model.ROUND_GRACE&&Model.closeAt(confirmed,boundary)===null;
    const seed=force||boundaryMissing||requestTime-lastSeed>M||candles.length<60;
    try{
      if(venue==='Coinbase'&&fresh()&&!seed)return;
      const needHistory=seed||venue!=='Coinbase';
      const history=needHistory?json(cb+'/candles?granularity=60').then(raw=>Array.isArray(raw)?raw:null).catch(()=>null):Promise.resolve(null);
      let tick=null;
      try{tick=await json(cb+'/ticker');}catch{}
      const tickTime=Date.parse(tick?.time);
      const good=Number(tick?.price)>0&&Number.isFinite(tickTime)&&tickTime<=Date.now()+1000&&Date.now()-tickTime<=15000;
      if(good&&venue==='Coinbase'){trade(Number(tick.price),tickTime,'Coinbase',tick.trade_id);processRounds();recalc();}
      const raw=await history;
      if(raw&&(venue==='Coinbase'||good)){if(venue!=='Coinbase')switchVenue('Coinbase');merge(coinbaseRows(raw),requestTime);lastSeed=Date.now();}
      if(!good){if(venue==='Coinbase'&&fresh()){marketError='Ticker refresh unavailable; live stream continues';processRounds();recalc();return;}throw Error('Stale or invalid Coinbase ticker');}
      if(venue!=='Coinbase'){if(!raw&&fresh())return;switchVenue('Coinbase');}
      trade(Number(tick.price),tickTime,'Coinbase',tick.trade_id);
      if(needHistory&&!raw)marketError='History refresh failed; price feed continues';
      processRounds();recalc();
    }catch(e){
      if(venue==='Coinbase'&&fresh()){marketError='History refresh failed; live stream continues';return;}
      const krakenRequestTime=Date.now(),base='https://api.kraken.com/0/public/',[ticks,ohlc]=await Promise.all([json(base+'Trades?pair=XBTUSD&count=10'),json(base+'OHLC?pair=XBTUSD&interval=1')]);
      if(ticks.error?.length||ohlc.error?.length)throw Error('Kraken API error');
      const list=Object.entries(ticks.result).find(([k])=>k!=='last')?.[1],raw=Object.entries(ohlc.result).find(([k])=>k!=='last')?.[1],tick=list?.at(-1);
      const tickTime=Math.floor(Number(tick?.[2])*1000);
      if(!tick||!Array.isArray(raw)||!(Number(tick[0])>0)||!Number.isFinite(tickTime)||tickTime>Date.now()+1000||Date.now()-tickTime>15000)throw Error('Stale or invalid Kraken data');
      // Prefer a fresh Coinbase socket trade which arrived during fallback.
      if(venue==='Coinbase'&&fresh())return;
      switchVenue('Kraken');merge(krakenRows(raw),krakenRequestTime);lastSeed=Date.now();
      trade(Number(tick[0]),tickTime,'Kraken',tick[6]??null);processRounds();recalc();
    }
  }catch(e){marketError='Market data unavailable — retrying: '+e.message;}
  finally{restBusy=false;}
}
let socketStarted=0,socketSeen=0;
function connectBTC(){
  clearTimeout(wsTimer);const now=Date.now();if(ws&&(ws.readyState===0||ws.readyState===1)){if(now-(socketSeen||socketStarted)<20000)return;const stale=ws;ws=null;try{stale.close();}catch{}}
  try{ws=new WebSocket('wss://ws-feed.exchange.coinbase.com');socketStarted=now;socketSeen=0;}catch{wsTimer=setTimeout(connectBTC,5000);return;}
  const socket=ws;ws.onopen=()=>{if(ws!==socket)return;socket.send(JSON.stringify({type:'subscribe',product_ids:['BTC-USD'],channels:['ticker','heartbeat']}));};
  ws.onmessage=e=>{if(ws!==socket)return;try{const m=JSON.parse(e.data);if(m.type!=='ticker'||m.product_id!=='BTC-USD')return;const t=Date.parse(m.time);if(!Number.isFinite(t)||Date.now()-t>15000||t>Date.now()+1000||!(Number(m.price)>0))return;socketSeen=Date.now();if(venue!=='Coinbase'){switchVenue('Coinbase');refresh(true);}trade(Number(m.price),t,'Coinbase',m.trade_id);}catch{}};
  ws.onerror=()=>{if(ws===socket)socket.close();};ws.onclose=()=>{if(ws===socket){ws=null;wsTimer=setTimeout(connectBTC,5000);}};
}
function connectBackend(){
  const generation=++backendGeneration;clearTimeout(backendTimer);if(backend)backend.close();releaseBackendRequests();sources={};
  const raw=$('backendUrl').value.trim(),token=$('backendToken').value;
  if(!raw){status('backendStatus','Optional backend not connected');return;}
  let url;try{url=new URL(raw);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error();if(url.protocol==='http:'&&!['localhost','127.0.0.1'].includes(url.hostname))throw Error();url.protocol=url.protocol==='https:'?'wss:':'ws:';url.pathname='/ws';}catch{status('backendStatus','Enter an HTTPS backend address');return;}
  try{localStorage.setItem('btc_backend_url',raw);}catch{}
  status('backendStatus','Connecting…');
  try{backend=new WebSocket(url);}catch{status('backendStatus','Unable to open backend');return;}
  backend.onopen=()=>{if(generation===backendGeneration)backend.send(JSON.stringify({type:'auth',token}));};
  backend.onmessage=e=>{if(generation!==backendGeneration)return;try{const m=JSON.parse(e.data);if(m.type==='snapshot'){sources=m.sources||{};status('backendStatus','Authenticated');backendCooldownUntil=0;releaseBackendRequests();refreshMarketTargets(true);}else if(m.type==='source')sources[m.name]=m.data;else if(m.type==='market_targets'){ingestTargets(m.items);refreshMarketBooks();for(const item of m.items||[])if(item.done!==false&&marketRequests.get(item.id)?.backend)marketRequests.delete(item.id);}recalc();}catch{}};
  backend.onerror=()=>{if(generation===backendGeneration)status('backendStatus','Backend connection error');};
  backend.onclose=e=>{if(generation!==backendGeneration)return;sources={};releaseBackendRequests();refreshMarketTargets(true);status('backendStatus',e.code===1008?'Authentication failed — check token':'Disconnected — retrying');if(e.code!==1008)backendTimer=setTimeout(connectBackend,5000);};
}
function signal(d){return d===1?'BUY UP':d===-1?'BUY DOWN':'HOLD';}
function dirName(d){return d===1?'UP':d===-1?'DOWN':'HOLD';}
function cls(d){return d===1?'up':d===-1?'down':'hold';}
function resultCls(r){return r==='CORRECT'?'up':r==='INCORRECT'?'down':'hold';}
let lastFresh=null;
let lastLearningRender=-Infinity;
function renderContinuous(now){
  if(now-lastLearningRender<1000)return;lastLearningRender=now;
  const pct=v=>v===null?'—':(v*100).toFixed(1)+'%',loss=v=>v===null?'—':v.toFixed(3);
  $('continuousStatus').textContent=learning.captured.toLocaleString()+' checkpoints collected · '+Learn.FEATURES.length+' adaptive inputs · '+(learningStorageOK?'saved on this browser':'storage unavailable; not saved');
  $('continuousLearning').innerHTML=Learn.SCOPES.map(scope=>{
    const [market,h]=scope.split('|'),r=Learn.report(learning,scope);
    const features=r.features.map(f=>esc(f.name)+' '+(f.weight>=0?'+':'')+f.weight.toFixed(2)).join(' · ');
    const patterns=r.patterns.map(p=>esc(p.name)+' ('+p.n.toFixed(1)+' round equivalents)').join(' · ');
    return '<div class="learning-scope"><h3>'+esc(market)+' '+h+'m</h3><small class="'+(r.enabled?'up':'muted')+'">'+(r.enabled?'Validated blend · '+Math.round(r.blend*100)+'% challenger':'Shadow learning · original model active')+'</small><div class="row"><span>Resolved directional rounds</span><b>'+r.rounds+'</b></div><div class="row"><span>Learned / pending checkpoints</span><b>'+r.checkpoints+' / '+r.pendingPoints+'</b></div><div class="row"><span>Recent compared rounds</span><b>'+r.n+' ('+r.up+' up / '+r.down+' down)</b></div><div class="row"><span>Original lean / challenger hit</span><b>'+pct(r.baselineHit)+' / '+pct(r.challengerHit)+'</b></div><div class="row"><span>Actual live lean hit</span><b>'+pct(r.deployedHit)+'</b></div><div class="row"><span>Original / challenger score error</span><b>'+loss(r.baselineLoss)+' / '+loss(r.challengerLoss)+'</b></div><small>Neutral '+r.neutral+' · expired '+r.expired+' · invalidated '+r.invalidated+'</small><small>Strongest learned adjustments: '+(features||'Awaiting results')+'</small><small>Observed regimes: '+(patterns||'Awaiting results')+'</small></div>';
  }).join('');
}
const marketField=s=>s.market+s.h;
function liveText(id,value,className){
  const el=$(id);if(!el)return;
  if(el.textContent!==value)el.textContent=value;
  if(className!==undefined&&el.className!==className)el.className=className;
}
function relationText(diff){return diff===null?'—':(diff>0?'+':diff<0?'−':'')+money(Math.abs(diff))+' '+(diff>0?'above':diff<0?'below':'at target');}
function marketReading(s,r,p,now){
  const ref=r||p&&{...s,entry:p.entry},f=fresh(now)?(ref?(marketForecasts[s.id]||Markets.adjusted(baseForecasts[s.h],ref,price,now)):baseForecasts[s.h]):null;
  return {ref,f,gap:ref&&fresh(now)?price-ref.entry:null};
}
// Display-only callouts: report actual forecasts, recorded locks and feed state.
function marketCallout(s,r,f,now){
  const verified=!!(r&&!r.manual&&Number.isFinite(r.verifiedAt)&&r.verifiedAt>0&&r.verifiedAt<=now&&Number.isFinite(r.entry)&&r.entry>0);
  const live=alertFresh(now)&&(!r?.venue||r.venue===venue),lock=verified?r.lock:null,d=f?.direction;
  const estimate=live?directionalEstimate(f):null;
  const agreement=Number.isFinite(estimate)?estimateText(estimate)+' estimated '+dirName(d)+' (uncalibrated) · '+f.agreement+'% model agreement':f&&live?f.agreement+'% model agreement · no directional estimate':'Waiting for fresh model data';
  let lockTitle='WATCHING',lockDetail='Locks on the first eligible tick at ≥71% model-estimated chance.',lockClass='hold';
  if(lock&&[1,-1].includes(lock.direction)){
    lockTitle='LOCKED '+dirName(lock.direction);lockClass=cls(lock.direction);
    lockDetail=fmt(lock.at)+' · '+(Number.isFinite(lock.estimatedProbability)?estimateText(lock.estimatedProbability)+' model estimate at lock (uncalibrated)':lock.agreement+'% agreement at legacy lock');
    if(!live)lockDetail+=' · Live alerts paused';
    else if(f&&d===-lock.direction)lockDetail+=' · Live reading now opposes lock';
  }else if(!verified){lockTitle='UNLOCKED';lockDetail='Waiting for a verified market target.';lockClass='muted';}
  else if(!live||!f){lockTitle='PAUSED';lockDetail='Waiting for fresh, complete market data.';lockClass='muted';}
  else if(s.target-now<10000){lockTitle='UNLOCKED';lockDetail='Round ending; no new lock.';}
  else if(Number.isFinite(estimate)&&estimate>=Model.MARKET_LOCK_PROBABILITY){lockDetail='Threshold reached; awaiting next eligible fresh tick.';}
  let reading;
  if(!live)reading='Live signals paused — waiting for fresh same-venue trades.';
  else if(!f)reading='Waiting for a complete candle history before reading the model.';
  else {
    const core=[['ema','EMA trend'],['rsi','RSI'],['macd','MACD'],['momentum','Momentum']];
    const up=core.filter(([k])=>f.factors?.[k]>0).map(([,name])=>name);
    const down=core.filter(([k])=>f.factors?.[k]<0).map(([,name])=>name);
    const join=xs=>xs.join(', ');
    if(d===1||d===-1){
      const supporting=d===1?up:down,opposed=d===1?down:up;
      reading=dirName(d)+' outlook. '+(supporting.length?'Supporting: '+join(supporting)+'.':'Core indicators do not support the direction.');
      if(opposed.length)reading+=' Opposing: '+join(opposed)+'.';
    }else reading='HOLD — mixed or weak signals ('+up.length+' bullish, '+down.length+' bearish core indicators).';
    if(!verified)reading='Unverified target. '+reading;
  }
  return {lockTitle,lockDetail,lockClass,reading,agreement};
}
function calloutHTML(key,x){
  return '<div class="prediction-lock '+x.lockClass+'" id="liveLockState'+key+'"><span class="callout-label">LOCK PREDICTION</span><b id="liveLockTitle'+key+'">'+esc(x.lockTitle)+'</b><small id="liveLockDetail'+key+'">'+esc(x.lockDetail)+'</small></div>';
}
function aiReadingHTML(key,x){
  return '<div class="ai-reading"><div class="callout-label">AI READING</div><p id="liveAIReading'+key+'">'+esc(x.reading)+'</p><small id="liveMarketAgreement'+key+'">'+esc(x.agreement)+'</small></div>';
}
function updateFastReadings(now){
  status('price',money(price));status('age',eventTime?Math.max(0,(now-eventTime)/1000).toFixed(1)+'s':'—');
  status('processing','Local tick processing: '+(processing===null?'—':processing.toFixed(3)+' ms'));
  status('predictionProcessing','Full prediction calculation: '+(forecastProcessing===null?'—':forecastProcessing.toFixed(3)+' ms')+' · 250 ms display target');
  for(const h of H){
    const r=Model.roundContext(state,h,confirmed,now,venue),same=r.venue===venue,f=fresh(now)&&same?forecasts[h]:null;
    const diff=fresh(now)&&same&&Number.isFinite(r.price)?price-r.price:null;
    liveText('liveSpotModel'+h,f?signal(f.direction)+' · '+f.agreement+'%':'—',cls(f?.direction));
    liveText('liveSpotGap'+h,relationText(diff),cls(diff===null?null:Math.sign(diff)));
  }
  for(const s of Markets.active(now)){
    const r=marketState.rounds[s.id],p=provisionalTargets.get(s.id),{ref,f,gap}=marketReading(s,r,p,now),key=marketField(s);
    liveText('liveMarketSignal'+key,f?dirName(f.direction):'WAITING','signal '+cls(f?.direction));
    const callout=marketCallout(s,r,f,now),lockEl=$('liveLockState'+key),lockClass='prediction-lock '+callout.lockClass;
    if(lockEl&&lockEl.className!==lockClass)lockEl.className=lockClass;
    liveText('liveLockTitle'+key,callout.lockTitle);
    liveText('liveLockDetail'+key,callout.lockDetail);
    liveText('liveAIReading'+key,callout.reading);
    liveText('liveMarketAgreement'+key,callout.agreement);
    liveText('liveMarketSpot'+key,money(fresh(now)?price:null));
    liveText('liveMarketGap'+key,gap===null?'—':(gap>=0?'+':'−')+money(Math.abs(gap)),cls(gap===null?0:Math.sign(gap)));
  }
}
function renderFast(){
  const now=Date.now(),key=H.map(h=>Model.roundStart(now,h)).join('|');
  // A new round, lock, flip, verified target or freshness transition requires
  // immediate structural redraw. Between those events update only text/classes.
  if(quoteDirty)recalc();
  if(liveStructureDirty||key!==lastUI||fresh(now)!==lastFresh||alertFresh(now)!==lastLiveAlertFresh){render();return;}
  updateFastReadings(now);
}
// Visible accuracy is calculated from settled provider outcomes, not fluctuations
// in the live price or unverified/manual targets. Score predictions and locks separately.
function verifiedResults(history){
  const scored=(r,p)=>p&&[1,-1].includes(p.direction)&&Number.isFinite(p.at)&&p.at>=r.verifiedAt&&p.at<r.target&&['CORRECT','INCORRECT'].includes(p.result)?{direction:p.direction,result:p.direction===r.actual?'CORRECT':'INCORRECT'}:null;
  return history.filter(r=>r.market==='Polymarket'&&r.h===15&&!r.manual&&Number.isFinite(r.verifiedAt)&&r.verifiedAt>0&&[1,-1].includes(r.actual)&&Number.isFinite(r.resolvedAt)&&r.resolvedAt>=r.target).map(r=>({h:r.h,time:r.time,target:r.target,actual:r.actual,prediction:scored(r,r.prediction),lock:scored(r,r.lock),lockPolicy:r.lock?.lockPolicy})).filter(r=>r.prediction||r.lock).sort((a,b)=>b.target-a.target||b.h-a.h);
}
let lastAccuracyKey='';
function renderAccuracy(){
  const list=$('accuracyHistory'),totals=$('accuracyTotals');if(!list||!totals)return;
  const history=marketState.history,first=history[0],reports=Patterns&&behaviorLearning?[Patterns.report(behaviorLearning,15)]:[];
  const key=[history.length,first?.id,first?.resolvedAt,first?.prediction?.result,first?.lock?.result,...reports.map(r=>r.rounds+'|'+r.enabled),behaviorStorageOK].join('|');
  if(key===lastAccuracyKey)return;lastAccuracyKey=key;
  const rows=verifiedResults(history);
  const count=(h,kind)=>{const eligible=rows.filter(r=>r.h===h&&r[kind]),correct=eligible.filter(r=>r[kind].result==='CORRECT').length,wrong=eligible.length-correct;return {correct,wrong,n:eligible.length,accuracy:eligible.length?(100*correct/eligible.length).toFixed(1)+'%':'—'};};
  const counts=(x)=>'<span class="up">'+x.correct+' correct</span><span class="muted"> / </span><span class="down">'+x.wrong+' wrong</span>';
  const p=count(15,'prediction'),l=count(15,'lock');
  const rightShare=p.n?100*p.correct/p.n:0;
  const distribution=p.n?'<div class="outcome-bar" role="img" aria-label="'+p.correct+' right and '+p.wrong+' wrong"><span class="right" style="width:'+rightShare+'%"></span><span class="wrong" style="width:'+(100-rightShare)+'%"></span></div>':'<small class="muted">Waiting for verified outcomes</small>';
  totals.innerHTML='<div class="accuracy-summary"><div><small>Prediction accuracy</small><strong>'+p.accuracy+'</strong></div><small>'+p.n+' settled predictions</small></div><div class="accuracy-card accuracy-correct"><small>RIGHT / CORRECT</small><strong class="up">'+p.correct+'</strong></div><div class="accuracy-card accuracy-wrong"><small>WRONG / INCORRECT</small><strong class="down">'+p.wrong+'</strong></div><div class="accuracy-comparison">'+distribution+'</div><div class="accuracy-lock-count"><small>Lock accuracy · '+l.accuracy+'</small><div>'+counts(l)+'</div></div>';
  const cell=x=>x?'<span class="accuracy-result '+(x.result==='CORRECT'?'up':'down')+'">'+esc(x.result==='CORRECT'?'CORRECT':'WRONG')+'</span><small>'+dirName(x.direction)+'</small>':'<small>—</small>';
  const when=t=>new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(t);
  list.innerHTML=rows.slice(0,15).map(r=>'<tr><td><b>'+dirName(r.actual)+'</b><small>'+esc(when(r.target))+' ET</small></td><td>'+cell(r.prediction)+'</td><td>'+cell(r.lock)+'</td></tr>').join('')||'<tr><td colspan="3" class="muted">Waiting for verified settled predictions.</td></tr>';
  const progress=$('patternProgress');
  if(progress)progress.textContent=reports.length?'Pattern learning: '+reports[0].rounds+' learned rounds · '+reports[0].patterns+' patterns · '+(reports[0].enabled?'validated blend active':'observing')+(behaviorStorageOK?'':' · storage unavailable'): 'Pattern learning unavailable.';
}
function render(){
  const isFresh=fresh();if(lastFresh!==isFresh){lastFresh=isFresh;dirty=true;}lastLiveAlertFresh=alertFresh();
  status('clock',fmt(Date.now()));status('price',money(price));status('age',eventTime?Math.max(0,(Date.now()-eventTime)/1000).toFixed(1)+'s':'—');status('latency',eventTime?'Exchange → browser: ~'+(receivedAt-eventTime)+' ms (clock-dependent)':'Exchange → browser: —');status('processing','Local tick processing: '+(processing===null?'—':processing.toFixed(3)+' ms'));
  status('predictionProcessing','Full prediction calculation: '+(forecastProcessing===null?'—':forecastProcessing.toFixed(3)+' ms')+' · 50 ms display target');
  status('connection',fresh()?venue+' • '+(venue==='Coinbase'&&ws?.readyState===1?'WebSocket + REST':'REST fallback')+(marketError?' • '+marketError:''):marketError||'Waiting for fresh BTC data');
  const now=Date.now();sampleExtras(now);processRounds(now);recalc();renderContinuous(now);
  const boundaryKey=H.map(h=>Model.roundStart(now,h)).join('|');if(lastUI!==boundaryKey){lastUI=boundaryKey;dirty=true;}
  const rounds=H.map(h=>Model.roundContext(state,h,confirmed,now,venue));
  const compact=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit'});
  const roundLabel=r=>compact.format(r.start)+' – '+compact.format(r.target)+' ET';
  const official=Markets.active(now).map(s=>({spec:s,record:marketState.rounds[s.id],correction:chartCorrections[s.id],provisional:provisionalTargets.get(s.id),quote:quoteFor(s,now),benchmark:providerBenchmarks.get(s.id)}));
  const marketClass=s=>s.market==='Kalshi'?'kalshi':String(s.h);
  $('targetLegend').innerHTML=official.map(({spec:s,record:r,correction:c,provisional:p})=>'<div class="target-chip"><span class="target-swatch target-'+marketClass(s)+'"></span><div><small>'+esc(Markets.label(s))+' price to beat</small><b>'+money(Number.isFinite(c)?c:r?.entry??p?.entry)+'</b><small>'+esc(Number.isFinite(c)?'Chart correction · official '+money(r?.entry):r?(r.manual?'User-entered · unverified':(r.source||'Provider')+' target'):p?'Same-boundary close · provisional':marketStatus[s.id]||'Waiting for official target')+'</small></div></div>').join('');
  $('marketForecast').innerHTML=official.filter(({spec})=>spec.market==='Polymarket'&&spec.h===15).map(({spec:s,record:r,provisional:p,quote:q,benchmark:b})=>{
    const sec=Math.max(0,Math.ceil((s.target-now)/1000)),{ref,f,gap}=marketReading(s,r,p,now),l=r?.lock,flip=r?.flips?.at(-1),field=marketField(s);
    const callout=marketCallout(s,r,f,now);
    const cents=x=>Number.isFinite(x)?(x*100).toFixed(1).replace(/\.0$/,'')+'¢':'—';
    const quoteHTML='<div class="quote-pair"><div><small>UP '+(q?.kind==='book'?'mid':'quote')+'</small><b class="up">'+cents(q?.up)+'</b>'+(q?.kind==='book'?'<small>Bid '+cents(q.upBid)+' · Ask '+cents(q.upAsk)+'</small>':'')+'</div><div><small>DOWN '+(q?.kind==='book'?'mid':'quote')+'</small><b class="down">'+cents(q?.down)+'</b>'+(q?.kind==='book'?'<small>Bid '+cents(q.downBid)+' · Ask '+cents(q.downAsk)+'</small>':'')+'</div></div><small>'+esc(q?q.source+' · '+Math.max(0,Math.floor((now-q.at)/1000))+'s old':'Contract quote unavailable — retrying')+'</small>';
    const benchmark=b&&now-b.at<15000?b.price:null;
    const link=r?.link||(s.slug?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m');
    return '<section class="panel round-panel"><div class="sectiontop"><h2>'+esc(Markets.label(s))+' prediction</h2><span class="target-swatch target-'+marketClass(s)+'"></span></div><small>'+fmt(s.time)+' → '+fmt(s.target)+'</small><div class="target-price">'+(s.h===15&&!ref?'Official target unavailable':money(ref?.entry))+'</div><small>'+esc(r?(r.manual?'User-entered price · unverified':'Official price to beat · '+(r.source||s.market)):p?'Provisional same-boundary close — not verified':(s.h===15?'Awaiting official benchmark · live quotes remain available. '+(marketStatus[s.id]||'Retrying provider'):marketStatus[s.id]||'Waiting for provider target'))+'</small>'+quoteHTML+'<div class="row"><span>Live BTC spot · '+esc(venue)+'</span><span id="liveMarketSpot'+field+'">'+money(fresh()?price:null)+'</span></div>'+(benchmark!==null?'<div class="row"><span>Provider benchmark</span><span>'+money(benchmark)+'</span></div>':'')+'<div class="row"><span>Contract closes</span><span>'+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')+'</span></div>'+calloutHTML(field,callout)+'<div id="liveMarketSignal'+field+'" class="signal '+cls(f?.direction)+'">'+(f?dirName(f.direction):'WAITING')+'</div>'+aiReadingHTML(field,callout)+'<div class="row"><span>Spot vs '+(r&&!r.manual?'official target':'unverified reference')+' (proxy)</span><span id="liveMarketGap'+field+'" class="'+cls(gap===null?0:Math.sign(gap))+'">'+(gap===null?'—':(gap>=0?'+':'−')+money(Math.abs(gap)))+'</span></div><div class="row"><span>Recorded prediction</span><span>'+ (r?.prediction?dirName(r.prediction.direction)+' · '+fmt(r.prediction.at):'—')+'</span></div>'+(flip?'<div class="flip-alert"><b>FLIP ALERT · '+dirName(flip.from)+' → '+dirName(flip.to)+'</b><small>'+fmt(flip.at)+' · '+r.flipCount+' this round</small>'+(l&&r.lastDirection===-l.direction?'<strong>Live direction opposes recorded lock.</strong>':'')+'</div>':'')+'<a href="'+esc(link)+'" target="_blank" rel="noopener">View market</a></section>';
  }).join('');
  syncManualTarget(now);
  const officialStats=Markets.markets.map(([m,h])=>{const s=marketState.stats[Markets.key(m,h)];return '<div class="metric"><small>'+esc(m)+' '+h+'m official results</small><b>'+s.prediction.correct+' / '+s.prediction.incorrect+'</b><small>Correct / incorrect predictions</small><div class="row"><span>Locks correct / incorrect</span><span>'+s.lock.correct+' / '+s.lock.incorrect+'</span></div><small>'+(s.prediction.expired+s.lock.expired)+' unavailable outcomes · '+(s.prediction.invalidated+s.lock.invalidated)+' invalidated by provider revision</small></div>';}).join('');
  $('marketStats').innerHTML=officialStats;
  renderAccuracy();
  $('marketHistory').innerHTML=[...Object.values(marketState.rounds),...marketState.history].filter(r=>r.prediction||r.lock).sort((a,b)=>b.time-a.time).slice(0,50).map(r=>'<tr><td>'+esc(Markets.label(r))+' · '+fmt(r.time)+'</td><td>'+money(r.entry)+(r.manual?' (user-entered)':'')+' / '+money(r.exit)+'</td><td>'+(r.prediction?dirName(r.prediction.direction)+' · '+esc(r.prediction.result):'—')+'</td><td>'+(r.lock?dirName(r.lock.direction)+' · '+esc(r.lock.result):'—')+'</td><td>'+(r.flipCount||0)+'</td></tr>').join('')||'<tr><td colspan="5">Awaiting verified market predictions.</td></tr>';
  const alerts=[];for(const {spec:s,record:r} of official){if(s.market!=='Polymarket'||s.h!==15)continue;const flip=r?.flips?.at(-1);if(!flip)continue;const id=r.id+'|'+r.flipCount;if(marketAnnounced[s.market+'|'+s.h]!==id){marketAnnounced[s.market+'|'+s.h]=id;alerts.push(Markets.label(s)+' flip alert '+dirName(flip.from)+' to '+dirName(flip.to));}}
  if(alerts.length)status('marketFlipAnnouncement',alerts.join('. '));
  $('forecast').innerHTML=rounds.map(r=>{
    const h=r.h,p=r.prediction,m=r.monitor,lock=m?.lock,flip=m?.flips?.at(-1),f=fresh()&&r.venue===venue?forecasts[h]:null,last=state.history.find(x=>x.mode==='fixed'&&x.h===h);
    const sec=Math.max(0,Math.ceil((r.target-now)/1000)),same=r.venue===venue,diff=fresh()&&same&&Number.isFinite(r.price)?price-r.price:null;
    const direction=p?p.direction:null,lean=direction===1?'UP / ABOVE':direction===-1?'DOWN / BELOW':p?'FLAT / HOLD':'WAITING';
    const why=p?'Opening forecast recorded at '+fmt(p.issuedAt):now-r.start<=Model.ROUND_GRACE?'Waiting for confirmed closing candle…':'No opening forecast; live lock can still form.';
    const lockLabel=lock?'HIGH AGREEMENT LOCK · '+dirName(lock.direction):'WATCHING FOR LOCK';
    const lockDetail=lock?'Locked '+fmt(lock.at)+' · '+lock.agreement+'% indicator agreement · BTC '+money(lock.price):'Needs ≥80% model agreement, 3 core indicators, price separation and sustained fresh trades.';
    const lockWarning=lock&&m.lastDirection===-lock.direction?' <strong>Live direction opposes the lock.</strong> The recorded lock remains unchanged.':'';
    const staleWarning=!same||!alertFresh()?' <small>Live alerts paused — waiting for fresh same-venue data.</small>':'';
    const flipHTML=flip?'<div class="flip-alert"><b>FLIP ALERT · '+dirName(flip.from)+' → '+dirName(flip.to)+'</b><small>'+fmt(flip.at)+' · '+money(flip.price)+' · '+flip.agreement+'% agreement · '+m.flipCount+' this round</small>'+lockWarning+'</div>':'<div class="flip-idle"><small>No confirmed flip this round.</small></div>';
    const relation=relationText(diff);
    return '<section class="panel round-panel"><div class="sectiontop"><h2>'+h+'-minute spot research</h2><span class="target-swatch target-'+h+'"></span></div><div class="muted">'+esc(roundLabel(r))+'</div><div class="target-price">'+money(r.price)+'</div><small>Spot reference · '+esc(r.venue)+'</small><div class="lock-banner '+(lock?'is-locked '+cls(lock.direction):'lock-watch')+'"><b>'+lockLabel+'</b><small>'+esc(lockDetail)+'</small>'+staleWarning+'</div>'+flipHTML+'<small>Opening forecast</small><div class="signal '+cls(direction)+'">'+lean+'</div><small>'+esc(why)+'</small><div class="row"><span>Current vs. target</span><span id="liveSpotGap'+h+'" class="'+cls(diff===null?null:Math.sign(diff))+'">'+relation+'</span></div><div class="row"><span>Round ends / countdown</span><span>'+fmt(r.target)+' · '+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')+'</span></div><div class="row"><span>Opening model signal</span><span class="'+cls(p?.signalDirection)+'">'+(p?signal(p.signalDirection):'—')+'</span></div><small>Opening indicator agreement: '+(p?p.agreement+'%':'—')+' (not win probability)</small><div class="bar"><i style="width:'+(p?.agreement||0)+'%"></i></div><div class="row"><span>Live model reading</span><span id="liveSpotModel'+h+'" class="'+cls(f?.direction)+'">'+(f?signal(f.direction)+' · '+f.agreement+'%':'—')+'</span></div><div class="row"><span>Last fixed-round result</span><span class="'+resultCls(last?.result)+'">'+(last?last.result+' · '+money(last.exit):'—')+'</span></div></section>';
  }).join('');
  const announcements=[];
  for(const r of rounds){
    const f=r.monitor?.flips?.at(-1),id=f?r.monitor.id+'|'+r.monitor.flipCount:null;
    if(f&&announced[r.h]!==id){announced[r.h]=id;announcements.push(r.h+' minute flip alert: '+dirName(f.from)+' to '+dirName(f.to)+' at '+fmt(f.at));}
    if(!f)delete announced[r.h];
  }
  if(announcements.length)status('flipAnnouncement',announcements.join('. '));
  else if(!Object.keys(announced).length&&$('flipAnnouncement').textContent)status('flipAnnouncement','');
  const a=rounds[0].monitor?.lock?.direction??rounds[0].prediction?.direction,b=rounds[1].monitor?.lock?.direction??rounds[1].prediction?.direction;
  status('alignment',!a||!b?'No aligned round directions yet':a===b?(a===1?'Bullish direction alignment':'Bearish direction alignment'):'Conflicting round directions');
  const metrics=(label,value,detail='')=>'<div class="metric"><small>'+esc(label)+'</small><b>'+esc(value)+'</b><small>'+esc(detail)+'</small></div>';
  const qcent=x=>Number.isFinite(x)?(x*100).toFixed(1)+'¢':'—';
  $('feeds').innerHTML=metrics('BTC/USD · '+venue,money(price),fresh()?'Fresh':'Waiting / stale')+
    official.map(({spec:s,quote:q})=>metrics(Markets.label(s)+' contract odds',q?qcent(q.up)+' UP / '+qcent(q.down)+' DOWN':'—',q?q.source+' · '+Math.max(0,Math.floor((now-q.at)/1000))+'s old':'Unavailable — retrying')).join('')+
    ['binance','spy'].map(k=>{const s=sources[k],ok=s?.receivedAt&&Number.isFinite(s.eventTime)&&now-s.eventTime<30000&&s.eventTime<=now+1000&&now-s.receivedAt<30000&&s.receivedAt<=now+1000&&s.status?.startsWith('Live');
      return metrics(k==='binance'?'Binance BTC/USDT':'SPY / Alpaca',ok?money(s.price):'—',ok?s.status+' · '+Math.max(0,(now-s.receivedAt)/1000).toFixed(1)+'s':s?.status?.startsWith('Live')?'Stale / expired':s?.status||'Not connected');
    }).join('');
  const f=fresh()?forecasts[5]?.features:null;
  $('indicators').innerHTML=[['EMA 9',f?money(f.e9):'—'],['EMA 21',f?money(f.e21):'—'],['RSI 14',f?f.rsi.toFixed(2):'—'],['MACD histogram',f?f.hist.toFixed(3):'—'],['5m momentum',f?f.momentum.toFixed(3)+'%':'—'],['15m momentum',fresh()&&forecasts[15]?forecasts[15].features.momentum.toFixed(3)+'%':'—']].map(x=>metrics(...x)).join('');
  $('stats').innerHTML=H.map(h=>{const s=state.models[h].stats,n=s.correct+s.incorrect;return '<div class="metric"><small>'+h+'m fixed-round accuracy</small><b>'+(n?(100*s.correct/n).toFixed(1)+'%':'—')+'</b><div class="up">'+s.correct+' CORRECT</div><div class="down">'+s.incorrect+' INCORRECT</div><small>'+s.neutral+' neutral · '+s.expired+' expired · '+state.pending.filter(p=>p.h===h).length+' pending</small><small> Total tracked: '+(n+s.neutral+s.expired+state.pending.filter(p=>p.h===h).length)+'</small>'+(state.legacyStats?.[h]?'<small class="legacy">Prior rolling results: '+state.legacyStats[h].correct+' correct / '+state.legacyStats[h].incorrect+' incorrect (separate)</small>':'')+'</div>';}).join('');
  $('lockStats').innerHTML=H.map(h=>{const s=state.lockStats[h],n=s.correct+s.incorrect,pending=Object.values(state.monitors).filter(m=>m.h===h&&m.lock).length;
    return '<div class="metric"><small>'+h+'m high-agreement lock accuracy</small><b>'+(n?(100*s.correct/n).toFixed(1)+'%':'—')+'</b><div class="up">'+s.correct+' CORRECT</div><div class="down">'+s.incorrect+' INCORRECT</div><small>'+s.neutral+' neutral · '+s.expired+' expired · '+pending+' pending</small></div>';}).join('');
  const logged=[...Object.values(state.monitors),...state.signalHistory].filter(m=>m.lock||m.flipCount).sort((a,b)=>(b.flips?.at(-1)?.at||b.lock?.at||b.time)-(a.flips?.at(-1)?.at||a.lock?.at||a.time)).slice(0,30);
  $('signalHistory').innerHTML=logged.map(m=>'<tr><td>'+m.h+'m · '+fmt(m.time)+'<br>'+money(m.entry)+'</td><td>'+(m.lock?dirName(m.lock.direction)+' · '+fmt(m.lock.at)+'<br>'+m.lock.agreement+'% agreement':'—')+'</td><td class="'+resultCls(m.lock?.result)+'">'+(m.lock?esc(m.lock.result):'—')+'</td><td>'+(m.flipCount?m.flipCount+' · '+dirName(m.flips.at(-1).from)+' → '+dirName(m.flips.at(-1).to)+'<br>'+fmt(m.flips.at(-1).at):'—')+'</td></tr>').join('')||'<tr><td colspan="4">No confirmed locks or flips yet.</td></tr>';
  status('storage',storageOK?'Learning and pending predictions saved locally; recent history retains 1,000 rows.':'Storage unavailable — learning may be lost when you reload.');
  $('weights').innerHTML=H.map(h=>'<div><h3>'+h+'m model</h3>'+Model.keys.map(k=>{const m=state.models[h],o=m.observations[k];return '<div class="row"><span>'+k.toUpperCase()+'</span><span>'+m.weights[k].toFixed(2)+'× · '+o.right+'/'+(o.right+o.wrong)+' aligned</span></div>';}).join('')+'</div>').join('');
  $('patterns').innerHTML=H.map(h=>{const groups=Object.entries(state.models[h].patterns).sort((a,b)=>(b[1].up+b[1].down)-(a[1].up+a[1].down)).slice(0,5);return '<h3>'+h+'m</h3>'+(groups.length?groups.map(([k,p])=>'<div class="row"><span>'+esc(k)+'</span><span>'+p.correct+' correct / '+p.incorrect+' incorrect / '+p.neutral+' neutral'+(p.up+p.down<20?' · small sample':'')+'</span></div>').join(''):'<p class="muted">Awaiting resolved forecasts.</p>');}).join('')+'<p class="muted">EMA / RSI / MACD / momentum / Polymarket / SPY; ? means unavailable.</p>';
  $('history').innerHTML=[...state.pending].reverse().concat(state.history).slice(0,80).map(p=>'<tr><td>'+fmt(p.time)+' → '+fmt(p.target)+'<br>'+p.h+'m · '+esc(p.venue)+(p.mode==='rolling'?' · legacy rolling':'')+'</td><td>'+(p.direction===1?'UP':p.direction===-1?'DOWN':'HOLD')+'</td><td>'+money(p.entry)+'<br>'+money(p.exit)+'</td><td class="'+resultCls(p.result)+'">'+esc(p.result)+'</td><td>'+esc(Object.entries(p.contributions||{}).map(([k,v])=>k+': '+v).join(', ')||'—')+'</td></tr>').join('')||'<tr><td colspan="5">No predictions recorded yet.</td></tr>';
  liveStructureDirty=false;
}
function selectedManualSlot(now=Date.now()){
  const value=$('marketSelect').value||'Polymarket|5';
  return Markets.active(now).find(s=>Markets.key(s.market,s.h)===value);
}
function syncManualTarget(now=Date.now()){
  const s=selectedManualSlot(now);if(!s)return;
  if(manualSlotId!==s.id){manualSlotId=s.id;$('manualPrice').value='';status('manualFeedback','');}
  const r=marketState.rounds[s.id];
  $('manualApply').disabled=false;$('manualClear').disabled=!Object.hasOwn(chartCorrections,s.id);
  status('manualWindow',Markets.label(s)+' · '+fmt(s.time)+' → '+fmt(s.target)+(r&&!r.manual?' · Official target '+money(r.entry)+'; correction affects the graph only.':' · Enter the price displayed by the provider.'));
}
$('marketSelect').onchange=()=>{manualSlotId='';syncManualTarget();};
$('manualApply').onclick=()=>{
  const now=Date.now(),s=selectedManualSlot(now),value=$('manualPrice').value.trim();
  if(!s||s.id!==manualSlotId){syncManualTarget(now);return;}
  if(!value||!Number.isFinite(Number(value))||Number(value)<=0){status('manualFeedback','Enter a valid positive BTC dollar price.');return;}
  const official=marketState.rounds[s.id];
  if(official&&!official.manual){chartCorrections[s.id]=Number(value);saveCorrections();dirty=true;render();draw();status('manualFeedback','Graph line corrected for this round only. Official predictions and settlement stay unchanged.');return;}
  if(Markets.manualTarget(marketState,s,Number(value),now)){delete marketTrackers[s.id];saveMarkets();dirty=true;recalc();render();status('manualFeedback','User-entered target applied for this round only; awaiting provider verification.');}
  else status('manualFeedback','Target unchanged or already verified.');
};
$('manualClear').onclick=()=>{const s=selectedManualSlot();if(!s||!Object.hasOwn(chartCorrections,s.id))return;delete chartCorrections[s.id];saveCorrections();dirty=true;render();draw();status('manualFeedback','Graph correction cleared. Using automatic target.');};
function draw(){
  const canvas=$('chart'),rect=canvas.getBoundingClientRect(),w=rect.width,h=rect.height;if(!w||!h)return;
  const d=Math.min(devicePixelRatio||1,3),pw=Math.round(w*d),ph=Math.round(h*d);
  if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;dirty=true;}if(!dirty)return;dirty=false;
  const ctx=canvas.getContext('2d');if(!ctx)return;ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,w,h);
  const data=candles.slice(-Number($('range').value)).filter(validC);
  status('chartStatus',data.length?data.length+' one-minute '+venue+' candles · '+(fresh()?'live':'last available (stale)'):'Waiting for real candles; no simulated prices.');
  const now=Date.now(),active=Markets.active(now).filter(s=>s.market==='Polymarket'&&s.h===15).map(s=>marketState.rounds[s.id]||(provisionalTargets.has(s.id)?{...s,...provisionalTargets.get(s.id),provisional:true}:null)).filter(r=>r&&Number.isFinite(r.entry)).map(r=>({...r,price:Number.isFinite(chartCorrections[r.id])?chartCorrections[r.id]:r.entry,start:r.time}));
  if(!data.length){
    // Show published targets even when the separate spot-candle feed is blocked.
    // Do not invent candlesticks or a current BTC price.
    ctx.fillStyle='#9caabd';ctx.font='12px system-ui';ctx.fillText('Waiting for spot candles…',12,19);
    if(active.length){
      const values=active.map(r=>r.price),lo=Math.min(...values),hi=Math.max(...values),pad=Math.max((hi-lo)*.15,1);
      for(const target of active){
        const y=h-21-(target.price-lo+pad)/(hi-lo+2*pad)*(h-49);
        const color=target.market==='Kalshi'?'#f2a05b':target.h===5?'#53c9ff':'#c694ff';
        ctx.strokeStyle=color;ctx.fillStyle=color;ctx.setLineDash(target.market==='Kalshi'?[3,5]:target.h===5?[7,4]:[]);
        ctx.beginPath();ctx.moveTo(8,y);ctx.lineTo(w-82,y);ctx.stroke();ctx.setLineDash([]);ctx.fillText(target.price.toFixed(2),w-77,y+3);
      }
    }return;
  }
  const activeIds=new Set(active.map(r=>r.id)),histories=marketState.history.filter(p=>p.market==='Polymarket'&&p.h===15&&!activeIds.has(p.id)&&p.target>=data[0].time&&p.time<=data.at(-1).time&&Number.isFinite(p.entry));
  const lineValues=[...active.map(x=>x.price),...histories.map(x=>x.entry)];
  const l=8,r=w-77,top=12,b=h-24,hi=Math.max(...data.map(c=>c.high),price||0,...lineValues),lo=Math.min(...data.map(c=>c.low),price||Infinity,...lineValues),pad=Math.max((hi-lo)*.08,.01),min=lo-pad,max=hi+pad,y=p=>b-(p-min)/(max-min)*(b-top);
  ctx.font='10px system-ui';ctx.fillStyle='#9caabd';ctx.strokeStyle='#29384b';
  for(let i=0;i<=4;i++){const py=top+(b-top)*i/4;ctx.beginPath();ctx.moveTo(l,py);ctx.lineTo(r,py);ctx.stroke();ctx.fillText(Math.round(max-(max-min)*i/4).toLocaleString('en-US'),r+5,py+3);}
  const start=data[0].time,end=data.at(-1).time,slots=Math.max(1,(end-start)/M+1),step=(r-l)/slots,xAt=t=>Math.max(l,Math.min(r,l+(t-start)/M*step));
  for(const c of data){const x=l+((c.time-start)/M+.5)*step;ctx.strokeStyle=ctx.fillStyle=c.close>=c.open?'#2cdb9c':'#ff6c7d';ctx.beginPath();ctx.moveTo(x,y(c.high));ctx.lineTo(x,y(c.low));ctx.stroke();ctx.fillRect(x-Math.max(.7,step*.3),Math.min(y(c.open),y(c.close)),Math.max(1.4,step*.6),Math.max(1,Math.abs(y(c.open)-y(c.close))));}
  if(Number.isFinite(price)){ctx.strokeStyle='#eac16b';ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(l,y(price));ctx.lineTo(r,y(price));ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#eac16b';ctx.fillText(price.toFixed(2),r+4,Math.max(10,y(price)-4));}
  function drawTarget(market,h,value,from,to,current){
    if(to<start||from>end+M)return;
    ctx.globalAlpha=current?1:.37;ctx.strokeStyle=market==='Kalshi'?'#f2a05b':h===5?'#53c9ff':'#c694ff';ctx.lineWidth=h===15?2.5:1.5;ctx.setLineDash(market==='Kalshi'?[3,5]:h===5?[7,4]:[]);
    ctx.beginPath();ctx.moveTo(xAt(from),y(value));ctx.lineTo(xAt(to),y(value));ctx.stroke();ctx.setLineDash([]);ctx.globalAlpha=1;ctx.lineWidth=1;
  }
  for(const p of histories)drawTarget(p.market,p.h,p.entry,p.time,p.target,false);
  for(const h of [15])for(const target of active.filter(r=>r.h===h)){
    // Display active price levels across the chart for readability, even on
    // the first minute of a new round. A dot marks the true opening boundary.
    drawTarget(target.market,h,target.price,start,end+M,true);
    if(target.start>=start&&target.start<=end+M){ctx.fillStyle=target.market==='Kalshi'?'#f2a05b':h===5?'#53c9ff':'#c694ff';ctx.beginPath();ctx.arc(xAt(target.start),y(target.price),h===15?4:2.5,0,2*Math.PI);ctx.fill();}
  }
  ctx.fillStyle='#9caabd';ctx.fillText(fmt(start),l,h-5);ctx.textAlign='right';ctx.fillText(fmt(end),r,h-5);ctx.textAlign='left';
}
$('range').onchange=()=>{dirty=true;draw();};
$('connect').onclick=connectBackend;$('refresh').onclick=()=>{connectBTC();refresh(true);refreshMarketTargets(true);};
$('reset').onclick=()=>{if(confirm('Erase learning, weights, history and pending forecasts on this browser?')){state=Model.init();marketState=Markets.init();learning=Learn.init();behaviorLearning=Patterns?.init()||null;saveBehavior();lastAccuracyKey='';window.BTCShadow?.reset();saveLearning();lastLearningRender=-Infinity;baseForecasts={};marketForecasts={};marketTrackers={};marketAnnounced={};marketPolls.clear();chartCorrections={};saveCorrections();forecasts={};tracker={};announced={};status('flipAnnouncement','');status('marketFlipAnnouncement','');save();saveMarkets();refreshMarketTargets();render();}};
$('export').onclick=()=>{const blob=new Blob([JSON.stringify({...state,officialMarkets:marketState,continuousLearning:learning,behaviorPatternLearning:behaviorLearning,shadowResearch:window.BTCShadow?.export()},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='btc-learning.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
window.addEventListener('resize',()=>{dirty=true;draw();});if('ResizeObserver'in window)new ResizeObserver(()=>{dirty=true;draw();}).observe($('chart'));
window.addEventListener('online',()=>{connectBTC();refresh(true);refreshMarketTargets(true);});document.addEventListener('visibilitychange',()=>{if(!document.hidden){connectBTC();refresh(true);refreshMarketTargets(true);render();dirty=true;draw();}});
try{$('backendUrl').value=localStorage.getItem('btc_backend_url')||(!location.hostname.endsWith('github.io')&&location.protocol!=='file:'?location.origin:'');}catch{}
if($('backendUrl').value)connectBackend();
connectBTC();refresh(true);refreshMarketTargets();render();draw();
function scheduleBoundaryRefresh(){
  const now=Date.now(),next=Model.roundStart(now,5)+5*M;
  setTimeout(()=>{refresh(true);refreshMarketTargets(true);dirty=true;render();scheduleBoundaryRefresh();},Math.max(1,next-now+150));
}
scheduleBoundaryRefresh();
setInterval(()=>{connectBTC();refresh();recoverOtherVenue();},5000);setInterval(()=>refreshMarketTargets(),1000);setInterval(()=>refreshMarketBooks(),1000);setInterval(render,1000);setInterval(renderFast,250);setInterval(draw,250);

// Read-only forecast bridge. No credentials or account actions.
window.addEventListener('message',e=>{if(e.origin!=='https://btc-adaptive-trader.onrender.com'||e.data?.type!=='BTC_FORECAST_REQUEST_V1'||!e.source)return;const now=Date.now(),rows=[];if(fresh(now)&&now-eventTime<5000){for(const s of Markets.active(now)){const r=marketState.rounds[s.id],f=marketForecasts[s.id];if(!r||r.manual||!r.verifiedAt||!f||!Number.isFinite(r.entry)||r.target<=now||![-1,0,1].includes(f.direction))continue;rows.push({h:r.h,marketId:r.marketId,entry:r.entry,end:r.target,direction:f.direction,agreement:f.agreement});}}e.source.postMessage({type:'BTC_FORECAST_V1',at:now,rows},e.origin);});
