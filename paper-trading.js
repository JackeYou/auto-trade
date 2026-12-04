(() => {
  'use strict';
  const KEY='candledesk-v1:paper-trading',LOCK='auto-trade-paper-account-v1',PAGE=30;
  const $=id=>document.getElementById(id),now=()=>Date.now()/1000,openedAt=now();
  const node=(tag,cls='',text='')=>{const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;};
  const fmt=(v,d=2)=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:d}):'—';
  const percent=v=>Number.isFinite(v)?(v>0?'+':'')+(v*100).toFixed(2)+'%':'—';
  const rate=v=>Number.isFinite(v)?(v*100).toFixed(1)+'%':'—';
  const dateTimeFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const time=v=>Number.isFinite(v)?dateTimeFormat.format(new Date(v*1000)):'—';
  const label={openLong:'开多',closeLong:'平多',openShort:'开空',closeShort:'平空'};
  const direction=s=>s===1?'多头':s===-1?'空头':'空仓';
  const evidenceLabel=mode=>mode==='technical'?'量价技术诊断（非综合概率）':'综合时点证据';
  const supported=!!navigator.locks?.request;
  const maLabel=f=>f.maType.toUpperCase()+f.fast+' / '+f.maType.toUpperCase()+f.slow;
  const triggerLabel=f=>f.triggerType==='roc'?'ROC('+f.breakout+')':'前 '+f.breakout+' 根高低价通道';
  let envelope=null,research=null,researchKey='',liveView=null,busy=false,timer=null;
  let hardFailure=false,ownWrite=false,refreshPromise=null,refreshController=null,refreshVersion=0,nextResearchAt=0;
  let marketSnapshot=null,rotationBusy=false,fundingBusy=false,nextFundingAt=0,evidenceChangedAt=0,orderPage=0,tradePage=0;
  const container=$('trPaperPanel');if(!container)return;
  const host=node('section','paper-panel');host.id='paperPanel';
  host.innerHTML=`
    <div class="pp-heading"><div><p class="pp-eyebrow">FORWARD PAPER TRADING</p><h3>实时模拟盘</h3><p>按实时买卖报价模拟成交，独立保存账户与订单；不连接真实交易账户。</p></div><span id="ppMode" class="pp-badge">尚未启动</span></div>
    <p class="pp-runtime">页面开启时约每 5 秒检查报价与保护止损，新开仓信号只在 K 线收盘确认。关闭、断网或休眠期间不能连续成交，恢复后不补造订单。</p>
    <label class="pp-scope">模拟盘选标的范围<select id="ppScope"><option value="single">仅当前单一标的</option><option value="market">全市场永续候选 · 空仓择优</option></select></label><p class="pp-note">全市场扫描需主动启用；单次只管理一个持仓。USDT / USDC 按等值模拟，不计稳定币汇兑变化；币本位只做价格信号研究。</p>
    <div class="pp-controls"><button type="button" class="tr-primary" id="ppStart">启动模拟盘</button><button type="button" id="ppPause" hidden>暂停开仓</button><button type="button" id="ppResume" hidden>继续运行</button><button type="button" id="ppClose" hidden>模拟平仓</button><button type="button" id="ppReset" hidden>重置账户</button></div>
    <p id="ppMessage" class="pp-message" role="status" aria-live="polite">启动后从空仓开始，等待下一次新收盘信号；历史回测仓位不会转入模拟账户。</p>
    <div id="ppAccount" hidden>
      <div class="pp-account-head"><strong id="ppInstrument"></strong><span id="ppUpdated"></span></div>
      <div class="pp-result"><div><span>是否交易 / 方向</span><strong id="ppDecision">等待收盘</strong><p id="ppDecisionReason"></p></div><div><span>当前开单状况</span><strong id="ppOrderState">无持仓</strong><p id="ppLastAction"></p></div></div>
      <section class="tr-questions" id="ppQuestions" aria-label="已收盘策略四问"></section>
      <div id="ppBalances" class="pp-metrics"></div>
      <div class="pp-assessment"><label>当前标的基本面<select id="ppFundamental"><option value="unknown">尚未评估</option><option value="neutral">中性 / 无冲突</option><option value="bull">偏多</option><option value="bear">偏空</option></select></label><label>当前标的事件风险<select id="ppEvent"><option value="unknown">尚未评估</option><option value="normal">已评估 / 无已知重大风险</option><option value="pause">重大事件 / 暂停新开仓</option></select></label><button type="button" id="ppSaveAssessment">保存当前评估</button><p id="ppAssessmentTime"></p></div>
      <div class="pp-formula-head"><h4>策略概率与期望</h4><select id="ppFormulaMode" aria-label="行情观察方式"><option value="closed">已收盘执行依据</option><option value="preview">未收盘行情预览</option></select><span id="ppFormulaTime"></span></div>
      <p class="pp-note">只用已收盘数据计算概率与净期望。历史往返成本已经扣除；即时盘口价差只影响模拟执行价格，不当作历史概率重新计算。</p>
      <div id="ppFormula" class="pp-formulas"></div><div id="ppSignalValues" class="pp-signal-values"></div>
      <details class="pp-config"><summary>当前模拟账户的固定策略参数</summary><p id="ppConfig"></p><p>启动时读取共享设置；修改表单不改写现有账户。更改策略参数须空仓后重置。回测与模拟分别执行，实际模拟成交不复用回测价。</p></details>
      <div class="pp-orders-head"><h4>模拟成交明细</h4><span id="ppOrderCount"></span></div>
      <div class="pp-table-scroll"><table><thead><tr><th>成交时间 UTC+8</th><th>标的</th><th>动作</th><th>成交价</th><th>数量</th><th>本次执行成本</th><th>往返净损益</th><th>开仓时 pNet / 阈值 / E</th><th>原因</th></tr></thead><tbody id="ppOrders"></tbody></table></div>
      <div class="tr-pagination"><span id="ppOrderPage"></span><div><button type="button" id="ppOrderPrev">上一页</button><button type="button" id="ppOrderNext">下一页</button></div></div>
      <div class="pp-orders-head"><h4>已完成往返交易</h4><span id="ppTradeCount"></span></div>
      <div class="pp-table-scroll"><table><thead><tr><th>开仓 / 退出时间 UTC+8</th><th>标的与方向</th><th>开仓 / 退出价</th><th>数量</th><th>往返总成本</th><th>净损益 / 净收益率</th><th>开仓时 pNet / 阈值 / E</th><th>开仓 / 退出原因</th></tr></thead><tbody id="ppTrades"></tbody></table></div>
      <div class="tr-pagination"><span id="ppTradePage"></span><div><button type="button" id="ppTradePrev">上一页</button><button type="button" id="ppTradeNext">下一页</button></div></div>
      <p class="pp-note" id="ppQuality"></p>
    </div>
    <details id="ppScannerTools"><summary>模拟工具：全市场永续扫描</summary></details>`;
  container.append(host);

  function read(){
    const raw=localStorage.getItem(KEY);if(!raw)return null;
    const value=JSON.parse(raw);
    if(value?.schema!==1||!value.config?.asset?.id||!['running','paused'].includes(value.mode))throw Error('保存的模拟账户格式不正确，已停止自动执行。');
    const original=value.account?.config??{};
    value.account=window.PaperEngine.restore(value.account);
    const c=value.account.config,api=window.TrendEngine,version=api.strategyVersion;
    if(c.assetId!==value.config.asset.id||c.period!==value.config.tf)throw Error('模拟账户标的与配置不一致，已停止执行。');
    if(value.strategyVersion!==version||!c.requireStrategySnapshot||original.minAgreement===undefined){
      // Reconcile only frozen records, never the editable form. A conflicting
      // saved value is not a license to overwrite an existing account strategy.
      const options=value.config.options??{};
      if(api.formulaKeys.some(k=>original[k]!==undefined&&options[k]!==undefined&&original[k]!==options[k]))throw Error('保存的账户公式与冻结设置冲突，已停止执行。');
      const formula=api.formulaOptionsFor({...options,...original});
      Object.assign(c,formula);
      value.strategyVersion=version;value.mode='paused';value.account.status='paused';value.account.needsResume=true;c.requireStrategySnapshot=true;
      value.config.options={...value.config.options,...formula,minProbability:c.minProbability,evidenceMode:c.evidenceMode,
        executionWindowSeconds:c.executionWindowSeconds,requirePositiveExpectancy:true};
      value.account.decision=null;value.metrics=null;
      value.decisionReason='旧账户已迁移，保留余额、账本、资金费与当前持仓。请显式继续后等待新收盘。';
    }
    if(value.account.needsResume)value.mode='paused';
    if(![...api.formulaKeys,'minProbability','evidenceMode'].every(k=>c[k]===value.config.options?.[k])){
      throw Error('模拟账户固定公式、概率阈值或证据模式不一致。');
    }
    value.scope=value.scope||'market';
    if(value.activeAsset===undefined)value.activeAsset=true;
    value.assetRegistry={...value.assetRegistry,[value.config.asset.id]:value.config.asset};
    window.TrendBridge.registerAsset?.(value.config.asset);return value;
  }
  function write(value){
    const encoded=JSON.stringify(value);localStorage.setItem(KEY,encoded);
    if(localStorage.getItem(KEY)!==encoded)throw Error('模拟账户写入未确认，已停止自动执行。');
    envelope=value;render();
  }
  function message(text,error=false){$('ppMessage').textContent=text;$('ppMessage').classList.toggle('pp-error',error);}
  function failure(error){if(error?.name!=='AbortError'){message(error?.message||String(error),true);render();}}
  async function locked(callback,skip=false){
    if(!supported)throw Error('当前浏览器不支持多标签账户锁，无法安全启动模拟盘。');
    return navigator.locks.request(LOCK,{mode:'exclusive',...(skip?{ifAvailable:true}:{})},async lock=>{
      if(!lock)return false;
      let current;try{current=read();}catch(error){hardFailure=true;throw error;}
      ownWrite=true;try{return await callback(current);}finally{ownWrite=false;}
    });
  }
  function setBusy(value){
    busy=value;
    for(const id of ['ppStart','ppPause','ppResume','ppClose','ppReset'])$(id).disabled=value||!supported;
    if(!value&&envelope){$('ppReset').disabled=!!envelope.account.position;$('ppClose').disabled=!envelope.account.position;}
  }
  function keyFor(config){
    return JSON.stringify([config.count,window.TrendEngine.strategyKey({...config.options,assetId:config.asset.id,period:config.tf})]);
  }
  function compatible(session,config){
    return !!session&&session.evidenceSnapshots===window.TrendEvidence.getSnapshots()&&
      keyFor({asset:session.asset,tf:session.tf,count:session.count,options:session.options})===keyFor(config);
  }
  function refreshResearch(config){
    const key=keyFor(config);if(refreshPromise||now()<nextResearchAt)return;
    const version=++refreshVersion;refreshController=new AbortController();
    refreshPromise=window.TrendSession.ensure(config,refreshController.signal).then(session=>{
      if(version!==refreshVersion||!compatible(session,config))return;
      research=session;researchKey=key;nextResearchAt=0;render();
    }).catch(error=>{if(version===refreshVersion&&error.name!=='AbortError'){nextResearchAt=now()+30;message('研究数据暂未更新；已有持仓保护继续。'+error.message,true);}}).finally(()=>{
      if(version===refreshVersion){refreshPromise=null;refreshController=null;schedule(nextResearchAt?5000:50);}
    });
  }
  function invalidateResearch(config){
    refreshVersion++;refreshController?.abort();refreshController=null;refreshPromise=null;nextResearchAt=0;
    try{
      const cached=config&&window.TrendScanner?.getSession(config.asset.id,config);
      research=compatible(cached,config)?cached:null;
    }catch(_){research=null;}
    researchKey=research?keyFor(config):'';liveView=null;
  }
  async function start(assetOverride=null){
    if(busy)return;setBusy(true);
    try{
      message('正在准备共享策略与历史样本…');
      const scope=$('ppScope').value;
      if(scope==='market'&&!window.TrendMarket)throw Error('全市场扫描模块尚未就绪，请稍后再试。');
      const config=scope==='market'?window.TrendMarket.getConfig():window.TrendSession.config();
      if(scope==='market'&&assetOverride)config.asset=assetOverride;
      if(!config.asset)throw Error('请先选择有效标的。');
      config.options={...config.options,...window.TrendEngine.formulaOptionsFor(config.options)};
      keyFor(config);
      const session=scope==='single'?await window.TrendSession.ensure(config):null;
      const result=await locked(current=>{
        if(current){envelope=current;render();throw Error('已有模拟账户，请继续运行现有账户，或空仓后重置。');}
        const at=now(),account=window.PaperEngine.create({...config.options,assetId:config.asset.id,period:config.tf,
          requiresFunding:config.asset.kind==='um',requireStrategySnapshot:true},at);
        const saved={schema:1,id:crypto.randomUUID(),strategyVersion:window.TrendEngine.strategyVersion,scope,activeAsset:scope==='single',
          assetRegistry:{[config.asset.id]:config.asset},config,account,mode:'running',updatedAt:at,resumeCutoff:at,metrics:null};
        try{write(saved);}catch(error){hardFailure=true;throw error;}
        return saved;
      });
      if(session&&compatible(session,config)){research=session;researchKey=keyFor(config);}
      hardFailure=false;
      if(result)message(scope==='market'?'全市场模拟账户已启动；请展开模拟工具，主动扫描或选标的。':'模拟账户已启动；按当前设置等待下一次新收盘，已有报价保护约每 5 秒检查。');
    }catch(error){failure(error);}finally{setBusy(false);schedule(50);}
  }
  async function changeMode(mode){
    if(busy)return;setBusy(true);
    try{
      await locked(current=>{
        if(!current)return;const at=now();current.mode=mode;current.updatedAt=at;
        if(mode==='running'){current.account=window.PaperEngine.resume(current.account,at);current.resumeCutoff=at;}
        write(current);
      });
      if(mode==='running'){hardFailure=false;message('已继续，等待下一次新收盘；已有持仓保护不间断。');}
      else message('已暂停新增仓位；已有仓位仍可依有效盘口保护或退出。');
    }catch(error){hardFailure=true;failure(error);}finally{setBusy(false);schedule(50);}
  }
  async function reset(){
    if(busy)return;setBusy(true);
    try{
      await locked(current=>{
        if(current?.account.position)throw Error('请先模拟平仓，再重置账户。');
        localStorage.removeItem(KEY);
        if(localStorage.getItem(KEY)!==null)throw Error('账户重置未保存。');
        envelope=null;invalidateResearch(null);hardFailure=false;orderPage=0;tradePage=0;render();
      });
      window.TrendMarket?.stopAuto();message('已重置模拟账户；下次启动使用当前共享设置。');
    }catch(error){failure(error);}finally{setBusy(false);}
  }
  async function assess(){
    const fundamental=$('ppFundamental').value,event=$('ppEvent').value,active=envelope?.config.asset.id;
    try{
      await locked(async current=>{
        if(!current?.activeAsset||current.config.asset.id!==active)throw Error('请选择当前模拟标的后再保存评估。');
        await window.TrendEvidence.saveManual({assetId:active,fundamental,event});
      });
      assessmentDirty=false;render();message('已保存当前评估（24 小时有效）；不会更改之前的收盘。');schedule(50);
    }catch(error){failure(error);}
  }
  function moveTo(current,row){
    if(current.account.position)throw Error('已有持仓，平仓后才能切换候选。');
    const asset=row.asset;window.TrendBridge.registerAsset?.(asset);
    current.account=window.PaperEngine.switchAsset(current.account,asset.id,now());
    current.id=crypto.randomUUID();current.config={...current.config,asset};current.scope='market';current.activeAsset=true;
    current.assetRegistry={...current.assetRegistry,[asset.id]:asset};current.metrics=null;current.quote=null;
    current.decisionReason='已选择 '+asset.symbol+'，等待有效收盘与新鲜报价。';current.updatedAt=now();
    assessmentDirty=false;invalidateResearch(current.config);write(current);
  }
  async function selectCandidate(row){
    if(!row?.executable||row.asset?.kind!=='um')throw Error('该合约仅作价格研究；模拟账本只支持线性永续。');
    if(busy||rotationBusy)throw Error('账户正在更新，请稍后选择。');
    window.TrendBridge.registerAsset?.(row.asset);
    if(!envelope){$('ppScope').value='market';await start(row.asset);}
    await locked(current=>{
      if(!current||current.config.asset.kind!=='um')throw Error('请先启动线性永续模拟账户；现货账户不能切换为永续。');
      if(current.config.asset.id!==row.asset.id)moveTo(current,row);
      else{current.scope='market';current.activeAsset=true;invalidateResearch(current.config);write(current);}
    });
    message('已选择 '+row.asset.symbol+'。开仓仍需共享决策通过且盘口有效。');$('ppFundamental').focus();schedule(50);
  }
  async function rotateCandidate(){
    if(rotationBusy||busy||hardFailure||!marketSnapshot||marketSnapshot.configurationStale||!supported)return;
    rotationBusy=true;
    try{await locked(current=>{
      if(!current||current.scope!=='market'||current.mode!=='running'||current.account.position||marketSnapshot.tf!==current.config.tf)return;
      const at=now(),cutoff=Math.max(current.resumeCutoff||current.account.startedAt,current.account.lastExitTime,openedAt,evidenceChangedAt);
      const chosen=row=>row.metrics?.[row.side===1?'long':'short'];
      const candidates=marketSnapshot.rows.filter(row=>{
        if(row.status!=='candidate'||!row.executable||chosen(row)?.canOpen!==true||row.signalTime<=cutoff||row.signalTime>at||
          at-row.signalTime>current.account.config.executionWindowSeconds)return false;
        const config={...current.config,asset:row.asset};
        return compatible(window.TrendScanner?.getSession(row.asset.id,config),config);
      });
      const best=candidates.sort((a,b)=>chosen(b).expectancy-chosen(a).expectancy||((b.volume24h||0)-(a.volume24h||0)))[0];
      if(best&&(!current.activeAsset||best.asset.id!==current.config.asset.id)){moveTo(current,best);message('扫描候选：'+best.asset.symbol+'；下一次报价仍会重新核验。');schedule(50);}
    },true);}catch(error){failure(error);}finally{rotationBusy=false;}
  }
  async function settlePastFunding(){
    if(fundingBusy||now()<nextFundingAt||!window.TrendBridge.fundingSince)return;
    let saved;try{saved=read();}catch(_){return;}
    if(!saved)return;
    const ids=[...new Set(saved.account.trades.filter(t=>t.exitTime>now()-86400&&t.assetId!==saved.config.asset.id).map(t=>t.assetId))];
    if(!ids.length)return;
    fundingBusy=true;nextFundingAt=now()+600;
    try{
      const events=[];
      for(const id of ids){const asset=saved.assetRegistry?.[id];if(asset)events.push(...await window.TrendBridge.fundingSince(asset,now()-172800));}
      await locked(current=>{
        if(!current||current.account.startedAt!==saved.account.startedAt)return;
        current.account=window.PaperEngine.step(current.account,{now:now(),funding:events,allowEntries:false});write(current);
      });
    }catch(_){message('旧标的迟到资金费暂未补齐，将继续重试；已有仓位保护继续。',true);}
    finally{fundingBusy=false;}
  }
  async function tick(manualClose=false){
    if(busy||hardFailure||!supported)return;
    let candidate;
    try{candidate=read();}catch(error){hardFailure=true;failure(error);return;}
    if(!candidate){envelope=null;render();return;}
    if(candidate.scope==='market'&&!candidate.activeAsset){envelope=candidate;render();schedule();void rotateCandidate();return;}
    setBusy(true);
    try{
      const live=await window.TrendBridge.live(candidate.config.asset,candidate.config.tf,undefined,{sinceFunding:candidate.account.lastFundingTime});
      liveView=live;
      await locked(current=>{
        if(!current||current.id!==candidate.id||keyFor(current.config)!==keyFor(candidate.config))return;
        if(!manualClose&&now()-(current.updatedAt||0)<3){envelope=current;render();return;}
        const at=now();if(at-current.account.updatedAt>30)current.resumeCutoff=at;
        const initialOrders=current.account.orders.length,hadPosition=!!current.account.position;
        const observation={quote:live.quote,funding:live.funding||[],fundingComplete:live.fundingComplete===true};
        const protectedAccount=window.PaperEngine.step(current.account,{...observation,now:at,allowEntries:false,manualClose});
        current={...current,account:protectedAccount,updatedAt:at,quote:live.quote};
        // Persist any protective execution before research can fail; the same lock
        // covers both phases, so another tab cannot intervene between them.
        try{write(current);}catch(error){hardFailure=true;throw error;}
        let analysis=null,decision=null,researchError=null;
        if(!manualClose){
          try{
            const usable=compatible(research,current.config)&&researchKey===keyFor(current.config);
            if(usable){analysis=window.TrendSession.decide(research,protectedAccount,live);decision=analysis.decision;}
            if(!analysis?.metrics.historyFresh)refreshResearch(current.config);
          }catch(error){researchError=error;}
        }
        const cutoff=Math.max(current.resumeCutoff||protectedAccount.startedAt,openedAt,evidenceChangedAt);
        if(decision&&(decision.time<=cutoff||hadPosition&&!protectedAccount.position)){
          decision={...decision,canOpen:false,side:0,entryReason:'等待启动、恢复或证据变更后的新收盘，不补历史开仓。'};
        }
        const next=manualClose?protectedAccount:window.PaperEngine.step(protectedAccount,{...observation,now:now(),decision,allowEntries:current.mode==='running'});
        const saved={...current,account:next,updatedAt:now(),metrics:analysis?{...analysis.metrics,evidenceRevision:evidenceChangedAt}:current.metrics,
          decisionReason:analysis?.reason??(researchError?'时点研究暂不可用，已有保护不受影响。':current.decisionReason)};
        try{write(saved);}catch(error){hardFailure=true;throw error;}
        const count=next.orders.length-initialOrders;
        if(count>0)message('已记录 '+count+' 笔模拟成交。');
        else if(!next.quality.quoteFresh)message(next.reason,true);
        else if(manualClose)message('当前无持仓可平。');
        else if(researchError)message('时点研究暂不可用；已有保护继续。'+researchError.message,true);
        else if(current.mode==='paused')message('新增仓位已暂停；保护与收盘退出仍可执行。');
        else if(refreshPromise)message('正在更新已收盘研究数据；盘口保护继续。');
        else message(next.reason||'等待下一次策略条件。');
      },!manualClose);
    }catch(error){failure(error);}finally{setBusy(false);schedule();if(!manualClose){void rotateCandidate();void settlePastFunding();}}
  }
  function schedule(delay=5000){clearTimeout(timer);timer=setTimeout(()=>tick(false),delay);}
  function metric(title,value,detail=''){
    const el=node('div','pp-metric');el.append(node('span','',title),node('strong','',value));if(detail)el.append(node('small','',detail));return el;
  }
  let assessmentAsset=null,assessmentDirty=false;
  function render(){
    $('ppAccount').hidden=!envelope;$('ppStart').hidden=!!envelope;
    for(const id of ['ppPause','ppResume','ppClose','ppReset'])$(id).hidden=!envelope;
    if(!envelope){$('ppMode').textContent='尚未启动';return;}
    const {account:a,config,mode}=envelope,p=a.position,quote=envelope.quote||liveView?.quote;
    const waiting=envelope.scope==='market'&&!envelope.activeAsset,stale=!quote||!a.quality.quoteFresh||now()-quote.time>20;
    $('ppScope').value=envelope.scope;
    $('ppPause').hidden=mode!=='running';$('ppResume').hidden=mode!=='paused';$('ppClose').disabled=busy||!p;$('ppReset').disabled=busy||!!p;
    $('ppMode').textContent=hardFailure?'保存异常 / 已停止':waiting?'等待候选':mode==='paused'?'暂停开仓 · 保护继续':stale?'等待新鲜报价':'模拟盘运行中';
    $('ppMode').classList.toggle('pp-live',!hardFailure&&!stale&&mode==='running');
    $('ppInstrument').textContent=waiting?'全市场永续 · 选择或扫描候选':(envelope.scope==='market'?'全市场轮换 · ':'单标的 · ')+
      (config.asset.name||config.asset.id)+' · '+config.asset.id+' · '+config.tf;
    $('ppUpdated').textContent='报价 '+time(quote?.time)+' · 账户 '+time(a.updatedAt);
    $('ppOrderState').textContent=p?'持有'+direction(p.side)+' · '+fmt(p.quantity,6):'无持仓 / 空仓';
    const recent=a.orders.at(-1),lastClosed=envelope.metrics?.lastClosedTime;
    $('ppLastAction').textContent=recent?'最近 '+label[recent.action]+' · '+time(recent.time)+' · '+fmt(recent.price,6):'尚无模拟成交；不导入回测成交。';
    const freshSignal=Number.isFinite(lastClosed)&&lastClosed<=now()&&lastClosed>Math.max(envelope.resumeCutoff||a.startedAt,openedAt,evidenceChangedAt)&&now()-lastClosed<=120;
    $('ppDecision').textContent=hardFailure?'暂停执行':waiting?'等待候选':stale?'不成交 · 报价无效或过期':mode==='paused'?'不新增仓位':p?'管理'+direction(p.side)+'持仓':freshSignal?'按收盘与盘口条件判断':'等待下一次新收盘';
    $('ppDecisionReason').textContent=[a.reason,envelope.decisionReason].filter(Boolean).join('；')||'等待行情与策略数据。';
    $('ppBalances').replaceChildren(metric('账户权益',fmt(a.equity),'初始 '+fmt(a.config.capital)),metric('累计净收益率',percent(a.equity/a.config.capital-1),'含浮动盈亏'),
      metric('账户余额',fmt(a.balance)),metric('已实现往返净损益',fmt(a.realized)),metric('浮动盈亏',fmt(a.unrealized),p?'入场价 '+fmt(p.entryPrice,6):'当前空仓'),
      metric('回合 / 成交',a.trades.length+' / '+a.orders.length,'只按完整往返计算已结束交易'),metric('保护止损线',p?fmt(p.stop,6):'—'),
      metric('累计手续费',fmt(a.fees,4)),metric('累计资金费',fmt(a.funding,4),'正支出 / 负收入'));
    if(assessmentAsset!==config.asset.id){assessmentAsset=config.asset.id;assessmentDirty=false;}
    let assessment=null;try{assessment=window.TrendEvidence.getManual(config.asset.id);}catch(_){/* Keep ledger rendering independent of research storage. */}
    for(const id of ['ppFundamental','ppEvent','ppSaveAssessment'])$(id).disabled=waiting||!supported;
    if(!assessmentDirty){$('ppFundamental').value=assessment?.fundamental||'unknown';$('ppEvent').value=assessment?.event||'unknown';}
    $('ppAssessmentTime').textContent=waiting?'先选择一个可模拟的合约。':(assessment?'保存 '+time(assessment.availableAt)+' · 失效 '+time(assessment.expiresAt):'未保存当前标的人工证据。')+
      ' 只用于 '+config.asset.id+'，保存起 24 小时，不改写此前收盘。综合估计还需匹配的历史样本。';
    $('ppConfig').textContent=[maLabel(a.config),triggerLabel(a.config),'一致度设底 ≥ '+rate(a.config.minAgreement),evidenceLabel(a.config.evidenceMode),'pNet 严格 > '+rate(a.config.minProbability),'E 严格 > 0',
      '单笔风险 '+rate(a.config.riskPerTrade),'单边手续费 '+(a.config.fee*100).toFixed(4)+'%','额外滑点 '+(a.config.slip*100).toFixed(4)+'%',
      'ATR '+fmt(a.config.atrMultiple,1)+' 倍',a.config.allowLong&&a.config.allowShort?'多空双向':a.config.allowLong?'只做多':'只做空'].join('；')+'。';
    renderFormula();renderLedger();
    const quality=[];
    if(!a.quality.fundingComplete&&config.asset.kind)quality.push('实时资金费不完整，暂停新增仓位');
    if(a.quality.fundingEstimated)quality.push('部分资金费使用估算标记价');
    if(stale&&!waiting)quality.push('当前报价不能用于模拟成交');
    if(a.quality.observationGap>30)quality.push('监控曾中断，按恢复后的报价处理');
    $('ppQuality').textContent='账户仅保存在当前浏览器；空仓才可重置。旧记录没有决策快照的，概率与阈值留空。'+(quality.length?' '+quality.join('；')+'。':'');
  }
  function renderFormula(){
    const raw=envelope.metrics,data=evidenceChangedAt&&!(envelope.updatedAt>=evidenceChangedAt&&raw?.evidenceRevision>=evidenceChangedAt)?null:raw;
    $('ppFormula').replaceChildren();$('ppSignalValues').replaceChildren();$('ppQuestions').replaceChildren();
    const preview=$('ppFormulaMode').value==='preview',q=envelope.quote;
    $('ppFormulaTime').textContent=data?(preview?'未收盘行情 · 不计算入场概率':'收盘 '+time(data.lastClosedTime)+(data.historyFresh?'':' · 待与实时收盘同步')):'等待已收盘研究数据';
    for(const [key,title] of [['entry','能否开仓'],['hold','是否继续持有'],['exit','何时退出'],['reverse','是否具备反手条件']]){
      const answer=data?.questions?.[key],card=node('article','tr-question'+(answer?.allowed?' tr-question-active':''));
      card.append(node('h4','',title),node('p','',answer?.text||'待收盘判断；成交还需有效盘口。'));$('ppQuestions').append(card);
    }
    if(!preview)for(const [side,title] of [['long','做多'],['short','做空']]){
      const m=data?.[side],card=node('article','pp-formula-card');
      card.append(node('h5','',title+' · '+evidenceLabel(data?.evidenceMode||envelope.account.config.evidenceMode)));
      const values=node('div','pp-formula-values');
      values.append(metric('成本后净胜率 pNet',rate(m?.pNet),fmt(m?.n??0,0)+' 笔匹配样本'),metric('成本前毛胜率',rate(m?.grossP)),
        metric('成本后净期望 E',percent(m?.expectancy)),metric('开仓阈值（严格大于）',rate(envelope.account.config.minProbability)));
      card.append(values,node('p','pp-equation',m?.known?rate(m.grossP)+' × '+percent(m.G)+' − '+rate(1-m.grossP)+' × '+rate(m.L)+' − '+percent(m.c)+' = '+percent(m.expectancy):m?.method||'证据或样本不足，概率与期望留空。'));
      if(m?.known)card.append(node('small','','95% Wilson 区间 '+rate(m.low)+' – '+rate(m.high)+' · '+(m.canOpen?'当前收盘策略资格通过':'当前未满足所有入场条件')));
      $('ppFormula').append(card);
    }
    const formula=preview?data?.preview:data?.formula,spec=formula??envelope.account.config;
    const source=preview?'未收盘 · 不进入决策':'已收盘',close=fmt(formula?.close,6);
    $('ppSignalValues').append(metric('实时买 / 卖价格',fmt(q?.ask,6)+' / '+fmt(q?.bid,6),'成交采用盘口一侧'),
      metric(source+' '+maLabel(spec),fmt(formula?.fastValue,6)+' / '+fmt(formula?.slowValue,6)),
      metric(source+' '+triggerLabel(spec),spec.triggerType==='roc'?percent(formula?.roc):fmt(formula?.upper,6)+' / '+fmt(formula?.lower,6),
        '本根价格 '+close+(spec.triggerType==='roc'?'；符号对应方向':'；显示上轨 / 下轨')),
      metric(preview?'未收盘 ATR':'收盘 ATR / 量比',preview?fmt(data?.preview?.atr,6):fmt(data?.atr,6)+' / '+fmt(data?.volumeRatio)));
    const agreement=preview?data?.preview?.agreement:data?.agreement;
    if(agreement)$('ppSignalValues').append(metric(source+'一致度（非概率）',
      '看涨 '+rate(agreement.bull)+' / 看跌 '+rate(agreement.bear)+' / 看平 '+rate(agreement.flat),
      (agreement.conflict?'多空冲突，禁止开仓；':'')+'已观测 '+agreement.knownDimensions+'/6；设底 '+rate(agreement.minAgreement)));
    if(data?.evidence&&!preview)$('ppSignalValues').append(metric('时点证据',data.evidence.id,data.evidence.source+' · '+time(data.evidence.availableAt)));
  }
  function snapshotText(snapshot){
    return snapshot?rate(snapshot.pNet)+' / '+rate(snapshot.minProbability)+' / '+percent(snapshot.expectancy)+'；'+
      fmt(snapshot.n,0)+' 笔 · '+time(snapshot.time)+(snapshot.formula?' · '+maLabel(snapshot.formula)+' · '+triggerLabel(snapshot.formula):' · 旧公式未记录')+
      (snapshot.agreement?' · 方向一致度 '+rate(snapshot.side===1?snapshot.agreement.bull:snapshot.agreement.bear)+' / 设底 '+rate(snapshot.minAgreement):' · 一致度未记录')+
      (snapshot.evidenceIds?.length?' · '+snapshot.evidenceIds.join(', '):''):'—（未记录）';
  }
  function renderLedger(){
    const {orders,trades}=envelope.account;
    const price=v=>fmt(v,Number.isFinite(v)&&v<1?6:2);
    function table(rows,page,key,cols,empty,cells){
      const pages=Math.max(1,Math.ceil(rows.length/PAGE));page=Math.min(page,pages-1);
      const body=$(key==='Order'?'ppOrders':'ppTrades');body.replaceChildren();
      const last=rows.length-page*PAGE;
      for(const row of rows.slice(Math.max(0,last-PAGE),last).reverse()){
        const tr=node('tr');for(const value of cells(row))tr.append(node('td','',String(value)));body.append(tr);
      }
      if(!rows.length){const tr=node('tr'),td=node('td','pp-no-orders',empty);td.colSpan=cols;tr.append(td);body.append(tr);}
      $('pp'+key+'Page').textContent='第 '+(page+1)+' / '+pages+' 页';$('pp'+key+'Prev').disabled=page===0;$('pp'+key+'Next').disabled=page+1>=pages;return page;
    }
    $('ppOrderCount').textContent=orders.length+' 笔成交';$('ppTradeCount').textContent=trades.length+' 笔完整往返';
    orderPage=table(orders,orderPage,'Order',9,'尚无模拟成交。',o=>[time(o.time),o.assetId,label[o.action]||o.action,price(o.price),
      fmt(o.quantity,6),Number.isFinite(o.executionCosts)?fmt(o.executionCosts,4)+'（手续费 '+fmt(o.fee,4)+'）':'手续费 '+fmt(o.fee,4),
      fmt(o.pnl,4),snapshotText(o.entryDecision),o.reason||'—']);
    tradePage=table(trades,tradePage,'Trade',8,'尚无已完成往返。',t=>[time(t.entryTime)+' / '+time(t.exitTime),t.assetId+' · '+direction(t.side),
      price(t.entryPrice)+' / '+price(t.exitPrice),fmt(t.quantity,6),(Number.isFinite(t.costs)?fmt(t.costs,4):'总成本未记录')+
      '（手续费 '+fmt(t.fees,4)+' / 资金费 '+fmt(t.funding,4)+'）'+(t.costComplete===false?' · 不完整':''),
      fmt(t.netPnl,4)+' / '+percent(t.netReturn),snapshotText(t.entryDecision),(t.entryReason||'—')+' / '+(t.exitReason||'—')]);
  }
  $('ppStart').onclick=()=>start();$('ppPause').onclick=()=>changeMode('paused');$('ppResume').onclick=()=>changeMode('running');
  $('ppClose').onclick=()=>tick(true);$('ppReset').onclick=reset;$('ppSaveAssessment').onclick=assess;
  $('ppFundamental').onchange=$('ppEvent').onchange=()=>{assessmentDirty=true;};
  $('ppFormulaMode').onchange=()=>{if(envelope)renderFormula();};
  $('ppOrderPrev').onclick=()=>{orderPage--;renderLedger();};$('ppOrderNext').onclick=()=>{orderPage++;renderLedger();};
  $('ppTradePrev').onclick=()=>{tradePage--;renderLedger();};$('ppTradeNext').onclick=()=>{tradePage++;renderLedger();};
  $('ppScope').onchange=async()=>{
    const scope=$('ppScope').value;if(!envelope)return;
    try{
      await locked(current=>{
        if(!current)return;
        if(scope==='market'&&current.config.asset.kind!=='um')throw Error('现货账户不能轮换到永续；空仓重置后可选择全市场。');
        current.scope=scope;if(scope==='single')current.activeAsset=true;write(current);
      });
      if(scope==='single')window.TrendMarket?.stopAuto();
      message(scope==='market'?'已启用全市场选标的；扫描需主动开启。':'仅跟踪当前标的；账本与持仓保持。');schedule(50);
    }catch(error){failure(error);}
  };
  window.addEventListener('trend-market-update',e=>{marketSnapshot=e.detail;void rotateCandidate();});
  window.addEventListener('trend-evidence-change',()=>{evidenceChangedAt=now();invalidateResearch(envelope?.config);render();if(envelope)schedule(50);});
  window.addEventListener('storage',e=>{
    if(e.key!==KEY||ownWrite)return;
    try{
      const previous=envelope;envelope=read();
      if(!envelope||!previous||previous.id!==envelope.id||keyFor(previous.config)!==keyFor(envelope.config))invalidateResearch(envelope?.config);
      render();if(envelope)schedule(50);
    }catch(error){hardFailure=true;failure(error);}
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();if(envelope)schedule(50);}});
  try{
    envelope=read();render();
    if(envelope)message(envelope.account.needsResume?'旧账户保留，已暂停新增仓位；请继续后等待新收盘。':'已恢复本地模拟账户；按有效报价保护，新增仓位等待新收盘。');
  }catch(error){hardFailure=true;failure(error);}
  if(!supported){message('当前环境缺少多标签互斥锁，模拟盘不能启动；可以继续使用回测。',true);$('ppStart').disabled=true;}
  if(envelope)schedule(100);
  window.PaperTrading={selectCandidate,getAccount:()=>envelope?JSON.parse(JSON.stringify(envelope)):null,
    getScanConfig:()=>envelope?.scope==='market'?JSON.parse(JSON.stringify(envelope.config)):null,refresh:()=>tick(false)};
})();
