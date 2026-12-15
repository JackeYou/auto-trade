(function (root, factory) {
  const api = factory();
  if (typeof module === 'object') module.exports = api;
  root.AutoRuntime = api;
})(globalThis, function () {
  'use strict';
  const KEY = 'auto-trade:auto-portfolio:v1';
  class Desk {
    constructor({P, market, scanner, storage, locks, clock = () => Date.now()/1000, online = () => navigator.onLine, onChange = () => {}}) {
      Object.assign(this,{P,market,scanner,storage,locks,clock,online,onChange});
      this.book=P.create(); this.role='等待账本'; this.mode='stopped'; this.reason='启动后先核对持仓与全市场目录';
      this.lastSource=0; this.entryAfter=Infinity; this.nextScan=0; this.nextManage=0; this.progress=null;
      this.lastBeat=clock(); this.controller=new AbortController(); this.epoch=0; this.lockAbort=new AbortController();
      this.recovering=false; this.fatal=''; this.begin();
    }
    emit() { this.onChange(this); }
    read() {
      this.raw=this.storage.getItem(KEY);
      this.book=this.P.restore(this.raw);
      this.scanner.deferUntil(this.book.retryAt);
    }
    halt(err) {
      this.fatal='账本已停写 · '+err.message; this.mode='stopped'; this.reason=this.fatal;
      this.controller.abort(); this.epoch++; this.emit();
    }
    begin() {
      try { this.read(); } catch (e) { this.halt(e); return; }
      if (!this.locks?.request) { this.role='只读'; this.reason='当前环境无法取得单写锁，可使用体验回放'; this.emit(); return; }
      this.role='只读';
      this.locks.request(KEY,{mode:'exclusive',signal:this.lockAbort.signal},async () => {
        if (this.closed) return;
        try { this.read(); } catch(e) { this.halt(e); return; }
        this.role='主标签';
        this.reason=this.book.lots.some(this.P.outstanding)?'恢复账本，优先核对止损与资金费':'等待启动，未来的新收盘才可开仓';
        this.emit();
        await new Promise(resolve => {this.release=resolve; this.tick();});
      }).catch(e => { if (!this.closed) this.halt(e); });
    }
    externalChange() {
      if (this.role==='主标签' || this.fatal) return;
      try { this.read(); this.emit(); } catch(e) { this.halt(e); }
    }
    commit(change) {
      if (this.fatal || this.closed || this.role!=='主标签') return false;
      try {
        if (this.storage.getItem(KEY)!==this.raw) throw Error('检测到其他写入，保留磁盘上的记录');
        const draft=this.P.copy(this.book);
        change(draft); draft.revision++;
        const raw=JSON.stringify(draft);
        this.storage.setItem(KEY,raw);
        if(this.storage.getItem(KEY)!==raw)throw Error('写入后校验不一致');
        this.book=draft; this.raw=raw;
      } catch(e) { this.halt(e); return false; }
      this.emit(); return true;
    }
    save(prefs) {
      const accepted=this.P.settings(prefs);
      if (this.commit(b => { b.prefs=accepted; this.P.checkDay(b,this.clock()); this.P.audit(b,this.clock(),'参数','已保存组合风险参数'); })) {
        this.invalidate(); this.nextScan=this.clock(); this.tick();
      }
    }
    invalidate() {
      this.controller.abort(); this.controller=new AbortController(); this.epoch++;
      this.entryAfter=this.clock(); this.nextManage=0;
    }
    start() {
      if (this.role!=='主标签' || this.fatal || this.mode==='running' || this.pendingEmergency() || this.P.dailyStatus(this.book,this.clock()).tripped) return;
      this.invalidate(); this.mode='running'; this.nextScan=this.clock();
      this.reason='优先核对持仓，再扫描已收盘行情';
      this.commit(b => {this.P.audit(b,this.clock(),'运行','启动或恢复，仅接收其后新收盘');if(b.emergency?.completedAt)b.emergency.resumedAt=this.clock();if(!b.curve.length)this.P.mark(b,this.clock());});
      this.emit(); this.tick();
    }
    pause() {
      if(this.mode!=='running' || this.fatal) return;
      this.mode='paused'; this.entryAfter=this.clock(); this.reason='暂停新增仓位，仍按分钟检查已有持仓';
      this.commit(b => this.P.audit(b,this.clock(),'运行','暂停新开仓，持仓保护继续'));
      this.emit();
    }
    pendingEmergency() { return !!this.book.emergency && !this.book.emergency.completedAt; }
    emergencyStop() {
      if(this.role!=='主标签' || this.fatal || this.pendingEmergency())return;
      this.invalidate();this.mode='stopped';this.nextScan=Infinity;
      this.reason='紧急停机，已禁止新开，正在核实各仓位的退出价格';
      if(this.commit(b=>this.P.requestEmergency(b,this.clock())))this.tick();
    }
    enforceDay() {
      if(this.mode==='running' && this.P.dailyStatus(this.book,this.clock()).tripped){
        this.mode='paused';this.entryAfter=this.clock();this.reason='日净亏损已熔断，持仓保护继续；下一 UTC 日可手动恢复';
      }
    }
    wake() {
      if (this.closed || this.fatal || this.role!=='主标签') return;
      this.invalidate(); this.lastBeat=this.clock(); this.reason=this.online()?'恢复连接，先补齐持仓保护和结算':'浏览器离线，等待恢复后补算';
      if(this.mode!=='stopped') this.nextScan=this.clock();
      this.emit(); this.tick();
    }
    close() { this.closed=true; this.controller.abort(); this.epoch++; this.lockAbort.abort(); this.release?.(); }
    current(epoch) { return !this.closed && !this.fatal && this.epoch===epoch && this.role==='主标签' && this.online(); }
    backedOff() { return Math.max(this.scanner.retryAt(),this.book.retryAt)>this.clock(); }
    saveBackoff() {
      const until=this.scanner.retryAt();
      if(until>this.book.retryAt) this.commit(b=>{b.retryAt=until;this.P.audit(b,this.clock(),'限流','退避至 '+new Date(until*1000).toISOString());});
    }
    tick() {
      if(this.closed || this.fatal || this.role!=='主标签') return;
      const at=this.clock(), gap=at-this.lastBeat; this.lastBeat=at;
      if(gap>35 || gap< -1) { this.wake(); return; }
      if(!this.online() || this.backedOff()) return;
      this.enforceDay();
      const holds=this.book.lots.some(this.P.outstanding);
      if((holds || this.mode!=='stopped') && at>=this.nextManage && !this.management) this.manage();
      if(this.mode!=='stopped' && at>=this.nextScan && !this.scanning && !this.management && !this.recovering) this.scan();
    }
    manage() {
      if(!this.management)this.management=this.manageOnce();
      return this.management;
    }
    async manageOnce() {
      const epoch=this.epoch, signal=this.controller.signal, P=this.P;
      this.recovering=true;
      const day=P.utcDay(this.clock());
      const work=this.book.lots.filter(l=>P.outstanding(l) || l.emergency&&!l.emergency.confirmedAt ||
        (this.book.dayRisk?.day!==day && P.needsDayMark(l,day)));
      this.nextManage=this.clock()+15;
      try {
        const t=await this.market.exchangeTime(signal);
        if(!this.current(epoch)) return;
        this.lastSource=t;
        let incomplete=false;
        if(work.length) {
          const directory=await this.scanner.discover(signal);
          if(!this.current(epoch)) return;
          const ids=new Set(directory.assets.map(a=>a.id)), cutoff=P.minuteAt(t);
          let exits=new Map();
          const closing=work.filter(l=>l.emergency && !l.emergency.confirmedAt && l.account.position);
          if(closing.length){
            try{exits=await this.market.exitQuotes(closing.map(l=>l.asset),signal);}
            catch(e){for(const l of closing)exits.set(l.asset.id,{error:e.message});}
          }
          for(const item of work) {
            if(!this.current(epoch) || this.backedOff()) return;
            const lot=P.copy(item);
            const events={events:[]};
            if(lot.account.position) {
              const why=!directory.complete?'合约目录不完整，待核挂牌状态':!ids.has(lot.asset.id)?'已不在交易目录，冻结新增风险并保留待核仓位':'';
              P.issue(events,lot,'listingIssue',why,t);
              if(P.minuteAt(lot.priceThrough)<cutoff) {
                try {
                  const data=await this.market.priceBatch(lot,cutoff,signal);
                  if(!data.bars.length) throw Error('未取得缺失区间的保护 K 线');
                  for(const bar of data.bars) { if(!lot.account.position) break; P.protect(events,lot,bar,data.partial); }
                  P.issue(events,lot,'priceIssue',data.incomplete&&lot.account.position?'已核对连续行情，后续分钟缺失，暂缓新增风险':'',t);
                } catch(e) { P.issue(events,lot,'priceIssue',e.message,t); }
              }
            }
            if(lot.emergency && !lot.emergency.confirmedAt){
              P.emergencyExit(events,lot,exits.get(lot.asset.id),this.clock());
              if(!lot.emergency.confirmedAt)incomplete=true;
            }
            const target=P.fundingTarget(lot);
            if(target>lot.fundingThrough && !this.backedOff()) {
              try {
                const {rows,through,following}=await this.market.fundingBatch(lot,target,signal);
                P.settle(lot,rows,through,following); P.issue(events,lot,'fundingIssue','',t);
              } catch(e) { P.issue(events,lot,'fundingIssue',e.message,t); }
            }
            if(this.book.dayRisk?.day!==day && P.needsDayMark(lot,day)){
              try{lot.dayMark=await this.market.midnightMark(lot,day,signal);delete lot.dayIssue;}
              catch(e){if(lot.dayIssue!==e.message)P.audit(events,t,'日初估值待核',e.message,lot.asset.id);lot.dayIssue=e.message;incomplete=true;}
            }
            if(!this.current(epoch)) return;
            if(lot.account.position && P.minuteAt(lot.priceThrough)<cutoff || lot.fundingThrough<target) incomplete=true;
            if(JSON.stringify(lot)!==JSON.stringify(item)) {
              if(!this.commit(b=>{
                b.lots[b.lots.findIndex(l=>l.id===lot.id)]=lot;
                b.events.push(...events.events); P.mark(b,this.clock());P.finishEmergency(b,this.clock());
              })) return;
            }
          }
        }
        this.managementError='';
        this.enforceDay();
        const issues=P.blockers(this.book);
        this.recovering=incomplete || issues.length>0;
        this.nextManage=work.length ? Math.min(P.minuteAt(t)+62,this.clock()+(incomplete&&!issues.length?1:issues.length?20:65)) : this.clock()+60;
        if(this.pendingEmergency())this.reason='紧急全平待处理 · '+(this.book.lots.find(l=>l.emergency&&!l.emergency.confirmedAt)?.emergency.reason||'等待有效报价');
        else if(this.book.emergency?.completedAt && !this.book.emergency.resumedAt && this.mode==='stopped')this.reason='紧急停机，所有目标仓位已核实退出';
        else if(this.recovering) this.reason=issues[0] || '正在分批补算漏掉的保护分钟，暂缓新开';
        else if(this.mode==='stopped' && work.length) this.reason='新开仓已停，已核对持仓保护与资金费';
      } catch(e) {
        if(this.current(epoch)) { this.managementError=e.message; this.reason='无法核对行情 · '+e.message; this.recovering=true; }
      } finally {
        this.management=false; this.saveBackoff(); this.emit();
        if(this.current(epoch) && !this.recovering && this.mode!=='stopped' && this.clock()>=this.nextScan && !this.scanning && !this.backedOff()) this.scan();
      }
    }
    async scan() {
      const epoch=this.epoch, signal=this.controller.signal, P=this.P;
      const at=this.clock(), bucket=P.roundAt(at);
      this.nextScan=bucket+3600+1;
      if(this.book.lastRound>=bucket) { this.reason=this.mode==='paused'?'已暂停新开仓，持仓保护继续':'本轮收盘已处理，等待下一根 1 小时 K 线'; this.emit(); return; }
      this.scanning=true; this.progress={phase:'discovering',scanned:0,total:0,failed:0,rows:[]}; this.emit();
      try {
        const result=await this.scanner.scan({tf:'1h',count:1100,options:P.strategy(this.book.prefs),allLinear:true,batchScreen:{maxSpread:this.book.prefs.maxSpread/100}},{
          signal,onProgress:s=>{if(this.current(epoch)){this.progress=s;this.emit();}}
        });
        if(!this.current(epoch)) return;
        // Newly opened risk must use a complete, current round, after position protection.
        let tapes=new Map();
        const eligible=result.rows.filter(r=>r.status==='candidate');
        if(P.complete(result) && eligible.length && this.mode==='running' && bucket>this.entryAfter && this.clock()-bucket<=P.SIGNAL_WINDOW) {
          await this.manage();
          if(!this.current(epoch))return;
          if(!this.recovering && this.mode==='running' && !this.backedOff()){
            try { tapes=await this.market.entryTapes(eligible.map(r=>r.asset),signal); }
            catch(e) { for(const row of eligible)tapes.set(row.asset.id,{error:e.message}); }
          }
        }
        if(!this.current(epoch)) return;
        const time=this.clock();
        if(time-this.lastBeat>35){this.wake();return;}
        const behind=this.book.lots.some(l=>P.outstanding(l) && ((l.account.position && P.minuteAt(l.priceThrough)<P.minuteAt(time)) || l.fundingThrough<P.fundingTarget(l)));
        const barrier=this.backedOff()?'交易所限流，暂停新开':this.recovering || this.management || behind?'持仓保护或资金费尚未补齐':
          !this.lastSource || time-this.lastSource>125 || Math.abs(result.asOf-at)>45?'行情时钟异常或过期':'';
        if(this.commit(b=>P.applyRound(b,result,tapes,{now:time,allowEntries:this.mode==='running',entryAfter:this.entryAfter,barrier}))) {
          this.enforceDay();
          const r=this.book.round;
          this.reason=!r.complete?(r.error||r.failures[0]?.reason||'覆盖未完成，本轮禁止新开'):this.mode==='paused'?'暂停新开仓，现有仓位继续保护':
            r.rows.find(x=>x.result==='入选')?.resultReason || r.rows.find(x=>x.resultReason)?.resultReason || '本轮没有达到开仓门槛的收盘信号';
          if(!r.complete) this.nextScan=Math.min(this.nextScan,time+90);
          if(r.rows.some(x=>x.result==='入选')) this.nextManage=0;
        }
      } catch(e) {
        if(this.current(epoch)) { this.reason='本轮中断，禁止新开 · '+e.message; this.nextScan=Math.min(this.nextScan,this.clock()+90); }
      } finally {
        this.scanning=false; this.progress=null; this.saveBackoff(); this.emit();
      }
    }
  }
  return {Desk,KEY};
});
