const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(6000);
  console.log(JSON.stringify(await pg.evaluate(()=>{
    const info=s=>{const e=document.querySelector(s); if(!e)return 'missing'; const c=getComputedStyle(e); const r=e.getBoundingClientRect(); return {display:c.display,h:Math.round(r.height),w:Math.round(r.width),text:(e.textContent||'').replace(/\s+/g,' ').slice(0,90)};};
    return {
      marketOverview: info('#market-overview'),
      marketOverviewGrid: info('#market-overview-grid'),
      ovChartSlot: info('#ov-chart-slot'),
      ovWatchSlot: info('#ov-watch-slot'),
      csGrid: info('.cs-grid'),
      orderbook: info('.orderbook'),
      stats: info('.stats'),
      largeTrades: info('.large-trades-panel'),
      proOnlyCount: document.querySelectorAll('.pro-only').length,
      proOnlyHidden: [...document.querySelectorAll('.pro-only')].filter(e=>!e.getClientRects().length).length,
    };
  }),null,1));
  await b.close();
})();
