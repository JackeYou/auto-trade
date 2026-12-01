(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PaperEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const VERSION = 1;
  const periods = {'1m':60,'5m':300,'15m':900,'1h':3600,'4h':14400,'1d':86400,'1w':604800};
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const clone = value => JSON.parse(JSON.stringify(value));
  const sum = values => values.reduce((a,b) => a+b,0);
  const positive = value => finite(value) && value > 0;
  const action = (side, opening) => opening ? (side===1?'openLong':'openShort') : (side===1?'closeLong':'closeShort');
  function configFor(input={}) {
    const c = {capital:10000,fee:.0005,slip:.0005,riskPerTrade:.005,atrMultiple:3,
      allowLong:true,allowShort:true,maxExposure:1,assetId:'UM:BTCUSDT',period:'1d',
      quoteMaxAge:20,executionWindowSeconds:120,...input};
    c.barSeconds = input.barSeconds ?? periods[c.period];
    c.requiresFunding = input.requiresFunding ?? String(c.assetId).startsWith('UM:');
    if (!['capital','riskPerTrade','atrMultiple','maxExposure','barSeconds','quoteMaxAge','executionWindowSeconds'].every(k=>positive(c[k])) ||
        c.riskPerTrade>1 || c.maxExposure>1 || !['fee','slip'].every(k=>finite(c[k])&&c[k]>=0&&c[k]<.1) ||
        typeof c.assetId!=='string' || !c.assetId || typeof c.period!=='string' ||
        !['allowLong','allowShort','requiresFunding'].every(k=>typeof c[k]==='boolean')) throw Error('模拟盘参数无效。');
    return c;
  }
  function create(config, now=Date.now()/1000) {
    if (!positive(now)) throw Error('模拟盘开始时间无效。');
    const c=configFor(config);
    return {schema:VERSION,config:c,startedAt:now,updatedAt:now,lastDecisionTime:now,decisionTimes:{[c.assetId]:now},lastExitTime:now,
      lastFundingTime:now,lastFundingByAsset:{[c.assetId]:now},lastQuoteTime:null,lastPrice:null,balance:c.capital,equity:c.capital,
      unrealized:0,realized:0,fees:0,funding:0,position:null,orders:[],trades:[],fundingApplied:[],
      sequence:0,status:'paused',lastAction:null,reason:'模拟账户已建立，等待启动后下一根收盘信号。',
      quality:{fundingComplete:!c.requiresFunding,fundingEstimated:false,quoteFresh:false,observationGap:0},
      decision:null};
  }
  function restore(raw) {
    let s;
    try { s=typeof raw==='string'?JSON.parse(raw):clone(raw); } catch (_) { throw Error('模拟账户记录无法读取。'); }
    if (!s || s.schema!==VERSION || !s.config) throw Error('模拟账户版本不兼容。');
    s.config=configFor(s.config);
    const legacyAsset=s.config.assetId;
    const validAsset=value=>typeof value==='string'&&value.length>0&&value.trim()===value;
    // Version 1 originally stored a single symbol. Attribute its old records
    // before any rotation, and retain that attribution forever afterward.
    if(Array.isArray(s.fundingApplied))s.fundingApplied=s.fundingApplied.map(value=>finite(value)?legacyAsset+':'+value:value);
    if(s.lastFundingByAsset===undefined)s.lastFundingByAsset={[legacyAsset]:s.lastFundingTime};
    if(s.decisionTimes===undefined)s.decisionTimes={[legacyAsset]:s.lastDecisionTime};
    if(s.lastExitTime===undefined)s.lastExitTime=Math.max(s.startedAt,...(Array.isArray(s.trades)?s.trades.map(t=>t?.exitTime):[]));
    if(s.position&&s.position.assetId===undefined)s.position.assetId=legacyAsset;
    for(const records of [s.orders,s.trades])if(Array.isArray(records))for(const row of records)if(row&&row.assetId===undefined)row.assetId=legacyAsset;
    if (!['startedAt','updatedAt','lastDecisionTime','lastFundingTime','balance','equity','unrealized','realized','fees','funding','sequence'].every(k=>finite(s[k])) ||
        s.startedAt<=0 || s.updatedAt<s.startedAt || s.lastDecisionTime<s.startedAt || s.lastFundingTime<s.startedAt ||
        !Number.isInteger(s.sequence) || s.sequence<0 || s.fees<0 || !s.quality ||
        !Array.isArray(s.orders) || !Array.isArray(s.trades) || !Array.isArray(s.fundingApplied) ||
        !s.fundingApplied.every(value=>{
          if(typeof value!=='string')return false;
          const split=value.lastIndexOf(':');
          return split>0&&validAsset(value.slice(0,split))&&positive(Number(value.slice(split+1)));
        }) || !s.lastFundingByAsset || typeof s.lastFundingByAsset!=='object' || Array.isArray(s.lastFundingByAsset) ||
        !Object.entries(s.lastFundingByAsset).every(([asset,time])=>validAsset(asset)&&finite(time)&&time>=s.startedAt) ||
        !s.decisionTimes || typeof s.decisionTimes!=='object' || Array.isArray(s.decisionTimes) ||
        !Object.entries(s.decisionTimes).every(([asset,time])=>validAsset(asset)&&finite(time)&&time>=s.startedAt) ||
        !finite(s.lastExitTime)||s.lastExitTime<s.startedAt||s.lastExitTime>s.updatedAt) throw Error('模拟账户记录包含无效数值。');
    s.decisionTimes[legacyAsset]=Math.max(s.decisionTimes[legacyAsset]??s.startedAt,s.lastDecisionTime);
    s.lastFundingByAsset[legacyAsset]=Math.max(s.lastFundingByAsset[legacyAsset]??s.startedAt,s.lastFundingTime);
    if (s.position && (!validAsset(s.position.assetId) || s.position.assetId!==legacyAsset || ![-1,1].includes(s.position.side) ||
        !['quantity','entryPrice','entryTime','stop','extreme'].every(k=>positive(s.position[k])) ||
        !['entryFee','funding'].every(k=>finite(s.position[k])) || s.position.entryFee<0)) throw Error('模拟持仓记录无效。');
    const ids = new Set();
    for (const order of s.orders) {
      if (!order || !validAsset(order.assetId) || typeof order.id!=='string' || ids.has(order.id) ||
          !['openLong','closeLong','openShort','closeShort'].includes(order.action) || order.status!=='filled' ||
          !['time','price','quantity'].every(k=>positive(order[k])) || !finite(order.fee) || order.fee<0 ||
          (order.pnl!==undefined&&!finite(order.pnl))) throw Error('模拟成交记录无效。');
      ids.add(order.id);
    }
    for (const trade of s.trades) if (!trade || !validAsset(trade.assetId) || ![-1,1].includes(trade.side) ||
      !['quantity','entryPrice','exitPrice','entryTime','exitTime'].every(k=>positive(trade[k])) ||
      trade.exitTime<trade.entryTime || !['fees','funding','netPnl'].every(k=>finite(trade[k]))) throw Error('模拟交易账本无效。');
    return s;
  }
  function switchAsset(previous,assetId,now=Date.now()/1000,{allowCurrentSignal=false}={}) {
    const s=restore(previous);
    if(!positive(now)||now<s.updatedAt)throw Error('模拟盘切换时间不能倒退。');
    if(s.position)throw Error('已有模拟持仓，平仓后才能切换标的。');
    const isPerpetual=typeof assetId==='string'&&assetId.startsWith('UM:');
    const symbol=isPerpetual?assetId.slice(3):assetId;
    if(typeof symbol!=='string'||!/^([^\s:]+)(USDT|USDC)$/.test(symbol))throw Error('模拟轮换仅支持 USDT / USDC 线性永续和现货，不支持币本位结算。');
    if(assetId===s.config.assetId)return s;
    // A scan may finish shortly after a new candle closes. Preserve the real
    // account cutoff; never relabel an old signal with the switching time.
    // allowCurrentSignal is accepted for callers, but never bypasses this rule.
    void allowCurrentSignal;
    s.lastFundingByAsset[s.config.assetId]=s.lastFundingTime;
    s.decisionTimes[s.config.assetId]=s.lastDecisionTime;
    s.config=configFor({...s.config,assetId,requiresFunding:isPerpetual,allowShort:isPerpetual&&s.config.allowShort});
    s.lastFundingTime=s.lastFundingByAsset[assetId]??now;
    s.lastFundingByAsset[assetId]=s.lastFundingTime;
    s.lastDecisionTime=Math.max(s.startedAt,s.lastExitTime,s.decisionTimes[assetId]??s.startedAt);
    s.decisionTimes[assetId]=s.lastDecisionTime;
    s.lastQuoteTime=null;s.lastPrice=null;s.decision=null;s.lastAction=null;
    s.unrealized=0;s.equity=s.balance;s.updatedAt=now;
    s.quality={...s.quality,fundingComplete:!isPerpetual,quoteFresh:false,observationGap:0};
    s.status='paused';s.reason='已切换至 '+assetId+'，等待新鲜报价和有效收盘信号。';
    return s;
  }
  function step(previous, input={}) {
    const s=restore(previous), c=s.config, now=input.now ?? Date.now()/1000;
    if (!positive(now) || now<s.updatedAt) throw Error('模拟盘时间不能倒退。');
    const finish=()=>{s.decisionTimes[c.assetId]=s.lastDecisionTime;return s;};
    const q=input.quote;
    const fresh=!!q && positive(q.bid)&&positive(q.ask)&&q.bid<=q.ask&&positive(q.time)&&q.time<=now+5&&
      now-q.time<=c.quoteMaxAge&&(q.mark===undefined||positive(q.mark));
    const mark=fresh?(q.mark ?? (q.bid+q.ask)/2):s.lastPrice;
    const gap=s.lastQuoteTime===null?0:Math.max(0,now-s.lastQuoteTime);
    s.updatedAt=now;s.quality.quoteFresh=fresh;s.quality.observationGap=gap;
    if (typeof input.fundingComplete==='boolean') s.quality.fundingComplete=input.fundingComplete;
    if (!c.requiresFunding) s.quality.fundingComplete=true;
    if (fresh) {s.lastPrice=mark;s.lastQuoteTime=q.time;}
    const funding=input.funding ?? [];
    if (!Array.isArray(funding) || funding.some(f=>!f||!positive(f.time)||!finite(f.rate)||
      (f.assetId!==undefined&&(typeof f.assetId!=='string'||!f.assetId||f.assetId.trim()!==f.assetId))||
      (f.markPrice!==undefined&&!positive(f.markPrice)))) throw Error('模拟资金费记录无效。');
    const applied=new Set(s.fundingApplied);
    for (const event of [...funding].sort((a,b)=>a.time-b.time)) {
      const assetId=event.assetId??c.assetId,key=assetId+':'+event.time;
      if (event.time<=s.startedAt||event.time>now||applied.has(key)) continue;
      // Delayed funding data can still be assigned to the position that existed
      // at settlement, even if that position has since closed or reversed.
      const owner=s.position&&s.position.assetId===assetId&&s.position.entryTime<event.time?s.position:
        s.trades.find(t=>t.assetId===assetId&&t.entryTime<event.time&&t.exitTime>=event.time);
      if (owner) {
        const reference=event.markPrice ?? (assetId===c.assetId?mark:null);
        if (!positive(reference)) continue;
        const amount=owner.side*owner.quantity*reference*event.rate;
        owner.funding+=amount;s.balance-=amount;s.funding+=amount;
        if (owner.exitTime) {
          owner.netPnl-=amount;s.realized-=amount;
          const fill=s.orders.find(o=>o.id===owner.exitOrderId);if(fill)fill.pnl-=amount;
        }
        if (event.markPrice===undefined) s.quality.fundingEstimated=true;
      }
      applied.add(key);
      s.lastFundingByAsset[assetId]=Math.max(s.lastFundingByAsset[assetId]??s.startedAt,event.time);
      if(assetId===c.assetId)s.lastFundingTime=Math.max(s.lastFundingTime,event.time);
    }
    s.fundingApplied=[...applied].sort();
    function revalue() {
      s.unrealized=s.position&&positive(mark)?s.position.side*s.position.quantity*(mark-s.position.entryPrice):0;
      s.equity=s.balance+s.unrealized;
    }
    revalue();
    if (!fresh) {s.status='stale';s.reason='实时报价缺失或超过 '+c.quoteMaxAge+' 秒，暂停模拟成交并等待新报价。';return finish();}
    const entries=input.allowEntries!==false;
    s.status=entries?'running':'paused';
    s.reason=s.position?'继续持仓，保护线正在监测。':'等待启动后的新收盘信号。';
    function fill(side, opening, quantity, reason, decisionTime) {
      const buying=opening?side===1:side===-1;
      const reference=buying?q.ask:q.bid;
      const price=reference*(buying?1+c.slip:1-c.slip),fee=quantity*price*c.fee;
      const order={id:'paper:'+s.startedAt+':'+(++s.sequence),assetId:c.assetId,action:action(side,opening),status:'filled',
        time:now,price,reference,quantity,fee,reason,decisionTime:decisionTime??null,
        spread:q.ask-q.bid,slippage:Math.abs(price-reference)*quantity,observationGap:gap};
      s.orders.push(order);s.fees+=fee;s.lastAction=order.action;s.balance-=fee;
      return order;
    }
    function close(reason, decisionTime) {
      if(!s.position)return;
      const p=s.position, order=fill(p.side,false,p.quantity,reason,decisionTime);
      const gross=p.side*p.quantity*(order.price-p.entryPrice),net=gross-p.entryFee-order.fee-p.funding;
      s.balance+=gross;s.realized+=net;order.pnl=net;
      s.trades.push({assetId:p.assetId,side:p.side,quantity:p.quantity,entryPrice:p.entryPrice,exitPrice:order.price,
        entryTime:p.entryTime,exitTime:now,fees:p.entryFee+order.fee,funding:p.funding,
        netPnl:net,exitOrderId:order.id,entryReason:p.reason,exitReason:reason});
      s.position=null;s.lastExitTime=now;s.reason=reason;revalue();
    }
    let stopped=false;
    if(s.position && (s.position.side===1?q.bid<=s.position.stop:q.ask>=s.position.stop)) {
      close((gap>c.quoteMaxAge?'恢复报价已越过保护线，按当前报价模拟平仓':'实时报价触及保护线，按当前报价模拟平仓'));
      stopped=true;s.lastDecisionTime=Math.max(s.lastDecisionTime,now);
    }
    if(input.manualClose) {
      if(s.position) close('手动模拟平仓');
      else s.reason=stopped?s.reason:'当前空仓，无需平仓。';
      s.lastDecisionTime=Math.max(s.lastDecisionTime,now);
      revalue();return finish();
    }
    const d=input.decision;
    if (d && (!positive(d.time)||![-1,0,1].includes(d.side??0)||typeof d.exit!=='boolean'||
      typeof d.canOpen!=='boolean'||(d.atr!==undefined&&!positive(d.atr))||
      (d.stop!==undefined&&d.stop!==null&&!positive(d.stop)))) throw Error('模拟盘决策输入无效。');
    if(d && d.time>s.lastDecisionTime && d.time<=now) {
      s.lastDecisionTime=d.time;
      const side=d.side??0, timely=now-d.time<=c.executionWindowSeconds;
      s.decision={time:d.time,side,exit:d.exit,canOpen:d.canOpen,timely,reason:String(d.reason||'')};
      if(s.position && d.exit) close(d.reason||'收盘趋势退出',d.time);
      if(s.position && !d.exit) {
        const p=s.position;
        p.extreme=p.side===1?Math.max(p.extreme,q.bid):Math.min(p.extreme,q.ask);
        const proposed=positive(d.stop)?d.stop:positive(d.atr)?p.extreme-p.side*c.atrMultiple*d.atr:null;
        if(positive(proposed))p.stop=p.side===1?Math.max(p.stop,proposed):Math.min(p.stop,proposed);
        if(p.side===1?q.bid<=p.stop:q.ask>=p.stop){close('收盘更新后的保护线已越过当前价格',d.time);stopped=true;s.lastDecisionTime=Math.max(s.lastDecisionTime,now);}
      }
      if(!s.position && side && !stopped) {
        if(!entries) s.reason='已暂停新开仓，继续监测已有仓位保护。';
        else if(!timely) s.reason='收盘信号已超过 '+c.executionWindowSeconds+' 秒，跳过补单，等待下一根收盘。';
        else if(!d.canOpen) s.reason=d.reason||'开仓门槛未通过，保持空仓。';
        else if(!s.quality.fundingComplete) s.reason='历史或实时资金费数据不完整，暂停新增模拟仓位。';
        else if((side===1&&!c.allowLong)||(side===-1&&!c.allowShort)) s.reason='该模拟账户未启用此方向。';
        else if(!positive(d.atr)||s.equity<=0) s.reason='ATR 或账户权益不足，无法计算风险仓位。';
        else {
          const ref=side===1?q.ask:q.bid,entry=ref*(1+side*c.slip),distance=c.atrMultiple*d.atr;
          const stop=entry-side*distance;
          if(!positive(stop))s.reason='保护线无效，跳过开仓。';
          else if(side===1?q.bid<=stop:q.ask>=stop)s.reason='当前买卖价差已越过拟设保护线，跳过开仓。';
          else {
            const expectedExit=stop*(1-side*c.slip);
            // At the protective stop, price loss plus both commissions must fit
            // the planned risk budget. Bid/ask spread is already in entry ref.
            const riskPerUnit=distance+Math.abs(expectedExit-stop)+(entry+expectedExit)*c.fee;
            const budget=s.equity*c.riskPerTrade;
            const quantity=Math.min(budget/riskPerUnit,s.equity*c.maxExposure/(entry*(1+c.fee)));
            if(positive(quantity)) {
              const order=fill(side,true,quantity,d.reason||'新收盘信号通过，按当前盘口模拟开仓',d.time);
              s.position={assetId:c.assetId,side,quantity,entryPrice:order.price,entryTime:now,stop,extreme:side===1?q.bid:q.ask,
                entryFee:order.fee,funding:0,reason:order.reason,riskBudget:budget,plannedRisk:quantity*riskPerUnit};
              s.reason=order.reason;revalue();
            }
          }
        }
      } else if(!s.position&&!side&&!stopped) s.reason=d.reason||'新收盘信号未形成方向，保持空仓。';
    }
    if(s.position) s.position.extreme=s.position.side===1?Math.max(s.position.extreme,q.bid):Math.min(s.position.extreme,q.ask);
    if(!s.quality.fundingComplete&&!s.position&&!s.orders.some(o=>o.time===now))s.reason='资金费数据不完整，等待补齐后再新增模拟仓位。';
    revalue();return finish();
  }
  return Object.freeze({create,step,restore,switchAsset,version:VERSION});
});
