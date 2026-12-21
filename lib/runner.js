// Motor de carga: modelo aberto (taxa de chegada constante). As requisicoes sao disparadas
// no ritmo do TPS alvo independentemente do tempo de resposta, como acontece com usuarios reais.
import fs from 'node:fs';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { compileApi } from './request.js';
import { analyze, summarizeStage, rankInputs } from './analysis.js';

const CLASSES = ['ok', 'ok_empty', 'functional', 'invalid', 'c4xx', 'throttled', 's5xx', 'timeout', 'net'];
const SUCCESS = new Set(['ok', 'ok_empty', 'functional']);
// Faixas de latencia (ms) do mapa de calor por segundo; a ultima e aberta
export const HEAT_EDGES = [50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 5000, 7000, 10000, 15000, 20000, 30000];
// Histograma fino por estagio (100 ms ate 15 s) para detectar picos de retry do APIM (3s/6s/9s)
export const FINE_BIN_MS = 100;
export const FINE_BINS = 150;

function heatIdx(lat) {
  let i = 0;
  while (i < HEAT_EDGES.length && lat >= HEAT_EDGES[i]) i++;
  return i;
}

// Codigo de negocio do corpo (ex.: EC008) para agrupar erros/funcionais alem do status HTTP
export function businessCode(status, text) {
  if (!text) return null;
  const m = text.match(/\b([A-Z]{2,4}\d{3,4})\b/);
  if (m) return `${status} ${m[1]}`;
  try {
    const j = JSON.parse(text);
    for (const k of ['errorCode', 'code', 'message', 'reason']) {
      const v = j && j[k];
      if (v != null && v !== '' && String(v) !== String(status)) return `${status} ${String(v).slice(0, 40)}`;
    }
  } catch { /* nao JSON */ }
  return null;
}

function newApiStageStats() {
  return {
    sent: 0, skipped: 0, completed: 0, inflight: 0,
    classes: Object.fromEntries(CLASSES.map((c) => [c, 0])),
    codes: {},
    lat: [],
    latOk: [],
    fine: new Array(FINE_BINS + 1).fill(0),
    bytes: [],
  };
}

function newBucket(t) {
  return { t, sent: 0, done: 0, ok: 0, err: 0, throttled: 0, net: 0, auth: 0, lats: [], h: new Array(HEAT_EDGES.length + 1).fill(0) };
}

