'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

function bundle(name) {
  const scripts = [];
  const read = file => fs.readFileSync(path.join(root,file), 'utf8');
  const html = read(name)
    .replace(/<link rel="stylesheet" href="\.\/([\w.-]+\.css)(?:\?[^"]*)?">/g, (_,file) => '<style>'+read(file)+'</style>')
    .replace(/<script defer src="\.\/([\w.-]+\.js)(?:\?[^"]*)?"><\/script>/g, (_,file) => {
      scripts.push('<script>'+read(file).replace(/<\/script/gi, '<\\/script')+'</script>');
      return '';
    })
    .replaceAll('href="./index.html"', 'href="?view=market"')
    .replaceAll('href="./auto.html"', 'href="?view=auto"')
    .replace('</body>', () => scripts.join('\n')+'\n</body>');
  return Buffer.from(html).toString('base64');
}

const target = path.join(root,'preview','auto-trade.html');
fs.mkdirSync(path.dirname(target),{recursive:true});
// Each route gets its own document in the same top-level origin. The inactive
// page never runs network requests or starts another writer.
fs.writeFileSync(target, `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>自动交易工作台 · auto-trade</title>
<body><noscript>请启用 JavaScript 以使用本地交易工作台。</noscript>
<script type="application/octet-stream" id="auto">${bundle('auto.html')}</script>
<script type="application/octet-stream" id="market">${bundle('index.html')}</script>
<script>
addEventListener('DOMContentLoaded', function () {
  const route = new URLSearchParams(location.search).get('view') === 'market' ? 'market' : 'auto';
  const bytes = Uint8Array.from(atob(document.getElementById(route).textContent.trim()), c => c.charCodeAt(0));
  const html = new TextDecoder().decode(bytes);
  setTimeout(function () { document.open(); document.write(html); document.close(); }, 0);
}, {once:true});
</script></body></html>`);
console.log(target);
