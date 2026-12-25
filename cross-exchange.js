/* Independent USD spot comparisons; never replace settlement benchmark. */
(()=>{'use strict';
const data={};const now=()=>Date.now();let busy=false,started=0;
function set(name,p,t){if(Number.isFinite(p)&&p>0&&Number.isFinite(t)&&t<=now()+1000&&now()-t<=10000&&t>=(data[name]?.at||0))data[name]={price:p,at:t};}
function stream(name,url,subscribe,parse){let socket,retry=1000;function connect(){try{socket=new WebSocket(url);}catch{return;}const s=socket;s.onopen=()=>{retry=1000;if(subscribe)s.send(JSON.stringify(subscribe));};s.onmessage=e=>{try{const v=parse(JSON.parse(e.data));if(v)set(name,v[0],v[1]);}catch{}};s.onerror=()=>{try{s.close();}catch{}};s.onclose=()=>{if(socket===s){setTimeout(connect,retry);retry=Math.min(retry*2,30000);}};}connect();}
stream('Kraken','wss://ws.kraken.com/v2',{method:'subscribe',params:{channel:'trade',symbol:['BTC/USD']}},m=>{const t=m.channel==='trade'&&m.data?.at(-1);return t?[Number(t.price),Date.parse(t.timestamp)]:null;});
stream('Binance US','wss://stream.binance.us:9443/ws/btcusd@trade',null,m=>m.e==='trade'?[Number(m.p),Number(m.T)]:null);
async function poll(){if(busy||now()-started<15000)return;busy=true;started=now();try{await Promise.allSettled([['Kraken','https://api.kraken.com/0/public/Trades?pair=XBTUSD&count=1',x=>{const t=Object.entries(x.result||{}).find(([k])=>k!=='last')?.[1]?.at(-1);return t?[Number(t[0]),Number(t[2])*1000]:null;}],['Binance US','https://api.binance.us/api/v3/trades?symbol=BTCUSD&limit=1',x=>x?.[0]?[Number(x[0].price),Number(x[0].time)]:null]].map(async ([n,u,parse])=>{if(now()-(data[n]?.at||0)<5000)return;const r=await fetch(u,{cache:'no-store',signal:AbortSignal.timeout(5000)});if(r.ok){const v=parse(await r.json());if(v)set(n,v[0],v[1]);}}));}finally{busy=false;}}
window.BTCCross={read(price,venue){if(!(price>0))return null;const a=Object.entries(data).filter(([name,x])=>name!==venue&&now()-x.at<=5000&&now()>=x.at);return a.length?{count:a.length,basis:a.reduce((s,[,x])=>s+(x.price-price)/price,0)/a.length}:null;}};
poll();setInterval(poll,15000);
})();
