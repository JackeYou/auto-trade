# 趋势交易：使用与开发说明

本功能仅用于研究和虚拟模拟，不连接真实交易账户、不发送真实订单；不是投资建议，也不保证收益。回测与模拟结果受数据、成本假设、执行时机及样本选择影响，不能视为未来表现。

## 开始使用

趋势交易有两个一级面板：**趋势交易回测**与**实时模拟盘**，上方策略设置共享；全市场永续扫描位于模拟工具折叠区，需要主动启用，并非第三个模块。

1. 在共享设置选择交易标的、决策周期、方向、回测 K 线数、初始资金、风险、成本、ATR 止损倍数。现货只支持做多与空仓；做空选择 U 本位永续。界面使用 K 线数选择范围而非自定义起止日期；运行后报告展示实际区间（UTC+8 显示，K 线按 UTC 边界）。
2. 设置最低净获利概率，界面 `#trMinProbability` 为 0–100 的百分数，默认 60；开发选项 `minProbability` 为 0–1，60% 对应 `0.6`。默认 `evidenceMode: 'combined'` 是综合时点证据；显式选择 `technical` 是量价技术诊断，不能称为综合概率。
3. 综合模式下，展开“导入时点基本面与事件快照”，选择本地 JSON 文件。快照须覆盖选中标的及历史决策时点；没有足够有效的联合证据和成熟样本时不显示概率，也不会回退为技术概率。快照还可通过可选 `metrics` 字段提供盘口 OBI、未平仓量变化 `oiChange`、恐惧与贪婪指数 `fgi` 及跨市场流动性等六维一致度所需指标（导入格式见下文）；数据须自行准备，系统不提供经过独立核验的历史档案。
4. 在“趋势交易回测”点击运行，查看实际区间、方向、参数、四问、六维信号一致度读数、成本警告、成交记录及收益。零成交是可能的有效结果；查看缺证据、样本不足、无信号、多空冲突或一致度／概率门槛未通过等原因。请求行情或历史成本失败时，报告可能不可用或成本不完整，不能将其当成通过。
5. 切换“实时模拟盘”，选择单标的或主动启用全市场候选，启动后从独立空仓账户等待下一次新收盘；不导入回测成交。启动时固定共享策略参数（含 `#trMinAgreement` 一致度设底），修改表单不改变现有账户；更改参数须先空仓再重置。暂停禁止新增，已有仓位仍需有效报价才能保护或退出。页面关闭、断网或休眠期间不会持续成交，恢复后不补造订单。

### 开仓公式编辑与判读（`#trFormulaPanel`）

共享设置格下方、时点快照导入区上方是常驻的“开仓公式与指标设置”（`#trFormulaPanel`），位于趋势弹窗红框展示区，不是第三个一级模块。这里仅允许选择预设白名单指标与有界数值参数，不执行任意用户脚本。

- **均线与触发参数**：均线类型（`#trMaType`）为 EMA 或 SMA，快慢线共用同一种算法，默认 EMA 快线 20（`#trFast`）、慢线 50（`#trSlow`）；触发条件（`#trTriggerType`）可选此前 `N` 根高低价通道突破（默认 `N=20`，排除当前 K 线）或 `ROC(N)`（`#trBreakout`）。快线、慢线和触发周期均须为 `2–200` 的整数，且快线必须严格小于慢线；周期单位为所选 K 线的根数。所选快线同时影响趋势退出和样本分组，触发周期 `N` 也同时作为六维一致度中价格动量上涨占比与主动订单流 CVD 的局部回看窗口。
- **最低一致度设底（`#trMinAgreement`）**：界面输入 `0–100` 的百分数，默认 **`20`%**（`TrendSystem` 对应 `minAgreement = 0.2`；底层 `TrendEngine.defaults.minAgreement` 默认 `0`，以兼容未显式传参的既有引擎调用与旧账户迁移）。默认 20% 设底要求至少 2 个正交维度净同向共振（$2/6 \approx 33.3\% \ge 20\%$，高波收缩后 $23.3\% \ge 20\%$），从而拦截仅有单维度成立的孤立信号（$1/6 \approx 16.7\% < 20\%$）。
- **常驻六维一致度摘要（`#trAgreementSummary`）**：位于参数编辑区下方、做多／做空公式卡片上方，始终展开（不折叠），包含：
  - 公式与边界声明（`#trAgreementFormulaText`）：明示六维固定分母 6、尾部波动收缩、看涨／看跌／看平三态分段映射（冲突时 `看涨 = 0%、看跌 = 0%、看平 = 100%`；非冲突时 `看涨 = max(0, Adjusted)、看跌 = max(0, −Adjusted)、看平 = 1 − |Adjusted|`，并说明正负反向票抵消与高波收缩差额归入看平一致度）及“信号一致度 ≠ 涨跌／获利概率”；
  - 四张常驻读数卡：看涨一致度（`#trAgreementBull`）、看跌一致度（`#trAgreementBear`）、看平一致度（`#trAgreementFlat`）以及共振与尾部波动状态（`#trAgreementRegime`，区分 `偏多共振`、`偏空共振`、`看平观望`、`无共识冲突 · 禁开仓` 及当前 10 期波动率相对 60 期 P90 的缩放系数 `×1.0` / `×0.7`）；
  - 六维评分明细徽章（`#trAgreementDimensions`）：逐维展示 `+1`、`0`、`-1` 或 `未观测`（杠杆维度缺 OI 变化而仅有资金费率时标注 `仅部分证据`）。
