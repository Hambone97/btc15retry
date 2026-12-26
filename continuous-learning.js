(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BTCContinuousLearning=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const M=60000,BUCKETS=11,RECOVERY=4*60*M,MIN_LEFT=10000,MAX_PENDING=120,MAX_RECENT=120,MAX_DONE=500;
  const SCOPES=['Spot|5','Spot|15','Polymarket|5','Polymarket|15'];
  const FEATURES=['bias','baseline','otherHorizon','emaGap','rsi','macd','return1','return3','return5','return15','return30','trendEfficiency','volatilityShift','rangePosition','body','wickBalance','breakout','volumeImpulse','volumePresent','targetGap','timeLeft','polyQuote','polySpread','polyPresent','kalshiQuote','kalshiSpread','kalshiPresent','sessionSin','sessionCos'];
  const clip=(x,a,b)=>Math.max(a,Math.min(b,x));
  const finite=x=>typeof x==='number'&&Number.isFinite(x);
  const positive=x=>finite(x)&&x>0;
  const quant=x=>Math.round(x*10000)/10000;
  const sigmoid=x=>1/(1+Math.exp(-clip(x,-12,12)));
  const logit=p=>Math.log(p/(1-p));
  const baselineProbability=score=>clip(.5+.45*clip(score,-1,1),.05,.95);
  const blank=()=>({weights:FEATURES.map(()=>0),rounds:0,checkpoints:0,neutralRounds:0,expiredRounds:0,invalidatedRounds:0,recent:[],regimes:{},featureEvidence:FEATURES.map(()=>({aligned:0,opposed:0})),lastUpdate:0});
  const init=()=>({version:1,models:Object.fromEntries(SCOPES.map(s=>[s,blank()])),pending:{},done:[],captured:0,skipped:0});
  function validSpec(s){
    if(!s||!SCOPES.includes(s.scope)||![5,15].includes(s.h)||!s.scope.endsWith('|'+s.h)||!finite(s.time)||s.time%(s.h*M)!==0||s.target!==s.time+s.h*M||!positive(s.entry))return false;
    if(s.scope.startsWith('Spot|'))return ['Coinbase','Kraken'].includes(s.venue)&&s.kind==='spot';
    return s.kind==='market'&&typeof s.marketId==='string'&&s.marketId.length>0&&s.marketId.length<200&&s.verified===true;
  }
  const identity=s=>JSON.stringify([s.scope,s.time,s.entry,s.kind==='spot'?s.venue:s.marketId]);
  const horizon=(kind,h)=>kind+'|'+h;
  function cleanSpec(s){return {scope:s.scope,h:s.h,time:s.time,target:s.target,entry:s.entry,kind:s.kind,venue:s.kind==='spot'?s.venue:undefined,marketId:s.kind==='market'?s.marketId:undefined,verified:s.kind==='market'?true:undefined};}
  function restore(raw){
    const out=init();if(raw?.version!==1)return out;
    const count=x=>finite(x)&&x>=0?Math.min(1e12,x):0;
    for(const scope of SCOPES){
      const src=raw.models?.[scope],m=out.models[scope];if(!src)continue;
      if(Array.isArray(src.weights)&&src.weights.length===FEATURES.length)m.weights=src.weights.map(x=>finite(x)?clip(x,-1.5,1.5):0);
      for(const k of ['rounds','checkpoints','neutralRounds','expiredRounds','invalidatedRounds'])m[k]=count(src[k]);
      m.lastUpdate=finite(src.lastUpdate)&&src.lastUpdate>=0?src.lastUpdate:0;
      if(Array.isArray(src.recent))m.recent=src.recent.filter(r=>r&&[1,-1].includes(r.actual)&&finite(r.time)&&['baselineLoss','challengerLoss','deployedLoss','baselineHit','challengerHit','deployedHit'].every(k=>finite(r[k])&&r[k]>=0&&r[k]<=1)).slice(-MAX_RECENT);
      for(const [k,v] of Object.entries(src.regimes||{}))if(/^(trend|range)-(high|normal)\/(early|mid|late)$/.test(k)&&v&&finite(v.up)&&finite(v.down)&&finite(v.correct)&&finite(v.incorrect))m.regimes[k]={up:count(v.up),down:count(v.down),correct:count(v.correct),incorrect:count(v.incorrect)};
      if(Array.isArray(src.featureEvidence)&&src.featureEvidence.length===FEATURES.length)m.featureEvidence=src.featureEvidence.map(v=>({aligned:count(v?.aligned),opposed:count(v?.opposed)}));
    }
    out.done=Array.isArray(raw.done)?raw.done.filter(x=>typeof x==='string'&&x.length<400).slice(-MAX_DONE):[];
    for(const [id,g] of Object.entries(raw.pending||{}).slice(-MAX_PENDING)){
      if(!validSpec(g?.spec)||identity(g.spec)!==id||out.done.includes(id)||!Array.isArray(g.points))continue;
      const used=new Set(),points=g.points.filter(p=>p&&Number.isInteger(p.bucket)&&p.bucket>=0&&p.bucket<BUCKETS&&!used.has(p.bucket)&&used.add(p.bucket)&&finite(p.at)&&p.at>=g.spec.time&&p.at<g.spec.target-MIN_LEFT&&Array.isArray(p.x)&&p.x.length===FEATURES.length&&p.x.every(x=>finite(x)&&Math.abs(x)<=1)&&['b','c','d'].every(k=>finite(p[k])&&p[k]>0&&p[k]<1)&&/^(trend|range)-(high|normal)\/(early|mid|late)$/.test(p.regime)).slice(0,BUCKETS);
      if(points.length)out.pending[id]={spec:cleanSpec(g.spec),points,lastEvent:finite(g.lastEvent)?g.lastEvent:points.at(-1).at,lastReceipt:finite(g.lastReceipt)?g.lastReceipt:points.at(-1).at};
    }
    out.captured=count(raw.captured);out.skipped=count(raw.skipped);return out;
  }
  function prepare(candles,price){
    if(!positive(price)||!Array.isArray(candles)||candles.length<60)return null;
    // Walk exactly the last 60 validated minutes once. Avoid allocating
    // temporary close/move arrays and recomputing the same 15-move sum.
    // Individual sums retain their original left-to-right addition order.
    const first=candles.length-60,lastIndex=candles.length-1;
    let olderSum=0,recentSum=0,moveSum=0,rollingHigh=-Infinity,rollingLow=Infinity,previous;
    for(let i=first;i<=lastIndex;i++){
      const c=candles[i],j=i-first;
      if(!positive(c.close)||!finite(c.time)||(j&&c.time-candles[i-1].time!==M))return null;
      const v=i===lastIndex?price:c.close;
      if(j>=15){
        const d=Math.abs(v-previous);
        if(j<=54)olderSum+=d;
        if(j>=45)moveSum+=d;
        if(j>=55)recentSum+=d;
      }
      if(j>=44&&j<=58){rollingHigh=Math.max(rollingHigh,v);rollingLow=Math.min(rollingLow,v);}
      previous=v;
    }
    const move=Math.max(price*.000015,moveSum/15),recent=recentSum/5,older=olderSum/40;
    const volShift=Math.tanh(Math.log((recent+price*.000001)/(older+price*.000001)));
    const ret=n=>Math.tanh((price-candles[lastIndex-n].close)/(move*Math.sqrt(n)));
    const efficiency=clip((price-candles[lastIndex-15].close)/Math.max(move,moveSum),-1,1);
    const last=candles[lastIndex],high=positive(last.high)?Math.max(last.high,price):price,low=positive(last.low)?Math.min(last.low,price):price,open=positive(last.open)?last.open:price;
    const range=Math.max(high-low,move*.2);
    const rangePos=2*(price-rollingLow)/Math.max(move,rollingHigh-rollingLow)-1;
    // Sum the most recent 20 usable closed volumes from oldest to newest,
    // after finding which rows the original last-21-volume window contains.
    let volumeCount=0,volumeFirst=lastIndex,latestVolume=0,volumeSum=0;
    for(let i=lastIndex-1;i>=first&&volumeCount<21;i--){
      const v=candles[i].volume;
      if(!positive(v))continue;
      if(!volumeCount)latestVolume=v;
      volumeCount++;volumeFirst=i;
    }
    for(let i=volumeFirst,count=0;i<lastIndex&&count<volumeCount-1;i++){
      const v=candles[i].volume;if(positive(v)){volumeSum+=v;count++;}
    }
    const volumeKnown=volumeCount>=10;
    const vol=volumeKnown?Math.tanh(Math.log(latestVolume/Math.max(.000001,volumeSum/(volumeCount-1)))):0;
    return {price,time:last.time,move,returns:[ret(1),ret(3),ret(5),ret(15),ret(30)],efficiency,volShift,rangePosition:Math.tanh(rangePos),
      body:clip((price-open)/range,-1,1),wickBalance:clip(((Math.min(open,price)-low)-(high-Math.max(open,price)))/range,-1,1),
      breakout:Math.tanh(price>rollingHigh?(price-rollingHigh)/move:price<rollingLow?(price-rollingLow)/move:0),vol,volumeKnown};
  }
  function vectorPrepared(prepared,base,context={}){
    if(!prepared||!finite(base?.score))return null;
    const {price,move,returns,efficiency,volShift,rangePosition,body,wickBalance,breakout,vol,volumeKnown}=prepared,f=base.features||{};
    const remaining=finite(context.remaining)?Math.max(0,context.remaining):null,span=finite(context.span)&&context.span>0?context.span:1;
    const phase=remaining===null?1:clip(remaining/span,0,1);
    const gap=positive(context.entry)?Math.tanh((price-context.entry)/(move*Math.sqrt(Math.max(1,(remaining??M)/M)))):0;
    const observedAt=finite(context.now)?context.now:prepared.time;
    const quote=q=>q?.kind==='book'&&finite(q.at)&&observedAt>=q.at&&observedAt-q.at<=5000&&finite(q.up)&&q.up>=0&&q.up<=1&&finite(q.upBid)&&finite(q.upAsk)&&q.upAsk>=q.upBid&&q.upAsk-q.upBid<=.25?[2*q.up-1,clip((q.upAsk-q.upBid)/.25,0,1),1]:[0,0,0];
    const [pq,ps,pp]=quote(context.polymarket),[kq,ks,kp]=[0,0,0];
    const time=finite(context.now)?context.now:prepared.time;
    const angle=((time%(24*60*M))/(24*60*M))*Math.PI*2;
    const x=[1,base.score,finite(context.otherScore)?context.otherScore:0,Math.tanh(((f.e9??price)-(f.e21??price))/(move*4)),clip(((f.rsi??50)-50)/50,-1,1),Math.tanh((f.hist??0)/move),
      ...returns,efficiency,volShift,rangePosition,body,wickBalance,breakout,vol,volumeKnown?1:0,
      gap,2*phase-1,pq,ps,pp,kq,ks,kp,Math.sin(angle),Math.cos(angle)];
    return {x:x.map(v=>quant(clip(finite(v)?v:0,-1,1))),regime:(Math.abs(efficiency)>.55?'trend':'range')+'-'+(volShift>.25?'high':'normal')+'/'+(phase>2/3?'early':phase>1/3?'mid':'late')};
  }
  function vector(candles,price,base,context={}){return vectorPrepared(prepare(candles,price),base,context);}
  // Evaluations can run hundreds of times between settlements; cache the
  // immutable recent-window summary until the underlying cohort changes.
  const summaryCache=new WeakMap();
  function summarize(m){
    const r=m.recent,n=r.length,cached=summaryCache.get(m);
    if(cached&&cached.recent===r&&cached.length===n&&cached.rounds===m.rounds&&cached.last===r.at(-1))return cached.value;
    let up=0,bSum=0,cSum=0,dSum=0,bHit=0,cHit=0,dHit=0;
    for(const x of r){if(x.actual===1)up++;bSum+=x.baselineLoss;cSum+=x.challengerLoss;dSum+=x.deployedLoss;bHit+=x.baselineHit;cHit+=x.challengerHit;dHit+=x.deployedHit;}
    const down=n-up,avg=sum=>n?sum/n:null,b=avg(bSum),c=avg(cSum),bh=avg(bHit),ch=avg(cHit);
    // Compare genuine, pre-outcome shadow forecasts by completed round. A
    // challenger may influence predictions only after sufficient two-sided
    // evidence and a better probability-error score without lower hit rate.
    const enabled=n>=30&&up>=8&&down>=8&&c<=b-.005&&ch>=bh-.000001;
    const value={n,up,down,baselineLoss:b,challengerLoss:c,deployedLoss:avg(dSum),baselineHit:bh,challengerHit:ch,deployedHit:avg(dHit),enabled,blend:enabled?Math.min(.3,.15+(n-30)*.0025):0};summaryCache.set(m,{recent:r,length:n,rounds:m.rounds,last:r.at(-1),value});return value;
  }
  function evaluatePrepared(state,scope,base,prepared,context={}){
    const m=state.models[scope],vec=vectorPrepared(prepared,base,context);if(!m||!vec)return null;
    const b=baselineProbability(base.score),correction=m.weights.reduce((a,w,i)=>a+w*vec.x[i],0);
    const c=clip(sigmoid(logit(b)+clip(correction,-3,3)),.02,.98),gate=summarize(m),d=(1-gate.blend)*b+gate.blend*c;
    // Baseline score is exactly retained when the model is still in shadow.
    const score=gate.enabled?clip((d-.5)/.45,-1,1):base.score;
    return {x:vec.x,regime:vec.regime,b,c,d,enabled:gate.enabled,blend:gate.blend,forecast:gate.enabled?{...base,score,agreement:Math.round(Math.abs(score)*100),direction:score>=.22?1:score<=-.22?-1:0,adaptive:'validated blend'}:{...base,adaptive:'shadow learning'}};
  }
  function evaluate(state,scope,base,candles,price,context={}){return evaluatePrepared(state,scope,base,prepare(candles,price),context);}
  function capture(state,s,obs,evaluation){
    if(!validSpec(s)||!evaluation||!obs||!finite(obs.now)||!finite(obs.eventTime)||!finite(obs.receivedAt)||obs.now-obs.eventTime>5000||obs.eventTime>obs.now+1000||obs.now-obs.receivedAt>5000||obs.receivedAt>obs.now||obs.eventTime<s.time||obs.receivedAt<s.time||obs.now<s.time||obs.now>=s.target-MIN_LEFT||obs.eventTime>=s.target-MIN_LEFT||obs.receivedAt>=s.target-MIN_LEFT)return false;
    const span=s.target-s.time-MIN_LEFT,bucket=Math.floor((obs.now-s.time)*BUCKETS/span);
    if(bucket<0||bucket>=BUCKETS||Math.floor((obs.receivedAt-s.time)*BUCKETS/span)!==bucket||Math.floor((obs.eventTime-s.time)*BUCKETS/span)!==bucket)return false;
    const id=identity(s);if(state.done.includes(id))return false;
    let g=state.pending[id];
    if(!g){
      if(Object.keys(state.pending).length>=MAX_PENDING)return false;
      g=state.pending[id]={spec:cleanSpec(s),points:[],lastEvent:-1,lastReceipt:-1};
    }
    if(g.points.some(p=>p.bucket===bucket)||obs.eventTime<=g.lastEvent||obs.receivedAt<=g.lastReceipt)return false;
    g.points.push({bucket,at:obs.now,x:evaluation.x,b:quant(evaluation.b),c:quant(evaluation.c),d:quant(evaluation.d),regime:evaluation.regime});
    g.lastEvent=obs.eventTime;g.lastReceipt=obs.receivedAt;state.captured++;return true;
  }
  const hit=(p,y)=>p===.5?.5:(p>.5)===(y===1)?1:0;
  function settle(state,id,actual,now,reason){
    const g=state.pending[id];if(!g||state.done.includes(id))return false;
    const m=state.models[g.spec.scope],points=g.points;
    delete state.pending[id];state.done.push(id);state.done=state.done.slice(-MAX_DONE);
    if(reason){m[reason==='INVALIDATED'?'invalidatedRounds':'expiredRounds']++;return true;}
    if(actual!==1&&actual!==-1){m.neutralRounds++;return true;}
    if(!points.length)return true;
    const y=actual===1?1:0,n=points.length,metric={time:g.spec.time,actual,baselineLoss:0,challengerLoss:0,deployedLoss:0,baselineHit:0,challengerHit:0,deployedHit:0},gradient=FEATURES.map(()=>0);
    for(const p of points){
      for(const [field,k] of [['baseline','b'],['challenger','c'],['deployed','d']]){metric[field+'Loss']+=(p[k]-y)**2/n;metric[field+'Hit']+=hit(p[k],y)/n;}
      const regime=m.regimes[p.regime]||(m.regimes[p.regime]={up:0,down:0,correct:0,incorrect:0});regime[actual===1?'up':'down']+=1/n;
      const correct=hit(p.d,y);regime.correct+=correct/n;regime.incorrect+=(1-correct)/n;
      for(let i=0;i<FEATURES.length;i++){gradient[i]+=(y-p.c)*p.x[i]/n;if(Math.abs(p.x[i])>.05&&i!==0)m.featureEvidence[i][Math.sign(p.x[i])===actual?'aligned':'opposed']+=1/n;}
    }
    // One normalized learning update per resolved round regardless of how
    // many checkpoints were available. Gentle forgetting handles regime drift.
    const lr=.18/Math.sqrt(1+m.rounds/200);
    for(let i=0;i<m.weights.length;i++)m.weights[i]=quant(clip(m.weights[i]*.997+lr*gradient[i],-1.5,1.5));
    for(const k of ['baselineLoss','challengerLoss','deployedLoss','baselineHit','challengerHit','deployedHit'])metric[k]=clip(metric[k],0,1);
    m.rounds++;m.checkpoints+=n;m.lastUpdate=now;m.recent.push(metric);m.recent=m.recent.slice(-MAX_RECENT);
    return true;
  }
  function expire(state,now){let changed=false;for(const [id,g] of Object.entries(state.pending))if(now>g.spec.target+RECOVERY)changed=settle(state,id,null,now,'EXPIRED')||changed;return changed;}
  function resolveSpot(state,confirmed,venue,now){
    let changed=false;
    for(const [id,g] of Object.entries(state.pending)){
      const s=g.spec;if(s.kind!=='spot'||s.venue!==venue||now<s.target||now>s.target+RECOVERY)continue;
      const c=confirmed instanceof Map?confirmed.get(s.target-M):confirmed.find(x=>x.time===s.target-M);
      if(c?.time!==s.target-M||!positive(c.close))continue;
      changed=settle(state,id,Math.sign(c.close-s.entry),now)||changed;
    }
    return expire(state,now)||changed;
  }
  function resolveMarkets(state,history,now){
    let changed=false;for(const [id,g] of Object.entries(state.pending)){
      const s=g.spec;if(s.kind!=='market'||now<s.target||now>s.target+RECOVERY)continue;
      const exact=history.find(r=>r.id&&r.market+'|'+r.h===s.scope&&r.time===s.time&&r.target===s.target&&r.marketId===s.marketId&&r.entry===s.entry&&!r.manual&&[1,-1].includes(r.actual));
      if(exact){changed=settle(state,id,exact.actual,now)||changed;continue;}
      const revised=history.some(r=>r.market+'|'+r.h===s.scope&&r.time===s.time&&r.entry===s.entry&&r.marketId===s.marketId&&(r.prediction?.result==='INVALIDATED'||r.lock?.result==='INVALIDATED'));
      if(revised){changed=settle(state,id,null,now,'INVALIDATED')||changed;}
    }
    return expire(state,now)||changed;
  }
  function invalidateChangedMarket(state,s,now){
    let changed=false;for(const [id,g] of Object.entries(state.pending))if(g.spec.kind==='market'&&g.spec.scope===s.scope&&g.spec.time===s.time&&(g.spec.entry!==s.entry||g.spec.marketId!==s.marketId))changed=settle(state,id,null,now,'INVALIDATED')||changed;return changed;
  }
  function report(state,scope){
    const m=state.models[scope],s=summarize(m),groups=Object.values(state.pending).filter(g=>g.spec.scope===scope);
    const features=FEATURES.map((name,i)=>({name,weight:m.weights[i],evidence:m.featureEvidence[i].aligned+m.featureEvidence[i].opposed})).filter(x=>x.name!=='bias'&&x.evidence>=1).sort((a,b)=>Math.abs(b.weight)-Math.abs(a.weight)).slice(0,4);
    const patterns=Object.entries(m.regimes).map(([name,r])=>({name,n:r.up+r.down,hit:r.correct/Math.max(.00001,r.correct+r.incorrect)})).sort((a,b)=>b.n-a.n).slice(0,3);
    return {...s,rounds:m.rounds,checkpoints:m.checkpoints,neutral:m.neutralRounds,expired:m.expiredRounds,invalidated:m.invalidatedRounds,pending:groups.length,pendingPoints:groups.reduce((a,g)=>a+g.points.length,0),features,patterns,lastUpdate:m.lastUpdate};
  }
  return {M,BUCKETS,SCOPES,FEATURES,init,restore,prepare,vector,vectorPrepared,evaluate,evaluatePrepared,capture,resolveSpot,resolveMarkets,invalidateChangedMarket,expire,report,horizon,baselineProbability};
});
