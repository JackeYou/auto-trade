(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const node = (tag, cls = '', text = '') => { const el = document.createElement(tag); el.className = cls; el.textContent = text; return el; };
  const fmt = (value, digits = 2) => Number.isFinite(Number(value)) && value !== null ? Number(value).toLocaleString('zh-CN', {maximumFractionDigits:digits}) : '—';
  const pct = value => Number.isFinite(value) ? (value > 0 ? '+' : '') + (value * 100).toFixed(2) + '%' : '—';
  const rate = value => Number.isFinite(value) ? (value * 100).toFixed(1) + '%' : '—';
  const clock = time => Number.isFinite(time) ? new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false}).format(new Date(time * 1000)) : '—';
  const prices = value => fmt(value, Number(value) < 1 ? 6 : 2);
  const sideNames = {long:'持有多头', short:'持有空头', flat:'空仓等待'};
  const actionNames = {openLong:'开多',closeLong:'平多',openShort:'开空',closeShort:'平空',reverseLong:'平空后开多',reverseShort:'平多后开空'};
  const actionsClass = {openLong:'tr-long',closeLong:'tr-close-long',openShort:'tr-short',closeShort:'tr-close-short'};
  const preferencesKey = 'candledesk-v1:trend-system';
  let report = null, last = null, controller = null, assets = [], context = null, page = 0;
  const pageSize = 30;
  let preferences = {};
  try { preferences = JSON.parse(localStorage.getItem(preferencesKey) || '{}') || {}; } catch (_) {}

  const dialog = node('dialog','trendDialog');
  dialog.id = 'trendDialog';
  dialog.setAttribute('aria-labelledby','trTitle');
  dialog.innerHTML = `
    <header class="tr-header"><div><p class="tr-eyebrow">TREND RESEARCH</p><h2 id="trTitle">趋势交易</h2><p class="tr-subtitle">做多 · 空仓 · 做空，让每一次仓位变化都有依据</p></div><button type="button" id="trClose" class="tr-close" aria-label="关闭趋势交易">×</button></header>
    <div class="tr-intro"><span>多空回测与模拟盘</span><span>回测按下一根成交 / 模拟盘按实时报价成交</span><span>不使用真实资金</span></div>
    <form id="trForm">
      <div class="tr-settings">
        <label class="tr-asset">交易标的<select id="trAsset"></select></label>
        <label>决策周期<select id="trPeriod"><option value="1h">1 小时</option><option value="4h">4 小时</option><option value="1d" selected>日线</option><option value="1w">周线</option></select></label>
        <label>交易方向<select id="trMode"><option value="both">多空双向</option><option value="long">只做多 / 空仓</option><option value="short">只做空 / 空仓</option></select></label>
        <label>回测 K 线数<input id="trCount" type="number" min="100" max="5000" step="100" value="1500" required></label>
        <label>初始资金<input id="trCapital" type="number" min="100" max="1000000000" step="100" value="10000" required></label>
        <label>单笔风险 %<input id="trRisk" type="number" min="0.05" max="5" step="0.05" value="0.5" required><small>计划止损损失占账户权益的比例</small></label>
        <label>成交成本<select id="trCostPreset"><option value="auto">使用模拟预设</option><option value="custom">自定义费率和滑点</option></select></label>
        <label>单边手续费 %<input id="trFee" type="number" min="0" max="2" step="0.01" value="0.05" required readonly></label>
        <label>单边滑点 %<input id="trSlip" type="number" min="0" max="5" step="0.01" value="0.02" required readonly></label>
        <label>ATR 止损倍数<input id="trATR" type="number" min="0.5" max="10" step="0.5" value="3" required></label>
      </div>
      <p class="tr-note" id="trRiskExplain"></p>
      <details class="tr-rules"><summary>单笔风险、手续费与滑点是什么？</summary><p>单笔风险用于按止损距离计算仓位。例如账户 10,000 USDT、单笔风险 0.5%，计划止损损失约为 50 USDT；止损距离越远，开仓数量越小。跳空、断线或成本变化可能使实际模拟损失超过计划值。</p><p>手续费是每次成交按名义金额收取的费用，开仓和平仓各收一次。使用模拟预设时，U 本位永续按单边 0.05%、现货按单边 0.10% 估算；这不是读取你个人账户的费率。VIP、BNB 抵扣和活动费率可切换自定义。<a href="https://www.binance.com/en/support/faq/detail/360033544231" target="_blank" rel="noopener noreferrer">Binance 费用说明</a></p><p>滑点是参考价格与实际成交价的偏差。本系统默认每边额外 0.02% 作为模拟假设，可自定义。模拟盘先按买一／卖一报价成交，再加这部分残余滑点；价差、交易量和网络延迟都会影响真实成交。这些默认值让你无需每次填写，保留设置是为了适配不同成交条件。</p></details>
      <details class="tr-rules"><summary>策略规则、概率口径与参考来源</summary><p>EMA20 / EMA50 过滤趋势，收盘突破此前 20 根高低点入场。连续两根收盘穿越 EMA20，或触及保护止损时退出。保护线只向盈利方向移动，反手先平仓再开仓，最大名义仓位为账户净值的 1 倍。现货仅支持做多与空仓，多空交易请选择 U 本位永续。</p><p>历史条件胜率只统计当时已经结束的交易，并按方向与市场特征匹配。至少 12 笔匹配样本才显示估计值及 95% 区间。它是策略交易盈利概率的历史估计，不等同于下一根 K 线上涨概率。</p><p>价值判断采用「胜率 × 平均盈利 − 败率 × 平均亏损 − 交易成本」。结果中净盈利与净亏损已扣交易成本，不能再重复扣除；成本前分解单独列出。样本不足时不以指标评分替代概率。</p><p>参考 <a href="https://x.com/Dan1ro0/status/2127502828386345436" target="_blank" rel="noopener noreferrer">Dan1ro0 的概率建模思路</a>，借鉴相似动量、波动状态分组，以及 Beta-Binomial 更新与不确定性。原文研究 Polymarket 短周期二元市场，本系统不沿用其二元赔率或收益声明。Beta(1,1) 后验作为补充估计，不与经验胜率混算净期望。</p></details>
      <div class="tr-controls"><label class="tr-check"><input type="checkbox" id="trPositive" checked>仅在历史净期望为正且样本充足时开仓</label><div><button type="button" id="trCancel" hidden>取消</button><button class="tr-primary" id="trRun" type="submit">运行趋势回测</button></div></div>
    </form>
    <p class="tr-status" id="trStatus" role="status" aria-live="polite">选择标的后运行，生成持仓判断、历史胜率与交易记录。</p>
    <section id="trEmpty" class="tr-empty"><div class="tr-flow"><b>做多</b><span>趋势退出</span><b>空仓</b><span>反向条件成立</span><b>做空</b></div><h3>开仓、持有、退出、反手，分别判断</h3><p>多头失效先结束多头风险，空头信号成立才反手。基本面与事件单独作为当前开仓约束，避免把今天的信息写回历史。</p></section>
    <div id="trReport" hidden>
      <div class="tr-report-head"><div><h3 id="trReportTitle">趋势研究结果</h3><p id="trReportRange"></p><p id="trReportParams"></p></div><div class="tr-chart-actions"><button type="button" id="trClear">清除图上标记</button><button type="button" id="trChart" class="tr-primary">在行情图查看</button></div></div>
      <section class="tr-position"><div><span>当前模拟持仓</span><strong id="trPosition">—</strong><small id="trPositionDetail"></small></div><div><span>保护止损线</span><strong id="trStop">—</strong><small>已持仓保护 / 单向调整</small></div><div class="tr-position-reason"><span>触发原因与下一步</span><p id="trReason"></p><small id="trNext"></small></div></section>
      <section class="tr-questions" id="trQuestions" aria-label="四个交易问题"></section>
      <div class="tr-decision-grid">
        <section class="tr-box tr-feasibility"><div class="tr-section-head"><h3>当前开单可行性</h3><span class="tr-badge" id="trFeasibleBadge">等待信号</span></div><p class="tr-decision" id="trDecision"></p><p class="tr-note" id="trDecisionNote"></p><div class="tr-context-controls"><label>基本面判断（人工评估）<select id="trFundamental"><option value="unknown">尚未评估</option><option value="neutral">中性 / 无明显冲突</option><option value="bull">偏多</option><option value="bear">偏空</option></select></label><label>事件风险（人工评估）<select id="trEvent"><option value="unknown">尚未评估</option><option value="normal">已评估 / 无已知重大风险</option><option value="pause">重大事件 / 暂停新开仓</option></select></label></div><p class="tr-note">这里是当前情景判断，不改变历史回测。基本面判断与事件风险是开仓门槛，不会被随意换算为概率分数。未评估不等于无风险。</p></section>
        <section class="tr-box"><div class="tr-section-head"><h3>历史条件胜率</h3><select id="trProbSide" aria-label="胜率方向"><option value="long">多头样本</option><option value="short">空头样本</option></select></div><p class="tr-data-warning" id="trProbabilityCost" hidden></p><div class="tr-probability"><strong id="trProbability">—</strong><div><b id="trProbabilityN"></b><p id="trProbabilityCI"></p></div></div><div class="tr-prob-metrics" id="trProbabilityMetrics"></div><p class="tr-formula" id="trExpectationFormula"></p><p class="tr-note" id="trProbabilityMethod"></p></section>
      </div>
      <section class="tr-box tr-evidence"><div class="tr-section-head"><h3>基本面与市场证据</h3><span id="trContextTime" class="tr-note"></span></div><div class="tr-signal-evidence" id="trSignalEvidence"></div><div class="tr-evidence-grid" id="trEvidence"></div><p class="tr-note" id="trEvidenceNotes"></p><p class="tr-note">量价特征来自回测末尾已收盘 K 线。市值与供给只描述当前背景；资金费与 OI 不单独代表买卖方向。缺少历史基本面时，这些字段不参与历史胜率计算。</p></section>
      <section class="tr-performance"><div class="tr-section-head"><h3>回测表现</h3><span class="tr-note">含手续费与滑点 · 持仓按收盘价估值</span></div><p class="tr-data-warning" id="trPerformanceCost" hidden></p><div class="tr-metrics" id="trMetrics"></div><div class="tr-curve" id="trCurve"></div><div class="tr-side-stats" id="trSideStats"></div></section>
      <section class="tr-box"><div class="tr-section-head"><h3>开平仓记录</h3><span class="tr-action-legend"><i class="tr-long">开多</i><i class="tr-close-long">平多</i><i class="tr-short">开空</i><i class="tr-close-short">平空</i></span></div><div class="tr-table-scroll"><table><thead><tr><th>时间 UTC+8</th><th>动作</th><th>成交价</th><th>数量</th><th>手续费</th><th>已实现盈亏</th><th>原因</th></tr></thead><tbody id="trTrades"></tbody></table></div><div class="tr-pagination"><span id="trTradeCount"></span><div><button type="button" id="trPrev">上一页</button><button type="button" id="trNextPage">下一页</button></div></div></section>
      <p class="tr-warnings" id="trWarnings"></p>
    </div>`;
  document.body.append(dialog);

  const preferenceIds = ['trPeriod','trMode','trCount','trCapital','trRisk','trFee','trSlip','trATR','trPositive','trCostPreset'];
  for (const id of preferenceIds) {
    if (!(id in preferences)) continue;
    if ($(id).type === 'checkbox') $(id).checked = preferences[id] === true;
    else $(id).value = preferences[id];
  }
  function savePreferences() {
    const value = {};
    for (const id of preferenceIds) value[id] = $(id).type === 'checkbox' ? $(id).checked : $(id).value;
    try { localStorage.setItem(preferencesKey,JSON.stringify(value)); } catch (_) {}
  }
  function bridge() { if (!window.TrendBridge) throw Error('趋势模块尚未完成初始化，请刷新页面后重试。'); return window.TrendBridge; }
  function assetLabel(a) { return (a.name ? a.name + ' · ' : '') + (a.symbol || a.id) + (a.kind ? ' · ' + (a.kind === 'um' ? 'U 本位永续' : '币本位') : ' · 现货价格'); }
  function fillAssets() {
    const selected = bridge().selected(), wanted = $('trAsset').value || (selected?.kind === 'um' ? selected.id : 'UM:BTCUSDT');
    assets = bridge().assets().filter(a => a && a.market !== 'stock');
    if (selected && selected.market !== 'stock' && !assets.some(a => a.id === selected.id)) assets.unshift(selected);
    $('trAsset').replaceChildren();
    for (const asset of assets) { const opt = node('option','',assetLabel(asset)); opt.value = asset.id; $('trAsset').append(opt); }
    if (assets.some(a => a.id === wanted)) $('trAsset').value = wanted;
    $('trRun').disabled = !assets.length;
    enforceMarketMode();
  }
  function enforceMarketMode() {
    const asset = assets.find(a => a.id === $('trAsset').value), spot = !asset?.kind;
    for (const option of $('trMode').options) option.disabled = spot && option.value !== 'long';
    if (spot) $('trMode').value = 'long';
    $('trMode').title = spot ? '现货只支持做多与空仓；多空回测请选择 U 本位永续。' : '';
    updateCosts();
  }
  function updateCosts(){
    const automatic=$('trCostPreset').value!=='custom',asset=assets.find(a=>a.id===$('trAsset').value);
    $('trFee').readOnly=automatic;$('trSlip').readOnly=automatic;
    if(automatic){$('trFee').value=asset?.kind?'0.05':'0.10';$('trSlip').value='0.02';}
    const budget=Number($('trCapital').value)*Number($('trRisk').value)/100;
    $('trRiskExplain').textContent='按初始资金计算，每笔计划风险约 '+fmt(budget)+' USDT；模拟盘会按最新账户权益和止损距离重新计算数量。';
  }
  function open() {
    try { fillAssets(); } catch (error) { $('trStatus').textContent = error.message; }
    if (!dialog.open) dialog.showModal();
  }
  function markStale() {
    if (controller) { controller.abort(); controller = null; setBusy(false); }
    if (report) { clearResult(); $('trStatus').textContent = '参数已修改，旧报告已清除。请重新运行以生成与当前参数一致的结果。'; }
  }
  function clearResult() { report = null; last = null; context = null; $('trReport').hidden = true; $('trEmpty').hidden = false; $('trChart').disabled = true; window.TrendBridge?.clearChart?.(); }
  function fundingIncomplete() { return !!last?.asset?.kind && context?.fundingComplete !== true; }
  function setBusy(busy) { $('trRun').disabled = busy; $('trCancel').hidden = !busy; $('trForm').setAttribute('aria-busy',String(busy)); }
  function number(id) { const input = $(id), value = Number(input.value); if (!input.checkValidity() || !Number.isFinite(value)) throw Error('请填写有效的' + input.parentElement.firstChild.textContent + '。'); return value; }
  async function run(event) {
    event?.preventDefault();
    controller?.abort();
    const task = new AbortController(); controller = task;
    clearResult();
    setBusy(true); $('trStatus').classList.remove('tr-error'); $('trStatus').textContent = '正在获取 Binance 已收盘 K 线与当前市场证据…';
    try {
      const api = bridge(), asset = assets.find(a => a.id === $('trAsset').value);
      if (!asset) throw Error('请选择有效的加密货币标的。');
      const tf = $('trPeriod').value, count = Math.round(number('trCount')), asOf = Date.now()/1000;
      const options = {capital:number('trCapital'),riskPerTrade:number('trRisk')/100,maxExposure:1,fee:number('trFee')/100,slip:number('trSlip')/100,atrMultiple:number('trATR'),allowLong:$('trMode').value !== 'short',allowShort:$('trMode').value !== 'long',requirePositiveExpectancy:$('trPositive').checked,minSamples:12};
      savePreferences();
      const bars = await api.history(asset,tf,count+250,asOf,task.signal);
      if (controller !== task || task.signal.aborted) return;
      $('trStatus').textContent = '历史行情已载入，正在获取基本面与历史资金费…';
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (controller !== task || task.signal.aborted) return;
      context = api.context ? await api.context(asset,task.signal,{bars,tf}).catch(error => ({asOf,missing:['当前基本面与衍生品数据读取失败'],notes:[error.message]})) : {asOf,missing:['未配置基本面数据源']};
      if (controller !== task || task.signal.aborted) return;
      options.startIndex = Math.max(0,bars.length-count);
      options.asOf = asOf;
      options.barSeconds = { '1h':3600,'4h':14400,'1d':86400,'1w':604800 }[tf];
      if (Array.isArray(context?.funding)) options.funding = context.funding;
      report = window.TrendEngine.run(bars,options);
      report.bars = bars;
      last = {asset,tf,bars,options,asOf,count}; page = 0;
      $('trFundamental').value = 'unknown'; $('trEvent').value = 'unknown';
      render();
      $('trEmpty').hidden = true; $('trReport').hidden = false; $('trChart').disabled = false;
      $('trStatus').textContent = '回测完成 · ' + (report.stats?.closed || 0) + ' 笔已结束交易 · 当前结论截至最后一根已收盘 K 线。';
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
    $('trReportParams').textContent = '本次运行参数 · ' + last.count + ' 根 · 初始资金 ' + fmt(last.options.capital) + ' · 风险 ' + rate(last.options.riskPerTrade) + ' · ATR ' + last.options.atrMultiple + ' 倍 · ' + (last.options.requirePositiveExpectancy ? '启用历史正期望门槛' : '纯趋势基线');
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
    $('trMetrics').replaceChildren(metric('累计净收益',pct(stats.netReturn),'期末含未实现盈亏',color(stats.netReturn)),metric('最大回撤',rate(stats.maxDrawdown),'按收盘净值计算'),metric('已结束交易',fmt(stats.closed,0),'胜率 ' + rate(stats.winRate)),metric('账户净利润',fmt(stats.netProfit),'含浮盈亏 · 手续费 ' + fmt(stats.totalFees),color(stats.netProfit)));
    $('trSideStats').replaceChildren();
    for (const [key,title] of [['long','多头贡献'],['short','空头贡献']]) {
      const value = stats[key] || {}, block = node('div'); block.append(node('b','',title),node('span',color(value.netProfit),fmt(value.netProfit)),node('small','',fmt(value.closed,0) + ' 笔交易 · ' + (value.closed ? rate(value.wins/value.closed) : '—') + ' 胜率')); $('trSideStats').append(block);
    }
    drawCurve(); renderTrades();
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
    $('trProbability').classList.toggle('tr-unknown',!known);
    $('trProbabilityN').textContent = fmt(probability?.n || 0,0) + ' 笔匹配交易';
    $('trProbabilityCI').textContent = known ? '95% 区间 ' + rate(probability.low) + ' – ' + rate(probability.high) : '至少 12 笔后显示估计，当前不作概率判断';
    $('trProbabilityMetrics').replaceChildren(metric('每笔净期望',known ? pct(probability.expectancy) : '—','按入场名义金额',color(probability?.expectancy)),metric('平均净盈利',known ? pct(probability.avgWin) : '—','已扣交易成本'),metric('平均净亏损',known ? rate(probability.avgLoss) : '—','亏损幅度绝对值'),metric('平均交易成本',known ? rate(probability.avgCost) : '—','成本披露，不再次扣除'));
    $('trExpectationFormula').textContent = known && Number.isFinite(probability.grossP) ? '成本前分解 · ' + rate(probability.grossP) + ' × ' + rate(probability.avgGrossWin) + ' − ' + rate(1-probability.grossP) + ' × ' + rate(probability.avgGrossLoss) + ' − ' + rate(probability.avgCost) + ' = ' + pct(probability.expectancy) : '净期望需等待足够多的已结束交易。';
    $('trProbabilityMethod').textContent = (probability?.method || '按方向与价格、量能及波动特征匹配已完成交易。') + ' ' + (probability?.featureDefinition || '') + ' ' + (report.evidenceSource || '') + (known && Number.isFinite(probability.posteriorMean) ? ' Beta(1,1) 后验均值 ' + rate(probability.posteriorMean) + '。' : '') + ' 统计区间反映样本不确定性；这是历史经验估计，尚未证明未来概率校准。';
  }
  function renderFeasibility() {
    if (!report) return;
    const current = report.current || {}, pending = current.pending || '', side = /Long/.test(pending) ? 'long' : /Short/.test(pending) ? 'short' : null;
    const hasEntry = ['openLong','openShort','reverseLong','reverseShort'].includes(pending);
    const fundamental = $('trFundamental').value, event = $('trEvent').value, probability = side ? getProbability(side) : null;
    let title = '等待新的入场条件', badge = '等待信号', tone = '', detail = '当前没有完整入场信号。持仓管理与保护止损仍按原规则执行。';
    if (fundingIncomplete()) { title = '成本数据不足，开单判断未完成'; badge = '资金费缺口'; detail = '历史资金费未完整计入，无法确认完整成本下的净期望。量价信号仍可查看，当前不输出开仓可行结论。'; }
    else if (hasEntry) {
      if (event === 'pause') { title = '当前暂停新开仓'; badge = '事件拦截'; tone = 'tr-negative'; detail = '存在重大事件风险。保留平仓和止损，不新增或反向增加仓位。'; }
      else if (event === 'unknown') { title = '事件风险待评估，暂不开仓'; badge = '信息未齐'; detail = '尚未评估重大事件风险，不能将缺失信息自动视为正常。量价条件和历史统计单独保留。'; }
      else if ((side === 'long' && fundamental === 'bear') || (side === 'short' && fundamental === 'bull')) { title = '基本面与方向冲突，暂不开仓'; badge = '证据冲突'; tone = 'tr-negative'; detail = '量价入场条件成立，但当前基本面判断与拟交易方向相反。'; }
      else if (fundamental === 'unknown') { title = '量价条件成立，基本面待评估'; badge = '信息未齐'; detail = '尚未形成涵盖基本面的最终开单判断。历史条件胜率仍仅对应已取得的历史特征。'; }
      else if (!probability?.known) { title = '方向条件成立，概率证据不足'; badge = '样本不足'; detail = '历史匹配交易不足 12 笔，不能给出可信的开单盈利概率与净期望。'; }
      else if (!(probability.expectancy > 0)) { title = '历史净期望未转正，暂不开仓'; badge = '净期望不足'; detail = '当前匹配样本扣除交易成本后的平均收益不为正。'; }
      else { title = (side === 'long' ? '多头' : '空头') + '开仓条件通过'; badge = '可行性通过'; tone = 'tr-positive'; detail = '量价条件、已评估基本面与事件门槛通过，历史条件胜率 ' + rate(probability.p) + '，每笔净期望 ' + pct(probability.expectancy) + '。先确认真实成交条件，再执行；本页面不会下单。'; }
    }
    $('trDecision').textContent = title; $('trDecision').className = 'tr-decision ' + tone;
    $('trFeasibleBadge').textContent = badge; $('trFeasibleBadge').className = 'tr-badge ' + tone;
    $('trDecisionNote').textContent = detail;
  }
  function renderEvidence() {
    const data = context || {}; $('trEvidence').replaceChildren();
    const feature = report.current?.features || {}, indicators = report.indicators || {}, fast = indicators.fast?.at(-1), slow = indicators.slow?.at(-1);
    const trend = Number.isFinite(fast) && Number.isFinite(slow) ? fast > slow ? '多头排列' : fast < slow ? '空头排列' : '均线交汇' : '数据不足';
    $('trSignalEvidence').replaceChildren(metric('价格趋势',trend,'EMA20 ' + prices(fast) + ' / EMA50 ' + prices(slow)),metric('成交量比',Number.isFinite(feature.volumeRatio) ? fmt(feature.volumeRatio,2) + ' 倍' : '—','本根成交量 / 前 20 根均量'),metric('趋势强度',Number.isFinite(feature.trendStrength) ? fmt(feature.trendStrength,2) + ' ATR' : '—','两条均线距离 / ATR14'),metric('波动幅度',rate(feature.volatility),'ATR14 / 收盘价'));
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
      for (const [value,cls] of [[clock(fill.time),''],[actionNames[fill.action] || fill.action,actionsClass[fill.action] || ''],[prices(fill.price),''],[fmt(fill.quantity,6),''],[fmt(fill.fee,4),''],[fill.pnl == null ? '—' : fmt(fill.pnl,2),color(fill.pnl)],[fill.reason || '—','tr-reason-cell']]) row.append(node('td',cls,value));
      $('trTrades').append(row);
    }
    if (!fills.length) { const row = node('tr'), cell = node('td','tr-empty-table','这个区间没有触发交易。可扩大历史区间，或检查策略方向与概率过滤设置。'); cell.colSpan = 7; row.append(cell); $('trTrades').append(row); }
    $('trTradeCount').textContent = fills.length + ' 次成交 · 第 ' + (page+1) + ' / ' + pages + ' 页'; $('trPrev').disabled = page === 0; $('trNextPage').disabled = page >= pages-1;
  }
  $('trForm').addEventListener('submit',run);
  $('trClose').onclick = () => dialog.close();
  $('trCancel').onclick = () => { controller?.abort(); $('trStatus').textContent = '已取消，可调整参数后重新运行。'; };
  dialog.addEventListener('close',() => controller?.abort());
  $('trProbSide').onchange = renderProbability;
  $('trFundamental').onchange = renderFeasibility; $('trEvent').onchange = renderFeasibility;
  $('trPrev').onclick = () => { page--; renderTrades(); }; $('trNextPage').onclick = () => { page++; renderTrades(); };
  $('trClear').onclick = () => { bridge().clearChart?.(); $('trStatus').textContent = '已清除行情图上的趋势交易标记。'; };
  $('trChart').onclick = async () => {
    if (!report || !last) return;
    $('trChart').disabled = true;
    try { await bridge().showOnChart(last.asset,last.tf,report); dialog.close(); }
    catch (error) { $('trStatus').textContent = '图表未更新 · ' + error.message; }
    finally { $('trChart').disabled = false; }
  };
  $('trAsset').addEventListener('change',enforceMarketMode);
  $('trCostPreset').addEventListener('change',updateCosts);
  for(const id of ['trCapital','trRisk'])$(id).addEventListener('input',updateCosts);
  for (const id of ['trAsset',...preferenceIds]) $(id).addEventListener('change',markStale);
  for (const id of ['trCount','trCapital','trRisk','trFee','trSlip','trATR']) $(id).addEventListener('input',markStale);
  const trigger = $('trendOpen'); if (trigger) trigger.addEventListener('click',open);
  window.TrendSystem = {open,getReport:() => report};
})();