- **做多／做空公式分栏（`#trFormulaLong` / `#trFormulaShort`）**：
  - 做多要求快线 > 慢线，且收盘价 > 前 `N` 根最高价（或 `ROC(N) > 0`），**且看涨一致度 ≥ 设底%**；做空要求快线 < 慢线，且收盘价 < 前 `N` 根最低价（或 `ROC(N) < 0`），**且看跌一致度 ≥ 设底%**。`ROC = 当前收盘价 / N 根前收盘价 − 1`，相等或 ROC 为零不通过。
  - 双侧检查清单新增「一致度设底门」（对应内核 `gates.long.agreement` / `gates.short.agreement`），与方向权限、均线趋势、通道／ROC 触发、综合时点证据、方向基本面、显式事件暂停门、历史成本完整、成熟同组样本、`pNet > 阈值`、`E > 0`、持仓／反手允许及账户权益允许同源展示。
- **未运行状态与冻结隔离**：首次进入、数据不足或修改任意公式参数后，系统清除旧报告与公式数值，一致度读数与「一致度设底门」均显示 `未知 / 待计算`，绝不把未计算项显示为通过；参数无效时禁止运行，恢复默认（`#trFormulaReset`）只重置当前编辑方案。下方 `#trFormulaPaperFrozen` 单独展示已启动或暂停模拟账户的冻结参数（含冻结的 `minAgreement` 设底、`pNet` 阈值与证据模式），修改上方编辑草案不会改写既有账户。

回测依据已收盘信号在下一根开盘模拟成交，跳空止损考虑不利开盘价格；模拟盘采用信号后的同标的新鲜买一／卖一加残余滑点。两者共享判断，但执行价格与结果可能不同。模拟报价最多允许 20 秒、信号窗口 120 秒；行情不可用时不伪造成交。页面开启时约每 5 秒检查报价和保护，不是实时执行保证。浏览器不支持多标签账户锁时无法安全启动模拟盘。

## 六维去重信号一致度与设底门

> **重要声明：信号一致度（Agreement）不等于上涨概率或交易获利概率。**
>
> 六维信号一致度仅衡量六个正交维度在当前已收盘时点的方向共振强度，**不是**经过样本外校准的上涨／下跌概率，也**不能**替代历史条件胜率 `pNet` 或每笔净期望 `E`。即使看涨一致度达到 100%，也不代表该笔交易必然盈利或胜率为 100%；所有新增及反向开仓仍必须独立满足 `pNet > minProbability` 与 `E > 0` 硬门。

### 1. 去重正交原则与固定分母 6

为避免共线指标重复计票（例如把 RSI、MACD、布林带、量比与均线动量叠加投票导致虚假共识），同一底层经济含义仅保留一个代表维度。系统在已收盘索引 `i`、决策时点 `decisionAt = bars[i].time + barSeconds` 处严格因果评估六个维度，每维输出评分 $s_k \in \{-1, 0, +1\}$ 与观测状态（`known`、`partial` 或 `missing`）：

- **固定分母 6，缺失不重归一**：缺失维度（`status: 'missing'`，包括窗口预热不足或缺少历史 PIT 指标）在求和中记 `0`，并在界面显式标注 `未观测`（不等同于已知中性 `0`）。计算原始一致度时**分母恒为 `6`，绝不按已观测维度数缩小分母重新归一化**，防止仅 1–2 个维度有数据时出现伪 100% 一致度。
- **PIT 指标因果读取规则**：`obi`、`oiChange`、`fgi`、`stablecoinNetFlow`、`btcDominanceChange` 来自同标的且满足 `availableAt <= decisionAt`、未过期的最新 PIT 快照；无论当前处于 `combined` 还是 `technical` 模式，只要存在有效因果快照即参与一致度评估。最新快照已失效时不回退旧快照，也绝不使用未归档的实时盘口或未来数据倒填历史。

### 2. 六维逐项定义（令 $N = \text{breakout}$，默认 20 根）

