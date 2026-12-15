"""Real Chromium acceptance for the offline deliverable and the public-feed recovery path."""
import csv
import io
import json
import os
import shutil
import subprocess
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
KEY = "auto-trade:auto-portfolio:v1"
OLD = "candledesk-v1:paper-trading"


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def ready(page):
    expect(page.locator("#operate")).to_be_enabled(timeout=10000)


def offline_preview(browser, url, mobile):
    size = {"width": 390, "height": 844} if mobile else {"width": 1440, "height": 960}
    context = browser.new_context(viewport=size, is_mobile=mobile, has_touch=mobile, device_scale_factor=2 if mobile else 1)
    page = context.new_page()
    errors, remote = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: remote.append(r.url) if r.url.startswith("http") else None)
    context.set_offline(True)
    page.goto(url)
    ready(page)
    expect(page.locator("#stateLabel")).to_have_text("已停机 · 浏览器离线")
    page.evaluate("(k)=>localStorage.setItem(k,'retained-legacy-ledger')", OLD)
    page.locator("#experience").click()
    expect(page.locator("#stateLabel")).to_have_text("跳空止损已入账", timeout=15000)
    assert page.locator(".record").count() >= 4
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    preview_name = "mobile" if mobile else "desktop"
    page.screenshot(path=str(ROOT / "preview" / (preview_name+".png")), full_page=True, animations="disabled")
    assert not remote, f"Offline replay requested {remote}"

    page.locator('#records button[data-id*="BTCUSDC"]').click()
    page.locator("#detail [data-jump=trades]").click()
    for name in ["参考价毛盈亏", "手续费", "滑点", "资金费支出", "净盈亏", "已核对"]:
        expect(page.locator("#detail")).to_contain_text(name)
    page.locator("#detail summary").click()
    expect(page.locator("#detail details")).to_contain_text("USDT")
    with page.expect_download() as dl:
        page.locator("#exportCsv").click()
    data = list(csv.DictReader(io.StringIO(dl.value.path().read_text(encoding="utf-8-sig"))))
    assert len(data) == 1 and data[0]["模式"] == "固定数据体验回放"
    row = data[0]
    net = float(row["毛盈亏USDT"]) - sum(float(row[k]) for k in ["手续费USDT","滑点USDT","价差USDT","资金费支出USDT"])
    assert abs(net - float(row["净盈亏USDT"])) < 1e-7
    with page.expect_download() as dl:
        page.locator("#exportJson").click()
    exported = json.loads(dl.value.path().read_text())
    assert exported["book"]["mode"] == "replay" and len(exported["book"]["lots"]) == 3
    assert exported["schema"]==2 and len(exported["fills"])==4 and len(exported["roundTrips"])==1
    ids={i["id"] for i in exported["orderIntents"]}
    assert all(f["intentId"] in ids for f in exported["fills"])
    assert all(len(d["factors"])==6 for d in exported["decisions"])
    page.locator("#detail [data-jump=candidates]").click()
    expect(page.locator("#detail")).to_contain_text("BTCUSDC")
    page.locator("#coverageDetails summary").click()
    expect(page.locator("#omissions")).to_contain_text("买卖点差超限 1")
    expect(page.locator("#coverage")).to_contain_text("实际精算4")
    page.locator("#coverageDetails summary").click()
    page.locator('[data-stage="3"]').click()
    expect(page.locator("#detail")).to_contain_text("已暂停新开仓")
    page.locator('[data-tab="positions"]').click()
    expect(page.locator("#detail")).to_contain_text("保护止损价")
    symbol=page.locator("#detail .detail-title b").inner_text()
    with context.expect_page() as opened:
        page.locator("#detail .trend-link").click()
    trend=opened.value
    expect(trend.locator("#trendDialog")).to_be_visible()
    expect(trend.locator("#trAsset")).to_have_value("UM:"+symbol)
    expect(trend.locator("#trPeriod")).to_have_value("1h")
    expect(trend.locator("#trTabBacktest")).to_have_attribute("aria-selected","true")
    trend.close()
    page.locator('[data-stage="2"]').click()
    page.locator("#emergency").click()
    page.locator("#cancelEmergency").click()
    expect(page.locator("#slotCount")).to_have_text("3 / 3")
    page.locator("#emergency").click()
    page.locator("#confirmEmergency").click()
    expect(page.locator("#stateLabel")).to_have_text("紧急全平待处理")
    expect(page.locator("#slotCount")).to_have_text("1 / 3")
    expect(page.locator("#reason")).to_contain_text("固定场景缺少退出盘口")
    with page.expect_download() as dl:
        page.locator("#exportJson").click()
    waiting=json.loads(dl.value.path().read_text())
    pending=[i for i in waiting["orderIntents"] if i["status"]=="pending"]
    assert len(pending)==1 and not pending[0]["fillIds"] and len(waiting["roundTrips"])==2
    page.locator("#emergency").click()
    page.locator("#confirmEmergency").click()
    expect(page.locator("#slotCount")).to_have_text("0 / 3")
    expect(page.locator("#stateLabel")).to_have_text("紧急停机 · 已全部核实退出")
    page.locator("#experience").click()
    expect(page.locator("#equity")).to_have_text("10,000.00")
    assert page.evaluate("k=>localStorage.getItem(k)", KEY) is None
    assert page.evaluate("k=>localStorage.getItem(k)", OLD) == "retained-legacy-ledger"
    page.locator("#openRisk").click()
    page.locator('[name="slots"]').fill("2")
    page.locator("#saveRisk").click()
    expect(page.locator("#slotCount")).to_have_text("0 / 2")
    page.locator(".return").click()
    expect(page.locator("#canvas")).to_be_visible()
    assert page.locator("#watch").count() == 1
    page.locator("#trendOpen").click()
    expect(page.locator("#trTabBacktest")).to_be_visible()
    page.locator("#trTabPaper").click()
    expect(page.locator("#trPaperPanel")).to_be_visible()
    page.keyboard.press("Escape")
    page.get_by_role("link", name="自动交易", exact=True).click()
    ready(page)
    assert page.evaluate("k=>localStorage.getItem(k)", OLD) == "retained-legacy-ledger"
    assert not errors, errors
    print(f"{preview_name}: isolated local file, offline auto-play, linked views, exact CSV/JSON, parameters, original navigation passed",flush=True)
    context.close()


