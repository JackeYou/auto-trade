# 趋势交易：使用与开发说明

本功能仅用于策略研究与虚拟模拟，不连接真实交易账户、不发送真实订单；不构成投资建议，也不保证收益。回测与模拟结果受历史样本、成本假设、执行时机与网络状态影响，不能视为未来表现。

## 界面结构与开始使用

趋势交易弹窗由上方的**共享策略设置**（含实时开仓公式与六维因子预览）和下方的双 Tab 面板——**趋势交易回测**与**实时模拟盘**——组成，两者均为单标的视图并共享同一套控制栏、状态条、空状态引导卡、三栏持仓卡、策略四问、指标宫格及分页账本。

### 1. 共享策略设置与可搜索标的选择器

风控参数与开仓公式参数合并在同一张「共享策略设置」卡片（`#trForm`），右上角提供「恢复默认公式」（`#trFormulaReset`）。修改任意参数会自动保存到本地偏好并清除旧回测结果，同时驱动下方实时预览立即重算。

- **可搜索交易标的选择器（`TrendAssetPicker`）**：
  - 打开弹窗时自动从 Binance 拉取全量 U 本位永续合约与 TRADING 状态的 USDT 现货目录；目录加载失败时保留已载入标的并提供「重试」按钮。
  - 支持按交易对代码、基础币种、中文别名（如 `BTC / 比特币`、`ETH / 以太坊`、`PEPE / 佩佩`、`DOGE / 狗狗币` 等）以及市场筛选按钮（**全部 / 现货 / 永续**）组合检索，支持 `↑ / ↓`、`Enter`、`Escape` 全键盘操作。
  - **现货与衍生品映射**：现货仅允许「只做多 / 空仓」，做空需选择 U 本位永续。选择现货标的时，实时六维预览会自动通过 `TrendBridge.derivativeFor` 匹配对应永续合约的衍生品指标，优先同报价（USDT / USDC）并自动识别 `1000` / `1000000` 倍数前缀（例如现货 `PEPEUSDT` 自动匹配 `1000PEPEUSDT`）。
- **风控与回测参数**：
  - **决策周期**：`1h`、`4h`、`1d`（默认）、`1w`（K 线按 UTC 边界，界面时间按 UTC+8 展示）。
  - **回测 K 线数**：`100–5000` 根（默认 `1500`），系统额外预取预热历史用于初始化均线、ATR 与波动率分位。
  - **资金、风控与成本**：初始资金（默认 `10000 USDT`）、单笔风险（默认 `0.5%`）、成交成本（默认预设永续手续费 `0.05%` / 现货 `0.10%`、单边滑点 `0.02%`，可切换自定义）、ATR 止损倍数（默认 `3`）、最低净获利概率 `pNet`（界面 `0–100%`，默认 `60%`，对应引擎 `minProbability = 0.6`）。
- **开仓公式参数**（仅允许白名单指标与有界数值，不执行任意用户脚本）：
  - **均线类型（`#trMaType`）**：`EMA`（默认）或 `SMA`，快慢线共用同一算法；快线默认 `20`、慢线默认 `50`（均为 `2–200` 的整数且快线严格小于慢线）。所选快线同时决定连续收盘穿越趋势退出条件。
  - **触发条件（`#trTriggerType`）**：前 `N` 根高低价通道突破（默认，不含当前 K 线）或 `ROC(N)` 动量方向（`close / close_{t-N} - 1`），触发周期 `N` 默认 `20`（`2–200` 的整数），同时作为价格动量收阳占比与主动订单流 CVD 的局部回看窗口。
  - **最低一致度设底（`#trMinAgreement`）**：界面输入 `0–100%`，默认 **`20%`**（`TrendSystem` 对应 `minAgreement = 0.2`；底层 `TrendEngine.defaults.minAgreement` 默认 `0` 以兼容旧账户迁移与底层调用）。

### 2. 趋势交易回测与实时模拟盘

