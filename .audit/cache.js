const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  // persistent context to keep storage
  const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(7000);
  const J=(f,...a)=>pg.evaluate(f,...a);
  console.log('session keys:', await J(()=>Object.keys(sessionStorage).length), 'local keys:', await J(()=>Object.keys(localStorage).length));
  console.log('kline cache bytes(session):', await J(()=>{let n=0;for(const k in sessionStorage){if(k.startsWith('bp_klines'))n+=sessionStorage[k].length;}return n;}));
  console.log('sample size one kline entry:', await J(()=>{const k=Object.keys(sessionStorage).find(k=>k.startsWith('bp_klines'));return k?{k,len:sessionStorage[k].length,head:sessionStorage[k].slice(0,120)}:null;}));
  console.log('ticker cache:', await J(()=>{const v=sessionStorage.getItem('bp_ticker_24h_cache_v1')||localStorage.getItem('bp_ticker_24h_cache_v1');return v?{len:v.length,head:v.slice(0,100)}:'none';}));
  // reload and check first paint source
  const t0=Date.now();
  await pg.reload({waitUntil:'load'});
  await pg.waitForTimeout(1200);
  console.log('after reload 1.2s stamp:', await J(()=>document.querySelector('#market-overview-stamp')?.textContent));
  console.log('regime:', await J(()=>document.querySelector('#market-regime')?.textContent));
  console.log('mood time:', await J(()=>document.querySelector('#mb-time')?.textContent));
  const klineCount=await J(()=>document.querySelectorAll('#coin-list .skeleton-row').length);
  console.log('skeleton rows right after reload:', klineCount);
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
