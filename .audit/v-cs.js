const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','tablet','mobile']){
    const R=await setup(b,vp); const pg=R.pg;
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(4000);
    await pg.evaluate(()=>bpSetPage('chart')); await pg.waitForTimeout(2500);
    console.log(vp, JSON.stringify(await pg.evaluate(()=>{
      const r=s=>{const e=document.querySelector(s);if(!e)return null;const x=e.getBoundingClientRect();return [Math.round(x.x),Math.round(x.y),Math.round(x.width),Math.round(x.height)]};
      return {grid:r('.cs-grid'),chart:r('.cs-chart'),watch:r('.cs-watch'),ob:r('.cs-side .orderbook'),stats:r('.cs-side .stats'),trades:r('.cs-trades'),
        obScroll:[document.querySelector('.cs-side .orderbook').scrollHeight,document.querySelector('.cs-side .orderbook').clientHeight],
        overflowX:document.documentElement.scrollWidth>innerWidth?document.documentElement.scrollWidth-innerWidth:0};
    })));
    await pg.screenshot({path:`.audit/shots/p2-cs-${vp}.png`,fullPage:true});
    await R.ctx.close();
  }
  await b.close();
})();