- **趋势交易回测**：点击「运行趋势回测」拉取已收盘 K 线、历史资金费与当前市场背景，按 `technical`（量价技术）模式运行回测，输出当前持仓与保护线、策略四问（能否开仓 / 是否继续持有 / 何时退出 / 是否具备反手条件）、开单可行性、历史条件胜率（成本前 `pGross` / 成本后 `pNet` 与 95% Wilson 区间）、净值曲线以及分页的开平仓记录与已完成往返交易（每页 30 条），并支持将均线、保护线与成交标记叠加到主行情图。
- **实时模拟盘**：
  - 使用独立浏览器本地账本（`candledesk-v1:paper-trading`），不导入回测成交；须在支持 Web Locks API（多标签账户锁）的浏览器中运行。
  - 启动时锁定当前单标的与全部共享策略参数（可在账户表现区展开「本账户固定策略参数」查看），随后修改上方表单不会改写已运行账户；更改策略须先空仓再「重置账户」。
  - 启动或恢复后从空仓等待下一次新收盘确认信号，不补历史成交。页面开启时约每 5 秒检查最新买卖盘口与保护线：回测在下一根开盘价加滑点成交，模拟盘按信号后新鲜买一 / 卖一加额外滑点成交（报价有效期 `20s`，开仓执行窗口 `120s`）。暂停仅禁止新增开仓，已有仓位仍按有效报价执行保护止损与收盘趋势退出；页面关闭、断网或休眠期间不伪造成交。
- **旧版存量账户无损迁移**：策略版本升级为 `trend-pit-4`（统一单标的 `technical` 模式）。检测到本地存量旧账户（旧 `strategyVersion`、缺少 `minAgreement` 或 `requireStrategySnapshot`、旧 `combined` 证据模式或旧多标的 scope）时，系统自动无损迁移并完整保留余额、现有持仓、成交记录、往返账本与资金费去重状态，同时置 `needsResume = true` 暂停新增开仓（已有仓位保护继续），待用户点击「继续运行」后从下一根新收盘恢复开仓判断；旧多标的已平仓交易若在 24 小时内仍有延迟公开资金费，系统仍按 `assetRegistry` 自动补记。

## 开仓公式与六维因子实时可视化

打开趋势弹窗后无需先点回测，`TrendLive`（挂载于 `#trFormulaViz`）会在约 1 秒内并发请求免鉴权公开接口完成首屏渲染：

- **三层视觉结构**：
  1. **上层四宫格**：`EMA/SMA 均线差`、`N 根价格通道位置条 / ROC(N) 动量条`、`一致度设底对比`、`实时 ATR 止损距`。
  2. **中层三色分段条**：展示当前共振状态（`偏多 / 偏空 / 看平 / 多空冲突 / 观测不足`）、已观测维数、`看涨 / 看平 / 看跌` 比例条以及 `净票 ÷ 分母 × 波动系数` 计算明细。
  3. **下层六维因子卡**：首屏全亮展示 6 个正交维度的实时读数、得分标签（`+1 多` / `0 中性` / `−1 空` / `缺数据`）、相对上次刷新的变化箭头（`↑` / `↓` / `→ 持平`）与数据明细。
- **轮询、退避与生命周期控制**：
  - 数据源涵盖 Binance 免鉴权接口（`klines`、20 档 `depth`、`openInterest`、`openInterestHist`、`globalLongShortAccountRatio`、`fundingRate`、`premiumIndex`、10 大主流币 `ticker/24hr`）及 Alternative.me 恐慌贪婪指数（`api.alternative.me/fng/`）。
  - 首屏完成后每 **5 秒**串行轮询一次，单次请求与单轮采样均设 **4 秒超时**；切换标的、周期或公式参数立即中止在途请求并重新采样。
  - 遇到 `429 / 418` 限流时按 `5s × 2^k`（最长 300 秒，同时遵循响应 `Retry-After`）全局指数退避，界面提示「数据延迟」；弹窗关闭或页面隐藏（`document.hidden`）时立即中止请求并停止轮询。
- **盘中预览与收盘决策的 `asOf` 时效隔离**：
  - 实时预览与收盘决策统一由 `TrendEngine`（`livePreview` / `evaluate` / `preview`）计算，UI 不自写打分逻辑。
  - `TrendEngine.metricsAt` 严格校验 `sample.asOf <= at` 及逐项字段保鲜期（`obi` 15s、`premiumRate` 30s、跨市场篮子指标 120s、`oiChange / lsRatio` 1 根周期、`settledRate` 24h 且严格早于 `at`、`fgi` 48h）。
  - 盘中实时预览在缺少已结算费率时允许回退使用 `premiumRate` 预估费率；收盘正式决策仅读取 `TrendBridge.metricsForClose` 保留的收盘前观测样本（`asOf <= decisionAt`）及严格早于收盘的已结算费率，不会用盘中或未来数据改写已收盘信号。

## 六维去重信号一致度与动态分母口径

> **重要声明：信号一致度（Agreement）衡量多维指标的方向共振强度，不等于上涨概率或交易获利概率。**
>
> 一致度不能替代历史条件净胜率 `pNet` 或每笔净期望 `E`。所有新增与反向开仓仍必须同时满足 **一致度设底与无冲突门**、**`pNet > minProbability`** 与 **`E > 0`**。

