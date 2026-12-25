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
   const apply=(slot,d)=>{if(d?.quote&&slot.id===current?.id)latest={slot:slot.id,quote:d.quote};changed=Markets.ingest(market,d,Date.now())||changed;};
   async function request(slot){
    if(!slot||now-(requests.get(slot.id)||0)<(slot.target<=now?15000:5000))return;
    requests.set(slot.id,now);
    try{apply(slot,await Markets.fetchTarget(slot,fetchJson,Date.now(),d=>apply(slot,d)));}catch{}
   }
   // Settlement requests run independently of the active round and cannot
   // serially delay sampling its predictor. Partial target replies applied immediately.
   const settlements=Promise.allSettled(pending.map(request));
   try{
    await request(current);
    if(Quality.resolve(quality,market.history,Date.now())){cache=Quality.build(quality);changed=true;}
    const row=current&&market.rounds[current.id],t=Date.now();
    if(row&&!row.manual&&t<row.target-10000){
     const seed=t-lastSeed>=60000||!candles.length||!Model.liveWindow(candles,t).rows;
     const history=seed?fetchJson('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60').catch(()=>null):Promise.resolve(null);
     const [tick,c]=await Promise.all([fetchJson('https://api.exchange.coinbase.com/products/BTC-USD/ticker'),history]);
     if(Array.isArray(c)){
      const byTime=new Map(candles.map(x=>[x.time,x]));
      for(const v of c){const x={time:Number(v[0])*1000,low:Number(v[1]),high:Number(v[2]),open:Number(v[3]),close:Number(v[4]),volume:Number(v[5])};if(Number.isFinite(x.time)&&x.time%60000===0&&[x.open,x.high,x.low,x.close].every(Number.isFinite)&&x.low>0&&x.high>=Math.max(x.open,x.close)&&x.low<=Math.min(x.open,x.close))byTime.set(x.time,x);}
      candles=[...byTime.values()].sort((a,b)=>a.time-b.time).slice(-61);lastSeed=Date.now();
     }
     const at=Date.parse(tick.time),spot=Number(tick.price),n=Date.now();
     if(Number.isFinite(at)&&n-at>=0&&n-at<=5000&&at>=row.verifiedAt&&spot>0){
      const minute=Math.floor(at/60000)*60000,last=candles.find(x=>x.time===minute);
      if(last){last.high=Math.max(last.high,spot);last.low=Math.min(last.low,spot);last.close=spot;}
      else{candles.push({time:minute,open:spot,high:spot,low:spot,close:spot});candles.sort((a,b)=>a.time-b.time);candles=candles.slice(-61);}
      const live=Model.liveWindow(candles,at).rows;
      if(live){
       const prepared=Learn.prepare(live,spot),base=Markets.adjusted(Model.predict(model,15,live,spot),row,spot,n);
       let quote=null;
       const pending=quality.pending[row.id],phase=Quality.phase(row,n);
       if(!pending?.points?.some(x=>x.phase===phase)&&latest?.slot===row.id&&latest.quote?.tokens){try{quote=await Markets.fetchPolyBooks(latest.quote.tokens,fetchJson,Date.now);}catch{}}
       const capturedAt=Date.now(),bench=row.benchmarkKind==='chainlink-twap60'?benchmark():null;
       const e=capturedAt-at>5000||capturedAt>=row.target-10000?null:Quality.evaluate(cache,row,base,prepared,{quote,benchmark:bench},capturedAt);
       if(e&&Quality.capture(quality,row,e,capturedAt)){changed=true;lastCheckpointAt=capturedAt;}
      }
     }
    }
   }finally{await settlements;}
   for(const id of requests.keys())if(!market.rounds[id]&&id!==current?.id)requests.delete(id);
   if(Quality.resolve(quality,market.history,Date.now())){cache=Quality.build(quality);changed=true;}
   if(changed||now-lastSaved>60000)write();
   publish({status:'Live research',rounds:cache.rounds,pending:Object.keys(quality.pending).length,lastCheckpointAt,receivedAt:Date.now()});
  }catch{try{if(changed)write();}catch{}publish({status:'Research data unavailable',rounds:cache.rounds,receivedAt:Date.now()});}
  finally{busy=false;}
 }
 poll();const timer=setInterval(poll,5000);return {stop(){clearInterval(timer);write();}};
};
