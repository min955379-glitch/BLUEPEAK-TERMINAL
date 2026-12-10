const {launch}=require('./lib'); const {setup}=require('./run');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(5000);
  await pg.addScriptTag({path:require.resolve('axe-core')});
  const res=await pg.evaluate(async()=>{const r=await axe.run(document,{runOnly:['color-contrast']});
    const out=[];for(const v of r.violations)for(const n of v.nodes)out.push({t:n.html.slice(0,80),m:n.any[0]?.message,c:n.any[0]?.data});
    return out;});
  console.log(JSON.stringify(res,null,1));
  await b.close();
})();
