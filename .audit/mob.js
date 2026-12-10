const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'mobile'); const pg=R.pg;
  const errs=[]; pg.on('pageerror',e=>errs.push(e.message));
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(6000);
  const J=(f,...a)=>pg.evaluate(f,...a);
  console.log('=== mobile chrome elements ===');
  console.log(JSON.stringify(await J(()=>{
    const g=s=>{const e=document.querySelector(s); if(!e) return 'missing'; const c=getComputedStyle(e); return {display:c.display, vis:c.visibility, w:Math.round(e.getBoundingClientRect().width), h:Math.round(e.getBoundingClientRect().height), text:(e.textContent||'').trim().slice(0,40)};};
    return {
      burger:g('#menu-button'), mobileNav:g('.mobile-top-nav'), themeBtn:g('#theme'), logout:g('#customer-logout'),
      clock:g('#clock'), updated:g('#last-updated'), conn:g('#connection'), ticker:g('#ticker'),
      guide:g('#guide-banner'), subbar:g('.subbar')
    };
  }),null,1));
  console.log('drawer hidden?', await J(()=>document.querySelector('#mobile-drawer').hidden));
  console.log('=== theme toggle on mobile ===');
  console.log(' theme before:', await J(()=>document.documentElement.dataset.theme));
  await J(()=>document.querySelector('#menu-button').click()); await pg.waitForTimeout(600);
  console.log(' drawer opened?', await J(()=>!document.querySelector('#mobile-drawer').hidden));
  await pg.screenshot({path:'.audit/shots/m-drawer.png'});
  const t=await J(()=>{const b=document.querySelector('#mobile-drawer .bp-theme-toggle'); if(!b) return 'missing'; b.click(); return 'clicked';});
  await pg.waitForTimeout(800);
  console.log(' drawer theme btn:', t, '-> theme', await J(()=>document.documentElement.dataset.theme));
  await pg.screenshot({path:'.audit/shots/m-theme.png'});
  console.log('=== drawer nav: backtester ===');
  await J(()=>{const b=[...document.querySelectorAll('#mobile-drawer button')].find(x=>x.textContent.trim()==='Backtester'); b&&b.click();});
  await pg.waitForTimeout(1500);
  console.log(' page:', await J(()=>document.querySelector('#app').dataset.page), 'drawer closed?', await J(()=>document.querySelector('#mobile-drawer').hidden));
  await pg.screenshot({path:'.audit/shots/m-drawer-nav.png'});
  console.log('=== desktop-only nav items on mobile ===');
  console.log(' mobile-top-nav buttons:', JSON.stringify(await J(()=>[...document.querySelectorAll('.mobile-top-nav button')].map(b=>b.textContent.trim()))));
  console.log('=== filters + search usable? ===');
  await J(()=>document.querySelector('.mobile-top-nav button[data-nav="overview"]').click()); await pg.waitForTimeout(2500);
  console.log(' filter pill sizes:', JSON.stringify(await J(()=>[...document.querySelectorAll('.filter-pills button')].map(b=>({t:b.textContent.trim(),h:Math.round(b.getBoundingClientRect().height),w:Math.round(b.getBoundingClientRect().width)})))));
  console.log('=== chart interactions (touch) ===');
  await J(()=>document.querySelector('.mobile-top-nav button[data-nav="chart"]').click()); await pg.waitForTimeout(2500);
  const box=await pg.locator('#chart').boundingBox();
  console.log(' chart box', JSON.stringify(box));
  if(box){
    await pg.mouse.move(box.x+box.width*0.5, box.y+box.height*0.5);
    await pg.waitForTimeout(400);
    console.log(' tooltip after tap:', await J(()=>{const t=document.querySelector('#chart-tooltip'); return t.hidden?'hidden':t.textContent.replace(/\s+/g,' ').slice(0,80);}));
  }
  console.log('=== dialogs on mobile (fit?) ===');
  for(const [btn,dlg] of [['#open-alerts','#alerts-dialog'],['#open-monitor','#monitor-dialog']]){
    await J(b=>document.querySelector(b).click(),btn); await pg.waitForTimeout(900);
    const dim=await J(d=>{const e=document.querySelector(d); if(!e||!e.open) return null; const r=e.getBoundingClientRect(); return {w:Math.round(r.width),h:Math.round(r.height),vw:innerWidth,vh:innerHeight,sw:e.scrollWidth};},dlg);
    console.log(' ',dlg,JSON.stringify(dim));
    await pg.screenshot({path:'.audit/shots/m'+dlg.replace('#','-')+'.png'});
    await J(d=>document.querySelector(d).close(),dlg); await pg.waitForTimeout(300);
  }
  console.log('=== orientation: landscape 844x390 ===');
  await pg.setViewportSize({width:844,height:390}); await pg.waitForTimeout(1500);
  await pg.screenshot({path:'.audit/shots/m-landscape.png'});
  console.log(' scrollWidth', await J(()=>[document.documentElement.scrollWidth, innerWidth]));
  console.log('ERR', JSON.stringify([...new Set(errs)].slice(0,8)));
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
