const chromium = require('@sparticuz/chromium').default;
const {chromium: pw} = require('playwright-core');
const VIEWPORTS = {
  desktop: {width:1440, height:900, isMobile:false, hasTouch:false, deviceScaleFactor:1},
  laptop:  {width:1280, height:800, isMobile:false, hasTouch:false, deviceScaleFactor:1},
  tablet:  {width:820,  height:1180, isMobile:true, hasTouch:true, deviceScaleFactor:2},
  mobile:  {width:390,  height:844, isMobile:true, hasTouch:true, deviceScaleFactor:2},
  mobilesm:{width:360, height:740, isMobile:true, hasTouch:true, deviceScaleFactor:2},
};
async function launch(){
  const p = await chromium.executablePath();
  return pw.launch({executablePath:'/tmp/chromium', env:{...process.env, LD_LIBRARY_PATH:'/tmp/al/lib'},
    args:[...chromium.args,'--no-sandbox','--disable-dev-shm-usage','--disable-web-security','--allow-running-insecure-content'], headless:true});
}
async function page(browser, vpName, opts={}){
  const vp = VIEWPORTS[vpName];
  const ctx = await browser.newContext({viewport:{width:vp.width,height:vp.height}, isMobile:vp.isMobile, hasTouch:vp.hasTouch, deviceScaleFactor:vp.deviceScaleFactor, locale:'en-US', timezoneId:'UTC', ...opts});
  const pg = await ctx.newPage();
  const errors=[], warns=[], reqfail=[], badResp=[];
  pg.on('pageerror', e=>errors.push(String(e && e.message || e)));
  pg.on('console', m=>{ if(m.type()==='error') errors.push('console: '+m.text()); if(m.type()==='warning') warns.push(m.text()); });
  pg.on('requestfailed', r=>reqfail.push(r.url().slice(0,160)+' :: '+(r.failure()?.errorText)));
  pg.on('response', r=>{ if(r.status()>=400) badResp.push(r.status()+' '+r.url().slice(0,160)); });
  return {ctx,pg,errors,warns,reqfail,badResp};
}
module.exports={launch,page,VIEWPORTS};
