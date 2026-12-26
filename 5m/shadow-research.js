/* Independent shadow forecasts. No live signal changes until validated. */
(function(){
'use strict';
const key='btc5m:btc_shadow_v2', names=['baseline','momentum','reversal','target','market','ensemble'], clip=p=>Math.max(.02,Math.min(.98,p)), prob=x=>clip(.5+.45*Math.tanh(x));
let db={pending:{},history:[]};try{const d=JSON.parse(localStorage.getItem(key));if(d&&d.pending&&Array.isArray(d.history))db=d;}catch{}
let worker=null;try{worker=new Worker('../research-worker.js?v=1');}catch{}
let report={};if(worker)worker.onmessage=e=>{report=e.data;};
function save(){try{localStorage.setItem(key,JSON.stringify(db));}catch{}}
function capture(r,f,p,q,now){
if(!r||r.manual||!r.verifiedAt||!p||!Number.isFinite(f?.score)||now>=r.target-10000||now<(r.time+r.target)/2||db.pending[r.id]||db.history.some(x=>x.id===r.id))return;
const baseline=clip(.5+.45*f.score), momentum=prob((p.returns[0]+p.returns[1]+p.returns[2])/3), reversal=prob(-p.rangePosition*(1-Math.abs(p.efficiency))), target=prob((p.price-r.entry)/(p.move*Math.sqrt(Math.max(1,(r.target-now)/60000)))), market=q?.kind==='book'&&Number.isFinite(q.up)&&Number.isFinite(q.upAsk)&&Number.isFinite(q.upBid)&&q.upAsk-q.upBid<=.15?clip(q.up):null;
if(window.BTCFilter&&!BTCFilter.valid(r,p,now))return;
const flow=window.BTCFlow?.read(q),cross=window.BTCCross?.read(p.price);
const values=[baseline,momentum,reversal,target,market].filter(Number.isFinite);
db.pending[r.id]={id:r.id,h:r.h,entry:r.entry,marketId:r.marketId,at:now,target:r.target,flow,cross,regime:(Math.abs(p.efficiency)>.55?'trend':'range')+(p.volShift>.25?'-volatile':'-normal'),p:{baseline,momentum,reversal,target,market,ensemble:values.reduce((a,b)=>a+b,0)/values.length}};save();
}
function resolve(history,now){
let changed=false;
for(const [id,x] of Object.entries(db.pending)){
const r=history.find(r=>r.id===id&&r.entry===x.entry&&r.marketId===x.marketId&&!r.manual&&[1,-1].includes(r.actual));
if(r){db.history.push({...x,y:r.actual===1?1:0});delete db.pending[id];changed=true;}
else if(now>x.target+14400000){delete db.pending[id];changed=true;}
}
if(changed){db.history=db.history.slice(-2000);save();refresh();}
}
function refresh(){if(worker)worker.postMessage(db.history);}
function render(){const el=document.getElementById('shadowResearch');if(!el)return;el.textContent=[5,15].map(h=>{const r=report[h];return h+'m: '+(r?r.n+' verified rounds · '+r.summary:'collecting verified rounds');}).join(' | ');}
refresh();window.BTCShadow={capture,resolve,render,reset(){db={pending:{},history:[]};save();refresh();},export:()=>({...db,diagnostics:[5,15].map(h=>({h,candidate:window.BTCPromotion?.candidate(db.history,h),mistakes:window.BTCMistakes?.report(db.history,h),calibration:window.BTCCalibration?.estimate(db.history,.7,h)}))})};
})();