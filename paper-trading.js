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
  const researchTab=window.location?.search?.includes('trendAsset=')===true;
  const supported=!researchTab && !!navigator.locks?.request;
  const maLabel=f=>f.maType.toUpperCase()+f.fast+' / '+f.maType.toUpperCase()+f.slow;
  const triggerLabel=f=>f.triggerType==='roc'?'ROC('+f.breakout+')':'前 '+f.breakout+' 根高低价通道';
  let envelope=null,research=null,busy=false,ticking=false,timer=null;
  let hardFailure=false,ownWrite=false,refreshPromise=null,refreshController=null,refreshVersion=0,nextResearchAt=0;
  let fundingBusy=false,nextFundingAt=0,orderPage=0,tradePage=0;
  const container=$('trPaperPanel');if(!container)return;
  container.innerHTML=`
    <div class="tr-controls">
      <span id="ppInstrument" class="tr-note">启动时锁定上方标的与策略设置。</span>
      <div class="pp-actions"><button type="button" class="tr-primary" id="ppStart">启动模拟盘</button><button type="button" id="ppPause" hidden>暂停开仓</button><button type="button" class="tr-primary" id="ppResume" hidden>继续运行</button><button type="button" id="ppClose" hidden>模拟平仓</button><button type="button" id="ppReset" hidden>重置账户</button></div>
    </div>
    <p id="ppMessage" class="tr-status" role="status" aria-live="polite">模拟成交使用实时买卖报价，账本保存在当前浏览器。</p>
    <section id="ppEmpty" class="tr-empty"><h3>尚未启动模拟账户</h3><p>选择标的和周期后点击「启动模拟盘」。账户从空仓开始，下次 K 线收盘时判断能否开仓。</p></section>
    <div id="ppAccount" hidden>
      <section class="tr-position" aria-label="模拟账户持仓">
        <div><span>当前模拟持仓</span><strong id="ppOrderState"></strong><small id="ppPositionDetail"></small></div>
        <div><span>保护止损线</span><strong id="ppStop"></strong><small id="ppQuote"></small></div>
        <div class="tr-position-reason"><span id="ppMode"></span><p id="ppDecisionReason"></p><small id="ppUpdated"></small></div>
      </section>
      <section class="tr-questions" id="ppQuestions" aria-label="已收盘策略四问"></section>
      <section class="tr-performance"><div class="tr-section-head"><h3>账户表现</h3><span class="tr-note" id="ppLastAction"></span></div>
        <div id="ppBalances" class="tr-metrics"></div>
        <details class="pp-config tr-note"><summary>本账户固定策略参数</summary><p id="ppConfig"></p></details>
      </section>
      <section class="tr-box"><div class="tr-section-head"><h3>模拟成交明细</h3><span class="tr-note" id="ppOrderCount"></span></div>
        <div class="tr-table-scroll"><table><thead><tr><th>成交时间 UTC+8</th><th>标的</th><th>动作</th><th>成交价</th><th>数量</th><th>本次执行成本</th><th>往返净损益</th><th>开仓时 pNet / 阈值 / E</th><th>原因</th></tr></thead><tbody id="ppOrders"></tbody></table></div>
        <div class="tr-pagination"><span id="ppOrderPage"></span><div><button type="button" id="ppOrderPrev">上一页</button><button type="button" id="ppOrderNext">下一页</button></div></div>
      </section>
      <section class="tr-box"><div class="tr-section-head"><h3>已完成往返交易</h3><span class="tr-note" id="ppTradeCount"></span></div>
        <div class="tr-table-scroll"><table><thead><tr><th>开仓 / 退出时间 UTC+8</th><th>标的与方向</th><th>开仓 / 退出价</th><th>数量</th><th>往返总成本</th><th>净损益 / 净收益率</th><th>开仓时 pNet / 阈值 / E</th><th>开仓 / 退出原因</th></tr></thead><tbody id="ppTrades"></tbody></table></div>
        <div class="tr-pagination"><span id="ppTradePage"></span><div><button type="button" id="ppTradePrev">上一页</button><button type="button" id="ppTradeNext">下一页</button></div></div>
      </section>
      <p class="tr-warnings" id="ppQuality"></p>
    </div>`;

  function read(onMigration){
    const raw=localStorage.getItem(KEY);if(!raw)return null;
    const value=JSON.parse(raw);
    if(value?.schema!==1||!value.config?.asset?.id||!['running','paused'].includes(value.mode))throw Error('保存的模拟账户格式不正确，已停止自动执行。');
    const original=value.account?.config??{};
    value.account=window.PaperEngine.restore(value.account);
    const c=value.account.config,api=window.TrendEngine,version=api.strategyVersion;
    if(c.assetId!==value.config.asset.id||c.period!==value.config.tf)throw Error('模拟账户标的与配置不一致，已停止执行。');
    const migrateStrategy=value.strategyVersion!==version||!c.requireStrategySnapshot||original.minAgreement===undefined||
      c.evidenceMode!=='technical'||value.config.options?.evidenceMode!=='technical';
    const migrateScope=value.scope!=='single'||value.activeAsset!==true;
    if(migrateStrategy){
      // The saved account and its frozen options are the two sources for an older formula.
      const options=value.config.options??{};
      if(api.formulaKeys.some(k=>original[k]!==undefined&&options[k]!==undefined&&original[k]!==options[k]))throw Error('保存的账户公式与冻结设置冲突，已停止执行。');
      const formula=api.formulaOptionsFor({...options,...original});
      Object.assign(c,formula,{evidenceMode:'technical'});
      value.strategyVersion=version;value.mode='paused';value.account.status='paused';value.account.needsResume=true;c.requireStrategySnapshot=true;
      value.config.options={...value.config.options,...formula,minProbability:c.minProbability,evidenceMode:c.evidenceMode,
        executionWindowSeconds:c.executionWindowSeconds,requirePositiveExpectancy:true};
      value.account.decision=null;value.metrics=null;
      value.decisionReason='账户已迁移至单标的技术策略。持仓保护继续，点击「继续运行」后从下一次收盘判断开仓。';
    }else if(migrateScope){
      value.decisionReason='已按单标的恢复 '+value.config.asset.id+'。'+(value.account.needsResume?'点击「继续运行」后等待新收盘。':'');
    }
    if(value.account.needsResume)value.mode='paused';
    if(![...api.formulaKeys,'minProbability','evidenceMode'].every(k=>c[k]===value.config.options?.[k])){
      throw Error('模拟账户固定公式、概率阈值或证据模式不一致。');
    }
    value.scope='single';value.activeAsset=true;
    value.assetRegistry={...value.assetRegistry,[value.config.asset.id]:value.config.asset};
    window.TrendBridge.registerAsset?.(value.config.asset);
    if(migrateStrategy||migrateScope)onMigration?.(value);
    return value;
  }
  function persist(value){
    const encoded=JSON.stringify(value);localStorage.setItem(KEY,encoded);
    if(localStorage.getItem(KEY)!==encoded)throw Error('模拟账户写入未确认，已停止自动执行。');
  }
  function write(value){persist(value);envelope=value;render();}
  function message(text,error=false){$('ppMessage').textContent=text;$('ppMessage').classList.toggle('tr-error',error);}
  function failure(error,context=''){if(error?.name!=='AbortError'){message(context+(error?.message||String(error)),true);render();}}
  async function locked(callback,skip=false){
    if(!supported)throw Error('当前浏览器不支持多标签账户锁，无法安全启动模拟盘。');
    return navigator.locks.request(LOCK,{mode:'exclusive',...(skip?{ifAvailable:true}:{})},async lock=>{
      if(!lock)return false;
      let current;try{current=read(persist);}catch(error){hardFailure=true;throw error;}
      ownWrite=true;try{return await callback(current);}finally{ownWrite=false;}
    });
  }
  function setBusy(value){
    busy=value;
    for(const id of ['ppStart','ppPause','ppResume','ppClose','ppReset'])$(id).disabled=value||!supported;
    if(!value&&envelope){$('ppReset').disabled=!supported||!!envelope.account.position;$('ppClose').disabled=!supported||!envelope.account.position;}
  }
  function keyFor(config){
    return JSON.stringify([config.count,window.TrendEngine.strategyKey({...config.options,assetId:config.asset.id,period:config.tf})]);
  }
  function compatible(session,config){
    return !!session&&keyFor(session)===keyFor(config);
  }
  function refreshResearch(config){
    if(refreshPromise||now()<nextResearchAt)return;
    const version=++refreshVersion;refreshController=new AbortController();
    refreshPromise=window.TrendSession.ensure(config,refreshController.signal).then(session=>{
      if(version!==refreshVersion||!compatible(session,config))return;
      research=session;nextResearchAt=0;render();
    }).catch(error=>{if(version===refreshVersion&&error.name!=='AbortError'){nextResearchAt=now()+30;message('研究数据暂未更新；已有持仓保护继续。'+error.message,true);}}).finally(()=>{
      if(version===refreshVersion){refreshPromise=null;refreshController=null;schedule(nextResearchAt?5000:50);}
    });
  }
  function invalidateResearch(){
    refreshVersion++;refreshController?.abort();refreshController=null;refreshPromise=null;nextResearchAt=0;
    research=null;
  }
  async function start(){
    if(busy)return;setBusy(true);
    try{
      message('正在准备共享策略与历史样本…');
      const config=window.TrendSession.config();
      if(!config.asset)throw Error('请先选择有效标的。');
      config.options={...config.options,...window.TrendEngine.formulaOptionsFor(config.options)};
      const session=await window.TrendSession.ensure(config);
      const result=await locked(current=>{
        if(current){envelope=current;render();throw Error('已有模拟账户，请继续运行现有账户，或空仓后重置。');}
        const at=now(),account=window.PaperEngine.create({...config.options,assetId:config.asset.id,period:config.tf,
          requiresFunding:config.asset.kind==='um',requireStrategySnapshot:true},at);
        const saved={schema:1,id:crypto.randomUUID(),strategyVersion:window.TrendEngine.strategyVersion,scope:'single',activeAsset:true,
          assetRegistry:{[config.asset.id]:config.asset},config,account,mode:'running',updatedAt:at,resumeCutoff:at,metrics:null};
        try{write(saved);}catch(error){hardFailure=true;throw error;}
        return saved;
      });
      if(compatible(session,config))research=session;
      hardFailure=false;
      if(result)message('模拟账户已启动，等待下一根 K 线收盘。');
    }catch(error){failure(error);}finally{setBusy(false);schedule(50);}
  }
  async function changeMode(mode){
    if(busy)return;setBusy(true);
    try{
      await locked(current=>{
        if(!current)return;const at=now();current.mode=mode;current.updatedAt=at;
        if(mode==='running'){
          current.account=window.PaperEngine.resume(current.account,at);current.resumeCutoff=at;
          current.decisionReason=current.account.reason;
        }
        write(current);
      });
      if(mode==='running'){hardFailure=false;message('已继续运行，等待下一次收盘。持仓按实时买卖报价检查保护线。');}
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
        envelope=null;invalidateResearch();hardFailure=false;orderPage=0;tradePage=0;render();
      });
      message('已重置模拟账户，下次启动使用当前共享设置。');
    }catch(error){failure(error);}finally{setBusy(false);}
  }
  async function settlePastFunding(){
    // An older account may still receive funding on a completed trade in a different asset.
    if(fundingBusy||now()<nextFundingAt||!window.TrendBridge.fundingSince)return;
    let saved;try{saved=read();}catch(_){return;}
    if(!saved)return;
    const ids=[...new Set(saved.account.trades.filter(t=>t.exitTime>now()-86400&&t.assetId!==saved.config.asset.id).map(t=>t.assetId))];
    if(!ids.length)return;
    fundingBusy=true;nextFundingAt=now()+600;
    try{
      const events=[];
      for(const id of ids){const asset=saved.assetRegistry?.[id];if(asset)events.push(...await window.TrendBridge.fundingSince(asset,now()-172800));}
      if(!events.length)return;
      await locked(current=>{
        if(!current||current.account.startedAt!==saved.account.startedAt)return;
        current.account=window.PaperEngine.step(current.account,{now:now(),funding:events,allowEntries:false});write(current);
      });
    }catch(_){message('旧标的迟到资金费暂未补齐，将继续重试；已有仓位保护继续。',true);}
    finally{fundingBusy=false;}
  }
  async function tick(manualClose=false){
    if(busy||(!manualClose&&ticking)||hardFailure||!supported)return;
    let candidate;
    try{candidate=read();}catch(error){hardFailure=true;failure(error);return;}
    if(!candidate){envelope=null;render();return;}
    if(manualClose)setBusy(true);else ticking=true;
    let live;
    try{
      live=await window.TrendBridge.live(candidate.config.asset,candidate.config.tf,undefined,{sinceFunding:candidate.account.lastFundingTime});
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
            // The bridge pairs the confirmed bar with its last available pre-close sample.
            if(compatible(research,current.config)){analysis=window.TrendSession.decide(research,protectedAccount,live);decision=analysis.decision;}
            if(!analysis?.metrics.historyFresh)refreshResearch(current.config);
          }catch(error){researchError=error;}
        }
        const cutoff=Math.max(current.resumeCutoff||protectedAccount.startedAt,openedAt);
        if(decision&&(decision.time<=cutoff||hadPosition&&!protectedAccount.position)){
          decision={...decision,canOpen:false,side:0,entryReason:'等待启动或恢复后的下一次收盘。'};
        }
        const next=manualClose?protectedAccount:window.PaperEngine.step(protectedAccount,{...observation,now:now(),decision,allowEntries:current.mode==='running'});
        const saved={...current,account:next,updatedAt:now(),metrics:analysis?.metrics??current.metrics,
          decisionReason:next.needsResume?current.decisionReason:analysis?.reason??(researchError?'收盘研究数据暂不可用，持仓保护继续。':current.decisionReason)};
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
    }catch(error){failure(error,live?'':'实时报价暂不可用，等待有效报价检查保护线。');}finally{
      if(manualClose)setBusy(false);else{ticking=false;void settlePastFunding();}
      schedule();
    }
  }
  function schedule(delay=5000){if(!supported)return;clearTimeout(timer);timer=setTimeout(()=>tick(false),delay);}
  function metric(title,value,detail=''){
    const el=node('div','tr-metric');
    el.append(node('span','',title),node('strong','',value));
    if(detail)el.append(node('small','',detail));
    return el;
  }
  function render(){
    $('ppEmpty').hidden=!!envelope;$('ppAccount').hidden=!envelope;$('ppStart').hidden=!!envelope;
    for(const id of ['ppPause','ppResume','ppClose','ppReset'])$(id).hidden=!envelope;
    if(!envelope){$('ppInstrument').textContent='启动时锁定上方标的与策略设置。';return;}
    const {account:a,config,mode,metrics,quote}=envelope,p=a.position;
    const stale=!quote||!a.quality.quoteFresh||now()-quote.time>a.config.quoteMaxAge;
    $('ppPause').hidden=mode!=='running';$('ppResume').hidden=mode!=='paused';
    $('ppClose').disabled=busy||!supported||!p;$('ppReset').disabled=busy||!supported||!!p;
    $('ppInstrument').textContent=[config.asset.name,config.asset.id,config.tf].filter(Boolean).join(' · ');
    $('ppOrderState').textContent=direction(p?.side);
    $('ppPositionDetail').textContent=p?'数量 '+fmt(p.quantity,6)+' · 入场价 '+fmt(p.entryPrice,6):'等待收盘开仓信号';
    $('ppStop').textContent=p?fmt(p.stop,6):'—';
    $('ppQuote').textContent=quote?'买一 '+fmt(quote.bid,6)+' / 卖一 '+fmt(quote.ask,6):'等待买卖报价';
    $('ppMode').textContent=researchTab?'原模拟账户 · 只读快照':hardFailure?'自动执行已停止':mode==='paused'?'暂停开仓 · 保护继续':stale?'等待新鲜报价':'模拟盘运行中';
    $('ppDecisionReason').textContent=a.needsResume?(envelope.decisionReason||a.reason):[...new Set([envelope.decisionReason,a.reason].filter(Boolean))].join(' ');
    $('ppUpdated').textContent='报价 '+time(quote?.time)+' · 收盘 '+time(metrics?.lastClosedTime)+(metrics?.historyFresh===false?'（待同步）':'');
    const recent=a.orders.at(-1);
    $('ppLastAction').textContent=recent?'最近'+label[recent.action]+' · '+time(recent.time)+' · '+fmt(recent.price,6):'尚无模拟成交';
    const closed=metrics?.historyFresh?metrics:null;
    $('ppQuestions').replaceChildren();
    for(const [key,title] of [['entry','能否开仓'],['hold','是否继续持有'],['exit','何时退出'],['reverse','是否具备反手条件']]){
      const answer=closed?.questions?.[key],card=node('article','tr-question'+(answer?.allowed?' tr-question-active':''));
      card.append(node('h4','',title),node('strong','',answer?(answer.allowed?'条件成立':'尚未成立'):'等待收盘'));
      if(answer?.text)card.append(node('p','',answer.text));
      $('ppQuestions').append(card);
    }
    $('ppBalances').replaceChildren(metric('账户权益',fmt(a.equity),'初始 '+fmt(a.config.capital)),metric('累计净收益率',percent(a.equity/a.config.capital-1),'含浮动盈亏'),
      metric('账户余额',fmt(a.balance)),metric('已实现往返净损益',fmt(a.realized)),metric('浮动盈亏',fmt(a.unrealized)),
      metric('往返 / 成交',a.trades.length+' / '+a.orders.length),metric('累计手续费',fmt(a.fees,4)),metric('累计资金费',fmt(a.funding,4),'正支出 / 负收入'));
    for(const [side,title] of [['long','做多'],['short','做空']]){
      const stats=closed?.[side];
      if(stats?.known)$('ppBalances').append(metric(title+'净胜率 / 净期望',rate(stats.pNet)+' / '+percent(stats.expectancy),fmt(stats.n,0)+' 笔收盘匹配样本'));
    }
    $('ppConfig').textContent=[maLabel(a.config),triggerLabel(a.config),'一致度设底 ≥ '+rate(a.config.minAgreement),'技术模式','pNet > '+rate(a.config.minProbability),'E > 0',
      '单笔风险 '+rate(a.config.riskPerTrade),'单边手续费 '+(a.config.fee*100).toFixed(4)+'%','额外滑点 '+(a.config.slip*100).toFixed(4)+'%',
      'ATR '+fmt(a.config.atrMultiple,1)+' 倍',a.config.allowLong&&a.config.allowShort?'多空双向':a.config.allowLong?'只做多':'只做空'].join(' · ');
    renderLedger();
    const quality=[];
    if(!a.quality.fundingComplete&&config.asset.kind)quality.push('实时资金费不完整，暂停新增仓位');
    if(a.quality.fundingEstimated)quality.push('部分资金费使用估算标记价');
    if(stale)quality.push('等待可用于模拟成交的报价');
    if(a.quality.observationGap>30)quality.push('监控曾中断，按恢复后的报价处理');
    $('ppQuality').textContent=quality.join('。');$('ppQuality').hidden=!quality.length;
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
        const tr=node('tr');cells(row).forEach((value,i)=>tr.append(node('td',i>=cols-2?'tr-reason-cell':'',String(value))));body.append(tr);
      }
      if(!rows.length){const tr=node('tr'),td=node('td','tr-empty-table',empty);td.colSpan=cols;tr.append(td);body.append(tr);}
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
  $('ppClose').onclick=()=>tick(true);$('ppReset').onclick=reset;
  $('ppOrderPrev').onclick=()=>{orderPage--;renderLedger();};$('ppOrderNext').onclick=()=>{orderPage++;renderLedger();};
  $('ppTradePrev').onclick=()=>{tradePage--;renderLedger();};$('ppTradeNext').onclick=()=>{tradePage++;renderLedger();};
  function restoreLocal(){
    let migrated=false;
    const previous=envelope;envelope=read(()=>{migrated=true;});
    if(!envelope||!previous||previous.id!==envelope.id||keyFor(previous.config)!==keyFor(envelope.config))invalidateResearch();
    render();
    // Re-read under the account lock before saving a migration, even when quotes are offline.
    if(migrated&&supported)locked(current=>{envelope=current;render();}).catch(error=>{hardFailure=true;failure(error);});
  }
  window.addEventListener('storage',e=>{
    if(e.key!==KEY||ownWrite)return;
    try{
      restoreLocal();if(envelope)schedule(50);
    }catch(error){hardFailure=true;failure(error);}
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();if(envelope)schedule(50);}});
  try{
    restoreLocal();
    if(envelope)message(envelope.account.needsResume?(envelope.decisionReason||envelope.account.reason):'已恢复本地模拟账户。持仓按有效报价保护，新开仓等待下一次收盘。');
  }catch(error){hardFailure=true;failure(error);}
  if(!supported){message(researchTab?'此合约研究标签只读显示原模拟账户。可从行情首页的「趋势交易」管理原账户。':'当前环境缺少多标签账户锁，模拟盘无法执行。',!researchTab);setBusy(false);}
  if(envelope)schedule(100);
  window.PaperTrading={getAccount:()=>envelope?JSON.parse(JSON.stringify(envelope)):null,refresh:()=>tick(false)};
})();
