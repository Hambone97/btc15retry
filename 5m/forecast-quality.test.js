const test=require('node:test'),assert=require('node:assert/strict'),Q=require('./forecast-quality'),M=require('../model'),L=require('../continuous-learning'),Markets=require('../market-targets');
const start=1800000000000;
const r=(i=0)=>({id:'r'+i,market:'Polymarket',h:5,marketId:'m'+i,time:start+i*300000,target:start+(i+1)*300000,entry:50000,verifiedAt:start+i*900000+1000});
const p={price:50100,move:25,returns:[.4,.3,.2,.1,.05],efficiency:.5,rangePosition:.8,volumeKnown:true,vol:.5};
const f={h:5,score:.48,direction:1,agreement:48,factors:{ema:1}};
test('warm-up keeps original live signal; only verified pre-expiry checkpoints, one per phase',()=>{
 const s=Q.init(),round=r(),now=round.time+2000,cache=Q.build(s),e=Q.evaluate(cache,round,f,p,{flow:.8},now);
 assert.equal(e.forecast.qualityCalibrated,false);assert.equal(e.forecast.qualityPromoted,false);assert(Math.abs(e.forecast.score-f.score)<1e-12);
 assert(Q.capture(s,round,e,now));assert(!Q.capture(s,round,e,now));assert.equal(Object.keys(s.pending).length,1);assert.equal(s.history.length,0);
 assert.equal(Q.evaluate(cache,{...round,h:15},f,p,{},now),null);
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
test('five-minute official result and lock count only verified predictions, never a manual or other-window call',()=>{
 const s=Markets.init(),round=Markets.spec('Polymarket',5,start),d={...round,marketId:round.slug,entry:50000,sourceRank:2,source:'Gamma'};
 const obs=(now,seq)=>({now,eventTime:now,receivedAt:now,venue:'Coinbase',price:50100,seq});
 assert(Markets.manualTarget(s,round,50000,start+1000));
 assert(!Markets.updatePrediction(s.rounds[round.id],f,obs(start+2000,1)));
 assert(Markets.ingest(s,d,start+3000));
 const record=s.rounds[round.id],tracker={},state={monitors:{['5|'+start]:record}};
 assert(Markets.updatePrediction(record,f,obs(start+4000,1)));
 M.observeRound(state,5,tracker,f,obs(start+4000,1),{officialMarket:true,directionalEstimate:.709});
 assert.equal(record.lock,null);
 M.observeRound(state,5,tracker,f,obs(start+4100,2),{officialMarket:true,directionalEstimate:.71});
 assert.equal(record.lock,null);
 M.observeRound(state,5,tracker,f,obs(start+5100,3),{officialMarket:true,directionalEstimate:.71});
 assert.equal(record.lock,null);
 assert(M.observeRound(state,5,tracker,f,obs(start+6100,4),{officialMarket:true,directionalEstimate:.71}));
 assert.equal(record.lock.estimatedProbability,.71);
 assert(Markets.ingest(s,{...d,exit:50001,actual:1},round.target+1));
 assert.equal(s.verifiedStats['Polymarket|5'].prediction.correct,1);
 assert.equal(s.verifiedStats['Polymarket|5'].lock.correct,1);
 assert.equal(s.verifiedStats['Polymarket|15'].prediction.correct,0);
 const next=Markets.spec('Polymarket',5,round.target),d2={...next,marketId:next.slug,entry:50000,sourceRank:2};
 Markets.ingest(s,d2,next.time+1000);Markets.updatePrediction(s.rounds[next.id],f,obs(next.time+2000,3));
 Markets.ingest(s,{...d2,exit:49999,actual:-1},next.target+1);
 assert.equal(s.verifiedStats['Polymarket|5'].prediction.incorrect,1);
 assert.equal(s.verifiedStats['Polymarket|5'].lock.incorrect,0);
 assert.deepEqual(Markets.restore(JSON.parse(JSON.stringify(s))).verifiedStats,s.verifiedStats);
});
