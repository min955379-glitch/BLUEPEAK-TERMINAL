const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(6000);
  const J=(f,...a)=>pg.evaluate(f,...a);
  console.log('=== OVERVIEW freshness sampling ===');
  for(let i=0;i<4;i++){
    const r=await J(()=>({
      header:document.querySelector('#selected-price')?.textContent,
      delta:document.querySelector('#selected-delta')?.textContent,
      rowPrice:[...document.querySelectorAll('#coin-list > *')][0]?.innerText.split('\n')[3],
      tickerBtc:document.querySelector('#ticker .tick b')?.parentElement?.innerText.replace(/\n/g,' '),
      lastUpdated:document.querySelector('#last-updated')?.textContent,
      moodTime:document.querySelector('#mb-time')?.textContent,
      moodUpd:document.querySelector('#mb-updated')?.textContent,
      ovStamp:document.querySelector('#market-overview-stamp')?.textContent,
      regime:document.querySelector('#market-regime')?.textContent,
    }));
    console.log(JSON.stringify(r));
    await pg.waitForTimeout(4000);
  }
  console.log('=== CHART page: chart price vs ticker vs orderbook ===');
  await J(()=>document.querySelector('.side-nav button[data-nav="chart"]').click()); await pg.waitForTimeout(3000);
  for(let i=0;i<3;i++){
    const r=await J(()=>({
      headerPrice:document.querySelector('#selected-price')?.textContent,
      ohlc:document.querySelector('#ohlc')?.textContent,
      bookPrice:document.querySelector('#book-price')?.textContent,
      bookChange:document.querySelector('#book-change')?.textContent,
      high:document.querySelector('#high')?.textContent,
      low:document.querySelector('#low')?.textContent,
      vol:document.querySelector('#volume')?.textContent,
      mcap:document.querySelector('#mcap')?.textContent,
      spread:document.querySelector('#spread')?.textContent,
      asks:document.querySelectorAll('#asks > *').length,
      bids:document.querySelectorAll('#bids > *').length,
      chartTime:document.querySelector('#chart-time')?.textContent,
      chartSource:document.querySelector('#chart-source')?.textContent,
    }));
    console.log(JSON.stringify(r));
    await pg.waitForTimeout(3500);
  }
  console.log('=== order book sample rows ===');
  console.log(await J(()=>[...document.querySelectorAll('#asks > *')].slice(0,3).map(r=>r.innerText.replace(/\n/g,' | '))));
  console.log(await J(()=>[...document.querySelectorAll('#bids > *')].slice(0,3).map(r=>r.innerText.replace(/\n/g,' | '))));
  console.log('=== large trades panel ===');
  console.log(' status:', await J(()=>document.querySelector('#large-trade-panel-status')?.innerText.replace(/\n/g,' ')));
  console.log(' strip items:', await J(()=>document.querySelectorAll('#large-trades-strip > *').length));
  console.log(' first:', await J(()=>document.querySelector('#large-trades-strip > *')?.innerText.replace(/\n/g,' | ')));
  console.log(' announcer:', await J(()=>document.querySelector('#large-trade-announcer')?.textContent));
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
