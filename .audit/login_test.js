const {launch}=require('./lib');
const http=require('http'),fs=require('fs'),path=require('path');
const ROOT=process.cwd();
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2'};
http.createServer((req,res)=>{
  let p=new URL(req.url,'http://x').pathname;
  let f=path.join(ROOT, p==='/login'?'/.audit/site/login.html':(p==='/admin'?'/.audit/site/admin.html':p));
  if(p.startsWith('/api/')){res.writeHead(401,{'content-type':'application/json'});return res.end('{"error":"Login failed"}');}
  fs.readFile(f,(e,d)=>{if(e){res.writeHead(404);return res.end('404');}res.writeHead(200,{'content-type':types[path.extname(f)]||'application/octet-stream'});res.end(d);});
}).listen(4174,'0.0.0.0',()=>console.log('login server up 4174'));
