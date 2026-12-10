const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch();
  const R=await setup(b,'desktop'); const pg=R.pg;
  const errs=[]; pg.on('pageerror',e=>errs.push(e.message));
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(5000);
  const J=(fn,...a)=>pg.evaluate(fn,...a);

  console.log('=== CLOCK vs real time ===');
  await J(()=>document.querySelector('.side-nav button[data-nav="chart"]').click());
  await pg.waitForTimeout(1500);
  for(let i=0;i<3;i++){
    const r=await J(()=>({clock:document.querySelector('#clock').textContent, now:new Date().toISOString().slice(11,19), conn:document.querySelector('#connection').textContent}));
    console.log(' ', JSON.stringify(r));
    await pg.waitForTimeout(2500);
  }

  console.log('=== FULLSCREEN button ===');
  await J(()=>document.querySelector('#fullscreen-chart').click());
  await pg.waitForTimeout(800);
  console.log(' elements with class containing fullscreen:', JSON.stringify(await J(()=>[...document.querySelectorAll('[class*=fullscreen]')].map(e=>e.tagName+'.'+e.className))));
  console.log(' fullscreenElement:', await J(()=>document.fullscreenElement?document.fullscreenElement.className:null));
  console.log(' body overflow:', await J(()=>getComputedStyle(document.body).overflow));
  await pg.screenshot({path:'.audit/shots/d3-fullscreen.png'});
  // try clicking a nav item
  const navOk=await J(()=>{const el=document.querySelector('.side-nav button[data-nav="paper"]');const r=el.getBoundingClientRect();const top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {hit:top?top.tagName+'.'+(top.className||''):null};});
  console.log(' elementFromPoint over nav after fullscreen:', JSON.stringify(navOk));
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(600);
  console.log(' after ESC, fullscreen elements:', JSON.stringify(await J(()=>[...document.querySelectorAll('[class*=fullscreen]')].map(e=>e.tagName+'.'+e.className))));

  console.log('=== EXPORT PNG ===');
  const dl=pg.waitForEvent('download',{timeout:5000}).catch(()=>null);
  await J(()=>document.querySelector('#export-chart').click());
  const d=await dl; console.log(' download:', d?await d.suggestedFilename():'NONE');
  console.log(' toast:', await J(()=>document.querySelector('#alert-toast')?.hidden===false?document.querySelector('#alert-toast-message').textContent:'(no toast)'));

  console.log('=== SETTINGS (gear) BUTTON ===');
  await J(()=>document.querySelector('#settings-button').click()); await pg.waitForTimeout(500);
  console.log(' any dialog open:', await J(()=>[...document.querySelectorAll('dialog')].filter(d=>d.open).map(d=>d.id)));
  console.log(' tool-status:', await J(()=>document.querySelector('#tool-status').textContent));

  console.log('=== SIMPLE SETTINGS DIALOG? ===');
  console.log(' dialogs in DOM:', JSON.stringify(await J(()=>[...document.querySelectorAll('dialog')].map(d=>d.id))));

  console.log('=== COMPARE select effect ===');
  await J(()=>document.querySelector('.side-nav button[data-nav="chart"]').click()); await pg.waitForTimeout(1500);
  const opt=await J(()=>{const s=document.querySelector('#compare-select');return [...s.options].slice(0,4).map(o=>o.value);});
  console.log(' options sample:', JSON.stringify(opt));
  await J(()=>{const s=document.querySelector('#compare-select');s.value='ETHUSDT';s.dispatchEvent(new Event('change',{bubbles:true}))});
  await pg.waitForTimeout(2500);
  console.log(' legend now:', (await pg.textContent('#overlay-legend')));
  console.log(' state.compareSymbol:', await J(()=>window.BluePeakTerminal? 'api':'no-api'));

  console.log('=== COIN ROW Δ column ===');
  await J(()=>document.querySelector('.side-nav button[data-nav="overview"]').click()); await pg.waitForTimeout(3000);
  console.log(JSON.stringify(await J(()=>[...document.querySelectorAll('#coin-list > *')].slice(0,5).map(e=>e.innerText.replace(/\n/g,' | '))),null,1));

  console.log('=== COIN INFO dialog ===');
  await J(()=>document.querySelector('[data-coin-info]').click());
  await pg.waitForTimeout(4000);
  console.log(' dialog open:', await J(()=>document.querySelector('#coin-details-dialog').open));
  console.log(' body text:', (await pg.textContent('#coin-details-body')).replace(/\s+/g,' ').slice(0,600));
  await pg.screenshot({path:'.audit/shots/d3-coindetails.png'});
  await J(()=>document.querySelector('#coin-details-dialog').close());

  console.log('=== ERRORS ===', JSON.stringify([...new Set(errs)].slice(0,12)));
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
