import './pattern-scanner.js';
import { scanSymbol, mapKlines, metrics, runScan } from './supabase/functions/bluepeak-alerts/scan.js';
import { formatDigest, selectNewSignals, createNotifier, formatSignal } from './supabase/functions/bluepeak-alerts/notify.js';

let fails = 0;
const ok = (name, cond, extra='') => { console.log((cond?'PASS':'FAIL')+' '+name+(extra?' :: '+extra:'')); if(!cond) fails++; };

// 1. mapKlines
const rows=[[1796000000000,'100.5','104','99','103','12.5']];
const m=mapKlines(rows);
ok('mapKlines numeric', m.length===1 && m[0].open===100.5 && m[0].vol===12.5);
ok('mapKlines drops junk', mapKlines([[1,'x','y','z','w','v']]).length===0);

// 2. generate a synthetic uptrend that the pump/price_action rules can see
function synth(n=400, start=100, drift=0.0015){
  let p=start, out=[], seed=42;
  const rnd=()=>{seed=(seed*1103515245+12345)%2147483648;return seed/2147483648};
  for(let i=0;i<n;i++){
    const o=p;
    /* random walk with a repeating 40-bar cycle: enough structure for swing pivots,
       order blocks and a volume break-out to actually trigger */
    const wave=Math.sin(i/6)*0.006;
    p = p*(1+drift+wave+(rnd()-0.5)*0.008);
    const hi=Math.max(o,p)*(1+0.002+rnd()*0.002), lo=Math.min(o,p)*(1-0.002-rnd()*0.002);
    const vol = i%40===39 ? 900 : 100+Math.sin(i/3)*40+rnd()*20;
    out.push({time:1796000000000+i*3600000, open:o, high:hi, low:lo, close:p, vol});
  }
  return out;
}
const candles = synth();
const fakeFetch = async (url) => {
  const isDaily = /interval=1d/.test(url);
  const data = isDaily ? candles.filter((_,i)=>i%24===0) : candles;
  return { ok:true, json: async () => data.map(c=>[c.time,String(c.open),String(c.high),String(c.low),String(c.close),String(c.vol)]) };
};
const res = await scanSymbol('BTCUSDT', {limit:500, dailyLimit:400, minQuoteVolume: 0}, fakeFetch);
ok('scanSymbol returned candles', res.candles.length>100, `${res.candles.length}`);
ok('scanSymbol no error', !res.error, res.skipped||'');
console.log('  signals found:', res.signals.length, res.signals.map(s=>s.strategy).join(','));

// 3. thin volume is skipped
const thin = await scanSymbol('BTCUSDT', {minQuoteVolume: 1e15}, fakeFetch);
ok('thin volume skipped', (thin.skipped||'').includes('thin volume'), thin.skipped);

// 4. digest formatting
const digest = formatDigest(
  [{symbol:'BTCUSDT',timeframe:'1h',side:'LONG',strategy:'pump',name:'Volume pump',entry:104000,stop:102000},
   {symbol:'ETHUSDT',timeframe:'1h',side:'SHORT',strategy:'smc',name:'SMC',entry:3300,stop:3360}],
  {});
ok('digest has both', digest.includes('BTCUSDT')&&digest.includes('ETHUSDT'));
ok('digest disclaims', digest.includes('Not financial advice'));
const many = Array.from({length:200},(_,i)=>({symbol:'TESTUSDT',timeframe:'1h',side:'LONG',strategy:'pump',name:'n'.repeat(30),entry:1,stop:0.9}));
const long = formatDigest(many,{});
ok('digest capped', long.length<=3900, `len=${long.length}`);
ok('digest notes truncation', long.includes('more in the terminal'), long.slice(-120).replace(/\n/g,' '));

// 5. formatSignal
const fs = formatSignal({symbol:'BTCUSDT',side:'SHORT',timeframe:'4h',strategy:'ict',name:'ICT sweep',entry:104000,stop:105000,takeProfit1:101000,takeProfit2:99000,rr1:3,rr2:5,confirmations:['a','b','c','d','e']});
ok('formatSignal arrow+fields', fs.includes('▼')&&fs.includes('BTCUSDT')&&fs.includes('TP1')&&fs.includes('R:R 3.0 / 5.0'));
ok('formatSignal caps confirmations', (fs.match(/^· /gm)||[]).length===4, String((fs.match(/^· /gm)||[]).length));