### 1. 六维正交因子定义（令 $N = \text{breakout}$，默认 20 根）

为避免共线指标重复计票，每个底层经济维度仅保留一个代表因子，输出 $s_k \in \{-1, 0, +1\}$ 与状态（`known` / `partial` / `missing`）：

| 序号 | 键名与维度 | 数据来源与就绪条件 | `+1`（看涨） | `-1`（看跌） | `0`（中性） / `missing` |
| --- | --- | --- | --- | --- | --- |
| $s_1$ | `trend` 价格动量与趋势 | K 线与所选快/慢均线；需 $i \ge N-1$ 且快慢均线有效；$\text{upRatio} = \frac{1}{N}\sum_{j=i-N+1}^{i}\mathbb{I}(\text{close}_j > \text{open}_j)$ | $\text{close}_i > \text{fast}_i \land \text{close}_i > \text{slow}_i \land \text{upRatio} > 0.6$ | $\text{close}_i < \text{fast}_i \land \text{close}_i < \text{slow}_i \land \text{upRatio} < 0.4$ | 其余记 `0`；窗口或均线不足记 `missing` |
| $s_2$ | `cvd` 主动订单流 CVD | K 线第 10 列真实主动买量 `takerBuyVolume`（$0 \le \text{takerBuyVolume} \le \text{volume}$）；需 $i \ge N-1$ 且近 $N$ 根全部有效 | $\text{slopeNum} > 0 \land c_N > \text{priorMax}$ | $\text{slopeNum} < 0 \land c_N < \text{priorMin}$ | 其余记 `0`；缺失或畸形记 `missing`（不以 OHLCV 代理） |
| $s_3$ | `obi` 盘口深度 OBI | 前 20 档买卖盘口量 $\frac{\text{BidVol}-\text{AskVol}}{\text{BidVol}+\text{AskVol}} \in [-1, 1]$ | $\text{obi} > 0.3$ | $\text{obi} < -0.3$ | $[-0.3, 0.3]$ 记 `0`；无有效盘口记 `missing` |
| $s_4$ | `leverage` 杠杆与仓位结构 | 严格早于决策时点 24h 内的已结算资金费率 `rate`（盘中预览无结算费率时可回退预估费率 `premiumRate`）+ 本周期实时 `oiChange`（相对周期起始 `openInterestHist`）；现货按映射永续读取 | **完整**：非看跌下，$(\text{oiChange} > 0 \land 0.00001 \le \text{rate} < 0.0005)$ 或 $(\text{oiChange} < 0 \land \text{rate} \le -0.0005)$；<br>**仅费率（回测 `partial`）**：$\text{rate} \le -0.0005$ | **完整（优先判定）**：$(\text{oiChange} > 0 \land \text{rate} \ge 0.0005)$（多头极端拥挤逆向）或 $(\text{oiChange} < 0 \land i > 0 \land \text{close}_i < \text{close}_{i-1})$；<br>**仅费率（回测 `partial`）**：$\text{rate} \ge 0.0005$ | 其余记 `0`；无对应永续合约、费率缺失或实时缺本周期 OI 记 `missing` |
| $s_5$ | `fgi` 情绪极端逆向 | Alternative.me `FGI`（0–100）+ Binance 5m 全市场多空账户人数比 `lsRatio`（实时模式需两项齐全；回测离线快照仅含 `fgi` 时单按 `fgi` 判定） | $\text{sign}(\text{fear} + \text{crowd}) = +1$（`fgi ≤ 25` 记 `+1`，`lsRatio ≤ 2/3` 记 `+1`） | $\text{sign}(\text{fear} + \text{crowd}) = -1$（`fgi ≥ 75` 记 `-1`，`lsRatio ≥ 1.5` 记 `-1`） | 合成和为 `0` 记 `0`；缺必要输入记 `missing` |
| $s_6$ | `macro` 跨市场资金流 | 实时模式：10 主流 USDT 现货篮子（BTC/ETH/BNB/SOL/XRP/ADA/DOGE/AVAX/LINK/LTC）的 24h 成交额加权涨跌广度 `breadth` 与同一 24h 成交量按现价/开盘价折算的 BTC 份额变化 `btcDominanceChange`（百分点）；离线快照兼容 `stablecoinNetFlow` | $\text{flow} > 0 \land \text{btcDominanceChange} \le 0$ | $\text{flow} < 0 \land \text{btcDominanceChange} > 0.5$ | 其余记 `0`；任一项缺失记 `missing` |