function pct(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function testId(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `T${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Limites e gateways no momento do teste: limite cadastrado em cada API (ou o antigo apim-limits.json)
// e os gateways das aplicacoes das APIs, com as APIs de cada um. APIs sem gateway ficam em noGateway.
function limitsSnapshot(plan, legacy) {
  const apis = {};
  const gateways = [];
  const noGateway = [];
  for (const a of plan.apis) {
    const def = plan.apiDefs[a] || {};
    const lim = def.limit || legacy?.apis?.[a] || null;
    if (lim) apis[a] = structuredClone(lim);
    const gw = def.gateway;
    if (!gw) { noGateway.push(a); continue; }
    const key = `${gw.kind}|${gw.name}`;
    let g = gateways.find((x) => x.key === key);
    if (!g) { g = { key, ...structuredClone(gw), apps: [], apis: [] }; gateways.push(g); }
    g.apis.push(a);
    if (def.app?.name && !g.apps.includes(def.app.name)) g.apps.push(def.app.name);
  }
  return { apis, gateways: gateways.map(({ key, ...g }) => g), noGateway };
}

export class Runner {
  // getData(apiDef): registros da fonte de dados da API ({ rows, columns, source: { id, name, file, sheet } })
  constructor({ testsDir, getData, getLimits }) {
    this.testsDir = testsDir;
    this.getData = getData;
    this.getLimits = getLimits;
    this.run = null;
    this.last = null;
  }

  isRunning() { return !!(this.run && !this.run.finished); }

  // auth: AuthSet (lib/auth.js) com a credencial de cada API do plano
  // ownsAuth: o runner descarta os segredos ao terminar (teste avulso); no roteiro quem descarta e o ScriptRunner
  async start(plan, auth, { ownsAuth = false } = {}) {
    if (this.isRunning()) throw new Error('Já existe um teste em execução.');
    // fonte de dados de cada API (lib/sources.js); uma API que nao usa dados nao precisa de fonte carregada
    const data = {};
    const columns = {};
    for (const a of plan.apis) {
      try { data[a] = this.getData(plan.apiDefs[a]); } catch (e) { data[a] = { error: e.message, rows: [], columns: [] }; }
      columns[a] = data[a].columns || [];
    }
    // cada API e compilada a partir da definicao gravada no plano (plan.apiDefs)
    const compiled = Object.fromEntries(plan.apis.map((a) => [a, compileApi(plan.apiDefs[a], { baseUrl: plan.baseUrl, columns: columns[a] })]));
    const pools = {};
    for (const a of plan.apis) {
      const c = compiled[a];
      const label = plan.apiDefs[a].label;
      if (c.errors.length) throw new Error(`API ${label}: ${c.errors[0]}`);
      if (!c.massaFields.length) { pools[a] = [{ line: null, cols: {} }]; continue; }
      const srcName = data[a].source?.name || 'fonte de dados';
      if (data[a].error) throw new Error(`API ${label}: ${srcName}: ${data[a].error}`);
      if (!data[a].rows?.length) throw new Error(`API ${label}: ${srcName} vazia ou não carregada (a API usa ${c.massaFields.join(', ')}).`);
      pools[a] = data[a].rows.filter((row) => c.hasField(row));
      if (!pools[a].length) throw new Error(`API ${label}: ${srcName} sem registros com ${c.massaFields.join(', ')} preenchidos.`);
    }
    if (!auth.covers(plan.apis)) throw new Error('Há API do teste sem credencial selecionada.');
    await auth.prepare();

    const id = testId();
    const csvPath = path.join(this.testsDir, `${id}.csv`);
    const csv = fs.createWriteStream(csvPath, { encoding: 'utf8' });
    csv.write('timestamp,elapsed_ms,stage,target_tps,api,http_status,class,latency_ms,response_bytes,input,error\n');

    const loopDelay = monitorEventLoopDelay({ resolution: 10 });
    loopDelay.enable();

    this.run = {
      id, plan, csv, csvPath, loopDelay, compiled,
      auth,
      ownsAuth,
      clientInfo: auth.clientInfo(),
      authInfo: Object.fromEntries(Object.entries(auth.info()).filter(([a]) => plan.apis.includes(a))),
      limitsSnapshot: limitsSnapshot(plan, this.getLimits()),
      massaInfo: {
        // resumo (testes antigos tinham um arquivo so) + a fonte de cada API
        file: [...new Set(plan.apis.filter((a) => compiled[a].massaFields.length).map((a) => data[a].source?.file).filter(Boolean).map((f) => path.basename(f)))].join(', ') || '-',
        rows: plan.apis.reduce((n, a) => n + (compiled[a].massaFields.length ? pools[a].length : 0), 0),
        rejected: 0,
        perApi: Object.fromEntries(plan.apis.map((a) => [a, compiled[a].massaFields.length ? pools[a].length : 0])),
        sources: Object.fromEntries(plan.apis.map((a) => [a, compiled[a].massaFields.length && data[a].source
          ? { id: data[a].source.id, name: data[a].source.name, file: path.basename(data[a].source.file || ''), sheet: data[a].source.sheet || '', rows: data[a].rows.length, usable: pools[a].length }
          : null])),
      },
      columns,
      // pool de sorteio por API: so registros com os campos que a API usa
      pools,
      startedAt: Date.now(),
      t0: performance.now(),
      stageIdx: -1,
      stages: plan.stages.map((s) => ({ ...s, apis: {}, startedAt: null, endedAt: null, loopDelayP99: null })),
      timeline: Object.fromEntries(plan.apis.map((a) => [a, []])),
      errorSamples: Object.fromEntries(plan.apis.map((a) => [a, {}])),
      functionalHits: Object.fromEntries(plan.apis.map((a) => [a, {}])),
      // respostas 2xx reprovadas na validacao, por indice da regra (plan.apiDefs[api].checks)
      checkHits: Object.fromEntries(plan.apis.map((a) => [a, {}])),
      // latencia e tamanho por endereco/externalId, para o ranking de consultas lentas
      inputs: Object.fromEntries(plan.apis.map((a) => [a, new Map()])),
      bizCodes: Object.fromEntries(plan.apis.map((a) => [a, {}])),
      events: [],
      eventSeen: new Set(),
      inflight: 0,
      workers: [],
      reqCache: Object.fromEntries(plan.apis.map((a) => [a, new Map()])),
      stopRequested: null,
      stopReason: null,
      status: 'running',
      finished: false,
    };
    await this.startWorkers();
    this.monitor = setInterval(() => this.onSecond(), 1000);
    this.loop().catch((e) => {
      this.run.status = 'error';
      this.run.stopReason = `Erro interno: ${e.message}`;
      this.finish();
    });
    return id;
  }

  // Numero de threads de disparo: ~250 req/s HTTPS por thread, limitado aos nucleos disponiveis.
  static workerCount(plan) {
    const peak = Math.max(...plan.stages.map((s) => s.tps)) * plan.apis.length;
    return Math.max(1, Math.min(Math.ceil(peak / 250), Math.max(1, os.cpus().length - 2), 16));
  }

  async startWorkers() {
    const r = this.run;
    const K = Runner.workerCount(r.plan);
    const authMat = Object.fromEntries(r.plan.apis.map((a) => [a, { ...r.auth.material(a), tls: r.auth.tls(a) }]));
    const ready = [];
    for (let i = 0; i < K; i++) {
      const w = new Worker(new URL('./worker.js', import.meta.url), {
        workerData: { plan: r.plan, pools: r.pools, index: i, count: K, maxInFlight: Math.ceil(r.plan.maxInFlight / K), auth: authMat, columns: r.columns },
      });
      const ws = { w, inflight: 0, waiters: [] };
      w.on('message', (m) => this.onWorkerMessage(ws, m));
      w.on('error', (e) => { if (!r.stopRequested) { r.stopRequested = `Erro interno no gerador: ${e.message}`; this.broadcast({ type: 'stop' }); } });
      ready.push(new Promise((ok) => ws.waiters.push({ type: 'ready', ok })));
      r.workers.push(ws);
    }
    await Promise.all(ready);
  }

  onWorkerMessage(ws, m) {
    if (m.type === 'batch') {
      this.onBatch(m);
      ws.inflight = m.inflight;
    } else if (m.inflight != null) ws.inflight = m.inflight;
    this.run.inflight = this.run.workers.reduce((s, x) => s + x.inflight, 0);
    ws.waiters = ws.waiters.filter((wt) => {
      if (wt.type !== m.type) return true;
      wt.ok(m);
      return false;
    });
  }

  waitWorkers(type, send) {
    return Promise.all(this.run.workers.map((ws) => new Promise((ok) => {
      ws.waiters.push({ type, ok });
      if (send) ws.w.postMessage(send);
    })));
  }

  broadcast(msg) {
    for (const ws of this.run?.workers || []) ws.w.postMessage(msg);
  }

  onBatch(m) {
    const r = this.run;
    for (const [api, [n, skipped]] of Object.entries(m.sent)) {
      const st = r.stages[r.stageIdx];
      const s = st?.apis[api];
      if (!s) continue;
      s.sent += n;
      s.skipped += skipped;
      this.bucket(api).sent += n;
    }
    for (const d of m.done) {
      const st = r.stages[d.g];
      if (!st?.apis[d.a]) continue;
      if (d.r !== -1) {
        const hits = r.functionalHits[d.a];
        hits[d.r] = (hits[d.r] || 0) + 1;
      }
      if (d.v != null && d.v !== -1) {
        const ch = r.checkHits[d.a];
        ch[d.v] = (ch[d.v] || 0) + 1;
      }
      const cache = r.reqCache[d.a];
      let req = cache.get(d.x);
      if (!req) {
        req = r.compiled[d.a].build(r.pools[d.a][d.x]);
        cache.set(d.x, req);
      }
      this.record(d.a, st, d.g, d.s, d.c, d.l, d.e, d.t, req, d.b, r.pools[d.a][d.x], d.w, d.v);
    }
  }

  // Marco na linha do tempo (primeira ocorrencia por API e tipo, inicio de estagio, aborto)
  event(api, type, text, when = Date.now()) {
    const r = this.run;
    const key = `${api}|${type}`;
    if (type !== 'stage' && r.eventSeen.has(key)) return;
    r.eventSeen.add(key);
    if (r.events.length < 200) r.events.push({ t: Math.round((when - r.startedAt) / 100) / 10, api, type, text });
  }

  stop(reason = 'Interrompido manualmente pelo usuário') {
    if (this.isRunning() && !this.run.stopRequested) {
      this.run.stopRequested = reason;
      this.event(null, 'stop', reason);
      this.broadcast({ type: 'stop' });
    }
  }

  async loop() {
    const r = this.run;
    const { criteria } = r.plan;
    for (let i = 0; i < r.stages.length; i++) {
      if (r.stopRequested) break;
      const st = r.stages[i];
      r.stageIdx = i;
      st.apis = Object.fromEntries(r.plan.apis.map((a) => [a, newApiStageStats()]));
      st.startedAt = Date.now();
      this.event(null, 'stage', st.label, st.startedAt);
      r.loopDelay.reset();
      const done = await this.waitWorkers('stageDone', { type: 'stage', idx: i, tps: st.tps, durationSec: st.durationSec });
      st.endedAt = Date.now();
      st.loopDelayP99 = Math.max(Math.round(r.loopDelay.percentile(99) / 1e6), ...done.map((d) => d.lagP99));

      // Parada antecipada na escada: avalia o estagio com o que ja respondeu.
      if (r.plan.mode === 'step' && criteria.stopOnFail && i < r.stages.length - 1) {
        await this.waitInflight(Math.min(criteria.timeoutMs, 5000));
        const failed = r.plan.apis.some((a) => !summarizeStage(st, a, criteria).pass);
        if (failed) {
          r.stopReason = `Escada interrompida: estágio de ${st.tps} TPS reprovado pelos critérios (próximos estágios não executados).`;
          break;
        }
      }
    }
    await this.waitInflight(r.plan.criteria.timeoutMs + 2000);
    await this.waitWorkers('flushed', { type: 'flush' });
    if (r.stopRequested) {
      r.status = 'stopped';
      r.stopReason = r.stopRequested;
    } else {
      r.status = 'completed';
    }
    this.finish();
  }

  waitInflight(maxMs) {
    const r = this.run;
    const until = Date.now() + maxMs;
    return new Promise((resolve) => {
      const check = () => {
        if (r.inflight <= 0 || Date.now() >= until) return resolve();
        setTimeout(check, 100);
      };
      check();
    });
  }

  bucket(api) {
    const r = this.run;
    const sec = Math.floor((Date.now() - r.startedAt) / 1000);
    const tl = r.timeline[api];
    let b = tl[tl.length - 1];
    if (!b || b.t !== sec) {
      // preenche segundos sem eventos para manter o eixo continuo
      const from = b ? b.t + 1 : 0;
      for (let t = from; t <= sec; t++) tl.push(newBucket(t));
      b = tl[tl.length - 1];
    }
    return b;
  }

  record(api, st, stageIdx, status, cls, lat, errMsg, text, req, bytes, row, when = Date.now(), checkIdx = -1) {
    const r = this.run;
    const s = st.apis[api];
    s.completed++;
    s.classes[cls]++;
    const codeKey = status ? (cls === 'functional' ? `${status} funcional` : cls === 'invalid' ? `${status} inválida` : String(status)) : (cls === 'timeout' ? 'TIMEOUT' : `ERRO ${errMsg}`);
    s.codes[codeKey] = (s.codes[codeKey] || 0) + 1;
    s.lat.push(lat);
    s.fine[Math.min(FINE_BINS, Math.floor(lat / FINE_BIN_MS))]++;
    const ok = SUCCESS.has(cls);
    // resposta invalida (validacao) tem achado proprio na analise, por regra (checkHits)
    if (cls !== 'ok' && cls !== 'ok_empty' && cls !== 'invalid') {
      const bc = businessCode(status, text) || codeKey;
      const bz = r.bizCodes[api];
      if (bz[bc] || Object.keys(bz).length < 60) bz[bc] = (bz[bc] || 0) + 1;
    }
    if (!ok) {
      const kind = cls === 'throttled' ? 'first_429' : cls === 's5xx' ? 'first_5xx' : cls === 'timeout' ? 'first_timeout' : cls === 'net' ? 'first_net' : cls === 'invalid' ? 'first_invalid' : 'first_4xx';
      this.event(api, kind, `${codeKey} no estágio ${st.label}`, when);
    }
    if (ok) s.latOk.push(lat);
    if (bytes != null) s.bytes.push(bytes);

    let inp = r.inputs[api].get(req.input);
    if (!inp) {
      inp = { input: req.input, row, method: req.method, path: req.path, body: req.body || null, lats: [], bytes: [], codes: {} };
      r.inputs[api].set(req.input, inp);
    }
    inp.lats.push(lat);
    if (bytes != null) inp.bytes.push(bytes);
    inp.codes[codeKey] = (inp.codes[codeKey] || 0) + 1;

    const b = this.bucket(api);
    b.done++;
    if (ok) b.ok++; else b.err++;
    if (cls === 'throttled') b.throttled++;
    if (cls === 'net' || cls === 'timeout') b.net++;
    if (status === 401 || status === 403) b.auth++;
    b.lats.push(lat);
    b.h[heatIdx(lat)]++;

    if (!ok) {
      const samples = r.errorSamples[api];
      const snippet = text || errMsg || '';
      // resposta invalida: agrupa pela regra que falhou (o corpo varia a cada registro)
      const key = cls === 'invalid' ? `${codeKey}|${checkIdx}` : `${codeKey}|${snippet.slice(0, 120)}`;
      if (samples[key]) samples[key].count++;
      else if (Object.keys(samples).length < 40) {
        samples[key] = { code: codeKey, cls, count: 1, body: snippet, example: `${req.method} ${req.path}` };
      }
    }

    const elapsed = when - r.startedAt;
    const err = errMsg ? String(errMsg).replace(/[,\n\r]/g, ' ') : '';
    r.csv.write(`${new Date(when).toISOString()},${elapsed},${stageIdx + 1},${st.tps},${api},${status || ''},${cls},${lat.toFixed(1)},${bytes ?? ''},${req.input},${err}\n`);
  }

  // Executado a cada segundo: fecha buckets, renova token e aplica aborto de seguranca.
  onSecond() {
    const r = this.run;
    if (!r || r.finished) return;
    r.auth.ensureFresh();
    for (const [api, material] of r.auth.changed()) {
      if (r.plan.apis.includes(api)) this.broadcast({ type: 'auth', api, material });
    }
    const sec = Math.floor((Date.now() - r.startedAt) / 1000);
    for (const api of r.plan.apis) {
      this.bucket(api);
      for (const b of r.timeline[api]) {
        if (b.t < sec && b.lats) this.closeBucket(b);
      }
    }
    r.alerts = this.computeAlerts(sec);
    const { abortErrorPct } = r.plan.criteria;
    if (abortErrorPct > 0 && !r.stopRequested) {
      let done = 0; let err = 0;
      for (const api of r.plan.apis) {
        for (const b of r.timeline[api].slice(-11, -1)) { done += b.done; err += b.err; }
      }
      if (done >= 50 && (err / done) * 100 >= abortErrorPct) {
        r.stopRequested = `Abortado automaticamente: taxa de erro de ${((err / done) * 100).toFixed(1)}% nos últimos 10s (limite de segurança ${abortErrorPct}%).`;
        this.event(null, 'stop', r.stopRequested);
        this.broadcast({ type: 'stop' });
      }
    }
  }

  // Alertas operacionais durante o teste (rede/VPN, token, ausencia de respostas)
  computeAlerts(sec) {
    const r = this.run;
    const out = [];
    let sent = 0; let done = 0; let net = 0; let auth = 0;
    for (const api of r.plan.apis) {
      for (const b of r.timeline[api].filter((x) => x.t >= sec - 10 && x.t < sec)) {
        sent += b.sent; done += b.done; net += b.net || 0; auth += b.auth || 0;
      }
    }
    if (r.auth.lastError) out.push({ level: 'critical', code: 'token', text: `Falha ao renovar o token: ${r.auth.lastError}. As próximas chamadas podem falhar com 401.` });
    if (sent >= 20 && done === 0 && sec > 15) out.push({ level: 'critical', code: 'noresp', text: 'Nenhuma resposta nos últimos 10s: verifique VPN, rede e se o APIM está acessível.' });
    else if (done >= 20 && net / done >= 0.3) out.push({ level: 'critical', code: 'net', text: `${Math.round((net / done) * 100)}% de erros de conexão/timeout nos últimos 10s: possível queda de VPN/rede ou bloqueio no WAF.` });
    if (done >= 20 && auth / done >= 0.3) out.push({ level: 'critical', code: 'auth', text: `${Math.round((auth / done) * 100)}% de respostas 401/403 nos últimos 10s: credencial rejeitada ou sem permissão.` });
    return out;
  }

  closeBucket(b) {
    const sorted = Float64Array.from(b.lats).sort();
    b.p50 = pct(sorted, 50) != null ? Math.round(pct(sorted, 50)) : null;
    b.p95 = pct(sorted, 95) != null ? Math.round(pct(sorted, 95)) : null;
    b.max = sorted.length ? Math.round(sorted[sorted.length - 1]) : null;
    if (!b.done) delete b.h;
    delete b.lats;
  }

  finish() {
    const r = this.run;
    if (!r || r.finished) return;
    r.finished = true;
    clearInterval(this.monitor);
    r.loopDelay.disable();
    for (const api of r.plan.apis) for (const b of r.timeline[api]) if (b.lats) this.closeBucket(b);
    r.finishedAt = Date.now();
    r.lostInflight = r.inflight;
    this.broadcast({ type: 'close' });
    r.workers = [];
    r.csv.end();

    const result = this.buildResult();
    fs.writeFileSync(path.join(this.testsDir, `${r.id}.json`), JSON.stringify(result));
    // os segredos nao ficam presos ao teste encerrado
    r.authError = r.auth.lastError;
    if (r.ownsAuth) r.auth.dispose();
    r.auth = null;
    this.last = { id: r.id, status: r.status, stopReason: r.stopReason };
    r.pools = null;
    r.inputs = null;
    r.reqCache = null;
  }

  buildResult() {
    const r = this.run;
    const { plan } = r;
    const stages = r.stages.filter((s) => s.startedAt).map((st) => ({
      tps: st.tps,
      label: st.label,
      durationSec: st.durationSec,
      startedAt: new Date(st.startedAt).toISOString(),
      endedAt: st.endedAt ? new Date(st.endedAt).toISOString() : null,
      offsetSec: Math.round((st.startedAt - r.startedAt) / 1000),
      actualSec: st.endedAt ? (st.endedAt - st.startedAt) / 1000 : null,
      loopDelayP99: st.loopDelayP99,
      apis: Object.fromEntries(plan.apis.map((a) => [a, summarizeStage(st, a, plan.criteria)])),
    }));
    const apiMeta = Object.fromEntries(plan.apis.map((a) => [a, { key: a, ...plan.apiDefs[a] }]));
    const errorSamples = Object.fromEntries(plan.apis.map((a) => [a,
      Object.values(r.errorSamples[a]).sort((x, y) => y.count - x.count)]));
    const base = {
      id: r.id,
      name: plan.name,
      description: plan.description,
      createdAt: new Date(r.startedAt).toISOString(),
      finishedAt: new Date(r.finishedAt).toISOString(),
      durationSec: Math.round((r.finishedAt - r.startedAt) / 1000),
      status: r.status,
      stopReason: r.stopReason,
      lostInflight: r.lostInflight,
      plan: { ...plan },
      clientInfo: r.clientInfo,
      auth: r.authInfo,
      tokenRefreshes: r.auth.refreshCount,
      massaInfo: r.massaInfo,
      limitsSnapshot: r.limitsSnapshot,
      apiMeta,
      stages,
      timeline: r.timeline,
      errorSamples,
      functionalHits: r.functionalHits,
      checkHits: r.checkHits,
      bizCodes: r.bizCodes,
      events: r.events,
      heatEdges: HEAT_EDGES,
      slowInputs: Object.fromEntries(plan.apis.map((a) => [a, rankInputs(r.inputs[a])])),
      generator: { node: process.version, maxInFlight: plan.maxInFlight, workers: Runner.workerCount(plan), cpus: os.cpus().length },
    };
    base.analysis = analyze(base);
    return base;
  }

  status() {
    const r = this.run;
    if (!r) return { running: false, last: this.last };
    const now = Date.now();
    const st = r.stages[r.stageIdx];
    const totalSec = r.stages.reduce((s, x) => s + x.durationSec, 0);
    const doneSec = r.stages.slice(0, Math.max(0, r.stageIdx)).reduce((s, x) => s + x.durationSec, 0)
      + (st?.startedAt ? Math.min(st.durationSec, (now - st.startedAt) / 1000) : 0);
    const apis = {};
    for (const a of r.plan.apis) {
      const tl = r.timeline[a];
      const closed = tl.filter((b) => !b.lats);
      const last = closed[closed.length - 1];
      const tot = { sent: 0, completed: 0, ok: 0, err: 0, throttled: 0, skipped: 0 };
      for (const s2 of r.stages) {
        const x = s2.apis[a];
        if (!x) continue;
        tot.sent += x.sent; tot.completed += x.completed; tot.skipped += x.skipped;
        tot.ok += x.classes.ok + x.classes.ok_empty + x.classes.functional;
        tot.throttled += x.classes.throttled;
      }
      tot.err = tot.completed - tot.ok;
      apis[a] = {
        ...tot,
        inflight: st?.apis[a] ? Math.max(0, st.apis[a].sent - st.apis[a].skipped - st.apis[a].completed) : 0,
        lastSec: last ? { t: last.t, tps: last.done, ok: last.ok, err: last.err, p95: last.p95 } : null,
        codes: st?.apis[a]?.codes || {},
        timeline: closed.slice(-300).map((b) => ({ t: b.t, sent: b.sent, done: b.done, ok: b.ok, err: b.err, p95: b.p95 })),
      };
    }
    return {
      running: !r.finished,
      id: r.id,
      name: r.plan.name,
      mode: r.plan.mode,
      status: r.status,
      stopRequested: r.stopRequested,
      stopReason: r.stopReason,
      stageIdx: r.stageIdx,
      stageCount: r.stages.length,
      stage: st ? { tps: st.tps, label: st.label, durationSec: st.durationSec, elapsedSec: st.startedAt ? Math.round((Math.min(now, st.endedAt || now) - st.startedAt) / 1000) : 0 } : null,
      elapsedSec: Math.round(((r.finishedAt || now) - r.startedAt) / 1000),
      progressPct: Math.min(100, Math.round((doneSec / totalSec) * 100)),
      inflight: r.inflight,
      tokenError: r.auth ? r.auth.lastError : r.authError,
      alerts: r.finished ? [] : (r.alerts || []),
      clientInfo: r.clientInfo,
      auth: r.authInfo,
      apis,
      apiOrder: r.plan.apis,
    };
  }
}
