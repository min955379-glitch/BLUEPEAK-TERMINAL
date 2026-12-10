const {launch}=require('./lib'); const {setup}=require('./run');
const AxeMod=require('axe-core');
(async()=>{
  const b=await launch(); const R=await setup(b,'desktop'); const pg=R.pg;
  await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await pg.waitForTimeout(5000);
  await pg.addScriptTag({path:require.resolve('axe-core')});
  for(const view of ['overview','chart']){
    await pg.evaluate(v=>bpSetPage(v),view); await pg.waitForTimeout(2000);
    const res=await pg.evaluate(async()=>{const r=await axe.run(document,{runOnly:['wcag2a','wcag2aa']});return r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.length,help:v.help,sample:v.nodes[0]?.html.slice(0,110)}))});
    console.log(view, JSON.stringify(res,null,0));
  }
  await b.close();
})();