补充说明：
- **$s_2$ 局部无漂移 CVD**：令 $c_0 = 0$，对 $m = 1 \dots N$ 取 $b = \text{bars}[i-N+m]$，计算 $c_m = c_{m-1} + (2\cdot \text{takerBuyVolume}_b - \text{volume}_b)$；居中 OLS 斜率分子 $\text{slopeNum} = \sum_{m=1}^{N}(m - \frac{N+1}{2}) c_m$，前序极值 $\text{priorMax} = \max(c_0, \dots, c_{N-1})$、$\text{priorMin} = \min(c_0, \dots, c_{N-1})$，避免长历史累积浮点漂移。
- **$s_4$ 费率边界**：极端阈值 `0.0005`（`0.05%/8h`），温和正费率下限 `0.00001`（`0.001%/8h`）。已结算费率严格要求 `time < decisionAt` 且 `availableAt <= decisionAt`，避免结算整点后异步延迟公开的费率事后改写同根收盘判断。

### 2. 动态分母、尾部波动收缩与无共识冲突禁开

1. **动态分母与最低观测门槛**：
   - 统计当根非 `missing` 的有效可观测维度数 `knownDimensions`（实时在线为 6 维；历史回测对缺少远期盘口/衍生品快照的 K 线按实际可观测维度计算，通常为 2–3 维）。
   - 若 **`knownDimensions < 2`**：一致度状态为 `unknown`（`raw / bull / bear / flat` 均为 `null`），**禁止开仓**，防止单维度伪共振。
   - 若 **`knownDimensions >= 2`**：分母取 **`denominator = Math.max(knownDimensions, 3)`**（保底分母 3），原始一致度：
     $$\text{Raw} = \frac{\text{sumScore}}{\max(\text{knownDimensions},\, 3)} = \frac{\text{bullCount} - \text{bearCount}}{\text{denominator}} \in [-1, +1]$$
2. **10 期波动率 60 期 P90 `×0.7` 尾部收缩**：
   - 计算近 10 期收盘对数收益率总体标准差 $\text{rv}_t$；当具备 60 个因果观测（$i \ge 69$）时取升序第 54 小值（索引 53）作为 `P90`。
   - 严格满足 $\text{p90} > 0 \land \text{rv}_i > \text{p90}$ 时施加收缩系数 `factor = 0.7`，否则 `1.0`；调节后一致度 $\text{Adjusted} = \text{Raw} \times \text{factor}$。
3. **无共识冲突禁开**：
   - 当 `knownDimensions >= 2`、`|Raw| < 0.3` 且 `Math.min(bullCount, bearCount) >= Math.ceil(knownDimensions / 3)` 时（例如全 6 维下的 2 正 2 负、3 正 2 负、3 正 3 负；或 2–3 维下的 1 正 1 负），判定 **`conflict = true`**，强制归平（`看涨 = 0%、看跌 = 0%、看平 = 100%`），**无论设底为多少（含 `0%`）均禁止新增或反向开仓**。
4. **三态分解与设底门（`TrendEngine.passesAgreement`）**：
   - 非冲突时：`看涨 = max(0, Adjusted)`、`看跌 = max(0, −Adjusted)`、`看平 = 1 − |Adjusted|`，三者和恒为 `100%`（`看平` 统一吸收中性票、反向净抵消与高波收缩差额）。
   - 开仓判定要求 `knownDimensions >= 2`、`conflict === false`，且当 `minAgreement > 0` 时做多满足 `bull + 1e-12 >= minAgreement`、做空满足 `bear + 1e-12 >= minAgreement`。
   - 保护性止损、连续收盘穿越快线趋势退出与手动平仓独立于新开仓门槛，**绝不被一致度设底或冲突门阻断**；反手须先平仓，再独立检验反向开仓条件。

## 概率、期望与收益账本口径

### 1. 硬门与影子账本

新增或反向开仓须同时通过方向权限、均线趋势、通道/ROC 触发、一致度设底与无冲突门、成本覆盖完整、账户权益有效、**`pNet > minProbability`**（严格大于）及 **`E > 0`**（严格大于）。

- **`pNet` 与 `pGross`**：统计信号时点之前已结束的同组匹配影子交易中，成本后净收益严格大于零的比例为 `pNet`，成本前毛收益严格大于零的比例为 `pGross`；默认至少 `12` 笔成熟样本才输出概率并附 95% Wilson 置信区间。
- **技术分组特征**：按同标的、周期、方向及量价特征（量比 `≥ 1.2`、均线差 / ATR `≥ 1`、ATR / 收盘价 `≥ 2%`）匹配，不回退其他分组。
- **每笔净期望 `E`**（按入场名义金额归一，成本仅扣一次，资金费保留正负号）：
  $$E = p_{\text{Gross}} \times \text{平均毛盈利} - (1 - p_{\text{Gross}}) \times \text{平均毛亏损} - \text{平均往返成本}$$
