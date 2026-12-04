(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.TrendSession=api;
})(typeof window!=='undefined'?window:globalThis,function(root){
  'use strict';
  const seconds={'1h':3600,'4h':14400,'1d':86400,'1w':604800},empty=Object.freeze([]);
  const engine=()=>root.TrendEngine||(typeof require==='function'?require('./trend-engine.js'):null);
  const number=(id,fallback)=>{
    const input=root.document?.getElementById(id);
    if(!input)return fallback;
    if(input.value===''||input.checkValidity?.()===false||!Number.isFinite(Number(input.value)))throw Error('请检查共享策略设置：'+id+'。');
    return Number(input.value);
  };
  let latest=null;

  function configFromForm(){
    const value=id=>root.document?.getElementById(id)?.value;
    const assets=root.TrendBridge.assets(),asset=assets.find(a=>a.id===value('trAsset'))??assets.find(a=>a.id==='UM:BTCUSDT');
    const mode=value('trMode')||'both',shared=root.TrendSystem?.getOptions?.()??{};
    return {asset,tf:value('trPeriod')||'1d',count:number('trCount',1500),options:{capital:number('trCapital',10000),
      riskPerTrade:number('trRisk',.5)/100,fee:number('trFee',asset?.kind ? .05 : .1)/100,slip:number('trSlip',.02)/100,
      atrMultiple:number('trATR',3),maxExposure:1,allowLong:mode!=='short',allowShort:asset?.kind==='um'&&mode!=='long',
      minSamples:12,minProbability:.6,evidenceMode:'combined',...shared,...engine().formulaOptionsFor(shared)}};
  }

  async function ensure(config,signal){
    const c=config??configFromForm(),asOf=Date.now()/1000,bs=seconds[c.tf];
    if(!c.asset||!bs||!Number.isInteger(c.count)||c.count<100||c.count>5000)throw Error('请先选择有效标的、周期和历史范围。');
    const api=engine(),settings=api.optionsFor({...c.options,assetId:c.asset.id,period:c.tf,barSeconds:bs});
    const evidenceSnapshots=root.TrendEvidence?.getSnapshots()??empty;
    const bars=await root.TrendBridge.history(c.asset,c.tf,c.count+api.warmupBars(settings),asOf,signal||new AbortController().signal);
    const context=await root.TrendBridge.context(c.asset,signal,{bars,tf:c.tf});
    const options={...settings,asOf,startIndex:Math.max(0,bars.length-c.count),
      evidenceSnapshots,funding:context.funding??[],fundingFetched:!c.asset.kind||context.fundingFetched===true,
      costComplete:!c.asset.kind?true:context.fundingFetched===true?undefined:false};
    const report=api.prepare(bars,options);
    const session={asset:c.asset,tf:c.tf,bars:report.bars,report,options:report.options,context,count:c.count,asOf,evidenceSnapshots};
    latest=session;return session;
  }

  function decide(session,paper,live){
    const api=engine(),context=api.contextFor(session.report),{bars,indicators:ind,index:i,decisionAt}=context,last=bars[i];
    const mode=session.options??session.report.options;
    const historyFresh=live.closed?.time===last.time&&live.closed.takerBuyVolume===last.takerBuyVolume&&
      ['open','high','low','close','volume'].every(k=>live.closed[k]===undefined||live.closed[k]===last[k]);
    // Only the execution adapter consumes live funding and quotes. The shared
    // estimate, stops and four questions depend on the same closed context.
    const decision=api.evaluate({...context,equity:paper.equity},paper.position??null,mode);
    const long=api.describeDirection(decision,'long'),short=api.describeDirection(decision,'short');
    const formula=decision.formula,preview=api.preview(context,live.bar,mode);
    const metrics={long,short,lastClosedTime:decisionAt,price:formula.close,formula,agreement:decision.agreement,minAgreement:decision.minAgreement,
      emaFast:formula.maType==='ema'?formula.fastValue:null,emaSlow:formula.maType==='ema'?formula.slowValue:null,
      atr:decision.atr,volumeRatio:ind.volumeRatio[i],preview,questions:decision.questions,evidenceMode:decision.evidenceMode,
      minProbability:decision.minProbability,evidence:decision.evidence,evidenceStatus:decision.evidenceStatus,
      strategyVersion:decision.strategyVersion,configHash:decision.configHash,historyFresh,
      score:{longPassed:long.passed,longTotal:long.total,shortPassed:short.passed,shortTotal:short.total}};
    const reason=historyFresh?decision.reason:'历史行情尚未同步到最新收盘；不执行旧收盘判断，盘口保护继续。';
    return {decision:historyFresh?decision:null,metrics,gates:{...decision.gates,historyFresh},reason};
  }
  return Object.freeze({get:()=>latest,ensure,decide,config:configFromForm});
});
