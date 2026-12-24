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
  function webPriceUrl(s){
    const iso=t=>new Date(t).toISOString().replace('.000Z','Z');
    return 'https://polymarket.com/api/crypto/crypto-price?symbol=BTC&variant='+(s.h===5?'fiveminute':'fifteen')+'&eventStartTime='+encodeURIComponent(iso(s.time))+'&endDate='+encodeURIComponent(iso(s.target));
  }
  function kalshiAlternate(s){return url(s).replace('external-api.kalshi.com','api.elections.kalshi.com');}
  function parseWebPrice(s,data,now){
    if(!s||s.market!=='Polymarket'||now<s.time||!data||typeof data!=='object')return null;
    // The public market page endpoint is window-specific. It may mark a live
    // window incomplete while the opening price is already available.
    // Reject a timestamp from a different/pre-opening window or a future response.
    const timestamp=n(data.timestamp);
    if(timestamp!==null&&(timestamp<s.time||timestamp>now+15000))return null;
    const start=date(data.eventStartTime??data.startTime),end=date(data.endDate??data.endTime);
    if(Number.isFinite(start)&&start!==s.time||Number.isFinite(end)&&end!==s.target)return null;
    if(data.symbol&&String(data.symbol).toUpperCase()!=='BTC')return null;
    const variant=s.h===5?'fiveminute':'fifteen';
    if(data.variant&&data.variant!==variant)return null;
    const entry=positive(data.openPrice);
    const exit=now>=s.target&&data.completed===true&&data.incomplete!==true?positive(data.closePrice):null;
    return {...s,marketId:s.slug,link:'https://polymarket.com/event/'+s.slug,entry,exit,actual:entry!==null&&exit!==null?(exit>=entry?1:-1):null,source:'Polymarket page',sourceRank:1};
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
      return {...s,marketId:s.slug,link:'https://polymarket.com/event/'+s.slug,entry,exit,actual,source:'Gamma',sourceRank:2};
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
    return {...s,marketId:market.ticker,link:'https://kalshi.com/markets/kxbtc15m/'+encodeURIComponent(market.ticker.toLowerCase()),entry,actual,exit,source:'Kalshi API',sourceRank:2};
  }
  async function fetchTarget(s,get,now=Date.now(),onPartial=()=>{}){
    if(s.market==='Kalshi'){
      let first=null,firstError=null;
      try{first=parse(s,await get(url(s)),now);if(first?.entry!==null&&first?.entry!==undefined){onPartial(first);return first;}}catch(e){firstError=e;}
      try{const second=parse(s,await get(kalshiAlternate(s)),now);if(second?.entry!==null&&second?.entry!==undefined)onPartial(second);return second||first;}catch(e){if(first)return first;throw firstError||e;}
    }
    // These reads are independent: an available opening price is emitted at
    // once even when the other endpoint is missing, delayed or blocked.
    const sources=[{uri:url(s),parser:parse},{uri:webPriceUrl(s),parser:parseWebPrice}];
    const results=await Promise.allSettled(sources.map(async src=>{
      const result=src.parser(s,await get(src.uri),now);
      if(now<s.target&&result?.entry!==null&&result?.entry!==undefined)onPartial(result);
      return result;
    }));
    const data=results.filter(r=>r.status==='fulfilled').map(r=>r.value).filter(Boolean);
    if(!data.length&&results.every(r=>r.status==='rejected'))throw results[0].reason;
    const valid=data.filter(r=>r.entry!==null);
    // Prefer the final outcome when available, then canonical Gamma metadata.
    valid.sort((a,b)=>(b.sourceRank||0)-(a.sourceRank||0));
    const best=valid[0];if(!best)return data[0]||null;
    const completed=valid.find(r=>r.actual!==null&&Math.abs(r.entry-best.entry)<1e-7);
    return best.actual===null&&completed?{...best,actual:completed.actual,exit:completed.exit}:best;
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
    const rank=Number.isFinite(data.sourceRank)?data.sourceRank:2,priorRank=r?.manual?0:r?(r.sourceRank??2):0;
    if(r&&rank<priorRank&&Math.abs(r.entry-data.entry)>1e-7)return false;
    if(r&&Math.abs(r.entry-data.entry)>1e-7){
      // Never silently move an already used reference. Archive the affected
      // calls without scoring them against a different price.
      finish(state,r,null,null,now,'INVALIDATED');r=null;changed=true;
    }
    if(r&&rank>priorRank){r.sourceRank=rank;r.source=data.source||r.source;changed=true;}
    if(!r&&now>=s.target)return changed;
    if(r?.manual){r.manual=false;r.marketId=data.marketId;r.verifiedAt=now;r.link=s.market==='Polymarket'?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m';changed=true;}
    if(!r){
      r=state.rounds[s.id]={...s,marketId:data.marketId,link:s.market==='Polymarket'?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m/'+encodeURIComponent(data.marketId.toLowerCase()),entry:positive(data.entry),publishedAt:now,verifiedAt:now,manual:false,source:data.source||s.market,sourceRank:rank,venue:null,prediction:null,lock:null,flips:[],flipCount:0,lastDirection:0};changed=true;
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
  return {M,RECOVERY,markets,spec,active,label,key,url,webPriceUrl,kalshiAlternate,parse,parseWebPrice,fetchTarget,init,restore,ingest,manualTarget,expire,adjusted,updatePrediction};
});