| 序号 | 键名与维度名称 | 数据来源与就绪条件 | `+1`（看涨） | `-1`（看跌） | `0`（中性） / `missing` |
| --- | --- | --- | --- | --- | --- |
| $s_1$ | `trend` 价格动量与趋势 | 已收盘 K 线与所选快／慢均线（默认 EMA 20/50，可配置如 EMA 20/60 等变体）；需快慢均线有效且 $i \ge N$ | $\text{close}_i > \text{fast}_i \land \text{close}_i > \text{slow}_i \land \text{upRatio} > 0.6$ | $\text{close}_i < \text{fast}_i \land \text{close}_i < \text{slow}_i \land \text{upRatio} < 0.4$ | 其余记 `0`；未就绪记 `missing` |
| $s_2$ | `cvd` 主动订单流 CVD | K 线第 10 列真实主动买量 `takerBuyVolume`（须为有限数字或非空白数字字符串且 $0 \le \text{takerBuyVolume} \le \text{volume}$）；需 $i \ge N$ 且近 $N$ 根全部有效 | $\text{slopeNum} > 0 \land c_N > \text{priorMax}$ | $\text{slopeNum} < 0 \land c_N < \text{priorMin}$ | 其余记 `0`；窗口缺有效主动买量、格式畸形或溢出记 `missing`（不以 OHLCV 代理，亦不将空白／布尔／数组强转为 `0`） |
| $s_3$ | `obi` 盘口挂单不平衡 OBI | 有效因果 PIT 快照 `metrics.obi`（$\frac{\text{BidVol}-\text{AskVol}}{\text{BidVol}+\text{AskVol}} \in [-1, 1]$）；不读实时未归档 `bookTicker` | $\text{obi} > 0.3$ | $\text{obi} < -0.3$ | $[-0.3, 0.3]$ 记 `0`；缺失或 `null` 记 `missing` |
| $s_4$ | `leverage` 杠杆与仓位结构 | 严格早于收盘决策时点的最新前置已结算资金费率 `rate`（满足 $t < \text{decisionAt}$ 且 $\text{decisionAt} - t \le 86400\text{s}$；若附带 `availableAt` 须同时满足 $\text{availableAt} \ge t$ 且 $\text{availableAt} \le \text{decisionAt}$），结合 PIT `metrics.oiChange`（$> -1$） | **完整（`known`）**：非看跌条件下，$(\text{oiChange} > 0 \land 0.00001 \le \text{rate} < 0.0005)$ 或 $(\text{oiChange} < 0 \land \text{rate} \le -0.0005)$；<br>**仅费率（`partial`）**：$\text{rate} \le -0.0005$ | **完整（`known`，优先判定）**：$(\text{oiChange} > 0 \land \text{rate} \ge 0.0005)$（**多头极端拥挤逆向看跌**）或 $(\text{oiChange} < 0 \land i > 0 \land \text{close}_i < \text{close}_{i-1})$；<br>**仅费率（`partial`）**：$\text{rate} \ge 0.0005$ | 其余记 `0`；近 24 小时无满足前置因果条件的已结算费率（如现货或数据缺失）记 `missing` |
| $s_5$ | `fgi` 情绪极端逆向 FGI | 有效因果 PIT 快照 `metrics.fgi`（$0\text{–}100$） | $\text{fgi} \le 25$（极端恐惧，逆向看涨） | $\text{fgi} \ge 75$（极端贪婪，逆向看跌） | $(25, 75)$ 记 `0`；缺失或 `null` 记 `missing` |
| $s_6$ | `macro` 跨市场流动性 | 有效因果 PIT 快照 `metrics.stablecoinNetFlow` 与 `metrics.btcDominanceChange`（百分点），须两者同时有效 | $\text{stablecoinNetFlow} > 0 \land \text{btcDominanceChange} \le 0$ | $\text{stablecoinNetFlow} < 0 \land \text{btcDominanceChange} > 0.5$ | 其余记 `0`；任一项缺失或 `null` 记 `missing` |

补充细节：

- **$s_1$ 上涨占比**：$\text{upRatio} = \frac{1}{N}\sum_{j=i-N+1}^{i} \mathbb{I}(\text{close}_j > \text{close}_{j-1})$。
- **$s_2$ 局部无漂移 CVD**：令 $c_0 = 0$，对 $m = 1 \dots N$ 取 $b = \text{bars}[i-N+m]$，计算 $c_m = c_{m-1} + (2 \cdot \text{takerBuyVolume}_b - \text{volume}_b)$；居中 OLS 斜率分子为 $\text{slopeNum} = \sum_{m=1}^{N}\left(m - \frac{N+1}{2}\right) c_m$，前序极值为 $\text{priorMax} = \max(c_0, \dots, c_{N-1})$ 与 $\text{priorMin} = \min(c_0, \dots, c_{N-1})$。常数基线在居中斜率与极值差中严格抵消，避免长历史累积浮点漂移。
- **$s_4$ 资金费率常量与前置因果边界**：`EXTREME = 0.0005`（即 `0.05%/8h`），`MILD = 0.00001`（即 `0.001%/8h`）。多头极端拥挤（`oiChange > 0` 且 `rate >= 0.0005`）按非线性逆向逻辑判为 `-1`，而不是顺势加分；若缺少 `oiChange` 仅有有效前置结算费率，则状态为 `partial`（仅判断 `±0.0005` 极端拥挤逆向）。**为何排除 `time === decisionAt`**：交易所资金费率接口在结算整点后可能异步延迟公开，结算时间戳 `time` 记为整点并不等同于该时刻立即可见；若将 `time === decisionAt` 纳入同根决策，迟发费率会在事后改写同一收盘的 `agreement` 与开仓门结果，也会引发冷／热扫描缓存分歧。因此杠杆维度投票严格要求 `time < decisionAt`（且 `decisionAt - time <= 86400`；若记录显式带有 `availableAt`，则须同时满足 `availableAt >= time` 且 `availableAt <= decisionAt`），与账户资金费记账口径严格分离。

