const {launch}=require('./lib'); const {setup}=require('./run');
const AXE=`
(function(){
 window.__a11y=function(){
  const issues=[];
  const txt=e=>(e.textContent||'').trim().slice(0,35);
  // 1. small tap targets
  for(const el of document.querySelectorAll('button,a[href],input,select,[role=button],[tabindex]')){
    if(!el.getClientRects().length) continue;
    const r=el.getBoundingClientRect();
    if(r.width===0||r.height===0) continue;
    const cs=getComputedStyle(el);
    if(cs.display==='none'||cs.visibility==='hidden'||cs.opacity==='0') continue;
    if(r.height<24||r.width<24){
      issues.push({type:'small-target', sel:el.tagName.toLowerCase()+(el.id?'#'+el.id:'')+(typeof el.className==='string'&&el.className?'.'+el.className.split(' ')[0]:''), w:Math.round(r.width),h:Math.round(r.height), label:(el.getAttribute('aria-label')||el.textContent||el.value||'').trim().slice(0,30)});
    }
  }
  // 2. controls without accessible name
  for(const el of document.querySelectorAll('button,a[href],input:not([type=hidden]),select')){
    if(!el.getClientRects().length) continue;
    const name=(el.getAttribute('aria-label')||el.getAttribute('title')||el.labels?.[0]?.textContent||el.textContent||el.getAttribute('placeholder')||'').trim();
    if(!name) issues.push({type:'no-name', sel:el.tagName.toLowerCase()+(el.id?'#'+el.id:''), outer:el.outerHTML.slice(0,90)});
  }
  // 3. images/svg without role or title
  for(const c of document.querySelectorAll('canvas')){
    const name=c.getAttribute('aria-label')||c.getAttribute('title');
    if(!name) issues.push({type:'canvas-no-label', sel:'canvas#'+c.id});
  }
  // 4. heading order
  const hs=[...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(h=>h.getClientRects().length).map(h=>+h.tagName[1]);
  for(let i=1;i<hs.length;i++) if(hs[i]-hs[i-1]>1) issues.push({type:'heading-skip', from:'h'+hs[i-1], to:'h'+hs[i], near:''});
  // 5. aria-pressed missing on toggles
  for(const b of document.querySelectorAll('.tf,.filter-pills button,.toolbtn[aria-pressed]')){
    if(!b.getClientRects().length) continue;
    if(!b.hasAttribute('aria-pressed')) issues.push({type:'toggle-no-aria', sel:b.tagName.toLowerCase()+'.'+b.className.split(' ')[0], txt:txt(b)});
  }
  // 6. duplicate ids
  const seen={}, dupes=[];
  for(const el of document.querySelectorAll('[id]')){ if(seen[el.id]) dupes.push(el.id); seen[el.id]=1; }
  if(dupes.length) issues.push({type:'duplicate-ids', ids:[...new Set(dupes)].slice(0,10)});
  // 7. contrast quick check for visible text nodes
  const lum=c=>{const [r,g,b]=c.map(v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)});return 0.2126*r+0.7152*g+0.0722*b};
  const parse=s=>{const m=s.match(/rgba?\\(([^)]+)\\)/); if(!m) return null; const p=m[1].split(',').map(x=>parseFloat(x)); return {rgb:p.slice(0,3),a:p[3]===undefined?1:p[3]};};
  const bgOf=el=>{let e=el; while(e&&e!==document.documentElement){const c=getComputedStyle(e); const p=parse(c.backgroundColor); if(p&&p.a>0.85) return p.rgb; e=e.parentElement;} return parse(getComputedStyle(document.body).backgroundColor)?.rgb||[0,0,0];};
  const low=[];
  for(const el of document.querySelectorAll('body *')){
    if(!el.getClientRects().length) continue;
    if(el.children.length>0 && [...el.childNodes].every(n=>n.nodeType!==3||!n.textContent.trim())) continue;
    const t=(el.textContent||'').trim(); if(!t||t.length>120) continue;
    const cs=getComputedStyle(el);
    if(cs.visibility==='hidden'||cs.opacity==='0') continue;
    const fg=parse(cs.color); if(!fg) continue;
    const bg=bgOf(el);
    const L1=lum(fg.rgb), L2=lum(bg);
    const ratio=(Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05);
    const size=parseFloat(cs.fontSize), bold=+cs.fontWeight>=600;
    const need=(size>=24||(size>=18.66&&bold))?3:4.5;
    if(ratio<need) low.push({sel:el.tagName.toLowerCase()+(el.id?'#'+el.id:'')+(typeof el.className==='string'&&el.className?'.'+el.className.split(' ')[0]:''), txt:t.slice(0,30), ratio:+ratio.toFixed(2), need, size:Math.round(size)});
  }
  // dedupe low contrast
  const seenL=new Set(); const lowc=low.filter(x=>{const k=x.sel+x.ratio; if(seenL.has(k))return false; seenL.add(k); return true;}).slice(0,30);
  issues.push(...lowc.map(x=>({type:'low-contrast',...x})));
  return issues;
 };
})();`;
(async()=>{
  const b=await launch();
  const out={};
  for(const vp of ['desktop','tablet','mobile']){
    const R=await setup(b,vp); const pg=R.pg;
    await pg.addInitScript(AXE);
    await pg.goto('http://127.0.0.1:4173/app',{waitUntil:'load',timeout:60000});
    await pg.waitForTimeout(6000);
    const J=(f,...a)=>pg.evaluate(f,...a);
    const pages={overview:null};
    out[vp]={};
    out[vp].overview=await J(()=>{const i=window.__a11y(); const g=t=>i.filter(x=>x.type===t); return {smallTargets:g('small-target'),noName:g('no-name'),canvas:g('canvas-no-label'),headings:g('heading-skip'),toggles:g('toggle-no-aria'),dupes:g('duplicate-ids'),contrast:g('low-contrast')};});
    // chart page
    await J(()=>document.querySelector('.side-nav button[data-nav="chart"]')?.click()||document.querySelector('.mobile-top-nav button[data-nav="chart"]').click());
    await pg.waitForTimeout(2500);
    out[vp].chart=await J(()=>{const i=window.__a11y(); const g=t=>i.filter(x=>x.type===t); return {smallTargets:g('small-target'),noName:g('no-name'),contrast:g('low-contrast'),toggles:g('toggle-no-aria')};});
    // light theme contrast on overview
    await J(()=>document.querySelector('#theme')?.click());
    await pg.waitForTimeout(1200);
    out[vp].light=await J(()=>{const i=window.__a11y(); return {contrast:i.filter(x=>x.type==='low-contrast')};});
    await R.ctx.close();
  }
  require('fs').writeFileSync('.audit/a11y.json',JSON.stringify(out,null,1));
  const s=(o)=>JSON.stringify(o).slice(0,1500);
  for(const vp in out){
    console.log('\n#####',vp);
    console.log(' overview smallTargets:', s(out[vp].overview.smallTargets));
    console.log(' overview noName:', s(out[vp].overview.noName));
    console.log(' overview canvas:', s(out[vp].overview.canvas));
    console.log(' overview headings:', s(out[vp].overview.headings));
    console.log(' overview toggles:', s(out[vp].overview.toggles));
    console.log(' overview dupes:', s(out[vp].overview.dupes));
    console.log(' overview lowContrast:', s(out[vp].overview.contrast));
    console.log(' chart smallTargets:', s(out[vp].chart.smallTargets));
    console.log(' chart noName:', s(out[vp].chart.noName));
    console.log(' chart toggles:', s(out[vp].chart.toggles));
    console.log(' chart lowContrast:', s(out[vp].chart.contrast));
    console.log(' LIGHT lowContrast:', s(out[vp].light.contrast));
  }
  await b.close();
})().catch(e=>console.error('FATAL',e.message));
