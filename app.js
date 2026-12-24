'use strict';
const $=id=>document.getElementById(id),M=60000,Model=BTCModel,KEY='btcAdaptivePredictor_learning_v5',H=Model.H;
const money=x=>Number.isFinite(x)?x.toLocaleString('en-US',{style:'currency',currency:'USD'}):'—';
const et=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
const fmt=t=>Number.isFinite(t)?et.format(t):'—';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const status=(id,v)=>$(id).textContent=v;
let state=Model.init(),storageOK=true;
try{const parsed=JSON.parse(localStorage.getItem(KEY)||'null');if(parsed?.version===5&&parsed.models&&Array.isArray(parsed.pending)&&Array.isArray(parsed.history))state=parsed;}catch{storageOK=false;}
function save(){try{localStorage.setItem(KEY,JSON.stringify(state));storageOK=true;}catch{storageOK=false;}}
let candles=[],venue='Coinbase',price=null,eventTime=0,receivedAt=0,processing=null,ws=null,wsTimer=null,backend=null,backendTimer=null,backendGeneration=0,lastTick=0,restBusy=false,lastSeed=0,dirty=true,lastUI=0,marketError='',forecasts={},sources={},seen=new Set(),lastTradeId=null;
const fresh=()=>price>0&&Date.now()-eventTime<15000&&Date.now()-receivedAt<15000&&eventTime<=Date.now()+5000;
function validC(c){return [c.time,c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.low>0&&c.high>=Math.max(c.open,c.close)&&c.low<=Math.min(c.open,c.close);}
function merge(rows){const map=new Map(candles.map(c=>[c.time,c]));for(const c of rows.filter(validC)){const old=map.get(c.time);if(c.time<Math.floor(Date.now()/M)*M||!old)map.set(c.time,c);else map.set(c.time,{...old,open:c.open,high:Math.max(c.high,old.high),low:Math.min(c.low,old.low)});}candles=[...map.values()].sort((a,b)=>a.time-b.time).slice(-300);dirty=true;}
function switchVenue(v){if(venue===v)return;venue=v;candles=[];price=null;eventTime=receivedAt=0;lastSeed=0;seen.clear();lastTradeId=null;forecasts={};dirty=true;}
function extras(){
  const out={};for(const k of ['kalshi','polymarket','spy']){const s=sources[k];if(!s||!Number.isFinite(s.receivedAt)||Date.now()-s.receivedAt>30000||s.receivedAt>Date.now()+5000||!Number.isFinite(s.eventTime)||Date.now()-s.eventTime>30000||s.eventTime>Date.now()+5000||!s.status?.startsWith('Live'))continue;
    if(k==='spy'){if(Number.isFinite(s.change))out.spy=Math.max(-1,Math.min(1,s.change/.15));}
    else if(s.expiry>Date.now()&&Number.isFinite(s.price)&&s.price>=0&&s.price<=1)out[k]=(s.price-.5)*2;
  }return out;
}
function recalc(allowCreate){
  if(!fresh()||candles.length<60){forecasts={};return;}
  const recent=candles.slice(-60);if(recent.some((c,i)=>i&&c.time-recent[i-1].time!==M)){forecasts={};return;}
  const extra=extras();let changed=false;
  for(const h of H){const f=Model.predict(state,h,recent,price,extra);if(!f)continue;forecasts[h]=f;if(allowCreate)changed=Model.create(state,f,price,eventTime,venue)||changed;}
  if(changed)save();
}
function trade(p,t,v,id){
  const started=performance.now(),now=Date.now();if(v!==venue||!Number.isFinite(p)||p<=0||!Number.isFinite(t)||t>now+5000||now-t>30000||t<eventTime)return;
  const dedup=id==null?null:v+'|'+id;if(dedup&&seen.has(dedup))return;
  if(dedup){seen.add(dedup);if(seen.size>1000)seen.delete(seen.values().next().value);}
  price=p;eventTime=t;receivedAt=now;lastTradeId=id;const minute=Math.floor(t/M)*M;
  const c=candles.at(-1);
  if(!c||c.time<minute)candles.push({time:minute,open:p,high:p,low:p,close:p});
  else if(c.time===minute){c.high=Math.max(c.high,p);c.low=Math.min(c.low,p);c.close=p;}
  candles=candles.slice(-300);dirty=true;marketError='';
  if(Model.resolve(state,p,t,venue,now))save();
  // Do not lose a target trade while the UI is throttled.
  if(now-lastTick>=200){recalc(true);lastTick=now;}
  processing=performance.now()-started;
}
async function json(url){const c=new AbortController(),timer=setTimeout(()=>c.abort(),8000);try{const r=await fetch(url,{signal:c.signal,cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return await r.json();}finally{clearTimeout(timer);}}
const cb='https://api.exchange.coinbase.com/products/BTC-USD';
async function refresh(force=false){
  if(restBusy)return;restBusy=true;
  try{
    // Bulk candle history is seeded and repaired once per minute, not polled at 20 Hz.
    const seed=force||Date.now()-lastSeed>M||candles.length<60;
    try{
      if(venue==='Coinbase'&&fresh()&&!seed)return;
      const req=[json(cb+'/ticker')];if(seed||venue!=='Coinbase')req.push(json(cb+'/candles?granularity=60'));
      const [tick,raw]=await Promise.all(req);
      if(!(Number(tick.price)>0)||!Number.isFinite(Date.parse(tick.time)))throw Error('Invalid Coinbase ticker');
      switchVenue('Coinbase');
      if(raw){if(!Array.isArray(raw))throw Error('Invalid candles');merge(raw.map(c=>({time:Number(c[0])*1000,low:Number(c[1]),high:Number(c[2]),open:Number(c[3]),close:Number(c[4])})));lastSeed=Date.now();}
      trade(Number(tick.price),Date.parse(tick.time),'Coinbase',tick.trade_id);
    }catch(e){
      if(venue==='Coinbase'&&fresh()){marketError='History refresh failed; live stream continues';return;}
      const base='https://api.kraken.com/0/public/',[ticks,ohlc]=await Promise.all([json(base+'Trades?pair=XBTUSD&count=10'),json(base+'OHLC?pair=XBTUSD&interval=1')]);
      if(ticks.error?.length||ohlc.error?.length)throw Error('Kraken API error');
      const list=Object.entries(ticks.result).find(([k])=>k!=='last')?.[1],raw=Object.entries(ohlc.result).find(([k])=>k!=='last')?.[1],tick=list?.at(-1);
      if(!tick||!Array.isArray(raw))throw Error('Invalid Kraken data');
      switchVenue('Kraken');merge(raw.map(c=>({time:Number(c[0])*1000,open:Number(c[1]),high:Number(c[2]),low:Number(c[3]),close:Number(c[4])})));lastSeed=Date.now();
      trade(Number(tick[0]),Math.floor(Number(tick[2])*1000),'Kraken',tick[6]??tick[2]);
    }
  }catch(e){marketError='Market data unavailable — retrying: '+e.message;}
  finally{restBusy=false;}
}
function connectBTC(){
  clearTimeout(wsTimer);if(ws&&(ws.readyState===0||ws.readyState===1))return;
  try{ws=new WebSocket('wss://ws-feed.exchange.coinbase.com');}catch{wsTimer=setTimeout(connectBTC,5000);return;}
  ws.onopen=()=>ws.send(JSON.stringify({type:'subscribe',product_ids:['BTC-USD'],channels:['ticker','heartbeat']}));
  ws.onmessage=e=>{try{const m=JSON.parse(e.data);if(m.type!=='ticker'||m.product_id!=='BTC-USD')return;const t=Date.parse(m.time);if(!Number.isFinite(t)||Date.now()-t>15000)return;if(venue!=='Coinbase'){switchVenue('Coinbase');refresh(true);}trade(Number(m.price),t,'Coinbase',m.trade_id);}catch{}};
  ws.onerror=()=>ws.close();ws.onclose=()=>{wsTimer=setTimeout(connectBTC,5000);};
}
function connectBackend(){
  const generation=++backendGeneration;clearTimeout(backendTimer);if(backend)backend.close();sources={};
  const raw=$('backendUrl').value.trim(),token=$('backendToken').value;
  if(!raw){status('backendStatus','Optional backend not connected');return;}
  let url;try{url=new URL(raw);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error();if(url.protocol==='http:'&&!['localhost','127.0.0.1'].includes(url.hostname))throw Error();url.protocol=url.protocol==='https:'?'wss:':'ws:';url.pathname='/ws';}catch{status('backendStatus','Enter an HTTPS backend address');return;}
  try{localStorage.setItem('btc_backend_url',raw);}catch{}
  status('backendStatus','Connecting…');
  try{backend=new WebSocket(url);}catch{status('backendStatus','Unable to open backend');return;}
  backend.onopen=()=>{if(generation===backendGeneration)backend.send(JSON.stringify({type:'auth',token}));};
  backend.onmessage=e=>{if(generation!==backendGeneration)return;try{const m=JSON.parse(e.data);if(m.type==='snapshot'){sources=m.sources||{};status('backendStatus','Authenticated');}else if(m.type==='source')sources[m.name]=m.data;recalc(false);}catch{}};
  backend.onerror=()=>{if(generation===backendGeneration)status('backendStatus','Backend connection error');};
  backend.onclose=e=>{if(generation!==backendGeneration)return;sources={};status('backendStatus',e.code===1008?'Authentication failed — check token':'Disconnected — retrying');if(e.code!==1008)backendTimer=setTimeout(connectBackend,5000);};
}
function signal(d){return d===1?'BUY UP':d===-1?'BUY DOWN':'HOLD';}
function cls(d){return d===1?'up':d===-1?'down':'hold';}
function resultCls(r){return r==='CORRECT'?'up':r==='INCORRECT'?'down':'hold';}
function render(){
  status('clock',fmt(Date.now()));status('price',money(price));status('age',eventTime?Math.max(0,(Date.now()-eventTime)/1000).toFixed(1)+'s':'—');status('latency',eventTime?'Exchange → browser: ~'+(receivedAt-eventTime)+' ms (clock-dependent)':'Exchange → browser: —');status('processing','Local tick processing: '+(processing===null?'—':processing.toFixed(3)+' ms'));
  status('connection',fresh()?venue+' • '+(venue==='Coinbase'&&ws?.readyState===1?'WebSocket + REST':'REST fallback')+(marketError?' • '+marketError:''):marketError||'Waiting for fresh BTC data');
  if(Model.resolve(state,NaN,-Infinity,'',Date.now()))save();
  recalc(false);
  $('forecast').innerHTML=H.map(h=>{const f=fresh()?forecasts[h]:null,p=state.pending.filter(x=>x.h===h).at(-1),r=state.history.find(x=>x.h===h),sec=p?Math.max(0,Math.ceil((p.target-Date.now())/1000)):null;
    return '<section class="panel"><h2>'+h+'-minute prediction</h2><div class="signal '+cls(f?.direction)+'">'+(f?signal(f.direction):'WAITING')+'</div><small>Indicator agreement: '+(f?f.agreement+'%':'—')+' (not win probability)</small><div class="bar"><i style="width:'+(f?.agreement||0)+'%"></i></div><div class="row"><span>Model score</span><span>'+(f?f.score.toFixed(3):'—')+'</span></div><div class="row"><span>Saved forecast</span><span>'+(p?signal(p.direction)+' · '+money(p.entry):'—')+'</span></div><div class="row"><span>Target / countdown</span><span>'+(p?fmt(p.target)+' · '+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'):'—')+'</span></div><div class="row"><span>Last outcome</span><span class="'+resultCls(r?.result)+'">'+(r?.result||'—')+'</span></div></section>';
  }).join('');
  const a=forecasts[5]?.direction,b=forecasts[15]?.direction;
  status('alignment',!fresh()||!a||!b?'No directional confirmation':a===b?(a===1?'Bullish alignment':'Bearish alignment'):'Conflicting signals');
  const metrics=(label,value,detail='')=>'<div class="metric"><small>'+esc(label)+'</small><b>'+esc(value)+'</b><small>'+esc(detail)+'</small></div>';
  $('feeds').innerHTML=metrics('BTC/USD · '+venue,money(price),fresh()?'Fresh':'Waiting / stale')+['binance','kalshi','polymarket','spy'].map(k=>{const s=sources[k],ok=s?.receivedAt&&Date.now()-s.receivedAt<30000&&(!s.expiry||s.expiry>Date.now());
    const title={binance:'Binance BTC/USDT',kalshi:'Kalshi UP midpoint',polymarket:'Polymarket UP midpoint',spy:'SPY / Alpaca'}[k];
    return metrics(title,ok?(k==='kalshi'||k==='polymarket'?(s.price*100).toFixed(1)+'%':money(s.price)):'—',ok?s.status+' · '+Math.max(0,(Date.now()-s.receivedAt)/1000).toFixed(1)+'s':s?.status==='Live'?'Stale / expired':s?.status||'Not connected');
  }).join('');
  const f=fresh()?forecasts[5]?.features:null;
  $('indicators').innerHTML=[['EMA 9',f?money(f.e9):'—'],['EMA 21',f?money(f.e21):'—'],['RSI 14',f?f.rsi.toFixed(2):'—'],['MACD histogram',f?f.hist.toFixed(3):'—'],['5m momentum',f?f.momentum.toFixed(3)+'%':'—'],['15m momentum',fresh()&&forecasts[15]?forecasts[15].features.momentum.toFixed(3)+'%':'—']].map(x=>metrics(...x)).join('');
  $('stats').innerHTML=H.map(h=>{const s=state.models[h].stats,n=s.correct+s.incorrect;return '<div class="metric"><small>'+h+'m directional accuracy</small><b>'+(n?(100*s.correct/n).toFixed(1)+'%':'—')+'</b><div class="up">'+s.correct+' CORRECT</div><div class="down">'+s.incorrect+' INCORRECT</div><small>'+s.neutral+' neutral · '+s.expired+' expired · '+state.pending.filter(p=>p.h===h).length+' pending</small><small> Total tracked: '+(n+s.neutral+s.expired+state.pending.filter(p=>p.h===h).length)+'</small></div>';}).join('');
  status('storage',storageOK?'Learning and pending predictions saved locally; recent history retains 1,000 rows.':'Storage unavailable — learning may be lost when you reload.');
  $('weights').innerHTML=H.map(h=>'<div><h3>'+h+'m model</h3>'+Model.keys.map(k=>{const m=state.models[h],o=m.observations[k];return '<div class="row"><span>'+k.toUpperCase()+'</span><span>'+m.weights[k].toFixed(2)+'× · '+o.right+'/'+(o.right+o.wrong)+' aligned</span></div>';}).join('')+'</div>').join('');
  $('patterns').innerHTML=H.map(h=>{const groups=Object.entries(state.models[h].patterns).sort((a,b)=>(b[1].up+b[1].down)-(a[1].up+a[1].down)).slice(0,5);return '<h3>'+h+'m</h3>'+(groups.length?groups.map(([k,p])=>'<div class="row"><span>'+esc(k)+'</span><span>'+p.correct+' correct / '+p.incorrect+' incorrect / '+p.neutral+' neutral'+(p.up+p.down<20?' · small sample':'')+'</span></div>').join(''):'<p class="muted">Awaiting resolved forecasts.</p>');}).join('')+'<p class="muted">EMA / RSI / MACD / momentum / Kalshi / Polymarket / SPY; ? means unavailable.</p>';
  $('history').innerHTML=[...state.pending].reverse().concat(state.history).slice(0,80).map(p=>'<tr><td>'+fmt(p.time)+'<br>'+p.h+'m · '+esc(p.venue)+'</td><td>'+signal(p.direction)+'</td><td>'+money(p.entry)+'<br>'+money(p.exit)+'</td><td class="'+resultCls(p.result)+'">'+esc(p.result)+'</td><td>'+esc(Object.entries(p.contributions||{}).map(([k,v])=>k+': '+v).join(', ')||'—')+'</td></tr>').join('')||'<tr><td colspan="5">No predictions recorded yet.</td></tr>';
}
function draw(){
  const canvas=$('chart'),rect=canvas.getBoundingClientRect(),w=rect.width,h=rect.height;if(!w||!h)return;
  const d=Math.min(devicePixelRatio||1,3),pw=Math.round(w*d),ph=Math.round(h*d);
  if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;dirty=true;}if(!dirty)return;dirty=false;
  const ctx=canvas.getContext('2d');if(!ctx)return;ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,w,h);
  const data=candles.slice(-Number($('range').value)).filter(validC);
  status('chartStatus',data.length?data.length+' one-minute '+venue+' candles · '+(fresh()?'live':'last available (stale)'):'Waiting for real candles; no simulated prices.');
  if(!data.length){ctx.fillStyle='#9caabd';ctx.font='13px system-ui';ctx.fillText('Waiting for market data…',15,h/2);return;}
  const l=8,r=w-77,top=12,b=h-24,hi=Math.max(...data.map(c=>c.high),price||0),lo=Math.min(...data.map(c=>c.low),price||Infinity),pad=Math.max((hi-lo)*.08,.01),min=lo-pad,max=hi+pad,y=p=>b-(p-min)/(max-min)*(b-top);
  ctx.font='10px system-ui';ctx.fillStyle='#9caabd';ctx.strokeStyle='#29384b';
  for(let i=0;i<=4;i++){const py=top+(b-top)*i/4;ctx.beginPath();ctx.moveTo(l,py);ctx.lineTo(r,py);ctx.stroke();ctx.fillText(Math.round(max-(max-min)*i/4).toLocaleString('en-US'),r+5,py+3);}
  const start=data[0].time,end=data.at(-1).time,slots=Math.max(1,(end-start)/M+1),step=(r-l)/slots;
  for(const c of data){const x=l+((c.time-start)/M+.5)*step;ctx.strokeStyle=ctx.fillStyle=c.close>=c.open?'#2cdb9c':'#ff6c7d';ctx.beginPath();ctx.moveTo(x,y(c.high));ctx.lineTo(x,y(c.low));ctx.stroke();ctx.fillRect(x-Math.max(.7,step*.3),Math.min(y(c.open),y(c.close)),Math.max(1.4,step*.6),Math.max(1,Math.abs(y(c.open)-y(c.close))));}
  if(Number.isFinite(price)){ctx.strokeStyle='#eac16b';ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(l,y(price));ctx.lineTo(r,y(price));ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#eac16b';ctx.fillText(price.toFixed(2),r+4,Math.max(10,y(price)-4));}
  ctx.fillStyle='#9caabd';ctx.fillText(fmt(start),l,h-5);ctx.textAlign='right';ctx.fillText(fmt(end),r,h-5);ctx.textAlign='left';
}
$('range').onchange=()=>{dirty=true;draw();};
$('connect').onclick=connectBackend;$('refresh').onclick=()=>{connectBTC();refresh(true);};
$('reset').onclick=()=>{if(confirm('Erase learning, weights, history and pending forecasts on this browser?')){state=Model.init();forecasts={};save();render();}};
$('export').onclick=()=>{const blob=new Blob([JSON.stringify(state,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='btc-learning.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
window.addEventListener('resize',()=>{dirty=true;draw();});if('ResizeObserver'in window)new ResizeObserver(()=>{dirty=true;draw();}).observe($('chart'));
window.addEventListener('online',()=>{connectBTC();refresh(true);});document.addEventListener('visibilitychange',()=>{if(!document.hidden){connectBTC();refresh(true);render();dirty=true;draw();}});
try{$('backendUrl').value=localStorage.getItem('btc_backend_url')||(!location.hostname.endsWith('github.io')&&location.protocol!=='file:'?location.origin:'');}catch{}
if($('backendUrl').value)connectBackend();
connectBTC();refresh(true);render();draw();
setInterval(()=>refresh(),5000);setInterval(render,500);setInterval(draw,50);
