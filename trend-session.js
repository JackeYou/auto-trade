(() => {
  'use strict';
  const seconds={'1h':3600,'4h':14400,'1d':86400,'1w':604800};
  let latest=null;
  const number=(id,fallback)=>Number(document.getElementById(id)?.value??fallback);
  function configFromForm(){
    const a=window.TrendBridge.assets().find(a=>a.id===document.getElementById('trAsset')?.value)||window.TrendBridge.assets().find(a=>a.id==='UM:BTCUSDT');
    const mode=document.getElementById('trMode')?.value||'both';
    return {asset:a,tf:document.getElementById('trPeriod')?.value||'1d',count:number('trCount',1500),options:{capital:number('trCapital',10000),riskPerTrade:number('trRisk',.5)/100,fee:number('trFee',a?.kind ? .05 : .1)/100,slip:number('trSlip',.02)/100,atrMultiple:number('trATR',3),maxExposure:1,allowLong:mode!=='short',allowShort:!!a?.kind&&mode!=='long',requirePositiveExpectancy:true,minSamples:12}};
  }
  async function ensure(config,signal){
    const c=config||configFromForm(),now=Date.now()/1000;
    if(!c.asset||!seconds[c.tf]||!Number.isInteger(c.count)||c.count<100||c.count>5000)throw Error('请先选择有效标的、周期和历史范围。');
    const bars=await window.TrendBridge.history(c.asset,c.tf,c.count+250,now,signal||new AbortController().signal);
    const context=await window.TrendBridge.context(c.asset,signal,{bars,tf:c.tf});
    const options={...c.options,barSeconds:seconds[c.tf],asOf:now,startIndex:Math.max(0,bars.length-c.count),funding:context.funding||[]};
    const report=window.TrendEngine.run(bars,options);
    const reference=options.requirePositiveExpectancy?window.TrendEngine.run(bars,{...options,requirePositiveExpectancy:false}):report;
    report.bars=bars;
    const result={asset:c.asset,tf:c.tf,bars,report,reference,options,context,count:c.count,asOf:now};
    latest=result;return result;
  }
  function decide(session,paper,live){
    const now=Date.now()/1000,bs=seconds[session.tf],bars=session.bars,ind=session.report.indicators,i=bars.length-1,b=bars[i];
    const closedAt=b.time+bs,assessment=paper.assessment||{},pos=paper.position;
    const assessmentFresh=assessment.assetId===session.asset.id&&Number.isFinite(assessment.asOf)&&now-assessment.asOf<86400&&assessment.asOf<=now;
    const funding=(!session.asset.kind)||(session.context.fundingComplete===true&&live.fundingComplete===true);
    const historyFresh=live.closed?.time===b.time;
    const event=assessmentFresh&&assessment.event==='normal';
    const fundamental=assessmentFresh?assessment.fundamental:'unknown';
    const mid=(live.quote.bid+live.quote.ask)/2;
    const spread=(live.quote.ask-live.quote.bid)/mid;
    const longTrend=ind.fast[i]>ind.slow[i],shortTrend=ind.fast[i]<ind.slow[i];
    const longBreak=b.close>ind.high[i],shortBreak=b.close<ind.low[i];
    const fundsFor=side=>fundamental==='neutral'||fundamental===(side===1?'bull':'bear');
    function score(prob,side,trend,breakout){
      const known=!!prob?.known;
      const enabled=side===1?session.options.allowLong:session.options.allowShort;
      // Historical OHLC has no bid/ask spread. Add the observed full spread once
      // for an approximate round trip; future spread and impact remain uncertain.
      const c=known?prob.avgCost+spread:null;
      const expectancy=known?prob.grossP*prob.avgGrossWin-(1-prob.grossP)*prob.avgGrossLoss-c:null;
      const gates=[!!trend&&!!enabled,!!breakout,known&&expectancy>0,event&&fundsFor(side),funding&&historyFresh];
      return {p:known?prob.grossP:null,netP:known?prob.p:null,G:known?prob.avgGrossWin:null,L:known?prob.avgGrossLoss:null,c,expectancy,
        historicalExpectation:prob?.expectancy,spread,n:prob?.n||0,known,low:prob?.low,high:prob?.high,posteriorMean:prob?.posteriorMean,
        trend:!!trend,breakout:!!breakout,enabled:!!enabled,passed:gates.filter(Boolean).length,total:5,gates,
        method:prob?.method,canOpen:gates.every(Boolean)};
    }
    const long=score(session.report.probability.long,1,longTrend,longBreak),short=score(session.report.probability.short,-1,shortTrend,shortBreak);
    let side=session.options.allowLong&&longTrend&&longBreak?1:session.options.allowShort&&shortTrend&&shortBreak?-1:0;
    const selected=side===1?long:side===-1?short:null;
    let exit=false,stop=null;
    if(pos){
      const sign=typeof pos.side==='number'?pos.side:pos.side==='long'?1:-1;
      const eligible=bars.filter(r=>r.time>=pos.entryTime);
      const extreme=sign===1?Math.max(pos.extreme||pos.entryPrice,pos.entryPrice,...eligible.map(r=>r.high)):Math.min(pos.extreme||pos.entryPrice,pos.entryPrice,...eligible.map(r=>r.low));
      stop=sign===1?Math.max(pos.stop,extreme-session.options.atrMultiple*ind.atr[i]):Math.min(pos.stop,extreme+session.options.atrMultiple*ind.atr[i]);
      exit=bars.slice(-2).every((r,j)=>sign===1?r.close<ind.fast[i-1+j]:r.close>ind.fast[i-1+j]);
      exit ||= sign===1?b.close<=stop:b.close>=stop;
      if(side===sign)side=0;
    }
    let reason=exit?'连续收盘穿线或收盘越过新保护线，模拟平仓':side?side===1?'多头趋势和价格突破成立':'空头趋势和价格突破成立':pos?'持仓未触发退出，继续按保护线管理':'没有完整入场信号，等待趋势突破';
    if(side&&!selected.canOpen&&!exit){reason=!historyFresh?'历史行情尚未更新到最新收盘':!funding?'资金费成本数据不完整':!event?'事件风险尚未通过评估':!fundsFor(side)?'基本面未评估或与方向冲突':!selected.known?'历史完成样本不足':selected.expectancy<=0?'计入成本与当前价差后净期望不为正':reason;}
    const preview={price:mid,close:live.bar?.close??mid,emaFast:null,emaSlow:null,atr:null,longBreakout:false,shortBreakout:false};
    if(live.bar&&live.bar.time>=closedAt){
      preview.emaFast=2/21*live.bar.close+19/21*ind.fast[i];preview.emaSlow=2/51*live.bar.close+49/51*ind.slow[i];
      preview.atr=(ind.atr[i]*13+Math.max(live.bar.high-live.bar.low,Math.abs(live.bar.high-b.close),Math.abs(live.bar.low-b.close)))/14;
      const ratio=live.bar.volume/(bars.slice(-20).reduce((n,r)=>n+r.volume,0)/20),strength=Math.abs(preview.emaFast-preview.emaSlow)/preview.atr,vol=preview.atr/live.bar.close;
      const features={volumeBucket:ratio>=1.2?'expanded':'normal',trendBucket:strength>=1?'strong':'moderate',volatilityBucket:vol>=.02?'high':'normal'};
      const lp=window.TrendEngine.probability(session.reference.trades,1,features,12),sp=window.TrendEngine.probability(session.reference.trades,-1,features,12);
      preview.longBreakout=live.bar.close>Math.max(...bars.slice(-20).map(r=>r.high));preview.shortBreakout=live.bar.close<Math.min(...bars.slice(-20).map(r=>r.low));
      preview.long=score(lp,1,preview.emaFast>preview.emaSlow,preview.longBreakout);preview.short=score(sp,-1,preview.emaFast<preview.emaSlow,preview.shortBreakout);
      preview.volumeRatio=ratio;preview.volatility=vol;
    }
    return {decision:{time:closedAt,side,exit,reason,atr:ind.atr[i],stop,canOpen:!!side&&!!selected?.canOpen&&historyFresh},
      metrics:{long,short,lastClosedTime:closedAt,price:mid,emaFast:ind.fast[i],emaSlow:ind.slow[i],atr:ind.atr[i],volumeRatio:ind.volumeRatio[i],preview,score:{longPassed:long.passed,longTotal:5,shortPassed:short.passed,shortTotal:5}},
      gates:{fundamental,event,funding,historyFresh,assessmentFresh},reason};
  }
  window.TrendSession={get:()=>latest,ensure,decide,config:configFromForm};
})();
