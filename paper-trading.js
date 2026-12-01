(() => {
  'use strict';
  const KEY='candledesk-v1:paper-trading', LOCK='auto-trade-paper-account-v1';
  const $=id=>document.getElementById(id), now=()=>Date.now()/1000;
  const node=(tag,cls='',text='')=>{const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;};
  const fmt=(v,d=2)=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:d}):'—';
  const percent=v=>Number.isFinite(v)?(v>0?'+':'')+(v*100).toFixed(2)+'%':'—';
  const rate=v=>Number.isFinite(v)?(v*100).toFixed(1)+'%':'—';
  const time=v=>Number.isFinite(v)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(v*1000)):'—';
  const label={openLong:'开多',closeLong:'平多',openShort:'开空',closeShort:'平空'};
  const direction=s=>s===1?'多头':s===-1?'空头':'空仓';
  const supported=!!navigator.locks?.request;
  let envelope=null,research=null,researchKey='',lastMetrics=null,liveView=null,busy=false,timer=null,controller=null;
  let hardFailure=false,ownWrite=false,refreshPromise=null,refreshController=null,refreshVersion=0,nextResearchAt=0;
  const host=node('section','paper-panel');host.id='paperPanel';
  host.innerHTML=`
    <div class="pp-heading"><div><p class="pp-eyebrow">FORWARD PAPER TRADING</p><h3>实时模拟盘</h3><p>按实时买卖报价模拟成交，独立保存账户与订单</p></div><span id="ppMode" class="pp-badge">尚未启动</span></div>
    <p class="pp-runtime">页面开启时约每 5 秒检查报价与保护止损，新开仓信号在 K 线收盘后确认。关闭页面、断网或设备休眠期间不能持续成交；恢复后按当时价格处理，不补造过去的成交。</p>
    <div class="pp-controls"><button type="button" class="tr-primary" id="ppStart">启动模拟盘</button><button type="button" id="ppPause" hidden>暂停开仓</button><button type="button" id="ppResume" hidden>继续运行</button><button type="button" id="ppClose" hidden>模拟平仓</button><button type="button" id="ppReset" hidden>重置账户</button></div>
    <p id="ppMessage" class="pp-message" role="status" aria-live="polite">启动后从空仓开始，等待下一次新收盘信号；历史回测仓位不会转入模拟账户。</p>
    <div id="ppAccount" hidden>
      <div class="pp-account-head"><strong id="ppInstrument"></strong><span id="ppUpdated"></span></div>
      <div class="pp-result"><div><span>是否交易 / 方向</span><strong id="ppDecision">等待收盘</strong><p id="ppDecisionReason"></p></div><div><span>当前开单状况</span><strong id="ppOrderState">无持仓</strong><p id="ppLastAction"></p></div></div>
      <div id="ppBalances" class="pp-metrics"></div>
      <div class="pp-assessment"><label>本模拟账户的基本面判断<select id="ppFundamental"><option value="unknown">尚未评估</option><option value="neutral">中性 / 无冲突</option><option value="bull">偏多</option><option value="bear">偏空</option></select></label><label>本模拟账户的事件风险<select id="ppEvent"><option value="unknown">尚未评估</option><option value="normal">已评估 / 无已知重大风险</option><option value="pause">重大事件 / 暂停新开仓</option></select></label><p id="ppAssessmentTime"></p></div>
      <div class="pp-formula-head"><h4>交易公式实时数值</h4><select id="ppFormulaMode" aria-label="交易公式观察方式"><option value="preview">未收盘实时预览</option><option value="closed">已收盘执行依据</option></select><span id="ppFormulaTime"></span></div>
      <p class="pp-note">历史样本集与正式信号每根收盘更新；盘中预览按最新价量重新匹配样本，不提前开单。规则通过数用于解释条件，不是获利概率；胜率仍来自同规则已结束的历史样本。</p>
      <div id="ppFormula" class="pp-formulas"></div>
      <div id="ppSignalValues" class="pp-signal-values"></div>
      <details class="pp-config"><summary>当前模拟账户的固定参数</summary><p id="ppConfig"></p><p>调整上方回测参数不会改写此账户。需要换标的或参数时，先模拟平仓，再重置并重新启动。</p></details>
      <div class="pp-orders-head"><h4>模拟成交记录</h4><span id="ppOrderCount"></span></div>
      <div class="pp-table-scroll"><table><thead><tr><th>成交时间 UTC+8</th><th>动作</th><th>状态</th><th>成交价</th><th>数量</th><th>手续费</th><th>盈亏</th><th>触发原因</th></tr></thead><tbody id="ppOrders"></tbody></table></div>
      <p class="pp-note" id="ppQuality"></p>
    </div>`;
  const dialog=$('trendDialog');if(!dialog)return;
  const anchor=$('trStatus')||$('trReport');anchor.before(host);

  function read() {
    const raw=localStorage.getItem(KEY);if(!raw)return null;
    const value=JSON.parse(raw);
    if(value?.schema!==1||!value.config?.asset?.id||!['running','paused'].includes(value.mode))throw Error('保存的模拟账户格式不正确，已停止自动执行。');
    value.account=window.PaperEngine.restore(value.account);
    if(value.account.config.assetId!==value.config.asset.id||value.account.config.period!==value.config.tf)throw Error('模拟账户标的与配置不一致，已停止执行。');
    return value;
  }
  function write(value) {
    const encoded=JSON.stringify(value);
    localStorage.setItem(KEY,encoded);
    if(localStorage.getItem(KEY)!==encoded)throw Error('模拟账户写入未确认，已停止自动执行。');
    envelope=value;lastMetrics=value.metrics||lastMetrics;render();
  }
  function message(text,error=false) {$('ppMessage').textContent=text;$('ppMessage').classList.toggle('pp-error',error);}
  function failure(error) {
    if(error?.name==='AbortError')return;
    message(error?.message||String(error),true);render();
  }
  async function locked(callback,skip=false) {
    if(!supported)throw Error('当前浏览器不支持安全的多标签账户锁，无法启动模拟盘。请使用支持 Web Locks 的浏览器。');
    return navigator.locks.request(LOCK,{mode:'exclusive',...(skip?{ifAvailable:true}:{})},async lock=>{
      if(!lock)return false;
      let current;
      try{current=read();}catch(error){hardFailure=true;throw error;}
      ownWrite=true;
      try{return await callback(current);}finally{ownWrite=false;}
    });
  }
  function setBusy(value) {
    busy=value;
    for(const id of ['ppStart','ppPause','ppResume','ppClose','ppReset'])$(id).disabled=value||!supported;
    if(!value&&envelope){$('ppReset').disabled=!!envelope.account.position;$('ppClose').disabled=!envelope.account.position;}
  }
  function configFrom(session) {
    const {funding,asOf,...options}=session.options;
    return {asset:session.asset,tf:session.tf,count:session.count||Math.max(100,session.bars.length-250),options};
  }
  function keyFor(config) {return JSON.stringify([config.asset.id,config.tf,config.count,config.options]);}
  function refreshResearch(config) {
    const key=keyFor(config);
    if(refreshPromise||now()<nextResearchAt)return;
    const version=++refreshVersion;
    refreshController=new AbortController();
    refreshPromise=window.TrendSession.ensure(config,refreshController.signal).then(session=>{
      if(version!==refreshVersion)return;
      research=session;researchKey=key;nextResearchAt=0;render();
    }).catch(error=>{if(version===refreshVersion&&error.name!=='AbortError'){nextResearchAt=now()+30;message('研究数据暂未更新；已有持仓保护继续监测。'+error.message,true);}}).finally(()=>{
      if(version===refreshVersion){refreshPromise=null;refreshController=null;schedule(nextResearchAt?5000:50);}
    });
  }
  async function start() {
    if(busy)return;
    setBusy(true);controller=new AbortController();
    try {
      if(!supported)throw Error('当前浏览器缺少 Web Locks，无法可靠防止多标签重复模拟成交。');
      message('正在准备固定的策略参数与历史样本…');
      const session=await window.TrendSession.ensure(undefined,controller.signal),config=configFrom(session),at=now();
      const result=await locked(current=>{
        if(current){envelope=current;render();throw Error('已有模拟账户，请继续运行现有账户，或空仓后重置。');}
        const account=window.PaperEngine.create({...config.options,assetId:config.asset.id,period:config.tf,requiresFunding:!!config.asset.kind},at);
        const saved={schema:1,id:crypto.randomUUID(),config,account,mode:'running',assessment:{fundamental:'unknown',event:'unknown',asOf:at,assetId:config.asset.id},updatedAt:at,resumeCutoff:at,metrics:null};
        try{write(saved);}catch(error){hardFailure=true;throw error;}
        return saved;
      });
      research=session;researchKey=keyFor(config);hardFailure=false;
      if(result)message('模拟账户已启动。报价与止损持续检查；完成基本面和事件评估后，等待下一次新收盘信号。');
    }catch(error){failure(error);}finally{setBusy(false);controller=null;schedule(50);}
  }
  async function changeMode(mode) {
    if(busy)return;setBusy(true);
    try {
      await locked(current=>{
        if(!current)return;
        current.mode=mode;current.updatedAt=now();if(mode==='running')current.resumeCutoff=now();write(current);
      });
      if(mode==='running'){hardFailure=false;message('已继续运行，等待下一次新收盘信号；已有持仓的止损仍按最新报价处理。');}
      else message('已暂停新增仓位。报价、已有持仓的保护止损和退出判断继续运行。');
    }catch(error){hardFailure=true;failure(error);}finally{setBusy(false);schedule(50);}
  }
  async function reset() {
    if(busy)return;setBusy(true);
    try {
      await locked(current=>{
        if(current?.account.position)throw Error('请先模拟平仓，再重置账户。');
        localStorage.removeItem(KEY);
        if(localStorage.getItem(KEY)!==null)throw Error('账户重置未保存。');
        envelope=null;lastMetrics=null;liveView=null;research=null;researchKey='';refreshVersion++;refreshController?.abort();refreshController=null;refreshPromise=null;nextResearchAt=0;hardFailure=false;render();
      });
      message('模拟账户已重置。下次启动将使用当前选择的标的与参数。');
    }catch(error){failure(error);}finally{setBusy(false);}
  }
  async function assess() {
    const fundamental=$('ppFundamental').value,event=$('ppEvent').value;
    try{await locked(current=>{
      if(!current)return;
      current.assessment={fundamental,event,asOf:now(),assetId:current.config.asset.id};write(current);
    });message('本模拟账户的评估已保存，新的开仓判断将使用这组条件。');schedule(50);}catch(error){hardFailure=true;failure(error);}
  }
  async function tick(manualClose=false) {
    if(busy||hardFailure||!supported)return;
    let candidate;
    try{candidate=read();}catch(error){hardFailure=true;failure(error);return;}
    if(!candidate){envelope=null;render();return;}
    setBusy(true);controller=new AbortController();
    try {
      const live=await window.TrendBridge.live(candidate.config.asset,candidate.config.tf,controller.signal,{sinceFunding:candidate.account.lastFundingTime||candidate.account.startedAt});
      liveView=live;
      const changed=!!live.closed&&(!research||researchKey!==keyFor(candidate.config)||research.bars?.at(-1)?.time!==live.closed.time);
      if(!manualClose&&(!research||changed))refreshResearch(candidate.config);
      await locked(current=>{
        if(!current||current.id!==candidate.id)return;
        if(!manualClose&&now()-(current.updatedAt||0)<3){envelope=current;lastMetrics=current.metrics||lastMetrics;render();return;}
        // This cutoff belongs to the account, so a second tab cannot consume
        // a valid signal merely because its own JavaScript just started.
        if(now()-current.account.updatedAt>30)current.resumeCutoff=now();
        const initialOrders=current.account.orders.length,at=now();let analysis=null,decision;
        const hadPosition=!!current.account.position;
        const protectedAccount=window.PaperEngine.step(current.account,{now:at,quote:live.quote,funding:live.funding||[],fundingComplete:live.fundingComplete===true,allowEntries:current.mode==='running',manualClose});
        current={...current,account:protectedAccount,updatedAt:now(),quote:live.quote};
        try{write(current);}catch(error){hardFailure=true;throw error;}
        if(!manualClose&&research&&researchKey===keyFor(current.config)) {
          analysis=window.TrendSession.decide(research,{...current.account,assessment:current.assessment},live);
          decision=analysis?.decision;
          if(decision&&decision.time<=(current.resumeCutoff||current.account.startedAt))decision={...decision,canOpen:false,side:0,reason:(decision.reason||'')+'；恢复后等待下一次新收盘，不补历史开仓'};
          if(decision&&hadPosition&&!protectedAccount.position)decision={...decision,canOpen:false,side:0,reason:'本次已执行保护退出，等待下一次新收盘再开仓'};
        }
        const next=manualClose?current.account:window.PaperEngine.step(current.account,{now:now(),quote:live.quote,decision,funding:live.funding||[],fundingComplete:live.fundingComplete===true,allowEntries:current.mode==='running'});
        const saved={...current,account:next,updatedAt:now(),metrics:analysis?.metrics||current.metrics,decisionReason:analysis?.reason||current.decisionReason,gates:analysis?.gates||current.gates,quote:live.quote};
        // Publish a fill to the UI only after the whole new account state is stored.
        try{write(saved);}catch(error){hardFailure=true;throw error;}
        const count=next.orders.length-initialOrders;
        message(count>0?'已记录 '+count+' 笔模拟成交。':manualClose?'当前无持仓或报价暂不满足成交条件。':refreshPromise?'正在后台更新研究数据；实时保护仍在监测。':current.mode==='paused'?'新增仓位已暂停，已有仓位的保护和退出仍在监控。':next.reason||'账户已更新，等待下一次策略条件。');
        if(live.quote?.time&&at-live.quote.time>20)message('报价已过期，暂停模拟成交，等待新鲜报价。',true);
      },!manualClose);
    }catch(error){failure(error);}finally{controller=null;setBusy(false);schedule();}
  }
  function schedule(delay=5000) {clearTimeout(timer);timer=setTimeout(()=>tick(false),delay);}
  function metric(title,value,detail='') {
    const el=node('div','pp-metric');el.append(node('span','',title),node('strong','',value));if(detail)el.append(node('small','',detail));return el;
  }
  function render() {
    $('ppAccount').hidden=!envelope;$('ppStart').hidden=!!envelope;
    for(const id of ['ppPause','ppResume','ppClose','ppReset'])$(id).hidden=!envelope;
    if(!envelope){$('ppMode').textContent='尚未启动';return;}
    const {account:a,config,mode}=envelope,p=a.position,quote=envelope.quote||liveView?.quote;
    $('ppPause').hidden=mode!=='running';$('ppResume').hidden=mode!=='paused';$('ppClose').disabled=busy||!p;$('ppReset').disabled=busy||!!p;
    const stale=!quote||now()-quote.time>20;
    $('ppMode').textContent=hardFailure?'保存异常 / 已停止':stale?'等待新鲜报价':mode==='paused'?'暂停开仓 · 保护继续':'模拟盘运行中';
    $('ppMode').classList.toggle('pp-live',!hardFailure&&!stale&&mode==='running');
    $('ppInstrument').textContent=(config.asset.name||config.asset.id)+' · '+(config.asset.symbol||config.asset.id)+' · '+({'1h':'1 小时','4h':'4 小时','1d':'日线','1w':'周线'}[config.tf]||config.tf);
    $('ppUpdated').textContent='报价 '+time(quote?.time)+' · 账户 '+time(a.updatedAt);
    $('ppOrderState').textContent=p?'持有'+direction(p.side)+' · '+fmt(p.quantity,6):'无持仓 / 空仓';
    const recent=a.orders.at(-1);
    $('ppLastAction').textContent=recent?'最近 '+label[recent.action]+' · '+time(recent.time)+' · '+fmt(recent.price):'尚无模拟成交；不会导入历史回测订单。';
    const latestTime=envelope.metrics?.lastClosedTime;
    const signalFresh=Number.isFinite(latestTime)&&latestTime>(envelope.resumeCutoff||a.startedAt)&&now()-latestTime<=120;
    $('ppDecision').textContent=hardFailure?'暂停执行':stale?'不成交 · 报价过期':mode==='paused'?'不新增仓位':p?'管理'+direction(p.side)+'持仓':signalFresh?'按收盘条件判断':'等待下一次新收盘';
    $('ppDecisionReason').textContent=(p?a.reason+' ':'')+(envelope.decisionReason||a.reason||'等待行情与策略数据。');
    $('ppBalances').replaceChildren(metric('账户权益',fmt(a.equity),'初始 '+fmt(a.config.capital)),metric('账户余额',fmt(a.balance),'已实现 '+fmt(a.realized)),metric('浮动盈亏',fmt(a.unrealized),p?'入场价 '+fmt(p.entryPrice):'当前无持仓'),metric('保护止损线',p?fmt(p.stop):'—','按新鲜买卖报价检查'),metric('累计手续费',fmt(a.fees,4),'按每次成交名义金额计费'),metric('累计净资金费',fmt(a.funding,4),'正数支出 / 负数收入'));
    const assessment=envelope.assessment||{};
    if(document.activeElement!==$('ppFundamental'))$('ppFundamental').value=assessment.fundamental||'unknown';
    if(document.activeElement!==$('ppEvent'))$('ppEvent').value=assessment.event||'unknown';
    $('ppAssessmentTime').textContent='评估更新 '+time(assessment.asOf)+' · 仅用于这个模拟账户；未评估会阻止新增仓位。';
    $('ppConfig').textContent='初始资金 '+fmt(config.options.capital)+'；单笔风险 '+percent(config.options.riskPerTrade)+'；单边手续费 '+percent(config.options.fee)+'；单边额外滑点 '+percent(config.options.slip)+'；ATR '+fmt(config.options.atrMultiple,1)+' 倍；'+(config.options.allowLong&&config.options.allowShort?'多空双向':config.options.allowLong?'只做多':'只做空')+'。成交已使用买卖盘口，额外滑点代表盘口以外的执行偏差。';
    renderFormula();renderOrders();
    const quality=[];
    if(a.quality?.fundingComplete===false&&config.asset.kind)quality.push('资金费不完整，暂停新增仓位');
    if(a.quality?.fundingEstimated)quality.push('部分资金费使用估算价格');
    if(a.quality?.quoteFresh===false)quality.push('报价过期，不模拟成交');
    if(a.quality?.observationGap>30)quality.push('监控曾中断，按恢复后的报价处理');
    $('ppQuality').textContent='模拟账户保存在当前浏览器，其他设备不共享。重置仅在空仓时可用。'+(quality.length?' '+quality.join('；')+'。':'')+(hardFailure?' 保存失败后已停止模拟执行，先恢复浏览器存储再继续。':'');
  }
  function renderFormula() {
    const data=envelope.metrics||lastMetrics; $('ppFormula').replaceChildren();$('ppSignalValues').replaceChildren();
    const preview=$('ppFormulaMode').value==='preview';
    $('ppFormulaTime').textContent=data?(preview?'实时预览 · '+time(envelope.quote?.time)+' · 不提前开单':'正式信号截至 '+time(data.lastClosedTime)):'等待首次行情更新';
    for(const [side,title] of [['long','做多'],['short','做空']]) {
      const m=(preview?data?.preview?.[side]:data?.[side])||data?.[side]||{},card=node('article','pp-formula-card'),score=data?.score;
      card.append(node('h5','',title+' · '+(Number.isFinite(m.passed)?fmt(m.passed,0)+' / '+fmt(m.total||5,0)+' 条件通过':score?fmt(score[side+'Passed'],0)+' / '+fmt(score[side+'Total'],0)+' 条件通过':'等待数据')));
      const values=node('div','pp-formula-values');
      values.append(metric('成本前胜率 p',m.known?rate(m.p):'样本不足',fmt(m.n||0,0)+' 笔历史样本'),metric('平均毛盈利 G',m.known?percent(m.G):'—'),metric('平均毛亏损 L',m.known?rate(m.L):'—'),metric('交易成本 c',m.known?percent(m.c):'—'));
      card.append(values,node('p','pp-equation',m.known?rate(m.p)+' × '+percent(m.G)+' − '+rate(1-m.p)+' × '+rate(m.L)+' − '+percent(m.c)+' = '+percent(m.expectancy):'p × G − (1 − p) × L − c = 暂无足够证据'));
      const summary=node('strong',Number.isFinite(m.expectancy)&&m.expectancy>0?'pp-positive':'pp-muted',m.known?'每笔净期望 '+percent(m.expectancy):'不输出虚假百分比');card.append(summary);
      card.append(node('small','','趋势 '+(m.trend?'通过':'未通过')+' · 突破 '+(m.breakout?'通过':'未通过')+(Number.isFinite(m.netP)?' · 净获利概率 '+rate(m.netP):'')+(Number.isFinite(m.low)?' · 净胜率区间 '+rate(m.low)+' – '+rate(m.high):'')));
      $('ppFormula').append(card);
    }
    if(data){
      $('ppSignalValues').append(metric('实时买 / 卖报价',fmt(envelope.quote?.ask)+' / '+fmt(envelope.quote?.bid),'模拟成交采用盘口一侧'),metric('收盘 EMA20 / EMA50',fmt(data.emaFast)+' / '+fmt(data.emaSlow),'正式趋势判定'),metric('收盘 ATR / 量比',fmt(data.atr)+' / '+fmt(data.volumeRatio),'波动与量价特征'));
      if(data.preview)$('ppSignalValues').append(metric('未收盘价格预览',fmt(data.preview.price??data.preview.close),'预览 EMA20 '+fmt(data.preview.emaFast)+'；不提前开仓'));
    }
  }
  function renderOrders() {
    const orders=envelope.account.orders; $('ppOrders').replaceChildren();
    $('ppOrderCount').textContent=orders.length+' 笔成交 · 最近 30 笔';
    for(const order of orders.slice(-30).reverse()){
      const row=node('tr');
      const cells=[time(order.time),label[order.action]||order.action,order.status==='filled'?'模拟已成交':order.status,fmt(order.price,order.price<1?6:2),fmt(order.quantity,6),fmt(order.fee,4),Number.isFinite(order.pnl)?fmt(order.pnl):'—',order.reason||'—'];
      cells.forEach((text,i)=>row.append(node('td',i===1?'pp-action-'+order.action:'',String(text))));$('ppOrders').append(row);
    }
    if(!orders.length){const row=node('tr'),cell=node('td','pp-no-orders','尚无模拟成交。已启动账户会在新收盘信号满足全部开仓条件时下模拟单。');cell.colSpan=8;row.append(cell);$('ppOrders').append(row);}
  }
  $('ppStart').onclick=start;$('ppPause').onclick=()=>changeMode('paused');$('ppResume').onclick=()=>changeMode('running');$('ppClose').onclick=()=>tick(true);$('ppReset').onclick=reset;
  $('ppFundamental').onchange=assess;$('ppEvent').onchange=assess;
  $('ppFormulaMode').onchange=()=>{if(envelope)renderFormula();};
  window.addEventListener('storage',event=>{if(event.key===KEY&&!ownWrite){try{envelope=read();lastMetrics=envelope?.metrics||null;render();schedule(50);}catch(error){hardFailure=true;failure(error);}}});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();schedule(50);}});
  try{envelope=read();lastMetrics=envelope?.metrics||null;render();if(envelope)message('已恢复本浏览器的模拟账户。按当前报价管理已有持仓，新的开仓等待下一次新收盘信号。');}catch(error){hardFailure=true;failure(error);}
  if(!supported){message('当前环境不支持账户互斥锁，模拟盘暂不能启动；可继续使用历史回测。',true);$('ppStart').disabled=true;}
  schedule(100);
  window.PaperTrading={getAccount:()=>envelope?JSON.parse(JSON.stringify(envelope)):null,refresh:()=>tick(false)};
})();
