(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const node = (tag, cls = '', text = '') => { const el = document.createElement(tag); el.className = cls; el.textContent = text; return el; };
  const fmt = (value, digits = 2) => Number.isFinite(Number(value)) && value !== null ? Number(value).toLocaleString('zh-CN', {maximumFractionDigits:digits}) : '—';
  const pct = value => Number.isFinite(value) ? (value > 0 ? '+' : '') + (value * 100).toFixed(2) + '%' : '—';
  const rate = value => Number.isFinite(value) ? (value * 100).toFixed(1) + '%' : '—';
  const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false});
  const clock = time => Number.isFinite(time) ? dateTimeFormat.format(new Date(time * 1000)) : '—';
  const prices = value => fmt(value, Number(value) < 1 ? 6 : 2);
  const sideNames = {long:'持有多头', short:'持有空头', flat:'空仓等待'};
  const actionNames = {openLong:'开多',closeLong:'平多',openShort:'开空',closeShort:'平空',reverseLong:'平空后开多',reverseShort:'平多后开空'};
  const actionsClass = {openLong:'tr-long',closeLong:'tr-close-long',openShort:'tr-short',closeShort:'tr-close-short'};
  const preferencesKey = 'candledesk-v1:trend-system';
  const formulaDefaults=Object.freeze({maType:'ema',triggerType:'channel',fast:20,slow:50,breakout:20,minAgreement:.2});
  const formulaPreferenceIds=['trMaType','trTriggerType','trFast','trSlow','trBreakout','trMinAgreement'];
  let picker = null, previewKey = '', settingsStamp = '', linkedPreset = false;
  let report = null, last = null, controller = null, context = null, page = 0, roundPage = 0;
  const pageSize = 30;
  let preferences = {};
  try { preferences = JSON.parse(localStorage.getItem(preferencesKey) || '{}') || {}; } catch (_) {}

  const dialog = node('dialog','trendDialog');
  dialog.id = 'trendDialog';
  dialog.setAttribute('aria-labelledby','trTitle');
  dialog.innerHTML = `
    <header class="tr-header"><div><h2 id="trTitle">趋势交易</h2><p class="tr-subtitle">回测在下一根 K 线成交，模拟盘按实时报价成交。两者均使用模拟资金。</p></div><button type="button" id="trClose" class="tr-close" aria-label="关闭趋势交易">×</button></header>
    <form id="trForm">
    <section class="tr-shared-settings" aria-label="回测与模拟盘共享策略设置">
      <div class="tr-settings-head"><h3>共享策略设置</h3><button type="button" id="trFormulaReset">恢复默认公式</button></div>
      <div class="tr-settings">
        <div class="tr-asset"><label for="trAssetSearch">交易标的</label><select id="trAsset" aria-label="交易标的" hidden></select></div>
        <label>决策周期<select id="trPeriod"><option value="1h">1 小时</option><option value="4h">4 小时</option><option value="1d" selected>日线</option><option value="1w">周线</option></select></label>
        <label>交易方向<select id="trMode"><option value="both">多空双向</option><option value="long">只做多 / 空仓</option><option value="short">只做空 / 空仓</option></select></label>
        <label>回测 K 线数<input id="trCount" type="number" min="100" max="5000" step="100" value="1500" required></label>
        <label>初始资金（USDT）<input id="trCapital" type="number" min="100" max="1000000000" step="100" value="10000" required></label>
        <label>单笔风险 %<input id="trRisk" type="number" min="0.05" max="5" step="0.05" value="0.5" required></label>
        <label>成交成本<select id="trCostPreset"><option value="auto">使用模拟预设</option><option value="custom">自定义</option></select></label>
        <label>单边手续费 %<input id="trFee" type="number" min="0" max="2" step="0.01" value="0.05" required readonly></label>
        <label>单边滑点 %<input id="trSlip" type="number" min="0" max="5" step="0.01" value="0.02" required readonly></label>
        <label>ATR 止损倍数<input id="trATR" type="number" min="0.5" max="10" step="0.5" value="3" required></label>
        <label>最低净获利概率 %<input id="trMinProbability" type="number" min="0" max="100" step="1" value="60" required></label>
        <label>均线类型<select id="trMaType"><option value="ema">EMA</option><option value="sma">SMA</option></select></label>
        <label>快线周期（根）<input id="trFast" type="number" min="2" max="200" step="1" value="20" required></label>
        <label>慢线周期（根）<input id="trSlow" type="number" min="2" max="200" step="1" value="50" required></label>
        <label>触发条件<select id="trTriggerType"><option value="channel">价格通道突破</option><option value="roc">ROC 动量方向</option></select></label>
        <label>触发周期 N（根）<input id="trBreakout" type="number" min="2" max="200" step="1" value="20" required></label>
        <label>最低一致度 %<input id="trMinAgreement" type="number" min="0" max="100" step="1" value="20" required></label>
      </div>
      <p id="trFormulaValidation" role="status" hidden></p>
      <div id="trFormulaViz" role="region" aria-label="开仓公式与因子实时预览"></div>
    </section></form>
    <nav class="tr-tabs" role="tablist" aria-label="趋势交易模块"><button id="trTabBacktest" type="button" role="tab" aria-selected="true" aria-controls="trBacktestPanel">趋势交易回测</button><button id="trTabPaper" type="button" role="tab" aria-selected="false" aria-controls="trPaperPanel" tabindex="-1">实时模拟盘</button></nav>
    <div id="trBacktestPanel" role="tabpanel" aria-labelledby="trTabBacktest">
    <div class="tr-controls"><span class="tr-note">开仓需 pNet 严格高于设置阈值，且净期望 E 严格大于 0。</span><div><button type="button" id="trCancel" hidden>取消</button><button class="tr-primary" id="trRun" type="submit" form="trForm">运行趋势回测</button></div></div>
    <p class="tr-status" id="trStatus" role="status" aria-live="polite">选择标的后运行，生成持仓判断、历史胜率与交易记录。</p>
    <section id="trEmpty" class="tr-empty"><div class="tr-flow"><b>做多</b><span>趋势退出</span><b>空仓</b><span>反向条件成立</span><b>做空</b></div><h3>等待回测</h3><p>按当前设置运行回测，查看每次开仓、持有、退出和反手的判断。</p></section>
    <div id="trReport" hidden>
      <div class="tr-report-head"><div><h3 id="trReportTitle">趋势研究结果</h3><p id="trReportRange"></p><p id="trReportParams"></p></div><div class="tr-chart-actions"><button type="button" id="trClear">清除图上标记</button><button type="button" id="trChart" class="tr-primary">在行情图查看</button></div></div>
      <section class="tr-position"><div><span>当前模拟持仓</span><strong id="trPosition">—</strong><small id="trPositionDetail"></small></div><div><span>保护止损线</span><strong id="trStop">—</strong><small>已持仓保护 / 单向调整</small></div><div class="tr-position-reason"><span>触发原因与下一步</span><p id="trReason"></p><small id="trNext"></small></div></section>
      <section class="tr-questions" id="trQuestions" aria-label="四个交易问题"></section>
      <div class="tr-decision-grid">
        <section class="tr-box tr-feasibility"><div class="tr-section-head"><h3>当前开单可行性</h3><span class="tr-badge" id="trFeasibleBadge">等待信号</span></div><p class="tr-decision" id="trDecision"></p><p class="tr-note" id="trDecisionNote"></p></section>
        <section class="tr-box"><div class="tr-section-head"><h3>历史条件胜率（成本前 / 后）</h3><select id="trProbSide" aria-label="胜率方向"><option value="long">多头样本</option><option value="short">空头样本</option></select></div><p class="tr-data-warning" id="trProbabilityCost" hidden></p><div class="tr-probability"><strong id="trProbability">—</strong><div><b id="trProbabilityN"></b><p id="trProbabilityCI"></p></div></div><div class="tr-prob-metrics" id="trProbabilityMetrics"></div><p class="tr-formula" id="trExpectationFormula"></p><p class="tr-note" id="trProbabilityMethod"></p></section>
      </div>
      <section class="tr-box tr-evidence"><div class="tr-section-head"><h3>基本面与市场证据</h3><span id="trContextTime" class="tr-note"></span></div><div class="tr-signal-evidence" id="trSignalEvidence"></div><div class="tr-evidence-grid" id="trEvidence"></div><p class="tr-note" id="trEvidenceNotes"></p><p class="tr-note">量价特征来自回测末尾已收盘 K 线。市值与供给只描述当前背景；资金费与 OI 不单独代表买卖方向。缺少历史基本面时，这些字段不参与历史胜率计算。</p></section>
      <section class="tr-performance"><div class="tr-section-head"><h3>回测表现</h3><span class="tr-note">含手续费与滑点 · 持仓按收盘价估值</span></div><p class="tr-data-warning" id="trPerformanceCost" hidden></p><div class="tr-metrics" id="trMetrics"></div><div class="tr-curve" id="trCurve"></div><div class="tr-side-stats" id="trSideStats"></div></section>
      <section class="tr-box"><div class="tr-section-head"><h3>开平仓记录</h3><span class="tr-action-legend"><i class="tr-long">开多</i><i class="tr-close-long">平多</i><i class="tr-short">开空</i><i class="tr-close-short">平空</i></span></div><div class="tr-table-scroll"><table><thead><tr><th>时间 UTC+8</th><th>动作</th><th>成交价</th><th>数量</th><th>手续费</th><th>滑点成本</th><th>该次成交盈亏</th><th>入场决策快照</th><th>成交原因</th></tr></thead><tbody id="trTrades"></tbody></table></div><div class="tr-pagination"><span id="trTradeCount"></span><div><button type="button" id="trPrev">上一页</button><button type="button" id="trNextPage">下一页</button></div></div></section>
      <section class="tr-box"><div class="tr-section-head"><h3>已完成往返交易</h3></div>
        <div class="tr-table-scroll"><table><thead><tr><th>开仓 / 退出时间 UTC+8</th><th>方向</th><th>开仓 / 退出价</th><th>数量</th><th>往返总成本</th><th>净损益 / 净收益率</th><th>开仓 / 退出原因</th></tr></thead><tbody id="trRoundTrips"></tbody></table></div>
        <div class="tr-pagination"><span id="trRoundCount"></span><div><button type="button" id="trRoundPrev">上一页</button><button type="button" id="trRoundNext">下一页</button></div></div></section>
      <p class="tr-warnings" id="trWarnings"></p>
    </div></div><div id="trPaperPanel" role="tabpanel" aria-labelledby="trTabPaper" hidden><p class="tr-note">实时模拟盘使用独立账户；不会导入回测成交。启动、暂停或重置均不会发送真实订单。</p></div>`;
  document.body.append(dialog);

  const preferenceIds = ['trPeriod','trMode','trCount','trCapital','trRisk','trFee','trSlip','trATR','trCostPreset','trMinProbability',...formulaPreferenceIds];
  const settingsIds = ['trAsset',...preferenceIds];
  for (const id of preferenceIds) {
    if (!(id in preferences)) continue;
    if ($(id).type === 'checkbox') $(id).checked = preferences[id] === true;
    else $(id).value = preferences[id];
  }
  function savePreferences() {
    if(linkedPreset)return;
    const value = {};
    for (const id of preferenceIds) value[id] = $(id).type === 'checkbox' ? $(id).checked : $(id).value;
    try { localStorage.setItem(preferencesKey,JSON.stringify(value)); } catch (_) {}
  }
  const settingsSignature = () => settingsIds.map(id => $(id).value).join('\u001f');
  function bridge() { if (!window.TrendBridge) throw Error('趋势模块尚未完成初始化，请刷新页面后重试。'); return window.TrendBridge; }
  function formulaSettings() {
    const maType=$('trMaType').value,triggerType=$('trTriggerType').value;
    if(!['ema','sma'].includes(maType))throw Error('均线类型只允许 EMA 或 SMA。');
    if(!['channel','roc'].includes(triggerType))throw Error('触发条件只允许价格通道或 ROC 动量。');
    const read=(id,label)=>{const input=$(id),value=Number(input.value);if(!input.checkValidity()||!Number.isInteger(value)||value<2||value>200)throw Error(label+' 必须是 2–200 的整数根数。');return value;};
    const fast=read('trFast','快线周期'),slow=read('trSlow','慢线周期'),breakout=read('trBreakout','触发周期 N');
    const agreementInput=$('trMinAgreement'),agreementPercent=Number(agreementInput.value);
    if(!agreementInput.checkValidity()||agreementInput.value===''||!Number.isFinite(agreementPercent)||agreementPercent<0||agreementPercent>100)throw Error('最低一致度设底必须是 0–100% 的有效数值。');
    if(fast>=slow)throw Error('快线周期必须严格小于慢线周期。');
    return {maType,triggerType,fast,slow,breakout,minAgreement:agreementPercent/100};
  }
  function getOptions() {
    if (!$('trMinProbability').checkValidity()) throw Error('最低净获利概率必须在 0–100 之间。');
    return {minProbability:Number($('trMinProbability').value)/100,evidenceMode:'technical',evidenceSnapshots:[],...formulaSettings()};
  }
  function stopPreview() {
    if (previewKey) window.TrendLive.destroy();
    previewKey = '';
  }
  function updateSettings() {
    const viz = $('trFormulaViz'), status = $('trFormulaValidation'), asset = picker?.getAsset();
    let formula, atrMultiple, error = '';
    try { formula = formulaSettings(); atrMultiple = number('trATR'); }
    catch (cause) { error = cause.message; }
    status.textContent = error;
    status.hidden = !error;
    const badPair = $('trFast').valueAsNumber >= $('trSlow').valueAsNumber;
    for (const id of [...formulaPreferenceIds, 'trATR']) {
      const invalid = !$(id).validity.valid || (badPair && (id === 'trFast' || id === 'trSlow'));
      $(id).setAttribute('aria-invalid', String(invalid));
    }
    $('trRun').disabled = !!error || !asset || !!controller;
    if (!dialog.open) return;
    if (error || !asset) {
      stopPreview();
      viz.replaceChildren();
      viz.dataset.state = error ? 'invalid' : 'empty';
      delete viz.dataset.asset;
      delete viz.dataset.period;
      delete viz.dataset.asOf;
      return;
    }
    const tf = $('trPeriod').value, key = JSON.stringify([asset.id, tf, formula, atrMultiple]);
    if (key === previewKey) return;
    if (!previewKey) window.TrendLive.mount(viz);
    previewKey = key;
    window.dispatchEvent(new CustomEvent('trend-config-change', {detail:{asset, tf, formula, atrMultiple}}));
  }
  function selectPanel(panel,focus=false) {
    const paper=panel==='paper'; $('trBacktestPanel').hidden=paper; $('trPaperPanel').hidden=!paper;
    for (const [id,active] of [['trTabBacktest',!paper],['trTabPaper',paper]]) { const tab=$(id); tab.setAttribute('aria-selected',String(active)); tab.tabIndex=active?0:-1; }
    if(focus)$(paper?'trTabPaper':'trTabBacktest').focus();
    if (paper) window.PaperTrading?.refresh?.();
  }
  function assetLabel(a) { return (a.name ? a.name + ' · ' : '') + (a.symbol || a.id) + (a.kind ? ' · ' + (a.kind === 'um' ? 'U 本位永续' : '币本位') : ' · 现货价格'); }
  function enforceMarketMode() {
    const asset = picker?.getAsset();
    if (!asset) return;
    const spot = !asset.kind;
    for (const option of $('trMode').options) option.disabled = spot && option.value !== 'long';
    if (spot) $('trMode').value = 'long';
    $('trMode').title = spot ? '现货只支持做多与空仓；多空回测请选择 U 本位永续。' : '';
    updateCosts();
  }
  function updateCosts(){
    const automatic=$('trCostPreset').value!=='custom',asset=picker?.getAsset();
    $('trFee').readOnly=automatic;$('trSlip').readOnly=automatic;
    if(automatic){$('trFee').value=asset?.kind?'0.05':'0.10';$('trSlip').value='0.02';}
  }
  function open(target) {
    if (dialog.open) return;
    controller?.abort();
    picker?.close();
    stopPreview();
    dialog.showModal();
    try {
      picker = window.TrendAssetPicker.mount($('trAsset'));
      if(target?.id){
        linkedPreset=true;
        picker.selectAsset(target);selectPanel('backtest');
        for(const [id,val] of Object.entries({trPeriod:'1h',trCount:1100,trMode:'both',trMaType:'ema',trFast:20,trSlow:50,
          trTriggerType:'channel',trBreakout:20,trMinAgreement:20,trMinProbability:60,trATR:3,trCostPreset:'custom',trFee:0.05,trSlip:0.03}))$(id).value=val;
        $('trStatus').textContent=target.kind==='cm'?'已定位反向合约，运行后查看价格信号研究。':'已定位工作台合约，六维显示公开行情，运行回测可查看已收盘历史。';
      }
      enforceMarketMode();
      settingsStamp = settingsSignature();
      updateSettings();
      picker.load().catch(() => {}); // The combobox shows the directory error and retry action.
    } catch (error) {
      $('trStatus').textContent = error.message;
      $('trStatus').classList.add('tr-error');
    }
  }
  function markStale() {
    if (controller) { controller.abort(); controller = null; setBusy(false); }
    if (report) clearResult();
    $('trStatus').classList.remove('tr-error');
    $('trStatus').textContent='配置已变更，运行回测可查看当前设置的结果。';
    updateSettings();
  }
  function clearResult() { report = null; last = null; context = null; $('trReport').hidden = true; $('trEmpty').hidden = false; $('trChart').disabled = true; window.TrendBridge?.clearChart?.(); }
  function fundingIncomplete() { return !!last?.asset?.kind && (report?.costComplete !== true || context?.fundingComplete !== true); }
  function setBusy(busy) {
    if (busy) $('trRun').disabled = true;
    else updateSettings();
    $('trCancel').hidden = !busy;
    $('trForm').setAttribute('aria-busy', String(busy));
  }
  function number(id) { const input = $(id), value = Number(input.value); if (!input.checkValidity() || !Number.isFinite(value)) throw Error('请填写有效的' + input.parentElement.firstChild.textContent + '。'); return value; }
  async function run(event) {
    event?.preventDefault();
    controller?.abort();
    const task = new AbortController(); controller = task;
    clearResult();
    setBusy(true); $('trStatus').classList.remove('tr-error'); $('trStatus').textContent = '正在获取 Binance 已收盘 K 线与当前市场证据…';
    try {
      const api = bridge(), asset = picker?.getAsset();
      if (!asset) throw Error('请选择有效的加密货币标的。');
      const tf = $('trPeriod').value, count = Math.round(number('trCount')), asOf = Date.now()/1000;
      const options = {...getOptions(),capital:number('trCapital'),riskPerTrade:number('trRisk')/100,maxExposure:1,fee:number('trFee')/100,slip:number('trSlip')/100,atrMultiple:number('trATR'),allowLong:$('trMode').value !== 'short',allowShort:$('trMode').value !== 'long',minSamples:12};
      savePreferences();
      const bars = await api.history(asset,tf,count+250,asOf,task.signal);
      if (controller !== task || task.signal.aborted) return;
      if(asset.kind==='cm'){
        const view=bars.slice(-count),last=view.at(-1),reading=window.TrendEngine.technicalAt(bars,bars.length-1,options);
        $('trStatus').textContent=asset.symbol+' · 仅观察 · '+view.length+' 根已收盘 K 线 · 末根收盘价 '+prices(last.close)+
          ' · '+(reading.trend.long?'多头趋势':reading.trend.short?'空头趋势':'趋势未形成')+' · '+(reading.trigger.long?'向上触发':reading.trigger.short?'向下触发':'未突破');
        return;
      }
      $('trStatus').textContent = '历史行情已载入，正在获取基本面与历史资金费…';
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (controller !== task || task.signal.aborted) return;
      const loadedContext = api.context ? await api.context(asset,task.signal,{bars,tf}).catch(error => ({asOf,missing:['当前基本面与衍生品数据读取失败'],notes:[error.message]})) : {asOf,missing:['未配置基本面数据源']};
      if (controller !== task || task.signal.aborted) return;
      context = loadedContext;
      options.startIndex = Math.max(0,bars.length-count);
      options.assetId = asset.id; options.period = tf;
      options.fundingFetched = !asset.kind || context?.fundingFetched === true;
      options.costComplete = !asset.kind ? true : context?.fundingFetched === true ? undefined : false;
      options.asOf = asOf;
      options.barSeconds = { '1h':3600,'4h':14400,'1d':86400,'1w':604800 }[tf];
      if (Array.isArray(context?.funding)) options.funding = context.funding;
      report = window.TrendEngine.run(bars,options);
      report.bars = bars;
      last = {asset,tf,bars,options,asOf,count}; page = 0; roundPage = 0;
      render();
      $('trEmpty').hidden = true; $('trReport').hidden = false; $('trChart').disabled = false;
      $('trStatus').textContent = '回测完成 · ' + (report.stats?.closed || 0) + ' 笔完整往返 · ' + (report.stats?.fills ?? report.fills?.length ?? 0) + ' 次成交 · 当前结论截至最后一根已收盘 K 线。';
    } catch (error) {
      if (controller !== task) return;
      $('trStatus').classList.toggle('tr-error',error.name !== 'AbortError');
      $('trStatus').textContent = error.name === 'AbortError' ? '已取消，可调整参数后重新运行。' : '回测未完成 · ' + error.message;
    } finally { if (controller === task) { controller = null; setBusy(false); } }
  }
  function metric(label,value,detail = '',cls = '') {
    const el = node('div','tr-metric'); el.append(node('span','',label),node('strong',cls,value)); if (detail) el.append(node('small','',detail)); return el;
  }
  function color(value) { return value > 0 ? 'tr-positive' : value < 0 ? 'tr-negative' : ''; }
  function render() {
    const current = report.current || {}, stats = report.stats || {};
    $('trReportTitle').textContent = assetLabel(last.asset) + ' · ' + ({'1h':'1 小时','4h':'4 小时','1d':'日线','1w':'周线'}[last.tf] || last.tf);
    $('trReportRange').textContent = clock(report.from) + ' 至 ' + clock(report.to) + ' · UTC+8 显示 / UTC K 线边界';
    $('trReportParams').textContent = '本次运行参数 · '+last.count+' 根 · '+String(last.options.maType).toUpperCase()+last.options.fast+'/'+String(last.options.maType).toUpperCase()+last.options.slow+' · '+(last.options.triggerType==='roc'?'ROC('+last.options.breakout+')':'此前'+last.options.breakout+'根价格通道')+' · ATR'+(last.options.atrPeriod||14)+'×'+last.options.atrMultiple+' · 初始资金 '+fmt(last.options.capital)+' · 风险 '+rate(last.options.riskPerTrade)+' · 一致度设底 ≥ '+rate(last.options.minAgreement)+' · pNet 硬阈值 > '+rate(last.options.minProbability)+' · 量价技术模式 · E > 0';
    $('trPosition').textContent = sideNames[current.position] || '—'; $('trPosition').className = current.position === 'long' ? 'tr-positive' : current.position === 'short' ? 'tr-negative' : '';
    $('trPositionDetail').textContent = current.position !== 'flat' ? '数量 ' + fmt(current.quantity,6) + ' · 开仓价 ' + prices(current.entryPrice) : '没有持仓风险，等待有效信号';
    $('trStop').textContent = current.position !== 'flat' ? prices(current.stop) : '—';
    $('trReason').textContent = current.reason || '等待完整趋势信号。';
    $('trNext').textContent = current.pending ? '下一根待执行 · ' + (actionNames[current.pending] || current.pending) : '下一步 · 等待收盘重新评估';
    const questions = current.questions || {};
    $('trQuestions').replaceChildren();
    for (const [key,title] of [['entry','能否开仓'],['hold','是否继续持有'],['exit','何时退出'],['reverse','是否具备反手条件']]) {
      const q = questions[key] || {}, card = node('article','tr-question' + (q.allowed ? ' tr-question-active' : ''));
      card.append(node('h4','',title),node('strong','',q.allowed ? '条件成立' : '尚未成立'),node('p','',q.text || '等待策略判断'));
      $('trQuestions').append(card);
    }
    const preferred = /Long/.test(current.pending || '') || current.position === 'long' ? 'long' : /Short/.test(current.pending || '') || current.position === 'short' ? 'short' : last.options.allowLong ? 'long' : 'short';
    $('trProbSide').value = preferred; renderProbability(); renderFeasibility(); renderEvidence();
    const fillCount=stats.fills ?? report.fills?.length ?? 0;
    $('trMetrics').replaceChildren(metric('累计净收益率',pct(stats.netReturn),'期末含未实现盈亏',color(stats.netReturn)),metric('最大回撤',rate(stats.maxDrawdown),'按收盘净值计算'),metric('完整往返交易',fmt(stats.closed,0),'成本后胜率 pNet ' + rate(stats.winRate)),metric('成交次数',fmt(fillCount,0),'开仓与平仓分别计一次'),metric('账户净利润',fmt(stats.netProfit),'含浮盈亏 · 手续费 ' + fmt(stats.totalFees),color(stats.netProfit)));
    $('trSideStats').replaceChildren();
    for (const [key,title] of [['long','多头贡献'],['short','空头贡献']]) {
      const value = stats[key] || {}, block = node('div'); block.append(node('b','',title),node('span',color(value.netProfit),fmt(value.netProfit)),node('small','',fmt(value.closed,0) + ' 笔交易 · ' + (value.closed ? rate(value.wins/value.closed) : '—') + ' 胜率')); $('trSideStats').append(block);
    }
    drawCurve(); renderTrades(); renderRoundTrips();
    const warnings = [...(report.warnings || [])].filter(value => last.asset.kind || !value.includes('资金费'));
    if (!last.asset.kind && last.options.allowShort) warnings.push('现货 K 线上的空头为价格策略模拟；现货账户不能直接卖空，实际合约成交与资金费可能不同。');
    if (fundingIncomplete()) warnings.push('历史资金费未完整计入，净收益与胜率属于成本不完整的估计；当前资金费率不会回填历史。');
    $('trPerformanceCost').hidden = !fundingIncomplete(); $('trPerformanceCost').textContent = '资金费未完整计入 · 当前收益、净期望与历史胜率不能作为完整成本下的开单依据。';
    warnings.push('未模拟杠杆清算；末尾持仓按收盘估值，未虚构平仓。历史结果不能直接当作未来承诺。');
    $('trWarnings').textContent = [...new Set(warnings)].join(' ');
  }
  function getProbability(side) { return report?.probability?.[side] || (report?.current?.probability?.side === side ? report.current.probability : null); }
  function renderProbability() {
    const probability = getProbability($('trProbSide').value), known = probability?.known && Number.isFinite(probability.p);
    $('trProbabilityCost').hidden = !fundingIncomplete(); $('trProbabilityCost').textContent = '资金费历史不完整 · 以下胜率与净期望未反映全部持仓成本。';
    $('trProbability').textContent = known ? rate(probability.p) : '样本不足';
    $('trProbabilityLabel')?.replaceChildren(document.createTextNode('成本后净胜率 pNet'));
    $('trProbability').classList.toggle('tr-unknown',!known);
    $('trProbabilityN').textContent = fmt(probability?.n || 0,0) + ' 笔匹配交易';
    $('trProbabilityCI').textContent = known ? '95% 区间 ' + rate(probability.low) + ' – ' + rate(probability.high) : '至少 12 笔后显示估计，当前不作概率判断';
    $('trProbabilityMetrics').replaceChildren(metric('成本前毛胜率 pGross',Number.isFinite(probability?.grossP) ? rate(probability.grossP) : '—','毛收益 > 0 的样本比例'),metric('每笔净期望 E',known ? pct(probability.expectancy) : '—','按入场名义金额',color(probability?.expectancy)),metric('平均毛盈利',known ? pct(probability.avgGrossWin) : '—','成本前'),metric('平均毛亏损',known ? rate(probability.avgGrossLoss) : '—','成本前绝对值'),metric('平均交易成本',known ? rate(probability.avgCost) : '—','往返成本，仅扣一次'));
    $('trExpectationFormula').textContent = known && Number.isFinite(probability.grossP) ? '成本前分解 · ' + rate(probability.grossP) + ' × ' + rate(probability.avgGrossWin) + ' − ' + rate(1-probability.grossP) + ' × ' + rate(probability.avgGrossLoss) + ' − ' + rate(probability.avgCost) + ' = ' + pct(probability.expectancy) : '净期望需等待足够多的已结束交易。';
    $('trProbabilityMethod').textContent = (probability?.method || '按方向与价格、量能及波动特征匹配已完成交易。') + ' ' + (probability?.featureDefinition || '') + ' ' + (report.evidenceSource || '') + (known && Number.isFinite(probability.posteriorMean) ? ' Beta(1,1) 后验均值 ' + rate(probability.posteriorMean) + '。' : '') + ' 统计区间反映样本不确定性；这是历史经验估计，尚未证明未来概率校准。';
  }
  function renderFeasibility() {
    if (!report) return;
    const current=report.current||{}, decision=current.decision||current.entryDecision||{};
    const canOpen=decision.canOpen===true, hasSignal=!!(decision.side&&(decision.longSignal||decision.shortSignal));
    const blocked=!canOpen&&hasSignal&&!decision.exit;
    const title=decision.entryReason||decision.reason||current.reason||'等待共享策略决策';
    const badge=canOpen?'硬门通过':blocked?'未通过硬门':current.position&&current.position!=='flat'?'持仓管理':'等待信号';
    const tone=canOpen?'tr-positive':blocked?'tr-negative':'';
    const p=decision.probability||{}, threshold=decision.minProbability??last.options.minProbability;
    const agreement=decision.agreement;
    const observation=Number.isInteger(agreement?.knownDimensions) ? '末根收盘已观测 '+agreement.knownDimensions+' 维' : '末根收盘观测数未知';
    const alignment=agreement && agreement.state!=='unknown' && Number.isFinite(agreement.bull) && Number.isFinite(agreement.bear)
      ? '一致度分母 '+agreement.denominator+' · 看涨 '+rate(agreement.bull)+' / 看跌 '+rate(agreement.bear)+' · 设底 '+rate(agreement.minAgreement)
      : '一致度未知';
    const detail=[observation,alignment,Number.isFinite(p.pNet??p.p)?'pNet '+rate(p.pNet??p.p):'pNet 未知',Number.isFinite(p.n)?'n '+fmt(p.n,0):'n 未知',Number.isFinite(p.expectancy)?'E '+pct(p.expectancy):'E 未知','pNet 阈值 '+rate(threshold)].join(' · ');
    $('trDecision').textContent=title; $('trDecision').className='tr-decision '+tone;
    $('trFeasibleBadge').textContent=badge; $('trFeasibleBadge').className='tr-badge '+tone;
    $('trDecisionNote').textContent=detail;
  }
  function renderEvidence() {
    const data = context || {}; $('trEvidence').replaceChildren();
    const feature=report.current?.features||{},decision=report.current?.decision||{},formula=decision.formula||{},gates=decision.gates||{};
    const fast=Number.isFinite(formula.fastValue)?formula.fastValue:null,slow=Number.isFinite(formula.slowValue)?formula.slowValue:null,ma=String(formula.maType||last.options.maType||'ema').toUpperCase(),fastPeriod=formula.fast??last.options.fast,slowPeriod=formula.slow??last.options.slow,atrPeriod=last.options.atrPeriod??14;
    const trend=fast!==null&&slow!==null?(gates.long?.trend===true?'多头趋势门通过':gates.short?.trend===true?'空头趋势门通过':'均线趋势门未通过'):'未知 · 指标数据不足';
    $('trSignalEvidence').replaceChildren(metric('价格趋势',trend,ma+fastPeriod+' '+(fast===null?'未知':prices(fast))+' / '+ma+slowPeriod+' '+(slow===null?'未知':prices(slow))),metric('成交量比',Number.isFinite(feature.volumeRatio)?fmt(feature.volumeRatio,2)+' 倍':'—','本根成交量 / 前 '+(last.options.volumePeriod||20)+' 根均量（样本分组，不是硬门）'),metric('趋势强度',Number.isFinite(feature.trendStrength)?fmt(feature.trendStrength,2)+' ATR':'—','两条已配置均线距离 / ATR'+atrPeriod+'（样本分组）'),metric('波动幅度',rate(feature.volatility),'ATR'+atrPeriod+' / 收盘价（样本分组）'));
    $('trContextTime').textContent = (data.source || '当前公开市场数据') + ' · ' + clock(data.asOf || last.asOf);
    const items = Array.isArray(data.metrics) ? data.metrics : [
      {label:'市值',value:data.marketCap == null ? '未取得' : '$' + fmt(data.marketCap,0)},
      {label:'流通 / 最大供给',value:data.circulatingSupply == null ? '未取得' : fmt(data.circulatingSupply,0) + ' / ' + (data.maxSupply == null ? '未知或无上限' : fmt(data.maxSupply,0))},
      {label:'24 小时成交额',value:data.volume24h == null ? '未取得' : '$' + fmt(data.volume24h,0)},
      {label:'当前资金费率',value:data.fundingRate == null ? '未取得 / 不适用' : (data.fundingRate*100).toFixed(4)+'%'},
      {label:'未平仓量 OI',value:data.openInterest == null ? '未取得 / 不适用' : fmt(data.openInterest,2)}
    ];
    for (const item of items) $('trEvidence').append(metric(item.label,String(item.value ?? '未取得'),item.detail || ''));
    const notes = [...(Array.isArray(data.notes) ? data.notes : []),...(Array.isArray(data.missing) ? data.missing.map(x => '缺口 · ' + x) : [])];
    $('trEvidenceNotes').textContent = notes.join('；') || '数据是当前快照，不参与过往时点的决策。';
  }
  function drawCurve() {
    $('trCurve').replaceChildren();
    const values = report.equity || [], cap = report.capital;
    if (!values.length || !(cap > 0)) return;
    const lines = [values.map(v => v.value/cap),values.map(v => v.benchmark/cap)];
    const finite = lines.flat().filter(Number.isFinite), lo = Math.min(1,...finite), hi = Math.max(1,...finite), range = Math.max(hi-lo,.02);
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns,'svg'); svg.setAttribute('viewBox','0 0 1000 190'); svg.setAttribute('preserveAspectRatio','none'); svg.setAttribute('role','img'); svg.setAttribute('aria-label','多空趋势策略与买入持有的净值走势');
    for (const [i,series] of lines.entries()) {
      const line = document.createElementNS(ns,'polyline'); line.setAttribute('points',series.map((v,j) => Number.isFinite(v) ? (8+j*984/Math.max(1,series.length-1)).toFixed(2)+','+(180-(v-lo)/range*170).toFixed(2) : '').filter(Boolean).join(' ')); line.setAttribute('fill','none'); line.setAttribute('stroke',i ? '#e68a00' : '#2477f3'); line.setAttribute('stroke-width',i ? '1.7' : '2.5'); if (i) line.setAttribute('stroke-dasharray','6 4'); line.setAttribute('vector-effect','non-scaling-stroke'); svg.prepend(line);
    }
    const foot = node('div','tr-curve-foot'); foot.append(node('span','','蓝线 · 多空策略　橙线 · 买入持有'),node('span','','净值 ' + fmt(lo,3) + ' – ' + fmt(hi,3)));
    $('trCurve').append(svg,foot);
  }
  function renderTrades() {
    const fills = [...(report?.fills || [])].reverse(), pages = Math.max(1,Math.ceil(fills.length/pageSize)); page = Math.min(page,pages-1);
    $('trTrades').replaceChildren();
    for (const fill of fills.slice(page*pageSize,(page+1)*pageSize)) {
      const row = node('tr');
      const decision=fill.entryDecision||fill.decisionSnapshot||null;
      const decisionText=decision?`pNet ${Number.isFinite(decision.pNet)?rate(decision.pNet):'未知'} · n ${fmt(decision.n,0)} · 阈值 ${Number.isFinite(decision.minProbability)?rate(decision.minProbability):'未知'} · E ${Number.isFinite(decision.expectancy)?pct(decision.expectancy):'未知'} · ${decision.entryReason||decision.reason||'—'}`:'旧记录 / 未保存决策快照';
      for (const [value,cls] of [[clock(fill.time),''],[actionNames[fill.action] || fill.action,actionsClass[fill.action] || ''],[prices(fill.price),''],[fmt(fill.quantity,6),''],[fmt(fill.fee,4),''],[fmt(fill.slippage,4),''],[fill.pnl == null ? '—' : fmt(fill.pnl,2),color(fill.pnl)],[decisionText,'tr-reason-cell'],[fill.reason || '—','tr-reason-cell']]) row.append(node('td',cls,value));
      $('trTrades').append(row);
    }
    if (!fills.length) { const row=node('tr'), reason=report.current?.decision?.reason||report.current?.reason||report.reason||report.warnings?.[0]||'引擎没有返回更具体的零成交原因。'; const cell=node('td','tr-empty-table','零成交 · '+reason); cell.colSpan=9; row.append(cell); $('trTrades').append(row); }
    $('trTradeCount').textContent = fills.length + ' 次成交 · 第 ' + (page+1) + ' / ' + pages + ' 页'; $('trPrev').disabled = page === 0; $('trNextPage').disabled = page >= pages-1;
  }
  function renderRoundTrips() {
    const trades = report.trades || [], pages = Math.max(1, Math.ceil(trades.length / pageSize));
    roundPage = Math.min(roundPage, pages - 1);
    const body = $('trRoundTrips');
    body.replaceChildren();
    const end = trades.length - roundPage * pageSize;
    for (const trade of trades.slice(Math.max(0, end - pageSize), end).reverse()) {
      const row = node('tr');
      const cells = [clock(trade.entryTime)+' / '+clock(trade.exitTime), trade.side === 1 ? '多头' : '空头',
        prices(trade.entryPrice)+' / '+prices(trade.exitPrice), fmt(trade.quantity,6), fmt(trade.costs,4),
        fmt(trade.netPnl,2)+' / '+pct(trade.netReturn), [trade.entryReason, trade.exitReason].filter(Boolean).join(' / ')];
      cells.forEach((value, i) => row.append(node('td',i === 6 ? 'tr-reason-cell' : '',value)));
      body.append(row);
    }
    if (!trades.length) {
      const row = node('tr'), cell = node('td','tr-empty-table','尚无已完成的往返交易。');
      cell.colSpan = 7; row.append(cell); body.append(row);
    }
    $('trRoundCount').textContent = trades.length+' 笔往返 · 第 '+(roundPage+1)+' / '+pages+' 页';
    $('trRoundPrev').disabled = roundPage === 0;
    $('trRoundNext').disabled = roundPage >= pages - 1;
  }
  $('trForm').addEventListener('submit',run);
  $('trTabBacktest').onclick=()=>selectPanel('backtest'); $('trTabPaper').onclick=()=>selectPanel('paper');
  $('trTabBacktest').onkeydown=event=>{if(event.key==='ArrowRight'){event.preventDefault();selectPanel('paper',true);}else if(event.key==='ArrowLeft'){event.preventDefault();selectPanel('backtest',true);}};
  $('trTabPaper').onkeydown=event=>{if(event.key==='ArrowRight'){event.preventDefault();selectPanel('backtest',true);}else if(event.key==='ArrowLeft'){event.preventDefault();selectPanel('backtest',true);}};
  $('trClose').onclick = () => dialog.close();
  $('trCancel').onclick = () => { controller?.abort(); $('trStatus').textContent = '已取消，可调整参数后重新运行。'; };
  dialog.addEventListener('close',() => {
    if (dialog.open) return;
    controller?.abort();
    picker?.close();
    stopPreview();
  });
  $('trProbSide').onchange = renderProbability;
  $('trPrev').onclick = () => { page--; renderTrades(); }; $('trNextPage').onclick = () => { page++; renderTrades(); };
  $('trRoundPrev').onclick = () => { roundPage--; renderRoundTrips(); }; $('trRoundNext').onclick = () => { roundPage++; renderRoundTrips(); };
  $('trClear').onclick = () => { bridge().clearChart?.(); $('trStatus').textContent = '已清除行情图上的趋势交易标记。'; };
  $('trChart').onclick = async () => {
    if (!report || !last) return;
    $('trChart').disabled = true;
    try { await bridge().showOnChart(last.asset,last.tf,report); dialog.close(); }
    catch (error) { $('trStatus').textContent = '图表未更新 · ' + error.message; }
    finally { $('trChart').disabled = false; }
  };
  function settingsEdited(event) {
    if (event && !settingsIds.includes(event.target.id)) return;
    if (event?.target.id === 'trAsset') enforceMarketMode();
    if (event?.target.id === 'trCostPreset') updateCosts();
    const next = settingsSignature();
    if (next === settingsStamp) return;
    settingsStamp = next;
    linkedPreset=false;
    savePreferences();
    markStale();
  }
  $('trForm').addEventListener('input',settingsEdited,true);
  $('trForm').addEventListener('change',settingsEdited,true);
  $('trFormulaReset').addEventListener('click',() => {
    const fields = {trMaType:'maType',trTriggerType:'triggerType',trFast:'fast',trSlow:'slow',trBreakout:'breakout',trMinAgreement:'minAgreement'};
    for (const [id, key] of Object.entries(fields)) $(id).value = id === 'trMinAgreement' ? formulaDefaults[key]*100 : formulaDefaults[key];
    settingsEdited();
  });
  const trigger = $('trendOpen'); if (trigger) trigger.addEventListener('click',open);
  updateSettings();
  window.TrendSystem = {open,getReport:() => report,getOptions};
  if(window.location?.search?.includes('trendAsset=')){
    const query=new URLSearchParams(window.location.search);
    const target=bridge().researchAsset(query.get('trendAsset'),query.get('base'),query.get('quote'));
    if(target)open(target);
  }
})();
