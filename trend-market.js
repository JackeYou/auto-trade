(() => {
  'use strict';
  const $=id=>document.getElementById(id), node=(tag,cls='',text='')=>{const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;};
  const KEY='candledesk-v1:trend-market', PERIOD={'1h':3600,'4h':14400,'1d':86400,'1w':604800}, PAGE=25;
  const percent=v=>Number.isFinite(v)?(v>0?'+':'')+(v*100).toFixed(2)+'%':'—';
  const rate=v=>Number.isFinite(v)?(v*100).toFixed(1)+'%':'—';
  const num=(v,d=2)=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:d}):'—';
  const clock=v=>Number.isFinite(v)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(v*1000)):'—';
  const labels={waiting:'等待扫描',no_signal:'无入场信号',candidate:'技术候选 · 待评估',insufficient:'样本不足',blocked:'门槛未通过',research_only:'仅价格信号研究',error:'数据失败'};
  let snapshot=null,restored=false,controller=null,inFlight=null,auto=false,autoTimer=null,page=0,selectedId=null,renderTimer=null,activeConfigKey='',activeBound=false,autoConfig=null;
  const host=node('section','trend-market');host.id='trendMarket';
  host.innerHTML=`
    <div class="tm-heading"><div><p class="tm-eyebrow">PERPETUAL MARKET SCANNER</p><h3>全市场永续合约</h3><p>从 Binance 当前在交易的全部永续合约里寻找多空机会</p></div><span id="tmState" class="tm-badge">等待扫描</span></div>
    <p class="tm-explainer">扫描 U 本位与币本位永续，覆盖全部合约而非自选或成交量前几名。先检查已收盘趋势与突破，再对候选计算历史胜率和净期望。技术候选仍需逐标的基本面与事件评估；币本位仅显示价格信号，不套用 U 本位账本。</p>
    <div class="tm-controls"><button type="button" id="tmScan" class="tr-primary">扫描全部永续</button><button type="button" id="tmCancel" hidden>取消本次扫描</button><label class="tm-direction">全市场方向<select id="tmMode"><option value="both">多空双向</option><option value="long">只做多</option><option value="short">只做空</option></select></label><label class="tm-auto"><input type="checkbox" id="tmAuto">每根收盘后自动扫描</label><span id="tmNext"></span></div>
    <p id="tmStatus" class="tm-status" role="status" aria-live="polite">选择决策周期后扫描；上方交易标的不限制这里的扫描范围。</p>
    <div id="tmCoverage" class="tm-coverage"></div>
    <div class="tm-progress"><progress id="tmProgress" value="0" max="1" aria-label="全市场扫描进度"></progress><span id="tmProgressText">尚未开始</span></div>
    <div class="tm-filters"><label>显示<select id="tmFilter"><option value="candidates">技术候选与研究信号</option><option value="all">全部合约</option><option value="errors">失败与未完成</option></select></label><label>搜索合约<input type="search" id="tmSearch" placeholder="BTC、ETH、SOL…" autocomplete="off"></label><span id="tmResultCount"></span></div>
    <div class="tm-table-wrap"><table><thead><tr><th>合约 / 市场</th><th>方向</th><th>净期望 / 胜率</th><th>规则状态</th><th>信号时间 UTC+8</th><th>判断原因</th><th>操作</th></tr></thead><tbody id="tmRows"></tbody></table></div>
    <div class="tm-pagination"><span id="tmPageInfo"></span><div><button type="button" id="tmPrev">上一页</button><button type="button" id="tmNextPage">下一页</button></div></div>
    <section id="tmDetail" class="tm-detail" hidden aria-label="候选合约分析"></section>
    <p class="tm-footnote">净期望按每笔入场名义金额计；规则通过数不是获利概率。扫描失败与未完成会单独列出，不视为没有机会。全市场扫描信号收盘后 5 分钟内有效，过期等待下次收盘；新开仓仍需新鲜报价与逐标的评估。</p>`;

  function getConfig(){
    if(!window.TrendSession?.config)throw Error('趋势参数尚未就绪，请稍后再试。');
    const config=window.TrendSession.config(),mode=$('tmMode')?.value||'both';
    const asset=config.asset?.kind==='um'?config.asset:window.TrendBridge?.assets?.().find(a=>a.id==='UM:BTCUSDT')||{id:'UM:BTCUSDT',symbol:'BTCUSDT',base:'BTC',quote:'USDT',kind:'um',market:'crypto'};
    return {...config,asset,scope:'all-perpetual',options:{...config.options,allowLong:mode!=='short',allowShort:mode!=='long',fee:$('trCostPreset')?.value==='custom'?config.options.fee:.0005,requirePositiveExpectancy:true,executionWindowSeconds:300}};
  }
  const settingsKey=c=>JSON.stringify([c.tf,c.count,...['capital','riskPerTrade','fee','slip','atrMultiple','maxExposure','allowLong','allowShort','minSamples'].map(k=>c.options?.[k])]);
  const isCandidate=row=>row.status==='candidate'||row.status==='research_only';
  const chosenMetric=row=>row.metrics?.[row.side===-1?'short':'long'];
  const rank={candidate:0,research_only:1,insufficient:2,blocked:3,no_signal:4,error:5,waiting:6};
  function orderedRows(){return [...(snapshot?.rows||[])].sort((a,b)=>(rank[a.status]??7)-(rank[b.status]??7)||(chosenMetric(b)?.expectancy??-Infinity)-(chosenMetric(a)?.expectancy??-Infinity)||(a.asset?.symbol||'').localeCompare(b.asset?.symbol||''));}
  function filteredRows(){const search=$('tmSearch').value.trim().toUpperCase(),filter=$('tmFilter').value;return orderedRows().filter(row=>(filter==='all'||filter==='errors'?filter==='all'||row.status==='error'||row.status==='waiting':isCandidate(row))&&(!search||(row.asset?.symbol+' '+row.asset?.base+' '+row.asset?.id).toUpperCase().includes(search)));}
  function metric(title,value,detail=''){const e=node('div','tm-metric');e.append(node('span','',title),node('strong','',value));if(detail)e.append(node('small','',detail));return e;}
  function status(text,error=false){$('tmStatus').textContent=text;$('tmStatus').classList.toggle('tm-error',error);}
  function save(){
    try{
      const saved=snapshot?{...snapshot,rows:(snapshot.rows||[]).map(row=>({asset:row.asset,status:row.status,reason:row.reason,side:row.side,metrics:row.metrics,volume24h:row.volume24h,spread:row.spread,signalTime:row.signalTime,executable:row.executable,researchReady:row.researchReady}))}:null;
      localStorage.setItem(KEY,JSON.stringify({schema:1,auto,autoConfig,scanMode:$('tmMode')?.value||'both',snapshot:saved}));
    }catch(_){/* A scan can still be used if optional result caching is full. */}
  }
  function emit(){window.dispatchEvent(new CustomEvent('trend-market-update',{detail:snapshot}));}
  function accept(value,immediate=false){
    let configurationStale=false;try{configurationStale=!activeBound&&settingsKey(JSON.parse(activeConfigKey))!==settingsKey(getConfig());}catch(_){configurationStale=true;}
    snapshot={...value,configurationStale,config:JSON.parse(activeConfigKey)};restored=configurationStale;emit();
    if(immediate){clearTimeout(renderTimer);renderTimer=null;render();return;}
    if(!renderTimer)renderTimer=setTimeout(()=>{renderTimer=null;render();},150);
  }
  async function scan(fixedConfig){
    if(inFlight)return inFlight;
    if(!window.TrendScanner?.scan){status('全市场扫描模块尚未就绪，请稍后重试。',true);return null;}
    let config;try{config=fixedConfig?JSON.parse(JSON.stringify({...fixedConfig,scope:'all-perpetual'})):getConfig();}catch(error){status(error.message,true);return null;}
    activeBound=!!fixedConfig;activeConfigKey=JSON.stringify(config);controller=new AbortController();const runController=controller;selectedId=null;page=0;
    $('tmScan').disabled=true;$('tmCancel').hidden=false;status('正在获取 Binance 全部在交易永续合约…');
    inFlight=(async()=>{
      try{
        const result=await window.TrendScanner.scan(config,{signal:runController.signal,onProgress:value=>{if(controller===runController)accept(value);}});
        if(controller!==runController)return result;
        accept(result,true);save();return result;
      }catch(error){
        if(error.name==='AbortError')status('本次扫描已取消；未完成合约不会视为无信号。');
        else status('全市场扫描未完成 · '+error.message,true);
        return null;
      }finally{
        if(controller===runController){controller=null;inFlight=null;$('tmScan').disabled=false;$('tmCancel').hidden=true;scheduleAuto();}
      }
    })();
    return inFlight;
  }
  function cancel(){controller?.abort();window.TrendScanner?.stop?.();}
  function closure(after=false,tf=autoConfig?.tf||$('trPeriod')?.value){const seconds=PERIOD[tf]||86400,offset=tf==='1w'?345600:0,t=Date.now()/1000;return (Math.floor((t-offset-5)/seconds)+(after?1:0))*seconds+offset+5;}
  function nextClose(){return closure(true);}
  function scheduleAuto(){
    clearTimeout(autoTimer);autoTimer=null;$('tmAuto').checked=auto;
    if(!auto){$('tmNext').textContent='自动扫描未开启';return;}
    const at=nextClose(),c=autoConfig||getConfig();$('tmNext').textContent='自动固定 '+c.tf+' / '+(c.options.allowLong&&c.options.allowShort?'多空双向':c.options.allowLong?'只做多':'只做空')+' · 下次 '+clock(at);
    autoTimer=setTimeout(()=>scan(autoConfig),Math.max(250,(at-Date.now()/1000)*1000));
  }
  function startAuto(fixedConfig){
    try{autoConfig=JSON.parse(JSON.stringify(fixedConfig||getConfig()));}catch(error){status(error.message,true);return Promise.resolve(null);}
    auto=true;save();scheduleAuto();
    if(inFlight&&settingsKey(JSON.parse(activeConfigKey))!==settingsKey(autoConfig)){cancel();return inFlight.then(()=>auto?scan(autoConfig):null);}
    return scan(autoConfig);
  }
  function stopAuto(){auto=false;autoConfig=null;save();scheduleAuto();}
  async function select(row,button){
    if(restored){status('这是保存的旧快照，请先重新扫描后再选择模拟标的。',true);return;}
    if(!row.executable||!row.researchReady){status('该合约当前仅供研究，尚不能加入模拟账户。',true);return;}
    if(!window.PaperTrading?.selectCandidate){status('模拟盘候选入口尚未就绪，请稍后再试。',true);return;}
    if(button)button.disabled=true;
    try{await window.PaperTrading.selectCandidate(row);status('已选择 '+row.asset.symbol+'，请在模拟盘完成该标的的基本面与事件评估。');$('paperPanel')?.scrollIntoView?.({behavior:'smooth',block:'start'});}
    catch(error){status(error.message||String(error),true);}
    finally{if(button)button.disabled=false;}
  }
  function render(){
    const s=snapshot||{},rows=s.rows||[],universeFailures=s.universeFailures||[],technical=rows.filter(isCandidate).length;
    $('tmState').textContent=restored?'历史快照 · 待刷新':({discovering:'获取全市场目录',screening:'扫描全部合约',researching:'计算候选净期望',complete:'本轮扫描完成',cancelled:'扫描已取消',rate_limited:'接口限流 · 已暂停',error:'本轮扫描失败'}[s.phase]||'等待扫描');
    $('tmCoverage').replaceChildren(metric('发现永续合约',num(s.total||0,0),universeFailures.length?'部分市场目录读取失败':'U 本位 + 币本位'),metric('已扫描 / 总数',num(s.scanned||0,0)+' / '+num(s.total||0,0),'全部合约逐一检查'),metric('技术候选 / 研究信号',num(technical,0),'仍需基本面与事件评估'),metric('失败 / 未完成',num(s.failed||0,0)+' / '+num(Math.max(0,(s.total||0)-(s.scanned||0)),0),'失败不等于无机会'));
    $('tmProgress').max=Math.max(1,s.total||0);$('tmProgress').value=s.scanned||0;
    $('tmProgressText').textContent=s.asOf?'本轮开始 '+clock(s.asOf)+' · '+(s.tf||'')+(s.config?' / '+(s.config.options?.allowLong&&s.config.options?.allowShort?'多空双向':s.config.options?.allowLong?'只做多':'只做空'):'')+' · '+num(s.scanned||0,0)+' / '+num(s.total||0,0):'尚未开始';
    if(restored)status('上次保存的扫描结果，仅供查看；重新扫描后才可选择模拟标的。');
    else if(s.phase==='complete')status((s.complete?'已覆盖本轮目录中的全部永续合约。':'本轮部分数据未完成。')+' 技术候选 '+num(technical,0)+' 个，数据失败 '+num(s.failed||0,0)+' 个。'+(universeFailures.length?' 市场目录缺失：'+universeFailures.map(v=>v.market+' '+v.reason).join('；'):''),!!s.failed||!!universeFailures.length);
    else if(s.phase==='screening')status('正在检查全部合约的已收盘趋势与突破，已扫描 '+num(s.scanned||0,0)+' / '+num(s.total||0,0)+'。');
    else if(s.phase==='researching')status('全市场价格信号筛选后，正在计算候选的历史样本、资金费与净期望。');
    else if(s.phase==='cancelled')status('本次扫描已取消；未完成合约仍保留在列表，不会视为没有信号。');
    else if(s.phase==='rate_limited')status('Binance 接口限流，扫描已暂停；请等待后再试，未完成合约不会视为无信号。',true);
    else if(s.phase==='error')status('全市场扫描未完成 · '+(s.error||'行情服务暂不可用')+'。请查看失败与未完成的合约。',true);
    renderRows();renderDetail();
  }
  function renderRows(){
    const rows=filteredRows(),pages=Math.max(1,Math.ceil(rows.length/PAGE));page=Math.min(page,pages-1);
    $('tmRows').replaceChildren();$('tmResultCount').textContent='匹配 '+rows.length+' 个合约';
    for(const row of rows.slice(page*PAGE,(page+1)*PAGE)){
      const tr=node('tr'),asset=row.asset||{},m=chosenMetric(row),instrument=node('td');
      instrument.append(node('strong','',asset.symbol||asset.id||'—'),node('small','',asset.kind==='cm'?'COIN-M · 币本位':'USD-M · '+(asset.quote||'USDT')));tr.append(instrument);
      tr.append(node('td',row.side===1?'tm-long':row.side===-1?'tm-short':'',row.side===1?'多头':row.side===-1?'空头':'等待'));
      const expected=node('td');expected.append(node('strong',m?.known&&m.expectancy>0?'tm-long':'',m?.known?percent(m.expectancy):'—'),node('small','',m?.known?'p '+rate(m.p)+' · '+num(m.n||0,0)+' 笔':row.status==='research_only'?'币本位结算未建模':m?'样本 '+num(m.n||0,0)+' 笔':'未进行历史研究'));tr.append(expected);
      const state=node('td');state.append(node('span','tm-row-status tm-'+row.status,labels[row.status]||row.status||'等待'),node('small','',Number.isFinite(m?.passed)?num(m.passed,0)+' / '+num(m.total||5,0)+' 条件通过':'不以评分冒充胜率'));tr.append(state);
      tr.append(node('td','tm-time',clock(row.signalTime)),node('td','tm-reason',row.reason||'等待数据'));
      const action=node('td','tm-actions'),detail=node('button','','查看分析');detail.type='button';detail.onclick=()=>{selectedId=asset.id;renderDetail();$('tmDetail').scrollIntoView?.({behavior:'smooth',block:'nearest'});};action.append(detail);
      if(row.executable&&row.researchReady){const choose=node('button','tm-select','评估并加入模拟');choose.type='button';choose.disabled=restored;choose.onclick=()=>select(row,choose);action.append(choose);}
      tr.append(action);$('tmRows').append(tr);
    }
    if(!rows.length){const tr=node('tr'),td=node('td','tm-empty',!snapshot?'扫描后显示全部永续合约的趋势判断。':$('tmFilter').value==='candidates'?'当前没有已完成研究的技术候选。可切换“全部合约”查看每个标的的判断与未完成状态。':'当前筛选条件下没有合约。');td.colSpan=7;tr.append(td);$('tmRows').append(tr);}
    $('tmPageInfo').textContent='第 '+(page+1)+' / '+pages+' 页 · 每页 '+PAGE+' 个';$('tmPrev').disabled=page===0;$('tmNextPage').disabled=page>=pages-1;
  }
  function renderDetail(){
    const row=snapshot?.rows?.find(r=>r.asset.id===selectedId),target=$('tmDetail');target.hidden=!row;target.replaceChildren();if(!row)return;
    const heading=node('div','tm-detail-heading'),close=node('button','','收起分析');close.type='button';close.onclick=()=>{selectedId=null;renderDetail();};heading.append(node('h4','',(row.asset.symbol||row.asset.id)+' · '+(labels[row.status]||row.status)),close);target.append(heading,node('p','tm-detail-reason',row.reason||''));
    const grid=node('div','tm-formulas');
    for(const [side,title] of [['long','做多'],['short','做空']]){
      const m=row.metrics?.[side],card=node('article','tm-formula');card.append(node('h5','',title));
      if(m?.known){card.append(node('p','tm-equation',rate(m.p)+' × '+percent(m.G)+' − '+rate(1-m.p)+' × '+rate(m.L)+' − '+percent(m.c)+' = '+percent(m.expectancy)),node('strong',m.expectancy>0?'tm-long':'tm-short','每笔净期望 '+percent(m.expectancy)),node('p','',num(m.n||0,0)+' 笔历史样本 · 成本后胜率 '+rate(m.netP)+' · 95% 区间 '+rate(m.low)+' – '+rate(m.high)));}
      else card.append(node('p','',row.asset.kind==='cm'?'币本位合约仅研究价格信号；尚未模拟反向合约结算，不输出 U 本位净期望。':'尚无足够完整历史样本与成本证据，不输出概率或净期望。'));
      card.append(node('p','',m?'趋势 '+(m.trend?'通过':'未通过')+' · 突破 '+(m.breakout?'通过':'未通过')+' · 基本面及事件需逐标的评估':'等待对应方向研究'));grid.append(card);
    }
    target.append(grid,node('p','tm-detail-note','信号收盘 '+clock(row.signalTime)+' · 24h 成交额 '+num(row.volume24h,0)+' · 当前价差 '+rate(row.spread)+'。技术候选不等于可立即开仓，模拟盘将重新验证行情与条件。'));
  }
  function init(){
    if(!$('trendDialog')||!window.TrendScanner||!window.TrendSession){setTimeout(init,1000);return;}
    if($('trendMarket'))return;
    ($('paperPanel')||$('trStatus')||$('trReport')).before(host);
    try{const saved=JSON.parse(localStorage.getItem(KEY)||'null');if(saved?.schema===1){auto=saved.auto===true;autoConfig=saved.autoConfig||null;if(['both','long','short'].includes(saved.scanMode))$('tmMode').value=saved.scanMode;if(saved.snapshot&&Array.isArray(saved.snapshot.rows)){snapshot=saved.snapshot;restored=true;}}}catch(_){}
    $('tmScan').onclick=()=>scan();$('tmCancel').onclick=cancel;$('tmAuto').onchange=()=>{$('tmAuto').checked?startAuto():stopAuto();};
    $('tmFilter').onchange=()=>{page=0;renderRows();};$('tmSearch').oninput=()=>{page=0;renderRows();};$('tmPrev').onclick=()=>{page--;renderRows();};$('tmNextPage').onclick=()=>{page++;renderRows();};
    $('tmMode').onchange=()=>{if(!activeBound){cancel();if(snapshot){restored=true;render();}}save();};
    $('trForm')?.addEventListener('change',event=>{
      if(event.target.id==='trAsset')return;
      if(!activeBound){cancel();if(snapshot){restored=true;render();}}scheduleAuto();
    });
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&auto&&!inFlight){if(!snapshot||snapshot.asOf<closure())scan(autoConfig);}});
    window.TrendMarket={scan,startAuto,stopAuto,getConfig,getSnapshot:()=>snapshot,selectCandidate:row=>select(row),cancel};
    render();scheduleAuto();if(auto)scan(autoConfig||getConfig());
  }
  init();
})();
