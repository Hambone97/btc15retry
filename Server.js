'use strict';
require('dotenv').config();
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),WebSocket=require('ws');
const {WebSocketServer}=WebSocket,MarketTargets=require('./market-targets');
const env=process.env,token=env.DASHBOARD_TOKEN||'',origin=env.ALLOWED_ORIGIN||'';
if((env.KALSHI_API_KEY_ID||env.POLYMARKET_UP_ASSET_ID||env.ALPACA_API_KEY||env.CHAINLINK_API_KEY||env.ENABLE_BACKGROUND_RESEARCH==='true')&&!token)throw Error('Set a private DASHBOARD_TOKEN before enabling optional feeds.');
const files={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/model.js':'model.js','/continuous-learning.js':'continuous-learning.js','/market-targets.js':'market-targets.js','/music.js':'music.js','/assets/classical-focus.mp3':'assets/classical-focus.mp3','/assets/moonlit-piano.mp3':'assets/moonlit-piano.mp3','/assets/cello-garden.mp3':'assets/cello-garden.mp3','/assets/quiet-strings.mp3':'assets/quiet-strings.mp3','/assets/morning-harp.mp3':'assets/morning-harp.mp3','/style.css':'style.css','/legacy-index.html':'legacy-index.html'};
for(const name of ['pattern-learning.js','order-flow.js','cross-exchange.js','confidence-calibration.js','historical-replay.js','model-promotion.js','mistake-analysis.js','signal-filter.js','shadow-research.js','research-worker.js','forecast-quality.js','prediction-worker.js'])files['/'+name]=name;
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/health'){
    const now=Date.now(),research=sources.research,twap=sources.chainlinkTwap;
    // Keep this public readiness endpoint free of market values, secrets, and model data.
    res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
    res.end(JSON.stringify({ok:true,research:{enabled:env.ENABLE_BACKGROUND_RESEARCH==='true',recentHeartbeat:!!(research&&research.receivedAt>0&&now-research.receivedAt<45000),collecting:!!(research?.status==='Live research'&&research.lastCheckpointAt>0&&now-research.lastCheckpointAt<360000)},chainlink:{configured:!!(env.CHAINLINK_API_KEY&&env.POLY_CLOB_API_KEY&&env.POLY_CLOB_API_SECRET&&env.POLY_CLOB_API_PASSPHRASE),live:!!(twap?.status?.startsWith('Live')&&Number.isFinite(twap.eventTime)&&now-twap.eventTime>=0&&now-twap.eventTime<=5000)}}));return;
  }
  const file=files[url.pathname];if(!file){res.writeHead(404);res.end('Not found');return;}
  const full=path.join(__dirname,file),isMusic=file.endsWith('.mp3');
  res.setHeader('Content-Type',isMusic?'audio/mpeg':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':'application/javascript');
  // Safari and other mobile audio players use byte-range requests.
  let options;
  if(isMusic){
    let size;try{size=fs.statSync(full).size;}catch{res.writeHead(404);res.end('Music unavailable');return;}
    res.setHeader('Accept-Ranges','bytes');res.setHeader('Cache-Control','public, max-age=86400');
    const range=req.headers.range;
    if(range){
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);let start,end;
      if(match&&match[1]){start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),size-1):size-1;}
      else if(match&&match[2]){start=Math.max(0,size-Number(match[2]));end=size-1;}
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||start>=size){res.writeHead(416,{'Content-Range':'bytes */'+size});res.end();return;}
      res.statusCode=206;res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size);res.setHeader('Content-Length',end-start+1);options={start,end};
    }else res.setHeader('Content-Length',size);
  }
  if(req.method==='HEAD'){res.end();return;}
  const stream=fs.createReadStream(full,options);stream.on('error',()=>{if(!res.headersSent)res.writeHead(500);res.end('Unable to read dashboard file');});stream.pipe(res);
});
const wss=new WebSocketServer({noServer:true,maxPayload:4096}),clients=new Set(),sources={};
const equal=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y);};
server.on('upgrade',(req,socket,head)=>{
  if(req.url!=='/ws'||(origin&&req.headers.origin!==origin&&req.headers.origin!==('https://'+req.headers.host)&&req.headers.origin!==('http://'+req.headers.host))){socket.destroy();return;}
  wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));
});
const targetCache=new Map();
async function officialTarget(s,onPartial){
  const now=Date.now(),cached=targetCache.get(s.id);
  if(cached&&(cached.pending||now-cached.at<4000)){
    if(cached.pending){cached.listeners.add(onPartial);for(const item of cached.partial)onPartial(item);}
    return cached.promise;
  }
  const record={at:now,pending:true,listeners:new Set([onPartial]),partial:[]};
  const emit=data=>{const item={id:s.id,data,done:false};record.partial.push(item);for(const fn of record.listeners)fn(item);};
  record.promise=MarketTargets.fetchTarget(s,async url=>{const response=await fetch(url,{signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});if(!response.ok)throw Error('Provider HTTP '+response.status);return response.json();},now,emit)
    .then(data=>({id:s.id,data,done:true})).catch(()=>({id:s.id,error:true,done:true})).finally(()=>{record.pending=false;record.listeners.clear();record.at=Date.now();});
  targetCache.set(s.id,record);if(targetCache.size>150)targetCache.delete(targetCache.keys().next().value);return record.promise;
}
function enableTargets(ws){
  let last=0;const busy=new Set();
  const send=item=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'market_targets',items:[item]}));};
  ws.on('message',async raw=>{
    try{
      const message=JSON.parse(raw),now=Date.now();if(message.type!=='market_targets'||now-last<700||!Array.isArray(message.requests))return;
      const requested=message.requests.slice(0,8).map(x=>MarketTargets.spec(x?.market,x?.h,x?.time)).filter(s=>s&&s.time<=now&&s.target>=now-MarketTargets.RECOVERY&&!busy.has(s.id));
      if(!requested.length)return;last=now;
      await Promise.all(requested.map(async s=>{busy.add(s.id);try{send(await officialTarget(s,send));}finally{busy.delete(s.id);}}));
    }catch{ /* Invalid request or disconnected client. */ }
  });
}
wss.on('connection',ws=>{
  const timer=setTimeout(()=>ws.close(1008,'Authentication required'),5000);
  ws.once('message',raw=>{try{const m=JSON.parse(raw);if(m.type!=='auth'||!equal(m.token||'',token)){ws.close(1008,'Authentication failed');return;}clearTimeout(timer);clients.add(ws);ws.send(JSON.stringify({type:'snapshot',sources}));enableTargets(ws);}catch{ws.close(1008,'Invalid authentication');}});
  ws.on('close',()=>{clearTimeout(timer);clients.delete(ws);});ws.on('error',()=>clients.delete(ws));
});
function publish(name,data){
  sources[name]={...sources[name],...data};const line=JSON.stringify({type:'source',name,data:sources[name]});
  for(const ws of clients)if(ws.readyState===WebSocket.OPEN&&ws.bufferedAmount<128000)ws.send(line);
}
function unavailable(name,status){publish(name,{status,receivedAt:0});}
function stream(name,url,options,subscribe,onMessage,ping){
  let ws,heartbeat,watch,retry=1000,last=Date.now();
  function connect(){
    try{ws=new WebSocket(url,typeof options==='function'?options():options||{});}catch{unavailable(name,'Configuration/connection error');setTimeout(connect,30000);return;}
    ws.on('open',()=>{retry=1000;last=Date.now();unavailable(name,'Awaiting data');subscribe(ws);if(ping)heartbeat=setInterval(()=>{if(ws.readyState===1)ws.send('PING');},10000);watch=setInterval(()=>{if(Date.now()-last>90000)ws.terminate();else if(ws.readyState===1)ws.ping();},30000);});
    ws.on('pong',()=>{last=Date.now();});
    ws.on('message',raw=>{last=Date.now();if(raw.toString()==='PONG')return;try{onMessage(JSON.parse(raw),ws);}catch{ /* reject malformed messages */ }});
    ws.on('error',()=>ws.terminate());ws.on('close',()=>{clearInterval(heartbeat);clearInterval(watch);unavailable(name,'Disconnected; retrying');setTimeout(connect,retry);retry=Math.min(30000,retry*2);});
  }connect();
}
function stamp(value){if(value==null||value==='')return null;const n=Number(value);if(Number.isFinite(n)&&n>0)return n<1e12?n*1000:n;const t=Date.parse(value);return Number.isFinite(t)?t:null;}
const val=x=>x!==null&&x!==undefined&&x!==''&&Number.isFinite(Number(x))?Number(x):NaN;
function quote(name,bid,ask,t,expiry,market){
  const now=Date.now(),eventTime=stamp(t),previous=sources[name]?.eventTime;
  if(!Number.isFinite(eventTime)||eventTime>now+1000||now-eventTime>30000||(Number.isFinite(previous)&&eventTime<previous))return;
  bid=val(bid);ask=val(ask);
  if(!Number.isFinite(bid)||!Number.isFinite(ask)||bid<0||ask>1||ask<bid||ask-bid>.25||now>=expiry){publish(name,{status:'Unavailable / wide or expired quote',receivedAt:0,eventTime,expiry,market});return;}
  publish(name,{status:'Live',price:(bid+ask)/2,spread:ask-bid,eventTime,receivedAt:now,expiry,market});
}
function startKalshi(){
  const ticker=env.KALSHI_UP_TICKER,expiry=Date.parse(env.KALSHI_EXPIRY||'');
  if(!ticker||!env.KALSHI_API_KEY_ID||!env.KALSHI_PRIVATE_KEY_PATH||!(expiry>Date.now()))return unavailable('kalshi','Configure active UP contract, expiry and credentials');
  const route='/trade-api/ws/v2';
  stream('kalshi','wss://api.elections.kalshi.com'+route,()=>{
    const timestamp=String(Date.now()),signature=crypto.sign('sha256',Buffer.from(timestamp+'GET'+route),{key:fs.readFileSync(env.KALSHI_PRIVATE_KEY_PATH),padding:crypto.constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64');
    return {headers:{'KALSHI-ACCESS-KEY':env.KALSHI_API_KEY_ID,'KALSHI-ACCESS-TIMESTAMP':timestamp,'KALSHI-ACCESS-SIGNATURE':signature}};
  },ws=>ws.send(JSON.stringify({id:1,cmd:'subscribe',params:{channels:['ticker'],market_tickers:[ticker]}})),msg=>{
    if(msg.type==='error')return unavailable('kalshi','Subscription error');
    const d=msg.msg;if(msg.type!=='ticker'||!d||d.market_ticker!==ticker)return;
    const bid=d.yes_bid_dollars??(Number.isFinite(val(d.yes_bid))?val(d.yes_bid)/100:NaN),ask=d.yes_ask_dollars??(Number.isFinite(val(d.yes_ask))?val(d.yes_ask)/100:NaN);
    quote('kalshi',bid,ask,d.ts_ms??d.ts,expiry,ticker);
  });
}
function startPoly(){
  const asset=env.POLYMARKET_UP_ASSET_ID,expiry=Date.parse(env.POLYMARKET_EXPIRY||'');
  if(!asset||!(expiry>Date.now()))return unavailable('polymarket','Configure active UP token and expiry');
  stream('polymarket','wss://ws-subscriptions-clob.polymarket.com/ws/market',null,ws=>ws.send(JSON.stringify({type:'market',assets_ids:[asset],custom_feature_enabled:true})),raw=>{
    for(const m of Array.isArray(raw)?raw:[raw]){
      if(m.event_type==='market_resolved'&&m.assets_ids?.includes(asset)){unavailable('polymarket','Contract resolved');continue;}
      if(m.event_type==='price_change'){for(const p of m.price_changes||[])if(p.asset_id===asset)quote('polymarket',p.best_bid,p.best_ask,m.timestamp,expiry,asset);continue;}
      if(m.asset_id!==asset)continue;
      if(m.event_type==='best_bid_ask')quote('polymarket',m.best_bid,m.best_ask,m.timestamp,expiry,asset);
      if(m.event_type==='book')quote('polymarket',Math.max(...(m.bids||[]).map(x=>Number(x.price))),Math.min(...(m.asks||[]).map(x=>Number(x.price))),m.timestamp,expiry,asset);
    }
  },true);
}
function startSpy(){
  const feed=env.ALPACA_FEED||'iex';if(!env.ALPACA_API_KEY||!env.ALPACA_API_SECRET||!['iex','sip'].includes(feed))return unavailable('spy','Configure Alpaca IEX or SIP credentials');
  let points=[];
  stream('spy','wss://stream.data.alpaca.markets/v2/'+feed,null,ws=>ws.send(JSON.stringify({action:'auth',key:env.ALPACA_API_KEY,secret:env.ALPACA_API_SECRET})),(raw,ws)=>{
    for(const m of Array.isArray(raw)?raw:[raw]){
      if(m.T==='success'&&m.msg==='authenticated')ws.send(JSON.stringify({action:'subscribe',trades:['SPY']}));
      if(m.T==='error')unavailable('spy','Authentication or subscription error');
      if(m.T!=='t'||m.S!=='SPY')continue;
      const p=val(m.p),time=stamp(m.t);if(!(p>0)||!time||Date.now()-time>30000||time>Date.now()+1000||time<(points.at(-1)?.time||0))continue;
      points=points.filter(x=>x.time>=time-360000);points.push({p,time});const base=points.find(x=>x.time>=time-300000&&x.time<=time-240000);
      publish('spy',{status:'Live '+feed.toUpperCase(),price:p,eventTime:time,receivedAt:Date.now(),change:base?(p/base.p-1)*100:null});
    }
  });
}
function startTwap(){
  if(!env.CHAINLINK_API_KEY||!env.POLY_CLOB_API_KEY||!env.POLY_CLOB_API_SECRET||!env.POLY_CLOB_API_PASSPHRASE)return unavailable('chainlinkTwap','Private TWAP credentials not configured');
  const name='chainlinkTwap';let last=0;
  stream(name,'wss://ws-live-v2.polymarket.com/ws',null,ws=>{last=0;ws.send(JSON.stringify({op:'auth',rid:'a1',auth:{apiKey:env.POLY_CLOB_API_KEY,secret:env.POLY_CLOB_API_SECRET,passphrase:env.POLY_CLOB_API_PASSPHRASE},chainlink_api_key:env.CHAINLINK_API_KEY}));},(m,ws)=>{
    if(m.op==='authed'||m.type==='authed'||m.event==='authed'){ws.send(JSON.stringify({op:'subscribe',rid:'s3',subscriptions:[{channel:'price.crypto.twap',filter:{symbol:'btcusd',window_seconds:60,provider:'chainlink'}}]}));return;}
    if(m.op==='error'||m.type==='error'){unavailable(name,'TWAP authentication/subscription error');return;}
    const p=m.payload;if(m.channel!=='price.crypto.twap'||p?.symbol!=='btcusd'||p.source!=='chainlink'||p.window_seconds!==60)return;
    const rows=Array.isArray(p.data)?p.data:[p],now=Date.now();
    for(const row of rows){const t=Number(row.timestamp),price=Number(row.full_accuracy_value??row.value);if(!Number.isFinite(t)||!Number.isFinite(price)||price<=0||t>now||now-t>5000||t<last)continue;last=t;publish(name,{status:'Live Chainlink 60s TWAP',price,eventTime:t,receivedAt:now});}
  });
}
function startBinance(){
  if(env.ENABLE_BINANCE!=='true')return unavailable('binance','Optional comparison disabled');
  stream('binance','wss://stream.binance.com:9443/ws/btcusdt@trade',null,()=>{},m=>{const p=val(m.p);if(m.e==='trade'&&p>0)publish('binance',{status:'Live BTC/USDT',price:p,eventTime:stamp(m.T),receivedAt:Date.now()});});
}
server.listen(Number(env.PORT)||3000,()=>{console.log('BTC dashboard server listening');startKalshi();startPoly();startSpy();startBinance();startTwap();if(env.ENABLE_BACKGROUND_RESEARCH==='true'){if(!env.RESEARCH_DATA_DIR){unavailable('research','Configure persistent RESEARCH_DATA_DIR');return;}try{require('./background-research')({directory:env.RESEARCH_DATA_DIR,publish:data=>publish('research',data),benchmark:()=>{const b=sources.chainlinkTwap;return b?.status?.startsWith('Live')&&Date.now()-b.eventTime<=5000?{price:b.price,at:b.eventTime}:null;},fetchJson:async url=>{const r=await fetch(url,{signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'}});if(!r.ok)throw Error('HTTP '+r.status);return r.json();}});}catch{unavailable('research','Research storage unavailable');}}});

