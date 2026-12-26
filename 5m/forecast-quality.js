/* Causal, round-grouped model comparison and probability calibration. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BTCQuality=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const VERSION=1,PHASES=3,MAX=600,MIN=80,MIN_CAL=35,MAX_AGE=4*3600000,clip=(x,l=.02,h=.98)=>Math.max(l,Math.min(h,x)),finite=Number.isFinite,prob=x=>clip(.5+.45*Math.tanh(x)),loss=(p,y)=>(p-y)**2;
const names=['momentum','trend','reversal','target','market','flow','cross','benchmark','volume'];
const init=()=>({version:VERSION,history:[],pending:{}});
const validProb=p=>finite(p)&&p>=.02&&p<=.98;
const phase=(r,now)=>Math.min(PHASES-1,Math.floor(PHASES*(now-r.time)/(r.target-r.time)));
const specOK=r=>r&&r.market==='Polymarket'&&r.h===5&&!r.manual&&typeof r.id==='string'&&typeof r.marketId==='string'&&finite(r.entry)&&r.entry>0&&finite(r.time)&&r.time%300000===0&&r.target===r.time+300000&&finite(r.verifiedAt)&&r.verifiedAt>=r.time&&r.verifiedAt<r.target;
const pointOK=p=>p&&finite(p.at)&&Number.isInteger(p.phase)&&p.phase>=0&&p.phase<PHASES&&[p.base,p.challenger,p.selected].every(validProb)&&(p.cal===null||validProb(p.cal))&&p.models&&typeof p.models==='object';
function restore(raw){const s=init();if(raw?.version!==VERSION)return s;
 const ids=new Set();s.history=(Array.isArray(raw.history)?raw.history:[]).filter(r=>specOK(r)&&[0,1].includes(r.y)&&finite(r.resolvedAt)&&r.resolvedAt>=r.target&&Array.isArray(r.points)&&!ids.has(r.id)&&(ids.add(r.id),true)).slice(-MAX).map(r=>({...r,points:r.points.filter(p=>pointOK(p)&&p.at>=r.verifiedAt&&p.at<r.target-10000).slice(0,PHASES)}));
 for(const [id,r] of Object.entries(raw.pending||{}).slice(-100))if(id===r.id&&specOK(r)&&!ids.has(id)&&Array.isArray(r.points))s.pending[id]={...r,points:r.points.filter(p=>pointOK(p)&&p.at>=r.verifiedAt&&p.at<r.target-10000).slice(0,PHASES)};
 return s;
}
function stats(rows,a,b){let n=0,la=0,lb=0,ha=0,hb=0,up=0;
 for(const {p,y} of rows){if(!validProb(p[a])||!validProb(p[b]))continue;n++;up+=y;la+=loss(p[a],y);lb+=loss(p[b],y);ha+=Number((p[a]>=.5)===(y===1));hb+=Number((p[b]>=.5)===(y===1));}
 return {n,up,a:n?la/n:null,b:n?lb/n:null,hitA:n?ha/n:null,hitB:n?hb/n:null,pass:n>=MIN&&up>=15&&n-up>=15&&lb/n<la/n-.005&&hb>=ha};
}
function build(s){
 const phases=Array.from({length:PHASES},()=>({rows:[],bins:Array.from({length:10},()=>({n:0,up:0})),weights:{}}));
 for(const r of s.history)for(const p of r.points)if(pointOK(p))phases[p.phase].rows.push({p,y:r.y});
 for(const x of phases){
   x.rows=x.rows.slice(-300);
   x.promotion=stats(x.rows,'base','challenger');x.calibration=stats(x.rows,'selected','cal');
   for(const name of names){const a=x.rows.filter(e=>validProb(e.p.models[name]));const n=a.length,b=n?a.reduce((v,e)=>v+loss(e.p.models[name],e.y),0)/n:.25;x.weights[name]=n<25?1:clip(.25/(b+.025),.25,2);}
   for(const {p,y} of x.rows){const b=x.bins[Math.min(9,Math.floor(p.selected*10))];b.n++;b.up+=y;}
  }
 return {rounds:s.history.length,phases};
}
function evaluate(cache,r,f,p,c,now){
 if(!specOK(r)||!finite(f?.score)||!p||now<r.verifiedAt||now>=r.target-10000)return null;
 const k=phase(r,now),x=cache.phases[k];if(!x)return null;
 const b=clip(.5+.45*f.score),left=Math.max(.1,(r.target-now)/60000),scale=Math.max(p.price*.0001,p.move*Math.sqrt(left)),models={};
 const ret=p.returns||[];
 if(ret.length>=4&&ret.every(finite)){models.momentum=prob((ret[0]+ret[1]+ret[2])/2);models.trend=prob(1.5*p.efficiency+ret[3]);models.reversal=prob(-p.rangePosition*(1-Math.abs(p.efficiency)));if(p.volumeKnown)models.volume=prob(ret[1]*(1+Math.max(0,p.vol)));}
 models.target=prob((p.price-r.entry)/scale);
 if(c.quote?.kind==='book'&&finite(c.quote.up)&&finite(c.quote.upAsk)&&finite(c.quote.upBid)&&c.quote.upAsk>=c.quote.upBid&&c.quote.upAsk-c.quote.upBid<=.12&&now-c.quote.at>=0&&now-c.quote.at<=5000)models.market=clip(c.quote.up);
 if(finite(c.flow))models.flow=prob(2*c.flow);
 if(finite(c.cross))models.cross=prob(c.cross*p.price/scale);
 if(finite(c.benchmark?.price)&&c.benchmark.price>0&&now-c.benchmark.at>=0&&now-c.benchmark.at<=5000)models.benchmark=prob((c.benchmark.price-r.entry)/scale);
 const a=Object.entries(models).filter(([,v])=>validProb(v));const total=a.reduce((v,[n])=>v+x.weights[n],0);
 const ensemble=total?a.reduce((v,[n,p])=>v+p*x.weights[n],0)/total:b;
 const challenger=clip(.70*b+.30*ensemble),selected=x.promotion.pass?challenger:b;
 const bin=x.bins[Math.min(9,Math.floor(selected*10))];
 const cal=bin.n>=MIN_CAL?clip((bin.up+12*selected)/(bin.n+12)):null;
 const active=cal!==null&&x.calibration.pass,up=active?cal:selected;
 const score=clip((up-.5)/.45,-1,1),direction=score>=.22?1:score<=-.22?-1:0;
 return {point:{at:now,phase:k,base:b,challenger,selected,cal,models},forecast:{...f,score,agreement:Math.round(Math.abs(score)*100),direction,qualityUp:up,qualityCalibrated:active,qualitySamples:bin.n,qualityPromoted:x.promotion.pass}};
}
function capture(s,r,e,now){if(!specOK(r)||!e||!pointOK(e.point)||e.point.at!==now||now<r.verifiedAt||now>=r.target-10000)return false;
 let g=s.pending[r.id];if(g&&(g.entry!==r.entry||g.marketId!==r.marketId||g.verifiedAt!==r.verifiedAt)){delete s.pending[r.id];g=null;}
 if(!g){if(s.history.some(x=>x.id===r.id))return false;g=s.pending[r.id]={id:r.id,market:r.market,h:5,marketId:r.marketId,entry:r.entry,time:r.time,target:r.target,verifiedAt:r.verifiedAt,points:[]};}
 if(g.points.some(x=>x.phase===e.point.phase))return false;g.points.push(e.point);return true;}
function resolve(s,history,now){let changed=false;const byId=new Map();for(const r of history)if(!byId.has(r.id))byId.set(r.id,r);
 for(const [id,g] of Object.entries(s.pending)){
  const r=byId.get(id);
  if(r&&specOK(r)&&r.marketId===g.marketId&&r.entry===g.entry&&r.verifiedAt===g.verifiedAt&&[1,-1].includes(r.actual)&&finite(r.resolvedAt)&&r.resolvedAt>=g.target&&r.resolvedAt<=now){
   if(!s.history.some(x=>x.id===id))s.history.push({...g,y:Number(r.actual===1),resolvedAt:r.resolvedAt});delete s.pending[id];changed=true;
  }else if(now>g.target+MAX_AGE||(r&&r.verifiedAt===g.verifiedAt&&r.actual===null)){delete s.pending[id];changed=true;}
 }
 if(changed)s.history=s.history.slice(-MAX);return changed;}
return {init,restore,build,evaluate,capture,resolve,phase};
});
