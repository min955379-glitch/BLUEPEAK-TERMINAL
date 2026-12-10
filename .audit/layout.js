const {launch}=require('./lib'); const {setup}=require('./run');
const VIEWS=['overview','chart','scanners','backtester','paper','settings'];
const NAV={overview:'Overview',chart:'Chart Studio',scanners:'Pattern Scanners',backtester:'Backtester',paper:'Paper Trade',settings:'Settings'};
async function checkOverflow(pg){
  return await pg.evaluate(()=>{
    const doc=document.documentElement;
    const out={scrollW:doc.scrollWidth, clientW:doc.clientWidth, bodyScrollW:document.body.scrollWidth, wide:[]};
    const vw=window.innerWidth;
    const els=document.querySelectorAll('body *');
    for(const el of els){
      if(!el.getClientRects().length) continue;
      const cs=getComputedStyle(el);
      if(cs.position==='fixed'||cs.visibility==='hidden'||cs.display==='none') continue;
      const r=el.getBoundingClientRect();
      if(r.width===0&&r.height===0) continue;
      if(r.right>vw+1.5||r.left<-1.5){
        const id=el.id?('#'+el.id):''; const cls=el.className&&typeof el.className==='string'?'.'+el.className.trim().split(/\s+/).slice(0,3).join('.'):'';
        out.wide.push({sel:el.tagName.toLowerCase()+id+cls, left:Math.round(r.left), right:Math.round(r.right), w:Math.round(r.width), txt:(el.textContent||'').trim().slice(0,45)});
      }
    }
    // dedupe by selector
    const seen=new Set(); out.wide=out.wide.filter(x=>{const k=x.sel+x.txt; if(seen.has(k))return false; seen.add(k); return true;}).slice(0,25);
    return out;
  });
}
async function overflowY(pg){
  return await pg.evaluate(()=>{
    const bad=[];
    for(const el of document.querySelectorAll('body *')){
      if(!el.getClientRects().length) continue;
      const cs=getComputedStyle(el);
      if(cs.overflowX==='hidden'&&el.scrollWidth>el.clientWidth+2){
        bad.push({sel:el.tagName.toLowerCase()+(el.id?'#'+el.id:'')+(typeof el.className==='string'&&el.className?'.'+el.className.trim().split(/\s+/)[0]:''), sw:el.scrollWidth, cw:el.clientWidth, txt:(el.textContent||'').trim().slice(0,40)});
      }
    }
    return bad.slice(0,25);
  });
}
(async()=>{
  const b=await launch();
  const out={};
  for(const vp of ['desktop','tablet','mobile','mobilesm']){
    const R=await setup(b,vp);
    const pg=R.pg;
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(5000);
    out[vp]={errors:[...new Set(R.errors)].filter(e=>!e.includes('404')), views:{}};
    for(const v of VIEWS){
      let clicked=false;
      try{
        if(vp==='mobile'||vp==='mobilesm'){
          const nt=pg.locator('.mobile-top-nav button[data-nav="'+v+'"]');
          if(await nt.count()){ await nt.first().click({timeout:3000}); clicked=true; }
          if(!clicked){
            await pg.locator('#menu-button').click({timeout:3000});
            const d=pg.locator('#mobile-drawer button[data-nav="'+v+'"]');
            if(await d.count()){ await d.first().click({timeout:3000}); clicked=true; }
            else { await pg.locator('#menu-button').click(); }
          }
        }
        if(!clicked){ await pg.locator('.side-nav button[data-nav="'+v+'"], .side-foot button[data-nav="'+v+'"]').first().click({timeout:4000}); }
      }catch(e){ out[vp].views[v]={clickError:e.message.slice(0,120)}; continue; }
      await pg.waitForTimeout(1800);
      const active=await pg.evaluate(()=>{const a=document.querySelector('.view.is-active'); return a?a.getAttribute('data-view'):null;});
      const titleTxt=await pg.textContent('#page-title').catch(()=>null);
      const subTxt=await pg.textContent('#sub-page').catch(()=>null);
      const ov=await checkOverflow(pg); const ovy=await overflowY(pg);
      out[vp].views[v]={activeView:active,pageTitle:titleTxt,subPage:subTxt,horizontalOverflow:ov,clipped:ovy};
      await pg.screenshot({path:`.audit/shots/${vp}-${v}.png`, fullPage:false});
    }
    await R.ctx.close();
  }
  require('fs').writeFileSync('.audit/layout.json',JSON.stringify(out,null,1));
  // summarize
  for(const vp in out){
    console.log(`\n##### ${vp}  errors=${JSON.stringify(out[vp].errors).slice(0,400)}`);
    for(const v in out[vp].views){
      const x=out[vp].views[v];
      console.log(` ${v}: active=${x.activeView} title="${x.pageTitle}" sub="${x.subPage}" scrollW=${x.horizontalOverflow?.scrollW}/${x.horizontalOverflow?.clientW} wideEls=${x.horizontalOverflow?.wide?.length||0} clipped=${x.clipped?.length||0}${x.clickError?' CLICKERR='+x.clickError:''}`);
      if(x.horizontalOverflow?.wide?.length) console.log('   WIDE:', JSON.stringify(x.horizontalOverflow.wide.slice(0,6)));
      if(x.clipped?.length) console.log('   CLIP:', JSON.stringify(x.clipped.slice(0,6)));
    }
  }
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
