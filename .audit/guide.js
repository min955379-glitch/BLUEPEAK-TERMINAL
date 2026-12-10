const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','tablet','mobile']){
    const R=await setup(b,vp); const pg=R.pg;
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(4000);
    console.log(vp, JSON.stringify(await pg.evaluate(()=>{
      const g=document.querySelector('#guide-banner'); const r=g.getBoundingClientRect(); const t=g.querySelector('.guide-text');
      return {bannerW:Math.round(r.width), right:Math.round(r.right), vw:innerWidth, overflowX:r.right>innerWidth,
        textW:Math.round(t.getBoundingClientRect().width), clipped:t.scrollWidth>t.clientWidth+1, sw:t.scrollWidth, cw:t.clientWidth,
        whiteSpace:getComputedStyle(t).whiteSpace, overflow:getComputedStyle(g).overflow};
    })));
    await R.ctx.close();
  }
  await b.close();
})();
