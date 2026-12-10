const {launch,page}=require('./lib');
const M=require('./mock');
async function setup(browser, vp, opts={}){
  const r=await page(browser,vp,opts);
  await r.ctx.addInitScript(M.WS_INIT);
  await r.pg.route('**/*', route=>{
    const uu=route.request().url();
    if(uu.includes('/api/protected')) return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({signed_in:true,approved:true,role:'buyer',aal2:false,email:'saaaaaddkhan1121@users.bluepeak.invalid'})});
    if(uu.startsWith('http://127.0.0.1')&&uu.includes('/api/')) return route.fulfill({status:200,contentType:'application/json',body:'{"ok":true}'});
    const u=route.request().url();
    if(u.includes('binance')||u.includes('coingecko')||u.includes('blockscout')){
      try{
        if(u.startsWith('wss')||u.startsWith('ws')) return route.abort();
        const p=new URL(u);
        const data=M.route(p.pathname+p.search);
        if(data===null) return route.fulfill({status:404,body:'{}',contentType:'application/json'});
        return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data),headers:{'access-control-allow-origin':'*'}});
      }catch(e){ return route.abort(); }
    }
    return route.continue();
  });
  return r;
}
module.exports={setup};