def initial_position():
    script = """const P=require('./auto-portfolio'),R=require('./auto-replay'),s=R.create({...P.defaults,slots:1});
    R.next(s);R.next(s);const b=s.book,lot=b.lots[0],p=lot.account.position;
    // Restore the actual opening fill before any of the later fixture minutes.
    const a=lot.account;a.lastQuoteTime=p.entryTime;a.updatedAt=p.entryTime;a.lastPrice=p.entryMid;
    a.unrealized=p.side*p.quantity*(p.entryMid-p.entryPrice);a.equity=a.balance+a.unrealized;
    p.stop=lot.initialStop;p.closedExtreme=p.entryPrice;p.trailAsOf=R.START;
    lot.priceThrough=p.entryTime;lot.fundingThrough=p.entryTime;lot.nextFunding=R.START+60;lot.settlements=[];
    b.mode='live';b.curve=[];b.lastRound=R.START;b.revision=1;P.mark(b,p.entryTime);
    console.log(JSON.stringify(b));"""
    return json.loads(subprocess.check_output(["node","-e",script], cwd=ROOT))


def recovery(browser, origin):
    context = browser.new_context(viewport={"width":1100,"height":850})
    book = initial_position()
    opened = book["lots"][0]
    position, asset = opened["account"]["position"], opened["asset"]
    start = int(position["entryTime"]) - 1
    clock = {"ms":(start+5)*1000}
    seeds = json.dumps({"raw":json.dumps(book),"clock":clock["ms"],"key":KEY,"old":OLD})
    context.add_init_script("""(() => {
      const x = %s;
      if (!localStorage.getItem(x.key)) {localStorage.setItem(x.key,x.raw);localStorage.setItem(x.old,'preserved');}
      Date.now=()=>Number(localStorage.getItem('test-clock')||x.clock);
    })();""" % seeds)
    paths = []
    def public_feed(route):
        url=urlparse(route.request.url)
        name=url.path.split("/")[-1]
        query=parse_qs(url.query)
        paths.append(name)
        if name=="time":
            body={"serverTime":clock["ms"]}
        elif name=="exchangeInfo":
            body={"symbols":[] if url.hostname.startswith("dapi") else [dict(symbol=asset["symbol"],baseAsset=asset["base"],quoteAsset=asset["quote"],marginAsset=asset["quote"],contractType="PERPETUAL",status="TRADING")]}
        elif name=="klines" and query.get("interval")==["1m"]:
            body=[]
            for bar in range(int(query["startTime"][0]),int(query["endTime"][0])+1,60000):
                p=position["entryPrice"] if bar<((start+120)*1000) else position["stop"]*(1-position["side"]*.01)
                body.append([bar,p,p,p,p,10,bar+59999,0,1,3])
        elif name=="fundingRate":
            due=(start+60)*1000
            body=[dict(symbol=asset["symbol"],fundingTime=due,fundingRate="0.0001",markPrice=str(position["entryPrice"]))] if int(query["startTime"][0])<=due<=int(query["endTime"][0]) else []
        else:
            body=[]
        route.fulfill(status=200,json=body,headers={"Access-Control-Allow-Origin":"*"})
    context.route("https://*.binance.com/**", public_feed)
    page=context.new_page()
    page.goto(origin+"/auto.html")
    ready(page)
    follower=context.new_page()
    follower.goto(origin+"/auto.html")
    expect(follower.locator("#writer")).to_have_text("只读")
    expect(follower.locator("#operate")).to_be_disabled()
    page.locator("#operate").click()
    expect(page.locator("#operate")).to_have_text("暂停新开仓")
    page.locator("#operate").click()
    expect(page.locator("#operate")).to_have_text("恢复自动模拟")
    page.locator("#operate").click()
    expect(page.locator("#operate")).to_have_text("暂停新开仓")
    page.locator("#operate").click()
    context.set_offline(True)
    expect(page.locator("#stateLabel")).to_contain_text("离线")
    clock["ms"]=(start+185)*1000
    page.evaluate("t=>localStorage.setItem('test-clock',t)", str(clock["ms"]))
    context.set_offline(False)
    page.wait_for_function("k=>JSON.parse(localStorage.getItem(k)).lots[0].account.trades.length===1 && JSON.parse(localStorage.getItem(k)).lots[0].settlements.length===1",arg=KEY,timeout=18000)
    restored=page.evaluate("k=>JSON.parse(localStorage.getItem(k))",KEY)
    lot=restored["lots"][0]
    assert lot["account"]["position"] is None and len(lot["account"]["orders"])==2 and len(lot["settlements"])==1
    assert lot["account"]["trades"][0]["exitTime"]==start+120 and "跳空" in lot["account"]["trades"][0]["exitReason"]
    assert set(["exchangeInfo","klines","fundingRate"]).issubset(paths)
    expect(follower.locator("#slotCount")).to_have_text("0 / 1")
    follower.close()
    page.reload()
    ready(page)
    expect(page.locator("#stateLabel")).to_have_text("已停机")
    assert page.evaluate("k=>JSON.parse(localStorage.getItem(k))",KEY)==restored
    assert page.evaluate("k=>localStorage.getItem(k)",OLD)=="preserved"
    page.evaluate("""k=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){
        if(key===k)throw new DOMException('模拟配额已满','QuotaExceededError');return set.call(this,key,value);};}""",KEY)
    page.locator("#operate").click()
    expect(page.locator("#stateLabel")).to_have_text("停写保护")
    expect(page.locator("#operate")).to_be_disabled()
    assert page.evaluate("k=>JSON.parse(localStorage.getItem(k))",KEY)==restored
    print("live controller: two-tab writer, pause/resume, offline gap plus signed funding, refresh idempotence, quota halt passed",flush=True)
    context.close()
    circuit=browser.new_context()
    circuit.add_init_script("""(() => {const key=%s; if(!localStorage.getItem(key))localStorage.setItem(key,%s);
      Date.now=()=>%d;})();""" % (json.dumps(KEY),json.dumps(json.dumps(restored)),clock["ms"]))
    check=circuit.new_page()
    check.goto(origin+"/auto.html")
    ready(check)
    check.locator("#openRisk").click()
    check.locator('[name="dayLoss"]').fill("0.1")
    check.locator("#saveRisk").click()
    expect(check.locator("#stateLabel")).to_have_text("日净亏损熔断")
    expect(check.locator("#operate")).to_be_disabled()
    check.reload()
    expect(check.locator("#stateLabel")).to_have_text("日净亏损熔断")
    expect(check.locator("#dayRisk")).to_contain_text("0.1%")
    assert check.evaluate("k=>JSON.parse(localStorage.getItem(k)).lots[0].account.orders.length",KEY)==2
    circuit.close()
    print("daily circuit: loss including actual simulated fees and funding latches across browser reload",flush=True)


