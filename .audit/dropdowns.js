const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(6000);
  const J=(f,...a)=>pg.evaluate(f,...a);
  console.log('selects on page:', await J(()=>document.querySelectorAll('select').length));
  console.log('custom wrappers:', await J(()=>document.querySelectorAll('.bp-select,.bp-select-menu,.bp-menu').length));
  const info=await J(()=>[...document.querySelectorAll('select')].map(s=>({id:s.id,opts:s.options.length,vis:!!s.getClientRects().length,h:Math.round(s.getBoundingClientRect().height)})));
  console.log(JSON.stringify(info));
  // open a native select via keyboard and check option list
  await J(()=>document.querySelector('#compare-select').focus());
  await pg.keyboard.press('ArrowDown'); await pg.waitForTimeout(300);
  console.log('compare value after ArrowDown:', await J(()=>document.querySelector('#compare-select').value));
  // scanner page selects
  await J(()=>document.querySelector('.side-nav button[data-nav="scanners"]').click()); await pg.waitForTimeout(2500);
  const sc=await J(()=>[...document.querySelectorAll('#bp-access select')].map(s=>({id:s.id,opts:s.options.length,h:Math.round(s.getBoundingClientRect().height),w:Math.round(s.getBoundingClientRect().width)})));
  console.log('scanner selects:', JSON.stringify(sc));
  // custom volume dropdown behaviour
  await J(()=>{const s=document.querySelector('#bp-v1-volume'); s.value='custom'; s.dispatchEvent(new Event('change',{bubbles:true}));});
  await pg.waitForTimeout(400);
  console.log('custom input hidden?', await J(()=>document.querySelector('#bp-v1-volume-custom').hidden), '| value', await J(()=>document.querySelector('#bp-v1-volume-custom').value));
  await pg.screenshot({path:'.audit/shots/d10-scanner-selects.png'});
  await b.close();
})();
