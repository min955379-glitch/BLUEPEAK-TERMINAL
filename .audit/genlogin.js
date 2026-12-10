// Render the real gateway landing() output to a file for browser testing.
const path=require('path'), fs=require('fs');
const handler=require('../gateway.js');
function call(url,{method='GET',headers={}}={}){
  return new Promise(resolve=>{
    const res={statusCode:200,_h:{},headersSent:false,
      setHeader(k,v){this._h[k.toLowerCase()]=v;},
      end(body){resolve({status:this.statusCode,headers:this._h,body});}};
    const req={url,method,headers:{host:'bluepeak-terminal.vercel.app',...headers}};
    handler(req,res).catch(e=>resolve({status:500,body:'ERR '+e.message}));
  });
}
(async()=>{
  global.fetch=async()=>({ok:false,status:503,json:async()=>({})});
  const r=await call('/login');
  fs.mkdirSync('.audit/site',{recursive:true});
  fs.writeFileSync('.audit/site/login.html', r.body);
  console.log('status',r.status,'len',r.body.length,'ctype',r.headers['content-type']);
  const a=await call('/admin');
  fs.writeFileSync('.audit/site/admin.html', a.body);
  console.log('admin len', a.body.length);
})();
