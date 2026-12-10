const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  const {pg,errors,badResp}=await setup(b,'desktop');
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(6000);
  await pg.locator('.side-nav button[data-nav="scanners"]').click();
  await pg.waitForTimeout(2500);
  console.log('bp-status:', await pg.textContent('#bp-status'));
  console.log('authorized hidden?', await pg.locator('#bp-authorized').isHidden());
  console.log('tabs:', await pg.locator('.bp-pro-tab').count());
  await pg.screenshot({path:'.audit/shots/d-scanners-authorized.png'});
  // Run the pattern scan
  const t0=Date.now();
  await pg.locator('#bp-scan').click();
  try{ await pg.waitForFunction(()=>{const t=document.querySelector('#bp-scan-status')?.textContent||'';return /Complete|failed|error/i.test(t);},null,{timeout:120000}); }catch(e){ console.log('scan wait timeout'); }
  console.log('scan status:', (await pg.textContent('#bp-scan-status')).slice(0,300));
  console.log('matches count', await pg.locator('#bp-matches .bp-match, #bp-matches > *').count());
  await pg.screenshot({path:'.audit/shots/d-scanners-afterscan.png'});
  console.log('ERRORS', JSON.stringify([...new Set(errors)].slice(0,12),null,1));
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