def emergency_browser(browser,origin):
    b=initial_position()
    lot=b["lots"][0]
    at=int(lot["account"]["position"]["entryTime"])+5
    context=browser.new_context()
    context.add_init_script("""(() => {const k=%s; if(!localStorage.getItem(k)){localStorage.setItem(k,%s);localStorage.setItem(%s,'original');}
      Date.now=()=>Number(localStorage.getItem('clock')||%d);})();""" % (json.dumps(KEY),json.dumps(json.dumps(b)),json.dumps(OLD),at*1000))
    good=False
    def feed(route):
        path=route.request.url.split('?')[0]
        symbol=lot['asset']['symbol']
        if path.endswith('/time'): data={'serverTime':at*1000}
        elif path.endswith('/exchangeInfo'): data={'symbols':[] if 'dapi.' in path else [dict(symbol=symbol,baseAsset=lot['asset']['base'],quoteAsset=lot['asset']['quote'],marginAsset=lot['asset']['quote'],contractType='PERPETUAL',status='TRADING')]}
        elif path.endswith('bookTicker'):
            mid=lot['account']['position']['entryPrice']
            data={'symbol':symbol,'time':at*1000,'bidPrice':mid if good else 0,'askPrice':mid*1.0001}
        elif path.endswith('premiumIndex'): data={'symbol':symbol,'time':at*1000,'markPrice':lot['account']['position']['entryPrice']}
        else: data=[]
        route.fulfill(status=200,json=data,headers={'Access-Control-Allow-Origin':'*'})
    context.route('https://*.binance.com/**',feed)
    page=context.new_page()
    page.goto(origin+'/auto.html')
    ready(page)
    page.locator('#emergency').click()
    page.locator('#confirmEmergency').click()
    expect(page.locator('#reason')).to_contain_text('有效双边盘口')
    expect(page.locator('#slotCount')).to_have_text('1 / 1')
    page.reload()
    expect(page.locator('#stateLabel')).to_have_text('紧急全平待处理')
    expect(page.locator('#operate')).to_be_disabled()
    assert page.evaluate("k=>JSON.parse(localStorage.getItem(k)).lots[0].account.orders.length",KEY)==1
    good=True
    at+=4
    page.evaluate("t=>{localStorage.setItem('clock',t);dispatchEvent(new Event('online'));}",str(at*1000))
    expect(page.locator('#stateLabel')).to_have_text('紧急停机 · 已全部核实退出',timeout=12000)
    expect(page.locator('#slotCount')).to_have_text('0 / 1')
    assert page.evaluate("k=>JSON.parse(localStorage.getItem(k)).lots[0].account.orders.length",KEY)==2
    assert page.evaluate("k=>localStorage.getItem(k)",OLD)=='original'
    context.close()
    print("emergency stop: blocked immediately, missing price retained after reload, verified quote closed only the target account",flush=True)


if __name__=="__main__":
    subprocess.run(["node","scripts/build-auto-preview.cjs"],cwd=ROOT,check=True)
    handler=partial(Handler,directory=str(ROOT))
    server=ThreadingHTTPServer(("127.0.0.1",0),handler)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
            isolated=Path(temp)/"自动 模拟.html"
            shutil.copy(ROOT/"preview"/"auto-trade.html",isolated)
            mac="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
            executable=os.getenv("CHROME_BIN") or (mac if Path(mac).exists() else None)
            browser=pw.chromium.launch(executable_path=executable)
            offline_preview(browser,isolated.as_uri(),False)
            offline_preview(browser,isolated.as_uri(),True)
            recovery(browser,"http://127.0.0.1:"+str(server.server_port))
            emergency_browser(browser,"http://127.0.0.1:"+str(server.server_port))
    finally:
        server.shutdown()
