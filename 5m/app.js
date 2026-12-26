'use strict';
const $=id=>document.getElementById(id),M=60000,Model=BTCModel,Markets=BTCMarketTargets,Learn=BTCContinuousLearning,LEARN_KEY='btc5m:btcContinuousLearning_v1',MARKET_KEY='btc5m:btcOfficialTargets_v1',KEY='btc5m:btcAdaptivePredictor_learning_v7',V6_KEY='btc5m:btcAdaptivePredictor_learning_v6',LEGACY_KEY='btc5m:btcAdaptivePredictor_learning_v5',H=Model.H,PRIMARY_H=5;
// Only five-minute Polymarket rounds are requested, recorded, or displayed.
// The longer spot horizon remains available as a numerical context feature.
const activeMarkets=now=>Markets.active(now).filter(s=>s.market==='Polymarket'&&s.h===PRIMARY_H);
// Free, clearly provisional reference. Integrate the last observed same-venue
// trade price over the exact 60s BEFORE a five-minute boundary. Only accept
// complete coverage with no gap longer than five seconds. O(1) per tick.
const FREE_OPEN_KEY='btc5m:freeOpeningProxy_v1',ROUND_MS=300000,OPEN_WINDOW_MS=60000,MAX_TRADE_GAP_MS=5000;
function makeOpeningTracker(){
  let last=null,boundary=null,area=0,covered=0;
  return {
    push(p,t,v,now){
      if(!Number.isFinite(p)||p<=0||!Number.isFinite(t)||t>now||now-t>MAX_TRADE_GAP_MS||!['Coinbase','Kraken'].includes(v))return null;
      if(!last||last.venue!==v){last={p,t,venue:v};boundary=null;area=covered=0;return null;}
      if(t<last.t)return null;
      const b=Math.floor(last.t/ROUND_MS)*ROUND_MS+ROUND_MS;
      if(boundary!==b){boundary=b;area=covered=0;}
      const from=Math.max(last.t,b-OPEN_WINDOW_MS),to=Math.min(t,b);
      if(to>from&&t-last.t<=MAX_TRADE_GAP_MS){area+=(to-from)*last.p;covered+=to-from;}
      const result=t>=b&&covered===OPEN_WINDOW_MS&&now<b+ROUND_MS?{time:b,entry:area/OPEN_WINDOW_MS,venue:v,kind:'tick-twap',at:now}:null;
      last={p,t,venue:v};return result;
    },
    reset(){last=null;boundary=null;area=covered=0;}
  };
}
const openingTracker=makeOpeningTracker();
let freeOpening=null;
function validFreeOpening(x,now){
  return !!(x&&Number.isFinite(x.entry)&&x.entry>0&&x.time===Math.floor(now/ROUND_MS)*ROUND_MS&&Number.isFinite(x.at)&&x.at>=x.time&&x.at<=now&&['Coinbase','Kraken'].includes(x.venue)&&['tick-twap','candle-ohlc'].includes(x.kind));
}
try{const x=JSON.parse(localStorage.getItem(FREE_OPEN_KEY)||'null');if(validFreeOpening(x,Date.now()))freeOpening=x;}catch{}
function saveFreeOpening(x,now){
  if(!validFreeOpening(x,now)||x.venue!==venue)return false;
  // The first candle estimate is fixed; a complete tick estimate can upgrade
  // it before the deadline, never after. No verified state / learning changes.
  if(validFreeOpening(freeOpening,now)&&freeOpening.venue===x.venue){
    if(freeOpening.kind==='tick-twap'||x.kind!=='tick-twap'||now>=x.time+ROUND_MS-CALL_CUTOFF_MS)return false;
  }
  freeOpening=x;
  try{localStorage.setItem(FREE_OPEN_KEY,JSON.stringify(x));}catch{storageOK=false;}
  dirty=true;liveStructureDirty=true;return true;
}
function freeReference(s,now=Date.now()){
  if(!s||s.h!==5||s.time!==Math.floor(now/ROUND_MS)*ROUND_MS)return null;
  if(!validFreeOpening(freeOpening,now)||freeOpening.venue!==venue){
    // A late join cannot reconstruct past trade timing. OHLC4 is only a
    // coarser average of the closed minute, explicitly NOT a TWAP.
    const c=confirmed.get(s.time-OPEN_WINDOW_MS);
    if(c&&validC(c))saveFreeOpening({time:s.time,entry:(c.open+c.high+c.low+c.close)/4,venue,kind:'candle-ohlc',at:now},now);
  }
  const x=freeOpening;
  if(!validFreeOpening(x,now)||x.venue!==venue)return null;
  return {...x,source:x.venue+(x.kind==='tick-twap'?' 60s spot TWAP estimate':' previous-minute OHLC average (coarse estimate)')};
}
function openingReference(s,now=Date.now()){
  // Published previous close has priority, but remains provisional.
  return provisionalTargets.get(s.id)||freeReference(s,now);
}