// 6. selectNewSignals filters
const sig=[{id:'a',strategy:'pump',side:'LONG',rr1:2},{id:'b',strategy:'smc',side:'SHORT',rr1:0.5},{id:'c',strategy:'pump',side:'LONG',rr1:3}];
ok('select dedupes', selectNewSignals(sig,new Set(['a'])).length===2);
ok('select minR', selectNewSignals(sig,new Set(),{minR:1.5}).length===2);
ok('select side', selectNewSignals(sig,new Set(),{side:'SHORT'}).length===1);
ok('select strategies', selectNewSignals(sig,new Set(),{strategies:['pump']}).length===2);
ok('select drops id-less', selectNewSignals([{strategy:'x'}],new Set()).length===0);

// 7. notifier delivery + failure isolation
const calls=[];
const nf = createNotifier({fetchImpl: async (u,b)=>{calls.push([u,b]); if(u.includes('telegram')) return {ok:false,status:401,text:async()=>'unauthorized'}; return {ok:true};},
  telegramToken:'T', telegramChatId:'C', discordWebhook:'https://discord/x'});
const d = await nf.deliver('hello');
ok('telegram failure recorded', d.telegram.ok===false && /401/.test(d.telegram.error));
ok('discord success recorded', d.discord.ok===true);
ok('both attempted', calls.length===2);
const noCh = createNotifier({fetchImpl: async()=>({ok:true})});
const d2 = await noCh.deliver('x');
ok('no channels => empty result', Object.keys(d2).length===0);

// 8. metrics
const rows2=[{status:'WIN',realized_r:2},{status:'LOSS',realized_r:-1},{status:'WIN',realized_r:1.5},{status:'OPEN',realized_r:null}];
const mt = metrics(rows2);
ok('metrics decided', mt.decided===3, JSON.stringify(mt));
ok('metrics winRate', Math.abs(mt.winRate-66.666)<0.01);
ok('metrics avgR', Math.abs(mt.averageR-0.8333)<0.01);
ok('metrics PF', Math.abs(mt.profitFactor-3.5)<0.01);
ok('metrics totalR', Math.abs(mt.totalR-2.5)<0.001);
ok('metrics maxDD', mt.maxDrawdownR>0, String(mt.maxDrawdownR));


/* end-to-end: scan -> ledger -> one digest per channel -> dedupe on rescan */
function seededCandles(seed,count=400){let x=seed,rand=()=>((x=(x*1664525+1013904223)>>>0)/4294967296),price=100,out=[];for(let i=0;i<count;i++){const drift=i<80?.02:i<130?-.01:.005;price=Math.max(2,price+drift+(rand()-.52)*2);const open=price-(rand()-.5)*.35;out.push({time:1796000000000+i*3600000,open,high:Math.max(price,open)+rand()*.2,low:Math.min(price,open)-rand()*.2,close:price,vol:100})}return out}
const pumpBars=seededCandles(1);
{const resistance=Math.max(...pumpBars.slice(-21,-1).map(x=>x.high)),close=resistance*1.02,open=close-(close-resistance)*2;
 pumpBars[pumpBars.length-1]={time:pumpBars[pumpBars.length-1].time,open,high:close+.05,low:open-.05,close,vol:10000};
 /* one still-forming bar, which the server must drop */
 pumpBars.push({...pumpBars[pumpBars.length-1],time:pumpBars[pumpBars.length-1].time+3600000,vol:50});}
