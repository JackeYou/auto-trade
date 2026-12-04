(() => {
  'use strict';
  let container=null,dialog=null,observer=null,config=null,key='',controller=null,timer=null,previous=null;
  const number=new Intl.NumberFormat('zh-CN',{maximumSignificantDigits:6});
  const fmt=n=>Number.isFinite(n)?number.format(n):'—';
  const pct=n=>Number.isFinite(n)?fmt(100*n)+'%':'—';
  const signed=n=>Number.isFinite(n)?(n>0?'+':'')+fmt(n):'—';
  function element(tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  }
  function notice(text,state){
    if(!container)return;
    container.dataset.state=state;
    let label=container.querySelector('.tr-live-status');
    if(!label){
      label=element('p','tr-live-status');
      label.setAttribute('role','status');container.prepend(label);
    }
    label.textContent=text;
  }
  function term(title,value,detail){
    const el=element('div','tr-live-term');
    el.append(element('span','tr-live-label',title),element('strong','tr-live-value',value),element('small','tr-live-detail',detail));
    return el;
  }
  function formulaStrip(f,a){
    const strip=element('div','tr-live-formula'),ma=f.maType.toUpperCase();
    const gap=Number.isFinite(f.fastValue)&&Number.isFinite(f.slowValue)?f.fastValue-f.slowValue:null;
    const moving=term(ma+' 均线差',signed(gap),ma+f.fast+' '+fmt(f.fastValue)+' − '+ma+f.slow+' '+fmt(f.slowValue));
    let trigger;
    if(f.triggerType==='channel'){
      trigger=term(f.breakout+' 根价格通道',fmt(f.close),'下沿 '+fmt(f.lower)+' · 上沿 '+fmt(f.upper));
      const position=element('progress','tr-live-range');
      position.max=1;
      if(f.upper>f.lower)position.value=Math.max(0,Math.min(1,(f.close-f.lower)/(f.upper-f.lower)));
      else if(Number.isFinite(f.upper))position.value=.5;
      position.setAttribute('aria-label','当前价格在通道中的位置');trigger.append(position);
    }else{
      trigger=term('ROC('+f.breakout+')',pct(f.roc),'现价 '+fmt(f.close)+' ÷ 前收 '+fmt(f.baseClose)+' − 1');
      if(Number.isFinite(f.roc)){
        const meter=element('meter','tr-live-range');meter.min=-.1;meter.max=.1;meter.value=f.roc;
        meter.setAttribute('aria-label','ROC 动量，刻度为正负 10%');trigger.append(meter);
      }
    }
    const comparison=(side,strength)=>pct(strength)+(window.TrendEngine.passesAgreement(a,side,f.minAgreement)?' ≥ ':' < ')+pct(f.minAgreement);
    const comparisonText=a.state==='unknown'?'等待至少两项观测':a.conflict?'多空投票冲突':
      '看涨 '+comparison(1,a.bull)+' · 看跌 '+comparison(-1,a.bear);
    const floor=term('一致度设底',pct(f.minAgreement),comparisonText);
    const stop=term('ATR 止损距',fmt(f.stopDistance),'ATR '+fmt(f.atr)+' × '+fmt(f.atrMultiple));
    strip.append(moving,trigger,floor,stop);return strip;
  }
  function agreementBar(a){
    const wrap=element('div','tr-live-agreement'),bar=element('div','tr-live-segments');
    const state={bull:'偏多',bear:'偏空',flat:'看平',conflict:'多空冲突',unknown:'观测不足'}[a.state];
    wrap.append(element('strong','tr-live-summary',state+' · 已观测 '+a.knownDimensions+' 维'));
    if(a.state==='unknown')return wrap;
    const parts=[['bull','看涨',a.bull],['flat','看平',a.flat],['bear','看跌',a.bear]];
    const labels=element('span','tr-live-legend',parts.map(([,label,n])=>label+' '+pct(n)).join(' · '));
    for(const [kind,,n] of parts){
      const seg=element('span','tr-live-segment '+kind);seg.style.width=100*n+'%';bar.append(seg);
    }
    bar.setAttribute('aria-hidden','true');wrap.append(labels,bar);
    wrap.append(element('small','tr-live-detail','净票 '+signed(a.sumScore)+' ÷ '+a.denominator+' × 波动系数 '+fmt(a.volatility.factor)));
    return wrap;
  }
  const measures={trend:['收阳占比',100,'%'],cvd:['净主动成交量',1,''],obi:['深度差',100,'%'],
    leverage:['OI 变化',100,'%'],fgi:['多空人数比',1,''],macro:['BTC 占比变化',1,' 个百分点']};
  function factorCard(d,last){
    const card=element('article','tr-live-factor'),[label,scale,unit]=measures[d.key];
    card.dataset.factor=d.key;card.dataset.status=d.status;card.dataset.score=String(d.score);
    const header=element('div','tr-live-factor-head');
    const vote=d.status==='missing'?'缺数据':d.score>0?'+1 多':d.score<0?'−1 空':'0 中性';
    header.append(element('span','tr-live-label',d.label),element('span','tr-live-vote',vote));card.append(header);
    if(Number.isFinite(d.value)){
      const current=element('strong','tr-live-value',fmt(d.value*scale)+unit);
      current.title=label;card.append(current);
      if(Number.isFinite(last?.value)){
        const change=(d.value-last.value)*scale;
        card.append(element('span','tr-live-delta',change===0?'→ 持平':(change>0?'↑ ':'↓ ')+fmt(Math.abs(change))+(unit==='%'?' 个百分点':unit)));
      }
    }
    card.append(element('small','tr-live-detail',d.detail));return card;
  }
  function render(data){
    const {formula,agreement}=data,title=element('div','tr-live-heading'),cards=element('div','tr-live-factors');
    title.append(element('strong','',config.asset.id+' · '+config.tf),element('span','','实时动态预览 · 新开仓信号按 K 线收盘确认'));
    for(const d of agreement.dimensions)cards.append(factorCard(d,previous?.agreement.dimensions.find(p=>p.key===d.key)));
    container.replaceChildren(title,formulaStrip(formula,agreement),agreementBar(agreement),cards);
    container.dataset.asset=data.assetId;container.dataset.period=data.period;
    container.dataset.asOf=String(data.asOf);container.dataset.state='ready';
    title.append(element('time','tr-live-time',new Date(data.asOf*1000).toLocaleTimeString('zh-CN',{hour12:false})));
    previous=data;
  }
  function stop(){
    clearTimeout(timer);timer=null;
    controller?.abort();controller=null;
  }
  const visible=()=>!!container&&!document.hidden&&(!dialog||dialog.open);
  function sync(){
    if(!visible()||!config){stop();return;}
    if(controller)return;
    const owned=controller=new AbortController(),subscription=key,c=config;
    const current=()=>visible()&&controller===owned&&key===subscription&&!owned.signal.aborted;
    async function tick(){
      if(!current())return;
      let delay=5000;
      try{
        const data=await window.TrendBridge.liveFactors(c.asset,c.tf,{...c.formula,atrMultiple:c.atrMultiple},owned.signal);
        if(current())render(data);
      }catch(error){
        if(!current())return;
        if(Number.isFinite(error.retryAt))delay=Math.max(delay,error.retryAt-Date.now());
        const reason=Number.isFinite(error.retryAt)?'行情接口限流':error.name==='AbortError'?'行情请求超时':error.message;
        notice('数据延迟 · '+(reason||'行情暂不可用'),'delayed');
      }finally{
        if(current())timer=setTimeout(tick,delay);
      }
    }
    tick();
  }
  function update(next){
    if(!container)return;
    try{
      if(!next?.asset?.id||!next.tf)throw Error('请选择标的和周期');
      const formula=window.TrendEngine.formulaOptionsFor(next.formula??{}),atrMultiple=next.atrMultiple??window.TrendEngine.defaults.atrMultiple;
      const hash=window.TrendEngine.configHashFor({...formula,assetId:next.asset.id,period:next.tf,atrMultiple});
      const updated=next.asset.id+'|'+next.tf+'|'+hash;
      if(updated!==key){
        stop();previous=null;key=updated;config={asset:next.asset,tf:next.tf,formula,atrMultiple};
        container.replaceChildren();delete container.dataset.asOf;
        container.dataset.asset=next.asset.id;container.dataset.period=next.tf;
        notice('正在读取 '+next.asset.id+' · '+next.tf+' 行情…','loading');
      }
      sync();
    }catch(error){
      stop();key='';config=null;previous=null;container.replaceChildren();delete container.dataset.asOf;
      notice(error.message,'invalid');
    }
  }
  const changed=event=>update(event.detail);
  function destroy(){
    stop();observer?.disconnect();observer=null;
    window.removeEventListener('trend-config-change',changed);document.removeEventListener('visibilitychange',sync);
    dialog?.removeEventListener('close',sync);
    container=null;dialog=null;config=null;previous=null;key='';
  }
  function mount(el){
    if(!el||el===container)return;
    destroy();container=el;dialog=el.closest('dialog');
    window.addEventListener('trend-config-change',changed);document.addEventListener('visibilitychange',sync);
    if(dialog){
      dialog.addEventListener('close',sync);
      observer=new MutationObserver(sync);observer.observe(dialog,{attributes:true,attributeFilter:['open']});
    }
  }
  window.TrendLive=Object.freeze({mount,update,destroy});
})();
