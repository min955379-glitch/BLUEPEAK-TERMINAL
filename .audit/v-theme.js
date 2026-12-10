const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(5000);
  await pg.evaluate(()=>bpSetPage('chart')); await pg.waitForTimeout(2000);
  await pg.evaluate(()=>document.querySelector('#theme').click());
  await pg.waitForTimeout(600);
  const sample=()=>pg.evaluate(()=>{
    const pick=s=>{const e=document.querySelector(s);if(!e)return null;const c=getComputedStyle(e);return c.color+'|'+c.backgroundColor};
    return {body:document.body.className,ohlc:pick('#ohlc'),bookChange:pick('#book-change'),bid:pick('.book-row span'),disclaimer:pick('.large-trades-panel-disclaimer'),ts:Date.now()};
  });
  console.log('t+0.6s', JSON.stringify(await sample()));
  await pg.waitForTimeout(2500);
  console.log('t+3.1s', JSON.stringify(await sample()));
  await pg.screenshot({path:'.audit/shots/p2-light.png',fullPage:false});
  await b.close();
})();
