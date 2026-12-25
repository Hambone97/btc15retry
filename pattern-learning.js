(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BTCPatternLearning=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const M=60000,H=[5,15],BUCKETS=6,MIN_LEFT=10000,RECOVERY=4*60*M,MAX_PENDING=100,MAX_DONE=600,MAX_RECENT=100,MAX_TAGS=160;
  const finite=x=>typeof x==='number'&&Number.isFinite(x),clip=(x,a,b)=>Math.max(a,Math.min(b,x));
  const validTag=x=>typeof x==='string'&&/^[a-z][a-z0-9:|_-]{0,90}$/.test(x);
  const quant=x=>Math.round(x*10000)/10000;
  const baseline=score=>clip(.5+.45*clip(score,-1,1),.05,.95);
  const hit=(p,y)=>p===.5?.5:((p>.5)===(y===1)?1:0);
  const gate=recent=>{
    let up=0,b=0,c=0,bh=0,ch=0,dh=0;
    for(const r of recent){up+=r.actual===1?1:0;b+=r.baseLoss;c+=r.candidateLoss;bh+=r.baseHit;ch+=r.candidateHit;dh+=r.deployedHit;}
    const n=recent.length,down=n-up,avg=x=>n?x/n:null;
    const enabled=n>=40&&up>=10&&down>=10&&avg(c)<=avg(b)-.004&&avg(ch)>=avg(bh)-.000001;
    return {n,up,down,baseLoss:avg(b),candidateLoss:avg(c),baseHit:avg(bh),candidateHit:avg(ch),deployedHit:avg(dh),enabled,blend:enabled?.20:0};
  };
  const blank=()=>({rounds:0,checkpoints:0,tags:{},recent:[],gate:gate([])});
  const init=()=>({version:1,models:{"5":blank(),"15":blank()},pending:{},done:[]});
  const validSpec=s=>s&&H.includes(s.h)&&s.scope==='Polymarket|'+s.h&&s.kind==='market'&&s.verified===true&&finite(s.time)&&s.time%(s.h*M)===0&&s.target===s.time+s.h*M&&finite(s.entry)&&s.entry>0&&typeof s.marketId==='string'&&s.marketId.length>0&&s.marketId.length<200;
  const identity=s=>JSON.stringify([s.h,s.time,s.entry,s.marketId]);
  const specCopy=s=>({h:s.h,scope:s.scope,kind:'market',verified:true,time:s.time,target:s.target,entry:s.entry,marketId:s.marketId});
  const count=x=>finite(x)&&x>=0?Math.min(x,1e9):0;
  function restore(raw){
    const st=init();if(raw?.version!==1)return st;
    for(const h of H){
      const prev=raw.models?.[h],m=st.models[h];if(!prev)continue;
      m.rounds=count(prev.rounds);m.checkpoints=count(prev.checkpoints);
      if(Array.isArray(prev.recent))m.recent=prev.recent.filter(x=>x&&[1,-1].includes(x.actual)&&finite(x.time)&&['baseLoss','candidateLoss','deployedLoss','baseHit','candidateHit','deployedHit'].every(k=>finite(x[k])&&x[k]>=0&&x[k]<=1)).slice(-MAX_RECENT);
      for(const [tag,x] of Object.entries(prev.tags||{}).filter(([tag,x])=>validTag(tag)&&x&&finite(x.n)&&x.n>0&&finite(x.residual)&&Math.abs(x.residual)<=x.n+.0001&&finite(x.at)).sort((a,b)=>b[1].at-a[1].at).slice(0,MAX_TAGS)){
        m.tags[tag]={n:count(x.n),residual:clip(x.residual,-count(x.n),count(x.n)),at:clip(x.at,0,m.rounds)};
      }
      m.gate=gate(m.recent);
    }
    st.done=Array.isArray(raw.done)?raw.done.filter(x=>typeof x==='string'&&x.length<400).slice(-MAX_DONE):[];
    for(const [id,g] of Object.entries(raw.pending||{}).slice(-MAX_PENDING)){
      if(!validSpec(g?.spec)||identity(g.spec)!==id||st.done.includes(id)||!Array.isArray(g.points))continue;
      const used=new Set(),points=[];
      for(const p of g.points){
        if(!p||!Number.isInteger(p.bucket)||p.bucket<0||p.bucket>=BUCKETS||used.has(p.bucket)||!finite(p.at)||p.at<g.spec.time||p.at>=g.spec.target-MIN_LEFT||!['b','c','d'].every(k=>finite(p[k])&&p[k]>=.05&&p[k]<=.95)||!Array.isArray(p.tags)||p.tags.length>14||!p.tags.length||!p.tags.every(validTag))continue;
        used.add(p.bucket);points.push({bucket:p.bucket,at:p.at,b:p.b,c:p.c,d:p.d,tags:[...new Set(p.tags)]});
      }
      if(points.length)st.pending[id]={spec:specCopy(g.spec),points,lastEvent:finite(g.lastEvent)?g.lastEvent:points.at(-1).at,lastReceipt:finite(g.lastReceipt)?g.lastReceipt:points.at(-1).at};
    }
    return st;
  }
  function classify(p,f,c){
    if(!p||!Array.isArray(p.returns)||p.returns.length<5||!p.returns.every(finite)||!finite(p.efficiency)||!finite(p.volShift)||!finite(p.move)||p.move<=0||!finite(p.price)||!finite(p.wickBalance)||!finite(p.body)||!finite(p.breakout)||!finite(p.vol)||!finite(f?.score))return null;
    const [r1,r3,r5,r15]=p.returns,eff=p.efficiency,shift=p.volShift;
    const trend=eff>.55?'uptrend':eff<-.55?'downtrend':'range';
    const volatility=shift>.3?'expanding':shift<-.3?'compressing':'normal';
    const dir=n=>n>0?'up':'down';
    let momentum='mixed';
    if(Math.abs(r1)>.30&&Math.abs(r5)>.25&&Math.sign(r1)!==Math.sign(r5))momentum='reversal-'+dir(r1);
    else if(Math.abs(r3)>.30&&Math.sign(r3)===Math.sign(r15)&&Math.abs(r3)>Math.abs(r15)+.15)momentum='accelerating-'+dir(r3);
    else if(Math.abs(r5)>.30&&Math.sign(r5)===Math.sign(r15))momentum='continuation-'+dir(r5);
    const unusual=Math.abs(r1)>.85&&shift>.25?'shock-'+dir(r1):Math.abs(eff)<.20&&shift>.30?'choppy-volatile':'ordinary';
    const candle=p.wickBalance>.45?'lower-wick':p.wickBalance<-.45?'upper-wick':Math.abs(p.body)>.65?'strong-body-'+dir(p.body):'balanced';
    const breakout=p.breakout>.4?'up':p.breakout<-.4?'down':'none';
    const volume=p.volumeKnown?p.vol>.5?'surge':p.vol<-.5?'quiet':'normal':'missing';
    const other=finite(c.otherScore)?c.otherScore:0,alignment=Math.abs(other)<.22||Math.abs(f.score)<.22?'mixed':Math.sign(other)===Math.sign(f.score)?'aligned-'+dir(f.score):'conflict';
    const phase=finite(c.remaining)&&finite(c.span)&&c.span>0?clip(c.remaining/c.span,0,1):1,phaseName=phase>2/3?'early':phase>1/3?'mid':'late';
    const gap=finite(c.entry)?(p.price-c.entry)/(p.move*Math.sqrt(Math.max(1,(c.remaining||M)/M))):0,target=Math.abs(gap)<.35?'near':gap>0?'above':'below';
    const q=c.polymarket,spread=q?.kind==='book'&&finite(q.at)&&finite(c.now)&&c.now>=q.at&&c.now-q.at<=5000&&finite(q.upBid)&&finite(q.upAsk)&&q.upAsk>=q.upBid&&q.upBid>=0&&q.upAsk<=1?q.upAsk-q.upBid:null,liquidity=spread===null?'missing':spread>.08?'wide':spread<.025?'tight':'normal';
    return ['trend:'+trend,'momentum:'+momentum,'volatility:'+volatility,'unusual:'+unusual,'candle:'+candle,'breakout:'+breakout,'volume:'+volume,'alignment:'+alignment,'target:'+target,'phase:'+phaseName,'spread:'+liquidity,'regime:'+trend+'|'+volatility+'|'+phaseName,'setup:'+trend+'|'+momentum+'|'+target];
  }
  function evaluate(state,h,f,p,context={}){
    const m=state?.models?.[h],tags=classify(p,f,context);if(!m||!tags)return null;
    const b=baseline(f.score);let total=0,correction=0;
    for(const tag of tags){
      const r=m.tags[tag];if(!r)continue;
      const decay=Math.pow(.995,Math.max(0,m.rounds-r.at)),n=r.n*decay;if(n<3)continue;
      const w=Math.sqrt(Math.min(n,40)),residual=r.residual*decay/(n+10);
      correction+=w*residual;total+=w;
    }
    const c=clip(b+clip(total?correction/total:0,-.15,.15),.05,.95),blend=m.gate.blend,d=clip(b*(1-blend)+c*blend,.05,.95),score=clip((d-.5)/.45,-1,1);
    const forecast=blend>0?{...f,score,agreement:Math.round(Math.abs(score)*100),direction:score>=.22?1:score<=-.22?-1:0,patternAdaptive:'validated blend'}:{...f,patternAdaptive:'observing'};
    return {tags,b,c,d,forecast};
  }
  function finishWithoutLearning(state,id){
    delete state.pending[id];state.done.push(id);state.done=state.done.slice(-MAX_DONE);
  }
  function capture(state,s,obs,e){
    if(!validSpec(s)||!e||!Array.isArray(e.tags)||!e.tags.every(validTag)||!obs||!['now','eventTime','receivedAt'].every(k=>finite(obs[k]))||obs.now-obs.eventTime>5000||obs.eventTime>obs.now+1000||obs.now-obs.receivedAt>5000||obs.receivedAt>obs.now||obs.now<s.time||obs.now>=s.target-MIN_LEFT||obs.eventTime<s.time||obs.receivedAt<s.time||obs.eventTime>=s.target-MIN_LEFT||obs.receivedAt>=s.target-MIN_LEFT)return false;
    const span=s.target-s.time-MIN_LEFT,bucket=Math.floor((obs.now-s.time)*BUCKETS/span);
    if(bucket<0||bucket>=BUCKETS||Math.floor((obs.eventTime-s.time)*BUCKETS/span)!==bucket||Math.floor((obs.receivedAt-s.time)*BUCKETS/span)!==bucket)return false;
    const id=identity(s);if(state.done.includes(id))return false;
    let revised=false;
    for(const [oldId,g] of Object.entries(state.pending))if(oldId!==id&&g.spec.h===s.h&&g.spec.time===s.time){finishWithoutLearning(state,oldId);revised=true;}
    let g=state.pending[id];
    if(!g){if(Object.keys(state.pending).length>=MAX_PENDING)return revised;g=state.pending[id]={spec:specCopy(s),points:[],lastEvent:-Infinity,lastReceipt:-Infinity};}
    if(g.points.some(p=>p.bucket===bucket)||obs.eventTime<=g.lastEvent||obs.receivedAt<=g.lastReceipt)return revised;
    g.points.push({bucket,at:obs.now,tags:[...new Set(e.tags)],b:quant(e.b),c:quant(e.c),d:quant(e.d)});g.lastEvent=obs.eventTime;g.lastReceipt=obs.receivedAt;return true;
  }
  function settle(state,id,actual){
    const g=state.pending[id];if(!g||state.done.includes(id))return false;
    finishWithoutLearning(state,id);
    if(![1,-1].includes(actual)||!g.points.length)return true;
    const m=state.models[g.spec.h],n=g.points.length,y=actual===1?1:0,metric={time:g.spec.time,actual,baseLoss:0,candidateLoss:0,deployedLoss:0,baseHit:0,candidateHit:0,deployedHit:0},updates={};
    for(const p of g.points){
      for(const [key,k] of [['base','b'],['candidate','c'],['deployed','d']]){metric[key+'Loss']+=(p[k]-y)**2/n;metric[key+'Hit']+=hit(p[k],y)/n;}
      for(const tag of new Set(p.tags)){const u=updates[tag]||(updates[tag]={n:0,residual:0});u.n+=1/n;u.residual+=(y-p.b)/n;}
    }
    m.rounds++;m.checkpoints+=n;
    for(const [tag,u] of Object.entries(updates)){
      const r=m.tags[tag]||{n:0,residual:0,at:m.rounds},decay=Math.pow(.995,Math.max(0,m.rounds-r.at));
      m.tags[tag]={n:r.n*decay+u.n,residual:r.residual*decay+u.residual,at:m.rounds};
    }
    const entries=Object.entries(m.tags);if(entries.length>MAX_TAGS)m.tags=Object.fromEntries(entries.sort((a,b)=>b[1].at-a[1].at||b[1].n-a[1].n).slice(0,MAX_TAGS));
    for(const k of ['baseLoss','candidateLoss','deployedLoss','baseHit','candidateHit','deployedHit'])metric[k]=clip(metric[k],0,1);
    m.recent.push(metric);m.recent=m.recent.slice(-MAX_RECENT);m.gate=gate(m.recent);return true;
  }
  function resolve(state,history,now){
    let changed=false;for(const [id,g] of Object.entries(state.pending)){
      const s=g.spec;if(now<s.target)continue;
      const exact=history.find(r=>r.market==='Polymarket'&&r.h===s.h&&r.time===s.time&&r.target===s.target&&r.marketId===s.marketId&&r.entry===s.entry&&!r.manual&&finite(r.verifiedAt)&&r.verifiedAt>0&&r.verifiedAt<=g.points[0].at&&finite(r.resolvedAt)&&r.resolvedAt>=s.target&&r.resolvedAt<=now&&[1,-1].includes(r.actual));
      if(exact){changed=settle(state,id,exact.actual)||changed;continue;}
      const invalid=history.some(r=>r.market==='Polymarket'&&r.h===s.h&&r.time===s.time&&r.entry===s.entry&&r.marketId===s.marketId&&(r.prediction?.result==='INVALIDATED'||r.lock?.result==='INVALIDATED'));
      if(invalid||now>s.target+RECOVERY){finishWithoutLearning(state,id);changed=true;}
    }
    return changed;
  }
  function report(state,h){const m=state.models[h];return {rounds:m.rounds,checkpoints:m.checkpoints,patterns:Object.keys(m.tags).length,...m.gate};}
  return {init,restore,classify,evaluate,capture,resolve,report};
});
