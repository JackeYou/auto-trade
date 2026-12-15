(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PaperEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  const VERSION=1,MAX_QUOTE_AGE=20,MAX_EXECUTION_WINDOW=120;
  const executionLimit=c=>c.portfolioBatch===true?600:MAX_EXECUTION_WINDOW;
  const engine=()=>root.TrendEngine||(typeof module==='object'&&module.exports?require('./trend-engine.js'):null);
  const periods={'1m':60,'5m':300,'15m':900,'1h':3600,'4h':14400,'1d':86400,'1w':604800};
  const finite=x=>typeof x==='number'&&Number.isFinite(x);
  const positive=x=>finite(x)&&x>0;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const validAsset=x=>typeof x==='string'&&x.length>0&&x.trim()===x;
  const symbolFor=id=>id.startsWith('UM:')?id.slice(3):id;
  const action=(side,opening)=>opening?(side===1?'openLong':'openShort'):(side===1?'closeLong':'closeShort');

  function configFor(input={}) {
    const c={capital:10000,fee:.0005,slip:.0005,riskPerTrade:.005,atrMultiple:3,allowLong:true,allowShort:true,
      maxExposure:1,assetId:'UM:BTCUSDT',period:'1d',quoteMaxAge:MAX_QUOTE_AGE,executionWindowSeconds:MAX_EXECUTION_WINDOW,
      minProbability:.6,evidenceMode:'technical',requireStrategySnapshot:false,...input,...engine().formulaOptionsFor(input)};
    c.barSeconds=input.barSeconds??periods[c.period];
    const linear=c.assetId?.startsWith?.('UM:')&&typeof c.linearQuote==='string'&&/^[A-Z0-9]+$/.test(c.linearQuote)&&
      symbolFor(c.assetId).endsWith(c.linearQuote)&&symbolFor(c.assetId).length>c.linearQuote.length&&!/[\s:]/.test(symbolFor(c.assetId));
    if(!validAsset(c.assetId)||(!linear&&!/^([^\s:]+)(USDT|USDC)$/.test(symbolFor(c.assetId)))||!periods[c.period])throw Error('模拟账户标的或周期不受支持。');
    const perpetual=c.assetId.startsWith('UM:');
    c.requiresFunding=perpetual||input.requiresFunding===true;
    if(!perpetual)c.allowShort=false;
    c.requirePositiveExpectancy=true;
    if(!['capital','riskPerTrade','atrMultiple','maxExposure','barSeconds','quoteMaxAge','executionWindowSeconds'].every(k=>positive(c[k]))||
        c.quoteMaxAge>MAX_QUOTE_AGE||c.executionWindowSeconds>executionLimit(c)||c.riskPerTrade>1||c.maxExposure>1||
        !['fee','slip'].every(k=>finite(c[k])&&c[k]>=0&&c[k]<.1)||!finite(c.minProbability)||c.minProbability<0||c.minProbability>1||
        !['combined','technical'].includes(c.evidenceMode)||!['allowLong','allowShort','requireStrategySnapshot'].every(k=>typeof c[k]==='boolean')){
      throw Error('模拟盘参数无效。');
    }
    // Bare decisions are retained only for legacy low-level execution fixtures.
    // An explicit positive floor always requires the shared strategy proof.
    if(c.minAgreement>0)c.requireStrategySnapshot=true;
    return c;
  }

  function create(config,now=Date.now()/1000) {
    if(!positive(now))throw Error('模拟盘开始时间无效。');
    const c=configFor(config);
    return {schema:VERSION,config:c,startedAt:now,updatedAt:now,entryAfter:now,needsResume:false,lastDecisionTime:now,
      decisionTimes:{[c.assetId]:now},lastExitTime:now,lastFundingTime:now,lastFundingByAsset:{[c.assetId]:now},
      lastQuoteTime:null,lastPrice:null,balance:c.capital,equity:c.capital,unrealized:0,realized:0,fees:0,funding:0,
      position:null,orders:[],trades:[],fundingApplied:[],sequence:0,status:'paused',lastAction:null,
      reason:'模拟账户已建立，等待启动后下一根收盘信号。',
      quality:{fundingComplete:!c.requiresFunding,fundingEstimated:false,quoteFresh:false,observationGap:0},decision:null};
  }

  function restore(raw) {
    let s;
    try{s=typeof raw==='string'?JSON.parse(raw):clone(raw);}catch(_){throw Error('模拟账户记录无法读取。');}
    if(!s||s.schema!==VERSION||!s.config)throw Error('模拟账户版本不兼容。');
    const windowLimit=executionLimit(s.config);
    const legacy=s.config.minProbability===undefined||s.config.evidenceMode===undefined||s.config.executionWindowSeconds>windowLimit||
      engine().formulaKeys.some(key=>s.config[key]===undefined);
    s.config=configFor({...s.config,...(s.config.executionWindowSeconds>windowLimit?{executionWindowSeconds:windowLimit}:{})});
    if(legacy){
      s.needsResume=true;s.status='paused';s.decision=null;
      s.reason='旧账户已更新入场规则，保留账本和持仓保护。请显式继续；新开仓等待下一根收盘。';
    }
    s.needsResume??=false;s.entryAfter??=s.startedAt;
    const asset=s.config.assetId;
    // Preserve attribution, settlement deduplication and decision cutoffs across migration and rotation.
    if(Array.isArray(s.fundingApplied))s.fundingApplied=s.fundingApplied.map(v=>finite(v)?asset+':'+v:v);
    s.lastFundingByAsset??={[asset]:s.lastFundingTime};s.decisionTimes??={[asset]:s.lastDecisionTime};
    if(s.lastExitTime===undefined)s.lastExitTime=(Array.isArray(s.trades)?s.trades:[]).reduce((last,t)=>Math.max(last,t?.exitTime),s.startedAt);
    if(s.position){s.position.assetId??=asset;s.position.closedExtreme??=s.position.entryPrice;s.position.trailAsOf??=null;s.position.entryDecision??=null;}
    for(const records of [s.orders,s.trades])if(Array.isArray(records))for(const row of records)if(row){row.assetId??=asset;row.entryDecision??=null;}
    if(!['startedAt','updatedAt','entryAfter','lastDecisionTime','lastFundingTime','balance','equity','unrealized','realized','fees','funding','sequence'].every(k=>finite(s[k]))||
        s.startedAt<=0||s.updatedAt<s.startedAt||s.lastDecisionTime<s.startedAt||s.lastFundingTime<s.startedAt||s.entryAfter<s.startedAt||
        typeof s.needsResume!=='boolean'||!Number.isInteger(s.sequence)||s.sequence<0||s.fees<0||!s.quality||
        !Array.isArray(s.orders)||!Array.isArray(s.trades)||!Array.isArray(s.fundingApplied)||!s.fundingApplied.every(v=>{
          if(typeof v!=='string')return false;const split=v.lastIndexOf(':');
          return split>0&&validAsset(v.slice(0,split))&&positive(Number(v.slice(split+1)));
        })||![s.lastFundingByAsset,s.decisionTimes].every(map=>map&&typeof map==='object'&&!Array.isArray(map)&&
          Object.entries(map).every(([key,time])=>validAsset(key)&&finite(time)&&time>=s.startedAt))||
        !finite(s.lastExitTime)||s.lastExitTime<s.startedAt||s.lastExitTime>s.updatedAt){
      throw Error('模拟账户记录包含无效数值。');
    }
    s.decisionTimes[asset]=Math.max(s.decisionTimes[asset]??s.startedAt,s.lastDecisionTime);
    s.lastFundingByAsset[asset]=Math.max(s.lastFundingByAsset[asset]??s.startedAt,s.lastFundingTime);
    if(s.position&&(!validAsset(s.position.assetId)||s.position.assetId!==asset||![-1,1].includes(s.position.side)||
        !['quantity','entryPrice','entryTime','stop','extreme','closedExtreme'].every(k=>positive(s.position[k]))||
        !['entryFee','funding'].every(k=>finite(s.position[k]))||s.position.entryFee<0))throw Error('模拟持仓记录无效。');
    const ids=new Set();
    for(const row of s.orders){
      if(!row||!validAsset(row.assetId)||typeof row.id!=='string'||ids.has(row.id)||
          !['openLong','closeLong','openShort','closeShort'].includes(row.action)||row.status!=='filled'||
          !['time','price','quantity'].every(k=>positive(row[k]))||!finite(row.fee)||row.fee<0||
          (row.pnl!==undefined&&!finite(row.pnl)))throw Error('模拟成交记录无效。');
      ids.add(row.id);
    }
    for(const row of s.trades)if(!row||!validAsset(row.assetId)||![-1,1].includes(row.side)||
        !['quantity','entryPrice','exitPrice','entryTime','exitTime'].every(k=>positive(row[k]))||row.exitTime<row.entryTime||
        !['fees','funding','netPnl'].every(k=>finite(row[k])))throw Error('模拟交易账本无效。');
    return s;
  }

  function resume(previous,now=Date.now()/1000){
    const s=restore(previous);
    if(!positive(now)||now<s.updatedAt)throw Error('模拟盘继续时间不能倒退。');
    s.needsResume=false;s.entryAfter=now;s.updatedAt=now;
    s.reason='等待继续之后的新收盘；已有持仓保护继续。';return s;
  }

  function switchAsset(previous,assetId,now=Date.now()/1000,{allowCurrentSignal=false}={}) {
    const s=restore(previous);
    if(!positive(now)||now<s.updatedAt)throw Error('模拟盘切换时间不能倒退。');
    if(s.position)throw Error('已有模拟持仓，平仓后才能切换标的。');
    const isPerpetual=validAsset(assetId)&&assetId.startsWith('UM:');
    if(!validAsset(assetId)||!/^([^\s:]+)(USDT|USDC)$/.test(symbolFor(assetId)))throw Error('模拟轮换仅支持 USDT / USDC 线性永续和现货，不支持币本位结算。');
    if(assetId===s.config.assetId)return s;
    // Account and per-asset cutoffs survive rotation. A switch never relabels a signal timestamp.
    void allowCurrentSignal;
    s.lastFundingByAsset[s.config.assetId]=s.lastFundingTime;s.decisionTimes[s.config.assetId]=s.lastDecisionTime;
    s.config=configFor({...s.config,assetId,requiresFunding:isPerpetual,allowShort:isPerpetual&&s.config.allowShort});
    s.lastFundingTime=s.lastFundingByAsset[assetId]??now;s.lastFundingByAsset[assetId]=s.lastFundingTime;
    s.lastDecisionTime=Math.max(s.startedAt,s.lastExitTime,s.decisionTimes[assetId]??s.startedAt);
    s.decisionTimes[assetId]=s.lastDecisionTime;
    s.lastQuoteTime=null;s.lastPrice=null;s.decision=null;s.lastAction=null;s.unrealized=0;s.equity=s.balance;s.updatedAt=now;
    s.quality={...s.quality,fundingComplete:!isPerpetual,quoteFresh:false,observationGap:0};
    s.status='paused';s.reason='已切换至 '+assetId+'，等待新鲜报价和有效收盘信号。';return s;
  }

  function step(previous,input={}) {
    const s=restore(previous),c=s.config,now=input.now??Date.now()/1000;
    if(!positive(now)||now<s.updatedAt)throw Error('模拟盘时间不能倒退。');
    const finish=()=>{s.decisionTimes[c.assetId]=s.lastDecisionTime;return s;};
    const q=input.quote;
    const fresh=!!q&&q.symbol===symbolFor(c.assetId)&&(q.assetId===undefined||q.assetId===c.assetId)&&
      positive(q.bid)&&positive(q.ask)&&q.bid<=q.ask&&positive(q.time)&&q.time<=now&&now-q.time<=c.quoteMaxAge&&
      (s.lastQuoteTime===null||q.time>=s.lastQuoteTime)&&(q.mark===undefined||positive(q.mark));
    const mid=fresh?(q.bid/2+q.ask/2):null,mark=fresh?(q.mark??mid):s.lastPrice;
    const gap=s.lastQuoteTime===null?0:Math.max(0,now-s.lastQuoteTime);
    s.updatedAt=now;s.quality.quoteFresh=fresh;s.quality.observationGap=gap;
    if(typeof input.fundingComplete==='boolean')s.quality.fundingComplete=input.fundingComplete;
    if(!c.requiresFunding)s.quality.fundingComplete=true;
    if(fresh){s.lastPrice=mark;s.lastQuoteTime=q.time;}
    const funding=input.funding??[];
    if(!Array.isArray(funding)||funding.some(f=>!f||!positive(f.time)||!finite(f.rate)||(f.assetId!==undefined&&!validAsset(f.assetId))||
        (f.availableAt!==undefined&&(!finite(f.availableAt)||f.availableAt<f.time))||
        (f.markPrice!==undefined&&!positive(f.markPrice))))throw Error('模拟资金费记录无效。');
    const applied=new Set(s.fundingApplied);
    for(const f of [...funding].sort((a,b)=>a.time-b.time)){
      const assetId=f.assetId??c.assetId,key=assetId+':'+f.time;
      if(f.time<=s.startedAt||(f.availableAt??f.time)>now||applied.has(key))continue;
      // Delayed public funding follows the exposure at settlement, not the current symbol or side.
      const owner=s.position&&s.position.assetId===assetId&&s.position.entryTime<f.time?s.position:
        s.trades.find(t=>t.assetId===assetId&&t.entryTime<f.time&&t.exitTime>=f.time);
      if(owner){
        const reference=f.markPrice??(assetId===c.assetId?mark:null);
        if(!positive(reference))continue;
        const amount=owner.side*owner.quantity*reference*f.rate;
        owner.funding+=amount;s.balance-=amount;s.funding+=amount;
        if(owner.exitTime){
          owner.netPnl-=amount;s.realized-=amount;
          if(finite(owner.netReturn))owner.netReturn=owner.netPnl/(owner.entryPrice*owner.quantity);
          if(finite(owner.costs)){owner.costs+=amount;owner.costReturn=owner.costs/(owner.entryPrice*owner.quantity);}
          const fill=s.orders.find(row=>row.id===owner.exitOrderId);
          if(fill){fill.pnl-=amount;if(finite(fill.costs))fill.costs+=amount;}
        }
        if(f.markPrice===undefined)s.quality.fundingEstimated=true;
      }
      applied.add(key);s.lastFundingByAsset[assetId]=Math.max(s.lastFundingByAsset[assetId]??s.startedAt,f.time);
      if(assetId===c.assetId)s.lastFundingTime=Math.max(s.lastFundingTime,f.time);
    }
    s.fundingApplied=[...applied].sort();
    function revalue(){
      s.unrealized=s.position&&positive(mark)?s.position.side*s.position.quantity*(mark-s.position.entryPrice):0;
      s.equity=s.balance+s.unrealized;
    }
    revalue();
    if(!fresh){s.status='stale';s.reason='实时报价缺失、与账户不符或超过 '+c.quoteMaxAge+' 秒，暂停模拟成交。';return finish();}
    const entries=input.allowEntries!==false&&!s.needsResume;
    s.status=entries?'running':'paused';
    s.reason=s.position?'继续持仓，保护线正在监测。':s.needsResume?'旧账户已迁移，请显式继续并等待下一根收盘。':'等待启动后的新收盘信号。';
    function fill(side,opening,quantity,reason,decisionSnapshot,entryDecision,decisionTime){
      const buying=opening?side===1:side===-1,reference=buying?q.ask:q.bid;
      const price=reference*(buying?1+c.slip:1-c.slip),fee=quantity*price*c.fee;
      const slippage=Math.abs(price-reference)*quantity,spreadCost=Math.abs(reference-mid)*quantity,executionCosts=fee+slippage+spreadCost;
      const row={id:'paper:'+s.startedAt+':'+(++s.sequence),assetId:c.assetId,action:action(side,opening),status:'filled',
        time:now,quoteTime:q.time,price,reference,quantity,fee,reason,decisionTime:decisionTime??null,
        spread:q.ask-q.bid,spreadCost,slippage,executionCosts,costs:executionCosts,observationGap:gap,decisionSnapshot,entryDecision};
      s.orders.push(row);s.fees+=fee;s.lastAction=row.action;s.balance-=fee;return row;
    }
    function close(reason,d=null){
      const p=s.position;if(!p)return;
      const order=fill(p.side,false,p.quantity,reason,d?.decisionSnapshot??null,p.entryDecision,d?.time);
      const pricePnl=p.side*p.quantity*(order.price-p.entryPrice),fees=p.entryFee+order.fee,netPnl=pricePnl-fees-p.funding;
      const entryNotional=p.quantity*p.entryPrice,complete=positive(p.entryMid)&&finite(p.entrySlippage)&&finite(p.entrySpreadCost);
      const grossPnl=complete?p.side*p.quantity*(mid-p.entryMid):null,slippage=complete?p.entrySlippage+order.slippage:null;
      const spreadCost=complete?p.entrySpreadCost+order.spreadCost:null,costs=complete?fees+p.funding+slippage+spreadCost:null;
      s.balance+=pricePnl;s.realized+=netPnl;order.pnl=netPnl;order.costs=costs;
      s.trades.push({assetId:p.assetId,side:p.side,quantity:p.quantity,entryPrice:p.entryPrice,exitPrice:order.price,
        entryTime:p.entryTime,exitTime:now,entryNotional,fees,funding:p.funding,slippage,spreadCost,costs,grossPnl,netPnl,
        grossReturn:complete?grossPnl/entryNotional:null,costReturn:complete?costs/entryNotional:null,netReturn:netPnl/entryNotional,
        costComplete:complete&&s.quality.fundingComplete,exitOrderId:order.id,entryReason:p.reason,exitReason:reason,
        entryDecision:p.entryDecision,exitDecision:d?.decisionSnapshot??null});
      s.position=null;s.lastExitTime=now;s.reason=reason;revalue();
    }
    function breached(p){return p.side===1?q.bid<=p.stop:q.ask>=p.stop;}
    let stopped=false;
    if(s.position&&breached(s.position)){
      close(gap>c.quoteMaxAge?'恢复报价已越过保护线，按当前报价模拟平仓':'实时报价触及保护线，按当前报价模拟平仓');
      stopped=true;s.lastDecisionTime=Math.max(s.lastDecisionTime,now);
    }
    if(input.manualClose){
      if(s.position)close('手动模拟平仓');
      else if(!stopped)s.reason='当前空仓，无需平仓。';
      s.lastDecisionTime=Math.max(s.lastDecisionTime,now);revalue();return finish();
    }
    const d=input.decision;
    if(d&&(!positive(d.time)||![-1,0,1].includes(d.side??0)||typeof d.exit!=='boolean'||typeof d.canOpen!=='boolean'||
        (d.atr!=null&&!positive(d.atr))||(d.stop!=null&&!positive(d.stop))))throw Error('模拟盘决策输入无效。');
    if(d&&d.time>s.lastDecisionTime&&d.time<=now){
      const matched=(d.assetId===undefined||d.assetId===c.assetId)&&(d.period===undefined||d.period===c.period);
      if(!matched){s.reason='决策标的或周期与账户不符，不执行。';return finish();}
      if(q.time<d.time){s.reason='等待不早于收盘信号时间的买卖报价。';return finish();}
      const snapshot=d.decisionSnapshot??null;
      if(c.requireStrategySnapshot){
        const api=engine(),matchesPolicy=snapshot&&snapshot.time===d.time&&snapshot.assetId===c.assetId&&snapshot.period===c.period&&
          snapshot.minAgreement===c.minAgreement&&snapshot.minProbability===c.minProbability&&snapshot.evidenceMode===c.evidenceMode&&snapshot.strategyVersion===api.strategyVersion&&
          snapshot.configHash===api.configHashFor(c)&&api.formulaKeys.every(key=>snapshot.formula?.[key]===c[key]);
        if(!matchesPolicy){s.reason='收盘决策与当前账户的固定策略配置不符，不执行；盘口保护仍有效。';return finish();}
      }
      s.lastDecisionTime=d.time;
      const side=d.side??0,priorSide=s.position?.side??0,timely=now-d.time<=c.executionWindowSeconds;
      // Admission checks apply only to new exposure, never to a valid exit or stop.
      const proved=!c.requireStrategySnapshot||!!(snapshot.canOpen===true&&snapshot.side===side&&snapshot.costComplete===true&&
        finite(snapshot.pNet)&&snapshot.pNet>c.minProbability&&positive(snapshot.expectancy)&&
        snapshot.agreement?.minAgreement===c.minAgreement&&engine().passesAgreement(snapshot.agreement,side,c.minAgreement));
      s.decision={time:d.time,side,exit:d.exit,canOpen:d.canOpen,timely,reason:String(d.reason??''),decisionSnapshot:snapshot};
      if(s.position&&d.exit)close(d.exitReason||d.reason||'收盘趋势退出',d);
      if(s.position&&!d.exit){
        const p=s.position;
        if(positive(d.extreme))p.closedExtreme=p.side===1?Math.max(p.closedExtreme,d.extreme):Math.min(p.closedExtreme,d.extreme);
        if(finite(d.trailAsOf))p.trailAsOf=Math.max(p.trailAsOf??p.entryTime,d.trailAsOf);
        if(positive(d.stop))p.stop=p.side===1?Math.max(p.stop,d.stop):Math.min(p.stop,d.stop);
        if(breached(p)){
          close('收盘更新后的保护线已越过当前价格',d);stopped=true;s.lastDecisionTime=Math.max(s.lastDecisionTime,now);
        }
      }
      if(!s.position&&side&&!stopped){
        if(priorSide===side||(!priorSide&&d.time<=s.lastExitTime))s.reason='退出后等待新的独立入场信号。';
        else if(!entries)s.reason='已暂停新开仓，继续监测已有仓位保护。';
        else if(d.time<=s.entryAfter)s.reason='等待启动或继续后的下一次新收盘，不补历史开仓。';
        else if(!timely)s.reason='收盘信号已超过 '+c.executionWindowSeconds+' 秒，跳过补单，等待下一根收盘。';
        else if(!d.canOpen||!proved)s.reason=d.canOpen?'未收到匹配账户参数的共享决策快照，保持空仓。':d.entryReason||d.reason||'开仓门槛未通过，保持空仓。';
        else if(!s.quality.fundingComplete)s.reason='实时资金费数据不完整，暂停新增模拟仓位。';
        else if((side===1&&!c.allowLong)||(side===-1&&!c.allowShort))s.reason='该模拟账户未启用此方向。';
        else if(!positive(d.atr)||s.equity<=0)s.reason='ATR 或账户权益不足，无法计算风险仓位。';
        else {
          const ref=side===1?q.ask:q.bid,entry=ref*(1+side*c.slip),distance=c.atrMultiple*d.atr,stop=entry-side*distance;
          if(!positive(stop))s.reason='保护线无效，跳过开仓。';
          else if(side===1?q.bid<=stop:q.ask>=stop)s.reason='当前买卖价差已越过拟设保护线，跳过开仓。';
          else {
            const expectedExit=stop*(1-side*c.slip);
            const riskPerUnit=distance+Math.abs(expectedExit-stop)+(entry+expectedExit)*c.fee;
            // A shared portfolio can cap this fill using its remaining collateral and stop budget.
            const limits=input.portfolioLimits;
            if(limits&&!['risk','notional'].every(k=>finite(limits[k])&&limits[k]>=0))throw Error('组合风险额度无效。');
            const budget=limits?limits.risk:s.equity*c.riskPerTrade;
            const notional=limits?limits.notional:s.equity*c.maxExposure;
            const quantity=Math.min(budget/riskPerUnit,notional/(entry*(1+c.fee)));
            if(positive(quantity)){
              const order=fill(side,true,quantity,d.entryReason||d.reason||'新收盘信号通过，按当前盘口模拟开仓',snapshot,snapshot,d.time);
              s.position={assetId:c.assetId,side,quantity,entryPrice:order.price,entryMid:mid,entryTime:now,
                stop,extreme:side===1?q.bid:q.ask,closedExtreme:order.price,trailAsOf:d.time,entryFee:order.fee,
                entrySlippage:order.slippage,entrySpreadCost:order.spreadCost,entryDecision:snapshot,funding:0,
                reason:order.reason,riskBudget:budget,plannedRisk:quantity*riskPerUnit};
              s.reason=order.reason;revalue();
            }
          }
        }
      }else if(!s.position&&!side&&!stopped&&!priorSide)s.reason=d.reason||'新收盘未形成方向，保持空仓。';
    }
    if(s.position)s.position.extreme=s.position.side===1?Math.max(s.position.extreme,q.bid):Math.min(s.position.extreme,q.ask);
    if(!s.quality.fundingComplete&&!s.position&&!s.orders.some(o=>o.time===now))s.reason='资金费数据不完整，等待补齐后再新增模拟仓位。';
    revalue();return finish();
  }
  return Object.freeze({create,step,restore,resume,switchAsset,version:VERSION});
});