### 3. 原始一致度、60 期 P90 尾部波动收缩与无共识冲突禁开

1. **原始一致度（固定分母 6）**：
   $$\text{Raw} = \frac{1}{6}\sum_{k=1}^{6} s_k = \frac{\text{bullCount} - \text{bearCount}}{6} \in [-1, +1]$$
   其中 `bullCount` 为 $s_k = +1$ 的维数，`bearCount` 为 $s_k = -1$ 的维数，`flatCount = 6 - bullCount - bearCount`。
2. **10 期收益波动率的 60 期 P90 `×0.7` 尾部收缩**：
   - 对 $t \ge 1$ 计算收盘对数收益率 $r_t = \ln(\text{close}_t / \text{close}_{t-1})$；
   - 对 $t \ge 10$ 计算近 10 期收益 $r_{t-9 \dots t}$ 的总体标准差：$\text{rv}_t = \sqrt{\frac{1}{10}\sum_{j=t-9}^{t}(r_j - \bar{r})^2}$；
   - 对 $i \ge 69$（拥有 60 个因果观测 $\text{rv}_{i-59 \dots i}$），将这 60 个观测升序排序，取索引 `53`（第 54 小值，$\lceil 0.9 \times 60 \rceil - 1 = 53$）作为 `P90`；
   - 当 $\text{p90} > 0 \land \text{rv}_i > \text{p90}$（严格大于）时，判定为尾部高波状态并施加收缩系数 `factor = 0.7`；否则（含 $i < 69$ 预热未满、$\text{p90} = 0$ 或 $\text{rv}_i \le \text{p90}$）不收缩，`factor = 1.0`。
   - 调节后一致度：$\text{Adjusted} = \text{Raw} \times \text{factor}$。
3. **无共识／多空冲突禁开**：
   - 当同时满足 **`bullCount >= 2`、`bearCount >= 2` 且 `|Raw| < 0.3`**（即“2 正 2 负及以上且净值偏小”，如 2 正 2 负、3 正 2 负、2 正 3 负、3 正 3 负）时，判定为 **`conflict = true`（无共识冲突）**。
   - 触发冲突后强制归为看平观望（`state = 'conflict'`、`direction = 0`），**无论 `#trMinAgreement` 设底为多少（哪怕设为 `0%`），均禁止新增或反向开仓**。

### 4. 看涨／看跌／看平三态一致度分解（总和恒为 100%）

三态一致度 `bull`、`bear`、`flat` 均落在 $[0, 1]$ 且恒满足 **`看涨 + 看跌 + 看平 = 100%`**，由 `Adjusted` 按如下分段公式映射（与红框 `#trAgreementFormulaText` 展示一致）：

- **无共识冲突（`conflict === true`）**：`看涨 = 0%`，`看跌 = 0%`，`看平 = 100%`（`state = 'conflict'`，`direction = 0`）。
- **非冲突（`conflict === false`）**：
  - `看涨（bull） = max(0, Adjusted)`
  - `看跌（bear） = max(0, −Adjusted)`
  - `看平（flat） = 1 − |Adjusted| = 1 − (bull + bear)`
  （其中 `Adjusted > 0` 时 `state = 'bull'`；`Adjusted < 0` 时 `state = 'bear'`；`Adjusted = 0` 时 `state = 'flat'`，看平为 `100%`。）

**看平一致度（`flat`）与净抵消说明**：`flat` 并非“中性票占比”，而是统一吸收四类份额——① 中性维度（`score = 0`）与未观测维度（`missing`）；② **正负反向投票相互抵消的净分歧部分**；③ **尾部高波 `×0.7` 收缩折减的差额**（即 `0.3 × |Raw|`）；④ **多空冲突强制归平**的份额。

