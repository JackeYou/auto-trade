(function (root, factory) {
  const api = factory(root.TrendScanner || require('./trend-scanner.js'), root.AutoPortfolio || require('./auto-portfolio.js'));
  if (typeof module === 'object') module.exports = api;
  root.AutoMarket = api;
})(globalThis, function (scanner, P) {
  'use strict';
  const now = () => Date.now() / 1000;
  const number = x => (typeof x === 'number' || (typeof x === 'string' && x.trim() !== '')) ? Number(x) : NaN;
  const positive = x => Number.isFinite(x) && x > 0;
  const fresh = (t, at) => positive(t) && t <= at + 1 && at - t <= 20;
  const request = (kind, path, params, signal) => scanner.marketRequest(kind, path, params, signal);
  async function exchangeTime(signal) {
    const t = number((await request('um','time',null,signal)).serverTime)/1000;
    if (!positive(t) || Math.abs(now() - t) > 20) throw Error('交易所时间与浏览器相差超过 20 秒');
    return t;
  }
  async function fxFor(quoteAsset, signal) {
    if (quoteAsset === 'USDT') return {fx: 1, fxTime: now()};
    for (const inverse of [false,true]) {
      const symbol = inverse ? 'USDT'+quoteAsset : quoteAsset+'USDT';
      let data;
      try { data = await request('spot','aggTrades',{symbol,limit:1},signal); }
      catch (e) { if (!inverse && e.message.includes('HTTP 400')) continue; throw e; }
      const r = data?.[0], price = number(r?.p), time = number(r?.T)/1000;
      if (positive(price) && fresh(time, now())) return {fx: inverse ? 1/price : price, fxTime: time};
    }
    throw Error(quoteAsset+' 缺少可验证的 USDT 即期折算价');
  }
  function tape(asset, intervals, book, premium, fx) {
    if(!book || !premium || !fx || fx.error) throw Error(fx?.error || '缺少本轮合约盘口或资金费');
    const at = now(), bid = number(book.bidPrice), ask = number(book.askPrice), mark = number(premium.markPrice);
    const bookTime = number(book.time)/1000, fundingTime = number(premium.time)/1000, nextFunding = number(premium.nextFundingTime)/1000;
    if (book.symbol !== asset.symbol || premium.symbol !== asset.symbol || !positive(bid) || !positive(ask) || ask < bid ||
        !positive(mark) || !fresh(bookTime,at) || !fresh(fundingTime,at) || !(nextFunding>at)) throw Error('盘口或资金费时间异常、过期');
    const fundingInterval = (intervals.get(asset.symbol) ?? 8)*3600;
    if (!positive(fundingInterval) || nextFunding-at > fundingInterval + 65) throw Error('资金费周期与交易所时钟不一致');
    return {...fx, quote:{assetId:asset.id,symbol:asset.symbol,bid,ask,mark,time:bookTime}, fundingTime,nextFunding,fundingInterval};
  }
  async function entryTapes(assets, signal) {
    const rates=await intervals(signal), result=new Map();
    const currencies=[...new Set(assets.map(a=>a.quote))], fx=new Map();
    for(const currency of currencies){
      try { fx.set(currency,await fxFor(currency,signal)); }
      catch(e){ if(e.name==='AbortError'||e.name==='RateLimitError')throw e; fx.set(currency,{error:e.message}); }
    }
    const single=assets.length===1, query=single?{symbol:assets[0].symbol}:null;
    const [books,premiums]=await Promise.all([request('um','ticker/bookTicker',query,signal),request('um','premiumIndex',query,signal)]);
    const bySymbol=data=>new Map((single?[data]:data).map(r=>[r.symbol,r]));
    const prices=bySymbol(books), marks=bySymbol(premiums);
    for(const a of assets){
      try { result.set(a.id,tape(a,rates,prices.get(a.symbol),marks.get(a.symbol),fx.get(a.quote))); }
      catch(e){ result.set(a.id,{error:e.message}); }
    }
    return result;
  }
  async function intervals(signal) {
    const data = await request('um','fundingInfo',null,signal);
    if (!Array.isArray(data) || data.some(r=>!r.symbol || !positive(number(r.fundingIntervalHours)))) throw Error('资金费周期目录缺失');
    return new Map(data.map(r => [r.symbol,number(r.fundingIntervalHours)]));
  }
  async function partialTrades(asset, after, end, signal) {
    const from = Math.floor(after*1000)+1, until = end*1000-1;
    if (from>until) return [];
    const trades = [];
    let next = null;
    for (let page = 0; page < 30; page++) {
      const params = next === null ? {startTime:from,endTime:until} : {fromId:next};
      const batch = await request('um','aggTrades',{symbol:asset.symbol,...params,limit:1000},signal);
      if (!Array.isArray(batch) || batch.some(t => !Number.isSafeInteger(t.a) || !positive(number(t.p)) || !positive(number(t.T)))) throw Error('逐笔成交记录无效');
      if (next !== null && batch.length && batch[0].a !== next) throw Error('逐笔成交历史断档');
      if (batch.some((t,i)=>i && (t.a!==batch[i-1].a+1 || t.T<batch[i-1].T))) throw Error('逐笔成交顺序异常');
      for (const t of batch) if (t.T>=from && t.T<=until) trades.push({time:t.T/1000,price:number(t.p)});
      if (batch.length<1000 || batch.at(-1).T>until) return trades;
      next=batch.at(-1).a+1;
    }
    throw Error('建仓分钟逐笔成交分页未覆盖完整');
  }
  async function priceBatch(lot, cutoff, signal) {
    const from = P.minuteAt(lot.priceThrough), end = Math.min(cutoff, from+499*60);
    if (end<=from) return {bars:[],partial:null};
    const data = await request('um','klines',{symbol:lot.asset.symbol,interval:'1m',startTime:from*1000,endTime:end*1000-1,limit:499},signal);
    if (!Array.isArray(data)) throw Error('保护行情响应无效');
    const bars=[];
    for(const r of data){
      const openTime=(from+bars.length*60)*1000;
      if(!Array.isArray(r) || r[0]!==openTime || r[6]!==openTime+59999 || openTime>=end*1000)break;
      try{
        const [bar]=scanner.closedBars([r],end,60);
        if(!bar)break;
        bars.push(bar);
      }catch{break;}
    }
    if(!bars.length)throw Error('保护行情未覆盖完整，保留上次可验证仓位');
    const b = bars[0], p = lot.account.position;
    const ambiguous = lot.priceThrough>from && (p.side===1 ? b.low<=p.stop : b.high>=p.stop);
    const partial = ambiguous ? await partialTrades(lot.asset,lot.priceThrough,from+60,signal) : null;
    return {bars,partial,incomplete:bars.length!==(end-from)/60};
  }
  async function fundingBatch(lot, target, signal) {
    const through = Math.min(target,lot.fundingThrough+86400*7), start = Math.floor(lot.fundingThrough*1000)+1;
    if (start>Math.floor(through*1000)) return {rows:[],through};
    // Settlement timestamps may follow the scheduled boundary by milliseconds.
    // A later published row proves that a gap exit at the boundary preceded it.
    const until = Math.min(now(),through+60);
    const data = await request('um','fundingRate',{symbol:lot.asset.symbol,startTime:start,endTime:Math.floor(until*1000),limit:200},signal);
    if (!Array.isArray(data) || data.length>=200 || data.some((r,i) => r.symbol!==lot.asset.symbol ||
        !positive(number(r.fundingTime)) || (i && r.fundingTime<=data[i-1].fundingTime) ||
        !Number.isFinite(number(r.fundingRate)) || !positive(number(r.markPrice)))) throw Error('资金费或结算标记价不完整');
    const rows=data.map(r=>({assetId:lot.asset.id,time:r.fundingTime/1000,rate:number(r.fundingRate),markPrice:number(r.markPrice)}));
    return {through,rows:rows.filter(r=>r.time<=through),following:rows.find(r=>r.time>through)};
  }
  async function exitQuotes(assets,signal) {
    const query=assets.length===1?{symbol:assets[0].symbol}:null;
    const [books,marks]=await Promise.all([request('um','ticker/bookTicker',query,signal),request('um','premiumIndex',query,signal)]);
    const index=data=>new Map((Array.isArray(data)?data:[data]).map(r=>[r.symbol,r]));
    const byBook=index(books),byMark=index(marks),result=new Map();
    for(const a of assets){
      const b=byBook.get(a.symbol),m=byMark.get(a.symbol);
      if(!b || !m || !fresh(number(m.time)/1000,now())){result.set(a.id,{error:'退出标记价缺失或过期'});continue;}
      result.set(a.id,{quote:{assetId:a.id,symbol:a.symbol,time:number(b.time)/1000,bid:number(b.bidPrice),ask:number(b.askPrice),mark:number(m.markPrice)}});
    }
    return result;
  }
  async function midnightMark(lot,day,signal){
    const rows=await request('um','klines',{symbol:lot.asset.symbol,interval:'1m',startTime:(day-60)*1000,endTime:day*1000-1,limit:1},signal);
    const [b]=scanner.closedBars(rows,day,60);
    if(b?.time!==day-60)throw Error('日初估值所需的最后一分钟缺失');
    return {day,price:b.close};
  }
  return {exchangeTime, entryTapes, exitQuotes, priceBatch, fundingBatch, partialTrades, midnightMark};
});
