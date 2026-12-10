const {launch,page}=require('./lib');
(async()=>{
  const b=await launch();
  for(const vp of ['desktop','mobile','tablet']){
    const R=await page(b,vp); const pg=R.pg;
    await pg.goto('http://127.0.0.1:4174/login',{waitUntil:'load',timeout:45000});
    await pg.waitForTimeout(2500);
    const J=(f,...a)=>pg.evaluate(f,...a);
    console.log('\n###',vp);
    console.log(JSON.stringify(await J(()=>{
      const g=s=>{const e=document.querySelector(s); if(!e)return 'missing'; const c=getComputedStyle(e); const r=e.getBoundingClientRect(); return {d:c.display,color:c.color,bg:c.backgroundColor,w:Math.round(r.width),h:Math.round(r.height),text:(e.textContent||'').trim().slice(0,60)};};
      return {forgot:g('#forgot'), theme:(()=>{const e=document.querySelector('.bp-theme-toggle');return e?{d:getComputedStyle(e).display}:'missing'})(),
        features:g('.features'), price:g('.price'), body:g('body'), card:g('.card'), themeAttr:document.documentElement.dataset.theme,
        title:document.title, h1:document.querySelector('h1')?.textContent};
    }),null,1));
    // theme: is it light but dark styles?
    console.log(' body computed bg:', await J(()=>getComputedStyle(document.body).backgroundColor), ' text:', await J(()=>getComputedStyle(document.body).color));
    await pg.screenshot({path:`.audit/shots/login-${vp}.png`});
    // failed login x2 -> forgot link
    if(vp==='desktop'){
      await pg.locator('input[name=username]').fill('wronguser');
      await pg.locator('input[name=password]').fill('wrongpass');
      await pg.locator('#submit').click(); await pg.waitForTimeout(1500);
      console.log(' status after 1:', await pg.textContent('#status'));
      await pg.locator('#submit').click(); await pg.waitForTimeout(1500);
      console.log(' status after 2:', await pg.textContent('#status'), '| forgot shown:', await J(()=>getComputedStyle(document.querySelector('#forgot')).display));
      await pg.screenshot({path:'.audit/shots/login-desktop-fail.png'});
      // empty submit
      await pg.locator('input[name=username]').fill('');
      await pg.locator('#submit').click(); await pg.waitForTimeout(800);
      console.log(' after empty submit status:', await pg.textContent('#status'));
      console.log(' ERRS:', JSON.stringify([...new Set(R.errors)].slice(0,6)));
    }
    await R.ctx.close();
  }
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
