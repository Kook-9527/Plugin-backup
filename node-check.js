/**
 * Sub-Store Mihomo 节点测活 · Kook-9527
 * 每次生成订阅使用 Docker 内置 HTTP META 临时 Mihomo 实例。
 * 参数 timeout：节点请求延迟上限（毫秒），未填写或留空默认 500。
 * 不缓存、不改节点名、不改变顺序、不切换 Nikki 当前策略。
 */
async function operator(proxies = [], targetPlatform, env) {
  const $ = $substore;
  const api = 'http://127.0.0.1:9876';
  const url = 'http://www.apple.com/library/test/success.html';
  const supplied = typeof $arguments !== 'undefined' ? $arguments.timeout : undefined;
  const limit = supplied === undefined || supplied === null || String(supplied).trim() === '' ? 500 : Number(supplied);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30000) throw new Error('timeout 必须为 1–30000 毫秒的整数');
  const concurrency = 6;
  if (!proxies.length) return [];
  const nodes = [];
  for (let index = 0; index < proxies.length; index++) {
    try {
      const node = ProxyUtils.produce([{ ...proxies[index] }], 'ClashMeta', 'internal', {'include-unsupported-proxy': true})?.[0];
      if (!node || !node.server || !node.port || ['direct','reject','compatible'].includes(String(node.type).toLowerCase())) continue;
      const config = Object.fromEntries(Object.entries(node).filter(([k]) => !k.startsWith('_')));
      // Each independent upstream gets a unique temporary name. Don't silently bypass chained nodes.
      if (config['dialer-proxy']) continue;
      config.name = 'probe-' + index;
      nodes.push({index,config});
    } catch (_) {}
  }
  if (!nodes.length) { $.info('[Mihomo测活] 没有可测试节点'); return []; }
  // Local control requests have their own deadline; not subject to the 500ms proxy threshold.
  async function control(path, body) {
    const res = await $.http.post({url:api+path, headers:{'Content-Type':'application/json'},body:JSON.stringify(body), timeout:15000});
    const status = Number(res.statusCode ?? res.status);
    if (status < 200 || status >= 300) throw new Error('本地测活服务请求失败 ('+status+')');
    return typeof res.body === 'string' ? JSON.parse(res.body) : res.body;
  }
  const valid = new Set();
  const measurements = [];
  let pid;
  let cursor = 0;
  try {
    const started = await control('/start',{proxies:nodes.map(n=>n.config),timeout:Math.max(30000,15000+Math.ceil(nodes.length/concurrency)*limit*3)});
    pid = Number(started?.pid);
    const ports = started?.ports;
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Array.isArray(ports) || ports.length !== nodes.length || !ports.every(p=>Number.isInteger(Number(p)) && Number(p)>0 && Number(p)<=65535)) throw new Error('Mihomo 临时核心启动失败');
    await $.wait(1200);
    async function check(i) {
      const start = Date.now();
      try {
        const response = await $.http.get({url,proxy:'http://127.0.0.1:'+ports[i],timeout:limit,headers:{'Cache-Control':'no-cache','Connection':'close'}});
        const delay = Date.now()-start;
        const status = Number(response.statusCode ?? response.status);
        // Validate the actual Apple success response, never count an unexpected redirect/error page.
        if (status === 200 && delay <= limit && /success/i.test(String(response.body||''))) {valid.add(nodes[i].index); measurements.push(delay);}
        $.info('[Mihomo测活] '+proxies[nodes[i].index].name+' '+delay+'ms '+(valid.has(nodes[i].index)?'通过':'剔除'));
      } catch (_) { $.info('[Mihomo测活] '+proxies[nodes[i].index].name+' 请求失败或超时，剔除'); }
    }
    async function worker(){while(cursor < nodes.length){const i=cursor++; await check(i);}}
    await Promise.all(Array.from({length:Math.min(concurrency,nodes.length)},worker));
    $.info('[Mihomo测活] '+valid.size+'/'+proxies.length+' 节点通过 '+limit+'ms 阈值；未测试、超时或异常均排除');
    return proxies.filter((_,i)=>valid.has(i));
  } finally {
    if (Number.isSafeInteger(pid) && pid>0) {
      try { await control('/stop',{pid:[pid]}); } catch (_) { $.info('[Mihomo测活] 临时核心将按超时自动退出'); }
    }
  }
}
