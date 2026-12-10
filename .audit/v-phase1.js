const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  const errs=[]; pg.on('pageerror',e=>errs.push(e.message));
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(6500);
  const J=(f,...a)=>pg.evaluate(f,...a);

  console.log('--- BP-029 watchlist Δ formatting ---');
  console.log(JSON.stringify(await J(()=>[...document.querySelectorAll('#coin-list > *')].slice(0,4).map(r=>r.innerText.split('\n').slice(3).join(' | ')))));

  console.log('--- BP-011/012 overview grid ---');
  console.log(JSON.stringify(await J(()=>[...document.querySelectorAll('#market-overview-grid .overview-cell')].map(e=>e.innerText.replace(/\n/g,' = ')))));
  console.log('summary card:', await J(()=>document.querySelector('#volume-leader-card').innerText.replace(/\n/g,' | ')));
  console.log('gainer card:', await J(()=>document.querySelector('#top-gainer-card').innerText.replace(/\n/g,' | ')));

  console.log('--- BP-002 market cap unit ---');
  await J(()=>document.querySelector('.side-nav button[data-nav="chart"]').click()); await pg.waitForTimeout(3000);
  console.log('#mcap =', await J(()=>document.querySelector('#mcap').textContent));

  console.log('--- BP-001 coin details dialog ---');
  await J(()=>document.querySelector('.side-nav button[data-nav="overview"]').click()); await pg.waitForTimeout(2500);
  await J(()=>document.querySelector('[data-coin-info]').click());
  await pg.waitForTimeout(7000);
  const body=await J(()=>document.querySelector('#coin-details-body').innerText.replace(/\s+/g,' ').slice(0,320));
  console.log('body:', body);
  const isErr=/could not be loaded/i.test(body);
  console.log('renders error state (graceful):', isErr, '| has raw TypeError:', /is not a function/.test(body));
  await pg.screenshot({path:'.audit/shots/v1-coin-details.png'});
  await J(()=>document.querySelector('#coin-details-dialog').close());
  console.log('pageerrors:', JSON.stringify([...new Set(errs)].slice(0,5)));
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
