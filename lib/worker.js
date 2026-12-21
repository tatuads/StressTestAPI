// Worker de disparo: cada thread dispara a sua fatia do TPS (modelo aberto), mede a latencia
// e devolve resultados compactos em lotes ao processo principal, que agrega tudo.
// Necessario porque o TLS do HTTPS consome ~1 nucleo a cada ~1000 req/s.
import { parentPort, workerData } from 'node:worker_threads';
import http from 'node:http';
import https from 'node:https';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { matchFunctionalRule } from './apis.js';
import { compileApi } from './request.js';
import { compileChecks, CHECK_MAX_BODY } from './checks.js';

const { plan, pools, index: W, count: K, maxInFlight } = workerData;
// Credencial de cada API: headers e query aplicados em cada requisicao e opcoes de mTLS.
// Os segredos ficam so na memoria desta thread, enquanto o teste roda.
const auth = {};
// Requisicao de cada API montada a partir da definicao do plano (lib/request.js)
const compiled = Object.fromEntries(plan.apis.map((a) => [a, compileApi(plan.apiDefs[a], { baseUrl: plan.baseUrl, columns: workerData.columns?.[a] || [] })]));
// Validacao da resposta de cada API (lib/checks.js); so le o corpo inteiro se alguma regra depende dele
const checks = Object.fromEntries(plan.apis.map((a) => [a, compileChecks(plan.apiDefs[a].checks, compiled[a].tpl)]));
// Ensaio: toda API vai para o mock local, mantendo path e query
const forceOrigin = plan.rehearsal ? plan.baseUrl : null;
// Um agente por protocolo e certificado de cliente (mTLS); APIs sem mTLS compartilham o mesmo agente
const agents = new Map();
const agentByApi = {};
function setAuth(api, m) {
  const qs = new URLSearchParams(m.query || {}).toString();
  auth[api] = { headers: m.headers || {}, qs };
}
function agentFor(api, isHttps) {
  const tls = isHttps ? workerData.auth?.[api]?.tls || null : null;
  const key = `${isHttps ? 's' : 'p'}|${tls ? JSON.stringify(tls) : ''}`;
  if (!agents.has(key)) {
    agents.set(key, new (isHttps ? https.Agent : http.Agent)({
      keepAlive: true, maxSockets: maxInFlight, maxFreeSockets: 2048, scheduling: 'lifo',
      // insecureTls so e usado pelo autoteste local (mock com certificado autoassinado); o servidor nunca o define
      rejectUnauthorized: plan.insecureTls !== true,
      ...(tls || {}),
    }));
  }
  return agents.get(key);
}
for (const [api, m] of Object.entries(workerData.auth || {})) setAuth(api, m);
for (const api of plan.apis) agentByApi[api] = { s: agentFor(api, true), p: agentFor(api, false) };
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();

let inflight = 0;
let stopRequested = false;
let sentBuf = {};   // api -> [enviados, ignorados]
let doneBuf = [];

function classify(status, text, api) {
  const c = plan.criteria;
  if (status < 200 || status >= 300) {
    const ri = matchFunctionalRule(c.functionalRules, api, status, text);
    if (ri >= 0) return ['functional', ri];
    if (status === 404 && c.count404AsSuccess) return ['functional', -2];
  }
  if (status >= 200 && status < 300) {
    const t = (text || '').trim();
    return [(t === '' || t === '[]' || t === '{}') ? 'ok_empty' : 'ok', -1];
  }
  if (status === 429) return ['throttled', -1];
  if (status >= 500) return ['s5xx', -1];
  return ['c4xx', -1];
}

function flush() {
  if (!doneBuf.length && !Object.keys(sentBuf).length) return;
  parentPort.postMessage({ type: 'batch', sent: sentBuf, done: doneBuf, inflight });
  sentBuf = {};
  doneBuf = [];
}
setInterval(flush, 50);

