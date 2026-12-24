(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BTCMarketTargets=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const M=60000,RECOVERY=4*60*M,MIN_LEFT=10000;
  const markets=[['Polymarket',5],['Polymarket',15],['Kalshi',15]];
  const n=x=>(typeof x==='number'||(typeof x==='string'&&x.trim()!==''))&&Number.isFinite(Number(x))?Number(x):null;
  const positive=x=>{const v=n(x);return v!==null&&v>0?v:null;};
  const date=x=>typeof x==='string'?Date.parse(x):NaN;
  const key=(market,h)=>market+'|'+h;
  function spec(market,h,start){
    if(!markets.some(([m,l])=>m===market&&l===h)||!Number.isFinite(start)||start%(h*M)!==0)return null;
    const target=start+h*M,id=key(market,h)+'|'+start;
    return {id,market,h,time:start,target,slug:market==='Polymarket'?'btc-updown-'+h+'m-'+start/1000:null};
  }
  const active=now=>markets.map(([market,h])=>spec(market,h,Math.floor(now/(h*M))*h*M));
  const label=s=>s.market+' '+s.h+'m';
  function url(s){
    if(s.market==='Polymarket')return 'https://gamma-api.polymarket.com/events/slug/'+encodeURIComponent(s.slug);
    const end=s.target/1000;
    return 'https://external-api.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC15M&min_close_ts='+(end-1)+'&max_close_ts='+(end+1)+'&limit=20';
  }
  function parse(s,data,now){
    if(!s||now<s.time)return null;
    if(s.market==='Polymarket'){
      const event=Array.isArray(data)?data.find(e=>e?.slug===s.slug):data;
      if(!event||event.slug!==s.slug)return null;
      const end=date(event.endDate??event.end_date);
      if(Number.isFinite(end)&&end!==s.target)return null;
      const meta=event.eventMetadata??event.event_metadata??{};
      // The Gamma event's price metadata, when present, is the market's own
      // reference. No order book odds, spot candles or prior-window fallback.
      const entry=positive(meta.priceToBeat??meta.price_to_beat);
      const exit=now>=s.target?positive(meta.finalPrice??meta.final_price):null;
      const actual=entry!==null&&exit!==null?(exit>=entry?1:-1):null;
      return {...s,marketId:s.slug,link:'https://polymarket.com/event/'+s.slug,entry,exit,actual};
    }
    const candidates=Array.isArray(data?.markets)?data.markets:[data?.market].filter(Boolean);
    const valid=candidates.filter(m=>typeof m?.ticker==='string'&&m.ticker.startsWith('KXBTC15M-')&&date(m.close_time)===s.target);
    if(valid.length!==1)return null;
    const market=valid[0];
    // The exact series and close timestamp identify the 15-minute contract.
    // The published floor strike is a USD target, not the Yes contract price.
    const entry=market.is_provisional===true?null:positive(market.floor_strike);
    const settled=now>=s.target&&['settled','finalized'].includes(market.status);
    const actual=settled?(market.result==='yes'?1:market.result==='no'?-1:null):null;
    const exit=settled?positive(market.expiration_value):null;
    return {...s,marketId:market.ticker,link:'https://kalshi.com/markets/kxbtc15m/'+encodeURIComponent(market.ticker.toLowerCase()),entry,actual,exit};
  }
  async function fetchTarget(s,get,now=Date.now()){
    const raw=await get(url(s));
    return parse(s,raw,now);
  }
  const empty=()=>({correct:0,incorrect:0,expired:0,invalidated:0});
  function init(){return {version:1,rounds:{},stats:Object.fromEntries(markets.map(([m,h])=>[key(m,h),{prediction:empty(),lock:empty()}])),history:[]};}
  function restore(old){
    const out=init();if(old?.version!==1)return out;
    for(const [m,h] of markets)for(const kind of ['prediction','lock'])for(const k of Object.keys(empty())){
      const x=old.stats?.[key(m,h)]?.[kind]?.[k];if(Number.isFinite(x)&&x>=0)out.stats[key(m,h)][kind][k]=x;
    }
    for(const [id,r] of Object.entries(old.rounds||{})){
      const s=spec(r?.market,r?.h,r?.time);
      if(s&&id===s.id&&r.id===s.id&&r.target===s.target&&positive(r.entry)!==null&&typeof r.marketId==='string')out.rounds[id]=r;
    }
    out.history=Array.isArray(old.history)?old.history.filter(r=>spec(r?.market,r?.h,r?.time)&&positive(r.entry)!==null).slice(0,1000):[];
    return out;
  }
  function finish(state,r,actual,exit,now,reason){
    const stats=state.stats[key(r.market,r.h)];
    for(const kind of ['prediction','lock']){
      const p=r[kind];if(!p||p.result!=='PENDING')continue;
      p.result=reason||((p.direction===actual)?'CORRECT':'INCORRECT');
      p.exit=exit;p.resolvedAt=now;
      stats[kind][p.result.toLowerCase()]++;
    }
    r.actual=actual;r.exit=exit;r.resolvedAt=now;
    state.history.unshift(r);state.history=state.history.slice(0,1000);
    delete state.rounds[r.id];
  }
  function ingest(state,data,now){
    if(!data)return false;
    const s=spec(data.market,data.h,data.time);
    if(!s||data.id!==s.id||data.target!==s.target||now<s.time||typeof data.marketId!=='string'||positive(data.entry)===null)return false;
    if(s.market==='Polymarket'&&data.marketId!==s.slug||s.market==='Kalshi'&&!data.marketId.startsWith('KXBTC15M-'))return false;
    let r=state.rounds[s.id],changed=false;
    if(!r&&state.history.some(x=>x.id===s.id&&x.actual!==null&&x.actual!==undefined))return false;
    if(r&&r.marketId!==data.marketId&&!r.manual)return false;
    if(r&&Math.abs(r.entry-data.entry)>1e-7){
      // Never silently move an already used reference. Archive the affected
      // calls without scoring them against a different price.
      finish(state,r,null,null,now,'INVALIDATED');r=null;changed=true;
    }
    if(!r&&now>=s.target)return changed;
    if(r?.manual){r.manual=false;r.marketId=data.marketId;r.verifiedAt=now;r.link=s.market==='Polymarket'?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m';changed=true;}
    if(!r){
      r=state.rounds[s.id]={...s,marketId:data.marketId,link:s.market==='Polymarket'?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m/'+encodeURIComponent(data.marketId.toLowerCase()),entry:positive(data.entry),publishedAt:now,verifiedAt:now,manual:false,venue:null,prediction:null,lock:null,flips:[],flipCount:0,lastDirection:0};changed=true;
    }
    if(now>=r.target&&(data.actual===1||data.actual===-1)){
      finish(state,r,data.actual,positive(data.exit),now,null);changed=true;
    }
    return changed;
  }
  function manualTarget(state,s,value,now){
    const entry=positive(value);
    if(!s||entry===null||now<s.time||now>=s.target)return false;
    const old=state.rounds[s.id];if(old&&!old.manual)return false;
    if(old&&old.entry===entry)return false;
    if(old)finish(state,old,null,null,now,'INVALIDATED');
    state.rounds[s.id]={...s,marketId:s.slug||'MANUAL',link:s.slug?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m',entry,publishedAt:now,manual:true,venue:null,prediction:null,lock:null,flips:[],flipCount:0,lastDirection:0};
    return true;
  }
  function expire(state,now){
    let changed=false;
    for(const r of Object.values(state.rounds))if(now>r.target+RECOVERY){finish(state,r,null,null,now,'EXPIRED');changed=true;}
    return changed;
  }
  // Spot trend plus explicitly labeled spot-to-official-target proxy.
  // Neither the spot quote nor this score is the official settlement benchmark.
  function adjusted(base,r,spot,now){
    if(!base||!Number.isFinite(base.score)||!Number.isFinite(spot)||spot<=0||now>=r.target)return null;
    const scale=Math.max(r.entry*.0001,(base.features?.meanMove||0)*Math.sqrt(Math.max(1,(r.target-now)/M)));
    const gap=Math.max(-1,Math.min(1,(spot-r.entry)/scale));
    const score=.7*base.score+.3*gap;
    return {...base,score,direction:score>=.22?1:score<=-.22?-1:0,agreement:Math.round(Math.abs(score)*100)};
  }
  function updatePrediction(r,f,obs){
    if(r.prediction||!f?.direction||r.target-obs.now<MIN_LEFT||obs.eventTime<r.time||obs.eventTime>=r.target||obs.now-obs.eventTime>5000||obs.now-obs.receivedAt>5000)return false;
    r.venue=obs.venue;r.prediction={direction:f.direction,at:obs.now,agreement:f.agreement,price:obs.price,result:'PENDING'};
    if(!r.lastDirection)r.lastDirection=f.direction;return true;
  }
  return {M,RECOVERY,markets,spec,active,label,key,url,parse,fetchTarget,init,restore,ingest,manualTarget,expire,adjusted,updatePrediction};
});
