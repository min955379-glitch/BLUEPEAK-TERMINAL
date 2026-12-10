const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','tablet','mobile']){
    const R=await setup(b,vp); const pg=R.pg; const errs=[]; pg.on('pageerror',e=>errs.push(String(e).slice(0,100)));
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(5000);
    const ov=await pg.evaluate(()=>{
      const r=s=>{const e=document.querySelector(s);if(!e)return null;const x=e.getBoundingClientRect();return [Math.round(x.width),Math.round(x.height)]};
      return {mo:r('#market-overview'),moCells:document.querySelectorAll('#market-overview-grid .overview-cell').length,
        tools:r('.center .chart-tools'),largeTradesBtn:!!document.querySelector('#open-large-trades'),
        watch:[document.querySelector('.panel.watch').clientWidth,document.querySelector('.panel.watch').scrollWidth],
        sidebar:[document.querySelector('.sidebar').clientWidth,document.querySelector('.sidebar').scrollWidth],
        guide:[document.querySelector('.guide-banner').clientWidth,document.querySelector('.guide-banner').scrollWidth],
        overflowX:document.documentElement.scrollWidth-innerWidth};
    });
    await pg.evaluate(()=>bpSetPage('chart')); await pg.waitForTimeout(2500);
    const cs=await pg.evaluate(()=>({
      ob:(()=>{const e=document.querySelector('.cs-side .orderbook');return [Math.round(e.getBoundingClientRect().height),e.scrollHeight]})(),
      stats:(()=>{const e=document.querySelector('.cs-side .stats');return [Math.round(e.getBoundingClientRect().height),e.scrollHeight]})(),
      trades:(()=>{const e=document.querySelector('.large-trades-panel');return [Math.round(e.getBoundingClientRect().height),e.scrollHeight]})(),
      cardOverflow:[...document.querySelectorAll('.large-trade-card-value')].filter(e=>e.scrollWidth-e.clientWidth>1).length,
      overflowX:document.documentElement.scrollWidth-innerWidth}));
    console.log(vp,'overview',JSON.stringify(ov),'\n      chart',JSON.stringify(cs),'errors',errs.length);
    await pg.screenshot({path:`.audit/shots/p2-final-${vp}.png`,fullPage:true});
    await R.ctx.close();
  }
  await b.close();
})();
