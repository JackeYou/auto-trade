'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'trend-system.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'trend-system.css'), 'utf8');

test('trend UI exposes exactly two accessible sibling modules', () => {
  assert.match(source, /role="tablist" aria-label="趋势交易模块"/);
  assert.match(source, /id="trTabBacktest"[^>]*role="tab"[^>]*aria-controls="trBacktestPanel"/);
  assert.match(source, /id="trTabPaper"[^>]*role="tab"[^>]*aria-controls="trPaperPanel"/);
  assert.match(source, /id="trPaperPanel" role="tabpanel"[^>]*hidden/);
  assert.match(source, /id="trBacktestPanel" role="tabpanel"/);
  assert.match(source, /ArrowRight/);
  assert.match(source, /ArrowLeft/);
  assert.match(css, /\.tr-tabs \[role=tab\]\[aria-selected=true\]/);
  assert.match(css, /:focus-visible/);
});

test('shared probability threshold is percent input normalized for both modules', () => {
  assert.match(source, /id="trMinProbability" type="number" min="0" max="100"[^>]*value="60"/);
  assert.match(source, /minProbability:Number\(\$\('trMinProbability'\)\.value\)\/100/);
  assert.match(source, /window\.TrendSystem = \{open,getReport:\(\) => report,getOptions\}/);
  assert.match(source, /id="trEvidenceMode"[\s\S]*value="combined"[\s\S]*value="technical"/);
});

test('PIT importer binds exactly one import, clear and refresh handler', () => {
  assert.match(source, /type="file" id="trPitFile" accept="application\/json,\.json"/);
  assert.match(source, /TrendEvidence\.importSnapshots\(await file\.text\(\)\)/);
  assert.match(source, /TrendEvidence\.clearImported\(\)/);
  assert.equal((source.match(/addEventListener\('trend-evidence-change'/g)||[]).length,1);
  assert.doesNotMatch(source,/暂未连接导入接口/);
});

test('hard entry gates cannot be disabled and shared settings sit outside panels', () => {
  assert.doesNotMatch(source,/trPositive/);
  assert.match(source,/pNet 严格高于设置阈值/);
  assert.match(source,/E 严格大于 0/);
  assert.match(source,/tr-shared-settings/);
  assert.match(source,/form="trForm">运行趋势回测/);
  assert.ok(source.indexOf('tr-shared-settings') < source.indexOf('tr-tabs'), 'settings render outside both tab panels');
  assert.ok(source.indexOf('id="trRun"') > source.indexOf('id="trBacktestPanel"'), 'backtest action is rendered inside the backtest panel');
  assert.match(source, /pNet 硬阈值 > /);
  assert.match(source, /完整往返交易/);
  assert.match(source, /成交次数/);
  assert.match(source, /fill\.entryDecision\|\|fill\.decisionSnapshot/);
  assert.doesNotMatch(source, /fundamental ===|event === 'pause'|probability\.expectancy > 0/);
  assert.ok(source.indexOf('tr-shared-settings') < source.indexOf('tr-tabs'), 'settings render outside both tab panels');
  assert.ok(source.indexOf('id="trRun"') > source.indexOf('id="trBacktestPanel"'), 'backtest action is rendered inside the backtest panel');
  assert.match(source, /pNet 硬阈值 > /);
  assert.match(source, /完整往返交易/);
  assert.match(source, /成交次数/);
  assert.match(source, /fill\.entryDecision\|\|fill\.decisionSnapshot/);
  assert.doesNotMatch(source, /fundamental ===|event === 'pause'|probability\.expectancy > 0/);
});

test('probability report distinguishes gross and net win rates', () => {
  assert.match(source, /历史条件胜率（成本前 \/ 后）/);
  assert.match(source, /成本后净胜率 pNet/);
  assert.match(source, /成本前分解/);
});
