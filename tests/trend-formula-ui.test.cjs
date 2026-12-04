'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {inBrowser}=require('./trend-browser-smoke.test.cjs');

test('shared formula form validates input, persists edits, invalidates a report and preserves the frozen paper policy',async t=>{
  await inBrowser(t,async({click,evaluate,set,waitFor})=>{
    const options=()=>evaluate(()=>window.TrendSystem.getOptions());
    const frozen=()=>evaluate(()=>window.PaperTrading.getAccount().config.options);
    const defaults={maType:'ema',triggerType:'channel',fast:20,slow:50,breakout:20,minAgreement:.2};
    const selectFormula=o=>Object.fromEntries(Object.keys(defaults).map(key=>[key,o[key]]));
    assert.deepEqual(selectFormula(await options()),defaults);
    const controls=await evaluate(()=>['trFast','trSlow','trBreakout','trMinAgreement','trMinProbability'].map(id=>{
      const e=document.getElementById(id);return [e.type,+e.min,+e.max,+e.step];
    }));
    assert.deepEqual(controls,[...Array(3).fill(['number',2,200,1]),...Array(2).fill(['number',0,100,1])]);
    for(const [id,value] of [['trFast',1],['trBreakout',201],['trSlow',2.5],['trMinAgreement',101]]){
      await set({[id]:value});
      assert.equal(await evaluate(id=>document.getElementById(id).validity.valid,id),false);
      assert.equal(await evaluate(()=>trRun.disabled),true);
      await click('trFormulaReset');
    }
    await set({trAsset:'UM:BTCUSDT',trPeriod:'1h',trCount:700,trMinProbability:65,trMaType:'sma',trTriggerType:'roc',
      trFast:3,trSlow:7,trBreakout:5,trMinAgreement:25});
    const chosen=await options();
    assert.deepEqual(selectFormula(chosen),{maType:'sma',triggerType:'roc',fast:3,slow:7,breakout:5,minAgreement:.25});
    assert.equal(chosen.minProbability,.65);assert.equal(chosen.evidenceMode,'technical');
    assert.deepEqual(await evaluate(()=>window.TrendSession.config().options.minProbability),.65);
    const prefs=await evaluate(()=>JSON.parse(localStorage.getItem('candledesk-v1:trend-system')));
    assert.equal(String(prefs.trMinAgreement),'25');assert.equal(prefs.trMaType,'sma');assert.equal(Object.hasOwn(prefs,'trEvidenceMode'),false);
    await click('trRun');await waitFor(()=>!!window.TrendSystem.getReport(),'nondefault backtest');
    const calc=await evaluate(()=>{
      const r=window.TrendSystem.getReport(),d=r.current.decision;
      return {closes:r.bars.slice(-8).map(b=>b.close),formula:d.formula,snapshot:d.decisionSnapshot.formula,agreement:d.agreement,
        long:d.gates.long.agreement,short:d.gates.short.agreement,options:r.options.evidenceMode,evidence:r.options.evidenceSnapshots};
    });
    assert.deepEqual(calc.formula,calc.snapshot);
    const mean=n=>calc.closes.slice(-n).reduce((a,b)=>a+b,0)/n;
    assert.ok(Math.abs(calc.formula.fastValue-mean(3))<1e-10);
    assert.ok(Math.abs(calc.formula.slowValue-mean(7))<1e-10);
    assert.ok(Math.abs(calc.formula.roc-(calc.closes.at(-1)/calc.closes.at(-6)-1))<1e-12);
    assert.equal(calc.agreement.minAgreement,.25);assert.equal(calc.agreement.dimensions.length,6);
    assert.ok(Math.abs(calc.agreement.bull+calc.agreement.bear+calc.agreement.flat-1)<1e-12);
    assert.equal(calc.long,!calc.agreement.conflict&&calc.agreement.bull>=.25);
    assert.equal(calc.short,!calc.agreement.conflict&&calc.agreement.bear>=.25);
    assert.equal(calc.options,'technical');assert.deepEqual(calc.evidence,[]);
    await click('trTabPaper');await click('ppStart');
    await waitFor(()=>!!window.PaperTrading.getAccount(),'frozen SMA/ROC account');
    const old=await frozen();assert.deepEqual(selectFormula(old),selectFormula(chosen));
    await click('trTabBacktest');await set({trFast:8,trSlow:4});
    assert.equal(await evaluate(()=>trRun.disabled),true);
    assert.equal(await evaluate(()=>trReport.hidden&&!window.TrendSystem.getReport()),true);
    assert.equal(await evaluate(()=>trFast.getAttribute('aria-invalid')),'true');
    assert.deepEqual(await frozen(),old);
    await click('trFormulaReset');
    assert.deepEqual(selectFormula(await options()),defaults);assert.equal((await options()).minProbability,.65);
    assert.deepEqual(await frozen(),old);assert.equal(await evaluate(()=>trRun.disabled),false);
    await click('trTabPaper');await click('ppReset');
    await waitFor(()=>window.PaperTrading.getAccount()===null,'reset flat account');
    await set({trFast:4,trSlow:9,trBreakout:6});await click('ppStart');
    await waitFor(()=>window.PaperTrading.getAccount()?.config.options.breakout===6,'new policy after explicit reset');
    assert.deepEqual(selectFormula(await frozen()),{...defaults,fast:4,slow:9,breakout:6});
  });
});