function fire(api, stageIdx) {
  const sb = sentBuf[api] || (sentBuf[api] = [0, 0]);
  sb[0]++;
  if (inflight >= maxInFlight) { sb[1]++; return; }
  const pool = pools[api];
  const x = Math.floor(Math.random() * pool.length);
  const req = compiled[api].build(pool[x]);
  const body = req.body;
  const au = auth[api] || { headers: {}, qs: '' };
  const headers = { Accept: 'application/json', 'User-Agent': 'StressTestAPI/1.0', ...req.headers, ...au.headers };
  if (forceOrigin) headers['X-StressTest-Api'] = api;
  if (body != null) headers['Content-Length'] = Buffer.byteLength(body);
  inflight++;
  const start = performance.now();
  let done = false;
  let timer = null;
  const finish = (status, cls, err, text, bytes = null, rule = -1, check = -1) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    inflight--;
    const ok = cls === 'ok' || cls === 'ok_empty' || cls === 'functional';
    doneBuf.push({
      a: api, g: stageIdx, s: status, c: cls, l: performance.now() - start, b: bytes, x, r: rule, v: check,
      w: Date.now(), e: err || null, t: (ok && cls !== 'functional') ? null : (err || text || '').replace(/\s+/g, ' ').slice(0, 300),
    });
    if (doneBuf.length >= 500) flush();
  };
  let rq;
  try {
    const url = forceOrigin ? forceOrigin + req.path : req.url;
    const target = url + (au.qs ? (url.includes('?') ? '&' : '?') + au.qs : '');
    const isHttps = target.startsWith('https:');
    rq = (isHttps ? https : http).request(target, { method: req.method, headers, agent: agentByApi[api][isHttps ? 's' : 'p'] }, (res) => {
      const chunks = [];
      let len = 0;
      const ck = checks[api];
      const cap = ck.needsBody ? CHECK_MAX_BODY : 4096;
      res.on('data', (c) => { if (len < cap) chunks.push(c); len += c.length; });
      res.on('end', () => {
        const full = Buffer.concat(chunks).toString('utf8');
        const text = full.length > 4096 ? full.slice(0, 4096) : full;
        const [cls, rule] = classify(res.statusCode, text, api);
        if (ck.count && (cls === 'ok' || cls === 'ok_empty')) {
          const f = ck.run(full, performance.now() - start, len > CHECK_MAX_BODY, pool[x]);
          if (f) return finish(res.statusCode, 'invalid', null, `[validação: ${f.msg}] ${text}`, len, -1, f.i);
        }
        finish(res.statusCode, cls, null, text, len, rule);
      });
      res.on('error', (e) => finish(0, 'net', e.code || e.message));
      res.on('close', () => finish(res.statusCode, 'net', 'resposta interrompida', null, len));
    });
  } catch (e) {
    finish(0, 'net', e.code || e.message);
    return;
  }
  timer = setTimeout(() => { const e = new Error('timeout'); e.code = 'TIMEOUT'; rq.destroy(e); }, plan.criteria.timeoutMs);
  rq.on('error', (e) => finish(0, e.code === 'TIMEOUT' ? 'timeout' : 'net', e.code || e.message));
  if (body != null) rq.write(body);
  rq.end();
}

// Este worker dispara as requisicoes de numero n (sequencia global do estagio) com n % K === W,
// o que divide o TPS exatamente entre os K workers.
function runStage(idx, tps, durationSec) {
  loopDelay.reset();
  const t0 = performance.now();
  const durMs = durationSec * 1000;
  const sent = Object.fromEntries(plan.apis.map((a) => [a, 0]));
  const mine = (n) => (n > W ? Math.floor((n - W - 1) / K) + 1 : 0);
  const tick = () => {
    if (stopRequested) return end();
    const el = performance.now() - t0;
    const due = mine(Math.floor((tps * Math.min(el, durMs)) / 1000));
    for (const a of plan.apis) {
      let n = due - sent[a];
      while (n-- > 0) { sent[a]++; fire(a, idx); }
    }
    if (el >= durMs) return end();
    setTimeout(tick, 2);
  };
  const end = () => {
    flush();
    parentPort.postMessage({ type: 'stageDone', idx, lagP99: Math.round(loopDelay.percentile(99) / 1e6), inflight });
  };
  tick();
}

parentPort.on('message', (m) => {
  if (m.type === 'stage') runStage(m.idx, m.tps, m.durationSec);
  else if (m.type === 'auth') setAuth(m.api, m.material);
  else if (m.type === 'stop') stopRequested = true;
  else if (m.type === 'flush') { flush(); parentPort.postMessage({ type: 'flushed', inflight }); }
  else if (m.type === 'close') { flush(); for (const a of agents.values()) a.destroy(); loopDelay.disable(); process.exit(0); }
});
parentPort.postMessage({ type: 'ready' });
