const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','tablet','mobile']){
    const R=await setup(b,vp); const pg=R.pg;
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(4500);
    console.log(vp, JSON.stringify(await pg.evaluate(()=>{
      const tb=document.querySelector('.topbar'),br=tb.querySelector('.brand-mini .brandname'),tk=document.querySelector('#ticker');
      const r=e=>{const x=e.getBoundingClientRect();return [Math.round(x.width),Math.round(x.height)]};
      return {brand:[br.scrollWidth,br.clientWidth,br.textContent.trim()],ticker:r(tk),topbar:r(tb),
        overflowX:document.documentElement.scrollWidth>innerWidth?document.documentElement.scrollWidth-innerWidth:0,
        clip:[...document.querySelectorAll('.topbar *')].filter(e=>e.scrollWidth-e.clientWidth>2&&getComputedStyle(e).overflow!=='visible'&&e.clientWidth>0).map(e=>e.className||e.id).slice(0,5)};
    })));
    await pg.screenshot({path:`.audit/shots/p2-topbar-${vp}.png`,clip:{x:0,y:0,width:await pg.evaluate(()=>innerWidth),height:110}});
    await R.ctx.close();
  }
  await b.close();
})();
