'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {inBrowser}=require('./trend-browser-smoke.test.cjs');

test('both accessible tabs share settings, status, empty state, position, questions, metrics and two paginated ledgers',async t=>{
  await inBrowser(t,async({evaluate,send})=>{
    const actual=await evaluate(()=>{
      const dialog=document.querySelector('#trendDialog'),tabs=[...dialog.querySelectorAll('[role=tablist] [role=tab]')];
      const fields=['trAsset','trCapital','trRisk','trATR','trMinProbability','trMaType','trTriggerType','trFast','trSlow','trBreakout','trMinAgreement','trFormulaViz'];
      const remove=['#trFormulaResults','#trFormulaDecisionReason','#trFormulaPaperFrozen','.tr-formula-footnote','.tr-agreement-note',
        '#trAgreementFormulaText','#trPitPanel','#trPitFile','#trRiskExplain','details.tr-rules','#trEvidenceMode','#ppScope','#ppAssessment',
        '#ppScannerTools','.paper-panel','.pp-runtime'];
      const settings=dialog.querySelector('.tr-shared-settings');
      const sections=['.tr-controls','.tr-status','.tr-empty','.tr-position','.tr-questions','.tr-metrics','.tr-box .tr-table-scroll'];
      return {tabs:tabs.map(t=>[t.id,t.getAttribute('aria-controls')]),settings:dialog.querySelectorAll('.tr-shared-settings').length,
        grouped:fields.every(id=>settings.contains(document.getElementById(id))&&!document.getElementById(id).closest('[role=tabpanel], details')),
        removed:remove.filter(selector=>dialog.querySelector(selector)),panels:tabs.map(tab=>{
          const panel=document.getElementById(tab.getAttribute('aria-controls')),nodes=sections.map(s=>panel.querySelector(s));
          return {role:panel.getAttribute('role'),label:panel.getAttribute('aria-labelledby'),hidden:panel.hidden,
            missing:sections.filter((_,i)=>!nodes[i]),ordered:nodes.every((n,i)=>n&&(!i||(nodes[i-1].compareDocumentPosition(n)&Node.DOCUMENT_POSITION_FOLLOWING))),
            position:panel.querySelector('.tr-position')?.children.length,ledgers:[...panel.querySelectorAll('.tr-box .tr-table-scroll')].map(s=>{
              const box=s.closest('.tr-box');return [!!s.querySelector('table thead'),!!s.querySelector('table tbody'),box.querySelectorAll('.tr-pagination button').length];
            })};
        })};
    });
    assert.deepEqual(actual.tabs,[['trTabBacktest','trBacktestPanel'],['trTabPaper','trPaperPanel']]);
    assert.equal(actual.settings,1);assert.equal(actual.grouped,true);assert.deepEqual(actual.removed,[]);
    for(const [i,p] of actual.panels.entries()){
      assert.equal(p.role,'tabpanel');assert.equal(p.label,actual.tabs[i][0]);assert.equal(p.hidden,i===1);
      assert.deepEqual(p.missing,[]);assert.equal(p.ordered,true);assert.equal(p.position,3);
      assert.deepEqual(p.ledgers,[[true,true,2],[true,true,2]]);
    }
    await evaluate(()=>trTabBacktest.focus());
    for(const [key,code,id] of [['ArrowRight',39,'trTabPaper'],['ArrowLeft',37,'trTabBacktest']]){
      await send('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code});
      assert.deepEqual(await evaluate(id=>{const tab=document.getElementById(id);
        return [document.activeElement.id,tab.getAttribute('aria-selected'),document.getElementById(tab.getAttribute('aria-controls')).hidden];
      },id),[id,'true',false]);
    }
  });
});

test('failed funding transport keeps the hard cost gate closed and displays the cost and gross/net probability distinctions',async t=>{
  await inBrowser(t,async({evaluate,set,click,waitFor})=>{
    await evaluate(()=>{
      const fixture=window.fetch;
      window.fetch=(input,init)=>new URL(input.url||input,location.href).pathname.endsWith('/fundingRate')
        ?Promise.resolve(new Response('[]',{status:503})):fixture(input,init);
    });
    await set({trAsset:'UM:ETHUSDT',trPeriod:'1h',trCount:700,trFast:2,trSlow:3,trBreakout:2});
    await click('trRun');await waitFor(()=>!!window.TrendSystem.getReport(),'backtest with unavailable funding');
    const r=await evaluate(()=>{
      const report=window.TrendSystem.getReport(),d=report.current.decision;
      return {fetched:report.options.fundingFetched,complete:report.costComplete,cost:[d.gates.long.cost,d.gates.short.cost],
        canOpen:d.canOpen,fills:report.fills.length,warning:!trProbabilityCost.hidden&&trProbabilityCost.textContent,
        pnlWarning:!trPerformanceCost.hidden&&trPerformanceCost.textContent,report:trReport.textContent};
    });
    assert.equal(r.fetched,false);assert.equal(r.complete,false);assert.deepEqual(r.cost,[false,false]);
    assert.equal(r.canOpen,false);assert.equal(r.fills,0);assert.match(r.warning,/资金费/);assert.match(r.pnlWarning,/资金费/);
    assert.match(r.report,/成本后(?:净)?胜率 pNet/);assert.match(r.report,/成本前毛胜率 pGross/);assert.match(r.report,/完整往返交易/);
  });
});
