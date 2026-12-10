const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.addInitScript(()=>{Element.prototype.requestFullscreen=function(){return Promise.reject(new Error('blocked'))}});
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(5000);
  await pg.evaluate(()=>document.querySelector('#fullscreen-chart').click()); await pg.waitForTimeout(1200);
  console.log('on ', JSON.stringify(await pg.evaluate(()=>{const p=document.querySelector('.center'),r=p.getBoundingClientRect();return {cls:p.className,rect:[Math.round(r.width),Math.round(r.height)],body:document.body.className,ov:getComputedStyle(document.body).overflow}})));
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(1000);
  console.log('esc', JSON.stringify(await pg.evaluate(()=>({cls:document.querySelector('.center').className,body:document.body.className,ov:getComputedStyle(document.body).overflow}))));
  await b.close();
})();