例（仅用于说明算术，不代表策略收益）：
- 若 $s_1 = +1$、$s_2 = +1$，其余 4 维未观测（`missing`）：`Raw = 2/6 ≈ 33.3%`。正常波动（`×1.0`）时为 **看涨 33.3% / 看跌 0.0% / 看平 66.7%**；高波收缩（`×0.7`）时为 **看涨 23.3% / 看跌 0.0% / 看平 76.7%**（其中 10.0% 为高波收缩归平部分），两者均通过默认 `20%` 设底。
- 若 6 维全部观测且为 **4 正 2 负**（无冲突，因 `Raw = (4 − 2) / 6 = +33.3% ≥ 0.3`；正常波动 `×1.0`）：2 组正负投票净抵消后 `Adjusted = +33.3%`，因此为 **看涨 33.3% / 看跌 0.0% / 看平 66.7%**——即便中性与未观测维数为 0，正负抵消掉的 4 票仍归入看平一致度。
- 若仅 $s_1 = +1$ 孤立看涨、其余 5 维中性或未观测：`Raw = 1/6 ≈ 16.7%`，看涨 `16.7% < 20%`，被默认设底拦截。
- 若 $s_1 = +1, s_2 = +1, s_3 = -1, s_5 = -1$（2 正 2 负，`Raw = 0`，`|Raw| < 0.3`）：触发多空冲突，强制 **看涨 0% / 看跌 0% / 看平 100%**，即便设底 `0%` 也禁止开仓。

### 5. `#trMinAgreement` 设底门如何统一控制回测与实时模拟盘

- **判定口径（`TrendEngine.passesAgreement`）**：
  - 必须先满足 `conflict === false`；
  - 当 `minAgreement === 0` 时：只要无多空冲突即通过；
  - 当 `minAgreement > 0` 时：做多要求 `agreement.bull + 1e-12 >= minAgreement`，做空要求 `agreement.bear + 1e-12 >= minAgreement`（采用含浮点容差的 `≥` 设底，区别于 `pNet > minProbability` 与 `E > 0` 的严格 `>`）。
- **回测与影子账本同源**：`TrendEngine` 将 `agreement` 门纳入 `underlying` 基础入场资格，因此**正式回测与构建历史条件胜率的影子账本共同遵守同一套一致度设底与无冲突门**，确保 `pNet` 与 `E` 统计的是同样满足当前一致度规则的已成熟历史样本。
- **实时模拟盘与全市场扫描同源**：
  - `strategyVersion` 为 `trend-pit-3`，`minAgreement` 纳入 `formulaKeys`、`strategyKey`、`configHash`、`decision.formula` 与 `decisionSnapshot`（含 `decisionSnapshot.minAgreement` 与 `decisionSnapshot.agreement`）。
  - 模拟盘启动时冻结 `minAgreement` 等共享策略参数；`TrendSession.decide` 同步校验最新已收盘 K 线的 OHLCV 与 `takerBuyVolume` 一致性（`historyFresh`），不一致时不执行旧收盘开仓。未收盘行情预览（`TrendEngine.preview`）只基于未收盘 K 线与锁定的末根已收盘外部证据／资金费展示预览一致度，不污染已收盘状态，也不触发下单。
  - 当 `minAgreement > 0` 时，`PaperEngine` 强制启用 `requireStrategySnapshot = true`，新开仓前严格核验 `strategyVersion`、`configHash`、全部 6 个公式键、`snapshot.minAgreement === config.minAgreement` 以及 `TrendEngine.passesAgreement(snapshot.agreement, side, config.minAgreement)`，不匹配或未通过则拒开。
  - 全市场永续扫描在已收盘价格触发筛选后，同样复用同一 `TrendEngine` 与共享／冻结 `minAgreement` 设底评估候选资格。
- **保护独立与旧账户迁移**：保护性止损、连续收盘穿越快线趋势退出与手动平仓均独立于新开仓门槛，**绝不被一致度设底或冲突门阻断**；反手须先退出原仓，再独立检验反向一致度及其他硬门。缺少 `minAgreement` 或来自旧策略版本的本地模拟账户恢复时，系统保留原有余额、账本、资金费记录与现有持仓，按底层兼容默认补齐 `minAgreement: 0` 并自动置 `needsResume = true` 暂停新增仓位，须用户显式点击「继续运行」并等待下一根新收盘。

## 概率、期望和开仓门

新增或反向开仓必须同时满足 **六维一致度设底与无冲突门**、**`pNet > minProbability`** 且 **`E > 0`**，还要通过方向、均线趋势、通道／ROC 触发、时点证据、成本、权益及其他风险条件。`pNet` 与 `E` 两个比较均严格大于：概率阈值 60% 时恰好 60% 不通过；阈值 100% 不可能通过；阈值 0% 时零概率也不通过。样本或成本不足不应视作通过。保护止损和退出不受新开仓概率门或一致度门拦截；反手先退出原仓，再独立判断反向开仓，不通过则只平仓。

- `pNet`：信号前已经结束的匹配影子交易中，**成本后收益严格大于零**的笔数除以样本数 `n`；`pGross` 是成本前收益严格大于零的比例，零收益不是盈利。
- 界面默认至少 12 笔匹配样本，并展示 95% Wilson 区间。联合分组按同标的、周期、方向、量价特征和当时有效的基本面、事件及可选情绪匹配；技术诊断只使用量价分组。历史成本不完整时不能作为完整成本下的开仓依据，永续资金费缺失不能假装为零。
- 每笔按入场名义金额归一：`E = 平均毛收益 − 平均往返成本 = pGross × 平均毛盈利 − (1 − pGross) × 平均毛亏损 − 平均往返成本`。毛亏损取非负幅度，成本只扣一次，资金费保留正负号。阈值比较使用 `pNet`，分解公式使用毛胜率和毛盈亏。

