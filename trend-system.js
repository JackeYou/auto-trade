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
  let formulaInputStamp=null;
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
    <section class="tr-shared-settings" aria-label="回测与模拟盘共享策略设置">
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
        <label>最低净获利概率 %<input id="trMinProbability" type="number" min="0" max="100" step="1" value="60" required><small>必须严格高于此阈值；0–100%</small></label>
        <label>证据模式<select id="trEvidenceMode"><option value="combined" selected>综合证据（默认）</option><option value="technical">量价技术诊断</option></select><small>技术诊断不代表综合概率</small></label>
      </div>
      <section class="tr-formula-panel" id="trFormulaPanel" aria-labelledby="trFormulaTitle">
        <div class="tr-formula-heading"><div><h3 id="trFormulaTitle">开仓公式与指标设置</h3><p>只允许白名单指标和整数周期；不执行用户脚本。周期单位是 K 线根数，不是日数。</p></div><span id="trFormulaValidation" class="tr-formula-validation" role="status" aria-live="polite">待检查</span></div>
        <div class="tr-formula-editor" aria-label="可编辑趋势开仓指标">
          <label>均线类型<select id="trMaType"><option value="ema">EMA</option><option value="sma">SMA</option></select><small>快慢线统一算法；同时影响趋势、退出与样本分组</small></label>
          <label>快线周期<input id="trFast" type="number" min="2" max="200" step="1" value="20" required><small>2–200 根</small></label>
          <label>慢线周期<input id="trSlow" type="number" min="2" max="200" step="1" value="50" required><small>须大于快线周期</small></label>
          <label>触发条件<select id="trTriggerType"><option value="channel">此前 N 根价格通道突破</option><option value="roc">ROC(N)动量方向</option></select><small>通道取此前高/低且排除当前K线；ROC=(当前收盘/ N 根前收盘)−1</small></label>
          <label>触发周期 N<input id="trBreakout" type="number" min="2" max="200" step="1" value="20" required><small>2–200 根</small></label>
          <label>最低一致度设底 %<input id="trMinAgreement" type="number" min="0" max="100" step="1" value="20" required><small>0–100%；按一致度设底开仓（非概率）</small></label>
          <button type="button" id="trFormulaReset">恢复默认公式</button>
        </div>
        <p id="trFormulaEditStatus" class="tr-formula-meta">编辑方案 · 等待载入已保存参数并生成动态公式模板。</p>
        <div class="tr-agreement-summary" id="trAgreementSummary" aria-live="polite" aria-label="六维看涨看跌看平信号一致度">
          <p id="trAgreementFormulaText">一致度公式：Raw = (s₁趋势动量 + s₂主动CVD + s₃盘口OBI + s₄杠杆OI/费率 + s₅情绪FGI + s₆跨市场流动性) / 6；Adjusted = Raw × 波动收缩(正常 ×1.0 或 P90 高波 ×0.7)；若 |Raw| &lt; 0.3 且正分 ≥ 2、负分 ≥ 2，为无共识/冲突：看涨 = 0%、看跌 = 0%、看平 = 100%；否则：看涨 = max(0, Adjusted)、看跌 = max(0, −Adjusted)、看平 = 1 − |Adjusted|。看涨 + 看跌 + 看平 = 100%（信号一致度 ≠ 涨跌/获利概率）。</p>
          <div class="tr-agreement-cards">
            <div class="tr-agreement-card tr-agreement-bull"><span>看涨一致度</span><strong id="trAgreementBull">未知 / 待计算</strong><small id="trAgreementBullVotes">六维票数待计算</small></div>
            <div class="tr-agreement-card tr-agreement-bear"><span>看跌一致度</span><strong id="trAgreementBear">未知 / 待计算</strong><small id="trAgreementBearVotes">六维票数待计算</small></div>
            <div class="tr-agreement-card tr-agreement-flat"><span>看平一致度</span><strong id="trAgreementFlat">未知 / 待计算</strong><small id="trAgreementFlatVotes">含中性、未观测或冲突归平</small></div>
            <div class="tr-agreement-card tr-agreement-regime"><span>共振与尾部波动</span><strong id="trAgreementRegime">未知 / 待计算</strong><small id="trAgreementRegimeDetail">10 期波动率 / 已收盘 60 期 P90</small></div>
          </div>
          <div class="tr-agreement-dimensions" id="trAgreementDimensions" aria-label="六维已收盘评分明细"></div>
          <p class="tr-agreement-note">六维固定分母；未观测记 0 但不可当作已知中性，也不按已知维度重新归一。正负反向票的净抵消部分与高波收缩差额均归入看平一致度；三态恒加总 100%。一致度不是上涨概率或交易获利概率。</p>
        </div>
        <div class="tr-formula-results" id="trFormulaResults">
          <article class="tr-formula-side" id="trFormulaLong"><h4>做多公式</h4><p class="tr-formula-equation" id="trFormulaLongEquation"></p><div class="tr-formula-checks" id="trFormulaLongChecks"></div></article>
          <article class="tr-formula-side" id="trFormulaShort"><h4>做空公式</h4><p class="tr-formula-equation" id="trFormulaShortEquation"></p><div class="tr-formula-checks" id="trFormulaShortChecks"></div></article>
        </div>
        <p id="trFormulaDecisionReason" class="tr-formula-meta">回测尚未运行；当前只显示编辑模板和“待计算”，不会把未知项当作通过。</p>
        <p id="trFormulaPaperFrozen" class="tr-formula-frozen">模拟账户冻结方案：当前无已启动账户。修改此编辑草案不会改动既有模拟账户。</p>
        <p class="tr-formula-footnote">基础条件来自引擎同一决策：方向权限、快慢线关系、所选通道/ROC触发与六维信号一致度设底；均线动量只投一票。量比、趋势强度与ATR波动只用于历史样本分组，不重复投票。综合模式还要求时点证据、完整成本、成熟样本、pNet 严格高于阈值且 E&gt;0；一致度不能代替概率、净期望或固定风险。退出/保护独立于新增仓位门。技术诊断不适用综合基本面门，但仍执行显式事件暂停；不会将未观测伪装为已知或通过。</p>
      </section>
      <details class="tr-rules" id="trPitPanel"><summary>导入时点基本面与事件快照</summary><label>JSON 文件<input type="file" id="trPitFile" accept="application/json,.json"></label><p id="trPitStatus" class="tr-note" role="status" aria-live="polite">仅使用信号决策时点已公开且有效的同标的快照。</p><button type="button" id="trPitClear">清除已导入快照</button></details>
      <p class="tr-note" id="trRiskExplain"></p>
      <details class="tr-rules"><summary>单笔风险、手续费与滑点是什么？</summary><p>单笔风险用于按止损距离计算仓位。例如账户 10,000 USDT、单笔风险 0.5%，计划止损损失约为 50 USDT；止损距离越远，开仓数量越小。跳空、断线或成本变化可能使实际模拟损失超过计划值。</p><p>手续费是每次成交按名义金额收取的费用，开仓和平仓各收一次。使用模拟预设时，U 本位永续按单边 0.05%、现货按单边 0.10% 估算；这不是读取你个人账户的费率。VIP、BNB 抵扣和活动费率可切换自定义。<a href="https://www.binance.com/en/support/faq/detail/360033544231" target="_blank" rel="noopener noreferrer">Binance 费用说明</a></p><p>滑点是参考价格与实际成交价的偏差。本系统默认每边额外 0.02% 作为模拟假设，可自定义。模拟盘先按买一／卖一报价成交，再加这部分残余滑点；价差、交易量和网络延迟都会影响真实成交。这些默认值让你无需每次填写，保留设置是为了适配不同成交条件。</p></details>
      <details class="tr-rules"><summary>强制开仓门槛、概率口径与参考来源</summary><p>所有新增及反向开仓均不可绕过硬门：成本后净获利概率 pNet 严格高于设置阈值，且每笔净期望 E 严格大于 0。平仓、保护止损及持仓管理不受开仓门槛限制。</p><p>均线类型/周期与通道或 ROC 入场触发由上方常驻白名单编辑器控制，并用于重建对应影子样本；快线配置同时影响趋势与退出确认，ATR 用于保护止损和仓位计算。持仓退出仍由核心收盘规则或保护止损独立判断，反手先平仓再通过另一方向开仓门；最大名义仓位为账户净值的 1 倍。现货仅支持做多与空仓，多空交易请选择 U 本位永续。</p><p>历史条件胜率只统计当时已经结束的交易，并按方向与市场特征匹配。至少 12 笔匹配样本才显示估计值及 95% 区间。它是策略交易盈利概率的历史估计，不等同于下一根 K 线上涨概率。</p><p>价值判断采用「胜率 × 平均盈利 − 败率 × 平均亏损 − 交易成本」。结果中净盈利与净亏损已扣交易成本，不能再重复扣除；成本前分解单独列出。样本不足时不以指标评分替代概率。</p><p>参考 <a href="https://x.com/Dan1ro0/status/2127502828386345436" target="_blank" rel="noopener noreferrer">Dan1ro0 的概率建模思路</a>，借鉴相似动量、波动状态分组，以及 Beta-Binomial 更新与不确定性。原文研究 Polymarket 短周期二元市场，本系统不沿用其二元赔率或收益声明。Beta(1,1) 后验作为补充估计，不与经验胜率混算净期望。</p></details>
    </section></form>
    <nav class="tr-tabs" role="tablist" aria-label="趋势交易模块"><button id="trTabBacktest" type="button" role="tab" aria-selected="true" aria-controls="trBacktestPanel">趋势交易回测</button><button id="trTabPaper" type="button" role="tab" aria-selected="false" aria-controls="trPaperPanel" tabindex="-1">实时模拟盘</button></nav>
    <div id="trBacktestPanel" role="tabpanel" aria-labelledby="trTabBacktest">
    <div class="tr-controls"><span class="tr-note">每次运行均应用上方共享设置；pNet 与净期望均为不可绕过的硬门。</span><div><button type="button" id="trCancel" hidden>取消</button><button class="tr-primary" id="trRun" type="submit" form="trForm">运行趋势回测</button></div></div>
    <p class="tr-status" id="trStatus" role="status" aria-live="polite">选择标的后运行，生成持仓判断、历史胜率与交易记录。</p>
    <section id="trEmpty" class="tr-empty"><div class="tr-flow"><b>做多</b><span>趋势退出</span><b>空仓</b><span>反向条件成立</span><b>做空</b></div><h3>开仓、持有、退出、反手，分别判断</h3><p>多头失效先结束多头风险，空头信号成立才反手。基本面与事件单独作为当前开仓约束，避免把今天的信息写回历史。</p></section>
    <div id="trReport" hidden>
      <div class="tr-report-head"><div><h3 id="trReportTitle">趋势研究结果</h3><p id="trReportRange"></p><p id="trReportParams"></p></div><div class="tr-chart-actions"><button type="button" id="trClear">清除图上标记</button><button type="button" id="trChart" class="tr-primary">在行情图查看</button></div></div>
      <section class="tr-position"><div><span>当前模拟持仓</span><strong id="trPosition">—</strong><small id="trPositionDetail"></small></div><div><span>保护止损线</span><strong id="trStop">—</strong><small>已持仓保护 / 单向调整</small></div><div class="tr-position-reason"><span>触发原因与下一步</span><p id="trReason"></p><small id="trNext"></small></div></section>
      <section class="tr-questions" id="trQuestions" aria-label="四个交易问题"></section>
      <div class="tr-decision-grid">
        <section class="tr-box tr-feasibility"><div class="tr-section-head"><h3>当前开单可行性</h3><span class="tr-badge" id="trFeasibleBadge">等待信号</span></div><p class="tr-decision" id="trDecision"></p><p class="tr-note" id="trDecisionNote"></p><p class="tr-note">此处仅展示 TrendEngine 对最后一根已收盘 K 线的共享决策；回测后取得的当前信息不会回填历史信号。综合证据缺失时不输出虚假概率。</p></section>
        <section class="tr-box"><div class="tr-section-head"><h3>历史条件胜率（成本前 / 后）</h3><select id="trProbSide" aria-label="胜率方向"><option value="long">多头样本</option><option value="short">空头样本</option></select></div><p class="tr-data-warning" id="trProbabilityCost" hidden></p><div class="tr-probability"><strong id="trProbability">—</strong><div><b id="trProbabilityN"></b><p id="trProbabilityCI"></p></div></div><div class="tr-prob-metrics" id="trProbabilityMetrics"></div><p class="tr-formula" id="trExpectationFormula"></p><p class="tr-note" id="trProbabilityMethod"></p></section>
      </div>
      <section class="tr-box tr-evidence"><div class="tr-section-head"><h3>基本面与市场证据</h3><span id="trContextTime" class="tr-note"></span></div><div class="tr-signal-evidence" id="trSignalEvidence"></div><div class="tr-evidence-grid" id="trEvidence"></div><p class="tr-note" id="trEvidenceNotes"></p><p class="tr-note">量价特征来自回测末尾已收盘 K 线。市值与供给只描述当前背景；资金费与 OI 不单独代表买卖方向。缺少历史基本面时，这些字段不参与历史胜率计算。</p></section>
      <section class="tr-performance"><div class="tr-section-head"><h3>回测表现</h3><span class="tr-note">含手续费与滑点 · 持仓按收盘价估值</span></div><p class="tr-data-warning" id="trPerformanceCost" hidden></p><div class="tr-metrics" id="trMetrics"></div><div class="tr-curve" id="trCurve"></div><div class="tr-side-stats" id="trSideStats"></div></section>
      <section class="tr-box"><div class="tr-section-head"><h3>开平仓记录</h3><span class="tr-action-legend"><i class="tr-long">开多</i><i class="tr-close-long">平多</i><i class="tr-short">开空</i><i class="tr-close-short">平空</i></span></div><div class="tr-table-scroll"><table><thead><tr><th>时间 UTC+8</th><th>动作</th><th>成交价</th><th>数量</th><th>手续费</th><th>滑点成本</th><th>该次成交盈亏</th><th>入场决策快照</th><th>成交原因</th></tr></thead><tbody id="trTrades"></tbody></table></div><div class="tr-pagination"><span id="trTradeCount"></span><div><button type="button" id="trPrev">上一页</button><button type="button" id="trNextPage">下一页</button></div></div></section>
      <p class="tr-warnings" id="trWarnings"></p>
    </div></div><div id="trPaperPanel" role="tabpanel" aria-labelledby="trTabPaper" hidden><p class="tr-note">实时模拟盘使用独立账户；不会导入回测成交。启动、暂停或重置均不会发送真实订单。</p></div>`;
  document.body.append(dialog);

  const preferenceIds = ['trPeriod','trMode','trCount','trCapital','trRisk','trFee','trSlip','trATR','trCostPreset','trMinProbability','trEvidenceMode',...formulaPreferenceIds];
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
  function formulaSignature(){return formulaPreferenceIds.map(id=>$(id).value).join('\u001f');}
  function formulaEdited(){const signature=formulaSignature();if(signature===formulaInputStamp)return;formulaInputStamp=signature;savePreferences();markStale();}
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
    const evidenceMode=$('trEvidenceMode').value;
    if (!['combined','technical'].includes(evidenceMode)) throw Error('证据模式无效。');
    return {minProbability:Number($('trMinProbability').value)/100,evidenceMode,...formulaSettings()};
  }
  function statusText(value){return value===true?'通过':value===false?'未通过':'未知 / 待计算';}
  function addFormulaCheck(host,label,value,detail='',status=null){
    const state=status===null?value===true?'pass':value===false?'blocked':'unknown':status;
    const shown=state==='na'?'不适用':state==='unknown'?'未知 / 待计算':statusText(value);
    const item=node('div','tr-formula-check tr-formula-'+state);
    item.append(node('span','tr-formula-check-name',label),node('strong','tr-formula-check-state',shown),node('small','tr-formula-check-detail',detail||'尚无对应收盘计算结果。'));
    host.append(item);
  }
  function formulaTemplate(config,side){
    const fast=`${String(config.maType||'ema').toUpperCase()}${config.fast??'?'}`,slow=`${String(config.maType||'ema').toUpperCase()}${config.slow??'?'}`;
    const sign=side==='long'?'>':'<';
    const trigger=config.triggerType==='roc'?`ROC(${config.breakout??'?'}) ${sign} 0%`:`收盘 ${sign} 此前 ${config.breakout??'?'} 根 ${side==='long'?'最高价':'最低价'}`;
    return `${fast} ${sign} ${slow} 且 ${trigger} 且 ${side==='long'?'看涨':'看跌'}一致度 ≥ ${rate(config.minAgreement??formulaDefaults.minAgreement)}；综合模式另需证据、成本、成熟样本、pNet 与 E 门槛。`;
  }
  function frozenPaperOptions(){
    const envelope=window.PaperTrading?.getAccount?.(),config=envelope?.config;
    if(!config)return null;
    const source=config.options||config;
    return {envelope,config,formula:{maType:source.maType??formulaDefaults.maType,triggerType:source.triggerType??formulaDefaults.triggerType,
      fast:source.fast??formulaDefaults.fast,slow:source.slow??formulaDefaults.slow,breakout:source.breakout??formulaDefaults.breakout,
      minAgreement:source.minAgreement??0},
      minProbability:source.minProbability,evidenceMode:source.evidenceMode};
  }
  const agreementDimensions=Object.freeze([['trend','价格动量与趋势'],['cvd','主动订单流 CVD'],['obi','盘口挂单不平衡 OBI'],['leverage','杠杆与仓位结构'],['fgi','情绪极端逆向 FGI'],['macro','跨市场流动性']]);
  function renderAgreementSummary(agreement){
    const known=!!agreement&&Array.isArray(agreement.dimensions)&&agreement.dimensions.length===6;
    const count=known?agreement.knownDimensions:0;
    for(const [id,value] of [['trAgreementBull',agreement?.bull],['trAgreementBear',agreement?.bear],['trAgreementFlat',agreement?.flat]]){
      $(id).textContent=known&&Number.isFinite(value)?rate(value):'未知 / 待计算';
    }
    $('trAgreementBullVotes').textContent=known?`看涨 ${agreement.bullCount} 票 / 6 维；已观测 ${count} 维`:'六维票数待计算';
    $('trAgreementBearVotes').textContent=known?`看跌 ${agreement.bearCount} 票 / 6 维；未观测 ${6-count} 维`:'六维票数待计算';
    $('trAgreementFlatVotes').textContent=known?`${agreement.flatCount} 维中性或未观测${agreement.conflict?'；多空冲突强制看平':''}`:'含中性、未观测或冲突归平';
    const volatility=agreement?.volatility||{};
    $('trAgreementRegime').textContent=!known?'未知 / 待计算':agreement.conflict?'无共识冲突 · 禁开仓':agreement.state==='bull'?'偏多共振':agreement.state==='bear'?'偏空共振':'看平观望';
    $('trAgreementRegimeDetail').textContent=!known?'10 期波动率 / 已收盘 60 期 P90':
      (volatility.known?(volatility.high?'高波 >P90 · 收缩 ×0.7':'正常波动 ×1.0'):'波动率 P90 未就绪 · 不收缩 ×1.0')+
      (volatility.known?`；当前 ${rate(volatility.current)} / P90 ${rate(volatility.p90)}`:'');
    const host=$('trAgreementDimensions');host.replaceChildren();
    for(const [index,[key,label]] of agreementDimensions.entries()){
      const dimension=known?agreement.dimensions[index]:null;
      const missing=!dimension||dimension.status==='missing';
      const value=missing?'未观测':dimension.score>0?'+1':dimension.score<0?'-1':'0';
      const badge=node('span','tr-agreement-dimension '+(missing?'tr-agreement-missing':dimension.score>0?'tr-agreement-positive':dimension.score<0?'tr-agreement-negative':'tr-agreement-neutral'));
      badge.textContent=(dimension?.label||label)+' · '+value+(dimension?.status==='partial'?'（仅部分证据）':'');
      badge.title=dimension?.detail||(!known?'尚未运行回测；'+label+'待计算':missing?label+'：历史未观测':'');
      host.append(badge);
    }
  }
  function renderFormulaSide(side,decision,formula,config){
    const host=$('trFormula'+(side==='long'?'Long':'Short')+'Checks'),equation=$('trFormula'+(side==='long'?'Long':'Short')+'Equation');
    host.replaceChildren();const direction=side==='long'?1:-1,gates=decision?.gates?.[side]||{},prob=decision?.probabilities?.[side]||{};
    const ma=String(formula?.maType||config.maType||'ema').toUpperCase(),triggerType=formula?.triggerType||config.triggerType,fastPeriod=formula?.fast??config.fast,slowPeriod=formula?.slow??config.slow,n=formula?.breakout??config.breakout;
    const fastName=ma+fastPeriod,slowName=ma+slowPeriod,sign=side==='long'?'>':'<';
    const fastValue=Number.isFinite(formula?.fastValue)?prices(formula.fastValue):'未知',slowValue=Number.isFinite(formula?.slowValue)?prices(formula.slowValue):'未知';
    const close=Number.isFinite(formula?.close)?prices(formula.close):'未知';
    const trigger=triggerType==='roc'?`ROC(${n}) ${sign} 0%（当前 ${Number.isFinite(formula?.roc)?pct(formula.roc):'未知'}）`:
      `收盘 ${close} ${sign} 此前 ${n} 根${side==='long'?'最高价':'最低价'}（${side==='long'?'上沿':'下沿'} ${Number.isFinite(side==='long'?formula?.upper:formula?.lower)?prices(side==='long'?formula.upper:formula.lower):'未知'}）`;
    const threshold=Number.isFinite(formula?.minAgreement)?formula.minAgreement:Number.isFinite(config.minAgreement)?config.minAgreement:formulaDefaults.minAgreement;
    equation.textContent=`${fastName} ${sign} ${slowName}（${fastValue} ${sign} ${slowValue}）且 ${trigger} 且 ${side==='long'?'看涨':'看跌'}一致度 ≥ ${rate(threshold)}`;
    const trendDetail=`${fastName}=${fastValue}；${slowName}=${slowValue}`;
    const triggerDetail=triggerType==='roc'?`ROC=${Number.isFinite(formula?.roc)?pct(formula.roc):'未知'}；严格${side==='long'?'大于':'小于'}0%`:
      `收盘=${close}；比较此前${n}根，不含当前K线；阈值=${Number.isFinite(side==='long'?formula?.upper:formula?.lower)?prices(side==='long'?formula.upper:formula.lower):'未知'}`;
    addFormulaCheck(host,'方向权限',gates.enabled,side==='long'?'当前多头权限':'当前空头权限');
    const trendKnown=Number.isFinite(formula?.fastValue)&&Number.isFinite(formula?.slowValue);
    const triggerKnown=Number.isFinite(formula?.close)&&(triggerType==='roc'?Number.isFinite(formula?.roc):Number.isFinite(side==='long'?formula?.upper:formula?.lower));
    addFormulaCheck(host,'均线趋势',trendKnown?gates.trend:null,trendDetail,trendKnown?undefined:'unknown');
    addFormulaCheck(host,config.triggerType==='roc'?'ROC动量触发':'价格通道触发',triggerKnown?gates.breakout:null,triggerDetail,triggerKnown?undefined:'unknown');
    const agreement=decision?.agreement,alignment=agreement?.[side==='long'?'bull':'bear'];
    addFormulaCheck(host,'一致度设底门',agreement?gates.agreement:null,
      `${side==='long'?'看涨':'看跌'}一致度 ${agreement&&Number.isFinite(alignment)?rate(alignment):'未知'} ≥ ${rate(threshold)}；六维固定分母；冲突禁开仓`,agreement?undefined:'unknown');
    const technical=decision?.evidenceMode==='technical';
    addFormulaCheck(host,'综合时点证据',gates.evidence,technical?'technical 模式：基本面/事件不适用':'同标的且决策时点已发布的证据',technical?'na':undefined);
    addFormulaCheck(host,'方向基本面',gates.fundamental,technical?'technical 模式：不适用':(decision?.evidenceBuckets?.fundamental||'时点分类未知'),technical?'na':undefined);
    const eventStatus=decision?.evidenceBuckets?.event==='pause'?'时点快照标记 pause；无论证据模式均禁止新增仓位':technical?'technical 模式仍执行显式事件暂停门':'时点事件分类 '+(decision?.evidenceBuckets?.event||'未知');
    addFormulaCheck(host,'显式事件暂停门',gates.event,eventStatus);
    addFormulaCheck(host,'历史成本完整',gates.cost,decision?.costComplete===true?'资金费等适用成本覆盖完整':decision?.costComplete===false?'成本数据缺口':'成本状态未知');
    const minSamples=prob.minSamples??prob.requiredSamples??12,sampleStatus=prob.known===true?true:null;
    addFormulaCheck(host,'成熟同组样本',sampleStatus,`n=${Number.isFinite(prob.n)?fmt(prob.n,0):'未知'} / 最少 ${minSamples}；样本不足或缺数据时不退回其他分组`,prob.known===true?'pass':'unknown');
    addFormulaCheck(host,'净胜率硬门 pNet > 阈值',gates.probability,`pNet=${Number.isFinite(prob.pNet)?rate(prob.pNet):'未知'}；阈值=${Number.isFinite(decision?.minProbability)?rate(decision.minProbability):rate(config.minProbability)}；严格大于`,prob.known===true?undefined:'unknown');
    const gross=Number.isFinite(prob.grossP)?rate(prob.grossP):'未知',win=Number.isFinite(prob.avgGrossWin)?pct(prob.avgGrossWin):'未知',loss=Number.isFinite(prob.avgGrossLoss)?pct(prob.avgGrossLoss):'未知',cost=Number.isFinite(prob.avgCost)?pct(prob.avgCost):'未知';
    addFormulaCheck(host,'净期望硬门 E > 0',gates.expectancy,`E=${Number.isFinite(prob.expectancy)?pct(prob.expectancy):'未知'}；pGross×G − (1−pGross)×L − C = ${gross}×${win} − (1−${gross})×${loss} − ${cost}`,prob.known===true?undefined:'unknown');
    addFormulaCheck(host,'持仓/反手允许',formula?.[side==='long'?'stateAllowsLong':'stateAllowsShort'],decision?.exit?'已触发退出，仍需独立反向入场门':'空仓或按核心退出状态判断');
    addFormulaCheck(host,'账户权益允许',formula?.equityAllows,'使用决策上下文中账户权益状态');
    const selected=decision?.side===direction,canOpen=selected?decision?.canOpen:null;
    addFormulaCheck(host,'共享内核最终开仓决策',canOpen,selected?(decision?.entryReason||decision?.reason||'TrendEngine 同源理由'):'该方向不是本收盘的引擎选中方向；仅列示此方向各门状态');
  }
  function renderFormulaPanel(){
    let draft;try{draft=formulaSettings();}catch(_){draft={maType:$('trMaType').value,triggerType:$('trTriggerType').value,fast:$('trFast').value,slow:$('trSlow').value,breakout:$('trBreakout').value};}
    const current=report?.current||{},decision=current.decision||current.entryDecision||null,formula=decision?.formula||null,runOptions=last?.options||null;
    const config=runOptions?{...formulaDefaults,...runOptions}:draft;
    const meta=$('trFormulaEditStatus');
    if(decision){meta.textContent='回测末根收盘 · '+assetLabel(last.asset)+' · '+last.tf+' · '+clock(decision.decisionAt??decision.time)+' · '+(decision.strategyVersion||'策略版本未知')+' / '+(decision.configHash||'配置签名未知')+'；此结果属于已运行的回测配置。';}
    else meta.textContent='编辑方案 · '+String(draft.maType||'未知').toUpperCase()+String(draft.fast||'?')+' / '+String(draft.maType||'未知').toUpperCase()+String(draft.slow||'?')+' + '+(draft.triggerType==='roc'?'ROC':'此前高低通道')+String(draft.breakout||'?')+'；参数有效仍须重新运行，未知值不会显示为通过。';
    renderAgreementSummary(decision?.agreement||null);
    renderFormulaSide('long',decision,formula,config);renderFormulaSide('short',decision,formula,config);
    const reason=$('trFormulaDecisionReason');reason.textContent=decision?(decision.entryReason||decision.reason||current.reason||'引擎未提供开仓理由'):'待计算 · '+(report?'引擎未返回收盘决策':'尚未运行回测；编辑模板不代表公式已计算');
    const frozen=frozenPaperOptions();
    $('trFormulaPaperFrozen').textContent=frozen?'模拟账户冻结方案 · '+(frozen.config.asset?.symbol||frozen.config.asset?.id||'标的未知')+' · '+(frozen.config.tf||frozen.config.period||'周期未知')+' · '+formulaTemplate(frozen.formula,'long')+' · 看涨/看跌一致度设底 '+rate(frozen.formula.minAgreement)+' · pNet 阈值 '+rate(frozen.minProbability)+' · '+(frozen.evidenceMode==='technical'?'technical':'combined')+'；改变上方编辑方案不会修改该账户。':'模拟账户冻结方案：当前无已启动账户。修改此编辑草案不会改动既有模拟账户。';
  }
  function updateFormulaValidation(){
    let error='';try{formulaSettings();}catch(e){error=e.message;}
    const status=$('trFormulaValidation');status.textContent=error?'参数无效 · '+error:'参数有效 · 运行后才显示实际值与条件';status.classList.toggle('tr-formula-invalid',!!error);
    for(const id of formulaPreferenceIds)$(id).setAttribute('aria-invalid',String(!!error));
    if($('trRun'))$('trRun').disabled=!!error||!assets.length||!!controller;
    renderFormulaPanel();return !error;
  }
  function selectPanel(panel,focus=false) {
    const paper=panel==='paper'; $('trBacktestPanel').hidden=paper; $('trPaperPanel').hidden=!paper;
    for (const [id,active] of [['trTabBacktest',!paper],['trTabPaper',paper]]) { const tab=$(id); tab.setAttribute('aria-selected',String(active)); tab.tabIndex=active?0:-1; }
    if(focus)$(paper?'trTabPaper':'trTabBacktest').focus();
    if(paper){const refresh=window.PaperTrading?.refresh?.();if(refresh?.then)refresh.then(renderFormulaPanel).catch(()=>renderFormulaPanel());}
    renderFormulaPanel();
  }
  function assetLabel(a) { return (a.name ? a.name + ' · ' : '') + (a.symbol || a.id) + (a.kind ? ' · ' + (a.kind === 'um' ? 'U 本位永续' : '币本位') : ' · 现货价格'); }
  function fillAssets() {
    const selected = bridge().selected(), wanted = $('trAsset').value || (selected?.kind === 'um' ? selected.id : 'UM:BTCUSDT');
    assets = bridge().assets().filter(a => a && a.market !== 'stock');
    if (selected && selected.market !== 'stock' && !assets.some(a => a.id === selected.id)) assets.unshift(selected);
    $('trAsset').replaceChildren();
    for (const asset of assets) { const opt = node('option','',assetLabel(asset)); opt.value = asset.id; $('trAsset').append(opt); }
    if (assets.some(a => a.id === wanted)) $('trAsset').value = wanted;
    enforceMarketMode();
    updateFormulaValidation();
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
    renderFormulaPanel();
  }
  function markStale() {
    if (controller) { controller.abort(); controller = null; setBusy(false); }
    if (report) clearResult();
    $('trStatus').textContent='配置已变更，旧报告/开仓结论已清除，等待按当前配置重新运行。';
    updateFormulaValidation();
  }
  function clearResult() { report = null; last = null; context = null; $('trReport').hidden = true; $('trEmpty').hidden = false; $('trChart').disabled = true; window.TrendBridge?.clearChart?.(); renderFormulaPanel(); }
  function fundingIncomplete() { return !!last?.asset?.kind && (report?.costComplete !== true || context?.fundingComplete !== true); }
  function setBusy(busy) { $('trRun').disabled=busy||!formulaSettingsValid()||!assets.length; $('trCancel').hidden=!busy; $('trForm').setAttribute('aria-busy',String(busy)); }
  function formulaSettingsValid(){try{formulaSettings();return true;}catch(_){return false;}}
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
      const options = {...getOptions(),capital:number('trCapital'),riskPerTrade:number('trRisk')/100,maxExposure:1,fee:number('trFee')/100,slip:number('trSlip')/100,atrMultiple:number('trATR'),allowLong:$('trMode').value !== 'short',allowShort:$('trMode').value !== 'long',minSamples:12};
      savePreferences();
      const bars = await api.history(asset,tf,count+250,asOf,task.signal);
      if (controller !== task || task.signal.aborted) return;
      $('trStatus').textContent = '历史行情已载入，正在获取基本面与历史资金费…';
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (controller !== task || task.signal.aborted) return;
      context = api.context ? await api.context(asset,task.signal,{bars,tf}).catch(error => ({asOf,missing:['当前基本面与衍生品数据读取失败'],notes:[error.message]})) : {asOf,missing:['未配置基本面数据源']};
      if (controller !== task || task.signal.aborted) return;
      options.startIndex = Math.max(0,bars.length-count);
      options.assetId = asset.id; options.period = tf;
      options.fundingFetched = !asset.kind || context?.fundingFetched === true;
      options.costComplete = !asset.kind ? true : context?.fundingFetched === true ? undefined : false;
      options.evidenceSnapshots = window.TrendEvidence?.getSnapshots?.() || [];
      options.asOf = asOf;
      options.barSeconds = { '1h':3600,'4h':14400,'1d':86400,'1w':604800 }[tf];
      if (Array.isArray(context?.funding)) options.funding = context.funding;
      report = window.TrendEngine.run(bars,options);
      report.bars = bars;
      last = {asset,tf,bars,options,asOf,count}; page = 0;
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
    $('trReportParams').textContent = '本次运行参数 · '+last.count+' 根 · '+String(last.options.maType||'ema').toUpperCase()+last.options.fast+'/'+String(last.options.maType||'ema').toUpperCase()+last.options.slow+' · '+(last.options.triggerType==='roc'?'ROC('+last.options.breakout+')':'此前'+last.options.breakout+'根价格通道')+' · ATR'+(last.options.atrPeriod||14)+'×'+last.options.atrMultiple+' · 初始资金 '+fmt(last.options.capital)+' · 风险 '+rate(last.options.riskPerTrade)+' · 一致度设底 ≥ '+rate(last.options.minAgreement)+'（非概率） · pNet 硬阈值 > '+rate(last.options.minProbability)+' · 证据模式：'+(last.options.evidenceMode==='technical'?'量价技术诊断':'综合证据')+' · E 必须 > 0';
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
    $('trProbSide').value = preferred; renderProbability(); renderFeasibility(); renderEvidence(); renderFormulaPanel();
    const fillCount=stats.fills ?? report.fills?.length ?? 0;
    $('trMetrics').replaceChildren(metric('累计净收益率',pct(stats.netReturn),'期末含未实现盈亏',color(stats.netReturn)),metric('最大回撤',rate(stats.maxDrawdown),'按收盘净值计算'),metric('完整往返交易',fmt(stats.closed,0),'成本后胜率 pNet ' + rate(stats.winRate)),metric('成交次数',fmt(fillCount,0),'开仓与平仓分别计一次'),metric('账户净利润',fmt(stats.netProfit),'含浮盈亏 · 手续费 ' + fmt(stats.totalFees),color(stats.netProfit)));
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
    const agreement=decision.agreement,side=decision.side===-1?'bear':'bull';
    const detail=[agreement&&Number.isFinite(agreement[side])?'信号一致度 '+rate(agreement[side])+' / 设底 '+rate(agreement.minAgreement):'一致度未知',Number.isFinite(p.pNet??p.p)?'pNet '+rate(p.pNet??p.p):'pNet 未知',Number.isFinite(p.n)?'n '+fmt(p.n,0):'n 未知',Number.isFinite(p.expectancy)?'E '+pct(p.expectancy):'E 未知','pNet 阈值 '+rate(threshold)].join(' · ');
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
  $('trForm').addEventListener('submit',run);
  $('trTabBacktest').onclick=()=>selectPanel('backtest'); $('trTabPaper').onclick=()=>selectPanel('paper');
  $('trTabBacktest').onkeydown=event=>{if(event.key==='ArrowRight'){event.preventDefault();selectPanel('paper',true);}else if(event.key==='ArrowLeft'){event.preventDefault();selectPanel('backtest',true);}};
  $('trTabPaper').onkeydown=event=>{if(event.key==='ArrowRight'){event.preventDefault();selectPanel('backtest',true);}else if(event.key==='ArrowLeft'){event.preventDefault();selectPanel('backtest',true);}};
  for(const id of ['trMinProbability','trEvidenceMode'])$(id).addEventListener('change',()=>{savePreferences();markStale();});
  $('trPaperPanel').addEventListener('focusin',()=>window.PaperTrading?.refresh?.());
  const evidenceStatus = snapshots => {
    const count=Array.isArray(snapshots)?snapshots.length:0;
    let imported=count;
    try { imported=window.TrendEvidence?.getImportedCount?.()??count; } catch (_) { imported=0; }
    if (!Array.isArray(snapshots)) { $('trPitStatus').textContent='本地证据存储暂不可读，请重新导入或刷新页面。'; $('trPitClear').disabled=true; return; }
    $('trPitStatus').textContent=count?`共 ${count} 条时点证据快照，其中 ${imported} 条来自文件导入；仅决策时点可用的同标的记录参与匹配。`:'当前没有时点证据快照。';
    $('trPitClear').disabled=imported===0;
  };
  $('trPitFile').addEventListener('change',async event=>{
    const file=event.target.files?.[0]; if(!file)return;
    $('trPitStatus').textContent='正在校验并导入快照…';
    try { evidenceStatus(await window.TrendEvidence.importSnapshots(await file.text())); markStale(); }
    catch(error) { $('trPitStatus').textContent='导入失败 · '+(error?.message||String(error)); }
    finally { event.target.value=''; }
  });
  $('trPitClear').addEventListener('click',async()=>{
    $('trPitClear').disabled=true;
    try { evidenceStatus(await window.TrendEvidence.clearImported()); markStale(); }
    catch(error) { $('trPitStatus').textContent='清除失败 · '+(error?.message||String(error)); }
  });
  window.addEventListener('trend-evidence-change',event=>evidenceStatus(event.detail));
  if(window.TrendEvidence?.getSnapshots)evidenceStatus(window.TrendEvidence.getSnapshots());
  $('trClose').onclick = () => dialog.close();
  $('trCancel').onclick = () => { controller?.abort(); $('trStatus').textContent = '已取消，可调整参数后重新运行。'; };
  dialog.addEventListener('close',() => controller?.abort());
  $('trProbSide').onchange = renderProbability;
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
  for(const id of ['trAsset',...preferenceIds.filter(id=>!formulaPreferenceIds.includes(id))])$(id).addEventListener('change',markStale);
  for(const id of ['trCount','trCapital','trRisk','trFee','trSlip','trATR'])$(id).addEventListener('input',markStale);
  formulaInputStamp=formulaSignature();
  for(const id of formulaPreferenceIds){$(id).addEventListener('input',formulaEdited);$(id).addEventListener('change',formulaEdited);}
  $('trFormulaReset').addEventListener('click',()=>{for(const id of formulaPreferenceIds){const key={trMaType:'maType',trTriggerType:'triggerType',trFast:'fast',trSlow:'slow',trBreakout:'breakout',trMinAgreement:'minAgreement'}[id];$(id).value=String(id==='trMinAgreement'?formulaDefaults.minAgreement*100:formulaDefaults[key]);}formulaEdited();});
  const trigger = $('trendOpen'); if (trigger) trigger.addEventListener('click',open);
  if(window.MutationObserver)new MutationObserver(()=>{if(dialog.open)renderFormulaPanel();}).observe($('trPaperPanel'),{subtree:true,childList:true});
  updateFormulaValidation();
  window.TrendSystem = {open,getReport:() => report,getOptions};
})();
