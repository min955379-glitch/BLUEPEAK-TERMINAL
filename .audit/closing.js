const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  // A) dialog close button
  const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(5000);
  const J=(f,...a)=>pg.evaluate(f,...a);
  console.log('=== A) shared dialog close buttons ===');
  for(const [open,closer,dlg] of [['#open-monitor','[data-close="monitor-dialog"]','#monitor-dialog'],['#open-alerts','[data-close="alerts-dialog"]','#alerts-dialog'],['#shortcuts-button','[data-close="shortcuts-dialog"]','#shortcuts-dialog']]){
    await J(o=>document.querySelector(o).click(),open); await pg.waitForTimeout(500);
    const openBefore=await J(d=>document.querySelector(d)?.open,dlg);
    const n=await pg.locator(closer).count();
    const box=await pg.locator(closer).first().boundingBox().catch(()=>null);
    if(box) await pg.mouse.click(box.x+box.width/2, box.y+box.height/2);
    await pg.waitForTimeout(600);
    const openAfter=await J(d=>document.querySelector(d)?.open,dlg);
    console.log(` ${open} -> ${dlg}: closeBtn count=${n} box=${box?JSON.stringify({w:Math.round(box.width),h:Math.round(box.height)}):'null'} openBefore=${openBefore} openAfter=${openAfter}`);
    if(openAfter) await J(d=>document.querySelector(d).close(),dlg);
  }
  console.log('=== B) settings gear ===');
  await J(()=>document.querySelector('#settings-button').click()); await pg.waitForTimeout(800);
  console.log(' page after gear:', await J(()=>document.querySelector('#app').dataset.page), '| open dialogs:', await J(()=>[...document.querySelectorAll('dialog')].filter(d=>d.open).map(d=>d.id)));
  await pg.screenshot({path:'.audit/shots/d7-gear.png'});

  console.log('=== C) coin-details modal ===');
  await J(()=>document.querySelector('.side-nav button[data-nav="overview"]').click()); await pg.waitForTimeout(2500);
  await J(()=>document.querySelector('[data-coin-info]').click()); await pg.waitForTimeout(6000);
  console.log(' body:', (await pg.textContent('#coin-details-body')).replace(/\s+/g,' ').slice(0,300));
  await J(()=>document.querySelector('#coin-details-dialog').close());

  console.log('=== D) alerts: add a valid alert ===');
  await J(()=>document.querySelector('#open-alerts').click()); await pg.waitForTimeout(600);
  console.log(' notification-status:', await pg.textContent('#notification-status'));
  console.log(' alert-asset options:', await pg.locator('#alert-asset option').count());
  await J(()=>{const v=document.querySelector('#alert-value'); v.value='100'; v.dispatchEvent(new Event('input',{bubbles:true}));});
  await J(()=>document.querySelector('#add-alert').click()); await pg.waitForTimeout(700);
  console.log(' alert list:', (await pg.textContent('#alert-list')).replace(/\s+/g,' ').slice(0,200));
  console.log(' count badge:', await pg.textContent('#alert-count'));
  await J(()=>document.querySelector('#alerts-dialog').close());

  console.log('=== E) monitor: run a scan ===');
  await J(()=>document.querySelector('#open-monitor').click()); await pg.waitForTimeout(500);
  await J(()=>document.querySelector('#bot-run-now').click());
  await pg.waitForTimeout(12000);
  console.log(' status:', await pg.textContent('#bot-status'));
  console.log(' summaries len:', (await pg.textContent('#bot-summaries')).length, '| sample:', (await pg.textContent('#bot-summaries')).replace(/\s+/g,' ').slice(0,160));
  console.log(' last scan:', await pg.textContent('#bot-last-scan'));
  await pg.screenshot({path:'.audit/shots/d7-monitor.png'});
  await J(()=>document.querySelector('#monitor-dialog').close());

  console.log('=== F) paper trade deep checks ===');
  await J(()=>document.querySelector('.side-nav button[data-nav="paper"]').click()); await pg.waitForTimeout(1200);
  await J(()=>{const s=document.querySelector('#paper-asset'); s.value='BTCUSDT'; s.dispatchEvent(new Event('change',{bubbles:true}));});
  await J(()=>{const q=document.querySelector('#paper-qty'); q.value='0.5'; q.dispatchEvent(new Event('input',{bubbles:true}));});
  await J(()=>document.querySelector('#paper-buy').click()); await pg.waitForTimeout(800);
  await J(()=>document.querySelector('#paper-buy').click()); await pg.waitForTimeout(800);
  console.log(' positions:', (await pg.textContent('#paper-positions')).replace(/\s+/g,' ').slice(0,260));
  console.log(' log:', (await pg.textContent('#paper-log')).replace(/\s+/g,' ').slice(0,300));
  console.log(' realized:', await pg.textContent('#paper-realized'), 'net:', await pg.textContent('#paper-net'));
  await J(()=>{const q=document.querySelector('#paper-qty'); q.value='0'; q.dispatchEvent(new Event('input',{bubbles:true}));});
  await J(()=>document.querySelector('#paper-sell').click()); await pg.waitForTimeout(800);
  console.log(' after qty=0 sell, log:', (await pg.textContent('#paper-log')).replace(/\s+/g,' ').slice(0,200));
  await J(()=>{const q=document.querySelector('#paper-qty'); q.value='0.5'; q.dispatchEvent(new Event('input',{bubbles:true}));});
  await J(()=>document.querySelector('#paper-sell').click()); await pg.waitForTimeout(800);
  console.log(' after sell 0.5 positions:', (await pg.textContent('#paper-positions')).replace(/\s+/g,' ').slice(0,200));
  console.log(' realized:', await pg.textContent('#paper-realized'));
  await pg.screenshot({path:'.audit/shots/d7-paper.png'});
  console.log('=== G) reset simulation ===');
  await J(()=>document.querySelector('#clear-paper').click()); await pg.waitForTimeout(700);
  console.log(' confirm dialog open:', await J(()=>document.querySelector('#reset-paper-dialog').open));
  await J(()=>document.querySelector('#confirm-clear-paper').click()); await pg.waitForTimeout(700);
  console.log(' after reset, positions:', (await pg.textContent('#paper-positions')).replace(/\s+/g,' ').slice(0,120), '| log:', (await pg.textContent('#paper-log')).replace(/\s+/g,' ').slice(0,120));
  console.log('=== H) sign out button (app) ===');
  const so=await J(()=>{const e=document.querySelector('#customer-logout'); if(!e) return 'missing'; e.click(); return 'clicked';});
  await pg.waitForTimeout(1500);
  console.log(' signout:', so, '| url now:', pg.url());
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