const e2eFetch=async(url)=>{
  const daily=/interval=1d/.test(url);
  const d=daily?pumpBars.filter((_,i)=>i%24===0):pumpBars;
  return {ok:true,json:async()=>d.map(c=>[c.time,String(c.open),String(c.high),String(c.low),String(c.close),String(c.vol)])};
};
const sent=[];
const notifier={deliver:async t=>{sent.push(t);return{telegram:{ok:true},discord:{ok:true}}},channels:{telegram:{ready:true},discord:{ready:true}}};
const ledgerRows=[];
const ledger={settle:async()=>0,upsertOpen:async s=>{ledgerRows.push(...s);return s.length}};
const first=await runScan({symbols:['BTCUSDT'],options:{minQuoteVolume:0},notifier,deliveryStore:{alreadySent:async()=>new Set(),record:async()=>true},ledger,fetchImpl:e2eFetch});
ok('e2e finds setups', first.signals>=1, `${first.signals}`);
ok('e2e writes the ledger', ledgerRows.length===first.signals, `${ledgerRows.length} rows`);
ok('e2e sends one digest covering both channels', sent.length===1, `${sent.length} message(s)`);
ok('e2e digest names the asset', sent[0] && sent[0].includes('BTCUSDT'));
ok('e2e digest disclaims', sent[0] && sent[0].includes('Not financial advice'));
ok('e2e assigns stable ids', ledgerRows.every(r=>typeof r.id==='string'&&r.id.includes('|')));
const second=await runScan({symbols:['BTCUSDT'],options:{minQuoteVolume:0},notifier,deliveryStore:{alreadySent:async ids=>new Set(ids),record:async()=>true},ledger,fetchImpl:e2eFetch});
ok('e2e rescan does not re-alert', second.alerted===0 && /already delivered/.test(second.skipped||''), second.skipped);
ok('e2e rescan sent nothing new', sent.length===1, `${sent.length}`);
const dryLedgerCalls = { settle: 0, upsert: 0 };
const dryLedger = { settle: async () => { dryLedgerCalls.settle++; return 0; }, upsertOpen: async () => { dryLedgerCalls.upsert++; return 0; } };
const dry=await runScan({symbols:['BTCUSDT'],options:{minQuoteVolume:0},notifier,deliveryStore:{alreadySent:async()=>new Set(),record:async()=>true},ledger:dryLedger,dryRun:true,fetchImpl:e2eFetch});
ok('e2e dry run previews without sending', !!dry.preview && sent.length===1, `preview=${!!dry.preview} sent=${sent.length}`);
ok('e2e dry run skips ledger writes', dryLedgerCalls.settle===0 && dryLedgerCalls.upsert===0, JSON.stringify(dryLedgerCalls));

// 9. Regression: chronological maxDrawdownR (-1R then +6R => 1R drawdown, not 6R)
const ddChron = metrics([
  { status: 'WIN', realized_r: 6, signal_time: 2000 },
  { status: 'LOSS', realized_r: -1, signal_time: 1000 },
]);
ok('metrics maxDrawdownR uses chronological running peak', ddChron.maxDrawdownR === 1, `got ${ddChron.maxDrawdownR}`);

// 10. Regression: per-channel delivery dedupe & unique report.alerted count + closed-candle settle
let settledCandleCount = 0;
const settleLedger = {
  settle: async (_sym, bars) => { settledCandleCount = bars.length; return 0; },
  upsertOpen: async s => s.length,
};
const sentPerChannel = { telegram: new Set(), discord: new Set() };
let runIdx = 0;
const flakyNotifier = {
  channels: { telegram: { ready: true }, discord: { ready: true } },
  deliver: async (_text, only = ['telegram', 'discord']) => {
    runIdx++;
    const out = {};
    for (const ch of only) {
      if (ch === 'discord' && runIdx === 1) out[ch] = { ok: false, error: '500' };
      else out[ch] = { ok: true };
    }
    return out;
  },
};
const perChStore = {
  alreadySent: async (ids, ch) => new Set(ids.filter(id => sentPerChannel[ch]?.has(id))),
  record: async (id, ch) => { sentPerChannel[ch]?.add(id); return true; },
};
const r1 = await runScan({ symbols: ['BTCUSDT'], options: { minQuoteVolume: 0 }, notifier: flakyNotifier, deliveryStore: perChStore, ledger: settleLedger, fetchImpl: e2eFetch });
ok('settle uses closed candles only (drops forming bar)', settledCandleCount === pumpBars.length - 1, `settled=${settledCandleCount} total=${pumpBars.length}`);
ok('alerted counts unique signals (not double-counted per channel)', r1.alerted === r1.signals, `alerted=${r1.alerted} signals=${r1.signals}`);
const r2 = await runScan({ symbols: ['BTCUSDT'], options: { minQuoteVolume: 0 }, notifier: flakyNotifier, deliveryStore: perChStore, ledger: settleLedger, fetchImpl: e2eFetch });
ok('per-channel dedupe retries failed discord channel on run 2', r2.alerted === r2.signals && sentPerChannel.discord.size === r1.signals, `r2.alerted=${r2.alerted} discord=${sentPerChannel.discord.size}`);

console.log(fails? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails?1:0);
