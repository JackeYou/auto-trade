(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.TrendEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const defaults = Object.freeze({capital:10000,riskPerTrade:.005,maxExposure:1,
    fee:.001,slip:.0005,fast:20,slow:50,breakout:20,atrPeriod:14,atrMultiple:3,
    exitConfirm:2,minSamples:12,requirePositiveExpectancy:false,startIndex:0,
    allowLong:true,allowShort:true});
  const mean = xs => xs.length ? xs.reduce((a,b) => a+b,0)/xs.length : 0;
  const finite = x => typeof x === 'number' && Number.isFinite(x);

  function optionsFor(input) {
    const o = {...defaults,...input};
    for (const key of ['capital','riskPerTrade','maxExposure','atrMultiple']) {
      if (!finite(o[key]) || o[key] <= 0) throw Error(key+' 必须是正数。');
    }
    if (o.riskPerTrade > 1 || o.maxExposure > 1) throw Error('风险比例和名义仓位上限不能超过 100%。');
    for (const key of ['fee','slip']) {
      if (!finite(o[key]) || o[key] < 0 || o[key] >= .1) throw Error(key+' 必须介于 0 和 10% 之间。');
    }
    for (const key of ['fast','slow','breakout','atrPeriod','exitConfirm','minSamples']) {
      if (!Number.isInteger(o[key]) || o[key] < (key === 'exitConfirm' ? 1 : 2)) throw Error(key+' 必须是有效正整数。');
    }
    if (o.fast >= o.slow) throw Error('快线周期必须小于慢线周期。');
    if (!Number.isInteger(o.startIndex) || o.startIndex < 0) throw Error('startIndex 必须是非负整数。');
    if (o.asOf !== undefined && !finite(o.asOf)) throw Error('截止时间无效。');
    if (o.barSeconds !== undefined && (!finite(o.barSeconds) || o.barSeconds <= 0)) throw Error('K 线间隔无效。');
    return o;
  }

  function validateBars(input, o) {
    if (!Array.isArray(input)) throw Error('需要 K 线数组。');
    const bars = input.filter(b => o.asOf === undefined ||
      (finite(b.closeTime) ? b.closeTime <= o.asOf : finite(o.barSeconds) && b.time+o.barSeconds <= o.asOf));
    let previous = -Infinity;
    for (const b of bars) {
      if (!b || !['time','open','high','low','close','volume'].every(k => finite(b[k])) ||
          b.time <= previous || b.low <= 0 || b.high < b.low || b.volume < 0 ||
          b.open < b.low || b.open > b.high || b.close < b.low || b.close > b.high) {
        throw Error('K 线必须按时间递增，且价格、成交量为有效数值。');
      }
      previous = b.time;
    }
    if (bars.length < Math.max(o.slow,o.atrPeriod,o.breakout)+2) throw Error('完整 K 线不足以计算趋势，请增加历史范围。');
    if (o.startIndex >= bars.length-1) throw Error('回测区间至少需要两根完整 K 线。');
    return bars;
  }

  function ema(values, period) {
    const out = Array(values.length).fill(null), alpha = 2/(period+1);
    if (values.length < period) return out;
    out[period-1] = mean(values.slice(0,period));
    for (let i=period; i<values.length; i++) out[i] = alpha*values[i]+(1-alpha)*out[i-1];
    return out;
  }

  function indicators(bars, o) {
    const close = bars.map(b=>b.close), fast=ema(close,o.fast), slow=ema(close,o.slow);
    const atr=Array(bars.length).fill(null), high=Array(bars.length).fill(null), low=Array(bars.length).fill(null);
    const volumeRatio=Array(bars.length).fill(null), tr=bars.map((b,i)=> i ?
      Math.max(b.high-b.low,Math.abs(b.high-bars[i-1].close),Math.abs(b.low-bars[i-1].close)) : b.high-b.low);
    atr[o.atrPeriod-1] = mean(tr.slice(0,o.atrPeriod));
    for (let i=o.atrPeriod; i<bars.length; i++) atr[i] = (atr[i-1]*(o.atrPeriod-1)+tr[i])/o.atrPeriod;
    for (let i=0; i<bars.length; i++) {
      if (i>=o.breakout) {
        const past = bars.slice(i-o.breakout,i);
        high[i] = Math.max(...past.map(b=>b.high)); low[i] = Math.min(...past.map(b=>b.low));
      }
      if (i>=20) {
        const average = mean(bars.slice(i-20,i).map(b=>b.volume));
        volumeRatio[i] = average > 0 ? bars[i].volume/average : null;
      }
    }
    return {fast,slow,atr,high,low,volumeRatio};
  }

  function featureAt(bars, ind, i) {
    const a=ind.atr[i], strength=a>0 ? Math.abs(ind.fast[i]-ind.slow[i])/a : 0;
    const volatility=a/bars[i].close;
    return {volumeRatio:ind.volumeRatio[i],trendStrength:strength,volatility,
      volumeBucket:ind.volumeRatio[i] == null ? 'missing' : ind.volumeRatio[i] >= 1.2 ? 'expanded' : 'normal',
      trendBucket:strength >= 1 ? 'strong' : 'moderate',
      volatilityBucket:finite(volatility) ? (volatility>=.02?'high':'normal') : 'missing'};
  }

  function probability(trades, side, feature, minSamples, beforeIndex=Infinity) {
    const pool=trades.filter(t=>t.side===side && t.exitIndex<beforeIndex);
    const similar=pool.filter(t=>t.features.volumeBucket===feature.volumeBucket &&
      t.features.trendBucket===feature.trendBucket && t.features.volatilityBucket===feature.volatilityBucket);
    const sample=similar.length>=minSamples ? similar : pool;
    const n=sample.length, won=sample.filter(t=>t.netReturn>0), lost=sample.filter(t=>t.netReturn<=0);
    const wins=won.length, known=n>=minSamples, p=n ? wins/n : null;
    const z=1.959963984540054, den=n ? 1+z*z/n : 1;
    const center=n ? (p+z*z/(2*n))/den : null;
    const radius=n ? z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/den : null;
    const avgWin=mean(won.map(t=>t.netReturn)), avgLoss=-mean(lost.map(t=>t.netReturn));
    const avgCost=mean(sample.map(t=>t.costReturn)), grossExpectation=mean(sample.map(t=>t.grossReturn));
    const grossWins=sample.filter(t=>t.grossReturn>0), grossLosses=sample.filter(t=>t.grossReturn<=0);
    return {known,n,wins,p:known ? p : null,low:known ? Math.max(0,center-radius) : null,
      high:known ? Math.min(1,center+radius) : null,avgWin,avgLoss,avgCost,
      expectancy:known ? mean(sample.map(t=>t.netReturn)) : null,
      grossExpectation:known ? grossExpectation : null,netExpectation:known ? grossExpectation-avgCost : null,
      grossP:known ? grossWins.length/n : null,avgGrossWin:mean(grossWins.map(t=>t.grossReturn)),
      avgGrossLoss:-mean(grossLosses.map(t=>t.grossReturn)),
      method:similar.length>=minSamples ? '同方向、量能、趋势强度及波动分组相同的已结束交易' : '同方向全部已结束交易（量能、趋势及波动匹配样本不足）',
      featureDefinition:'量比 1.2、均线差/ATR 1、ATR/价格 2% 为固定分组边界；波动分组随 K 线周期变化，不跨周期合并样本',
      posteriorMean:known ? (wins+1)/(n+2) : null,
      posteriorVariance:known ? (wins+1)*(n-wins+1)/((n+2)*(n+2)*(n+3)) : null,
      prior:{alpha:1,beta:1},minSamples,costBasis:'avgWin / avgLoss 已扣手续费、滑点与已提供资金费；avgCost 仅披露，不再次扣除',
      limitation:'历史条件样本估计，未经独立概率校准；不代表未来保证'};
  }

  function run(input, inputOptions={}) {
    const o=optionsFor(inputOptions), bars=validateBars(input,o), ind=indicators(bars,o);
    const first=Math.max(o.startIndex,Math.max(o.slow,o.atrPeriod,o.breakout)-1);
    const fills=[], trades=[], equity=[], stopSeries=[], decisions=[], warnings=[];
    // An ungated shadow strategy supplies causal evidence even while the
    // probability-gated strategy abstains. No future completed trade is used.
    const reference=o.requirePositiveExpectancy ? run(bars,{...o,requirePositiveExpectancy:false}) : null;
    const evidenceTrades=()=>reference ? reference.trades : trades;
    const funding=(o.funding||[]).map(f=>({...f})).sort((a,b)=>a.time-b.time);
    if (funding.some(f=>!finite(f.time)||!finite(f.rate)||(f.markPrice!==undefined && (!finite(f.markPrice)||f.markPrice<=0)))) throw Error('资金费记录无效。');
    let fundingCursor=0, balance=o.capital, position=null, pending=null, peak=o.capital,maxDrawdown=0;
    let totalFees=0,totalFunding=0,totalSlippage=0, latest=null, fundingApproximate=false;
    const firstPrice=bars[first].open, benchmarkQuantity=o.capital/(firstPrice*(1+o.slip)*(1+o.fee));
    const markValue=price=>balance+(position ? position.side*position.quantity*(price-position.entryPrice) : 0);
    const actionFor=(side,open)=>open ? (side===1?'openLong':'openShort') : (side===1?'closeLong':'closeShort');

    function chargeFunding(until, price, approximation=false) {
      while (fundingCursor<funding.length && funding[fundingCursor].time<=until) {
        const event=funding[fundingCursor++];
        if (!position || event.time<=position.entryTime) continue;
        const amount=position.side*position.quantity*(event.markPrice||price)*event.rate;
        balance-=amount; position.funding+=amount; totalFunding+=amount;
        if (approximation) fundingApproximate=true;
      }
    }

    function close(i, rawPrice, reason, signalIndex=null) {
      if (!position) return;
      const p=position, price=rawPrice*(1-p.side*o.slip), fee=p.quantity*price*o.fee;
      const slippage=p.quantity*Math.abs(price-rawPrice), pricePnl=p.side*p.quantity*(price-p.entryPrice);
      const grossPnl=p.side*p.quantity*(rawPrice-p.entryRaw), costs=p.entryFee+fee+p.entrySlippage+slippage+p.funding;
      const netPnl=pricePnl-p.entryFee-fee-p.funding;
      balance+=pricePnl-fee; totalFees+=fee; totalSlippage+=slippage;
      const trade={side:p.side,entryIndex:p.entryIndex,exitIndex:i,entryTime:p.entryTime,exitTime:bars[i].time,
        entryPrice:p.entryPrice,exitPrice:price,quantity:p.quantity,entryNotional:p.notional,
        grossPnl,netPnl,fees:p.entryFee+fee,funding:p.funding,slippage:p.entrySlippage+slippage,
        grossReturn:grossPnl/p.notional,costReturn:costs/p.notional,netReturn:netPnl/p.notional,
        features:p.features,entryReason:p.reason,exitReason:reason};
      trades.push(trade);
      fills.push({time:bars[i].time,index:i,action:actionFor(p.side,false),side:p.side,price,quantity:p.quantity,fee,
        reason,pnl:netPnl,signalIndex,signalTime:signalIndex===null?null:bars[signalIndex].time});
      position=null;
    }

    function open(i, intent) {
      if (position || balance<=0) return;
      const side=intent.side, rawPrice=bars[i].open, price=rawPrice*(1+side*o.slip);
      const distance=o.atrMultiple*intent.atr;
      if (!(distance>0) || (side===1 && price-distance<=0)) return;
      // Include entry and estimated stop-exit fees and slippage in planned risk.
      const riskPerUnit=distance+price*(2*o.fee+2*o.slip);
      const quantity=Math.min(balance*o.riskPerTrade/riskPerUnit,balance*o.maxExposure/(price*(1+o.fee)));
      if (!(quantity>0)) return;
      const fee=quantity*price*o.fee, slippage=quantity*Math.abs(price-rawPrice);
      balance-=fee;totalFees+=fee;totalSlippage+=slippage;
      position={side,quantity,entryPrice:price,entryRaw:rawPrice,entryIndex:i,entryTime:bars[i].time,
        entryFee:fee,entrySlippage:slippage,notional:quantity*price,funding:0,
        stop:price-side*distance,extreme:price,features:intent.features,reason:intent.reason};
      fills.push({time:bars[i].time,index:i,action:actionFor(side,true),side,price,quantity,fee,
        reason:intent.reason,signalIndex:intent.signalIndex,signalTime:bars[intent.signalIndex].time});
    }

    for (let i=first; i<bars.length; i++) {
      const b=bars[i], nextTime=i+1<bars.length ? bars[i+1].time : b.time+(o.barSeconds||
        (i>0 ? b.time-bars[i-1].time : 86400));
      chargeFunding(b.time,b.open);
      let stopped=false;
      if (position && (position.side===1 ? b.open<=position.stop : b.open>=position.stop)) {
        close(i,b.open,'跳空越过保护线，按开盘可成交价退出'); stopped=true;
      }
      if (pending) {
        if (pending.exit && position) close(i,b.open,pending.exitReason,pending.signalIndex);
        if (pending.side && !stopped) open(i,pending);
      }
      pending=null;
      const activeStop=position ? position.stop : null, activeSide=position ? position.side : 0;
      const stopHit=position && (position.side===1 ? b.low<=position.stop : b.high>=position.stop);
      // Intrabar event order is unavailable in OHLC. Funding uses the bar's
      // pre-exit exposure; this approximation is disclosed whenever applicable.
      chargeFunding(nextTime-0.000001,b.close,!!stopHit);
      if (stopHit) { close(i,position.stop,'价格触及已生效的 ATR 保护线'); stopped=true; }
      stopSeries.push({time:b.time,value:activeStop,stop:activeStop,side:activeSide});
      const value=markValue(b.close);peak=Math.max(peak,value);maxDrawdown=Math.max(maxDrawdown,1-value/peak);
      equity.push({time:b.time,value,benchmark:benchmarkQuantity*b.close});
      const ready=finite(ind.fast[i])&&finite(ind.slow[i])&&finite(ind.atr[i])&&ind.atr[i]>0&&finite(ind.high[i]);
      const features=featureAt(bars,ind,i), probs={long:probability(evidenceTrades(),1,features,o.minSamples,i),short:probability(evidenceTrades(),-1,features,o.minSamples,i)};
      const longSignal=ready&&o.allowLong&&ind.fast[i]>ind.slow[i]&&b.close>ind.high[i];
      const shortSignal=ready&&o.allowShort&&ind.fast[i]<ind.slow[i]&&b.close<ind.low[i];
      let candidate=longSignal?1:shortSignal?-1:0;
      const candidateProbability=candidate===1?probs.long:probs.short;
      let blocked='';
      if (candidate && o.requirePositiveExpectancy && (!candidateProbability.known || candidateProbability.expectancy<=0)) {
        blocked=candidateProbability.known?'历史条件样本净期望不为正':'已结束样本不足，概率过滤暂不允许开仓';candidate=0;
      }
      let exit=false, exitReason='';
      if (position) {
        const p=position;
        const confirmations=i-o.exitConfirm+1>=0 && Array.from({length:o.exitConfirm},(_,j)=>i-j)
          .every(j=>finite(ind.fast[j]) && (p.side===1 ? bars[j].close<ind.fast[j] : bars[j].close>ind.fast[j]));
        p.extreme=p.side===1?Math.max(p.extreme,b.high):Math.min(p.extreme,b.low);
        const proposed=p.extreme-p.side*o.atrMultiple*ind.atr[i];
        p.stop=p.side===1?Math.max(p.stop,proposed):Math.min(p.stop,proposed);
        const beyond=p.side===1?b.close<=p.stop:b.close>=p.stop;
        exit=confirmations||beyond;
        exitReason=beyond?'收盘已越过新保护线，下一可成交时刻退出':confirmations?
          '连续 '+o.exitConfirm+' 根收盘穿过 EMA'+o.fast+'，趋势退出':'';
        if (exit) pending={exit:true,exitReason,signalIndex:i};
      }
      if (candidate && (!position || (exit && candidate!==position.side)) && value>0) {
        pending={...(pending||{}),side:candidate,atr:ind.atr[i],features,signalIndex:i,
          reason:(candidate===1?'多头':'空头')+'趋势与此前 '+o.breakout+' 根价格突破同时成立'};
      }
      const canEntry=!!pending?.side, canReverse=!!(position&&pending?.side&&position.side!==pending.side);
      const pendingName=pending?.side ? (pending.exit ? (pending.side===1?'reverseLong':'reverseShort') : actionFor(pending.side,true)) : pending?.exit ? actionFor(position.side,false):null;
      const explanation=blocked || (pending?.exit?exitReason:pending?.reason) || (position?'未触发退出，继续持有':'没有完整入场信号，保持空仓');
      latest={position:position?(position.side===1?'long':'short'):'flat',quantity:position?.quantity||0,
        entryPrice:position?.entryPrice||null,stop:position?.stop||null,reason:explanation,pending:pendingName,
        pendingSide:pending?.side||0,asOf:b.time,features,signals:{long:longSignal,short:shortSignal},
        questions:{entry:{allowed:canEntry,text:canEntry?pending.reason:blocked||'等待完整趋势与突破条件'},
          hold:{allowed:!!position&&!exit,text:position?(exit?'退出已触发，不再继续持有':'趋势退出及保护线未触发，继续持有'):'当前空仓，无需持有'},
          exit:{allowed:exit||stopped,text:exit?exitReason:stopped?'本根已执行保护性退出':position?'等待保护线或连续收盘穿线触发':'当前空仓，无持仓可平'},
          reverse:{allowed:canReverse,text:canReverse?'先平原仓并确认，再独立开反向仓':'尚未同时满足退出与反向入场条件'}},
        probability:probs[(pending?.side||position?.side|| (ind.fast[i]>=ind.slow[i]?1:-1))===1?'long':'short']};
      decisions.push({time:b.time,index:i,pending:pendingName,longSignal,shortSignal,probability:latest.probability,reason:explanation});
      if (value<=0) { warnings.push('账户权益已耗尽，后续停止新增仓位。'); }
    }
    const ending=equity.at(-1).value, netProfit=ending-o.capital;
    const won=trades.filter(t=>t.netPnl>0), lost=trades.filter(t=>t.netPnl<0);
    const sum=xs=>xs.reduce((a,b)=>a+b,0), subgroup=side=>{
      const group=trades.filter(t=>t.side===side);return {closed:group.length,wins:group.filter(t=>t.netPnl>0).length,netProfit:sum(group.map(t=>t.netPnl))};
    };
    const finalFeatures=featureAt(bars,ind,bars.length-1);
    const probs={long:probability(evidenceTrades(),1,finalFeatures,o.minSamples,bars.length-1),short:probability(evidenceTrades(),-1,finalFeatures,o.minSamples,bars.length-1)};
    if (!funding.length) warnings.push('未提供历史资金费记录，结果未计资金费。');
    warnings.push('不模拟保证金清算，名义仓位最多为权益的 1 倍；净值与回撤按 K 线收盘估值。');
    if (fundingApproximate) warnings.push('止损所在 K 线内的资金费先后顺序不可由 OHLC 确定，按该根退出前仓位估算；需更细行情复核。');
    warnings.push('历史样本胜率未经独立校准，不能视为未来获利保证。基本面与当前快照不会倒灌历史回测。');
    return {version:1,options:o,capital:o.capital,from:bars[first].time,to:bars.at(-1).time,
      equity,fills,trades,stopSeries,decisions,indicators:ind,current:latest,probability:probs,
      evidenceSource:reference?'无概率门槛的影子基线，仅使用决策之前已结束交易':'本策略决策之前已结束交易',
      stats:{netReturn:ending/o.capital-1,netProfit,maxDrawdown,closed:trades.length,wins:won.length,
        winRate:trades.length?won.length/trades.length:null,
        profitFactor:lost.length?sum(won.map(t=>t.netPnl))/-sum(lost.map(t=>t.netPnl)):won.length?Infinity:null,
        totalFees,totalFunding,totalSlippage,long:subgroup(1),short:subgroup(-1),endingEquity:ending,
        unrealizedPnl:position?position.side*position.quantity*(bars.at(-1).close-position.entryPrice):0},
      warnings:[...new Set(warnings)]};
  }
  return Object.freeze({run,defaults,ema,probability});
});