例：三笔毛收益率为 `2%`、`0.1%`、`-1%`，每笔成本 `0.2%`；`pGross = 2/3`，`pNet = 1/3`，`E = 2/3 × 1.05% − 1/3 × 1% − 0.2% ≈ 0.16667%`。尽管期望为正，60% 门槛仍拒绝。此例仅解释算术；实际判断还要求默认最少 12 笔样本，且须先通过一致度设底与无冲突门。

影子账本只绕过概率与期望门，仍遵守方向、均线与触发、一致度设底与无冲突门、证据可用性、事件与基本面资格和持仓规则；只有在信号时点之前完成的样本才可使用，且若历史影子交易包含延迟公开的资金费，则按当前决策时点已公开的费用项（`Math.max(time, availableAt) <= decisionAt`）重算该样本成本与净收益。所得概率只是这些规则和联合分组下的历史经验比例，不是人工评分或经过独立校准的未来概率（亦不同于六维信号一致度）。目录存在上市、幸存和候选择优偏差；条件匹配、重复研究亦可能使结果乐观。单标的回测不代表全市场轮换组合绩效。

## 本地时点证据 JSON

可通过共享设置的导入控件导入 UTF-8 JSON；下例为**格式示意，数值和分类均为虚构，不是历史事实**：

```json
{
  "schema": 1,
  "snapshots": [
    {
      "id": "btc-2026-01-01",
      "assetId": "UM:BTCUSDT",
      "availableAt": 1767225600,
      "expiresAt": 1767312000,
      "fundamental": "bull",
      "event": "normal",
      "source": "local-research",
      "metrics": {
        "marketCap": 1800000000000,
        "circulatingSupply": 19800000,
        "obi": 0.35,
        "oiChange": 0.08,
        "fgi": 24,
        "stablecoinNetFlow": 120000000,
        "btcDominanceChange": -0.25
      }
    }
  ]
}
```

- `schema` 必须为 `1`，`snapshots` 为数组；每项须提供非空 `id`、`assetId`、`source`，以及 `availableAt`、`fundamental`、`event`。`assetId` 必须与应用选中的标的键完全一致：例如 `UM:BTCUSDT` 为永续，现货 `BTCUSDT` 不与其混用。
- `availableAt` 和可选 `expiresAt` 是 **Unix 整数秒**，不是 ISO 字符串或毫秒；失效时间须晚于可用时间。在 `expiresAt` 时刻及之后已失效。导入项不填 `expiresAt` 不会自动 24 小时过期；请按真实证据有效期记录。
- `fundamental` 和可选 `sentiment` 可为 `bull`、`neutral`、`bear`、`unknown`；`event` 可为 `normal`、`pause`、`unknown`。未知不等于中性；缺少情绪与明确填写情绪是不同分组。`pause` 会暂停两种模式的新开仓。
- 可选 `metrics` 字段说明（所有字段均可省略，填写 `null` 表示显式缺失，不参与打分）：
  - **基础记录字段**（非负数或 `null`，仅记录信息，不直接参与概率分组或一致度评分）：`marketCap`、`circulatingSupply`、`totalSupply`、`maxSupply`。
  - **六维一致度扩展字段**（仅参与六维信号一致度计算，不直接改变 `pNet` 的联合概率分组；在 `combined` 与 `technical` 模式下只要存在未过期因果快照即可读取）：
    - `obi`：盘口挂单不平衡，须介于 `-1` 和 `1` 之间或 `null`；驱动 $s_3$（`> 0.3` 记 `+1`，`< -0.3` 记 `-1`）。
    - `oiChange`：未平仓合约变化率，须为大于 `-1` 的有限数或 `null`（如 `0.08` 表示 +8%，`-0.05` 表示 -5%）；与严格早于决策时点且 24 小时内的前置已结算资金费率联合驱动 $s_4$。
    - `fgi`：恐惧与贪婪指数，须介于 `0` 和 `100` 之间或 `null`；驱动 $s_5$（`≤ 25` 记 `+1`，`≥ 75` 记 `-1`）。
    - `stablecoinNetFlow`：交易所稳定币净流入，须为有限数值或 `null`（正为净流入，负为净流出）；与 `btcDominanceChange` 联合驱动 $s_6$。
    - `btcDominanceChange`：BTC 主导率变化（单位：百分点），须为有限数值或 `null`；与 `stablecoinNetFlow` 联合驱动 $s_6$（`stablecoinNetFlow > 0 && btcDominanceChange <= 0` 记 `+1`，`stablecoinNetFlow < 0 && btcDominanceChange > 0.5` 记 `-1`）。