- **影子账本同源**：影子账本仅绕过 `pNet` 与 `E` 门，同样遵守均线、触发、一致度设底与无冲突门以及成本覆盖门；仅使用决策时点之前已成熟的样本。

### 2. 资金费公开时点与成本覆盖隔离

- **结算时点 `time` 与公开时点 `availableAt` 分离**：资金费按持仓跨越的结算时点 `time` 锁定归属原仓位敞口，但账户余额/净值入账、已平仓交易修订、影子样本净收益重算及历史成本覆盖判定均严格以公开时点 `Math.max(time, availableAt) <= 当前收盘时点` 为准，绝不提前入账或回溯改写前序已收盘净值；延迟公开的资金费在公开后归属并修订原仓位/原交易，绝不挂账到后续新仓位。
- **三层成本状态分离**：引擎分离接口抓取完整性（`fundingFetched`）、逐根可见成本覆盖（`costsCoveredAt`）与报告末端状态（`report.costComplete`）。抓取失败时整体阻断新增开仓；抓取完整时每根 K 线独立核验截至该根收盘的可见资金费非空且满足首尾及内部 $\le 24\text{h}$ 连续覆盖——首笔可见资金费之前不放行开仓或影子样本，末端缺口仅阻断缺口及之后收盘，不抹除前序已覆盖历史。
- 期末未平仓按最后收盘价估值，不虚构平仓；系统不模拟保证金强平，名义仓位上限为权益 1 倍，USDT / USDC 按等值模拟。

## 开发架构与自动化验证

核心原生浏览器模块（无构建打包依赖）：

| 文件 | 职责 |
| --- | --- |
| `trend-engine.js` | 纯函数策略与一致度引擎（`strategyVersion: 'trend-pit-4'`）：`prepare`、`run`、`evaluate`、`preview`、`livePreview`、`passesAgreement`、`optionsFor`、`formulaOptionsFor`、`configHashFor`、`warmupBars`、`parseEvidenceSnapshots`（底层保留 `combined` / PIT 快照兼容接口供单测与扩展使用） |
| `trend-bridge.js` | 行情、目录与因子桥接：现货/永续目录加载（`loadAssets`）、现货→永续映射（`derivativeFor`）、实时六维采样与限流退避（`liveFactors` / `metricsForClose`）、历史 K 线与资金费分页抓取（`history` / `fundingHistory` / `live`）及主图叠加绘制 |
| `trend-asset-picker.js` | 可搜索交易标的选择器（代码/中文别名/现货永续筛选、键盘导航、目录错误重试） |
| `trend-live.js` | 开仓公式四宫格、三色一致度分段条与六维因子卡实时渲染、5 秒串行轮询与弹窗/可见性生命周期控制 |
| `trend-system.js` | 趋势交易弹窗宿主、共享策略设置表单、双 Tab 切换、回测执行与报告渲染 |
| `trend-session.js` | 模拟盘研究会话管理（`ensure` / `decide`），校验最新收盘 OHLCV 与 `takerBuyVolume` 一致性（`historyFresh`）并绑定收盘前采样 |
| `paper-engine.js` / `paper-trading.js` | 独立模拟账本引擎与 UI 控制器，含多标签 Web Lock 排他锁、`requireStrategySnapshot` 策略签名核验及旧版存量账户无损迁移 |

### 自动化测试

在仓库根目录执行全量测试套件：

```sh
node --test tests/*.test.cjs
```

测试位于 `tests/`，覆盖核心引擎与因果账本、开仓公式参数与面板、六维信号一致度与动态分母（`trend-agreement.test.cjs`）、延迟资金费与逐根可见成本覆盖（`trend-unpublished-coverage.test.cjs`）、实时六维采样桥接与首屏/退避行为（`trend-live-bridge.test.cjs`）、模拟盘账本与旧账户无损迁移（`paper-engine.test.cjs`）以及离线 Chrome UI 交互回归（`trend-browser-smoke.test.cjs`、`trend-formula-browser.test.cjs`、`trend-live-browser.test.cjs`）。离线测试使用本地合成数据与内存夹具，用于验证因果性与逻辑正确性，不代表真实行情或未来收益保证。
