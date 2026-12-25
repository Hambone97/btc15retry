'use strict';
// Optional independent 15m recorder. Runs with no browser; never sends orders.
// Model-variant forecasts are stored before settlement and compared only after it.
const fs=require('node:fs'),path=require('node:path'),Model=require('./model'),Learn=require('./continuous-learning'),Markets=require('./market-targets'),Quality=require('./forecast-quality');
module.exports=function startResearch({directory,publish,benchmark,fetchJson}){
 fs.mkdirSync(directory,{recursive:true,mode:0o700});const file=path.join(directory,'btc-research-v1.json');
 let saved={};try{saved=JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 let market=Markets.restore(saved.market),quality=Quality.restore(saved.quality),cache=Quality.build(quality),model=Model.init(),candles=[],lastSeed=0,latest=null,busy=false,requests=new Map(),lastSaved=0,lastCheckpointAt=Math.max(0,...Object.values(quality.pending).flatMap(r=>r.points.map(p=>p.at)),...quality.history.flatMap(r=>r.points.map(p=>p.at)));
 const write=()=>{const temp=file+'.tmp';fs.writeFileSync(temp,JSON.stringify({market,quality}),{mode:0o600});fs.renameSync(temp,file);lastSaved=Date.now();};
 async function poll(){
  if(busy)return;busy=true;const now=Date.now();let changed=false;
  try{
   const current=Markets.active(now).find(s=>s.market==='Polymarket'&&s.h===15);
   const pending=Object.values(market.rounds).filter(r=>r.target<=now).slice(0,4);
   changed=Markets.expire(market,now)||changed;
   for(const slot of [current,...pending].filter(Boolean)){
    if(now-(requests.get(slot.id)||0)<(slot.target<=now?15000:5000))continue;
    requests.set(slot.id,now);
    try{const d=await Markets.fetchTarget(slot,fetchJson,Date.now());if(d?.quote&&slot===current)latest={slot:slot.id,quote:d.quote};changed=Markets.ingest(market,d,Date.now())||changed;}catch{}
   }
   for(const id of requests.keys())if(!market.rounds[id]&&id!==current?.id)requests.delete(id);
   if(Quality.resolve(quality,market.history,Date.now())){cache=Quality.build(quality);changed=true;}
   const row=current&&market.rounds[current.id],t=Date.now();
   if(row&&!row.manual&&t<row.target-10000){
    if(t-lastSeed>=60000||!candles.length){
     const c=await fetchJson('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60');
     if(Array.isArray(c)){candles=c.map(v=>({time:Number(v[0])*1000,low:Number(v[1]),high:Number(v[2]),open:Number(v[3]),close:Number(v[4]),volume:Number(v[5])})).sort((a,b)=>a.time-b.time).slice(-60);lastSeed=Date.now();}
    }
    const tick=await fetchJson('https://api.exchange.coinbase.com/products/BTC-USD/ticker'),at=Date.parse(tick.time),spot=Number(tick.price),n=Date.now();
    if(Number.isFinite(at)&&n-at>=0&&n-at<=5000&&at>=row.verifiedAt&&spot>0&&candles.at(-1)?.time===Math.floor(at/60000)*60000){
     const prepared=Learn.prepare(candles,spot),base=Markets.adjusted(Model.predict(model,15,candles,spot),row,spot,n);
     let quote=null;
     const pending=quality.pending[row.id],phase=Quality.phase(row,n);
     if(!pending?.points?.some(x=>x.phase===phase)&&latest?.slot===row.id&&latest.quote?.tokens){try{quote=await Markets.fetchPolyBooks(latest.quote.tokens,fetchJson,Date.now);}catch{}}
     const capturedAt=Date.now(),bench=row.benchmarkKind==='chainlink-twap60'?benchmark():null;
     // If fetching the book made the underlying spot observation stale, skip the checkpoint.
     const e=capturedAt-at>5000||capturedAt>=row.target-10000?null:Quality.evaluate(cache,row,base,prepared,{quote,benchmark:bench},capturedAt);
     if(e&&Quality.capture(quality,row,e,capturedAt)){changed=true;lastCheckpointAt=capturedAt;}
    }
   }
   if(changed||now-lastSaved>60000)write();
   publish({status:'Live research',rounds:cache.rounds,pending:Object.keys(quality.pending).length,lastCheckpointAt,receivedAt:Date.now()});
  }catch{try{if(changed)write();}catch{}publish({status:'Research data unavailable',rounds:cache.rounds,receivedAt:Date.now()});}
  finally{busy=false;}
 }
 poll();const timer=setInterval(poll,5000);return {stop(){clearInterval(timer);write();}};
};