- `source` 填写实际来源；`manual` 保留给页面人工评估，导入文件不能使用该来源。
- 对同一标的只选决策时点不晚于该时点的最新快照；最新快照失效或必要证据未知，不回退到旧值（其 `metrics` 亦随失效而不回退）。冲突的 ID 或同标的同一发布时间会拒绝导入，完全相同记录可去重。清除操作只清除导入记录，保留页面人工记录。
- 模拟盘“保存当前评估”记录当前可用时间，有效 24 小时，不回填之前的收盘。当前公开市值、供给、盘口 OBI、未平仓量、FGI、新闻或评分不能倒填历史；历史导入的来源与可用时间由用户声明，并非系统独立验证。无可靠证据应保留缺失，不要编造。

示例只有一条且仅覆盖一天，即使成功导入也不保证在回测区间形成足够的联合样本；应为目标标的和希望研究的时期提供可信、逐时点记录，且同时准备足量价格与成本历史。技术诊断可在没有 PIT 时明确选择，但其概率并非综合概率。

## 收益和模拟账本

回测报告显示累计净收益率、账户净利润、最大回撤、完整往返交易与成交次数，顶部参数摘要明确列出本次运行的一致度设底（注明非概率）、`pNet` 阈值与证据模式，并列出每次成交的时间、动作、价格、数量、手续费、滑点、盈亏、入场决策快照及原因。成交次数将开、平仓分别计数；完整往返仅计已经结束的一笔交易。期末仍持仓时按最后收盘价估值且不虚构平仓，收益包含未实现部分。资金费的归属与入账严格区分结算时点 `time` 与公开时点 `availableAt`（原始外部接口 `fundingTime` / 可选 `availableAt` 为 Unix 毫秒，经解析校验后在内核统一使用 Unix 秒且要求 `availableAt >= time`；未单独提供 `availableAt` 时默认回退为等于 `time`）：资金费按持仓实际跨越的结算时点 `time` 归属原仓位敞口（锁定原仓位方向、数量与参考价），但**账户余额／净值入账、已出场影子样本修订以及历史成本覆盖完整性判定均严格以公开时点 `Math.max(time, availableAt) <= 当前收盘时点` 为准**。常规无延迟（`availableAt === time`）时，跨越收盘（含末根收盘且未在根内触发止损退出）的已结算资金费会在当根收盘估值时立即计入账户余额、净值、`totalFunding` 与 `openPositionCosts`，与追加后续 K 线的前缀回放保持严格一致且不重复扣费；若存在延迟公开（`availableAt > time`），则在公开前不提前入账、不充当成本覆盖完整证明、也不改写此前已收盘前缀净值，待到达公开时点后的收盘再补记入账并更新对应原交易（含已平仓原交易的往返成本与净损益，绝不挂账到后续新仓位）。在成本覆盖口径上，系统将**接口抓取完整性（`fundingFetched`）**、**逐根可见成本覆盖（`costsCoveredAt`）**与**报告末端覆盖状态（`report.costComplete`）**明确分离：只要分页抓取与解析完整，每根 K 线独立核验截至该根收盘已公开的资金费集合非空且满足首尾及内部 $\le 24\text{h}$ 连续覆盖——首笔可见资金费之前不放行开仓或影子样本；末端未公开缺口仅阻断缺口所在及之后的收盘并触发报告末端成本警告，绝不回溯抹除或改写前序已覆盖区间的历史样本、成交与净值前缀（若接口抓取或解析失败，则整体安全阻断新增仓位并警告，已有持仓保护仍独立运行）。

模拟盘独立保存账户、成交及完整往返记录，分别展示已实现、浮动盈亏及权益；固定配置区与信号读数区分别展示冻结的 `minAgreement` 设底和已收盘／未收盘预览一致度（均注明非概率），成交与往返快照一并保留开仓时 `pNet`、阈值、期望、公式参数、方向一致度与设底及原因。旧记录没有的历史决策快照或一致度字段不会被虚构。模拟账户支持浏览器本地恢复；旧配置迁移后需显式继续并等待新收盘，已有仓位保护仍依有效报价。持仓时不能重置，须先模拟平仓；无有效报价也不能伪造退出成交。模拟不代表杠杆清算，USDT／USDC 按等值模拟，不计稳定币汇兑变化。

## 开发与验证

原生浏览器脚本中，`TrendEngine`（`strategyVersion: 'trend-pit-3'`，`formulaKeys` 包含 `maType`、`fast`、`slow`、`triggerType`、`breakout`、`minAgreement`）提供纯函数入口：`prepare`、`evaluate`、`preview`、`passesAgreement`、`warmupBars`（下限含 70 根以覆盖 10 期收益波动率与 60 期 P90 预热）与 `parseEvidenceSnapshots`。`TrendEngine.evaluate` 接收收盘数据、已成熟样本、时点证据、历史资金费、配置和当前持仓，供回测、`TrendSession` 及全市场扫描复用；执行（`PaperEngine` / `PaperTrading`）与账本分别处理，避免界面另写交易判断。

