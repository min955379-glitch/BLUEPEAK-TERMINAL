const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(6000);
  const J=(f,...a)=>pg.evaluate(f,...a);
  await J(()=>document.querySelector('.side-nav button[data-nav="chart"]').click()); await pg.waitForTimeout(3000);
  console.log(JSON.stringify(await J(()=>{
    const g=s=>{const e=document.querySelector(s); if(!e)return null; const c=getComputedStyle(e); const r=e.getBoundingClientRect(); return {h:Math.round(r.height),w:Math.round(r.width),y:Math.round(r.y),display:c.display,flex:c.flex,minH:c.minHeight,cls:e.className};};
    return {
      csGrid:g('.cs-grid'), csChart:g('.cs-chart'), csSide:g('.cs-side'), csWatch:g('.cs-watch'),
      chartPanel:g('#cs-chart-slot .panel.center'), chartArea:g('#cs-chart-slot .chartarea'), canvas:g('#chart'),
      orderbook:g('.orderbook'), bookRows:g('#asks'), stats:g('.stats'), csTrades:g('.cs-trades'),
      largeTradesPanel:g('.large-trades-panel'), strip:g('#large-trades-strip'),
      csTradesHTML: document.querySelector('.cs-trades')?.innerHTML.slice(0,120),
      cssLargeTradeCard: (()=>{const e=document.querySelector('.large-trade-card'); if(!e)return null; const c=getComputedStyle(e); return {display:c.display,h:Math.round(e.getBoundingClientRect().height),flex:c.flex};})(),
    };
  }),null,1));
  await b.close();
})();
