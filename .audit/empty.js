const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  const J=(f,...a)=>pg.evaluate(f,...a);
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(5000);
  // scanners: report "Complete" with 0 matches -> empty state?
  await J(()=>document.querySelector('.side-nav button[data-nav="scanners"]').click()); await pg.waitForTimeout(2000);
  await J(()=>{const s=document.querySelector('#bp-pattern-type'); s.value='hidden_bullish_divergence'; s.dispatchEvent(new Event('change',{bubbles:true}));});
  await J(()=>document.querySelector('#bp-scan').click());
  await pg.waitForFunction(()=>/Complete/.test(document.querySelector('#bp-scan-status')?.textContent||''),null,{timeout:180000}).catch(()=>{});
  console.log(' status:', await pg.textContent('#bp-scan-status'));
  console.log(' matches block:', (await pg.textContent('#bp-matches')).replace(/\s+/g,' ').slice(0,240) || '(EMPTY)');
  console.log(' matches innerHTML len:', await J(()=>document.querySelector('#bp-matches').innerHTML.length));
  await pg.screenshot({path:'.audit/shots/d11-scan-empty.png'});
  // search with no results
  await J(()=>document.querySelector('.side-nav button[data-nav="overview"]').click()); await pg.waitForTimeout(2500);
  await J(()=>{const s=document.querySelector('#search'); s.value='zzzz'; s.dispatchEvent(new Event('input',{bubbles:true}));});
  await pg.waitForTimeout(500);
  console.log(' no-result search -> list innerHTML len:', await J(()=>document.querySelector('#coin-list').innerHTML.length), '| text:', (await pg.textContent('#coin-list')).slice(0,80) || '(EMPTY)');
  console.log(' coin-count:', await pg.textContent('#coin-count'));
  await pg.screenshot({path:'.audit/shots/d11-search-empty.png'});
  await b.close();
})();