数据与因果约束要点：
- **K 线主动买量透传**：网页 `binanceBars` 与扫描器 `barsOf` 统一执行严格类型校验——仅在原始第 10 列为有限数值或非空白数字字符串且满足 $0 \le \text{takerBuyVolume} \le \text{volume}$ 时挂载数值型 `takerBuyVolume`；缺失、空串／空白字符串、布尔值、数组或 `null` 时彻底省略该属性，严禁强转为 `0` 或写入 `null`（`TrendEngine.validateBars` 亦拒绝非有限或越界的 `takerBuyVolume`）。
- **时点、资金费公开口径与前缀不变性**：`TrendEvidence`（位于 `trend-bridge.js`）负责快照导入、白名单字段校验和本地保存；历史与实时资金费接口（桥接 `trend-bridge.js` 与扫描器 `trend-scanner.js`）统一以严格数值校验解析原始 Unix 毫秒字段 `fundingTime`、可选 `availableAt`（须 `>= fundingTime`）及 `fundingRate`（须为有限数字或非空白数字字符串，拒绝空串／空白／`null`／布尔／数组强转为 `0`，遇畸形记录标记抓取／成本不完整且不消费去重键），并在内核统一折算为 Unix 秒（未提供 `availableAt` 时默认等于 `time`）。`s4` 杠杆维度投票严格仅采纳 `time < decisionAt`（且 `decisionAt - time <= 86400`，同时满足 `Math.max(time, availableAt) <= decisionAt`）的前置已结算费率，避免交易所整点后异步晚发费率改写同根收盘判断。账户账本、已出场影子样本修订与历史成本覆盖完整性均严格以公开时点 `Math.max(time, availableAt) <= 当前收盘时点` 为准：资金费先在结算时点 `time` 确认归属原持仓敞口，仅当到达公开时点后才在当根入账余额与净值并更新对应原交易（含已平仓原交易，不改写此前任意已收盘前缀净值，游标单调推进、不重复扣除）；历史影子样本查询在存在平仓后延迟公开费用（`availableAt > exitTime`）时，按当前决策时点可见的费用项（`availableAt <= decisionAt`）重算样本成本与净收益，绝不提前改写此前收盘的 `pNet`、`expectancy` 或 `canOpen`。在成本覆盖架构上，系统彻底分离**接口抓取完整性（`fundingFetched`）**、**逐根可见成本覆盖（`costsCoveredAt`）**与**报告末端覆盖状态（`report.costComplete`）**：仅当 `fundingFetched === false`（传输／分页／解析失败）时整体阻断成本门；在抓取完整时，引擎在影子回放与正式回放中对每根收盘独立核验截至该根已公开的资金费集合非空且同时满足首条 $\le \text{bars}[0].\text{time} + 86400\text{s}$、内部相邻间隔 $\le 86400\text{s}$ 及末条距当根收盘 $\le 86400\text{s}$——首笔可见资金费之前为空集，严格不放行开仓或生成影子样本；末端未公开缺口（即便存在未公开的零费率行）仅阻断缺口所在及之后的收盘并体现在 `report.costComplete`／终端 `fundingComplete` 警告中，绝不回溯抹除或改写前序已覆盖区间的历史样本、成交与净值前缀。样本必须在决策之前成熟，未来 K 线、未发布 PIT 与未来资金费不得改写历史前缀，未收盘 `preview` 仅锁定末根已收盘外部证据且不修改已收盘上下文。
- **模拟盘策略锁**：`TrendSession.decide` 校验实时收盘与研究历史的主动买量及 OHLCV 同步；`PaperEngine` 在 `minAgreement > 0` 时强制核验共享 `decisionSnapshot` 的配置签名与 `passesAgreement` 结果。

自动化测试位于 `market-desk/tests/`，涵盖核心引擎、公式面板、六维信号一致度（`tests/trend-agreement.test.cjs` 与 `tests/trend-unpublished-coverage.test.cjs`：六维评分与固定分母 6、60 期 P90 `×0.7` 收缩、`2正2负 & |Raw|<0.3` 冲突禁开、前置费率严格 `< decisionAt` 因果防迟发改写、资金费按公开时点入账与原交易更新及前缀净值一致、延迟公开资金费的影子样本按可见费用重建、未公开零费率不可提前充当成本覆盖完整证明、抓取完整性与逐根可见成本覆盖分离下的截断／延长全前缀一致性及首笔可见资金费前空集禁开、畸形主动买量与空费率拒收、红框三态映射与净抵消展示、回测与模拟盘设底一致性、未收盘预览隔离、保护退出不阻断及无未来函数前缀不变性）、模拟盘账本、全市场扫描及离线 Chrome 回归套件。上述离线测试使用本地合成数据与内存 fixture，不代表真实网络行情、外部历史供应商或未来收益已获保证，也不构成最终联合验收声明。
