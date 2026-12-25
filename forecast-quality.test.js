const test=require('node:test'),assert=require('node:assert/strict'),Q=require('./forecast-quality'),M=require('./model'),L=require('./continuous-learning'),Markets=require('./market-targets');
const start=1800000000000;
const r=(i=0)=>({id:'r'+i,market:'Polymarket',h:15,marketId:'m'+i,time:start+i*900000,target:start+(i+1)*900000,entry:50000,verifiedAt:start+i*900000+1000});
const p={price:50100,move:25,returns:[.4,.3,.2,.1,.05],efficiency:.5,rangePosition:.8,volumeKnown:true,vol:.5};
const f={score:.48,direction:1,agreement:48,factors:{ema:1}};
test('warm-up keeps original live signal; only verified pre-expiry checkpoints, one per phase',()=>{
 const s=Q.init(),round=r(),now=round.time+2000,cache=Q.build(s),e=Q.evaluate(cache,round,f,p,{flow:.8},now);
 assert.equal(e.forecast.qualityCalibrated,false);assert.equal(e.forecast.qualityPromoted,false);assert(Math.abs(e.forecast.score-f.score)<1e-12);
 assert(Q.capture(s,round,e,now));assert(!Q.capture(s,round,e,now));assert.equal(Object.keys(s.pending).length,1);assert.equal(s.history.length,0);
 assert.equal(Q.evaluate(cache,{...round,h:5},f,p,{},now),null);
 assert.equal(Q.evaluate(cache,{...round,manual:true},f,p,{},now),null);
 assert.equal(Q.evaluate(cache,round,f,p,{},round.target-1000),null);
 assert(!Q.resolve(s,[{...round,actual:1,resolvedAt:round.target-1}],round.target+1));
 assert(Q.resolve(s,[{...round,actual:1,resolvedAt:round.target+1}],round.target+2));assert.equal(s.history.length,1);
 assert(!Q.resolve(s,[{...round,actual:1,resolvedAt:round.target+1}],round.target+2));
 assert.equal(Q.restore(JSON.parse(JSON.stringify(s))).history.length,1);
});
test('settlement revision not scored against mismatched entry',()=>{
 const s=Q.init(),round=r(),now=round.time+2000;Q.capture(s,round,Q.evaluate(Q.build(s),round,f,p,{},now),now);
 assert(!Q.resolve(s,[{...round,entry:50100,actual:1,resolvedAt:round.target+1}],round.target+2));assert.equal(s.history.length,0);
 assert(Q.resolve(s,[],round.target+4*3600000+1));assert.equal(s.history.length,0);
});
test('out of sample gate needs distinct rounds with both outcomes and improvement; rejects worse calibration',()=>{
 const s=Q.init();for(let i=0;i<100;i++){const round=r(i),y=i%2;const base=y?.45:.55,challenger=y?.8:.2;s.history.push({...round,y,resolvedAt:round.target+10,points:[{phase:0,at:round.time+2000,base,challenger,selected:.65,cal:.5,models:{momentum:challenger}}]});}
 const c=Q.build(s);assert(c.phases[0].promotion.pass);assert(c.phases[0].calibration.pass);assert(!c.phases[1].promotion.pass);
 const short=Q.build({...s,history:s.history.slice(0,79)});assert(!short.phases[0].promotion.pass);
 for(const item of s.history)item.points[0].cal=item.y?.05:.95;assert(!Q.build(s).phases[0].calibration.pass);
});
test('no stale or future quote or benchmark features; depth validated',()=>{
 const round=r(),now=round.time+2000,cache=Q.build(Q.init());
 const stale=Q.evaluate(cache,round,f,p,{quote:{kind:'book',up:.7,upBid:.69,upAsk:.71,at:now-6000},benchmark:{price:50100,at:now+1}},now);
 assert(!('market' in stale.point.models));assert(!('benchmark' in stale.point.models));
 const fresh=Q.evaluate(cache,round,f,p,{quote:{kind:'book',up:.7,upBid:.69,upAsk:.71,at:now},benchmark:{price:50100,at:now}},now);
 assert('market' in fresh.point.models);assert('benchmark' in fresh.point.models);
 const parsed=Markets.parseBook({asset_id:'1',timestamp:now,bids:[{price:'.48',size:'100'}],asks:[{price:'.50',size:'30'}]},'1',now);assert.equal(parsed.bidDepth,100);assert.equal(parsed.askDepth,30);assert.equal(parsed.depthAt,now);
});
test('worker split preserves model outputs and incremental EMA exact reference',()=>{
 const cs=Array.from({length:60},(_,i)=>({time:start+i*60000,close:50000+Math.sin(i)*33+i,open:50000,high:50200,low:49800,volume:2+i}));
 const ema=(v,n)=>{const k=2/(n+1),a=[v[0]];for(let i=1;i<v.length;i++)a.push(v[i]*k+a[i-1]*(1-k));return a;};
 for(let j=0;j<50;j++){const price=50020+j*.2,v=cs.map(c=>c.close);v[59]=price;const a=ema(v,12),b=ema(v,26),line=a.map((x,i)=>x-b[i]);const state=M.init(),pair=M.featuresPair(cs,price);
 assert.equal(pair[15].e9,ema(v,9).at(-1));assert.equal(pair[15].e21,ema(v,21).at(-1));assert.equal(pair[15].hist,line.at(-1)-ema(line,9).at(-1));
 assert.deepEqual(M.scorePair(state,pair),M.predictPair(state,cs,price));assert(L.prepare(cs,price));
 }cs[58].close+=30;assert.equal(M.featuresPair(cs,50100)[15].e9,ema([...cs.slice(0,59).map(c=>c.close),50100],9).at(-1));
});
