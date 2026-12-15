"""Run one public, anonymous market scan in a disposable browser profile."""
from collections import Counter
import json
import os
from pathlib import Path
import sys
import time
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright


root = Path(__file__).resolve().parents[1]
url = next((a for a in sys.argv[1:] if not a.startswith("--")), "http://127.0.0.1:18864/preview/auto-trade.html")
key = "auto-trade:auto-portfolio:v1"
with sync_playwright() as pw:
    mac="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    browser=pw.chromium.launch(executable_path=os.getenv("CHROME_BIN") or (mac if Path(mac).exists() else None))
    page=browser.new_page(viewport={"width":1440,"height":960})
    endpoints,denied=Counter(),Counter()
    def response(r):
        u=urlparse(r.url)
        if u.hostname and u.hostname.endswith(".binance.com"):
            endpoints[(u.hostname,u.path,r.status)]+=1
            if r.status>=400:
                denied[(u.path,r.status)]+=1
    page.on("response",response)
    page.goto(url)
    if "--trend-only" in sys.argv:
        original=page.evaluate("""() => {
          localStorage.setItem('candledesk-v1:trend-system','{"trPeriod":"1d","trFast":15}');
          const asset={id:'UM:ETHUSDT',kind:'um',symbol:'ETHUSDT',market:'crypto',base:'ETH',quote:'USDT',name:'ETH',expiry:0};
          const at=Date.now()/1000-120,account=PaperEngine.create({assetId:asset.id,period:'1h',requireStrategySnapshot:true},at);
          const raw=JSON.stringify({schema:1,id:'isolated-original',strategyVersion:'before-migration',scope:'single',activeAsset:true,
            config:{asset,tf:'1h',count:100,options:{...account.config}},account,mode:'running',updatedAt:at,resumeCutoff:at});
          localStorage.setItem('candledesk-v1:paper-trading',raw);return raw;
        }""")
        page.locator("#experience").click()
        page.locator('[data-stage="2"]').click()
        page.locator('[data-tab="positions"]').click()
        page.locator('#records button[data-id*="BTCUSDC"]').click()
        with page.context.expect_page() as opened:
            page.locator("#detail .trend-link").click()
        trend=opened.value
        trend.locator("#trRun").click()
        trend.wait_for_function("document.querySelectorAll('#trFormulaViz [data-factor]').length===6",timeout=60000)
        trend.locator("#trReport").wait_for(state="visible",timeout=90000)
        result=trend.evaluate("""() => ({asset:document.querySelector('#trAsset').value,period:document.querySelector('#trPeriod').value,
          title:document.querySelector('#trReportTitle').innerText,status:document.querySelector('#trStatus').innerText,
          factors:[...document.querySelectorAll('#trFormulaViz [data-factor]')].map(e=>e.dataset.factor),
          preferences:localStorage.getItem('candledesk-v1:trend-system')})""")
        assert result["asset"]=="UM:BTCUSDC" and result["period"]=="1h" and len(result["factors"])==6
        assert json.loads(result["preferences"])=={"trPeriod":"1d","trFast":15}
        trend.locator("#trTabPaper").click()
        assert trend.locator("#ppAccount").is_visible() and trend.locator("#ppResume").is_disabled()
        assert trend.locator("#ppMode").inner_text()=="原模拟账户 · 只读快照"
        assert trend.evaluate("localStorage.getItem('candledesk-v1:paper-trading')")==original
        result["originalLedgerPreserved"]=True
        print(json.dumps(result,ensure_ascii=False),flush=True)
        trend.close()
        page.locator('[data-tab="candidates"]').click()
        page.locator('#records button[data-id*="BTCUSD_PERP"]').click()
        with page.context.expect_page() as opened:
            page.locator("#detail .trend-link").click()
        inverse=opened.value
        inverse.locator("#trRun").click()
        inverse.wait_for_function("document.querySelector('#trStatus').textContent.includes('根已收盘 K 线')",timeout=60000)
        inverse_result=inverse.evaluate("""() => ({asset:document.querySelector('#trAsset').value,status:document.querySelector('#trStatus').innerText})""")
        assert inverse_result["asset"]=="CM:BTCUSD_PERP" and inverse.evaluate("localStorage.getItem('candledesk-v1:paper-trading')")==original
        inverse_result["originalLedgerPreserved"]=True
        print(json.dumps(inverse_result,ensure_ascii=False),flush=True)
        page.context.close()
        raise SystemExit(0)
    page.locator("#operate").click()
    end=time.monotonic()+1200
    final=None
    previous=None
    while time.monotonic()<end:
        snap=page.evaluate("""() => {const r=TrendScanner.getSnapshot();return r && [r.phase,r.scanned,r.total,r.failed,r.rows.filter(x=>x.status==='waiting').length];}""")
        if snap:
            progress=(snap[0],snap[1]//100,snap[4]//50,snap[3])
            if progress!=previous:
                print("scan",snap,flush=True)
                previous=progress
        final=page.evaluate("""key=>{const b=JSON.parse(localStorage.getItem(key)||'{}'),r=b.round;return r&&{
          complete:r.complete,closed:r.closed,asOf:r.asOf,finishedAt:r.finishedAt,total:r.total,scanned:r.scanned,
          failed:r.failed,um:r.um,cm:r.cm,candidates:r.candidates,fills:b.lots.length,coverage:r.coverage,reason:document.getElementById('reason').innerText,
          outcomes:r.rows.reduce((d,x)=>(d[x.status]=(d[x.status]||0)+1,d),{}),errors:r.rows.filter(x=>x.status==='error').slice(0,6).map(x=>[x.asset.symbol,x.reason])
        }}""",key)
        if final:
            break
        page.wait_for_timeout(2200)
    if not final:
        raise RuntimeError("Public round did not settle within 20 minutes")
    if os.getenv("AUTO_CAPTURE"):
        Path(os.environ["AUTO_CAPTURE"]).write_text(page.evaluate("k=>localStorage.getItem(k)",key), encoding="utf-8")
    page.locator("#coverageDetails summary").click()
    page.screenshot(path=str(root/"preview"/"public-scan.png"),full_page=True)
    print(json.dumps({"round":final,"http":[[*k,n] for k,n in sorted(endpoints.items())],"denied":[[*k,n] for k,n in sorted(denied.items())]},ensure_ascii=False),flush=True)
    if not final["complete"]:
        raise SystemExit(1)
    coverage=final["coverage"]
    assert coverage["batchChecked"]==final["total"] and coverage["fullDone"]<=coverage["batchPassed"]
    assert coverage["fullDone"]+sum(coverage["reasons"].values())==coverage["discovered"]
    page.context.close()
