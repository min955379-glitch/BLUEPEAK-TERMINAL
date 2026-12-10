// Deterministic mock of public Binance/CoinGecko endpoints + WebSocket.
const assets=[
 ['BTCUSDT',104250],['ETHUSDT',3312.5],['XRPUSDT',2.431],['SOLUSDT',188.42],['TRXUSDT',0.2712],['BCHUSDT',512.3],
 ['ADAUSDT',0.5812],['DOTUSDT',4.212],['LTCUSDT',102.44],['AVAXUSDT',27.31],['LINKUSDT',15.62],['XLMUSDT',0.3212],
 ['HBARUSDT',0.1872],['SUIUSDT',3.412],['TONUSDT',2.612],['NEARUSDT',2.914],['ETCUSDT',17.32],['FILUSDT',2.412],
 ['ATOMUSDT',4.512],['VETUSDT',0.02412],['ALGOUSDT',0.1812],['APTUSDT',5.312],['ARBUSDT',0.3412],['OPUSDT',0.6412],
 ['STXUSDT',0.5412],['TIAUSDT',2.112],['SEIUSDT',0.2112],['JASMYUSDT',0.01012],['GRTUSDT',0.0912],['RENDERUSDT',2.812],
 ['PYTHUSDT',0.1112],['IOTAUSDT',0.1212],['ZILUSDT',0.01112],['CKBUSDT',0.004112],['XECUSDT',0.00002112],['TAOUSDT',412.3],
 ['BATUSDT',0.1812],['LPTUSDT',6.412],['POLUSDT',0.2912],['THETAUSDT',0.7412],['TWTUSDT',0.6412],['ZROUSDT',1.812],
 ['MASKUSDT',1.412],['NEOUSDT',6.212],['EGLDUSDT',12.42]];
