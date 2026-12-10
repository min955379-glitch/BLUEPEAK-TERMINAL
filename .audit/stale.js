const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','tablet','mobile']){
    const R=await setup(b,vp); const pg=R.pg;
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(6500);
    const J=(f,...a)=>pg.evaluate(f,...a);
    await J(()=>document.querySelector('#guide-dismiss')?.click()); await pg.waitForTimeout(400);
    const r=await J(()=>{
      const rows=[...document.querySelectorAll('#coin-list > *')].map(e=>e.innerText.split('\n'));
      return {first5:rows.slice(0,4), count:rows.length, favicon:document.querySelector('#coin-count')?.textContent};
    });
    console.log('\n##',vp, JSON.stringify(r.first5));
    const H=(await pg.locator('.panel.watch').boundingBox());
    console.log(' watch panel', JSON.stringify(H), 'viewport', JSON.stringify(pg.viewportSize()));
    await pg.screenshot({path:`.audit/shots/${vp}-watchlist.png`, clip: H?{x:Math.max(0,H.x),y:Math.max(0,H.y),width:Math.min(H.width,1400),height:Math.min(H.height,1400)}:undefined}).catch(e=>console.log(' shot err',e.message.slice(0,60)));
    await R.ctx.close();
  }
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
