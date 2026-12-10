const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(5000);
  await pg.evaluate(()=>document.querySelector('#fullscreen-chart').click());
  await pg.waitForTimeout(1500);
  console.log(JSON.stringify(await pg.evaluate(()=>{
    const p=document.querySelector('.center');const r=p.getBoundingClientRect();
    return {cls:p.className,rect:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)],
      bodyOverflow:getComputedStyle(document.body).overflow,bodyCls:document.body.className,
      chartarea:(()=>{const c=p.querySelector('.chartarea').getBoundingClientRect();return [Math.round(c.width),Math.round(c.height)]})(),
      topbarZ:getComputedStyle(document.querySelector('.topbar')).zIndex,
      panelZ:getComputedStyle(p).zIndex, scrollY:window.scrollY, canScroll:document.documentElement.scrollHeight>innerHeight};
  }),null,1));
  await pg.screenshot({path:'.audit/shots/p2-fs.png'});
  await pg.evaluate(()=>document.querySelector('#fullscreen-chart').click());
  await pg.waitForTimeout(1200);
  console.log('after exit:', JSON.stringify(await pg.evaluate(()=>({cls:document.querySelector('.center').className,bodyOverflow:getComputedStyle(document.body).overflow,bodyCls:document.body.className}))));
  await b.close();
})();
