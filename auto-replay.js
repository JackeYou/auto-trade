(function (root, factory) {
  const api = factory(root.TrendEngine || require('./trend-engine.js'), root.AutoPortfolio || require('./auto-portfolio.js'),root.TrendScanner || require('./trend-scanner.js'));
  if (typeof module === 'object') module.exports = api;
  root.AutoReplay = api;
})(globalThis, function (E, P, scanner) {
  'use strict';
  const START = Date.UTC(2025, 5, 16, 8) / 1000;
  const assets = [
    ['BTC','USDT',420,0], ['ETH','USDT',22,32], ['BTC','USDC',420,0],
    ['SOL','USDT',1.1,0], ['ADA','USDT',0.006,12], ['BTC','USD',420,0]
  ];
  const titles = ['等待回放','扫描六个样本合约','按分数模拟建仓','暂停拦截新信号','跳空止损已入账'];
  function makeRows(prefs, offset) {
    return assets.map(([base,quote,scale,shift]) => {
      const kind = quote === 'USD' ? 'cm' : 'um', symbol = base+quote+(kind==='cm'?'_PERP':'');
      const asset = {id: kind.toUpperCase()+':'+symbol, symbol, base, quote, kind};
      const at=START+offset*3600, price=110*scale, spread=base==='ADA'?.03:.0001;
      const item={asset,volume24h:1000000,batchChecked:true,signalTime:at};
      const indexed=fields=>new Map([[symbol,fields]]);
      const reason=scanner.bulkGate(item,{asOf:at,tickers:indexed({quoteVolume:1000000,volume:10000,closeTime:at*1000}),
        books:indexed({time:at*1000,bidPrice:price*(1-spread/2),askPrice:price*(1+spread/2)}),
        premiums:indexed({time:at*1000,markPrice:price,lastFundingRate:.00005,nextFundingTime:(at+3600)*1000})},prefs.maxSpread/100);
      if(reason)return {...item,status:'prefiltered',side:0,omitted:reason,reason};
      Object.assign(item,{batchPassed:true,triggerChecked:true});
      const n = 2452+offset, start = START-2452*3600;
      const cycle = base==='ETH'?4:base==='SOL'?5:7;
      const wave = i => {
        const phase=i%64;
        let value=100+Math.min(phase,64-phase)*1.1;
        if(Math.floor(i/64)%cycle===1){
          if(phase>=22 && phase<=28)value-=14;
          if(phase>=54 && phase<=60)value+=14;
        }
        return value*scale;
      };
      const bars = Array.from({length:n},(_,i)=>{
        const open=wave(i+shift), close=wave(i+shift+1);
        return {time:start+i*3600,open,high:Math.max(open,close)+0.2*scale,low:Math.min(open,close)-0.2*scale,
          close,volume:100,takerBuyVolume:close>=open?82:18};
      });
      const funding = Array.from({length:Math.ceil(n/8)+2},(_,i)=>({time:start+(i-1)*8*3600,rate:0.00005,markPrice:110*scale}));
      const trigger=E.triggerAt(bars,bars.length-1,P.strategy(prefs));
      if(!trigger.long&&!trigger.short)return {...item,status:'no_signal',side:0,omitted:'未触发收盘条件',reason:'收盘通道未突破'};
      if(kind==='cm'){
        const view=E.technicalAt(bars,bars.length-1,P.strategy(prefs));
        return {...item,priceOnlyDone:true,omitted:'反向仅作价格研究',status:'research_only',side:view.trend.long&&trigger.long?1:view.trend.short&&trigger.short?-1:0,reason:'反向永续，仅观察已收盘价格信号'};
      }
      Object.assign(item,{fullStarted:true,fullDone:true});
      const report = E.prepare(bars,{...P.strategy(prefs),assetId:asset.id,asOf:START+offset*3600,funding,fundingFetched:true});
      const d = E.evaluate(E.contextFor(report),null,report.options);
      return {...item,side:d.side,signalTime:d.time,metrics:{atr:d.atr,formula:d.formula},reason:d.reason,
        decisionSnapshot:d.decisionSnapshot,status:d.canOpen?'candidate':d.side?'blocked':'no_signal'};
    });
  }
  function scan(rows, at) {
    return {phase:'complete',complete:true,total:rows.length,scanned:rows.length,failed:0,universeFailures:[],asOf:at,rows,coverage:scanner.coverage(rows)};
  }
  function create(prefs = P.defaults) {
    const book = P.create('replay'); book.prefs={...prefs};
    return {book,stage:0,now:START-1,rows:[],title:titles[0]};
  }
  function runMinutes(scene, from, until, gap) {
    const book = scene.book;
    for (let i=from; i<until; i++) {
      const at=START+i*60;
      for(const lot of book.lots.filter(P.outstanding)){
        const a=lot.account, p=a.position;
        if(!p) continue;
        const basis=p.entryPrice, previous=a.lastPrice || basis;
        const drift = 0.00019*i + 0.0025*Math.sin(i/3)+0.0018*Math.cos(i/7);
        const exit=gap && lot.asset.base==='BTC' && i===from+2;
        const open=exit?p.stop*(1-p.side*0.008):previous, close=exit?open:basis*(1+p.side*drift);
        P.protect(book,lot,{time:at,open,high:Math.max(open,close)*1.0002,low:Math.min(open,close)*0.9998,close},[]);
        const through=P.fundingTarget(lot);
        const rows=lot.nextFunding<=through?[{assetId:lot.asset.id,time:lot.nextFunding,rate:.0001,markPrice:basis}]:[];
        P.settle(lot,rows,through);
      }
      P.mark(book,at+60-0.001);
    }
  }
  function next(scene) {
    if (scene.stage>=4 || scene.book.emergency) return scene;
    scene.stage++;
    const b=scene.book;
    if (scene.stage===1) {
      scene.rows=makeRows(b.prefs,0);
      P.mark(b,START-1);
    } else if (scene.stage===2) {
      const tapes=new Map();
      for (const row of scene.rows.filter(r=>r.status==='candidate')) {
        const price=row.metrics.formula.close;
        tapes.set(row.asset.id,{fx:1,fxTime:START+1,fundingTime:START+1,nextFunding:START+3600,fundingInterval:8*3600,
          quote:{symbol:row.asset.symbol,time:START+1,bid:price*.99995,ask:price*1.00005,mark:price}});
      }
      P.applyRound(b,scan(scene.rows,START),tapes,{now:START+1,entryAfter:START-10,allowEntries:true});
      runMinutes(scene,0,23,false); scene.now=START+23*60;
    } else if (scene.stage===3) {
      runMinutes(scene,23,60,false);
      const rows=makeRows(b.prefs,1);
      P.applyRound(b,scan(rows,START+3600),new Map(),{now:START+3601,entryAfter:START-10,allowEntries:false});
      scene.now=START+3601;
    } else {
      runMinutes(scene,60,75,true); scene.now=START+75*60;
    }
    scene.title=titles[scene.stage];
    return scene;
  }
  function emergency(scene){
    const b=scene.book,at=++scene.now,first=!b.emergency;
    P.requestEmergency(b,at);
    const open=b.lots.filter(l=>l.account.position);
    for(const [index,l] of open.entries()){
      const mid=l.account.lastPrice??l.account.position.entryPrice;
      const tape=first&&index===open.length-1?{error:'固定场景缺少退出盘口'}:
        {quote:{assetId:l.asset.id,symbol:l.asset.symbol,time:at,bid:mid*.99995,ask:mid*1.00005,mark:mid}};
      P.emergencyExit(b,l,tape,at);
      if(!l.account.position){
        const through=P.fundingTarget(l);
        const rows=l.nextFunding<=through?[{assetId:l.asset.id,time:l.nextFunding,rate:.0001,markPrice:mid}]:[];
        P.settle(l,rows,through);
      }
    }
    P.finishEmergency(b,at);P.mark(b,at);scene.title=b.emergency.completedAt?'紧急停机 · 已全部核实退出':'紧急全平待处理';
  }
  return {START,create,next,emergency};
});
