const http=require('http'),fs=require('fs'),path=require('path');
const ROOT=process.cwd();
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.json':'application/json'};
http.createServer((req,res)=>{
  let p=new URL(req.url,'http://x').pathname;
  if(p==='/'||p==='/login')p='/index.html';
  if(p==='/app')p='/index.html';
  const f=path.join(ROOT,p);
  if(!f.startsWith(ROOT)){res.writeHead(403);return res.end('no');}
  fs.readFile(f,(e,d)=>{ if(e){res.writeHead(404);return res.end('404 '+p);} res.writeHead(200,{'content-type':types[path.extname(f)]||'application/octet-stream','cache-control':'no-store'}); res.end(d); });
}).listen(4173,'0.0.0.0',()=>console.log('up on 4173'));
