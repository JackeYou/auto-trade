'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'..','trend-system.js'),'utf8');
const css=fs.readFileSync(path.join(__dirname,'..','trend-system.css'),'utf8');

test('editable formula panel is always visible below shared settings, before PIT details',()=>{
  const panel=source.indexOf('<section class="tr-formula-panel" id="trFormulaPanel"');
  const settings=source.indexOf('<div class="tr-settings">');
  const pit=source.indexOf('<details class="tr-rules" id="trPitPanel">');
  assert.ok(settings>=0&&settings<panel&&panel<pit,'formula editor is between shared settings and PIT details');
  assert.doesNotMatch(source.slice(panel,pit),/<details\b/,'core editor is not hidden in a disclosure');
  assert.match(source,/id="trFormulaLong"/);assert.match(source,/id="trFormulaShort"/);
  assert.match(source,/aria-live="polite"/);
});

test('formula editor exposes only safe, bounded settings and exact frozen defaults',()=>{
  for(const [id,value] of [['trMaType','ema'],['trTriggerType','channel']])assert.match(source,new RegExp(`id="${id}"[\\s\\S]*?value="${value}"`));
  for(const id of ['trFast','trSlow','trBreakout'])assert.match(source,new RegExp(`id="${id}" type="number" min="2" max="200" step="1"`));
  assert.match(source,/formulaDefaults=Object\.freeze\(\{maType:'ema',triggerType:'channel',fast:20,slow:50,breakout:20,minAgreement:\.2\}\)/);
  assert.match(source,/id="trMinAgreement" type="number" min="0" max="100" step="1" value="20" required/);
  assert.match(source,/agreementPercent\/100/);
  assert.match(source,/formulaPreferenceIds=\[[^\]]*'trMinAgreement'\]/);
  assert.match(source,/if\(!\['ema','sma'\]\.includes\(maType\)\)/);
  assert.match(source,/if\(!\['channel','roc'\]\.includes\(triggerType\)\)/);
  assert.match(source,/if\(fast>=slow\)throw Error/);
  assert.match(source,/return \{minProbability:Number\(\$\('trMinProbability'\)\.value\)\/100,evidenceMode,\.\.\.formulaSettings\(\)\}/);
  assert.doesNotMatch(source,/\beval\s*\(|new Function\s*\(/);
});

test('editing persists, invalidates and clears stale results; reset only restores the shared draft',()=>{
  assert.match(source,/function formulaEdited\(\)[\s\S]*?savePreferences\(\);markStale\(\)/);
  assert.match(source,/for\(const id of formulaPreferenceIds\)\{\$\(id\)\.addEventListener\('input',formulaEdited\)/);
  assert.match(source,/function markStale\(\)[\s\S]*?if \(report\) clearResult\(\)/);
  assert.match(source,/配置已变更，旧报告\/开仓结论已清除/);
  assert.match(source,/trFormulaReset/);
  assert.match(source,/trRun'\)\)\$\('trRun'\)\.disabled=!!error\|\|!assets\.length\|\|!!controller/);
  assert.match(source,/模拟账户冻结方案/);
  assert.match(source,/MutationObserver/);
  assert.match(source,/trMinAgreement:'minAgreement'/);
  assert.match(source,/id==='trMinAgreement'\?formulaDefaults\.minAgreement\*100/);
});

test('red-frame summary is always visible, auditable and not mislabeled probability',()=>{
  const panel=source.slice(source.indexOf('id="trFormulaPanel"'),source.indexOf('<details class="tr-rules" id="trPitPanel"'));
  for(const id of ['trAgreementSummary','trAgreementFormulaText','trAgreementBull','trAgreementBear','trAgreementFlat','trAgreementRegime','trAgreementDimensions'])assert.match(panel,new RegExp(`id="${id}"`));
  assert.ok(panel.indexOf('id="trAgreementSummary"')>panel.indexOf('id="trFormulaEditStatus"'));
  assert.ok(panel.indexOf('id="trAgreementSummary"')<panel.indexOf('id="trFormulaResults"'));
  assert.doesNotMatch(panel,/<details\b/,'three-state signal agreement must not be hidden in a disclosure');
  assert.match(panel,/信号一致度 ≠ 涨跌\/获利概率/);
  assert.match(panel,/Raw = [^\n]*\/ 6/);
  assert.match(source,/renderAgreementSummary\(decision\?\.agreement\|\|null\)/);
  assert.match(source,/agreement\?gates\.agreement:null/);
  assert.match(source,/addFormulaCheck\(host,'一致度设底门'/);
  assert.match(source,/formulaTemplate\(frozen\.formula,'long'\)/);
});

test('red-frame formula explicitly maps raw/adjusted to all three states and explains net cancellation',()=>{
  const match=source.match(/<p id="trAgreementFormulaText">([^\n]*?)<\/p>/);
  assert.ok(match,'mapping must remain in the permanently visible red-frame formula, not a hidden details section');
  const formula=match[1].replaceAll('&lt;','<'),note=source.match(/<p class="tr-agreement-note">([^\n]*?)<\/p>/)?.[1];
  assert.match(formula,/Raw = \(s₁趋势动量 \+ s₂主动CVD \+ s₃盘口OBI \+ s₄杠杆OI\/费率 \+ s₅情绪FGI \+ s₆跨市场流动性\) \/ 6/);
  assert.match(formula,/Adjusted = Raw × 波动收缩\(正常 ×1\.0 或 P90 高波 ×0\.7\)/);
  assert.match(formula,/\|Raw\| < 0\.3 且正分 ≥ 2、负分 ≥ 2/);
  assert.match(formula,/看涨 = 0%、看跌 = 0%、看平 = 100%/);
  assert.match(formula,/看涨 = max\(0, Adjusted\)、看跌 = max\(0, −Adjusted\)、看平 = 1 − \|Adjusted\|/);
  assert.match(formula,/看涨 \+ 看跌 \+ 看平 = 100%/);
  assert.match(formula,/信号一致度 ≠ 涨跌\/获利概率/);
  assert.match(note,/正负反向票的净抵消部分与高波收缩差额均归入看平一致度/);
});

test('backtest UI passes funding fetch success separately from terminal coverage while retaining warning',()=>{
  assert.match(source,/options\.fundingFetched = !asset\.kind \|\| context\?\.fundingFetched === true/);
  assert.match(source,/options\.costComplete = !asset\.kind \? true : context\?\.fundingFetched === true \? undefined : false/);
  assert.match(source,/function fundingIncomplete\(\) \{ return !!last\?\.asset\?\.kind && \(report\?\.costComplete !== true \|\| context\?\.fundingComplete !== true\)/);
});

test('formula rows render same-snapshot engine values and gates, with unknown separate from blocked',()=>{
  assert.match(source,/decision\?\.formula\|\|null/);
  assert.match(source,/decision\?\.gates\?\.\[side\]/);
  assert.match(source,/decision\?\.probabilities\?\.\[side\]/);
  assert.match(source,/formula\?\.fastValue/);assert.match(source,/formula\?\.slowValue/);
  assert.match(source,/formula\?\.close/);assert.match(source,/formula\?\.upper/);assert.match(source,/formula\?\.lower/);assert.match(source,/formula\?\.roc/);
  assert.match(source,/stateAllowsLong/);assert.match(source,/stateAllowsShort/);assert.match(source,/equityAllows/);
  assert.match(source,/state==='unknown'\?'未知 \/ 待计算'/);
  assert.match(source,/technical 模式：基本面\/事件不适用/);
  assert.match(source,/显式事件暂停门',gates\.event/);
  assert.match(source,/technical 模式仍执行显式事件暂停门/);
  assert.match(source,/pGross×G − \(1−pGross\)×L − C/);
  assert.doesNotMatch(source,/indicators\.fast\?\.at\(-1\)|indicators\.slow\?\.at\(-1\)/,'UI does not recompute the trend relation from a separate indicator series');
});

test('responsive formula and direction panels remain legible on narrow screens',()=>{
  assert.match(css,/\.tr-formula-editor\s*\{[^}]*grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(css,/@media\(max-width:950px\)\s*\{\s*\.tr-formula-editor\s*\{[^}]*repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css,/@media\(max-width:700px\)\s*\{\s*\.tr-formula-results\s*\{\s*grid-template-columns:1fr/);
  assert.match(css,/@media\(max-width:680px\)\s*\{\s*\.tr-formula-editor\s*\{\s*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css,/\.tr-formula-unknown/);assert.match(css,/\.tr-formula-blocked/);assert.match(css,/\.tr-formula-pass/);
  assert.match(css,/\.tr-agreement-cards\s*\{[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  assert.match(css,/\.tr-agreement-dimensions\s*\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css,/@media\(max-width:700px\)[\s\S]*\.tr-agreement-dimensions\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});