// Commit the early direction at 1:35 remaining when a normal call hasn't
// already been recorded. The strict cutoff is 1:30, never backdate a call.
const CALL_LEAD_MS=95000,CALL_CUTOFF_MS=90000,CALL_KEY='btc5m:deadlineCalls_v1';
let deadlineCalls={};
try{const raw=JSON.parse(localStorage.getItem(CALL_KEY)||'{}');for(const [id,c] of Object.entries(raw||{}))if(/^Polymarket\|5\|\d+$/.test(id)&&c&&[1,-1].includes(c.direction)&&Number.isFinite(c.at)&&Number.isFinite(c.target)&&c.at>=c.target-300000&&c.at<c.target-CALL_CUTOFF_MS&&['verified','provisional'].includes(c.kind))deadlineCalls[id]=c;}catch{}
function saveDeadlineCalls(){
  deadlineCalls=Object.fromEntries(Object.entries(deadlineCalls).sort((a,b)=>b[1].target-a[1].target).slice(0,200));
  try{localStorage.setItem(CALL_KEY,JSON.stringify(deadlineCalls));}catch{storageOK=false;}
}
function beforeCutoff(s,now){return now>=s.time&&now<s.target-CALL_CUTOFF_MS;}
function deadlineDue(now){return activeMarkets(now).some(s=>beforeCutoff(s,now)&&s.target-now<=CALL_LEAD_MS&&!deadlineCalls[s.id]&&!marketState.rounds[s.id]?.prediction);}
function freshQuoteDirection(q,now){
  if(!q||!Number.isFinite(q.at)||q.at>now||now-q.at>5000||![q.up,q.down].every(x=>Number.isFinite(x)&&x>=0&&x<=1))return 0;
  return Math.abs(q.up-q.down)>1e-6?Math.sign(q.up-q.down):0;
}
// The deadline direction is immutable for a market. Verified calls use the
// original settlement path. Missing-target or quote-only calls are explicitly
// provisional, never promoted to verified accuracy after the fact.
function makeDeadlineCall(s,r,f,obs,q){
  if(deadlineCalls[s.id]||r?.prediction)return false;
  const now=Date.now();
  if(!beforeCutoff(s,now))return false;
  obs={...obs,now};
  const due=s.target-now<=CALL_LEAD_MS;
  if(r&&!r.manual&&f&&Number.isFinite(f.score)&&alertFresh(now)){
    const forced=due&&![1,-1].includes(f.direction)&&f.score!==0;
    const candidate=forced?{...f,direction:Math.sign(f.score)}:f;
    if(Markets.updatePrediction(r,candidate,obs)){
      const estimate=directionalEstimate(candidate);
      r.prediction.deadlinePolicy=forced?'deadline-low-confidence':'early-direction';
      r.prediction.estimatedProbability=estimate;
      deadlineCalls[s.id]={direction:candidate.direction,at:now,target:s.target,kind:'verified',forced,estimate,entry:r.entry,marketId:r.marketId,verifiedAt:r.verifiedAt,calibrated:f.qualityCalibrated===true};
      saveMarkets();saveDeadlineCalls();dirty=true;liveStructureDirty=true;
      return true;
    }
  }
  if(!due)return false;
  const quoteDirection=freshQuoteDirection(q,now),spot=alertFresh(now)&&obs.eventTime>=s.time&&Number.isFinite(f?.score)&&f.score!==0?Math.sign(f.score):0;
  const direction=quoteDirection||spot;if(!direction)return false;
  deadlineCalls[s.id]={direction,at:now,target:s.target,kind:'provisional',source:quoteDirection?'Fresh Polymarket quote':'Fresh BTC trend (spot proxy)'};
  saveDeadlineCalls();dirty=true;liveStructureDirty=true;
  return false;
}
function deadlineReading(s,r,now){
  const p=deadlineCalls[s.id],recorded=r?.prediction;
  const call=p||(recorded&&beforeCutoff(s,recorded.at)?{...recorded,kind:'verified',estimate:recorded.estimatedProbability}:null);
  if(call){
    const left=Math.max(0,Math.ceil((s.target-call.at)/1000)),time=Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
    const label=call.kind==='provisional'?'PROVISIONAL ':call.forced?'DEADLINE CALL ':'CALLED ';
    const valid=call.kind==='verified'&&!!recorded&&recorded.at===call.at&&recorded.direction===call.direction&&(!p||r.entry===p.entry&&r.marketId===p.marketId&&r.verifiedAt===p.verifiedAt);
    const detail=fmt(call.at)+' · '+time+' left · '+(call.kind==='provisional'?(call.source+' · unverified, not scored'):!valid?'Original target changed or record unavailable · not scored':(Number.isFinite(call.estimate)?estimateText(call.estimate)+' estimated chance'+(call.calibrated?' (calibrated)':' (uncalibrated)'):'Verified target')+(call.forced?' · lower-confidence deadline call':''));
    return {title:label+dirName(call.direction),detail,style:cls(call.direction)};
  }
  if(now>=s.target-CALL_CUTOFF_MS)return {title:'DEADLINE MISSED',detail:recorded?'Older call was made after the deadline.':'No usable directional data before 1:30. No late call or backdating.',style:'muted'};
  return {title:'WAITING FOR CALL',detail:'Target 1:35 remaining · hard cutoff before 1:30.',style:'hold'};
}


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
let quoteDirty=false,quoteRecalcTimer=null,liveStructureDirty=true,lastRoundMaintenance=0,maintenanceBoundary=-1,lastLiveAlertFresh=null,forecastProcessing=null,historyIssue='',lastRepairAttempt=0,repairFailures=0;
// Forecasts are still synchronous on every accepted market tick. Present
// only the newest reading on a coalesced foreground animation frame.
const DISPLAY_MS=33,QUOTE_RECALC_MS=16,DISPLAY_IDLE_MS=100,MODEL_QUOTE_MS=5000;
let framePending=false,renderBusy=false,lastFastPaint=-Infinity,readyForDisplayAt=null;
const displayDelaySamples=[];
function queueDisplay(){
  if(framePending||renderBusy||document.hidden||typeof window.requestAnimationFrame!=='function')return;
  framePending=true;window.requestAnimationFrame(paintLiveFrame);
}
function paintLiveFrame(){
  if(document.hidden){framePending=false;return;}
  if(performance.now()-lastFastPaint<DISPLAY_MS-1){window.requestAnimationFrame(paintLiveFrame);return;}
  framePending=false;renderFast();
}
function recordDisplayDelay(){
  if(readyForDisplayAt===null)return;
  displayDelaySamples.push(performance.now()-readyForDisplayAt);
  if(displayDelaySamples.length>128)displayDelaySamples.shift();
  readyForDisplayAt=null;
}
function percentile95(samples){return samples.length?[...samples].sort((a,b)=>a-b)[Math.ceil(samples.length*.95)-1]:null;}
let learning=Learn.init(),learningStorageOK=true,baseForecasts={},marketForecasts={},lastLearningCheck=0;
const Quality=window.BTCQuality,QUALITY_KEY='btc5m:btcForecastQuality_v1';
let qualityState=Quality?.init(),qualityCache=qualityState?Quality.build(qualityState):null,qualityStorageOK=true,qualityTimer=null;
if(Quality)try{qualityState=Quality.restore(JSON.parse(localStorage.getItem(QUALITY_KEY)||'null'));qualityCache=Quality.build(qualityState);}catch{qualityStorageOK=false;}
function flushQuality(){if(!qualityState)return;clearTimeout(qualityTimer);qualityTimer=null;try{localStorage.setItem(QUALITY_KEY,JSON.stringify(qualityState));qualityStorageOK=true;}catch{qualityStorageOK=false;}}
function saveQuality(){if(qualityTimer===null)qualityTimer=setTimeout(flushQuality,500);}
window.addEventListener('pagehide',()=>{if(qualityTimer!==null)flushQuality();});
const Patterns=window.BTCPatternLearning,BEHAVIOR_KEY='btc5m:btcBehaviorPatternLearning_v1';
let behaviorLearning=Patterns?.init()||null,behaviorStorageOK=true;
if(Patterns)try{behaviorLearning=Patterns.restore(JSON.parse(localStorage.getItem(BEHAVIOR_KEY)||'null'));}catch{behaviorStorageOK=false;}
function saveBehavior(){if(!behaviorLearning)return;try{localStorage.setItem(BEHAVIOR_KEY,JSON.stringify(behaviorLearning));behaviorStorageOK=true;}catch{behaviorStorageOK=false;}}
try{learning=Learn.restore(JSON.parse(localStorage.getItem(LEARN_KEY)||'null'));}catch{learningStorageOK=false;}
function saveLearning(){try{localStorage.setItem(LEARN_KEY,JSON.stringify(learning));learningStorageOK=true;}catch{learningStorageOK=false;}}
function save(){try{localStorage.setItem(KEY,JSON.stringify(state));storageOK=true;}catch{storageOK=false;}}
let marketState=Markets.init(),marketTrackers={},marketStatus={},marketCursor=0,marketAnnounced={},marketPolls=new Map(),marketRequests=new Map(),backendCooldownUntil=0,manualSlotId='',chartCorrections={},marketQuotes=new Map(),marketBooks=new Map(),quotePolls=new Map(),quoteRequests=new Map(),provisionalTargets=new Map(),providerBenchmarks=new Map(),polySocket=null,polySocketKey='',polySocketRetry=0,polySocketHeartbeat=0,polySocketSeen=0,polyAssetQuotes=new Map(),polyBooksByAsset=new Map();
try{chartCorrections=JSON.parse(localStorage.getItem('btc5m:btcChartCorrections_v1')||'{}')||{};}catch{}
try{marketState=Markets.restore(JSON.parse(localStorage.getItem(MARKET_KEY)||'null'));}catch{}
function saveCorrections(){try{localStorage.setItem('btc5m:btcChartCorrections_v1',JSON.stringify(chartCorrections));}catch{storageOK=false;}}
function saveMarkets(){try{localStorage.setItem(MARKET_KEY,JSON.stringify(marketState));}catch{storageOK=false;}}
function ingestTargets(items){
  let changed=false;const now=Date.now(),active=new Set(activeMarkets(now).map(s=>s.id));
  for(const item of items||[]){
    if(!item||typeof item.id!=='string'||!item.id.startsWith('Polymarket|5|'))continue;
    const d=item.data;if(d&&(d.id!==item.id||d.market!=='Polymarket'||d.h!==PRIMARY_H))continue;
    if(active.has(item.id)&&d?.id===item.id){
      if(d.quote&&Number.isFinite(d.quote.at)&&d.quote.at<=now+5000){
        const old=marketQuotes.get(item.id);
        if(!old||d.quote.at>=old.at){marketQuotes.set(item.id,d.quote);markQuoteDirty();if(d.quote.tokens&&old?.tokens&&(old.tokens.up!==d.quote.tokens.up||old.tokens.down!==d.quote.tokens.down)){marketBooks.delete(item.id);quotePolls.delete(item.id);quoteRequests.delete(item.id);}}
      }
      if(Number.isFinite(d.provisionalEntry)&&d.provisionalEntry>0&&!marketState.rounds[item.id]){provisionalTargets.set(item.id,{entry:d.provisionalEntry,source:d.source});dirty=true;liveStructureDirty=true;}
      if(Number.isFinite(d.benchmarkPrice)&&d.benchmarkPrice>0&&Number.isFinite(d.benchmarkAt)&&d.benchmarkAt<=now+5000&&now-d.benchmarkAt<30000){
        const old=providerBenchmarks.get(item.id);if(!old||d.benchmarkAt>=old.at){providerBenchmarks.set(item.id,{price:d.benchmarkPrice,at:d.benchmarkAt});markQuoteDirty();}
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
function markQuoteDirty(){
  quoteDirty=true;
  if(quoteRecalcTimer===null)quoteRecalcTimer=setTimeout(()=>{quoteRecalcTimer=null;if(quoteDirty)recalc();},QUOTE_RECALC_MS);
  queueDisplay();
}
function quoteFor(s,now=Date.now()){
  if(now>=s.target)return null;
  const fresh=q=>q&&Number.isFinite(q.at)&&q.at<=now+5000&&now-q.at<=20000&&(Number.isFinite(q.up)||Number.isFinite(q.down));
  const book=marketBooks.get(s.id),snapshot=marketQuotes.get(s.id);
  const up=polyAssetQuotes.get(snapshot?.tokens?.up),down=polyAssetQuotes.get(snapshot?.tokens?.down);
  const valid=x=>x&&now-x.at<=20000&&x.at<=now+5000;
  if(s.market==='Polymarket'&&valid(up)&&valid(down)){
    const stream={up:up.mid,down:down.mid,upBid:up.bid,upAsk:up.ask,downBid:down.bid,downAsk:down.ask,at:Math.min(up.at,down.at),source:'Polymarket live order book',kind:'book',upDepth:up.bidDepth,upAskDepth:up.askDepth,downDepth:down.bidDepth,downAskDepth:down.askDepth,depthAt:up.depthAt&&down.depthAt?Math.min(up.depthAt,down.depthAt):null};
    if(!fresh(book)||stream.at>=book.at)return stream;
  }
  return fresh(book)?book:fresh(snapshot)?snapshot:null;
}
function modelQuoteFor(s,now){const q=quoteFor(s,now);return q&&Number.isFinite(q.at)&&now>=q.at&&now-q.at<=MODEL_QUOTE_MS?q:null;}
function connectPolyOrders(){
  const now=Date.now(),assets=[...new Set(activeMarkets(now).filter(s=>s.market==='Polymarket').flatMap(s=>Object.values(marketQuotes.get(s.id)?.tokens||{})).filter(Boolean))].sort();
  const key=assets.join('|');
  for(const asset of polyAssetQuotes.keys())if(!assets.includes(asset))polyAssetQuotes.delete(asset);
  for(const asset of polyBooksByAsset.keys())if(!assets.includes(asset))polyBooksByAsset.delete(asset);
  if(polySocket&&key===polySocketKey&&(polySocket.readyState===0||polySocket.readyState===1)&&now-polySocketSeen<25000){
    if(polySocket.readyState===1&&now-polySocketHeartbeat>=10000){try{polySocket.send('PING');polySocketHeartbeat=now;}catch{}}
    return;
  }
  if(polySocket){const old=polySocket;polySocket=null;try{old.close();}catch{}}
  // A reconnect breaks delta continuity. Keep display quotes but drop depth.
  polyBooksByAsset.clear();for(const [asset,q] of polyAssetQuotes)polyAssetQuotes.set(asset,{asset,bid:q.bid,ask:q.ask,mid:q.mid,at:q.at});
  if(!assets.length)return;
  if(key===polySocketKey&&now<polySocketRetry)return;
  polySocketKey=key;polySocketRetry=now+5000;polySocketSeen=now;
  let socket;try{socket=new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');polySocket=socket;}catch{return;}
  socket.onopen=()=>{if(polySocket!==socket)return;try{socket.send(JSON.stringify({type:'market',assets_ids:assets,custom_feature_enabled:true}));polySocketHeartbeat=Date.now();polySocketSeen=Date.now();}catch{}};
  socket.onmessage=e=>{if(polySocket!==socket)return;polySocketSeen=Date.now();if(e.data==='PONG')return;try{
    for(const q of Markets.socketBookUpdates(polyBooksByAsset,JSON.parse(e.data),Date.now(),new Set(assets))){if(!assets.includes(q.asset))continue;const last=polyAssetQuotes.get(q.asset);if(!last||q.at>=last.at){polyAssetQuotes.set(q.asset,q);markQuoteDirty();}}
  }catch{}};
  socket.onerror=()=>{if(polySocket===socket)try{socket.close();}catch{}};
  socket.onclose=()=>{if(polySocket===socket){polySocket=null;polySocketRetry=Date.now()+5000;}};
}
async function refreshMarketBooks(force=false){
  const now=Date.now(),current=activeMarkets(now),wanted=new Set(current.map(s=>s.id));
  for(const map of [marketQuotes,marketBooks,quotePolls,quoteRequests,provisionalTargets,providerBenchmarks])for(const id of map.keys())if(!wanted.has(id))map.delete(id);
  connectPolyOrders();
  await Promise.all(current.filter(s=>s.market==='Polymarket').map(async s=>{
    const tokens=marketQuotes.get(s.id)?.tokens,request=quoteRequests.get(s.id);
    if(!tokens?.up||!tokens?.down||request&&now-request.at<12000||!force&&now-(quotePolls.get(s.id)||0)<4000)return;
    const tag={at:now};quoteRequests.set(s.id,tag);quotePolls.set(s.id,now);
    try{const q=await Markets.fetchPolyBooks(tokens,json,Date.now);
      const latest=marketQuotes.get(s.id)?.tokens;
      if(q&&quoteRequests.get(s.id)===tag&&Date.now()<s.target&&latest?.up===tokens.up&&latest?.down===tokens.down){marketBooks.set(s.id,q);markQuoteDirty();}
    }catch{}
    finally{if(quoteRequests.get(s.id)===tag)quoteRequests.delete(s.id);}
  }));
}
// The website's target-price endpoint previously refused browser access.
 // Use public Gamma metadata only; no further requests to that endpoint.
const gammaListPolls=new Map();
async function fetchFiveMinuteTarget(s,now,onPartial){
  const direct=Markets.url(s),list=Markets.gammaQuery(s),page=Markets.webPriceUrl(s);
  let directMatch=false;
  return Markets.fetchTarget(s,async uri=>{
    if(uri===page)throw Error('Website price endpoint disabled; public data mode');
    // The same Gamma market is usually returned by both slug endpoints.
    // Keep the list fallback, but don't query both every time the active
    // event exists without a target.
    if(uri===list&&directMatch){
      if(now-(gammaListPolls.get(s.id)||0)<60000)throw Error('Gamma list fallback paced');
      gammaListPolls.set(s.id,now);
    }
    const raw=await json(uri);
    if(uri===direct)directMatch=!!Markets.parse(s,raw,now);
    return raw;
  },now,onPartial);
}
async function refreshMarketTargets(force=false){
  const now=Date.now();
  if(Markets.expire(marketState,now)){saveMarkets();dirty=true;}
  const current=activeMarkets(now),old=Object.values(marketState.rounds).filter(r=>r.market==='Polymarket'&&r.h===PRIMARY_H&&!r.manual&&r.target<=now);
  const tail=old.length?Array.from({length:Math.min(4,old.length)},(_,i)=>old[(marketCursor+i)%old.length]):[];
  marketCursor+=tail.length;
  const requests=[...current,...tail.map(r=>Markets.spec(r.market,r.h,r.time))];
  const currentIds=new Set(current.map(s=>s.id)),wanted=new Set([...currentIds,...old.map(r=>r.id)]);
  let corrected=false;for(const id of Object.keys(chartCorrections))if(!currentIds.has(id)){delete chartCorrections[id];corrected=true;}
  if(corrected){saveCorrections();dirty=true;}
  for(const id of Object.keys(marketStatus))if(!wanted.has(id))delete marketStatus[id];
  for(const id of marketPolls.keys())if(!wanted.has(id))marketPolls.delete(id);
  for(const id of gammaListPolls.keys())if(!wanted.has(id))gammaListPolls.delete(id);
  for(const [id,p] of marketRequests)if(!wanted.has(id)||now-p.at>19000){if(wanted.has(id)&&p.backend)backendCooldownUntil=now+30000;marketRequests.delete(id);}
  const due=requests.filter(r=>{
    const record=marketState.rounds[r.id],delay=r.target<=now?30000:!record||record.manual?12000:15000;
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
    try{emit(await fetchFiveMinuteTarget(r,Date.now(),emit));}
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
function directBenchmark(now=Date.now()){const b=sources.chainlinkTwap;return b?.status?.startsWith('Live')&&Number.isFinite(b.price)&&b.price>0&&b.eventTime<=now&&now-b.eventTime<=5000&&now-b.receivedAt<=5000&&now>=b.receivedAt?{price:b.price,at:b.eventTime}:null;}
function orderDepth(q,now){if(q?.kind!=='book'||!Number.isFinite(q.depthAt)||now-q.depthAt>3000||q.depthAt>now||!([q.upDepth,q.upAskDepth,q.downDepth,q.downAskDepth].every(x=>Number.isFinite(x)&&x>=0)))return null;const a=q.upDepth+q.downAskDepth,b=q.upAskDepth+q.downDepth;return a+b>0?(a-b)/(a+b):null;}
function directionalEstimate(f){
  if(!f||![1,-1].includes(f.direction)||!Number.isFinite(f.score)||Math.sign(f.score)!==f.direction)return null;
  const up=Number.isFinite(f.qualityUp)?f.qualityUp:Learn.baselineProbability(f.score);
  return f.direction===1?up:1-up;
}
function estimateText(p){
  return Number.isFinite(p)?(Math.floor((p+1e-12)*1000)/10).toFixed(1)+'%':'—';
}
function updateMarketPredictions(prepared,now,current,quotes){
  marketForecasts={};
  if(!alertFresh(now)){marketTrackers={};for(const s of current)makeDeadlineCall(s,marketState.rounds[s.id],null,{now,eventTime,receivedAt,venue,price,seq:tickSeq},quotes[PRIMARY_H]?.Polymarket);return;}
  let changed=false,learned=false,behaviorChanged=false;
  const obs={now,eventTime,receivedAt,venue,price,seq:tickSeq};
  const ids=new Set(current.map(r=>r.id));
  for(const id of Object.keys(marketTrackers))if(!ids.has(id))delete marketTrackers[id];
  for(const spec of current){
    const r=marketState.rounds[spec.id];if(!r){
      const proxy=openingReference(spec,now),base=baseForecasts[PRIMARY_H];
      const f=proxy?Markets.adjusted(base,{...spec,entry:proxy.entry},price,now):base;
      if(f)marketForecasts[spec.id]=f; // no official training, alert, lock, or scoring
      makeDeadlineCall(spec,null,f,obs,quotes[PRIMARY_H]?.Polymarket);continue;
    }
    const base=Markets.adjusted(baseForecasts[r.h],r,price,now);
    let f=base;
    if(base&&!r.manual&&r.verifiedAt<=now&&receivedAt>=r.verifiedAt){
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
    if(Quality&&qualityCache&&r.market==='Polymarket'&&r.h===PRIMARY_H&&!r.manual&&f&&prepared&&eventTime>=r.time&&receivedAt>=r.verifiedAt){
      const q=quotes[PRIMARY_H]?.Polymarket,flow=orderDepth(q,now),cross=window.BTCCross?.read(price,venue);
      const e=Quality.evaluate(qualityCache,r,f,prepared,{quote:q,flow,cross:cross?.basis,benchmark:r.benchmarkKind==='chainlink-twap60'?directBenchmark(now):null},now);
      if(e){if(Quality.capture(qualityState,r,e,now))saveQuality();f=e.forecast;}
    }
    if(window.BTCShadow)BTCShadow.capture(r,f,prepared,quotes[r.h]?.Polymarket,now);
    marketForecasts[r.id]=f;
    changed=makeDeadlineCall(spec,r,r.manual?baseForecasts[PRIMARY_H]:f,obs,quotes[PRIMARY_H]?.Polymarket)||changed;
    if(!r.venue||!f)continue;
    const tracker=marketTrackers[r.id]||(marketTrackers[r.id]={});
    changed=Model.observeRound({monitors:{[r.h+'|'+r.time]:r}},r.h,tracker,f,obs,{officialMarket:true,directionalEstimate:directionalEstimate(f),calibrated:f.qualityCalibrated===true})||changed;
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
function switchVenue(v){if(venue===v)return;openingTracker.reset();venue=v;candles=[];confirmed=new Map();price=null;eventTime=receivedAt=0;lastSeed=0;seen.clear();lastTradeId=null;historyIssue='';lastRepairAttempt=0;repairFailures=0;tracker={};marketTrackers={};forecasts={};baseForecasts={};marketForecasts={};dirty=true;liveStructureDirty=true;}
function extras(h=15,now=Date.now(),active=activeMarkets(now)){
  const out={};for(const k of ['polymarket','spy']){const s=sources[k],limit=k==='polymarket'?MODEL_QUOTE_MS:30000;if(!s||!Number.isFinite(s.receivedAt)||now-s.receivedAt>limit||s.receivedAt>now||!Number.isFinite(s.eventTime)||now-s.eventTime>limit||s.eventTime>now||!s.status?.startsWith('Live'))continue;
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
  if(now-lastLearningCheck>=2000){lastLearningCheck=now;if(Quality&&qualityState&&Quality.resolve(qualityState,marketState.history,now)){qualityCache=Quality.build(qualityState);saveQuality();liveStructureDirty=true;}if(window.BTCShadow){BTCShadow.resolve(marketState.history,now);BTCShadow.render();}learned=Learn.resolveMarkets(learning,marketState.history,now)||learned;if(Patterns&&behaviorLearning&&Patterns.resolve(behaviorLearning,marketState.history,now)){saveBehavior();liveStructureDirty=true;}}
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
const processingSamples=[];
function recalc(){
  const started=performance.now(),now=Date.now();
  quoteDirty=false;
  // Keep the model current on the tick itself, with no Worker transfer or
  // stale-result race. Never calculate across missing exchange-minute slots.
  const window=Model.liveWindow(candles,eventTime),recent=window.rows;
  if(!fresh(now)||!recent){
    const issue=!fresh(now)?'Waiting for a fresh exchange trade':('Repairing candle history · '+window.missing.length+' missing minute'+(window.missing.length===1?'':'s'));
    if(historyIssue!==issue){historyIssue=issue;liveStructureDirty=true;}
    forecasts={};baseForecasts={};marketForecasts={};tracker={};marketTrackers={};forecastProcessing=null;readyForDisplayAt=null;for(const s of activeMarkets(now))makeDeadlineCall(s,marketState.rounds[s.id],null,{now,eventTime,receivedAt,venue,price,seq:tickSeq},modelQuoteFor(s,now));queueDisplay();return;
  }
  if(historyIssue){historyIssue='';liveStructureDirty=true;}
  repairFailures=0;
  let changed=false,learned=false;
  const obs={now,eventTime,receivedAt,venue,price,seq:tickSeq},current=activeMarkets(now),quotes={5:{},15:{}};
  // All five scopes see the same tick, quote snapshot and wall time. Common
  // EMA/MACD/RSI and learning features are calculated just once per tick.
  for(const slot of current)quotes[slot.h][slot.market]=modelQuoteFor(slot,now);
  const extra=Object.fromEntries(H.map(h=>[h,extras(h,now,current)]));
  baseForecasts=Model.predictPair(state,recent,price,extra);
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
  forecastProcessing=performance.now()-started;processingSamples.push(forecastProcessing);if(processingSamples.length>128)processingSamples.shift();
  readyForDisplayAt=performance.now();queueDisplay();
}

function trade(p,t,v,id){
  const started=performance.now(),now=Date.now();if(v!==venue||!Number.isFinite(p)||p<=0||!Number.isFinite(t)||t>now+1000||now-t>15000||t<eventTime)return;
  const dedup=v+'|'+(id==null?'t:'+t+'|'+p:'id:'+id);if(dedup&&seen.has(dedup))return;
  if(dedup){seen.add(dedup);if(seen.size>1000)seen.delete(seen.values().next().value);}
  const opening=openingTracker.push(p,t,v,now);if(opening)saveFreeOpening(opening,now);
  price=p;eventTime=t;receivedAt=now;lastTradeId=id;tickSeq++;const minute=Math.floor(t/M)*M;
  const last=candles.at(-1),c=last?.time===minute?last:candles.findLast(row=>row.time===minute);
  if(c&&!confirmed.has(minute)){c.high=Math.max(c.high,p);c.low=Math.min(c.low,p);c.close=p;}
  else if(!c){candles.push({time:minute,open:p,high:p,low:p,close:p});if(last&&last.time>minute)candles.sort((a,b)=>a.time-b.time);}
  if(candles.length>300)candles=candles.slice(-300);dirty=true;marketError='';
  if(now-lastRoundMaintenance>=200||Model.roundStart(now,5)!==maintenanceBoundary)processRounds(now);
  recalc();
  processing=performance.now()-started;
}
async function json(url){const c=new AbortController(),timer=setTimeout(()=>c.abort(),8000);try{const r=await fetch(url,{signal:c.signal,cache:'no-store'});if(!r.ok){const e=Error('HTTP '+r.status);e.status=r.status;const h=r.headers?.get?.('Retry-After');if(h){const seconds=Number(h);e.retryAfter=Number.isFinite(seconds)?Math.max(0,seconds*1000):Math.max(0,Date.parse(h)-Date.now());}throw e;}return await r.json();}finally{clearTimeout(timer);}}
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
const krakenBase='https://api.kraken.com/0/public/';
const recentHistoryURL=(eventAt,range=false)=>{
  if(!range||!Number.isFinite(eventAt)||eventAt<=0)return cb+'/candles?granularity=60';
  const end=Math.floor(eventAt/M)*M+M,start=end-61*M;
  return cb+'/candles?granularity=60&start='+encodeURIComponent(new Date(start).toISOString())+'&end='+encodeURIComponent(new Date(end).toISOString());
};
function candidateWindow(rows,tick,p){
  const minute=Math.floor(tick/M)*M,map=new Map(rows.filter(validC).map(c=>[c.time,{...c}]));
  const c=map.get(minute);if(c){c.close=p;c.high=Math.max(c.high,p);c.low=Math.min(c.low,p);}else map.set(minute,{time:minute,open:p,high:p,low:p,close:p});
  return Model.liveWindow([...map.values()].sort((a,b)=>a.time-b.time),tick).rows;
}
async function krakenSnapshot(){
  const requestedAt=Date.now(),[ticks,ohlc]=await Promise.all([json(krakenBase+'Trades?pair=XBTUSD&count=10'),json(krakenBase+'OHLC?pair=XBTUSD&interval=1')]);
  if(ticks.error?.length||ohlc.error?.length)throw Error('Kraken API error');
  const list=Object.entries(ticks.result||{}).find(([k])=>k!=='last')?.[1],raw=Object.entries(ohlc.result||{}).find(([k])=>k!=='last')?.[1],tick=list?.at(-1),t=Math.floor(Number(tick?.[2])*1000),p=Number(tick?.[0]);
  if(!Array.isArray(raw)||!(p>0)||!Number.isFinite(t)||t>Date.now()+1000||Date.now()-t>5000)throw Error('Stale or invalid Kraken data');
  const rows=krakenRows(raw);if(!candidateWindow(rows,t,p))throw Error('Kraken candle window incomplete');
  return {rows,t,p,id:tick[6]??null,requestedAt};
}
async function refresh(force=false){
  if(restBusy)return;restBusy=true;
  try{
    const requestTime=Date.now(),boundary=Model.roundStart(requestTime,5),window=Model.liveWindow(candles,eventTime);
    const gap=!!eventTime&&!window.rows,repairDue=gap&&requestTime-lastRepairAttempt>=5000;
    const boundaryMissing=requestTime-boundary<=Model.ROUND_GRACE&&Model.closeAt(confirmed,boundary)===null;
    const seed=force||boundaryMissing||requestTime-lastSeed>M||candles.length<60||repairDue;
    if(repairDue)lastRepairAttempt=requestTime;
    const currentCoinbase=venue==='Coinbase',live=currentCoinbase&&alertFresh(requestTime);
    // If the live socket is healthy, fetch history alone. Do not serialize a
    // ticker HTTP round trip in front of candle repair.
    if(live&&!seed)return;
    const needHistory=seed||!currentCoinbase;
    const history=needHistory?json(recentHistoryURL(eventTime,currentCoinbase&&repairDue)).then(raw=>Array.isArray(raw)?coinbaseRows(raw):null).catch(()=>null):Promise.resolve(null);
    const ticker=live?Promise.resolve(null):json(cb+'/ticker').then(tick=>{
      const t=Date.parse(tick?.time),p=Number(tick?.price);
      if(venue==='Coinbase'&&p>0&&Number.isFinite(t)&&t<=Date.now()+1000&&Date.now()-t<=5000)trade(p,t,'Coinbase',tick.trade_id);
      return tick;
    }).catch(()=>null);
    const fallback=!currentCoinbase?krakenSnapshot().then(k=>{
      if(venue==='Kraken'){merge(k.rows,k.requestedAt);lastSeed=Date.now();trade(k.p,k.t,'Kraken',k.id);processRounds();recalc();}
      return k;
    }).catch(()=>null):null;
    const [rows,tick]=await Promise.all([history,ticker]);
    const tickTime=Date.parse(tick?.time),p=Number(tick?.price),good=p>0&&Number.isFinite(tickTime)&&tickTime<=Date.now()+1000&&Date.now()-tickTime<=5000;
    if(venue==='Coinbase'){
      if(rows){merge(rows,requestTime);lastSeed=Date.now();}
      if(good)trade(p,tickTime,'Coinbase',tick.trade_id);
      if(fresh()){processRounds();recalc();}
      if(rows&&!Model.liveWindow(candles,eventTime).rows)repairFailures++;
      else if(!rows&&repairDue)repairFailures++;
      // Remain with a healthy stream if its candle window can calculate.
      if(alertFresh()&&(Model.liveWindow(candles,eventTime).rows||repairFailures<2)){
        if(needHistory&&!rows)marketError='History repair retrying; live stream continues';
        return;
      }
    }else if(good&&rows&&candidateWindow(rows,tickTime,p)){
      // Switch back only with a complete real Coinbase window, so an isolated
      // Coinbase ticker cannot knock out a working Kraken fallback.
      switchVenue('Coinbase');merge(rows,requestTime);lastSeed=Date.now();trade(p,tickTime,'Coinbase',tick.trade_id);processRounds();recalc();return;
    }
    try{
      const k=fallback?await fallback:await krakenSnapshot();if(!k)throw Error('Alternate exchange data unavailable');
      // A recovered Coinbase window takes priority over a slower REST fallback.
      if(venue==='Coinbase'&&alertFresh()&&Model.liveWindow(candles,eventTime).rows)return;
      if(fallback&&venue==='Kraken'&&alertFresh()&&Model.liveWindow(candles,eventTime).rows)return;
      switchVenue('Kraken');merge(k.rows,k.requestedAt);lastSeed=Date.now();trade(k.p,k.t,'Kraken',k.id);processRounds();recalc();
    }catch(e){marketError=fresh()?'Candle recovery retrying: '+e.message:'Market data unavailable — retrying: '+e.message;}
  }catch(e){marketError='Market data unavailable — retrying: '+e.message;}
  finally{restBusy=false;}
}
let socketStarted=0,socketSeen=0;
function connectBTC(){
  clearTimeout(wsTimer);const now=Date.now();if(ws&&(ws.readyState===0||ws.readyState===1)){if(now-(socketSeen||socketStarted)<20000)return;const stale=ws;ws=null;try{stale.close();}catch{}}
  try{ws=new WebSocket('wss://ws-feed.exchange.coinbase.com');socketStarted=now;socketSeen=0;}catch{wsTimer=setTimeout(connectBTC,5000);return;}
  const socket=ws;ws.onopen=()=>{if(ws!==socket)return;socket.send(JSON.stringify({type:'subscribe',product_ids:['BTC-USD'],channels:['ticker','heartbeat']}));};
  ws.onmessage=e=>{if(ws!==socket)return;try{const m=JSON.parse(e.data);if(m.type!=='ticker'||m.product_id!=='BTC-USD')return;const t=Date.parse(m.time);if(!Number.isFinite(t)||Date.now()-t>15000||t>Date.now()+1000||!(Number(m.price)>0))return;socketSeen=Date.now();if(venue!=='Coinbase')return;trade(Number(m.price),t,'Coinbase',m.trade_id);}catch{}};
  ws.onerror=()=>{if(ws===socket)socket.close();};ws.onclose=()=>{if(ws===socket){ws=null;wsTimer=setTimeout(connectBTC,5000);}};
}
function connectBackend(){
  const generation=++backendGeneration;clearTimeout(backendTimer);if(backend)backend.close();releaseBackendRequests();sources={};
  const raw=$('backendUrl').value.trim(),token=$('backendToken').value;
  if(!raw){status('backendStatus','Optional backend not connected');return;}
  let url;try{url=new URL(raw);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error();if(url.protocol==='http:'&&!['localhost','127.0.0.1'].includes(url.hostname))throw Error();url.protocol=url.protocol==='https:'?'wss:':'ws:';url.pathname='/ws';}catch{status('backendStatus','Enter an HTTPS backend address');return;}
  try{localStorage.setItem('btc5m:btc_backend_url',raw);}catch{}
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
  const ref=r||p&&{...s,entry:p.entry},f=alertFresh(now)?(ref?(marketForecasts[s.id]||Markets.adjusted(baseForecasts[s.h],ref,price,now)):baseForecasts[s.h]):null;
  return {ref,f,gap:ref&&fresh(now)?price-ref.entry:null,quoteLean:f?0:freshQuoteDirection(modelQuoteFor(s,now),now)};
}
// Display-only callouts: report actual forecasts, recorded locks and feed state.
function marketCallout(s,r,f,now){
  const verified=!!(r&&!r.manual&&Number.isFinite(r.verifiedAt)&&r.verifiedAt>0&&r.verifiedAt<=now&&Number.isFinite(r.entry)&&r.entry>0);
  const live=alertFresh(now)&&(!r?.venue||r.venue===venue),lock=verified?r.lock:null,d=f?.direction;
  const estimate=live&&verified?directionalEstimate(f):null;
  const agreement=Number.isFinite(estimate)?estimateText(estimate)+' estimated '+dirName(d)+(f.qualityCalibrated?' (calibrated)':' (uncalibrated)')+' · '+f.agreement+'% model agreement':f&&live?f.agreement+'% model agreement · '+(verified?'no directional estimate':'provisional, not a win probability'):'Waiting for fresh model data';
  let lockTitle='WATCHING',lockDetail='Locks on the first eligible tick at ≥71% model-estimated chance.',lockClass='hold';
  if(lock&&[1,-1].includes(lock.direction)){
    lockTitle='LOCKED '+dirName(lock.direction);lockClass=cls(lock.direction);
    lockDetail=fmt(lock.at)+' · '+(Number.isFinite(lock.estimatedProbability)?estimateText(lock.estimatedProbability)+(lock.calibrated?' calibrated estimate at lock':' model estimate at lock (uncalibrated)'):lock.agreement+'% agreement at legacy lock');
    if(!live)lockDetail+=' · Live alerts paused';
    else if(f&&d===-lock.direction)lockDetail+=' · Live reading now opposes lock';
  }else if(!verified){lockTitle='UNLOCKED';lockDetail='Waiting for a verified market target.';lockClass='muted';}
  else if(!live||!f){lockTitle='PAUSED';lockDetail='Waiting for fresh, complete market data.';lockClass='muted';}
  else if(s.target-now<10000){lockTitle='UNLOCKED';lockDetail='Round ending; no new lock.';}
  else if(Number.isFinite(estimate)&&estimate>=Model.MARKET_LOCK_PROBABILITY){lockDetail='Threshold reached; awaiting next eligible fresh tick.';}
  let reading;
  if(!live){const lean=freshQuoteDirection(modelQuoteFor(s,now),now);reading=lean?'Live Polymarket quote leans '+dirName(lean)+' · not a model probability. Waiting for fresh BTC trades.':'Live signals paused — waiting for fresh same-venue trades.';}
  else if(!f){const lean=freshQuoteDirection(modelQuoteFor(s,now),now);reading=lean?'Polymarket quote leans '+dirName(lean)+' · model waiting for complete candle history.':historyIssue||'Waiting for a complete candle history before reading the model.';}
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
    if(f.qualityPromoted)reading+=' Validated challenger blend active.';
    if(!verified)reading='Unverified target. '+reading;
  }
  return {lockTitle,lockDetail,lockClass,reading,agreement,deadline:deadlineReading(s,r,now)};
}
function calloutHTML(key,x){
  return '<div id="liveDeadlineState'+key+'" class="prediction-lock '+x.deadline.style+'"><span class="callout-label">DIRECTION CALL · BEFORE 1:30 LEFT</span><b id="liveDeadlineTitle'+key+'">'+esc(x.deadline.title)+'</b><small id="liveDeadlineDetail'+key+'">'+esc(x.deadline.detail)+'</small></div><div class="prediction-lock '+x.lockClass+'" id="liveLockState'+key+'"><span class="callout-label">71% CONFIDENCE LOCK</span><b id="liveLockTitle'+key+'">'+esc(x.lockTitle)+'</b><small id="liveLockDetail'+key+'">'+esc(x.lockDetail)+'</small></div>';
}
function aiReadingHTML(key,x){
  return '<div class="ai-reading"><div class="callout-label">AI READING</div><p id="liveAIReading'+key+'">'+esc(x.reading)+'</p><small id="liveMarketAgreement'+key+'">'+esc(x.agreement)+'</small></div>';
}
function updateFastReadings(now){
  status('price',money(price));status('age',eventTime?Math.max(0,(now-eventTime)/1000).toFixed(1)+'s':'—');
  status('processing','Local tick processing: '+(processing===null?'—':processing.toFixed(3)+' ms'));
  status('predictionProcessing','Full prediction calculation: '+(forecastProcessing===null?'—':forecastProcessing.toFixed(3)+' ms')+' · 33 ms foreground display target');
  for(const s of activeMarkets(now).filter(s=>s.market==='Polymarket'&&s.h===PRIMARY_H)){
    const r=marketState.rounds[s.id],p=openingReference(s,now),{ref,f,gap,quoteLean}=marketReading(s,r,p,now),key=marketField(s);
    liveText('liveMarketSignal'+key,f?dirName(f.direction):quoteLean?dirName(quoteLean)+' · QUOTE':'WAITING','signal '+cls(f?.direction??quoteLean));
    const callout=marketCallout(s,r,f,now),lockEl=$('liveLockState'+key),lockClass='prediction-lock '+callout.lockClass;
    if(lockEl&&lockEl.className!==lockClass)lockEl.className=lockClass;
    const deadlineEl=$('liveDeadlineState'+key),deadlineClass='prediction-lock '+callout.deadline.style;if(deadlineEl&&deadlineEl.className!==deadlineClass)deadlineEl.className=deadlineClass;
    liveText('liveDeadlineTitle'+key,callout.deadline.title);liveText('liveDeadlineDetail'+key,callout.deadline.detail);
    liveText('liveLockTitle'+key,callout.lockTitle);
    liveText('liveLockDetail'+key,callout.lockDetail);
    liveText('liveAIReading'+key,callout.reading);
    liveText('liveMarketAgreement'+key,callout.agreement);
    liveText('liveMarketSpot'+key,money(fresh(now)?price:null));
    liveText('liveMarketGap'+key,gap===null?'—':(gap>=0?'+':'−')+money(Math.abs(gap)),cls(gap===null?0:Math.sign(gap)));
    const q=quoteFor(s,now),cents=x=>Number.isFinite(x)?(x*100).toFixed(1).replace(/\.0$/,'')+'¢':'—';
    liveText('liveUpLabel'+key,'UP '+(q?.kind==='book'?'mid':'quote'));liveText('liveDownLabel'+key,'DOWN '+(q?.kind==='book'?'mid':'quote'));
    liveText('liveUpQuote'+key,cents(q?.up));liveText('liveDownQuote'+key,cents(q?.down));
    liveText('liveUpBook'+key,q?.kind==='book'?'Bid '+cents(q.upBid)+' · Ask '+cents(q.upAsk):'');
    liveText('liveDownBook'+key,q?.kind==='book'?'Bid '+cents(q.downBid)+' · Ask '+cents(q.downAsk):'');
    liveText('liveQuoteAge'+key,q?q.source+' · '+Math.max(0,Math.floor((now-q.at)/1000))+'s old':'Contract quote unavailable — retrying');
    const sec=Math.max(0,Math.ceil((s.target-now)/1000));liveText('liveCountdown'+key,Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'));
    const b=providerBenchmarks.get(s.id),direct=r?.benchmarkKind==='chainlink-twap60'?directBenchmark(now):null,benchmark=direct?.price??(b&&now-b.at<15000?b.price:null);
    liveText('liveBenchmark'+key,money(benchmark));liveText('liveBenchmarkLabel'+key,direct?'Chainlink 60s TWAP':'Provider benchmark');
    const benchmarkRow=$('liveBenchmarkRow'+key);if(benchmarkRow)benchmarkRow.hidden=benchmark===null;

  }
  recordDisplayDelay();
}
function renderFast(){
  lastFastPaint=performance.now();renderBusy=true;
  try{
    const now=Date.now(),key=H.map(h=>Model.roundStart(now,h)).join('|');
    // A new round, lock, flip, verified target or freshness transition requires
    // immediate structural redraw. Between those events update only text/classes.
    if(quoteDirty||deadlineDue(now))recalc();
    if(liveStructureDirty||key!==lastUI||fresh(now)!==lastFresh||alertFresh(now)!==lastLiveAlertFresh){render();return;}
    updateFastReadings(now);
  }finally{renderBusy=false;}
}
// Visible accuracy is calculated from settled provider outcomes, not fluctuations
// in the live price or unverified/manual targets. Score predictions and locks separately.
function verifiedResults(history){
  const scored=(r,p)=>{const result=Markets.verifiedResult(r,p);return result?{direction:p.direction,result:result.toUpperCase()}:null;};
  return history.filter(r=>r.market==='Polymarket'&&r.h===PRIMARY_H&&!r.manual&&Number.isFinite(r.verifiedAt)&&r.verifiedAt>0&&[1,-1].includes(r.actual)&&Number.isFinite(r.resolvedAt)&&r.resolvedAt>=r.target).map(r=>({h:r.h,time:r.time,target:r.target,actual:r.actual,prediction:scored(r,r.prediction),lock:scored(r,r.lock),lockPolicy:r.lock?.lockPolicy})).filter(r=>r.prediction||r.lock).sort((a,b)=>b.target-a.target||b.h-a.h);
}
let lastAccuracyKey='',lastMarketHTMLKey='';
function renderAccuracy(){
  const list=$('accuracyHistory'),totals=$('accuracyTotals');if(!list||!totals)return;
  const history=marketState.history,first=history[0],reports=Patterns&&behaviorLearning?[Patterns.report(behaviorLearning,PRIMARY_H)]:[];
  const total=marketState.verifiedStats?.['Polymarket|5'];
  const key=[history.length,first?.id,first?.resolvedAt,first?.prediction?.result,first?.lock?.result,total?.prediction.correct,total?.prediction.incorrect,total?.lock.correct,total?.lock.incorrect,...reports.map(r=>r.rounds+'|'+r.enabled),behaviorStorageOK].join('|');
  if(key===lastAccuracyKey)return;lastAccuracyKey=key;
  const rows=verifiedResults(history);
  const count=(h,kind)=>{const eligible=rows.filter(r=>r.h===h&&r[kind]),correct=total?.[kind]?.correct??eligible.filter(r=>r[kind].result==='CORRECT').length,wrong=total?.[kind]?.incorrect??eligible.length-correct,n=correct+wrong;return {correct,wrong,n,accuracy:n?(100*correct/n).toFixed(1)+'%':'—'};};
  const counts=(x)=>'<span class="up">'+x.correct+' correct</span><span class="muted"> / </span><span class="down">'+x.wrong+' wrong</span>';
  const p=count(PRIMARY_H,'prediction'),l=count(PRIMARY_H,'lock');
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
  status('predictionProcessing','Full prediction calculation: '+(forecastProcessing===null?'—':forecastProcessing.toFixed(3)+' ms')+' · 33 ms foreground display target');
  const p95=percentile95(processingSamples),displayP95=percentile95(displayDelaySamples);
  status('qualityStatus','5m v3 · '+(qualityCache?qualityCache.rounds+' verified research rounds · '+(qualityCache.phases.some(x=>x.calibration.pass)?'calibration validated':'calibration collecting')+(qualityStorageOK?'':' · storage unavailable'):'Research loading')+(p95===null?'':' · calc p95 '+p95.toFixed(2)+' ms')+(displayP95===null?'':' · UI dispatch p95 '+displayP95.toFixed(1)+' ms')+(eventTime?' · feed ~'+(receivedAt-eventTime)+' ms':'')+(directBenchmark(Date.now())?' · TWAP live':''));
  status('connection',fresh()?venue+' • '+(venue==='Coinbase'&&ws?.readyState===1?'WebSocket + REST':'REST fallback')+(marketError?' • '+marketError:''):marketError||'Waiting for fresh BTC data');
  const now=Date.now();sampleExtras(now);processRounds(now);if(quoteDirty||deadlineDue(now)||!fresh(now)||!Object.keys(baseForecasts).length)recalc();
  const boundaryKey=H.map(h=>Model.roundStart(now,h)).join('|');if(lastUI!==boundaryKey){lastUI=boundaryKey;dirty=true;}
  const official=activeMarkets(now).map(s=>({spec:s,record:marketState.rounds[s.id],correction:chartCorrections[s.id],provisional:openingReference(s,now),quote:quoteFor(s,now),benchmark:providerBenchmarks.get(s.id)}));
  const marketClass=s=>s.market==='Kalshi'?'kalshi':String(s.h);
  const marketKey=JSON.stringify(official.filter(({spec})=>spec.market==='Polymarket'&&spec.h===PRIMARY_H).map(({spec:s,record:r,provisional:p})=>[s.id,venue,deadlineCalls[s.id]?.at,r?.entry,r?.verifiedAt,r?.manual,r?.source,r?.benchmarkKind,r?.prediction?.at,r?.lock?.at,r?.flipCount,r?.lastDirection,p?.entry,p?.source,marketStatus[s.id]]));
  if(lastMarketHTMLKey!==marketKey){lastMarketHTMLKey=marketKey;
  $('marketForecast').innerHTML=official.filter(({spec})=>spec.market==='Polymarket'&&spec.h===PRIMARY_H).map(({spec:s,record:r,provisional:p,quote:q,benchmark:b})=>{
    const sec=Math.max(0,Math.ceil((s.target-now)/1000)),{ref,f,gap,quoteLean}=marketReading(s,r,p,now),l=r?.lock,flip=r?.flips?.at(-1),field=marketField(s);
    const callout=marketCallout(s,r,f,now);
    const cents=x=>Number.isFinite(x)?(x*100).toFixed(1).replace(/\.0$/,'')+'¢':'—';
    const quoteHTML='<div class="quote-pair"><div><small id="liveUpLabel'+field+'">UP '+(q?.kind==='book'?'mid':'quote')+'</small><b class="up" id="liveUpQuote'+field+'">'+cents(q?.up)+'</b><small id="liveUpBook'+field+'">'+(q?.kind==='book'?'Bid '+cents(q.upBid)+' · Ask '+cents(q.upAsk):'')+'</small></div><div><small id="liveDownLabel'+field+'">DOWN '+(q?.kind==='book'?'mid':'quote')+'</small><b class="down" id="liveDownQuote'+field+'">'+cents(q?.down)+'</b><small id="liveDownBook'+field+'">'+(q?.kind==='book'?'Bid '+cents(q.downBid)+' · Ask '+cents(q.downAsk):'')+'</small></div></div><small id="liveQuoteAge'+field+'">'+esc(q?q.source+' · '+Math.max(0,Math.floor((now-q.at)/1000))+'s old':'Contract quote unavailable — retrying')+'</small>';
    const direct=r?.benchmarkKind==='chainlink-twap60'?directBenchmark(now):null,benchmark=direct?.price??(b&&now-b.at<15000?b.price:null);
    const link=r?.link||(s.slug?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m');
    return '<section class="panel round-panel"><div class="sectiontop"><h2>'+esc(Markets.label(s))+' prediction</h2><span class="target-swatch target-'+marketClass(s)+'"></span></div><small>'+fmt(s.time)+' → '+fmt(s.target)+'</small><div class="target-price">'+(s.h===PRIMARY_H&&!ref?'Official target unavailable':money(ref?.entry))+'</div><small>'+esc(r?(r.manual?'Manual reference · official target still unverified':'Official price to beat · '+(r.source||s.market)):p?(p.source+' · PROVISIONAL · official target unavailable'):(s.h===PRIMARY_H?'Automatic target verification pending · live quotes remain available. '+(marketStatus[s.id]||'Retrying provider'):marketStatus[s.id]||'Waiting for provider target'))+'</small>'+quoteHTML+'<div class="row"><span>Live BTC spot · '+esc(venue)+'</span><span id="liveMarketSpot'+field+'">'+money(fresh()?price:null)+'</span></div>'+'<div class="row" id="liveBenchmarkRow'+field+'"'+(benchmark===null?' hidden':'')+'><span id="liveBenchmarkLabel'+field+'">'+(direct?'Chainlink 60s TWAP':'Provider benchmark')+'</span><span id="liveBenchmark'+field+'">'+money(benchmark)+'</span></div><div class="row"><span>Contract closes</span><span id="liveCountdown'+field+'">'+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')+'</span></div>'+calloutHTML(field,callout)+'<div id="liveMarketSignal'+field+'" class="signal '+cls(f?.direction??quoteLean)+'">'+(f?dirName(f.direction):quoteLean?dirName(quoteLean)+' · QUOTE':'WAITING')+'</div>'+aiReadingHTML(field,callout)+'<div class="row"><span>Spot vs '+(r&&!r.manual?'official target':'unverified reference')+' (proxy)</span><span id="liveMarketGap'+field+'" class="'+cls(gap===null?0:Math.sign(gap))+'">'+(gap===null?'—':(gap>=0?'+':'−')+money(Math.abs(gap)))+'</span></div>'+(flip?'<div class="flip-alert"><b>FLIP ALERT · '+dirName(flip.from)+' → '+dirName(flip.to)+'</b><small>'+fmt(flip.at)+' · '+r.flipCount+' this round</small>'+(l&&r.lastDirection===-l.direction?'<strong>Live direction opposes recorded lock.</strong>':'')+'</div>':'')+'<a href="'+esc(link)+'" target="_blank" rel="noopener">View market</a></section>';
  }).join('');}
  updateFastReadings(now);
  syncManualTarget(now);
  renderAccuracy();
  const alerts=[];for(const {spec:s,record:r} of official){if(s.market!=='Polymarket'||s.h!==PRIMARY_H)continue;const flip=r?.flips?.at(-1);if(!flip)continue;const id=r.id+'|'+r.flipCount;if(marketAnnounced[s.market+'|'+s.h]!==id){marketAnnounced[s.market+'|'+s.h]=id;alerts.push(Markets.label(s)+' flip alert '+dirName(flip.from)+' to '+dirName(flip.to));}}
  if(alerts.length)status('marketFlipAnnouncement',alerts.join('. '));
  liveStructureDirty=false;
}
function selectedManualSlot(now=Date.now()){
  const value=$('marketSelect').value||'Polymarket|5';
  return activeMarkets(now).find(s=>Markets.key(s.market,s.h)===value);
}
function syncManualTarget(now=Date.now()){
  const s=selectedManualSlot(now);if(!s)return;
  if(manualSlotId!==s.id){manualSlotId=s.id;$('manualPrice').value='';status('manualFeedback','');}
  const r=marketState.rounds[s.id];
  $('manualApply').disabled=false;$('manualClear').disabled=!Object.hasOwn(chartCorrections,s.id)&&!r?.manual;
  status('manualWindow',Markets.label(s)+' · '+fmt(s.time)+' → '+fmt(s.target)+(r&&!r.manual?' · Official target '+money(r.entry)+'; correction affects the graph only.':r?.manual?' · Saved manual reference '+money(r.entry)+' (unverified).':' · Copy the price to beat from the exact Polymarket window.'));
  status('targetFeedStatus',r&&!r.manual?'Official target received.':'Free public-data mode · Gamma checks continue. Estimated references are never verified.');
  const marketLink=$('manualMarketLink');if(marketLink)marketLink.href='https://polymarket.com/event/'+s.slug;
}
$('marketSelect').onchange=()=>{manualSlotId='';syncManualTarget();};
$('manualApply').onclick=()=>{
  const now=Date.now(),s=selectedManualSlot(now),value=$('manualPrice').value.trim();
  if(!s||s.id!==manualSlotId){syncManualTarget(now);return;}
  if(!value||!Number.isFinite(Number(value))||Number(value)<=0){status('manualFeedback','Enter a valid positive BTC dollar price.');return;}
  const official=marketState.rounds[s.id];
  if(official&&!official.manual){chartCorrections[s.id]=Number(value);saveCorrections();dirty=true;render();draw();status('manualFeedback','Graph line corrected for this round only. Official predictions and settlement stay unchanged.');return;}
  if(Markets.manualTarget(marketState,s,Number(value),now)){delete marketTrackers[s.id];saveMarkets();dirty=true;liveStructureDirty=true;recalc();render();draw();status('manualFeedback','Manual reference applied for this round only. Unverified; excluded from verified accuracy.');}
  else status('manualFeedback','Target unchanged or already verified.');
};
$('manualClear').onclick=()=>{const s=selectedManualSlot();if(!s||s.id!==manualSlotId){syncManualTarget();return;}let changed=false;if(Object.hasOwn(chartCorrections,s.id)){delete chartCorrections[s.id];saveCorrections();changed=true;}const r=marketState.rounds[s.id];if(r?.manual){delete marketState.rounds[s.id];delete marketTrackers[s.id];saveMarkets();changed=true;}if(changed){$('manualPrice').value='';dirty=true;liveStructureDirty=true;recalc();render();draw();status('manualFeedback','Manual reference or chart correction cleared. Automatic target checks continue.');}};
function draw(){
  const canvas=$('chart'),rect=canvas.getBoundingClientRect(),w=rect.width,h=rect.height;if(!w||!h)return;
  const d=Math.min(devicePixelRatio||1,3),pw=Math.round(w*d),ph=Math.round(h*d);
  if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;dirty=true;}if(!dirty)return;dirty=false;
  const ctx=canvas.getContext('2d');if(!ctx)return;ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,w,h);
  const data=candles.slice(-Number($('range').value)).filter(validC);
  status('chartStatus',data.length?data.length+' one-minute '+venue+' candles · '+(fresh()?'live':'last available (stale)')+(historyIssue?' · '+historyIssue:''):'Waiting for real candles; no simulated prices.');
  const now=Date.now(),active=activeMarkets(now).filter(s=>s.market==='Polymarket'&&s.h===PRIMARY_H).map(s=>marketState.rounds[s.id]||(openingReference(s,now)?{...s,...openingReference(s,now),provisional:true}:null)).filter(r=>r&&Number.isFinite(r.entry)).map(r=>({...r,price:Number.isFinite(chartCorrections[r.id])?chartCorrections[r.id]:r.entry,start:r.time}));
  if(!data.length){
    // Show published targets even when the separate spot-candle feed is blocked.
    // Do not invent candlesticks or a current BTC price.
    ctx.fillStyle='#9caabd';ctx.font='12px system-ui';ctx.fillText('Waiting for spot candles…',12,19);
    if(active.length){
      const values=active.map(r=>r.price),lo=Math.min(...values),hi=Math.max(...values),pad=Math.max((hi-lo)*.15,1);
      for(const target of active){
        const y=h-21-(target.price-lo+pad)/(hi-lo+2*pad)*(h-49);
        const color=target.provisional||target.manual?'#eac16b':target.market==='Kalshi'?'#f2a05b':target.h===5?'#53c9ff':'#c694ff';
        ctx.strokeStyle=color;ctx.fillStyle=color;ctx.setLineDash(target.market==='Kalshi'?[3,5]:target.h===5?[7,4]:[]);
        ctx.beginPath();ctx.moveTo(8,y);ctx.lineTo(w-82,y);ctx.stroke();ctx.setLineDash([]);ctx.fillText(target.price.toFixed(2),w-77,y+3);
      }
    }return;
  }
  const activeIds=new Set(active.map(r=>r.id)),histories=marketState.history.filter(p=>p.market==='Polymarket'&&p.h===PRIMARY_H&&!activeIds.has(p.id)&&p.target>=data[0].time&&p.time<=data.at(-1).time&&Number.isFinite(p.entry));
  const lineValues=[...active.map(x=>x.price),...histories.map(x=>x.entry)];
  const l=8,r=w-77,top=12,b=h-24,hi=Math.max(...data.map(c=>c.high),price||0,...lineValues),lo=Math.min(...data.map(c=>c.low),price||Infinity,...lineValues),pad=Math.max((hi-lo)*.08,.01),min=lo-pad,max=hi+pad,y=p=>b-(p-min)/(max-min)*(b-top);
  ctx.font='10px system-ui';ctx.fillStyle='#9caabd';ctx.strokeStyle='#29384b';
  for(let i=0;i<=4;i++){const py=top+(b-top)*i/4;ctx.beginPath();ctx.moveTo(l,py);ctx.lineTo(r,py);ctx.stroke();ctx.fillText(Math.round(max-(max-min)*i/4).toLocaleString('en-US'),r+5,py+3);}
  const start=data[0].time,end=data.at(-1).time,slots=Math.max(1,(end-start)/M+1),step=(r-l)/slots,xAt=t=>Math.max(l,Math.min(r,l+(t-start)/M*step));
  for(const c of data){const x=l+((c.time-start)/M+.5)*step;ctx.strokeStyle=ctx.fillStyle=c.close>=c.open?'#2cdb9c':'#ff6c7d';ctx.beginPath();ctx.moveTo(x,y(c.high));ctx.lineTo(x,y(c.low));ctx.stroke();ctx.fillRect(x-Math.max(.7,step*.3),Math.min(y(c.open),y(c.close)),Math.max(1.4,step*.6),Math.max(1,Math.abs(y(c.open)-y(c.close))));}
  if(Number.isFinite(price)){ctx.strokeStyle='#eac16b';ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(l,y(price));ctx.lineTo(r,y(price));ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#eac16b';ctx.fillText(price.toFixed(2),r+4,Math.max(10,y(price)-4));}
  function drawTarget(market,h,value,from,to,current,unverified=false){
    if(to<start||from>end+M)return;
    ctx.globalAlpha=current?1:.37;ctx.strokeStyle=unverified?'#eac16b':market==='Kalshi'?'#f2a05b':h===5?'#53c9ff':'#c694ff';ctx.lineWidth=h===PRIMARY_H?2.5:1.5;ctx.setLineDash(market==='Kalshi'?[3,5]:h===5?[7,4]:[]);
    ctx.beginPath();ctx.moveTo(xAt(from),y(value));ctx.lineTo(xAt(to),y(value));ctx.stroke();ctx.setLineDash([]);ctx.globalAlpha=1;ctx.lineWidth=1;
  }
  for(const p of histories)drawTarget(p.market,p.h,p.entry,p.time,p.target,false);
  for(const h of [PRIMARY_H])for(const target of active.filter(r=>r.h===h)){
    // Display active price levels across the chart for readability, even on
    // the first minute of a new round. A dot marks the true opening boundary.
    drawTarget(target.market,h,target.price,start,end+M,true,!!(target.provisional||target.manual));
    if(target.start>=start&&target.start<=end+M){ctx.fillStyle=target.provisional||target.manual?'#eac16b':target.market==='Kalshi'?'#f2a05b':h===5?'#53c9ff':'#c694ff';ctx.beginPath();ctx.arc(xAt(target.start),y(target.price),h===PRIMARY_H?4:2.5,0,2*Math.PI);ctx.fill();}
  }
  ctx.fillStyle='#9caabd';ctx.fillText(fmt(start),l,h-5);ctx.textAlign='right';ctx.fillText(fmt(end),r,h-5);ctx.textAlign='left';
}
$('range').onchange=()=>{dirty=true;draw();};
$('connect').onclick=connectBackend;$('refresh').onclick=()=>{connectBTC();refresh(true);refreshMarketTargets(true);};
$('reset').onclick=()=>{if(confirm('Erase only five-minute learning, weights, history and pending forecasts on this browser?')){state=Model.init();marketState=Markets.init();freeOpening=null;openingTracker.reset();try{localStorage.removeItem(FREE_OPEN_KEY);}catch{}deadlineCalls={};saveDeadlineCalls();learning=Learn.init();behaviorLearning=Patterns?.init()||null;saveBehavior();if(Quality){qualityState=Quality.init();qualityCache=Quality.build(qualityState);flushQuality();}lastAccuracyKey='';window.BTCShadow?.reset();saveLearning();lastLearningRender=-Infinity;baseForecasts={};marketForecasts={};marketTrackers={};marketAnnounced={};marketPolls.clear();chartCorrections={};saveCorrections();forecasts={};tracker={};announced={};status('flipAnnouncement','');status('marketFlipAnnouncement','');save();saveMarkets();refreshMarketTargets();render();}};
$('export').onclick=()=>{const blob=new Blob([JSON.stringify({...state,officialMarkets:marketState,deadlineCalls,continuousLearning:learning,behaviorPatternLearning:behaviorLearning,forecastQuality:qualityState,shadowResearch:window.BTCShadow?.export()},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='btc5m-learning.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
window.addEventListener('resize',()=>{dirty=true;draw();});if('ResizeObserver'in window)new ResizeObserver(()=>{dirty=true;draw();}).observe($('chart'));
window.addEventListener('online',()=>{connectBTC();refresh(true);refreshMarketTargets(true);});document.addEventListener('visibilitychange',()=>{if(document.hidden){if(qualityTimer!==null)flushQuality();}else{connectBTC();refresh(true);refreshMarketTargets(true);render();dirty=true;draw();}});
try{$('backendUrl').value=localStorage.getItem('btc5m:btc_backend_url')||'';}catch{}
if($('backendUrl').value)connectBackend();
connectBTC();refresh(true);refreshMarketTargets();render();draw();
function scheduleBoundaryRefresh(){
  const now=Date.now(),next=Model.roundStart(now,5)+5*M;
  setTimeout(()=>{refresh(true);refreshMarketTargets(true);dirty=true;render();scheduleBoundaryRefresh();},Math.max(1,next-now+150));
}
scheduleBoundaryRefresh();
function scheduleCallDeadline(){
  const now=Date.now(),s=activeMarkets(now)[0],due=s.target-CALL_LEAD_MS;
  const next=now<due?due:s.target;
  setTimeout(()=>{if(deadlineDue(Date.now()))recalc();renderFast();scheduleCallDeadline();},Math.max(1,next-now));
}
scheduleCallDeadline();
setInterval(()=>{connectBTC();refresh();recoverOtherVenue();},5000);setInterval(()=>refreshMarketTargets(),1000);setInterval(()=>refreshMarketBooks(),1000);setInterval(render,1000);setInterval(()=>{if(performance.now()-lastFastPaint>=DISPLAY_MS-1)renderFast();},DISPLAY_IDLE_MS);setInterval(draw,100);

// Read-only 5m forecast bridge. No credentials or account actions.
window.addEventListener('message',e=>{if(e.origin!=='https://btc-adaptive-trader.onrender.com'||e.data?.type!=='BTC_FORECAST_REQUEST_V1'||!e.source)return;const now=Date.now(),rows=[];if(fresh(now)&&now-eventTime<5000){for(const s of activeMarkets(now)){const r=marketState.rounds[s.id],f=marketForecasts[s.id];if(!r||r.manual||!r.verifiedAt||!f||!Number.isFinite(r.entry)||r.target<=now||![-1,0,1].includes(f.direction))continue;rows.push({h:r.h,marketId:r.marketId,entry:r.entry,end:r.target,direction:f.direction,agreement:f.agreement});}}e.source.postMessage({type:'BTC_FORECAST_V1',at:now,rows},e.origin);});

