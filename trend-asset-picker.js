(() => {
  'use strict';

  const instances = new WeakMap();
  // Exchange directories supply base codes. Keep common Chinese names searchable
  // for spot pairs and their multiplier contracts even when the wire name is a code.
  const aliases = {
    BTC: '比特币 大饼', ETH: '以太坊 以太币', SOL: '索拉纳 索拉娜',
    PEPE: '佩佩蛙 佩佩币 青蛙币', SHIB: '柴犬币', DOGE: '狗狗币 狗币',
    BNB: '币安币', XRP: '瑞波币', ADA: '艾达币 卡尔达诺', LTC: '莱特币',
    AVAX: '雪崩', TRX: '波场', DOT: '波卡', BCH: '比特币现金', ETC: '以太经典'
  };
  const normalize = text => text.normalize('NFKC').toLowerCase();

  function describe(asset) {
    const symbol = asset.symbol || asset.id;
    const base = asset.base || symbol.replace(/USDT$/, '');
    const names = aliases[base] || aliases[base.replace(/^(?:1000000|1000)(?=[A-Z])/, '')] || '';
    const name = /\p{Script=Han}/u.test(asset.name || '') ? asset.name : names.split(' ')[0] || asset.name || '';
    const market = asset.kind ? '永续' : '现货';
    const subtitle = name && name !== base && name !== symbol ? name : '';
    const label = [symbol, subtitle, market].filter(Boolean).join(' · ');
    const keywords = normalize([asset.id, symbol, base, asset.name, names, market,
      asset.kind === 'um' ? 'U 本位 U本位 永续合约 futures perpetual perp' : asset.kind==='cm'?'币本位 反向 观察':'spot'].join(' '));
    return {asset, symbol, subtitle, market, label, keywords};
  }

  function mount(select) {
    if (instances.has(select)) return instances.get(select);
    const bridge = window.TrendBridge, selected = bridge.selected(), seed = bridge.assets();
    const preferred = select.value || (selected?.kind === 'um' ? selected.id : 'UM:BTCUSDT');
    const root = document.createElement('div');
    root.className = 'tr-asset-picker';
    root.innerHTML = `
      <input type="text" role="combobox" aria-autocomplete="list" aria-expanded="false"
        aria-haspopup="listbox" autocomplete="off" spellcheck="false" placeholder="搜索代码、中文名或市场">
      <div class="tr-asset-popup" hidden>
        <div class="tr-asset-markets" role="group" aria-label="筛选交易市场">
          <button type="button" data-market="" aria-pressed="true">全部</button>
          <button type="button" data-market="现货" aria-pressed="false">现货</button>
          <button type="button" data-market="永续" aria-pressed="false">永续</button>
        </div>
        <div class="tr-asset-feedback"><span role="status"></span><button type="button" class="tr-asset-retry" hidden>重试</button></div>
        <ul role="listbox" aria-label="交易标的"></ul>
      </div>`;
    const input = root.querySelector('input'), popup = root.querySelector('.tr-asset-popup');
    const list = root.querySelector('[role=listbox]'), status = root.querySelector('[role=status]');
    const filters = [...root.querySelectorAll('[data-market]')], retry = root.querySelector('.tr-asset-retry');
    input.id = select.id + 'Search';
    list.id = select.id + 'Listbox';
    input.setAttribute('aria-controls', list.id);
    select.hidden = true;
    select.after(root);

    let entries = new Map(), matches = [], active = -1, market = '', pending = null, state = 'idle';
    let directoryError = '';
    const current = () => entries.get(select.value);
    function highlight(index, scroll = false) {
      list.children[active]?.removeAttribute('data-active');
      active = index;
      const option = list.children[active];
      if (option) {
        option.dataset.active = '';
        input.setAttribute('aria-activedescendant', option.id);
        if (scroll) {
          if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
          else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
          }
        }
      } else input.removeAttribute('aria-activedescendant');
    }
    function render(activeId) {
      if (popup.hidden) return;
      const tokens = normalize(input.value).replace(/(现货|永续|合约)/g, ' $1 ').trim().split(/\s+/).filter(Boolean);
      matches = [...entries.values()].filter(row => (!market || row.market === market) && tokens.every(token => row.keywords.includes(token)));
      const options = document.createDocumentFragment();
      for (const [index, row] of matches.entries()) {
        const item = document.createElement('li'), symbol = document.createElement('strong'), badge = document.createElement('small');
        item.id = list.id + '-' + index;
        item.dataset.assetId = row.asset.id;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(row.asset.id === select.value));
        symbol.textContent = row.symbol;
        badge.textContent = row.market;
        item.append(symbol, document.createTextNode(row.subtitle), badge);
        options.append(item);
      }
      list.replaceChildren(options);
      highlight(matches.findIndex(row => row.asset.id === activeId));
      list.scrollTop = 0;
      retry.hidden = state !== 'error';
      if (state === 'loading') status.textContent = '正在加载现货与永续目录…';
      else if (state === 'error') status.textContent = directoryError + (entries.size ? '。可搜索已载入的标的。' : '。');
      else status.textContent = matches.length ? matches.length + ' 个交易标的' : entries.size ? '没有匹配的标的，请更换关键词或市场。' : '目录暂无交易标的。';
    }
    function openList() {
      if (!popup.hidden) return;
      popup.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      input.value = '';
      market = '';
      for (const button of filters) button.setAttribute('aria-pressed', String(!button.dataset.market));
      render(select.value);
      if (active >= 0) highlight(active, true);
    }
    function close() {
      popup.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      input.value = current()?.label || '';
    }
    function choose(id) {
      if (!entries.has(id)) return;
      const changed = select.value !== id;
      select.value = id;
      input.focus({preventScroll:true});
      close();
      if (changed) select.dispatchEvent(new Event('change', {bubbles:true}));
    }
    function install(assets, preferred) {
      const previous = current();
      entries = new Map(assets.map(asset => [asset.id, describe(asset)]));
      if (state === 'error' && previous && !entries.has(previous.asset.id)) entries.set(previous.asset.id, previous);
      const options = document.createDocumentFragment();
      for (const row of entries.values()) options.append(new Option(row.label, row.asset.id));
      select.replaceChildren(options);
      if (entries.has(preferred)) select.value = preferred;
      if (popup.hidden) close();
      else render(matches[active]?.asset.id);
    }
    function load() {
      if (pending) return pending;
      state = 'loading';
      render(matches[active]?.asset.id);
      pending = Promise.resolve().then(() => window.TrendBridge.loadAssets()).then(assets => {
        const selected = select.value;
        state = 'ready';
        install(assets, selected || preferred);
        if (select.value !== selected) select.dispatchEvent(new Event('change', {bubbles:true}));
        return assets;
      }).catch(error => {
        state = 'error';
        directoryError = error?.unavailable?.length ? error.message : '交易目录加载失败';
        const selected = select.value;
        install(error?.assets || window.TrendBridge.assets(), selected);
        if (select.value !== selected) select.dispatchEvent(new Event('change', {bubbles:true}));
        throw error;
      }).finally(() => { pending = null; });
      return pending;
    }
    input.addEventListener('focus', openList);
    input.addEventListener('click', openList);
    input.addEventListener('beforeinput', openList);
    input.addEventListener('input', () => {
      if (popup.hidden) {
        const query = input.value;
        openList();
        input.value = query;
      }
      render();
    });
    root.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && !popup.hidden) {
        event.preventDefault();
        event.stopPropagation();
        input.focus({preventScroll:true});
        close();
      } else if (event.target === input) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          openList();
          if (!matches.length) return;
          const index = event.key === 'ArrowDown' ? Math.min(active + 1, matches.length - 1)
            : active <= 0 ? matches.length - 1 : active - 1;
          highlight(index, true);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (popup.hidden) openList();
          else choose(matches[Math.max(0, active)]?.asset.id);
        }
      }
    });
    for (const button of filters) button.addEventListener('click', () => {
      market = button.dataset.market;
      for (const filter of filters) filter.setAttribute('aria-pressed', String(filter === button));
      render();
      input.focus({preventScroll:true});
    });
    retry.addEventListener('click', () => { input.focus({preventScroll:true}); load().catch(() => {}); });
    list.addEventListener('mousedown', event => event.preventDefault());
    list.addEventListener('click', event => choose(event.target.closest('[role=option]')?.dataset.assetId));
    root.addEventListener('focusout', event => { if (!root.contains(event.relatedTarget)) close(); });
    (select.closest('dialog') || document).addEventListener('pointerdown', event => {
      if (!popup.hidden && !root.contains(event.target)) close();
    });
    select.addEventListener('change', close);

    install(selected && !seed.some(asset => asset.id === selected.id) ? [selected, ...seed] : seed, preferred);
    const instance = Object.freeze({load, close, selectAsset:asset=>install([asset,...window.TrendBridge.assets()],asset.id), getAsset:() => current()?.asset});
    instances.set(select, instance);
    return instance;
  }
  window.TrendAssetPicker = Object.freeze({mount});
})();
