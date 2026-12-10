const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','tablet','mobile']){
    const R=await setup(b,vp); const pg=R.pg;
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(6000);
    const J=(f,...a)=>pg.evaluate(f,...a);
    const nav = vp==='mobile' ? '.mobile-top-nav' : '.side-nav';
    const go=async v=>{ await J(({n,v})=>{const b=document.querySelector(n+' button[data-nav="'+v+'"]'); b&&b.click();},{n:nav,v}); await pg.waitForTimeout(2200); };
    await go('overview');
    const ov=await J(()=>({
      page:document.querySelector('#app').dataset.page,
      mood:(document.querySelector('#mb-plain')||{}).textContent,
      gainer:(document.querySelector('#card-top-gainer-name')||{}).textContent,
      sticky:getComputedStyle(document.querySelector('.subbar')).position,
      topbar:getComputedStyle(document.querySelector('.topbar')).position,
      hasMoreGainers: !!document.querySelector('#top-loser-card'),
      cards:[...document.querySelectorAll('.summary-cards > *')].map(e=>e.id||e.className),
      headerSearchKbd: !!document.querySelector('.search-shortcut'),
      guideVisible: !document.querySelector('#guide-banner').hidden,
    }));
    console.log('\n##',vp,'overview',JSON.stringify(ov,null,1));
    await go('paper');
    console.log(vp,'paper grid:', JSON.stringify(await J(()=>{
      const c=document.querySelector('.paper-page-content'); if(!c) return null;
      const cs=getComputedStyle(c); const cards=[...c.children].map(e=>{const r=e.getBoundingClientRect();return {cls:e.className,w:Math.round(r.width),h:Math.round(r.height),top:Math.round(r.top)}});
      return {display:cs.display, cols:cs.gridTemplateColumns, cards};
    })));
    await pg.screenshot({path:`.audit/shots/${vp}-paper.png`});
    await R.ctx.close();
  }
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
