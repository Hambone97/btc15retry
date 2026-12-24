(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BTCModel=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const M=60000, H=[5,15], ROUND_GRACE=20000, RECOVERY_MS=4*60*M, keys=['ema','rsi','macd','momentum','kalshi','polymarket','spy'];
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const sign=(x,t=0)=>x>t?1:x< -t?-1:0;
  const init=()=>({version:6,models:Object.fromEntries(H.map(h=>[h,{weights:Object.fromEntries(keys.map(k=>[k,k==='rsi'?.7:1])),observations:Object.fromEntries(keys.map(k=>[k,{right:0,wrong:0}])),stats:{correct:0,incorrect:0,neutral:0,expired:0},patterns:{}}])),pending:[],history:[],last:{}});
  function emaSeries(v,p){const k=2/(p+1),s=[v[0]];for(let i=1;i<v.length;i++)s.push(v[i]*k+s[i-1]*(1-k));return s;}
  function features(candles,price,h){
    const v=candles.map(c=>c.close); if(v.length<60||v.some(x=>!Number.isFinite(x)||x<=0))return null;
    v[v.length-1]=price;
    const e9=emaSeries(v,9).at(-1),e21=emaSeries(v,21).at(-1),e12=emaSeries(v,12),e26=emaSeries(v,26),line=e12.map((x,i)=>x-e26[i]),macd=line.at(-1),hist=macd-emaSeries(line,9).at(-1);
    let gain=0,loss=0;for(let i=v.length-14;i<v.length;i++){const d=v[i]-v[i-1];gain+=Math.max(d,0);loss+=Math.max(-d,0);}
    const rsi=gain===0&&loss===0?50:loss===0?100:100-100/(1+gain/loss);
    const momentum=(price/v.at(-1-h)-1)*100;
    return {e9,e21,rsi,macd,hist,momentum,factors:{ema:sign(e9-e21),rsi:rsi>55?1:rsi<45?-1:0,macd:sign(hist),momentum:sign(momentum,.015)}};
  }
  function predict(state,h,candles,price,extra={}){
    const f=features(candles,price,h);if(!f)return null;
    const factors={...f.factors,...extra},own=state.models[h],other=state.models[h===5?15:5];let score=0,total=0;
    for(const k of keys){if(!Number.isFinite(factors[k]))continue;const n=other.observations[k].right+other.observations[k].wrong;const transfer=.25*Math.min(1,n/100);const w=own.weights[k]*(1-transfer)+other.weights[k]*transfer;score+=w*clamp(factors[k],-1,1);total+=w;}
    score=total?score/total:0;
    const pattern=keys.map(k=>!Number.isFinite(factors[k])?'?':factors[k]>0?'+':factors[k]<0?'-':'0').join('');
    const p=own.patterns[pattern];if(p&&p.up+p.down>=20){const learned=(p.up-p.down)/(p.up+p.down+20);score=.85*score+.15*learned;}
    return {h,score,agreement:Math.round(Math.abs(score)*100),direction:sign(score,.22),factors,pattern,features:f};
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
    if(!old||old.version!==5)return next;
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
    return {h,start,target,price:p?p.entry:closeAt(confirmed,start),venue:p?p.venue:venue,prediction:p||null};
  }
  function createRound(state,h,confirmed,now,venue,extra={}){
    if(!H.includes(h))return false;
    const start=roundStart(now,h),key=String(h);
    if(now-start>ROUND_GRACE||state.last[key]>=start)return false;
    // Require exactly 60 confirmed, contiguous candles ending at the boundary.
    // Never use a candle, trade or outside indicator from after the boundary.
    const past=Array.from({length:60},(_,i)=>confirmed instanceof Map?confirmed.get(start-(60-i)*M):confirmed.find(c=>c.time===start-(60-i)*M));
    if(past.some(c=>!c||!Number.isFinite(c.close)||c.close<=0))return false;
    const price=past.at(-1).close,f=predict(state,h,past,price,extra);
    if(!f)return false;
    state.last[key]=start;
    state.pending.push({...f,signalDirection:f.direction,direction:sign(f.score),entry:price,time:start,issuedAt:now,target:start+h*M,venue,id:h+'|'+start,mode:'fixed',result:'PENDING'});
    return true;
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
      const exit=p.mode==='fixed'&&p.venue===venue&&now>=p.target?closeAt(confirmed,p.target):null;
      if(exit!==null)settle(state,p,exit,now);
      else if(now>p.target+RECOVERY_MS){p.result='EXPIRED';p.resolvedAt=now;p.reason='Closing candle unavailable';state.models[p.h].stats.expired++;}
      else{remaining.push(p);continue;}
      state.history.unshift(p);changed=true;
    }
    state.pending=remaining;state.history=state.history.slice(0,1000);return changed;
  }
  return {init,migrate,features,predict,createRound,resolveRounds,roundStart,roundContext,closeAt,ROUND_GRACE,keys,H};
});
