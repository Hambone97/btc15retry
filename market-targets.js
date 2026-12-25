(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BTCMarketTargets=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const M=60000,RECOVERY=4*60*M,MIN_LEFT=10000;
  const markets=[['Polymarket',5],['Polymarket',15]];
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
  function gammaQuery(s){return 'https://gamma-api.polymarket.com/events?slug='+encodeURIComponent(s.slug);}
  function kalshiTicker(s){
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'2-digit',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(s.target).map(x=>[x.type,x.value]));
    return 'KXBTC15M-'+parts.year+parts.month.toUpperCase()+parts.day+parts.hour+parts.minute+'-'+parts.minute;
  }
  function kalshiSingle(s,host='external-api.kalshi.com'){return 'https://'+host+'/trade-api/v2/markets/'+encodeURIComponent(kalshiTicker(s));}
  const probability=x=>{const v=n(x);return v!==null&&v>=0&&v<=1?v:null;};
  const array=x=>{if(Array.isArray(x))return x;if(typeof x==='string'){try{const a=JSON.parse(x);return Array.isArray(a)?a:[];}catch{}}return [];};
  function parsePolyQuote(event,s,now){
    if(now>=s.target||event.closed===true)return null;
    const candidates=(event.markets||[]).filter(m=>m&&m.closed!==true&&m.active!==false);
    const matching=candidates.filter(m=>m.slug===s.slug);
    const m=matching.length===1?matching[0]:candidates.length===1?candidates[0]:null;
    if(!m)return null;
    let labels=array(m.outcomes),prices=array(m.outcomePrices??m.outcome_prices),tokens=array(m.version==='v2'?m.positionIds:(m.clobTokenIds??m.clob_token_ids));
    if(!labels.length&&m.outcomes&&typeof m.outcomes==='object'){
      const entries=Object.values(m.outcomes).filter(o=>o&&typeof o==='object');
      labels=entries.map(o=>o.label);prices=entries.map(o=>o.price);tokens=entries.map(o=>o.positionId??o.tokenId);
    }
    const up=labels.findIndex(x=>String(x).toLowerCase()==='up'),down=labels.findIndex(x=>String(x).toLowerCase()==='down');
    if(up<0||down<0||up===down)return null;
    const u=probability(prices[up]),d=probability(prices[down]);
    const token=x=>typeof x==='string'&&/^(?:[0-9]{1,100}|0x[0-9a-fA-F]{1,128})$/.test(x)?x:null;
    const ids={up:token(tokens[up]),down:token(tokens[down])};
    return {up:u,down:d,tokens:ids,at:now,source:'Gamma outcome snapshot',kind:'snapshot'};
  }
  function parseKalshiQuote(m,s,now){
    if(now>=s.target||!['active','open','initialized'].includes(m.status))return null;
    const read=(dollars,cents)=>probability(dollars)??(n(cents)===null?null:probability(Number(cents)/100));
    const ub=read(m.yes_bid_dollars,m.yes_bid),ua=read(m.yes_ask_dollars,m.yes_ask),db=read(m.no_bid_dollars,m.no_bid),da=read(m.no_ask_dollars,m.no_ask);
    const side=(bid,ask)=>bid!==null&&ask!==null&&ask>0&&ask>=bid?{bid,ask,mid:(bid+ask)/2}:null;
    const up=side(ub,ua),down=side(db,da);
    if(!up&&!down)return null;
    return {up:up?.mid??null,down:down?.mid??null,upBid:up?.bid??null,upAsk:up?.ask??null,downBid:down?.bid??null,downAsk:down?.ask??null,at:now,source:'Kalshi order book snapshot',kind:'book'};
  }
  function parseBook(raw,asset,now){
    if(!raw||String(raw.asset_id??raw.assetId)!==asset)return null;
    const stamp=n(raw.timestamp);const t=stamp!==null?(stamp<1e12?stamp*1000:stamp):date(raw.timestamp);
    if(!Number.isFinite(t)||t>now+5000||now-t>30000)return null;
    const prices=x=>array(x).filter(y=>n(y.size)>0).map(y=>probability(y.price)).filter(y=>y!==null);
    const bids=prices(raw.bids),asks=prices(raw.asks);
    if(!bids.length||!asks.length)return null;
    const bid=Math.max(...bids),ask=Math.min(...asks);
    if(ask<bid)return null;
    const depth=(rows,side,top)=>array(rows).filter(x=>n(x.size)>0&&probability(x.price)!==null&&Math.abs(Number(x.price)-top)<=.03).reduce((sum,x)=>sum+Number(x.size),0);
    const bidDepth=depth(raw.bids,'bid',bid),askDepth=depth(raw.asks,'ask',ask);
    return {bid,ask,mid:(bid+ask)/2,at:t,depthAt:t,bidDepth,askDepth};
  }
  function parseSocketQuotes(message,now){
    const out=[],messages=Array.isArray(message)?message:[message];
    for(const m of messages){
      if(!m||typeof m!=='object')continue;
      const stamp=n(m.timestamp),at=stamp===null?date(m.timestamp):stamp<1e12?stamp*1000:stamp;
      if(!Number.isFinite(at)||at>now+5000||now-at>30000)continue;
      if(m.event_type==='book'){
        const asset=String(m.asset_id||''),book=parseBook(m,asset,now);if(asset&&book)out.push({asset,...book});continue;
      }
      const rows=m.event_type==='price_change'?array(m.price_changes):m.event_type==='best_bid_ask'?[m]:[];
      for(const row of rows){const asset=String(row.asset_id||''),bid=probability(row.best_bid),ask=probability(row.best_ask);if(asset&&bid!==null&&ask!==null&&ask>=bid)out.push({asset,bid,ask,mid:(bid+ask)/2,at});}
    }
    return out;
  }
  async function fetchPolyBooks(tokens,get,clock=Date.now){
    if(!tokens?.up||!tokens?.down||tokens.up===tokens.down)return null;
    const r=await Promise.allSettled(['up','down'].map(k=>get('https://clob.polymarket.com/book?token_id='+encodeURIComponent(tokens[k])).then(raw=>parseBook(raw,tokens[k],clock()))));
    const [up,down]=r.map(x=>x.status==='fulfilled'?x.value:null);
    if(!up&&!down)return null;
    return {up:up?.mid??null,down:down?.mid??null,upBid:up?.bid??null,upAsk:up?.ask??null,downBid:down?.bid??null,downAsk:down?.ask??null,at:Math.min(...[up,down].filter(Boolean).map(x=>x.at)),source:'Polymarket order book',kind:'book',tokens,upDepth:up?.bidDepth,upAskDepth:up?.askDepth,downDepth:down?.bidDepth,downAskDepth:down?.askDepth,depthAt:up&&down?Math.min(up.depthAt,down.depthAt):null};
  }
  function benchmark(event){const m=(event?.markets||[])[0];return String(event?.resolutionSource??event?.resolution_source??m?.resolutionSource??m?.resolution_source??'').toLowerCase().replace(/\/$/,'');}
  function boundaryFallback(s,current,previous,now){
    const prior=spec('Polymarket',s.h,s.time-s.h*M),e=Array.isArray(previous)?previous.find(x=>x?.slug===prior?.slug):previous;
    const c=Array.isArray(current)?current.find(x=>x?.slug===s.slug):current;
    if(!prior||c?.slug!==s.slug||e?.slug!==prior.slug||date(e.endDate??e.end_date)!==s.time||date(c.endDate??c.end_date)!==s.target)return null;
    const a=benchmark(c),b=benchmark(e);
    // Adjacent windows share an exact boundary only when both published
    // resolution sources identify the same Chainlink benchmark. Treat this
    // as provisional and never a verified opening price or settlement.
    if(!a||a!==b||!a.includes('data.chain.link/streams/btc-usd'))return null;
    const close=positive((e.eventMetadata??e.event_metadata??{}).finalPrice??(e.eventMetadata??e.event_metadata??{}).final_price);
    return close===null?null:{...s,entry:null,provisionalEntry:close,source:'Previous official close at same boundary',sourceRank:0,marketId:s.slug,at:now};
  }
  function parseWebPrice(s,data,now){
    if(!s||s.market!=='Polymarket'||now<s.time||!data||typeof data!=='object')return null;
    // The public market page endpoint is window-specific. It may mark a live
    // window incomplete while the opening price is already available.
    // Reject a timestamp from a different/pre-opening window or a future response.
    const rawTimestamp=n(data.timestamp);const timestamp=rawTimestamp===null?date(data.timestamp):rawTimestamp<1e12?rawTimestamp*1000:rawTimestamp;
    if(Number.isFinite(timestamp)&&(timestamp<s.time||timestamp>now+15000))return null;
    const start=date(data.eventStartTime??data.startTime),end=date(data.endDate??data.endTime);
    if(Number.isFinite(start)&&start!==s.time||Number.isFinite(end)&&end!==s.target)return null;
    if(data.symbol&&String(data.symbol).toUpperCase()!=='BTC')return null;
    const variant=s.h===5?'fiveminute':'fifteen';
    if(data.variant&&data.variant!==variant)return null;
    const entry=positive(data.openPrice??data.open_price??data.priceToBeat??data.price_to_beat);
    const exit=now>=s.target&&data.completed===true&&data.incomplete!==true?positive(data.closePrice):null;
    return {...s,marketId:s.slug,link:'https://polymarket.com/event/'+s.slug,entry,exit,actual:entry!==null&&exit!==null?(exit>=entry?1:-1):null,source:'Polymarket page',sourceRank:1,benchmarkPrice:positive(data.currentPrice??data.current_price),benchmarkAt:Number.isFinite(timestamp)?timestamp:null};
  }
  function parse(s,data,now){
    if(!s||now<s.time)return null;
    if(s.market==='Polymarket'){
      const event=Array.isArray(data)?data.find(e=>e?.slug===s.slug):data;
      if(!event||event.slug!==s.slug)return null;
      const end=date(event.endDate??event.end_date);
      if(Number.isFinite(end)&&end!==s.target)return null;
      const metadata=x=>{if(typeof x==='string'){try{return JSON.parse(x)||{};}catch{return {};}}return x&&typeof x==='object'?x:{};};
      const meta=metadata(event.eventMetadata??event.event_metadata);
      // The Gamma event's price metadata, when present, is the market's own
      // reference. No order book odds, spot candles or prior-window fallback.
      const mm=(event.markets||[]).find(m=>m.slug===s.slug)||((event.markets||[]).length===1?event.markets[0]:null);
      const nested=metadata(mm?.eventMetadata??mm?.event_metadata);
      const entry=[meta.priceToBeat,meta.price_to_beat,nested.priceToBeat,nested.price_to_beat,event.priceToBeat,event.price_to_beat,mm?.priceToBeat,mm?.price_to_beat].map(positive).find(x=>x!==null)??null;
      const exit=now>=s.target?positive(meta.finalPrice??meta.final_price):null;
      const actual=entry!==null&&exit!==null?(exit>=entry?1:-1):null;
      return {...s,marketId:s.slug,link:'https://polymarket.com/event/'+s.slug,entry,exit,actual,source:'Gamma',sourceRank:2,benchmarkKind:benchmark(event).includes('btc-usd-twap-60s-streams')?'chainlink-twap60':null,quote:parsePolyQuote(event,s,now)};
    }
    const candidates=Array.isArray(data?.markets)?data.markets:[data?.market].filter(Boolean);
    const valid=candidates.filter(m=>typeof m?.ticker==='string'&&m.ticker.startsWith('KXBTC15M-')&&date(m.close_time)===s.target);
    if(valid.length!==1)return null;
    const market=valid[0];
    // The exact series and close timestamp identify the 15-minute contract.
    // The published floor strike is a USD target, not the Yes contract price.
    const published=String(market.yes_sub_title??market.subtitle??'').match(/(?:price to beat|target price)\s*:?\s*\$([0-9,]+(?:\.\d+)?)/i);
    const entry=market.is_provisional===true?null:positive(market.floor_strike)??(published?positive(published[1].replace(/,/g,'')):null);
    const settled=now>=s.target&&['settled','finalized'].includes(market.status);
    const actual=settled?(market.result==='yes'?1:market.result==='no'?-1:null):null;
    const exit=settled?positive(market.expiration_value):null;
    return {...s,marketId:market.ticker,link:'https://kalshi.com/markets/kxbtc15m/'+encodeURIComponent(market.ticker.toLowerCase()),entry,actual,exit,source:'Kalshi API',sourceRank:2,quote:parseKalshiQuote(market,s,now)};
  }
  async function fetchTarget(s,get,now=Date.now(),onPartial=()=>{}){
    const valid=d=>d&&d.entry!==null;
    if(s.market==='Kalshi'){
      // Exact single-market lookups avoid listing cache delay. Use both
      // documented API hosts and verify returned close time, never a guessed target.
      let best=null,lastError=null;
      for(const host of ['external-api.kalshi.com','api.elections.kalshi.com']){
        const paths=[kalshiSingle(s,host),host==='external-api.kalshi.com'?url(s):kalshiAlternate(s)];
        const records=await Promise.allSettled(paths.map(async(uri,i)=>{
          const r=parse(s,await get(uri),now);
          if(!r)return null;
          if(i===0){if(r.marketId!==kalshiTicker(s))return null;r.sourceRank=3;r.source='Kalshi direct market';}
          if(now<s.target)onPartial(r);
          return r;
        }));
        for(const r of records){
          if(r.status==='rejected'){lastError=r.reason;continue;}
          const d=r.value;if(!d)continue;
          if(!best||valid(d)&&(!valid(best)||d.sourceRank>best.sourceRank||now>=s.target&&best.actual===null&&d.actual!==null))best=d;
        }
        if(valid(best)&&(now<s.target||best.actual!==null))return best;
      }
      if(best)return best;if(lastError)throw lastError;return null;
    }
    let event=null;
    async function gamma(){
      let first=null,lastError=null;
      for(const uri of [url(s),gammaQuery(s)]){
        try{const raw=await get(uri),r=parse(s,raw,now);if(r){event=raw;if(now<s.target)onPartial(r);if(!first||valid(r))first=r;if(valid(r))return r;}}
        catch(e){lastError=e;}
      }
      if(first)return first;if(lastError)throw lastError;return null;
    }
    const results=await Promise.allSettled([gamma(),(async()=>{const r=parseWebPrice(s,await get(webPriceUrl(s)),Date.now());if(r&&now<s.target)onPartial(r);return r;})()]);
    const data=results.filter(r=>r.status==='fulfilled').map(r=>r.value).filter(Boolean);
    if(!data.length&&results.every(r=>r.status==='rejected'))throw results[0].reason;
    const validData=data.filter(valid).sort((a,b)=>(b.sourceRank||0)-(a.sourceRank||0));
    const best=validData[0];
    if(best){
      const complete=validData.find(r=>r.actual!==null&&Math.abs(r.entry-best.entry)<1e-7);
      return best.actual===null&&complete?{...best,actual:complete.actual,exit:complete.exit}:best;
    }
    if(now<s.target&&event){
      try{const prior=spec('Polymarket',s.h,s.time-s.h*M),r=boundaryFallback(s,event,await get(url(prior)),now);if(r){onPartial(r);return r;}}catch{}
    }
    const diagnostic=results.map((r,i)=>(i===0?'Gamma':'Price endpoint')+': '+(r.status==='rejected'?String(r.reason?.message||r.reason):r.value?.entry!=null?'target found':'no official target in response')).join(' | ');
    if(data[0])return {...data[0],diagnostic};
    throw Error(diagnostic);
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
    if(r&&data.benchmarkKind==='chainlink-twap60'&&r.benchmarkKind!==data.benchmarkKind){r.benchmarkKind=data.benchmarkKind;changed=true;}
    if(!r&&now>=s.target)return changed;
    if(r?.manual){r.manual=false;r.marketId=data.marketId;r.verifiedAt=now;r.link=s.market==='Polymarket'?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m';changed=true;}
    if(!r){
      r=state.rounds[s.id]={...s,marketId:data.marketId,link:s.market==='Polymarket'?'https://polymarket.com/event/'+s.slug:'https://kalshi.com/markets/kxbtc15m/'+encodeURIComponent(data.marketId.toLowerCase()),entry:positive(data.entry),publishedAt:now,verifiedAt:now,manual:false,source:data.source||s.market,sourceRank:rank,benchmarkKind:data.benchmarkKind||null,venue:null,prediction:null,lock:null,flips:[],flipCount:0,lastDirection:0};changed=true;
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
  return {M,RECOVERY,markets,spec,active,label,key,url,webPriceUrl,kalshiAlternate,kalshiTicker,kalshiSingle,gammaQuery,parsePolyQuote,parseKalshiQuote,parseBook,parseSocketQuotes,fetchPolyBooks,boundaryFallback,parse,parseWebPrice,fetchTarget,init,restore,ingest,manualTarget,expire,adjusted,updatePrediction};
});

