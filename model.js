(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BTCModel=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const M=60000, H=[5,15], ROUND_GRACE=20000, RECOVERY_MS=4*60*M, LOCK_SCORE=.80, MARKET_LOCK_PROBABILITY=.71, FLIP_SCORE=.35, CONFIRM_MS=2000, CONFIRM_TICKS=3, MAX_GAP=7000, LOCK_MIN_LEFT=10000, keys=['ema','rsi','macd','momentum','kalshi','polymarket','spy'];
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const sign=(x,t=0)=>x>t?1:x< -t?-1:0;
  const emptyStats=()=>({correct:0,incorrect:0,neutral:0,expired:0});
  const init=()=>({version:7,monitors:{},signalHistory:[],lockStats:Object.fromEntries(H.map(h=>[h,emptyStats()])),models:Object.fromEntries(H.map(h=>[h,{weights:Object.fromEntries(keys.map(k=>[k,k==='rsi'?.7:1])),observations:Object.fromEntries(keys.map(k=>[k,{right:0,wrong:0}])),stats:{correct:0,incorrect:0,neutral:0,expired:0},patterns:{}}])),pending:[],history:[],last:{}});
  // Use precisely the 60 exchange-minute slots ending at the accepted tick.
  // Do not treat an extra (newer) REST candle or a count of 60 as continuity.
  function liveWindow(candles,eventTime){
    if(!Number.isFinite(eventTime)||eventTime<=0)return {rows:null,missing:[],end:null};
    const end=Math.floor(eventTime/M)*M,start=end-59*M;
    // Hot path: the common contiguous case requires no map allocation.
    let i=candles.length-1;while(i>=0&&candles[i].time>end)i--;
    if(i>=59&&candles[i].time===end){
      const rows=candles.slice(i-59,i+1);
      if(rows.every((c,j)=>c.time===start+j*M&&Number.isFinite(c.close)&&c.close>0))return {rows,missing:[],end};
    }
    const byTime=new Map(candles.filter(c=>Number.isFinite(c.close)&&c.close>0).map(c=>[c.time,c])),missing=[],rows=[];
    for(let t=start;t<=end;t+=M){const c=byTime.get(t);if(c)rows.push(c);else missing.push(t);}
    return {rows:missing.length?null:rows,missing,end};
  }
  function emaSeries(v,p){const k=2/(p+1),s=[v[0]];for(let i=1;i<v.length;i++)s.push(v[i]*k+s[i-1]*(1-k));return s;}
  // The two horizons share an identical 60-candle indicator history. Preserve
  // the exact calculation order; derive only the horizon-specific momentum twice.
  let emaCache=null;
  function sharedFeatures(candles,price){
    const v=candles.map(c=>c.close);if(!Number.isFinite(price)||price<=0||v.length<60||v.some(x=>!Number.isFinite(x)||x<=0))return null;
    v[v.length-1]=price;
    let samePrefix=emaCache?.prefix.length===v.length-1;
    if(samePrefix)for(let i=0;i<v.length-1;i++)if(v[i]!==emaCache.prefix[i]){samePrefix=false;break;}
    if(!samePrefix){
      const prefix=v.slice(0,-1);
      const e12=emaSeries(prefix,12),e26=emaSeries(prefix,26),line=e12.map((x,i)=>x-e26[i]);
      emaCache={prefix,e9:emaSeries(prefix,9).at(-1),e21:emaSeries(prefix,21).at(-1),e12:e12.at(-1),e26:e26.at(-1),signal:emaSeries(line,9).at(-1)};
    }
    const step=(prior,next,p)=>next*(2/(p+1))+prior*(1-2/(p+1));
    const e9=step(emaCache.e9,price,9),e21=step(emaCache.e21,price,21),macd=step(emaCache.e12,price,12)-step(emaCache.e26,price,26),hist=macd-step(emaCache.signal,macd,9);
    let gain=0,loss=0;for(let i=v.length-14;i<v.length;i++){const d=v[i]-v[i-1];gain+=Math.max(d,0);loss+=Math.max(-d,0);}
    const rsi=gain===0&&loss===0?50:loss===0?100:100-100/(1+gain/loss);
    let moveSum=0;for(let i=v.length-15;i<v.length;i++)moveSum+=Math.abs(v[i]-v[i-1]);
    const meanMove=moveSum/15;
    return {v,price,e9,e21,rsi,macd,hist,meanMove};
  }
  function horizonFeatures(shared,h){
    if(!shared||!H.includes(h))return null;
    const {v,price,e9,e21,rsi,macd,hist,meanMove}=shared;
    const momentum=(price/v.at(-1-h)-1)*100;
    return {e9,e21,rsi,macd,hist,momentum,meanMove,factors:{ema:sign(e9-e21),rsi:rsi>55?1:rsi<45?-1:0,macd:sign(hist),momentum:sign(momentum,.015)}};
  }
  function features(candles,price,h){return H.includes(h)?horizonFeatures(sharedFeatures(candles,price),h):null;}
  function scoreFeatures(state,h,f,extra={}){
    if(!f)return null;
    const factors={...f.factors,...extra},own=state.models[h],other=state.models[h===5?15:5];let score=0,total=0;
    for(const k of keys){if(!Number.isFinite(factors[k]))continue;const n=other.observations[k].right+other.observations[k].wrong;const transfer=.25*Math.min(1,n/100);const w=own.weights[k]*(1-transfer)+other.weights[k]*transfer;score+=w*clamp(factors[k],-1,1);total+=w;}
    score=total?score/total:0;
    const pattern=keys.map(k=>!Number.isFinite(factors[k])?'?':factors[k]>0?'+':factors[k]<0?'-':'0').join('');
    const p=own.patterns[pattern];if(p&&p.up+p.down>=20){const learned=(p.up-p.down)/(p.up+p.down+20);score=.85*score+.15*learned;}
    return {h,score,agreement:Math.round(Math.abs(score)*100),direction:sign(score,.22),factors,pattern,features:f};
  }
  function predict(state,h,candles,price,extra={}){return scoreFeatures(state,h,features(candles,price,h),extra);}
  function featuresPair(candles,price){const shared=sharedFeatures(candles,price);return Object.fromEntries(H.map(h=>[h,horizonFeatures(shared,h)]));}
  function scorePair(state,pair,extras={}){return Object.fromEntries(H.map(h=>[h,scoreFeatures(state,h,pair[h],extras[h])]));}
  function predictPair(state,candles,price,extras={}){
    const shared=sharedFeatures(candles,price);
    return Object.fromEntries(H.map(h=>[h,scoreFeatures(state,h,horizonFeatures(shared,h),extras[h])]));
  }
  // Round boundaries are multiples of 5/15 minutes. These align with Eastern
  // wall-clock minutes (including EST/EDT); timestamps remain unambiguous UTC.
  const roundStart=(now,h)=>Math.floor(now/(h*M))*h*M;
  const closeAt=(confirmed,boundary)=>{
    const c=confirmed instanceof Map?confirmed.get(boundary-M):confirmed.find(c=>c.time===boundary-M);
    return c&&Number.isFinite(c.close)&&c.close>0?c.close:null;
  };
  function migrate(old){
    const next=init();
    if(!old||![5,6,7].includes(old.version))return next;
    if(old.version>=6){
      // Additive migration: retain opening predictions, their scores, and all
      // existing learning. Never infer high-confidence locks retroactively.
      for(const h of H){
        const prior=old.models?.[h];if(!prior)continue;
        for(const k of keys){
          if(Number.isFinite(prior.weights?.[k]))next.models[h].weights[k]=clamp(prior.weights[k],.25,2.5);
          const obs=prior.observations?.[k];if(obs&&Number.isFinite(obs.right)&&Number.isFinite(obs.wrong))next.models[h].observations[k]={right:Math.max(0,obs.right),wrong:Math.max(0,obs.wrong)};
        }
        for(const k of Object.keys(emptyStats()))if(Number.isFinite(prior.stats?.[k]))next.models[h].stats[k]=Math.max(0,prior.stats[k]);
        next.models[h].patterns={...prior.patterns};
        if(old.version===7)for(const k of Object.keys(emptyStats()))if(Number.isFinite(old.lockStats?.[h]?.[k]))next.lockStats[h][k]=Math.max(0,old.lockStats[h][k]);
      }
      next.pending=Array.isArray(old.pending)?old.pending.filter(p=>p&&H.includes(p.h)&&p.mode==='fixed'&&Number.isFinite(p.entry)&&p.entry>0&&Number.isFinite(p.time)&&p.target===p.time+p.h*M&&typeof p.venue==='string'): [];
      next.history=Array.isArray(old.history)?old.history.filter(p=>p&&H.includes(p.h)).slice(0,1000):[];
      next.last={...old.last};next.legacyStats=old.legacyStats;
      if(old.version===7){
        next.monitors=Object.fromEntries(Object.entries(old.monitors||{}).filter(([id,m])=>m&&m.id===id&&H.includes(m.h)&&Number.isFinite(m.entry)&&m.entry>0&&Number.isFinite(m.time)&&m.target===m.time+m.h*M&&typeof m.venue==='string'));
        next.signalHistory=Array.isArray(old.signalHistory)?old.signalHistory.filter(m=>m&&H.includes(m.h)).slice(0,1000):[];
      }
      // Prevent an already recorded opening forecast from being recreated.
      for(const p of [...next.pending,...next.history])if(p.mode==='fixed'&&Number.isFinite(p.time))next.last[p.h]=Math.max(next.last[p.h]||0,p.time);
      return next;
    }
    // Preserve prior learning as a warm start but do not mix rolling accuracy
    // with the new, strictly clock-aligned experiment.
    next.legacyStats={};
    for(const h of H){
      const prior=old.models?.[h];if(!prior)continue;
      next.legacyStats[h]={...prior.stats};
      for(const k of keys){
        if(Number.isFinite(prior.weights?.[k]))next.models[h].weights[k]=prior.weights[k];
        if(prior.observations?.[k])next.models[h].observations[k]={...prior.observations[k]};
      }
      next.models[h].patterns={...prior.patterns};
    }
    next.history=[...(old.pending||[]).map(p=>({...p,mode:'rolling',result:'EXPIRED',reason:'Previous rolling forecast; not scored under fixed-round rules'})),...(old.history||[]).map(p=>({...p,mode:'rolling'}))].slice(0,1000);
    return next;
  }
  function roundContext(state,h,confirmed,now,venue){
    const start=roundStart(now,h),target=start+h*M;
    const p=state.pending.find(p=>p.mode==='fixed'&&p.h===h&&p.time===start)||state.history.find(p=>p.mode==='fixed'&&p.h===h&&p.time===start);
    const monitor=state.monitors[h+'|'+start]||null;
    return {h,start,target,price:p?p.entry:monitor?monitor.entry:closeAt(confirmed,start),venue:p?p.venue:monitor?monitor.venue:venue,prediction:p||null,monitor};
  }
  function createRound(state,h,confirmed,now,venue,extra={}){
    if(!H.includes(h))return false;
    const start=roundStart(now,h),key=String(h);
    if(now-start>ROUND_GRACE||state.last[key]>=start)return false;
    // Require exactly 60 confirmed, contiguous candles ending at the boundary.
    // Never use a candle, trade or outside indicator from after the boundary.
    const past=Array.from({length:60},(_,i)=>confirmed instanceof Map?confirmed.get(start-(60-i)*M):confirmed.find(c=>c.time===start-(60-i)*M));
    if(past.some(c=>!c||!Number.isFinite(c.close)||c.close<=0))return false;
    const price=past.at(-1).close,monitor=state.monitors[h+'|'+start];
    if(monitor&&(monitor.venue!==venue||monitor.entry!==price))return false;
    const f=predict(state,h,past,price,extra);
    if(!f)return false;
    state.last[key]=start;
    state.pending.push({...f,signalDirection:f.direction,direction:sign(f.score),entry:price,time:start,issuedAt:now,target:start+h*M,venue,id:h+'|'+start,mode:'fixed',result:'PENDING'});
    if(monitor&&!monitor.lastDirection)monitor.lastDirection=sign(f.score);
    return true;
  }
  function ensureMonitor(state,h,confirmed,now,venue){
    if(!H.includes(h))return false;
    const start=roundStart(now,h),id=h+'|'+start;
    if(state.monitors[id])return false;
    const p=state.pending.find(p=>p.id===id&&p.mode==='fixed');
    const entry=p?p.entry:closeAt(confirmed,start);
    if(!Number.isFinite(entry)||entry<=0)return false;
    state.monitors[id]={id,h,time:start,target:start+h*M,entry,venue:p?p.venue:venue,createdAt:now,lastDirection:p?.direction||0,lock:null,flips:[],flipCount:0};
    return true;
  }
  // Track actual new BTC trades, not repeated UI redraws. Confirmation requires
  // both exchange-time and receipt-time persistence and resets after a gap.
  function observeRound(state,h,tracker,forecast,obs,options={}){
    const m=state.monitors[h+'|'+roundStart(obs.now,h)];
    if(!m||!forecast||forecast.h!==h||!Number.isFinite(forecast.score)||!Number.isFinite(obs.price)||obs.price<=0||m.venue!==obs.venue||!Number.isFinite(obs.eventTime)||!Number.isFinite(obs.receivedAt)||obs.eventTime<m.time||obs.eventTime>=m.target||obs.receivedAt>=m.target||obs.receivedAt<m.time||obs.now-obs.eventTime>5000||obs.eventTime>obs.now+1000||obs.now-obs.receivedAt>5000||obs.receivedAt>obs.now||obs.now>=m.target||!Number.isFinite(obs.seq)){
      delete tracker[h];return false;
    }
    let t=tracker[h];
    if(!t||t.id!==m.id)t=tracker[h]={id:m.id,seq:-1,lastTime:0,lastReceipt:0,flip:null,lock:null};
    if(obs.seq<=t.seq)return false;
    if(obs.eventTime<t.lastTime||obs.receivedAt<t.lastReceipt||obs.eventTime-t.lastTime>MAX_GAP||obs.receivedAt-t.lastReceipt>MAX_GAP){t.flip=null;t.lock=null;}
    t.seq=obs.seq;t.lastTime=obs.eventTime;t.lastReceipt=obs.receivedAt;
    const score=clamp(forecast.score,-1,1),direction=sign(score,FLIP_SCORE-1e-9);
    function sustain(key,dir){
      if(!dir){t[key]=null;return false;}
      let c=t[key];if(!c||c.dir!==dir)c=t[key]={dir,count:0,first:obs.eventTime,received:obs.receivedAt};
      c.count++;
      return c.count>=CONFIRM_TICKS&&obs.eventTime-c.first>=CONFIRM_MS&&obs.receivedAt-c.received>=CONFIRM_MS;
    }
    let changed=false;
    if(sustain('flip',direction)&&direction!==m.lastDirection){
      const from=m.lastDirection;m.lastDirection=direction;changed=true;
      if(from){
        m.flipCount=(m.flipCount||0)+1;
        m.flips=[...(m.flips||[]),{from,to:direction,at:obs.now,price:obs.price,agreement:Math.round(Math.abs(score)*100)}].slice(-30);
      }
    }
    // A lock requires both model and price-to-beat confirmation. This is a
    // heuristic agreement threshold, NOT a calibrated probability.
    const core=['ema','rsi','macd','momentum'].filter(k=>sign(forecast.factors?.[k]||0)===direction).length;
    const move=Number.isFinite(forecast.features?.meanMove)?Math.max(0,forecast.features.meanMove):0;
    const buffer=Math.max(m.entry*.0001,.5*move*Math.sqrt(Math.max(1,(m.target-obs.now)/M)));
    // Official market locks use the existing score-derived directional
    // probability estimate. It is not a calibrated probability of winning.
    // Lock at the first eligible fresh observation rather than waiting for
    // extra price-buffer/core-vote/hold-time conditions. Spot research keeps
    // its original, separate high-agreement confirmation rule.
    const marketMode=options.officialMarket===true,estimate=options.directionalEstimate;
    const verified=!m.manual&&Number.isFinite(m.verifiedAt)&&m.verifiedAt>0&&m.verifiedAt<=obs.receivedAt&&m.verifiedAt<=obs.now&&Number.isFinite(m.entry)&&m.entry>0;
    const qualifies=marketMode
      ? !m.lock&&verified&&direction===forecast.direction&&!!direction&&Number.isFinite(estimate)&&estimate>=MARKET_LOCK_PROBABILITY&&estimate<=1&&m.target-obs.now>=LOCK_MIN_LEFT
      : !m.lock&&direction&&Math.abs(score)>=LOCK_SCORE&&core>=3&&direction*(obs.price-m.entry)>=buffer&&m.target-obs.now>=LOCK_MIN_LEFT;
    const lockReady=marketMode?qualifies:sustain('lock',qualifies?direction:0);
    if(lockReady){
      m.lock={direction,at:obs.now,eventTime:obs.eventTime,price:obs.price,entry:m.entry,agreement:Math.round(Math.abs(score)*100),score,core,buffer:marketMode?0:buffer,result:'PENDING'};
      if(marketMode){m.lock.estimatedProbability=estimate;m.lock.lockPolicy='first-71-estimate';m.lock.calibrated=options.calibrated===true;}
      changed=true;t.lock=null;
    }
    return changed;
  }
  function resolveMonitors(state,confirmed,venue,now){
    let changed=false;
    for(const [id,m] of Object.entries(state.monitors)){
      if(now<m.target)continue;
      const expired=now>m.target+RECOVERY_MS;
      const exit=!expired&&m.venue===venue?closeAt(confirmed,m.target):null;
      if(exit===null&&!expired)continue;
      if(m.lock){
        m.lock.exit=exit;m.lock.resolvedAt=exit===null?now:m.target;
        const actual=exit===null?null:sign(exit-m.entry);
        m.lock.result=exit===null?'EXPIRED':!actual?'NEUTRAL':actual===m.lock.direction?'CORRECT':'INCORRECT';
        state.lockStats[m.h][m.lock.result.toLowerCase()]++;
      }
      m.exit=exit;m.resolvedAt=exit===null?now:m.target;
      if(m.lock||m.flipCount)state.signalHistory.unshift(m);
      delete state.monitors[id];changed=true;
    }
    if(changed)state.signalHistory=state.signalHistory.slice(0,1000);
    return changed;
  }
  function settle(state,p,exit,observedAt){
    const actual=sign(exit-p.entry);
    p.exit=exit;p.actual=actual;p.resolvedAt=p.target;p.observedAt=observedAt;
    p.result=!actual||!p.direction?'NEUTRAL':actual===p.direction?'CORRECT':'INCORRECT';
    const model=state.models[p.h];model.stats[p.result.toLowerCase()]++;
    if(actual){
      const pat=model.patterns[p.pattern]||(model.patterns[p.pattern]={up:0,down:0,correct:0,incorrect:0,neutral:0});pat[actual===1?'up':'down']++;pat[p.result.toLowerCase()]++;
      p.contributions={};
      for(const k of keys){const vote=sign(p.factors[k]||0);if(!vote)continue;const obs=model.observations[k],aligned=vote===actual;obs[aligned?'right':'wrong']++;p.contributions[k]=aligned?'ALIGNED':'MISALIGNED';model.weights[k]=clamp(2*(obs.right+10)/(obs.right+obs.wrong+20),.25,2.5);}
    }
  }
  function resolveRounds(state,confirmed,venue,now){
    let changed=false;const remaining=[];
    for(const p of state.pending){
      const exit=p.mode==='fixed'&&p.venue===venue&&now>=p.target&&now<=p.target+RECOVERY_MS?closeAt(confirmed,p.target):null;
      if(exit!==null)settle(state,p,exit,now);
      else if(now>p.target+RECOVERY_MS){p.result='EXPIRED';p.resolvedAt=now;p.reason='Closing candle unavailable';state.models[p.h].stats.expired++;}
      else{remaining.push(p);continue;}
      state.history.unshift(p);changed=true;
    }
    state.pending=remaining;state.history=state.history.slice(0,1000);return changed;
  }
  return {init,migrate,liveWindow,features,predict,predictPair,featuresPair,scorePair,createRound,resolveRounds,ensureMonitor,observeRound,resolveMonitors,roundStart,roundContext,closeAt,ROUND_GRACE,LOCK_SCORE,MARKET_LOCK_PROBABILITY,FLIP_SCORE,CONFIRM_TICKS,CONFIRM_MS,LOCK_MIN_LEFT,keys,H};
});