const priceMap=new Map(assets);
// deterministic 24h percentage per symbol, range about -7..+7
const PCT={};
assets.forEach(([s],i)=>{PCT[s]=+(((Math.sin(i*2.3)+Math.cos(i*0.7))*3.1).toFixed(3));});
PCT['BTCUSDT']=+1.84; PCT['ETHUSDT']=-2.31; PCT['XRPUSDT']=+5.42; PCT['SOLUSDT']=-4.07; PCT['TRXUSDT']=+0.21;
PCT['BCHUSDT']=+3.11; PCT['ADAUSDT']=-0.62; PCT['TAOUSDT']=+7.44; PCT['EGLDUSDT']=-6.88; PCT['ZILUSDT']=+0.55;
function seed(sym){let h=0;for(const c of sym)h=(h*31+c.charCodeAt(0))>>>0;return h;}
// random walk that ENDS at the live price, with realistic per-candle ranges
function klines(sym,interval,limit){
  const base=priceMap.get(sym)||1; const step={'1m':60e3,'5m':300e3,'15m':900e3,'1h':3600e3,'4h':14400e3,'1d':86400e3}[interval]||3600e3;
  let rnd=seed(sym+interval); const rand=()=>{rnd=(rnd*1664525+1013904223)>>>0;return rnd/4294967296;};
  const closes=[]; let p=base/(1+(PCT[sym]||0)/100*Math.min(1,limit/24));
  for(let i=0;i<limit;i++){ p*= (1+(rand()-0.5)*0.012); closes.push(p); }
  const scale=base/closes[closes.length-1]; for(let i=0;i<limit;i++) closes[i]*=scale;
  const lastOpen=Math.floor(Date.now()/step)*step; const out=[];
  for(let i=0;i<limit;i++){
    const t=lastOpen-(limit-i)*step; // all completed candles
    const close=closes[i], open=i?closes[i-1]:close*(1+(rand()-0.5)*0.004);
    const hi=Math.max(open,close)*(1+rand()*0.006), lo=Math.min(open,close)*(1-rand()*0.006);
    out.push([t,String(open),String(hi),String(lo),String(close),String(Math.round(400+rand()*4000)),t+step-1]);
  }
  return out;
}
function ticker24h(){
  return assets.map(([sym,price],i)=>{
    const pct=PCT[sym];
    return {symbol:sym,lastPrice:String(price),priceChangePercent:String(pct),priceChange:String((price*pct/100).toFixed(6)),
      highPrice:String(price*1.035),lowPrice:String(price*0.965),volume:String(1e6+i*12345),quoteVolume:String(4e8+i*3.1e7),
      openPrice:String(price/(1+pct/100)),weightedAvgPrice:String(price),openTime:Date.now()-864e5,closeTime:Date.now(),
      firstId:1,lastId:2,count:100,prevClosePrice:String(price)};
  });
}
function depth(sym){
  const p=priceMap.get(sym)||1, asks=[],bids=[];
  for(let i=1;i<=10;i++){asks.push([String(p*(1+i*0.0004)),String(1+i*0.3)]);bids.push([String(p*(1-i*0.0004)),String(1+i*0.4)]);}
  return {lastUpdateId:1,bids,asks};
}
function route(apiPath){
  const u=new URL('http://x'+apiPath); const p=u.pathname;
  if(p.endsWith('/ticker/24hr')) return ticker24h();
  if(p.endsWith('/klines')) return klines(u.searchParams.get('symbol'),u.searchParams.get('interval'),Number(u.searchParams.get('limit')||500));
  if(p.endsWith('/depth')) return depth(u.searchParams.get('symbol'));
  if(p.endsWith('/ticker/price')) return {symbol:u.searchParams.get('symbol'),price:String(priceMap.get(u.searchParams.get('symbol'))||1)};
  if(p.endsWith('/trades')) return [];
  if(p.includes('/coins/markets')) return [{market_cap:1.8e12,id:'bitcoin'}];
  return null;
}
const WS_INIT = `
(function(){
  const PRICES=${JSON.stringify(Object.fromEntries(assets))};
  const PCTS=${JSON.stringify(PCT)};
  class FakeWS {
    constructor(url){
      this.url=url; this.readyState=0; this.onopen=null;this.onmessage=null;this.onclose=null;this.onerror=null;
      window.__lastWS=url; window.__wsCount=(window.__wsCount||0)+1;
      const streams=new URL(url).searchParams.get('streams')||'';
      this.streams=streams.split('/').filter(Boolean);
      this.jitter={};
      setTimeout(()=>{ this.readyState=1; this.onopen&&this.onopen({}); this.start(); },60);
    }
    start(){
      this.t=setInterval(()=>{
        if(this.readyState!==1)return;
        for(const s of this.streams){
          if(s.endsWith('@ticker')){
            const sym=s.replace('@ticker','').toUpperCase(); const p=PRICES[sym]||1;
            const j=(this.jitter[sym]=(this.jitter[sym]||0)+(Math.random()-0.5)*0.0006);
            const c=p*(1+j); const pct=(PCTS[sym]||0)+j*100;
            this.onmessage&&this.onmessage({data:JSON.stringify({stream:s,data:{e:'24hrTicker',s:sym,c:c.toFixed(8),P:pct.toFixed(3),h:String(p*1.035),l:String(p*0.965),q:String(4e8),E:Date.now()}})});
          } else if(s.includes('@kline')){
            const sym=s.split('@')[0].toUpperCase(); const p=PRICES[sym]||1;
            const j=(this.jitter[sym]||0); const o=p*(1+j-0.001), c=p*(1+j);
            const kd={e:'kline',s:sym,k:{t:Date.now()-60000,o:o.toFixed(8),c:c.toFixed(8),h:(Math.max(o,c)*1.0008).toFixed(8),l:(Math.min(o,c)*0.9992).toFixed(8),v:'142.5',x:false,q:'14500',V:'80',Q:'8100',T:Date.now()+60000}};
            this.onmessage&&this.onmessage({data:JSON.stringify({stream:s,data:kd})});
          } else if(s.includes('aggTrade')){
            const sym=s.split('@')[0].toUpperCase(); const p=PRICES[sym]||1;
            if(Math.random()>0.75)
            this.onmessage&&this.onmessage({data:JSON.stringify({stream:s,data:{e:'aggTrade',s:sym,p:(p*(1+(Math.random()-0.5)*0.001)).toFixed(8),q:String(Math.round(Math.random()*600000+20000)),m:Math.random()>0.5,T:Date.now(),a:Math.floor(Math.random()*1e9)}})});
          }
        }
      }, 700);
    }
    close(){ this.readyState=3; clearInterval(this.t); try{this.onclose&&this.onclose({code:1000});}catch(e){} }
    send(){}
    addEventListener(t,f){ if(t==='open')this.onopen=f; if(t==='message')this.onmessage=f; if(t==='close')this.onclose=f; if(t==='error')this.onerror=f; }
  }
  window.WebSocket=FakeWS;
})();`;
module.exports={route,WS_INIT,assets,klines,ticker24h,PCT};
