const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(4500);
  await pg.evaluate(()=>document.querySelector('#theme').click());
  await pg.waitForTimeout(3000);
  await pg.addScriptTag({path:require.resolve('axe-core')});
  const res=await pg.evaluate(async()=>{const r=await axe.run(document,{runOnly:['color-contrast']});
    const out=[];for(const v of r.violations)for(const n of v.nodes)out.push([n.html.slice(0,60),n.any[0]?.data?.fgColor,n.any[0]?.data?.bgColor,n.any[0]?.data?.contrastRatio]);
    return out;});
  console.log(JSON.stringify(res));
  console.log('priceBg', await pg.evaluate(()=>getComputedStyle(document.querySelector('#selected-price')).backgroundColor));
  await pg.screenshot({path:'.audit/shots/p2-light-full.png',fullPage:true});
  await b.close();
})();
