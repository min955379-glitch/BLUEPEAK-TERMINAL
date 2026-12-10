const {launch}=require('./lib'); const {setup}=require('./run');
const {page:mkpage}=require('./lib');
const AXE=require('fs').readFileSync('node_modules/axe-core/axe.min.js','utf8');
async function runAxe(pg,label){
  await pg.addScriptTag({content:AXE});
  const r=await pg.evaluate(async()=>await axe.run(document,{resultTypes:['violations']}));
  return r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.length,help:v.help,items:v.nodes.slice(0,3).map(n=>({sel:n.target.join(' '),sum:(n.failureSummary||'').split('\n').slice(1,3).join(' | ').slice(0,160)}))}));
}
(async()=>{
  const b=await launch();
  const out={};
  // login page
  for(const vp of ['desktop','mobile']){
    const R=await mkpage(b,vp);
    await R.pg.goto('http://127.0.0.1:4174/login',{waitUntil:'load'});
    await R.pg.waitForTimeout(1500);
    out['login-'+vp]=await runAxe(R.pg);
    await R.ctx.close();
  }
  // app pages
  const R=await setup(b,'desktop');
  await R.pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
  await R.pg.waitForTimeout(6000);
  out['app-overview']=await runAxe(R.pg);
  await R.pg.evaluate(()=>document.querySelector('.side-nav button[data-nav="chart"]').click());
  await R.pg.waitForTimeout(2500);
  out['app-chart']=await runAxe(R.pg);
  await R.pg.evaluate(()=>document.querySelector('.side-nav button[data-nav="scanners"]').click());
  await R.pg.waitForTimeout(3000);
  out['app-scanners']=await runAxe(R.pg);
  await R.pg.evaluate(()=>document.querySelector('.side-nav button[data-nav="paper"]').click());
  await R.pg.waitForTimeout(1500);
  out['app-paper']=await runAxe(R.pg);
  await R.pg.evaluate(()=>document.querySelector('.side-foot button[data-nav="settings"]').click());
  await R.pg.waitForTimeout(1200);
  out['app-settings']=await runAxe(R.pg);
  require('fs').writeFileSync('.audit/axe.json',JSON.stringify(out,null,1));
  for(const k in out){
    console.log('\n###',k);
    for(const v of out[k]) console.log(` [${v.impact}] ${v.id} (${v.n}) — ${v.help}\n    e.g. ${v.items.map(i=>i.sel).join(' ; ').slice(0,300)}`);
  }
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
