(() => {
  'use strict';
  const P=AutoPortfolio, $=id=>document.getElementById(id);
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=(n,d=2)=>Number.isFinite(n)?n.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
  const signed=n=>(n>0?'+':'')+fmt(n);
  const price=n=>Number.isFinite(n)?Number(n.toPrecision(7)).toLocaleString('en-US',{maximumFractionDigits:10}):'—';
  const time=(t,day=false)=>t?new Date(t*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',...(day?{month:'2-digit',day:'2-digit'}:{}),hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'—';
  const side=n=>n===1?'做多':n===-1?'做空':'观察';
  const labels={candidate:'候选',blocked:'门槛拦截',insufficient:'样本不足',error:'数据异常',research_only:'仅观察',no_signal:'无信号',waiting:'待筛选',prefiltered:'初筛拦截'};
  const phases={discovering:'发现合约',screening:'筛选已收盘 K 线',researching:'核算策略门槛',complete:'覆盖完成',rate_limited:'限流退避',error:'扫描异常',cancelled:'扫描中止'};
  const pill=t=>'<span class="pill '+(['入选','持仓','已对账'].includes(t)?'good':['拦截','门槛拦截','样本不足','待核'].includes(t)?'warn':t==='数据异常'?'bad':'')+'">'+esc(t)+'</span>';
  let desk, replay=null, replayTimer=null, replayPrefs={...P.defaults}, tab='candidates', selected='', page=0, frame=0;
  let ready=false;
  const book=()=>replay?.book??desk.book;
  const visibleRound=()=> $('roundChoice').value==='previous' && book().previousRound ? book().previousRound : book().round;
  const schedule=()=>{if(!frame) frame=requestAnimationFrame(()=>{frame=0;if(ready) draw();});};
  function set(id,value){const node=$(id);if(node.textContent!==String(value)) node.textContent=value;}
  function pnl(id,n){set(id,signed(n));$(id).className=n>0?'positive':n<0?'negative':'';}
  function chart(points) {
    const canvas=$('curve'), box=canvas.getBoundingClientRect(), dpr=Math.min(devicePixelRatio||1,3);
    if(!box.width || !box.height) return;
    const width=Math.round(box.width*dpr),height=Math.round(box.height*dpr);
    if(canvas.width!==width || canvas.height!==height){canvas.width=width;canvas.height=height;}
    const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);
    const w=box.width,h=box.height,left=0,right=w-56,top=11,bottom=h-20;
    ctx.clearRect(0,0,w,h);ctx.font='10px ui-monospace, monospace';
    const values=points.map(p=>p.value),min=Math.min(P.CAPITAL,...values),max=Math.max(P.CAPITAL,...values);
    const span=Math.max(max-min,0.02),lo=min-span*.12,hi=max+span*.15;
    const y=v=>top+(hi-v)/(hi-lo)*(bottom-top), start=points[0]?.time??0,end=points.at(-1)?.time??0;
    const x=t=>left+(t-start)/Math.max(1,end-start)*(right-left);
    for(let i=0;i<3;i++){
      const y0=top+(bottom-top)*i/2;ctx.strokeStyle='#ffffff1c';ctx.lineWidth=1;ctx.setLineDash([3,5]);
      ctx.beginPath();ctx.moveTo(0,y0);ctx.lineTo(right,y0);ctx.stroke();
      if(points.length>1 || i===1){ctx.fillStyle='#a3b7c2';ctx.textAlign='right';ctx.fillText(fmt(points.length>1?hi-(hi-lo)*i/2:P.CAPITAL,2),w,y0+3);}
    }
    $('plotNote').hidden=points.length>1;
    set('plotNote',points.length?'初始净值已记录，等待下一次估值':'等待第一笔账本记录');
    if(points.length>1){
      const path=new Path2D();points.forEach((p,i)=>{if(i)path.lineTo(x(p.time),y(p.value));else path.moveTo(x(p.time),y(p.value));});
      const fill=new Path2D(path);fill.lineTo(right,bottom);fill.lineTo(left,bottom);fill.closePath();
      const gradient=ctx.createLinearGradient(0,top,0,bottom);gradient.addColorStop(0,'#e5bf7548');gradient.addColorStop(1,'#e5bf7501');ctx.fillStyle=gradient;ctx.fill(fill);
      ctx.setLineDash([]);ctx.strokeStyle='#ebc57c';ctx.lineWidth=2;ctx.lineJoin='round';ctx.stroke(path);
      ctx.beginPath();ctx.arc(right,y(points.at(-1).value),3.1,0,Math.PI*2);ctx.fillStyle='#f7dca1';ctx.fill();
      ctx.fillStyle='#a3b7c2';ctx.textAlign='left';ctx.fillText(time(start).slice(0,5),0,h-3);
      ctx.textAlign='center';ctx.fillText(time((start+end)/2).slice(0,5),right/2,h-3);ctx.textAlign='right';ctx.fillText(time(end).slice(0,5),right,h-3);
    }
    canvas.setAttribute('aria-label',points.length?'净值曲线，最新 '+fmt(points.at(-1).value)+' USDT，共 '+points.length+' 个记录点':'尚无净值采样，初始模拟资金 10,000 USDT');
  }
  function status() {
    if(!ready) return;
    const at=Date.now()/1000, offline=!navigator.onLine, cooling=Math.max(desk.book.retryAt,TrendScanner.retryAt())>at;
    let label,reason,next,age;
    const emergency=book().emergency, pending=book().lots.filter(l=>l.emergency&&!l.emergency.confirmedAt);
    if(replay){
      label=replay.title; reason=['','读取固定场景的已收盘信号','同一策略和模拟撮合引擎已执行排序与风控','保留已有仓位并核对资金费','已模拟跳空退出，可在成交复盘中对账'][replay.stage];
      next=replay.stage===4?'回放结束':'演示时间推进'; age=time(replay.now); set('freshLabel','样本时钟 UTC+8');
    } else {
      label=desk.fatal?'停写保护':desk.role!=='主标签'?'只读标签':offline?(desk.mode==='stopped'&&!desk.book.lots.some(P.outstanding)?'已停机 · 浏览器离线':'浏览器离线'):cooling?'限流退避':desk.recovering?(desk.book.lots.some(P.outstanding)?'持仓核对中':'正在核对行情'):
        desk.mode==='paused'?'已暂停新开仓':desk.scanning?'正在扫描':desk.mode==='running'?'自动模拟运行中':desk.book.lots.some(P.outstanding)?'仅管理已有仓位':'已停机';
      reason=desk.fatal || (desk.role==='只读' && desk.locks?'其他标签持有写入权，此处同步查看账本':offline?'恢复连接后先核对止损和资金费':cooling?'按 Retry-After 暂停请求，恢复后优先补算持仓':
        desk.progress && desk.mode==='running' && !desk.recovering?(phases[desk.progress.phase]||'扫描中')+'，完成整轮覆盖后才可开仓':desk.reason);
      next=cooling?time(Math.max(desk.book.retryAt,TrendScanner.retryAt())):desk.mode==='stopped'?'待启动':desk.scanning?'本轮进行中':time(desk.nextScan);
      const seconds=Math.max(0,Math.floor(at-desk.lastSource));
      age=!desk.lastSource?'待接收':seconds>125?'已过期 · '+Math.floor(seconds/60)+' 分钟':seconds+' 秒前';
      set('freshLabel','行情新鲜度');
    }
    if(emergency && !emergency.resumedAt && (replay || !desk.fatal) && (pending.length || (replay||desk.mode==='stopped'))){
      label=pending.length?'紧急全平待处理':'紧急停机 · 已全部核实退出';
      reason=pending.length?'待处理 '+pending.length+' 仓 · '+pending[0].asset.symbol+' · '+(!replay&&offline?'浏览器离线':!replay&&cooling?'交易所限流，等待退避结束':!replay&&desk.managementError||pending[0].emergency.reason):'所有目标仓位均已核实退出';
      next='已停机';
    }else if(!replay && desk.role==='主标签'&&!desk.fatal && P.dailyStatus(book(),at).tripped){
      label='日净亏损熔断';reason='已暂停新开仓，持仓继续管理；下一 UTC 日可手动恢复';
    }
    set('stateLabel',label);set('reason',reason);set('nextTime',next);set('freshness',age);
    $('statusDot').className='status-dot '+(replay || desk.mode==='running'&&!offline&&!desk.fatal&&!cooling?'on':offline||desk.fatal||cooling||desk.mode==='paused'?'warn':'');
  }
  function coverage() {
    const live=!replay && desk.progress, r=live||visibleRound(), demo=replay?.stage===1;
    const rows=demo?replay.rows:r?.rows||[], known=demo||!!r&&(r.total>0||r.phase==='complete');
    const c=demo?TrendScanner.coverage(rows):r?.coverage || (live?TrendScanner.coverage(rows,r.total):null);
    const pairs=[['全量',demo?rows.length:r?.total],['批量初筛',c?.batchChecked],['初筛通过',c?.batchPassed],
      ['实际精算',c?.fullDone],['策略候选',demo?rows.filter(x=>x.status==='candidate').length:r?.candidates],['失败',r?.failed??0]];
    const venueFail=(r?.universeFailures??r?.failures??[]).length;
    if(venueFail) pairs.push(['目录失败',venueFail]);
    if(r?.batchFailures?.length)pairs.push(['批量接口失败',r.batchFailures.length]);
    const pending=rows.filter(x=>x.status==='waiting').length;
    if(live?.phase==='researching')pairs.push(['待研究',pending]);
    $('coverage').innerHTML=pairs.map(([name,n])=>'<span>'+name+'<b>'+((known||name==='目录失败')&&n!=null?fmt(n,0):'—')+'</b></span>').join('');
    $('coverageDetails').hidden=!known;
    const linear=rows.filter(x=>x.asset.kind==='um').length,inverse=rows.filter(x=>x.asset.kind==='cm').length;
    set('coverageTitle','线性 '+linear+' · 反向观察 '+inverse+' · 未精算 '+(c?.notRefined??'—')+' 个，查看原因');
    const reasons=c?Object.entries(c.reasons).map(([why,n])=>why+' '+n).join(' · '):'此旧轮次未记录分阶段覆盖';
    const failures=r?.universeFailures??r?.failures??[],batchFailures=r?.batchFailures??[];
    set('omissions',(c?'已核对收盘条件 '+c.triggerChecked+' · 线性策略精算尝试 '+c.fullStarted+' · 单独完成价格研究 '+(c.priceOnlyDone??c.inverseDone)+'。 ':'')+
      (reasons||'全部完成精算')+(failures.length?'。目录缺失 '+failures.map(f=>f.market+' '+f.reason).join(' · '):'')+
      (batchFailures.length?'。初筛接口 '+batchFailures.map(f=>f.market+' '+f.endpoint+' '+f.reason).join(' · '):'')+(r?.error?'。'+r.error:''));
    $('scanProgress').style.width=(demo?100:r?.total?Math.min(100,100*Math.min(r.scanned,rows.length-pending)/r.total):0)+'%';
    set('scanSource',replay?'固定场景 · 6 个合约':'Binance 永续合约');
    set('scanLabel',demo?'固定样本已筛选':live?(phases[live.phase]||'扫描中'):r?(r.complete?'已完成':'覆盖不完整')+' · '+time(r.closed):'尚未运行');
    document.querySelector('.scan-state').toggleAttribute('data-on',demo||r?.complete===true);
  }
  const facts=items=>'<dl class="facts">'+items.map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v??'—')+'</dd>').join('')+'</dl>';
  const detailLink=(area,id,label)=>'<button class="detail-link" data-jump="'+area+'" data-select="'+esc(id)+'">'+esc(label)+' →</button>';
  function inspect(item) {
    const b=book();
    if(!item){$('detail').innerHTML='<p class="detail-hint">选中一条信号、持仓或成交可查看决策依据。</p>';return;}
    const row=item.signal??item, lot=b.lots.find(l=>l.id===(item.lotId||row.id)) || (tab==='candidates'?b.lots.findLast(l=>l.asset.id===row.asset.id):null);
    let html='<div class="detail-title"><b>'+esc(item.symbol||row.asset?.symbol||lot?.asset.symbol)+'</b>'+pill(item.exitTime?(item.settled?'已对账':'待核'):item.account?'持仓':row.result||labels[row.status])+'</div>';
    if(tab==='candidates'){
      html+='<p class="detail-text">'+esc(row.resultReason||row.reason)+'</p>'+facts([
        ['策略判定',row.reason],['信号收盘 · UTC+8',time(row.time,true)],['分数 / 样本',row.score==null?'—':fmt(row.score)+' / '+row.samples],
        ['每笔净期望',row.expectancy==null?'—':fmt(row.expectancy*100,3)+'%'],['方向 / ATR',side(row.side)+' / '+price(row.atr)]]);
      if(lot)html+=detailLink(lot.account.position?'positions':'trades',lot.id,lot.account.position?'查看持仓与止损':'查看该合约成交');
      html+='<p class="detail-hint">分数为成本后历史净胜率 × 100。同分依次按每笔净期望、合约代码排序。</p>';
    } else if(tab==='positions'){
      const p=item.account.position;
      html+='<p class="detail-text">'+esc(item.emergency?.reason||item.listingIssue||item.priceIssue||item.fundingIssue||p.reason)+'</p>'+facts([['保护止损价',price(p.stop)],['初始止损价',price(item.initialStop)],['入场价 / 数量',price(p.entryPrice)+' / '+price(p.quantity)],
        ['最近估值',price(item.account.lastPrice)],['计划止损风险',fmt(p.plannedRisk*item.fx)+' USDT'],['行情已核至',time(item.priceThrough,true)],['资金费已核至',time(item.fundingThrough,true)],['累计资金费支出',fmt(p.funding*item.fx,4)+' USDT'],['入场方向 / 分数',side(p.side)+' / '+fmt(row.score)]]);
      html+=detailLink('candidates',row.id,'查看入场收盘信号');
    } else {
      const t=item, n=v=>fmt(v*t.fx,4)+' USDT';
      html+='<p class="detail-text">'+esc(t.exitReason)+'</p>'+facts([['开仓 → 平仓',price(t.entryPrice)+' → '+price(t.exitPrice)],['入场 / 平仓时间',time(t.entryTime)+' / '+time(t.exitTime)],
        ['退出时保护价',price(t.stopAtExit)],['参考价毛盈亏',n(t.grossPnl)],['成交价盈亏（已含滑点、价差）',n(t.side*t.quantity*(t.exitPrice-t.entryPrice))],['手续费',n(t.fees)],['滑点',n(t.slippage)],['买卖价差',n(t.spreadCost)],['资金费支出',n(t.funding)],['净盈亏',n(t.netPnl)],['结算状态',t.settled?'已核对':'资金费待补'],['锁定折算率',price(t.fx)+' USDT / '+t.quote]]);
      if(lot)html+=detailLink('candidates',lot.id,'查看入场收盘信号');
    }
    if(tab!=='candidates'&&lot?.settlements?.length){
      html+='<details><summary class="detail-link">逐笔资金费（'+lot.settlements.length+'）</summary>'+facts(lot.settlements.map(f=>[time(f.time,true),fmt(f.usdt,4)+' USDT · '+fmt(f.rate*100,4)+'%']))+'</details>';
    }
    const asset=row.asset || lot?.asset;
    if(asset){
      const url=new URL(document.querySelector('.return').href);
      for(const [k,v] of Object.entries({trendAsset:asset.id,base:asset.base,quote:asset.quote}))url.searchParams.set(k,v);
      const dims=row.proof?.dimensions;
      if(dims)html+='<details><summary class="detail-link">收盘六维快照 · '+row.proof.knownDimensions+' / 6 可用</summary>'+
        facts(dims.map(d=>[d.label,d.status==='missing'?'缺数据':d.status==='partial'?'部分可用 · '+d.detail:d.detail]))+'</details>';
      html+='<a class="detail-link trend-link" target="_blank" rel="noopener" href="'+esc(url.href)+'">原站六维与回测 ↗</a>';
    }
    $('detail').innerHTML=html;
  }
  function list() {
    const b=book(), isSignals=tab==='candidates', isLog=tab==='logs', filter=$('search').value.trim().toUpperCase();
    const scope=$('scope').value, r=visibleRound(), prog=!replay&&desk.progress;
    $('scope').hidden=!isSignals;$('roundChoice').hidden=!isSignals||!b.previousRound;$('search').hidden=isLog;
    document.querySelector('.list-tools').hidden=isLog;
    let rows,heads=[],cells,empty,tip;
    if(isSignals) {
      rows=prog&&prog.rows.length?prog.rows.map(P.compact).sort(P.rank):replay?.stage===1?replay.rows.map(P.compact).sort(P.rank):r?.rows||[];
      if(selected && !rows.some(x=>x.id===selected)) { const old=b.lots.find(x=>x.id===selected); if(old) rows=[{...old.signal,result:'入选',resultReason:'该持仓的原始入场信号'},...rows]; }
      rows=rows.filter(x=>x.asset.symbol.toUpperCase().includes(filter) && (scope==='all'||scope==='selected'&&x.result==='入选'||
        scope==='blocked'&&(x.result==='拦截'||['blocked','insufficient','error','prefiltered'].includes(x.status))||scope==='signals'&&!['no_signal','waiting','prefiltered'].includes(x.status)));
      heads=['合约','方向','分数','结果'];cells=x=>[x.asset.symbol,side(x.side),x.score==null?'—':fmt(x.score),pill(x.result||labels[x.status])];
      empty=r||prog?'当前范围没有信号':'尚无已收盘信号';tip=r||prog?'切换到全部合约可查看筛选覆盖。':'启动公开行情模拟，或离线体验一轮筛选与成交。';
    } else if(tab==='positions'){
      rows=b.lots.filter(x=>x.account.position&&x.asset.symbol.toUpperCase().includes(filter));heads=['合约','方向','止损价','状态'];
      cells=x=>[x.asset.symbol,side(x.account.position.side),price(x.account.position.stop),pill(x.emergency||x.priceIssue||x.fundingIssue||x.listingIssue?'待核':'持仓')];
      empty='当前空仓';tip='模拟成交后的数量、保护止损与风险占用会显示在这里。';
    } else if(tab==='trades'){
      rows=P.trades(b).filter(x=>x.symbol.toUpperCase().includes(filter));heads=['合约','方向','净盈亏','结算'];
      cells=x=>[x.symbol,side(x.side),signed(x.netPnl*x.fx),pill(x.settled?'已对账':'待核')];
      empty='暂无已平仓成交';tip='平仓后可查看毛盈亏、手续费、滑点、价差与资金费。';
    } else {rows=[...b.events].reverse();empty='暂无运行记录';tip='启动、拦截、止损与数据缺口都会记入日志。';}
    page=Math.max(0,Math.min(page,Math.ceil(rows.length/8)-1));const slice=rows.slice(page*8,page*8+8);
    if(!isLog && !slice.some(x=>(x.lotId||x.id)===selected))selected=slice[0]?.lotId||slice[0]?.id||'';
    if(!rows.length) $('records').innerHTML='<div class="empty"><b>'+empty+'</b><p>'+tip+'</p></div>';
    else if(isLog) $('records').innerHTML=slice.map(x=>'<div class="log-row"><time>'+time(x.time)+'</time><b>'+esc(x.kind)+'</b>'+esc(x.assetId)+' '+esc(x.text)+'</div>').join('');
    else $('records').innerHTML='<div class="records-head">'+heads.map(h=>'<span>'+h+'</span>').join('')+'</div>'+slice.map(x=>{
      const c=cells(x),key=x.lotId||x.id;return '<button class="record" data-id="'+esc(key)+'" aria-pressed="'+(key===selected)+'"><span class="ticker">'+esc(c[0])+'</span><span>'+esc(c[1])+'</span><span class="number">'+esc(c[2])+'</span>'+c[3]+'</button>';
    }).join('');
    $('pager').innerHTML=rows.length?'<span>'+fmt(rows.length,0)+' 条'+(rows.length>8?' · 第 '+(page+1)+' / '+Math.ceil(rows.length/8)+' 页':'')+'</span>'+(rows.length>8?'<span><button data-page="-1" '+(!page?'disabled':'')+'>上一页</button><button data-page="1" '+((page+1)*8>=rows.length?'disabled':'')+'>下一页</button></span>':''):'';
    inspect(isLog?null:rows.find(x=>(x.lotId||x.id)===selected));
    for(const el of document.querySelectorAll('[data-tab]')) el.setAttribute('aria-pressed',el.dataset.tab===tab);
  }
  function draw() {
    const b=book(), m=P.summary(b), limit=Math.max(0,m.equity*b.prefs.totalRisk/100),used=limit>0?100*m.risk/limit:0;
    status();set('modeLabel',replay?'固定数据 · 体验回放':'公开行情模拟');set('curveLabel',replay?'回放样本净值':'模拟账本');
    set('runtimeNote',replay?'离线回放 · 独立账本':'仅浏览器在线时运行');
    set('equity',fmt(m.equity));pnl('net',m.equity-P.CAPITAL);pnl('floatPnl',m.floating);set('drawdown',fmt(m.maxDrawdown*100)+'%');
    set('slotCount',m.count+' / '+b.prefs.slots);$('gauge').style.setProperty('--sweep',Math.min(100,100*m.count/b.prefs.slots)+'%');
    set('riskPct',fmt(used)+'%');set('riskAmount',fmt(m.risk)+' / '+fmt(limit)+' USDT');
    for(const key of ['long','short']){const n=m.equity>0?100*m[key]/m.equity:0;set(key+'Value',fmt(n,1)+'%');$(key+'Bar').value=Math.min(100,n);}
    set('directionCap','同向上限 '+b.prefs.oneSide+'%');set('experience',replay?'返回公开模拟':'▷ 体验回放');
    set('operate',replay?replay.stage===4?'再次演示':replayTimer?'暂停演示':'继续演示':desk.mode==='running'?'暂停新开仓':desk.mode==='paused'?'恢复自动模拟':'启动自动模拟');
    const daily=P.dailyStatus(b,replay?replay.now:Date.now()/1000);
    set('dayRisk','UTC 日净亏损 '+(daily.ready?fmt(daily.lossPct)+'%':'待核')+' / '+b.prefs.dayLoss+'%'+(daily.tripped?' · 熔断':''));
    const unavailable=!replay&&(desk.role!=='主标签'||!!desk.fatal);
    $('operate').disabled=unavailable || (replay?!!b.emergency:desk.pendingEmergency()||daily.tripped);
    $('openRisk').disabled=unavailable;
    $('emergency').disabled=unavailable || (replay?b.emergency?.completedAt||!m.count:desk.pendingEmergency() || desk.mode==='stopped'&&!m.count);
    set('emergency',replay&&b.emergency&&!b.emergency.completedAt?'重试剩余平仓':'紧急全平并停机');
    $('replayStrip').hidden=!replay;
    if(replay){for(const el of $('stageSteps').children)el.setAttribute('aria-pressed',Number(el.dataset.stage)===replay.stage);$('stepReplay').hidden=replay.stage===4||!!b.emergency;}
    set('writer',replay?(desk.mode==='running'?'仅本次体验 · 公开模拟仍在运行':'仅本次体验'):desk.role);set('accountLabel',replay?'回放账本 · 固定数据':'公开行情 · 独立模拟账本');
    coverage();list();chart(b.curve);
  }
  function resetView() {selected='';page=0;tab='candidates';$('search').value='';$('scope').value='signals';$('roundChoice').value='last';}
  function stopTimer(){clearTimeout(replayTimer);replayTimer=null;}
  function advance(){
    if(!replay || replay.stage>=4) return;
    AutoReplay.next(replay);
    if(replay.stage===4){stopTimer();$('roundChoice').value='previous';selected='';}
    draw();
  }
  function play(){
    stopTimer();if(!replay||replay.stage>=4)return;
    replayTimer=setTimeout(()=>{advance();play();draw();},1800);
  }
  function startReplay(){stopTimer();resetView();replay=AutoReplay.create(replayPrefs);advance();play();draw();}
  $('experience').onclick=()=>{if(replay){stopTimer();replay=null;resetView();draw();}else startReplay();};
  $('operate').onclick=()=>{if(replay){if(replay.stage===4)startReplay();else if(replayTimer)stopTimer();else play();}else if(desk.mode==='running')desk.pause();else desk.start();draw();};
  $('stepReplay').onclick=()=>{stopTimer();advance();};
  $('stageSteps').onclick=e=>{const target=e.target.closest('[data-stage]');if(!target)return;
    stopTimer();resetView();replay=AutoReplay.create(replayPrefs);for(let i=0;i<Number(target.dataset.stage);i++)AutoReplay.next(replay);
    if(replay.stage===4)$('roundChoice').value='previous';draw();};
  document.querySelector('.tabs').onclick=e=>{const t=e.target.closest('[data-tab]');if(t){tab=t.dataset.tab;selected='';page=0;list();}};
  $('records').onclick=e=>{const el=e.target.closest('[data-id]');if(el){selected=el.dataset.id;list();if(matchMedia('(max-width:700px)').matches)$('detail').scrollIntoView({block:'nearest'});}};
  $('detail').onclick=e=>{const el=e.target.closest('[data-jump]');if(!el)return;
    tab=el.dataset.jump;selected=el.dataset.select;page=0;$('search').value='';$('scope').value='all';
    if(tab==='candidates'&&book().previousRound?.rows.some(r=>r.id===selected))$('roundChoice').value='previous';
    list();document.querySelector('.data-area').scrollIntoView({block:'nearest'});};
  $('pager').onclick=e=>{const el=e.target.closest('[data-page]');if(el){page+=Number(el.dataset.page);selected='';list();}};
  for(const id of ['search','scope','roundChoice'])$(id).addEventListener(id==='search'?'input':'change',()=>{page=0;selected='';coverage();list();});
  $('openRisk').onclick=()=>{const prefs=book().prefs;for(const [k,v] of Object.entries(prefs))$('riskForm').elements.namedItem(k).value=v;
    set('riskContext',replay?'当前为体验参数，保存后从固定场景起点重新演示。':'新参数仅用于后续新开仓，既有持仓沿用入场时的止损。');
    set('riskError','');$('riskDialog').showModal();};
  $('closeRisk').onclick=()=>$('riskDialog').close();
  $('emergency').onclick=()=>{stopTimer();set('emergencyContext',(replay?'固定场景回放':'当前公开模拟账户')+' · 仍有 '+P.summary(book()).count+' 个仓位。');$('emergencyDialog').showModal();};
  $('cancelEmergency').onclick=()=>$('emergencyDialog').close();
  $('confirmEmergency').onclick=()=>{$('emergencyDialog').close();if(replay)AutoReplay.emergency(replay);else desk.emergencyStop();draw();};
  $('riskForm').onsubmit=e=>{e.preventDefault();try{const prefs=P.settings(Object.fromEntries([...new FormData(e.target)].map(([k,v])=>[k,Number(v)])));
    if(replay){replayPrefs=prefs;startReplay();}else{desk.save(prefs);if(desk.fatal)throw Error(desk.fatal);}$('riskDialog').close();draw();
    }catch(err){set('riskError',err.message);}};
  function download(type){
    const b=book(), csv=type==='csv', data=csv?P.csv(b):JSON.stringify(P.structured(b),null,2);
    const url=URL.createObjectURL(new Blob([data],{type:csv?'text/csv;charset=utf-8':'application/json'})), a=document.createElement('a');
    a.href=url;a.download='auto-'+b.mode+'-'+new Date().toISOString().slice(0,10)+'.'+type;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
  }
  $('exportCsv').onclick=()=>download('csv');$('exportJson').onclick=()=>download('json');
  let storage;
  try{storage=localStorage;}catch{storage={getItem(){throw Error('此浏览器无法读取本地存储');}};}
  function mount(){desk=new AutoRuntime.Desk({P,market:AutoMarket,scanner:TrendScanner,storage,locks:navigator.locks,onChange:schedule});ready=true;draw();}
  mount();
  addEventListener('storage',e=>{if(!e.key||e.key===AutoRuntime.KEY)desk.externalChange();});
  for(const name of ['online','offline'])addEventListener(name,()=>desk.wake());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && Date.now()/1000-desk.lastBeat>35)desk.wake();});
  addEventListener('pagehide',()=>desk.close());
  addEventListener('pageshow',e=>{if(e.persisted)mount();});
  new ResizeObserver(()=>schedule()).observe($('curve'));
  setInterval(()=>{desk.tick();status();},1000);
})();
