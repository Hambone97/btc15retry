(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BTCMarketTargets=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const M=60000,RECOVERY=4*60*M,SETTLEMENT_RETRY=24*60*M,MIN_LEFT=10000;
  const COHORT_START=Date.UTC(2026,11,27,7,0);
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
  // Retain a real book across incremental updates, never invent depth from a
  // top-of-book message. Discard size state if a delta is incomplete or its
  // reported top disagrees with our reconstructed levels.
  function socketBookUpdates(books,message,now,allowed){
    const out=[],messages=Array.isArray(message)?message:[message];
    const levels=rows=>new Map(array(rows).map(x=>[probability(x.price),n(x.size)]).filter(([p,z])=>p!==null&&z!==null&&z>0));
    const top=book=>({bid:Math.max(-Infinity,...book.bids.keys()),ask:Math.min(Infinity,...book.asks.keys())});
    const depth=(book,q)=>({...q,depthAt:book.depthAt,bidDepth:[...book.bids].reduce((a,[p,z])=>a+(Math.abs(p-q.bid)<=.03?z:0),0),askDepth:[...book.asks].reduce((a,[p,z])=>a+(Math.abs(p-q.ask)<=.03?z:0),0)});
    for(const m of messages){
      const quotes=parseSocketQuotes(m,now).filter(q=>!allowed||allowed.has(q.asset));
      if(m?.event_type==='price_change'){
        const validAssets=new Set(quotes.map(q=>q.asset));
        for(const d of array(m.price_changes)){const asset=String(d.asset_id||'');if((!allowed||allowed.has(asset))&&!validAssets.has(asset))books.delete(asset);}
      }
      if(!quotes.length)continue;
      if(m.event_type==='book'){
        const q=quotes[0],old=books.get(q.asset);
        if(old&&q.at<old.at)continue;
        const book={bids:levels(m.bids),asks:levels(m.asks),at:q.at,depthAt:q.at};
        books.set(q.asset,book);out.push(q);continue;
      }
      const grouped=new Map();for(const q of quotes)grouped.set(q.asset,q);
      for(const q of grouped.values()){
        let book=books.get(q.asset);
        if(book&&q.at<book.at)continue;
        if(book&&m.event_type==='price_change'){
          const changes=array(m.price_changes).filter(d=>String(d.asset_id)===q.asset);
          if(!changes.length||changes.some(d=>probability(d.price)===null||n(d.size)===null||n(d.size)<0||!['BUY','SELL'].includes(String(d.side).toUpperCase()))){books.delete(q.asset);book=null;}
          else {
            for(const d of changes){const side=String(d.side).toUpperCase()==='BUY'?book.bids:book.asks,p=probability(d.price),z=n(d.size);if(z===0)side.delete(p);else side.set(p,z);}
            book.depthAt=q.at;
          }
        }
        if(book){
          const t=top(book);
          if(t.bid!==q.bid||t.ask!==q.ask){books.delete(q.asset);book=null;}
          else book.at=q.at;
        }
        // A top-only observation cannot refresh the age of order sizes.
        out.push(book&&now>=book.depthAt&&now-book.depthAt<=3000?depth(book,q):q);
      }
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
  // An exact, explicitly resolved binary market can publish the winner even
  // when its completed dollar price is absent. Never use live odds as outcomes.
  function resolvedPolyDirection(m){
    if(!m||m.closed!==true||!(m.resolved===true||[m.umaResolutionStatus,m.resolutionStatus,m.resolution_status,m.status].some(x=>String(x).toLowerCase()==='resolved')))return null;
    const labels=array(m.outcomes).map(x=>String(x).toLowerCase()),prices=array(m.outcomePrices??m.outcome_prices).map(probability);
    const up=labels.indexOf('up'),down=labels.indexOf('down');
    if(labels.length!==2||prices.length!==2||up<0||down<0)return null;
    return prices[up]===1&&prices[down]===0?1:prices[up]===0&&prices[down]===1?-1:null;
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
      const exit=now>=s.target?[meta.finalPrice,meta.final_price,nested.finalPrice,nested.final_price,event.finalPrice,event.final_price,mm?.finalPrice,mm?.final_price].map(positive).find(x=>x!==null)??null:null;
      const winner=now>=s.target?resolvedPolyDirection(mm):null;
      const priceDirection=entry!==null&&exit!==null?(exit>=entry?1:-1):null;
      // Contradictory official fields are not safe to score until corrected.
      const conflict=winner!==null&&priceDirection!==null&&winner!==priceDirection;
      const actual=conflict?null:winner??priceDirection;
      return {...s,marketId:s.slug,link:'https://polymarket.com/event/'+s.slug,entry,exit:conflict?null:exit,actual,settlementConflict:conflict,source:'Gamma',sourceRank:2,benchmarkKind:benchmark(event).includes('btc-usd-twap-60s-streams')?'chainlink-twap60':null,quote:parsePolyQuote(event,s,now)};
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
    const valid=d=>d&&positive(d.entry)!==null;
    const settled=d=>d&&(d.actual===1||d.actual===-1||positive(d.exit)!==null);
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
        try{const raw=await get(uri),r=parse(s,raw,now);if(r){event=raw;if(now<s.target)onPartial(r);if(!first||[1,-1].includes(r.actual)&&![1,-1].includes(first.actual)||settled(r)&&!settled(first)||valid(r)&&!valid(first)&&!settled(first))first=r;
          if(now<s.target?valid(r):[1,-1].includes(r.actual)&&!r.settlementConflict)return r;}}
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
      if(best.settlementConflict)return best;
      const complete=data.find(r=>!r.settlementConflict&&settled(r)&&(r.entry===null||Math.abs(r.entry-best.entry)<1e-7));
      return !settled(best)&&complete?{...best,actual:complete.actual,exit:complete.exit}:best;
    }
    if(now>=s.target){if(data.some(r=>r.settlementConflict))return data.find(r=>r.settlementConflict);const complete=data.find(settled);if(complete)return complete;}
    if(now<s.target&&event){
      try{const prior=spec('Polymarket',s.h,s.time-s.h*M),r=boundaryFallback(s,event,await get(url(prior)),now);if(r){onPartial(r);return r;}}catch{}
    }
    const diagnostic=results.map((r,i)=>(i===0?'Gamma':'Price endpoint')+': '+(r.status==='rejected'?String(r.reason?.message||r.reason):r.value?.entry!=null?'target found':'no official target in response')).join(' | ');
    if(data[0])return {...data[0],diagnostic};
    throw Error(diagnostic);
  }
  const empty=()=>({correct:0,incorrect:0,expired:0,invalidated:0});
  const verifiedBlank=()=>Object.fromEntries(markets.map(([m,h])=>[key(m,h),{prediction:{correct:0,incorrect:0},lock:{correct:0,incorrect:0}}]));
  function verifiedResult(r,p){
    return !!(r&&!r.manual&&Number.isFinite(r.verifiedAt)&&r.verifiedAt>=r.time&&r.verifiedAt<r.target&&[1,-1].includes(r.actual)&&Number.isFinite(r.resolvedAt)&&r.resolvedAt>=r.target&&p&&[1,-1].includes(p.direction)&&Number.isFinite(p.at)&&p.at>=r.verifiedAt&&p.at<r.target&&['CORRECT','INCORRECT'].includes(p.result))?(p.direction===r.actual?'correct':'incorrect'):null;
  }
  function countVerified(stats,r){
    const row=stats[key(r.market,r.h)];if(!row)return;
    for(const kind of ['prediction','lock']){const result=verifiedResult(r,r[kind]);if(result)row[kind][result]++;}
  }
  function init(){return {version:1,earlyCalls:{},recordedStats:verifiedBlank(),recordedCohortStats:verifiedBlank(),rounds:{},stats:Object.fromEntries(markets.map(([m,h])=>[key(m,h),{prediction:empty(),lock:empty()}])),history:[],verifiedStats:verifiedBlank(),cohortStart:COHORT_START,cohortStats:verifiedBlank()};}
  function restore(old){
    const out=init();if(old?.version!==1)return out;
    for(const [m,h] of markets)for(const kind of ['prediction','lock'])for(const k of Object.keys(empty())){
      const x=old.stats?.[key(m,h)]?.[kind]?.[k];if(Number.isFinite(x)&&x>=0)out.stats[key(m,h)][kind][k]=x;
    }
    for(const [id,r] of Object.entries(old.rounds||{})){
      const s=spec(r?.market,r?.h,r?.time);
      if(s&&id===s.id&&r.id===s.id&&r.target===s.target&&positive(r.entry)!==null&&typeof r.marketId==='string'){
        const restored={...r};
        if(!restored.manual&&Number.isFinite(restored.verifiedAt)&&restored.prediction&&restored.prediction.at<restored.verifiedAt){
          restored.priorUnverifiedPrediction={...restored.prediction,result:'INVALIDATED'};
          restored.prediction=null;
          if(restored.lock&&restored.lock.at<restored.verifiedAt){restored.priorUnverifiedLock={...restored.lock,result:'INVALIDATED'};restored.lock=null;}
          if(!restored.lock){restored.venue=null;restored.lastDirection=0;restored.flips=[];restored.flipCount=0;}
        }
        out.rounds[id]=restored;
      }
    }
    out.history=Array.isArray(old.history)?old.history.filter(r=>spec(r?.market,r?.h,r?.time)&&positive(r.entry)!==null).slice(0,1000):[];
    // Old aggregate counters included manual calls, so rebuild once from
    // retained verified history only; later totals survive history pruning.
    const rebuilt=verifiedBlank(),cohort=verifiedBlank(),ids=new Set();
    for(const r of out.history){
      if(![1,-1].includes(r.actual)||ids.has(r.id))continue;ids.add(r.id);
      countVerified(rebuilt,r);if(r.time>=COHORT_START)countVerified(cohort,r);
    }
    for(const k of Object.keys(rebuilt))for(const kind of ['prediction','lock'])for(const result of ['correct','incorrect']){
      const saved=old.verifiedStats?.[k]?.[kind]?.[result],savedCohort=old.cohortStart===COHORT_START?old.cohortStats?.[k]?.[kind]?.[result]:null;
      out.verifiedStats[k][kind][result]=Math.max(rebuilt[k][kind][result],Number.isSafeInteger(saved)&&saved>=0?saved:0);
      out.cohortStats[k][kind][result]=Math.max(cohort[k][kind][result],Number.isSafeInteger(savedCohort)&&savedCohort>=0?savedCohort:0);
    }
    // The first directional forecast per contract is the public score. Old
    // verified-only counters are migrated without erasing learning or history.
    for(const [id,r] of Object.entries(old.earlyCalls||{})){
      const s=spec(r?.market,r?.h,r?.time),p=r?.prediction;
      if(s&&id===s.id&&r.id===id&&r.target===s.target&&r.marketId===s.slug&&p&&[1,-1].includes(p.direction)&&Number.isFinite(p.at)&&p.at>=s.time&&p.at<s.target&&
        (p.result==='PENDING'||p.result==='EXPIRED'||([1,-1].includes(r.actual)&&r.resolvedAt>=s.target&&p.result===(p.direction===r.actual?'CORRECT':'INCORRECT'))))out.earlyCalls[id]=r;
    }
    for(const k of Object.keys(rebuilt))for(const result of ['correct','incorrect']){
      const all=old.recordedStats?.[k]?.prediction?.[result],cohortTotal=old.recordedCohortStats?.[k]?.prediction?.[result];
      out.recordedStats[k].prediction[result]=Number.isSafeInteger(all)&&all>=0?all:out.verifiedStats[k].prediction[result];
      out.recordedCohortStats[k].prediction[result]=old.cohortStart===COHORT_START&&Number.isSafeInteger(cohortTotal)&&cohortTotal>=0?cohortTotal:out.cohortStats[k].prediction[result];
    }
    return out;
  }
  function countRecorded(state,r,result){
    if(!result)return;
    const k=key(r.market,r.h);
    state.recordedStats[k].prediction[result]++;
    if(r.time>=COHORT_START)state.recordedCohortStats[k].prediction[result]++;
  }
  // Record the first fresh directional reading even when the provider has not
  // yet published the opening price. It is never a verified target or lock.
  function recordEarly(state,s,f,obs){
    if(!s||s.market!=='Polymarket'||state.earlyCalls[s.id]||state.rounds[s.id]||state.history.some(r=>r.id===s.id&&[1,-1].includes(r.actual))||
      ![1,-1].includes(f?.direction)||!Number.isFinite(obs.now)||obs.now<s.time||s.target-obs.now<MIN_LEFT||
      !Number.isFinite(obs.eventTime)||!Number.isFinite(obs.receivedAt)||obs.eventTime<s.time||obs.eventTime>=s.target||obs.eventTime>obs.now+1000||obs.receivedAt>obs.now||obs.now-obs.eventTime>5000||obs.now-obs.receivedAt>5000)return false;
    state.earlyCalls[s.id]={...s,marketId:s.slug,prediction:{direction:f.direction,at:obs.now,agreement:f.agreement,price:obs.price,result:'PENDING'}};
    return true;
  }
  function settleEarly(state,data,now){
    const r=state.earlyCalls[data?.id];
    if(!r||!['PENDING','EXPIRED'].includes(r.prediction.result)||data.market!==r.market||data.h!==r.h||data.time!==r.time||data.target!==r.target||data.marketId!==r.marketId||now<r.target||data.settlementConflict)return false;
    const prior=state.history.find(x=>x.id===r.id&&[1,-1].includes(x.actual)&&!x.manual);
    // Accept a published binary winner or completed official opening/closing
    // prices. A spot proxy, provisional opening price or odds never settle.
    const actual=[1,-1].includes(data.actual)?data.actual:prior?.actual;
    if(![1,-1].includes(actual))return false;
    r.actual=actual;r.resolvedAt=now;r.exit=positive(data.exit);
    r.prediction.result=r.prediction.direction===actual?'CORRECT':'INCORRECT';
    r.prediction.resolvedAt=now;
    countRecorded(state,r,r.prediction.result.toLowerCase());
    return true;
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
    if(state.verifiedStats)countVerified(state.verifiedStats,r);
    if(!state.earlyCalls[r.id])countRecorded(state,r,verifiedResult(r,r.prediction));
    if(state.cohortStats&&r.time>=COHORT_START)countVerified(state.cohortStats,r);
    state.history.unshift(r);state.history=state.history.slice(0,1000);
    delete state.rounds[r.id];
  }
  function ingest(state,data,now){
    const changed=ingestVerified(state,data,now);
    return settleEarly(state,data,now)||changed;
  }
  function ingestVerified(state,data,now){
    if(!data)return false;
    const s=spec(data.market,data.h,data.time);
    if(!s||data.id!==s.id||data.target!==s.target||now<s.time||typeof data.marketId!=='string')return false;
    if(s.market==='Polymarket'&&data.marketId!==s.slug||s.market==='Kalshi'&&!data.marketId.startsWith('KXBTC15M-'))return false;
    let r=state.rounds[s.id],changed=false;
    if(!r&&state.history.some(x=>x.id===s.id&&[1,-1].includes(x.actual)))return false;
    const expired=!r&&now>=s.target?state.history.find(x=>x.id===s.id&&recoverable(x,now)):null;
    const previous=r||expired;
    // A verified, recorded target can be paired with a later official winner
    // or completed price for this exact contract. No new/backdated prediction.
    const publishedEntry=positive(data.entry);
    if(publishedEntry===null){
      if(!previous||previous.manual||!Number.isFinite(previous.verifiedAt)||previous.verifiedAt>=s.target||now<s.target||previous.marketId!==data.marketId||(![1,-1].includes(data.actual)&&positive(data.exit)===null))return false;
      data={...data,entry:previous.entry};
    }
    if(now>=s.target&&![1,-1].includes(data.actual)&&positive(data.exit)!==null)data={...data,actual:data.exit>=data.entry?1:-1};
    if(expired&&[1,-1].includes(data.actual)&&expired.marketId===data.marketId&&Math.abs(expired.entry-data.entry)<1e-7){
      // Recover a previously expired call, once. Keep its original timestamps
      // and do not resurrect invalidated or manually entered targets.
      r={...expired,actual:null,exit:null,resolvedAt:null};
      for(const kind of ['prediction','lock']){
        const call=r[kind];if(call?.result!=='EXPIRED')continue;
        r[kind]={...call,result:'PENDING',exit:null,resolvedAt:null};
        const counts=state.stats[key(r.market,r.h)][kind];counts.expired=Math.max(0,counts.expired-1);
      }
      state.history=state.history.filter(x=>x!==expired);state.rounds[s.id]=r;changed=true;
    }
    if(!r&&now>=s.target)return false;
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
    // Verification is a new observation, not retroactive validation of a
    // manual call. Archive existing unverified calls and start a clean round.
    if(r?.manual){finish(state,r,null,null,now,'INVALIDATED');r=null;changed=true;if(now>=s.target)return changed;}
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
  function recoverable(r,now){
    return r&&!r.manual&&Number.isFinite(r.verifiedAt)&&r.verifiedAt>=r.time&&r.verifiedAt<r.target&&now>=r.target&&now-r.target<=SETTLEMENT_RETRY&&r.actual==null&&['prediction','lock'].some(k=>{
      const p=r[k];return p?.result==='EXPIRED'&&[1,-1].includes(p.direction)&&Number.isFinite(p.at)&&p.at>=r.verifiedAt&&p.at<r.target;
    });
  }
  function settlementCandidates(state,now){
    const settled=new Set(state.history.filter(r=>[1,-1].includes(r.actual)).map(r=>r.id));
    const candidates=new Map();
    for(const r of Object.values(state.rounds))if(!r.manual&&r.target<=now&&!settled.has(r.id))candidates.set(r.id,r);
    for(const r of state.history)if(!settled.has(r.id)&&!candidates.has(r.id)&&recoverable(r,now))candidates.set(r.id,r);
    for(const r of Object.values(state.earlyCalls))if(r.prediction.result==='PENDING'&&r.target<=now&&now-r.target<=SETTLEMENT_RETRY&&!candidates.has(r.id))candidates.set(r.id,r);
    return [...candidates.values()].sort((a,b)=>b.target-a.target);
  }
  function expire(state,now){
    let changed=false;
    for(const r of Object.values(state.rounds))if(now>r.target+RECOVERY){finish(state,r,null,null,now,'EXPIRED');changed=true;}
    for(const r of Object.values(state.earlyCalls))if(r.prediction.result==='PENDING'&&now>r.target+SETTLEMENT_RETRY){r.prediction.result='EXPIRED';changed=true;}
    // Retain the latest 1000 early calls. Aggregate scores survive pruning.
    const ids=Object.keys(state.earlyCalls);if(ids.length>1000){for(const id of ids.sort((a,b)=>state.earlyCalls[b].target-state.earlyCalls[a].target).slice(1000))delete state.earlyCalls[id];changed=true;}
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
    if(r.manual||!Number.isFinite(r.verifiedAt)||r.verifiedAt>obs.now||r.verifiedAt>obs.receivedAt||r.prediction||![1,-1].includes(f?.direction)||r.target-obs.now<MIN_LEFT||!Number.isFinite(obs.eventTime)||!Number.isFinite(obs.receivedAt)||obs.eventTime<r.time||obs.eventTime>=r.target||obs.eventTime>obs.now+1000||obs.receivedAt>obs.now||obs.now-obs.eventTime>5000||obs.now-obs.receivedAt>5000)return false;
    r.venue=obs.venue;r.prediction={direction:f.direction,at:obs.now,agreement:f.agreement,price:obs.price,result:'PENDING'};
    if(!r.lastDirection)r.lastDirection=f.direction;return true;
  }
  return {M,RECOVERY,COHORT_START,SETTLEMENT_RETRY,settlementCandidates,markets,spec,active,label,key,url,webPriceUrl,kalshiAlternate,kalshiTicker,kalshiSingle,gammaQuery,parsePolyQuote,parseKalshiQuote,parseBook,parseSocketQuotes,socketBookUpdates,fetchPolyBooks,boundaryFallback,parse,parseWebPrice,fetchTarget,init,restore,verifiedResult,recordEarly,ingest,manualTarget,expire,adjusted,updatePrediction};
});

