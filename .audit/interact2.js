const {launch}=require('./lib'); const {setup}=require('./run');
const T=(ms)=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const b=await launch();
  const R=await setup(b,'desktop'); const pg=R.pg;
  const errs=[]; pg.on('pageerror',e=>errs.push(e.message));
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(6000);
  const J=(fn,...a)=>pg.evaluate(fn,...a);
  console.log('overview: chart-tools visible?', await pg.locator('.chart-tools').first().isVisible(), '| open-full-chart visible?', await pg.locator('.open-full-chart').first().isVisible());

  // go to chart studio
  await J(()=>document.querySelector('.side-nav button[data-nav="chart"]').click());
  await pg.waitForTimeout(2500);
  console.log('chart studio: chart-tools visible?', await pg.locator('.chart-tools').first().isVisible());
  console.log('canvas size', JSON.stringify(await J(()=>{const c=document.querySelector('#chart');const r=c.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),cw:c.width,ch:c.height};})));

  console.log('=== indicators (chart page) ===');
  for(const id of ['sma-toggle','sma200-toggle','ema-toggle','ema50-toggle','levels-toggle','rsi-toggle','macd-toggle']){
    await J(i=>document.querySelector('#'+i).click(), id);
    await pg.waitForTimeout(250);
    const on=await J(i=>document.querySelector('#'+i).checked, id);
    process.stdout.write(id+'='+on+' ');
  }
  console.log('\n overlay legend:', (await pg.textContent('#overlay-legend')).slice(0,300));
  console.log(' local prefs(ind):', await J(()=>localStorage.getItem('bp-indicators')));
  await pg.screenshot({path:'.audit/shots/d2-indicators.png'});

  console.log('=== zigzag sensitivity select ===');
  await J(()=>{const s=document.querySelector('#zigzag-sensitivity');s.value='tight';s.dispatchEvent(new Event('change',{bubbles:true}))});
  await pg.waitForTimeout(600);
  console.log(' stored:', await J(()=>localStorage.getItem('bp-indicators')));

  console.log('=== theme ===');
  await J(()=>document.querySelector('#theme').click()); await pg.waitForTimeout(600);
  console.log(' theme=', await J(()=>document.documentElement.dataset.theme), 'ls=', await J(()=>localStorage.getItem('bp-theme')));
  await pg.screenshot({path:'.audit/shots/d2-light-chart.png'});
  await J(()=>document.querySelector('#theme').click()); await pg.waitForTimeout(400);

  console.log('=== compare ===');
  console.log(' options:', await pg.locator('#compare-select option').count());
  await J(()=>{const s=document.querySelector('#compare-select');s.value=s.options[3].value;s.dispatchEvent(new Event('change',{bubbles:true}))});
  await pg.waitForTimeout(1500);
  console.log(' legend:', (await pg.textContent('#overlay-legend')).slice(0,200));

  console.log('=== filters / search ===');
  await J(()=>{const s=document.querySelector('#search');s.value='sol';s.dispatchEvent(new Event('input',{bubbles:true}))});
  await pg.waitForTimeout(400);
  const vis=await J(()=>[...document.querySelectorAll('#coin-list > *')].filter(e=>e.getClientRects().length).length);
  console.log(' visible rows for "sol":', vis);
  await J(()=>{const s=document.querySelector('#search');s.value='';s.dispatchEvent(new Event('input',{bubbles:true}))});
  for(const f of ['rising','falling','volume','all']){
    await J(x=>document.querySelector(`.filter-pills button[data-filter="${x}"]`).click(), f);
    await pg.waitForTimeout(300);
    const n=await J(()=>[...document.querySelectorAll('#coin-list > *')].filter(e=>e.getClientRects().length).length);
    console.log('  filter',f,'->',n,'rows');
  }

  console.log('=== coin rows: per-coin meta ===');
  const rows=await J(()=>[...document.querySelectorAll('#coin-list > *')].slice(0,4).map(e=>e.innerText.replace(/\n/g,' | ')));
  console.log(JSON.stringify(rows,null,1));

  console.log('=== info / details buttons ===');
  console.log(' [data-details] count:', await pg.locator('[data-details]').count(), '| .coin-info:', await pg.locator('.coin-info').count());
  const anyBtn=await J(()=>{const r=document.querySelector('#coin-list > *'); return r?[...r.querySelectorAll('button,a')].map(b=>b.outerHTML.slice(0,90)):[];});
  console.log(' buttons in first row:', JSON.stringify(anyBtn));

  console.log('=== dialogs ===');
  for(const [btn,dlg] of [['#open-alerts','#alerts-dialog'],['#open-monitor','#monitor-dialog'],['#open-large-trades','#large-trades-dialog'],['#shortcuts-button','#shortcuts-dialog'],['#settings-button','#settings-button']]){
    const ok=await J(b=>{const e=document.querySelector(b); if(!e) return 'missing'; e.click(); return 'clicked';}, btn);
    await pg.waitForTimeout(900);
    const open=await J(d=>document.querySelector(d)?.open ?? 'nodialog', dlg);
    console.log(' ',btn,ok,'-> ',dlg,'open=',open);
    if(open===true){ await pg.screenshot({path:'.audit/shots/d2-'+dlg.replace('#','')+'.png'}); await J(d=>document.querySelector(d).close(),dlg); }
    await pg.waitForTimeout(200);
  }

  console.log('=== export PNG ===');
  const dl=pg.waitForEvent('download',{timeout:6000}).catch(()=>null);
  await J(()=>document.querySelector('#export-chart').click());
  const d=await dl; console.log(' download:', d?await d.suggestedFilename():'NONE');

  console.log('=== fullscreen ===');
  await J(()=>document.querySelector('#fullscreen-chart').click()); await pg.waitForTimeout(600);
  console.log(' chartarea class:', await J(()=>document.querySelector('.chartarea').className));
  await pg.screenshot({path:'.audit/shots/d2-fullscreen.png'});
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(400);
  console.log(' after esc:', await J(()=>document.querySelector('.chartarea').className));

  console.log('=== keyboard ===');
  await J(()=>document.querySelector('#chart').focus());
  for(const k of ['2','3','4','0']){
    await pg.keyboard.press(k); await pg.waitForTimeout(500);
    console.log('  key',k,'-> tf', (await pg.textContent('.tf.active')).trim());
  }
  await pg.keyboard.press('/'); await pg.waitForTimeout(300);
  console.log('  "/" focus ->', await J(()=>document.activeElement.id||document.activeElement.className));
  await pg.keyboard.press('Escape');
  await pg.keyboard.press('?'); await pg.waitForTimeout(400);
  console.log('  "?" -> shortcuts open', await J(()=>document.querySelector('#shortcuts-dialog').open));
  await J(()=>document.querySelector('#shortcuts-dialog').close());

  console.log('=== settings ===');
  await J(()=>document.querySelector('.side-foot button[data-nav="settings"]').click()); await pg.waitForTimeout(800);
  console.log(' default tf value:', await pg.locator('#default-timeframe').inputValue(), '| state tf:', (await pg.textContent('.tf.active')).trim());
  await pg.locator('#default-timeframe').selectOption('4h'); await pg.waitForTimeout(300);
  console.log(' stored prefs:', await J(()=>localStorage.getItem('bp-settings')));
  await pg.locator('#precision-setting').selectOption('2'); await pg.waitForTimeout(300);
  console.log(' stored prefs:', await J(()=>localStorage.getItem('bp-settings')));
  await pg.locator('#sound-setting').click(); await pg.waitForTimeout(300);
  console.log(' stored prefs:', await J(()=>localStorage.getItem('bp-settings')));

  console.log('=== paper trade ===');
  await J(()=>document.querySelector('.side-nav button[data-nav="paper"]').click()); await pg.waitForTimeout(1200);
  console.log(' asset options:', await pg.locator('#paper-asset option').count());
  await pg.locator('#paper-asset').selectOption({index:1});
  await pg.locator('#paper-qty').fill('0.5');
  await J(()=>document.querySelector('#paper-buy').click()); await pg.waitForTimeout(800);
  console.log(' positions:', (await pg.textContent('#paper-positions')).replace(/\s+/g,' ').slice(0,200));
  console.log(' realized:', await pg.textContent('#paper-realized'),' unreal:',await pg.textContent('#paper-unrealized'),' net:',await pg.textContent('#paper-net'));
  console.log(' log:', (await pg.textContent('#paper-log')).replace(/\s+/g,' ').slice(0,200));
  // try invalid qty
  await pg.locator('#paper-qty').fill('0');
  await J(()=>document.querySelector('#paper-sell').click()); await pg.waitForTimeout(600);
  console.log(' after 0-qty sell, log:', (await pg.textContent('#paper-log')).replace(/\s+/g,' ').slice(0,200));
  await pg.screenshot({path:'.audit/shots/d2-paper.png'});

  console.log('=== ERRORS ===', JSON.stringify([...new Set(errs)].slice(0,15),null,1));
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
