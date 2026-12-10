const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','tablet','mobile','mobilesm']){
    const R=await setup(b,vp); const pg=R.pg;
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(5500);
    await pg.evaluate(()=>bpSetPage('chart')); await pg.waitForTimeout(2500);
    console.log(vp, JSON.stringify(await pg.evaluate(()=>{
      const s=document.querySelector('#large-trades-strip');
      const cards=[...document.querySelectorAll('.large-trade-card')];
      return {stripH:[Math.round(s.getBoundingClientRect().height),s.clientHeight,s.scrollHeight],
        widths:cards.slice(0,4).map(c=>Math.round(c.getBoundingClientRect().width)),
        anyOverlap:cards.some(c=>{const v=c.querySelector('.large-trade-card-value').getBoundingClientRect(),a=c.querySelector('.large-trade-card-age').getBoundingClientRect();return v.right>a.left+0.5}),
        overflowX:document.documentElement.scrollWidth-innerWidth};
    })));
    await pg.evaluate(()=>{document.querySelector('#large-trades-strip').scrollIntoView({block:'center'})});
    await pg.waitForTimeout(600);
    await pg.screenshot({path:`.audit/shots/p2-trades-fix-${vp}.png`});
    await R.ctx.close();
  }
  await b.close();
})();
