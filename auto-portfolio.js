(function (root, factory) {
  const api = factory(root.TrendEngine || require('./trend-engine.js'), root.PaperEngine || require('./paper-engine.js'));
  if (typeof module === 'object') module.exports = api;
  root.AutoPortfolio = api;
})(globalThis, function (trend, paper) {
  'use strict';

  const CAPITAL = 10000, HOUR = 3600, SIGNAL_WINDOW = 600;
  const defaults = Object.freeze({slots: 3, risk: 0.5, totalRisk: 1.5, oneSide: 55, perAsset: 30, maxSpread: 0.5, dayLoss: 3});
  const ranges = {slots: [1, 10], risk: [0.05, 5], totalRisk: [0.1, 15], oneSide: [1, 100], perAsset: [1, 100], maxSpread: [0.01, 2], dayLoss: [0.1, 50]};
  const positive = n => Number.isFinite(n) && n > 0;
  const copy = obj => JSON.parse(JSON.stringify(obj));
  const roundAt = time => Math.floor(time / HOUR) * HOUR;
  const minuteAt = time => Math.floor(time / 60) * 60;
  const utcDay = time => Math.floor(time / 86400) * 86400;
  function settings(input) {
    const result = {};
    for (const [name, [min, max]] of Object.entries(ranges)) {
      const n = input[name];
      if (!Number.isFinite(n) || n < min || n > max || (name === 'slots' && !Number.isInteger(n))) throw Error('风险参数超出允许范围');
      result[name] = n;
    }
    if (result.risk > result.totalRisk) throw Error('单笔止损预算不能超过总止损预算');
    return result;
  }
  function strategy(prefs = defaults) {
    return {capital: CAPITAL, period: '1h', barSeconds: HOUR, fee: 0.0005, slip: 0.0003,
      riskPerTrade: prefs.risk / 100, maxExposure: 1, atrMultiple: 3, minProbability: 0.6,
      minSamples: 12, minAgreement: 0.2, evidenceMode: 'technical', allowLong: true, allowShort: true,
      portfolioBatch: true, executionWindowSeconds: SIGNAL_WINDOW};
  }
  function create(mode = 'live') {
    return {version: 1, mode, revision: 0, prefs: {...defaults}, lots: [], curve: [], events: [],
      round: null, lastRound: 0, high: CAPITAL, maxDrawdown: 0, retryAt: 0};
  }
  function restore(raw, mode = 'live') {
    if (raw === null) return create(mode);
    const s = JSON.parse(raw);
    if (s?.version !== 1 || s.mode !== mode || !Number.isSafeInteger(s.revision) || s.revision < 0 ||
        ![s.lots, s.curve, s.events].every(Array.isArray) || !positive(s.high) ||
        ![s.maxDrawdown, s.lastRound, s.retryAt].every(n => Number.isFinite(n) && n >= 0)) throw Error('账本版本或结构无效');
    s.prefs=settings({maxSpread:defaults.maxSpread,dayLoss:defaults.dayLoss,...s.prefs});
    if(s.dayRisk && (!positive(s.dayRisk.day) || !positive(s.dayRisk.openingEquity)))throw Error('日风险基准无效');
    if(s.emergency && (!positive(s.emergency.requestedAt) || !Array.isArray(s.emergency.targets)))throw Error('紧急平仓指令无效');
    for (const lot of s.lots) {
      lot.account = paper.restore(lot.account);
      if (!positive(lot.fx) || !positive(lot.priceThrough) || !positive(lot.fundingThrough) ||
          !positive(lot.nextFunding) || !positive(lot.fundingInterval) || lot.id !== lot.signal?.id ||
          lot.asset?.id !== lot.account.config.assetId) throw Error('持仓账本字段无效');
      if(lot.riskHistoryFrom===undefined)lot.riskHistoryFrom=lot.priceThrough;
    }
    return s;
  }
  function audit(s, time, kind, text, assetId = '') {
    s.events.push({time, kind, text, assetId});
  }
  function summary(s) {
    let equity = CAPITAL, fees = 0, funding = 0, slippage = 0, spread = 0, realized = 0, floating = 0, risk = 0, long = 0, short = 0, count = 0;
    for (const lot of s.lots) {
      const a = lot.account, fx = lot.fx, p = a.position;
      equity += ((a.balance - a.config.capital) + a.unrealized) * fx;
      realized += a.realized * fx; floating += a.unrealized * fx;
      fees += a.fees * fx; funding += a.funding * fx;
      for (const o of a.orders) { slippage += o.slippage * fx; spread += o.spreadCost * fx; }
      if (!p) continue;
      const mark = a.lastPrice ?? p.entryPrice, notional = mark * p.quantity * fx;
      if (p.side === 1) long += notional; else short += notional;
      risk += p.plannedRisk * fx; count++;
    }
    return {equity, realized, floating, fees, funding, slippage, spread, risk, long, short, count,
      drawdown: Math.max(0, (s.high - equity) / s.high), maxDrawdown: s.maxDrawdown};
  }
  function mark(s, time) {
    const m = summary(s);
    s.high = Math.max(s.high, m.equity);
    s.maxDrawdown = Math.max(s.maxDrawdown, (s.high - m.equity) / s.high);
    const last = s.curve.at(-1);
    if (last?.time === time) last.value = m.equity;
    else if (!last || time > last.time) s.curve.push({time, value: m.equity});
    if (s.curve.length > 4000) s.curve.shift();
    checkDay(s,time);
  }
  function needsDayMark(lot, day) {
    const own=lot.account.position || lot.account.trades.at(-1);
    return own.entryTime<day && (!own.exitTime || own.exitTime>=day) && !(lot.dayMark?.day===day && positive(lot.dayMark.price));
  }
  function openingEquity(s,day) {
    let value=CAPITAL;
    for(const lot of s.lots){
      const a=lot.account, own=a.position || a.trades.at(-1);
      if(own.entryTime>=day)continue;
      if(own.exitTime && own.exitTime<day){
        if(lot.fundingThrough<own.exitTime)return null;
        value+=own.netPnl*lot.fx;
        continue;
      }
      if(needsDayMark(lot,day) || lot.fundingThrough<day-.001 || lot.priceThrough<day)return null;
      const paid=(lot.settlements||[]).filter(f=>f.time<day).reduce((sum,f)=>sum+f.amount,0);
      value+=(own.side*own.quantity*(lot.dayMark.price-own.entryPrice)-a.orders[0].fee-paid)*lot.fx;
    }
    return value;
  }
  function dailyStatus(s,time) {
    const day=utcDay(time), current=s.dayRisk?.day===day?s.dayRisk:null;
    const opening=current?.openingEquity ?? openingEquity(s,day);
    const net=positive(opening)?summary(s).equity-opening:null;
    const pct=net===null?null:Math.max(0,-100*net/opening);
    const verified=s.lots.every(l=>!l.account.position || minuteAt(l.priceThrough)>=minuteAt(time));
    return {day,openingEquity:opening,net,lossPct:pct,ready:net!==null,tripped:!!current?.trippedAt || (verified && pct!==null && pct>=s.prefs.dayLoss)};
  }
  function minuteEquity(s,start){
    const at=start+60-.001;let value=CAPITAL;
    for(const l of s.lots){
      const a=l.account,own=a.position||a.trades.at(-1);
      if(own.entryTime>at)continue;
      if(own.exitTime && own.exitTime<=at){
        if(l.fundingThrough<own.exitTime)return null;
        value+=own.netPnl*l.fx;continue;
      }
      const bar=l.riskPrices, px=bar?.prices[(start-bar.start)/60];
      if(!positive(px)||l.fundingThrough<at)return null;
      const funding=(l.settlements??[]).filter(f=>f.time<=at).reduce((sum,f)=>sum+f.amount,0);
      value+=(own.side*own.quantity*(px-own.entryPrice)-a.orders[0].fee-funding)*l.fx;
    }
    return value;
  }
  function checkDay(s,time) {
    const state=dailyStatus(s,time);
    if(!state.ready)return state;
    if(s.dayRisk?.day!==state.day){
      s.dayRisk={day:state.day,openingEquity:state.openingEquity};
      for(const l of s.lots)if(l.riskPrices && utcDay(l.riskPrices.start)<state.day)delete l.riskPrices;
    }
    const risk=s.dayRisk;
    if(risk.nextMinute===undefined){
      const active=s.lots.filter(l=>!l.account.trades.length||l.account.trades.at(-1).exitTime>=state.day);
      const from=active.reduce((at,l)=>Math.min(at,l.account.orders[0].time),time);
      const legacyStart=active.reduce((at,l)=>l.riskHistoryFrom>l.account.orders[0].time?Math.max(at,l.riskHistoryFrom):at,state.day);
      risk.nextMinute=minuteAt(Math.max(state.day,from,legacyStart));
    }
    const trip=(at,net)=>{
      Object.assign(risk,{trippedAt:at,observedAt:time,netAtTrip:net,limitAtTrip:s.prefs.dayLoss});
      audit(s,time,'日亏损熔断','UTC 日净亏损达到 '+s.prefs.dayLoss+'%，暂停新开仓，持仓保护继续');
    };
    while(!risk.trippedAt && risk.nextMinute+60<=time+.001){
      const value=minuteEquity(s,risk.nextMinute);
      if(value===null)break;
      const at=risk.nextMinute+60-.001; risk.nextMinute+=60;
      if(100*(risk.openingEquity-value)/risk.openingEquity>=s.prefs.dayLoss)trip(at,value-risk.openingEquity);
    }
    if(state.tripped && !risk.trippedAt)trip(time,state.net);
    return {...state,tripped:!!risk.trippedAt};
  }
  function proofOf(d) {
    if(!d)return null;
    const {decisionId,time,configHash,strategyVersion,pNet,n,expectancy,costComplete,minAgreement,formula}=d;
    return {decisionId,time,configHash,strategyVersion,pNet,n,expectancy,costComplete,minAgreement,formula,
      dimensions:d.agreement?.dimensions??[],knownDimensions:d.agreement?.knownDimensions??0,
      liveMetrics:d.liveMetrics??null,agreementState:d.agreement?.state??null,evidenceIds:d.evidenceIds??[]};
  }
  function compact(row) {
    const a = row.asset, d = row.decisionSnapshot, id = a.id + '@' + row.signalTime;
    const scored = !!d && d.time===row.signalTime && d.side===row.side && row.side!==0 && d.costComplete===true &&
      Number.isFinite(d.pNet) && d.pNet>=0 && d.pNet<=1;
    const proof = scored && row.status === 'candidate' && d.canOpen === true && positive(d.expectancy);
    return {id, asset: {id: a.id, kind: a.kind, symbol: a.symbol, base: a.base, quote: a.quote}, status: row.status,
      eligible: !!proof, reason: row.reason || '', side: row.side, time: row.signalTime, atr: row.metrics?.atr ?? null,
      score: scored ? Math.round(d.pNet * 10000) / 100 : null, expectancy: d?.expectancy ?? null,
      samples: d?.n ?? null, price: row.metrics?.formula?.close ?? null, proof:proofOf(d),
      ...(row.screen?{screen:row.screen}:{}),...(row.omitted?{omitted:row.omitted}:{})};
  }
  function rank(a, b) {
    const weights = {candidate: 0, blocked: 1, insufficient: 2, error: 3, research_only: 4, no_signal: 5, waiting: 6};
    return (weights[a.status] ?? 8) - (weights[b.status] ?? 8) || (b.score ?? 0) - (a.score ?? 0) ||
      (b.expectancy ?? 0) - (a.expectancy ?? 0) || (a.asset.id < b.asset.id ? -1 : a.asset.id > b.asset.id ? 1 : 0);
  }
  function riskLimits(s, row, reserve = 0) {
    const p = s.prefs, m = summary(s);
    if (s.lots.some(l => l.account.position && l.asset.base === row.asset.base)) return '同一币种已有持仓';
    if (m.count >= p.slots) return '已达持仓数量上限';
    const side = row.side === 1 ? m.long : m.short, equity = m.equity - reserve;
    const risk = Math.min(equity * p.risk / 100, equity * p.totalRisk / 100 - m.risk);
    const notional = Math.min(equity * p.perAsset / 100, equity * p.oneSide / 100 - side, equity - m.long - m.short);
    if (risk < 0.01) return '总止损预算已用尽';
    if (equity * p.oneSide / 100 - side < 1) return '同向名义敞口已达上限';
    if (notional < 1) return '可用无杠杆资金不足';
    return {risk, notional};
  }
  function complete(scan) {
    const c=scan.coverage;
    if(c && (c.discovered!==scan.total || c.batchChecked!==scan.total || c.batchPassed<c.fullStarted ||
      c.fullStarted<c.fullDone || c.fullDone+Object.values(c.reasons).reduce((a,b)=>a+b,0)!==scan.total ||
      scan.rows.some(r=>r.status==='candidate' && !r.fullDone)))return false;
    return scan.complete === true && scan.phase === 'complete' && scan.total > 0 && scan.scanned === scan.total &&
      scan.failed === 0 && !scan.universeFailures?.length && scan.rows.length === scan.total &&
      new Set(scan.rows.map(r => r.asset.id)).size === scan.total && scan.rows.every(r => !['waiting','error'].includes(r.status) &&
        (r.signalTime === roundAt(scan.asOf) || (r.status === 'insufficient' && r.signalTime == null) ||
          (r.status==='prefiltered' && r.batchChecked && r.omitted)));
  }
  function admit(s, row, source, tape, ctx, barrier) {
    if (barrier) return barrier;
    if(s.emergency && !s.emergency.completedAt)return '紧急全平处理中，禁止新开仓';
    const day=checkDay(s,ctx.now);
    if(!day.ready)return 'UTC 日初估值或资金费待补，暂停新开仓';
    if(day.tripped)return '已触发 UTC 日净亏损熔断，持仓保护继续';
    if (row.asset.kind !== 'um') return '反向合约仅观察';
    if (!ctx.allowEntries) return '已暂停新开仓，已有持仓继续保护';
    if (!positive(row.atr) || ![-1,1].includes(row.side) || !row.eligible) return '收盘决策或 ATR 缺失';
    if (row.time <= ctx.entryAfter || row.time !== roundAt(ctx.now) || ctx.now - row.time > SIGNAL_WINDOW) return '收盘信号已过期或早于启动，不补开';
    if (s.lots.some(l => l.id === row.id)) return '该收盘信号已处理';
    let limits = riskLimits(s, row);
    if (typeof limits === 'string') return limits;
    if (!tape || tape.error) return tape?.error || '缺少本次盘口或资金费数据';
    const {quote, fx, nextFunding, fundingInterval} = tape;
    if (!positive(fx) || !positive(fundingInterval) || !(nextFunding > ctx.now) ||
        !(tape.fxTime <= ctx.now && ctx.now - tape.fxTime <= 20) ||
        !(tape.fundingTime <= ctx.now && ctx.now - tape.fundingTime <= 20) || !positive(quote?.time)) return '资金费或折算汇率缺失、过期';
    const config = {...strategy(s.prefs), assetId: row.asset.id, linearQuote: row.asset.quote, requireStrategySnapshot: true};
    const mid = (quote.bid + quote.ask) / 2, markPrice = quote.mark ?? mid;
    if ([quote.bid,quote.ask,mid].every(positive) && (quote.ask-quote.bid)/mid>s.prefs.maxSpread/100) return '实时买卖点差超过上限 '+s.prefs.maxSpread+'%';
    if (![quote.bid,quote.ask,mid,markPrice,row.price].every(positive) || quote.bid>quote.ask ||
        Math.abs(markPrice/mid-1)>0.02 || Math.abs(mid-row.price)>4*row.atr) return '盘口价差、标记价或收盘后偏离异常';
    const entry = (row.side === 1 ? quote.ask : quote.bid)*(1+row.side*config.slip);
    const loss = config.fee + Math.max(0,row.side*(entry-markPrice)/entry);
    limits = riskLimits(s,row,limits.notional*loss);
    if (typeof limits === 'string') return limits;
    limits.notional *= Math.min(1,entry/markPrice);
    const decision = {time: row.time, side: row.side, atr: row.atr, assetId: row.asset.id, period: '1h',
      canOpen: true, exit: false, reason: source.reason, decisionSnapshot: source.decisionSnapshot};
    const a = paper.step(paper.create(config, row.time - 1), {now: ctx.now, quote, decision, fundingComplete: true,
      portfolioLimits: {risk: limits.risk / fx, notional: limits.notional / fx}});
    if (!a.position) return a.reason;
    s.lots.push({id: row.id, asset: row.asset, fx, fxTime: tape.fxTime, signal: {...row}, account: a,
      initialStop: a.position.stop, priceThrough: ctx.now, riskHistoryFrom:ctx.now, fundingThrough: ctx.now, nextFunding, fundingInterval,
      settlements: [], priceIssue: '', fundingIssue: '', listingIssue: ''});
    return '';
  }
  function applyRound(s, scan, tapes, ctx) {
    const closed = roundAt(scan.asOf), valid = complete(scan);
    const repeated = valid && closed <= s.lastRound;
    if (repeated) return;
    const barrier = !valid ? '全市场扫描未完整，本轮禁止新开' : ctx.barrier;
    const rows = scan.rows.map(r=>{const x=compact(r);if(!x.time)x.id=x.asset.id+'@'+closed;return x;}).sort(rank), originals = new Map(scan.rows.map(r => [r.asset.id, r]));
    const prior = new Set(s.events.filter(e=>e.roundTime===closed && e.signalId).map(e=>e.signalId+'|'+e.text));
    for (const row of rows) {
      if (row.status !== 'candidate') continue;
      const why = admit(s, row, originals.get(row.asset.id), tapes.get(row.asset.id), ctx, barrier);
      row.result = why ? '拦截' : '入选';
      row.resultReason = why || '分数排序与组合风控通过，已模拟成交';
      if(!prior.has(row.id+'|'+row.resultReason)){
        audit(s, ctx.now, row.result, row.resultReason, row.asset.id);
        Object.assign(s.events.at(-1),{roundTime:closed,signalId:row.id,score:row.score,signalReason:row.reason,decision:row});
      }
    }
    if (s.round && s.round.closed !== closed) s.previousRound = s.round;
    s.round = {closed, asOf: scan.asOf, finishedAt: ctx.now, total: scan.total, scanned: scan.scanned,
      failed: scan.failed, failures: scan.universeFailures ?? [], batchFailures:scan.batchFailures??[], complete: valid, error: scan.error ?? '', coverage:scan.coverage??null,
      um: rows.filter(r => r.asset.kind === 'um').length, cm: rows.filter(r => r.asset.kind === 'cm').length,
      candidates: rows.filter(r => r.status === 'candidate').length, rows};
    const trace='已筛 '+scan.scanned+' / '+scan.total+'，候选 '+s.round.candidates+'，失败 '+scan.failed+
      (valid?'，覆盖完成':'，覆盖不完整 · '+(scan.error || s.round.failures[0]?.reason || '待补齐'));
    if(!s.events.some(e=>e.roundTime===closed && e.kind==='扫描' && e.text===trace)){
      audit(s,ctx.now,'扫描',trace);
      s.events.at(-1).roundTime=closed;
    }
    if (valid) s.lastRound = closed;
    mark(s, ctx.now);
  }
  function priceStep(lot, time, price) {
    const quote = {symbol: lot.asset.symbol, assetId: lot.asset.id, time, bid: price, ask: price};
    lot.account = paper.step(lot.account, {now: time, quote, allowEntries: false});
  }
  // A closed minute gives the first executable price for a gap. Its exact intraminute
  // touch time is unknown. The ledger assigns a touch to the end of that minute.
  function protect(s, lot, bar, partialTrades) {
    const p = lot.account.position;
    if (!p) return;
    const start = minuteAt(lot.priceThrough), end = start + 60;
    if (bar.time !== start || ![bar.open,bar.high,bar.low,bar.close].every(positive) ||
        bar.low > Math.min(bar.open,bar.close) || bar.high < Math.max(bar.open,bar.close)) throw Error('已收盘保护 K 线断档或价格无效');
    const crossed = price => p.side === 1 ? price <= p.stop : price >= p.stop;
    const touched = crossed(p.side === 1 ? bar.low : bar.high);
    let price = bar.close, time = end - 0.001, reason = '';
    if (touched && lot.priceThrough > start) {
      if (!Array.isArray(partialTrades)) throw Error('建仓分钟需逐笔成交确认触线先后');
      const hit = partialTrades.find(t => t.time > lot.priceThrough && t.time < end && crossed(t.price));
      if (hit) { time = hit.time; price = hit.price; reason = '建仓后逐笔触及止损'; }
      else if (!partialTrades.length && crossed(bar.close)) throw Error('建仓分钟无可验证的后续成交，无法定位止损');
      else price = partialTrades.at(-1)?.price ?? bar.close;
    } else if (touched) {
      const gap = crossed(bar.open);
      price = gap ? bar.open : p.stop;
      time = gap ? start : time;
      reason = gap ? '分钟开盘跳空，按开盘价止损' : '分钟内触及止损，按保护价退出';
    }
    priceStep(lot, time, price);
    if (!lot.account.position) {
      const trade = lot.account.trades.at(-1);
      trade.stopAtExit = p.stop; trade.exitReason = reason || '收盘触及止损'; lot.account.orders.at(-1).reason = trade.exitReason;
      trade.exitProof={kind:'protective_stop',time,reference:price,stop:p.stop,bar:{time:bar.time,open:bar.open,high:bar.high,low:bar.low,close:bar.close}};
      trade.costComplete = lot.fundingThrough >= trade.exitTime;
      audit(s, time, '止损退出', trade.exitReason, lot.asset.id);
    } else {
      // A completed minute can tighten protection only for subsequent minutes.
      // In the entry minute its full high/low may have preceded the opening fill.
      const held=lot.account.position, extreme=lot.priceThrough>start?price:(p.side===1?bar.high:bar.low);
      held.closedExtreme=p.side===1?Math.max(held.closedExtreme,extreme):Math.min(held.closedExtreme,extreme);
      const proposal=held.closedExtreme-p.side*lot.account.config.atrMultiple*lot.signal.atr;
      held.stop=p.side===1?Math.max(p.stop,proposal):Math.min(p.stop,proposal);
      held.trailAsOf=end;
    }
    if(!lot.riskPrices || utcDay(lot.riskPrices.start)!==utcDay(start))lot.riskPrices={start,prices:[]};
    lot.riskPrices.prices[(start-lot.riskPrices.start)/60]=lot.account.lastPrice??bar.close;
    if(end===utcDay(end))lot.dayMark={day:end,price:bar.close};
    lot.priceThrough = end;
  }
  function settle(lot, rows, through, following = null) {
    if (through <= lot.fundingThrough) return;
    let due = lot.nextFunding;
    for (const f of rows) {
      if (!positive(f.time) || !Number.isFinite(f.rate) || !positive(f.markPrice) || f.time <= lot.fundingThrough || f.time > through ||
          (f.assetId && f.assetId !== lot.asset.id)) throw Error('资金费结算记录不完整');
      if (f.time > due + 60) throw Error('缺少应结算的历史资金费');
      due = Math.floor(f.time / 60) * 60 + lot.fundingInterval;
    }
    if (through >= due && !(following && following.time>through && following.time<=due+60)) throw Error('等待交易所发布应结算的资金费');
    if (rows.length) {
      // The price cursor always advances first. Late income can therefore attach
      // to either an existing position or its already closed round trip.
      lot.account = paper.step(lot.account, {now: Math.max(lot.account.updatedAt, through), funding: rows,
        fundingComplete: true, allowEntries: false});
      lot.settlements ??= [];
      const owner=lot.account.position ?? lot.account.trades.at(-1);
      for (const f of rows) if(owner.entryTime<f.time && (!owner.exitTime || f.time<=owner.exitTime)){
        const amount=owner.side*owner.quantity*f.markPrice*f.rate;
        lot.settlements.push({time:f.time,rate:f.rate,markPrice:f.markPrice,quantity:owner.quantity,side:owner.side,amount,usdt:amount*lot.fx});
      }
    }
    lot.nextFunding = due; lot.fundingThrough = through;
    const closed=lot.account.trades.at(-1);
    if(closed)closed.costComplete=through>=closed.exitTime;
  }
  function fundingTarget(lot) { return lot.account.position ? Math.max(lot.account.position.entryTime, lot.priceThrough - 0.001) : lot.account.trades.at(-1).exitTime; }
  function outstanding(lot) { return !!lot.account.position || lot.fundingThrough < fundingTarget(lot); }
  function issue(s, lot, field, message, time) {
    if (lot[field] === message) return;
    lot[field] = message;
    audit(s, time, message ? (field === 'listingIssue' ? '合约状态' : '数据异常') : '数据恢复', message || '已补齐' + ({priceIssue:'保护行情',fundingIssue:'资金费',listingIssue:'合约目录'}[field]), lot.asset.id);
  }
  const blockers = s => s.lots.filter(outstanding).flatMap(l => [l.listingIssue,l.priceIssue,l.fundingIssue]).filter(Boolean);
  function requestEmergency(s,time) {
    if(s.emergency && !s.emergency.completedAt)return;
    const targets=s.lots.filter(l=>l.account.position);
    s.emergency={requestedAt:time,targets:targets.map(l=>l.id),completedAt:targets.length?null:time};
    for(const lot of targets)lot.emergency={requestedAt:time,reason:'等待有效退出盘口'};
    audit(s,time,'紧急停机','已禁止新增风险，需核实平仓 '+targets.length+' 笔');
  }
  function emergencyExit(s,lot,tape,time) {
    if(!lot.emergency || lot.emergency.confirmedAt)return;
    const p=lot.account.position, q=tape?.quote;
    if(p){
      const mid=q && (q.bid+q.ask)/2;
      const why=lot.listingIssue || lot.priceIssue || (minuteAt(lot.priceThrough)<minuteAt(time)?'先补算遗漏的保护分钟':'') ||
        (tape?.error || (!q || q.symbol!==lot.asset.symbol || q.assetId!==lot.asset.id || ![q.bid,q.ask,q.mark,q.time].every(positive) ||
          q.time>time || time-q.time>20 || q.time<Math.max(lot.emergency.requestedAt,lot.account.lastQuoteTime??0) ||
          q.bid>q.ask || Math.abs(q.mark/mid-1)>0.02?'缺少请求后的有效双边盘口或标记价':''));
      if(why){
        if(lot.emergency.reason!==why)audit(s,time,'紧急全平待处理',why,lot.asset.id);
        lot.emergency.reason=why;
        return;
      }
      const account=paper.step(lot.account,{now:time,quote:q,allowEntries:false,manualClose:true});
      if(account.position){lot.emergency.reason=account.reason;return;}
      lot.account=account;
      const trade=account.trades.at(-1);
      trade.stopAtExit=p.stop;trade.exitReason='紧急全平，按已验证盘口模拟退出';
      trade.exitProof={kind:'emergency',time,requestedAt:lot.emergency.requestedAt,quote:{...q},stop:p.stop};
      trade.costComplete=lot.fundingThrough>=trade.exitTime;
      account.orders.at(-1).reason=trade.exitReason;
    }
    const closed=lot.account.trades.at(-1);
    lot.emergency.confirmedAt=closed.exitTime;lot.emergency.reason=closed.exitReason;
    audit(s,time,'紧急全平已核实',closed.exitReason,lot.asset.id);
  }
  function finishEmergency(s,time){
    if(!s.emergency || s.emergency.completedAt)return;
    if(s.emergency.targets.every(id=>s.lots.find(l=>l.id===id)?.emergency?.confirmedAt)){
      s.emergency.completedAt=time;
      audit(s,time,'紧急停机','全部目标仓位已核实退出，自动模拟已停机');
    }
  }
  function trades(s) {
    return s.lots.flatMap(l => l.account.trades.map(t => ({...t, lotId: l.id, base: l.asset.base, symbol: l.asset.symbol,
      quote: l.asset.quote, fx: l.fx, score: l.signal.score, settled: l.fundingThrough >= t.exitTime}))).sort((a,b) => b.exitTime - a.exitTime);
  }
  const factorKeys=['trend','cvd','obi','leverage','fgi','macro'];
  function structured(s,exportedAt=new Date().toISOString()) {
    const decisions=new Map(),orderIntents=[],fills=[],roundTrips=[];
    const unassessed=key=>({key,status:'unassessed',available:null,score:null,value:null});
    const exitDecision=(l,at,kind,reason,execution=null)=>{
      const id=l.id+'/exit/'+kind;
      decisions.set(id,{id,parentDecisionId:l.id,assetId:l.asset.id,side:l.signal.side,stage:kind,observedAt:at,
        strategyReason:reason,blockReason:execution?null:reason,decisionSnapshot:execution,factors:factorKeys.map(unassessed)});
      return id;
    };
    const save=(row,roundTime)=>{
      if(!row?.asset)return;
      const id=row.id, snapshot=row.proof;
      const factors=factorKeys.map(key=>{
        const found=snapshot?.dimensions.find(d=>d.key===key);
        return found?{...found,available:found.status!=='missing'}:unassessed(key);
      });
      decisions.set(id,{id,assetId:row.asset.id,side:row.side,closedAt:row.time??roundTime,stage:row.status,score:row.score,
        strategyReason:row.reason,riskResult:row.result??null,blockReason:row.result==='拦截'?row.resultReason:
          ['blocked','error','insufficient','prefiltered','research_only'].includes(row.status)?row.reason:null,
        screen:row.screen??null,decisionSnapshot:snapshot??null,factors});
    };
    for(const r of [s.previousRound,s.round])if(r)for(const row of r.rows)save(row,r.closed);
    for(const e of s.events)if(e.decision)save(e.decision,e.roundTime);
    for(const l of s.lots){
      const raw=l.account.orders[0]?.entryDecision || l.account.orders[0]?.decisionSnapshot;
      if(!decisions.get(l.id)?.decisionSnapshot)save({...l.signal,proof:l.signal.proof??proofOf(raw),result:'入选'},l.signal.time);
      const fillIds=l.account.orders.map(o=>l.id+'/'+o.id);
      for(const [index,o] of l.account.orders.entries()){
        const isOpen=o.action.startsWith('open'), emergency=!isOpen&&l.emergency?.confirmedAt===o.time&&o.reason.includes('紧急全平');
        const intentId=l.id+(isOpen?'/open':emergency?'/emergency':'/stop');
        const trade=l.account.trades.find(t=>t.exitOrderId===o.id);
        const decisionId=isOpen?l.id:exitDecision(l,o.time,emergency?'emergency':'stop',o.reason,trade?.exitProof??{time:o.time,reference:o.reference,stop:trade?.stopAtExit??null});
        orderIntents.push({id:intentId,decisionId,entryDecisionId:l.id,assetId:l.asset.id,action:o.action,requestedAt:isOpen?o.time:emergency?l.emergency.requestedAt:o.time,
          status:'filled',reason:o.reason,quantity:o.quantity,fillIds:[fillIds[index]]});
        fills.push({id:fillIds[index],intentId,decisionId,entryDecisionId:l.id,assetId:l.asset.id,time:o.time,quoteTime:o.quoteTime,side:o.action,
          quantity:o.quantity,price:o.price,reference:o.reference,currency:l.asset.quote,fx:l.fx,fee:o.fee,slippage:o.slippage,spreadCost:o.spreadCost});
      }
      if(l.emergency && !orderIntents.some(i=>i.id===l.id+'/emergency')){
        const decisionId=exitDecision(l,l.emergency.requestedAt,'emergency',l.emergency.reason);
        orderIntents.push({id:l.id+'/emergency',decisionId,entryDecisionId:l.id,assetId:l.asset.id,action:'close',requestedAt:l.emergency.requestedAt,
          status:l.emergency.confirmedAt?'closed_by_protection':'pending',reason:l.emergency.reason,fillIds:l.emergency.confirmedAt?fillIds.slice(-1):[]});
      }
      for(const t of l.account.trades)roundTrips.push({decisionId:l.id,entryDecisionId:l.id,exitDecisionId:fills.at(-1).decisionId,assetId:l.asset.id,fillIds,currency:'USDT',fx:l.fx,
        grossPnl:t.grossPnl*l.fx,fillPricePnl:t.side*t.quantity*(t.exitPrice-t.entryPrice)*l.fx,fees:t.fees*l.fx,
        slippage:t.slippage*l.fx,spreadCost:t.spreadCost*l.fx,funding:t.funding*l.fx,netPnl:t.netPnl*l.fx,
        settled:l.fundingThrough>=t.exitTime,exitReason:t.exitReason});
    }
    for(const [index,e] of s.events.entries())if(e.signalId && e.kind==='拦截'){
      if(!decisions.has(e.signalId))save({id:e.signalId,asset:{id:e.assetId},time:e.roundTime,score:e.score??null,
        status:'candidate',result:'拦截',resultReason:e.text,reason:e.signalReason??'',side:null},e.roundTime);
      orderIntents.push({id:e.signalId+'/blocked/'+index,decisionId:e.signalId,assetId:e.assetId,action:'open',requestedAt:e.time,
        status:'blocked',reason:e.text,fillIds:[]});
    }
    return {schema:2,exportedAt,currency:'USDT',mode:s.mode,simulation:true,summary:summary(s),decisions:[...decisions.values()],orderIntents,fills,roundTrips,book:s};
  }
  function csv(s) {
    const rows = [['模式','信号ID','合约','方向','收盘时间UTC','开仓时间UTC','平仓时间UTC','数量','开仓价','平仓价','报价币',
      '锁定折算率','毛盈亏USDT','手续费USDT','滑点USDT','价差USDT','资金费支出USDT','净盈亏USDT','成交价盈亏USDT','资金费已核','退出原因']];
    const iso = t => new Date(t * 1000).toISOString();
    for (const t of trades(s)) rows.push([s.mode === 'live' ? '公开行情模拟' : '固定数据体验回放',t.lotId,t.symbol,t.side === 1 ? '多' : '空',
      iso(Number(t.lotId.split('@').at(-1))),iso(t.entryTime),iso(t.exitTime),t.quantity,t.entryPrice,t.exitPrice,t.quote,t.fx,
      ...[t.grossPnl,t.fees,t.slippage,t.spreadCost,t.funding,t.netPnl,t.side*t.quantity*(t.exitPrice-t.entryPrice)].map(n => n*t.fx),t.settled?'是':'待补',t.exitReason]);
    return '\ufeff' + rows.map(row => row.map(v => '"' + String(v).replaceAll('"','""') + '"').join(',')).join('\r\n');
  }
  return {CAPITAL, HOUR, SIGNAL_WINDOW, defaults, settings, strategy, create, restore, copy, roundAt, minuteAt, audit, summary, mark, rank,
    compact, complete, applyRound, protect, settle, fundingTarget, outstanding, blockers, issue, trades, csv, riskLimits,
    utcDay,dailyStatus,checkDay,needsDayMark,requestEmergency,emergencyExit,finishEmergency,structured};
});
