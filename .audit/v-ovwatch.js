const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','tablet','mobile','mobilesm']){
    const R=await setup(b,vp); const pg=R.pg;
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(4500);
    console.log(vp, JSON.stringify(await pg.evaluate(()=>{
      const w=document.querySelector('.panel.watch');
      const bad=[...document.querySelectorAll('.coinrow, .table-head')].filter(e=>e.scrollWidth-e.clientWidth>2).length;
      const badges=[...document.querySelectorAll('.badge-up,.badge-flat')].map(e=>[e.textContent.trim(),e.scrollWidth-e.clientWidth]);
      const cardDoc=document.documentElement.scrollWidth;
      return {watch:[w.clientWidth,w.scrollWidth],clippedRows:bad,badges,
        rowOverflow:[...document.querySelectorAll('.coinrow')].slice(0,2).map(r=>[r.clientWidth,r.scrollWidth]),
        headOverflow:(()=>{const h=document.querySelector('.table-head');return [h.clientWidth,h.scrollWidth]})(),
        doc:cardDoc};
    })));
    await R.ctx.close();
  }
  await b.close();
})();
