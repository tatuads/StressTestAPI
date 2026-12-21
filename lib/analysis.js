// Consolidacao das metricas de cada estagio e analise para tomada de decisao.
import { describeCheck } from './checks.js';
import { gatewayShort } from './request.js';

// Nome do gateway nos textos: sempre o generico "API Gateway". O ensaio mantem "APIM" para a troca
// por "mock"/"simulado" feita em sanitizeRehearsal.
function gatewayOf(t, api) {
  if (t.plan.rehearsal) return 'APIM';
  return gatewayShort(t.plan.apiDefs?.[api]?.gateway);
}
const withGateway = (txt, gw) => (gw === 'APIM' || txt == null ? txt : String(txt).replace(/\bAPIM\b/g, gw));

const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const r0 = (v) => (v == null ? null : Math.round(v));

function pct(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function latStats(arr) {
  const s = Float64Array.from(arr).sort();
  if (!s.length) return { min: null, avg: null, p50: null, p90: null, p95: null, p99: null, max: null };
  let sum = 0;
  for (const v of s) sum += v;
  return {
    min: r0(s[0]), avg: r0(sum / s.length), p50: r0(pct(s, 50)), p90: r0(pct(s, 90)),
    p95: r0(pct(s, 95)), p99: r0(pct(s, 99)), max: r0(s[s.length - 1]),
  };
}

function trimHist(h) {
  let n = h.length;
  while (n > 0 && !h[n - 1]) n--;
  return h.slice(0, n);
}

// st: estagio em memoria (com arrays de latencia). Retorna resumo serializavel.
export function summarizeStage(st, api, criteria) {
  const s = st.apis[api];
  const durSec = Math.max(1, Math.min(st.durationSec, ((st.endedAt || Date.now()) - st.startedAt) / 1000));
  const c = s.classes;
  const success = c.ok + c.ok_empty + (c.functional || 0);
  const pending = Math.max(0, s.sent - s.skipped - s.completed);
  const notServed = s.sent - success;
  const errorPct = s.sent ? (notServed / s.sent) * 100 : 0;
  const lat = latStats(s.lat);
  const latOk = latStats(s.latOk);
  const bytes = latStats(s.bytes || []);
  const successTps = success / durSec;
  const achievedPct = st.tps ? (successTps / st.tps) * 100 : 0;

  const sla = (criteria.slaP95ByApi && criteria.slaP95ByApi[api]) || criteria.slaP95Ms;
  const reasons = [];
  if (errorPct > criteria.maxErrorPct) reasons.push(`erro ${r1(errorPct)}% > ${criteria.maxErrorPct}%`);
  if (lat.p95 != null && lat.p95 > sla) reasons.push(`p95 ${lat.p95} ms > ${sla} ms`);
  if (achievedPct < criteria.minAchievedPct) reasons.push(`vazão 2xx ${r1(achievedPct)}% do alvo < ${criteria.minAchievedPct}%`);
  if (!s.sent) reasons.push('sem requisições');

  return {
    targetTps: st.tps,
    durationSec: r1(durSec),
    sent: s.sent,
    skipped: s.skipped,
    completed: s.completed,
    pending,
    success,
    classes: { ...c },
    codes: { ...s.codes },
    errorPct: r1(errorPct),
    successTps: r1(successTps),
    responseTps: r1(s.completed / durSec),
    achievedPct: r1(achievedPct),
    latency: lat,
    latencyOk: latOk,
    responseBytes: { avg: bytes.avg, p95: bytes.p95, max: bytes.max },
    fineHist: s.fine ? trimHist(s.fine) : null,
    pass: reasons.length === 0,
    reasons,
  };
}

function median(a) {
  const s = Float64Array.from(a).sort();
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 5) return null;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  return dx && dy ? Math.round((num / Math.sqrt(dx * dy)) * 100) / 100 : null;
}

// Ranking das entradas (endereco/externalId) mais lentas de uma API.
// map: input -> { input, row, method, path, body, lats[], bytes[], codes{} }
export function rankInputs(map, top = 30) {
  const items = [...map.values()];
  const all = Float64Array.from(items.flatMap((i) => i.lats)).sort();
  const apiP50 = pct(all, 50);
  const apiP95 = pct(all, 95);
  const per = items.map((i) => {
    const lt = Float64Array.from(i.lats).sort();
    const med = median(i.lats);
    const avgBytes = i.bytes.length ? i.bytes.reduce((a, b) => a + b, 0) / i.bytes.length : null;
    const row = i.row || {};
    return {
      input: i.input,
      line: row.line ?? null,
      endereco: row.endereco ?? null,
      cidade: row.cidade ?? null,
      uf: row.uf ?? null,
      postcode: row.postcode ?? null,
      streetNr: row.streetNr ?? null,
      externalId: row.externalId ?? null,
      calls: i.lats.length,
      medianMs: r0(med),
      minMs: r0(lt[0]),
      maxMs: r0(lt[lt.length - 1]),
      avgBytes: r0(avgBytes),
      maxBytes: i.bytes.length ? Math.max(...i.bytes) : null,
      codes: i.codes,
      ratioToApiP50: apiP50 ? r1(med / apiP50) : null,
      // lenta em todas as chamadas: ate a mais rapida ficou acima do p95 da API
      consistent: i.lats.length >= 2 && apiP95 != null && lt[0] > apiP95,
      request: `${i.method} ${i.path}`,
      body: i.body,
    };
  });
  const withBytes = per.filter((x) => x.avgBytes != null && x.medianMs != null);
  const corr = pearson(withBytes.map((x) => x.avgBytes), withBytes.map((x) => x.medianMs));
  // primeiro as sempre lentas (sinal confiavel), depois por mediana
  per.sort((a, b) => (b.consistent - a.consistent) || (b.medianMs - a.medianMs));
  return {
    distinct: items.length,
    apiP50: r0(apiP50),
    apiP95: r0(apiP95),
    corrBytesLatency: corr,
    consistentCount: per.filter((x) => x.consistent).length,
    top: per.slice(0, top),
  };
}


const fmt = (v) => Number(v).toLocaleString('pt-BR');

// Ponto de saturacao ("joelho"): primeiro estagio em que o p95 passa de 2x a referencia
// (menor p95 dos dois primeiros estagios), com acrescimo de pelo menos 100 ms, e PERMANECE
// acima de 1,5x a referencia nos estagios seguintes (oscilacao isolada nao conta).
function findKnee(rows, ruptureTps) {
  const lat = rows.filter(({ m }) => m.latency.p95 != null && m.sent > 0);
  if (lat.length < 3) return null;
  const base = Math.min(...lat.slice(0, 2).map(({ m }) => m.latency.p95));
  for (let i = 1; i < lat.length; i++) {
    const { stage, m } = lat[i];
    const later = lat.slice(i + 1);
    // no ultimo estagio nao ha como confirmar a tendencia, salvo se for o proprio ponto de ruptura
    if (!later.length && stage.tps !== ruptureTps) continue;
    if (m.latency.p95 >= base * 2 && m.latency.p95 - base >= 100
      && later.every(({ m: n }) => n.latency.p95 >= base * 1.5)) {
      return { tps: stage.tps, label: stage.label, p95: m.latency.p95, baseP95: base, ratio: r1(m.latency.p95 / base), prevTps: lat[i - 1].stage.tps };
    }
  }
  return null;
}

// Somatorio dos histogramas finos (100 ms) de todos os estagios
function sumFine(rows) {
  const out = [];
  for (const { m } of rows) {
    (m.fineHist || []).forEach((v, i) => { out[i] = (out[i] || 0) + v; });
  }
  for (let i = 0; i < out.length; i++) out[i] = out[i] || 0;
  return out;
}

// Retries do APIM (count=3, interval=3s): respostas que levaram ~3s/6s/9s a mais que o normal
// formam "ilhas" no histograma em 3000*k + p50.
function retryClusters(fine, p50, binMs = 100) {
  const total = fine.reduce((a, b) => a + b, 0);
  if (!total || p50 == null) return [];
  const sumRange = (a, b) => { let x = 0; for (let i = Math.max(0, a); i <= b && i < fine.length; i++) x += fine[i]; return x; };
  const out = [];
  for (let k = 1; k <= 3; k++) {
    const c = Math.round((3000 * k + p50) / binMs);
    const win = sumRange(c - 4, c + 6);          // ~ -400..+600 ms
    const left = sumRange(c - 15, c - 5);        // vizinhanca do mesmo tamanho
    const right = sumRange(c + 7, c + 17);
    const neigh = Math.max(1, (left + right) / 2);
    if (win >= 5 && win >= 3 * neigh && win / total >= 0.002) {
      out.push({ k, centerMs: 3000 * k + p50, count: win, pct: r1((win / total) * 100), neighbors: Math.round(neigh) });
    }
  }
  return out;
}

const BOTTLENECK = {
  rate_limit: 'rate limit do APIM (429)',
  backend_errors: 'erros do backend (5xx)',
  backend_timeout: 'backend sem responder a tempo (timeouts)',
  network: 'rede/WAF ou limite de conexões',
  latency: 'latência do backend acima do SLA',
  queue: 'fila no serviço (requisições acumulando)',
  generator: 'gerador de carga sobrecarregado',
  functional: 'erros 4xx (dados ou autorização)',
  validation: 'respostas 2xx reprovadas na validação do conteúdo',
};

function inferBottleneck(rows, firstFail, loopLag) {
  if (!firstFail) return null;
  const row = rows.find(({ stage }) => stage.tps === firstFail.tps && stage.label === firstFail.label);
  if (!row) return null;
  const c = row.m.classes;
  const errs = { rate_limit: c.throttled, backend_errors: c.s5xx, backend_timeout: c.timeout, network: c.net, functional: c.c4xx, validation: c.invalid || 0 };
  const top = Object.entries(errs).sort((a, b) => b[1] - a[1])[0];
  if (loopLag > 200) return 'generator';
  if (top[1] > 0 && row.m.errorPct > 0.5) return top[0];
  if (row.m.skipped > 0) return 'queue';
  return 'latency';
}

const sumObj = (a, b) => { for (const [k, v] of Object.entries(b)) a[k] = (a[k] || 0) + v; return a; };

// Ensaio: o alvo e um mock local. Tira referencias ao APIM/WAF/Inventario/AKS dos textos
// e descarta recomendacoes de ambiente, que nao se aplicam ao mock.
const REHEARSAL_SUBS = [
  [/rate limit do APIM/g, 'rate limit simulado'],
  [/Indício de retry do APIM/g, 'Indício de retry (simulado no mock)'],
  [/retry do APIM/g, 'retry simulado'],
  [/ Elevar o rate-limit-by-key antes de repetir\./g, ''],
  [/ Ajustar o limite e repetir para medir o backend\./g, ''],
  [/ Verificar WAF\/CDN e limites de conexão\./g, ''],
  [/ conferir 5xx no backend \(App Insights\) nesse período\./g, ' no teste real, conferir 5xx no backend.'],
  [/rede\/WAF ou limite de conexões/g, 'rede ou limite de conexões'],
  [/: candidatas a análise do Inventário, ver ranking\./g, ': ver ranking.'],
  [/A policy da API faz retry até 3x em 5xx \(intervalo 3s\): cada erro pode ter gerado até 4 chamadas ao backend, amplificando a carga e a latência\. Avaliar retry apenas para 502\/503\/504 e com circuit breaker\./g, 'Erro simulado pelo mock.'],
  [/APIM/g, 'mock'],
];
function sanitizeRehearsal(perApi, global, executive) {
  const fix = (txt) => REHEARSAL_SUBS.reduce((acc, [re, to]) => acc.replace(re, to), String(txt));
  for (const x of Object.values(perApi)) {
    for (const f of x.findings || []) f.text = fix(f.text);
    if (x.bottleneckLabel) x.bottleneckLabel = fix(x.bottleneckLabel);
  }
  for (const f of global.slice(1)) f.text = fix(f.text);
  executive.headline = fix(executive.headline);
  for (const l of executive.lines) l.text = fix(l.text);
  executive.recommendations = [];
}

export function analyze(t) {
  const { plan } = t;
  const target = plan.targetTps;
  const crit = plan.criteria;
  const perApi = {};
  const global = [];

  for (const api of plan.apis) {
    const meta = t.apiMeta[api];
    const mockRl = plan.rehearsal?.mock?.rateLimitPerMin;
    const lim = plan.rehearsal ? (mockRl ? { calls: mockRl, periodSec: 60 } : null) : t.limitsSnapshot?.apis?.[api];
    const limitTps = lim ? lim.calls / lim.periodSec : null;
    const rows = t.stages.map((s) => ({ stage: s, m: s.apis[api] }));
    const findings = [];

    let maxSustainedTps = null;
    let firstFail = null;
    for (const { stage, m } of rows) {
      if (m.pass && !firstFail) maxSustainedTps = Math.max(maxSustainedTps ?? 0, stage.tps);
      if (!m.pass && !firstFail) firstFail = { tps: stage.tps, label: stage.label, reasons: m.reasons };
    }

    const totals = { sent: 0, completed: 0, success: 0, skipped: 0, pending: 0, classes: {}, codes: {} };
    for (const { m } of rows) {
      totals.sent += m.sent; totals.completed += m.completed; totals.success += m.success;
      totals.skipped += m.skipped; totals.pending += m.pending;
      sumObj(totals.classes, m.classes); sumObj(totals.codes, m.codes);
    }
    totals.successPct = totals.sent ? r1((totals.success / totals.sent) * 100) : 0;
    const tl = t.timeline[api] || [];
    const peakSecondOk = tl.reduce((mx, b) => Math.max(mx, b.ok || 0), 0);
    const testedPeak = Math.max(...t.stages.map((s) => s.tps), 0);
    const cl = totals.classes;

    // Veredito frente a meta
    const smoke = plan.mode === 'smoke';
    let verdict;
    if (smoke) verdict = 'nao_testado';
    else if (maxSustainedTps != null && maxSustainedTps >= target) verdict = 'atende';
    else if (testedPeak < target && !firstFail) verdict = 'nao_testado';
    else if (cl.throttled > 0 && cl.throttled >= (cl.s5xx + cl.timeout + cl.net)) verdict = 'limitado_rate_limit';
    else verdict = 'nao_atende';

    // Achados
    if (cl.throttled > 0) {
      const firstThrottled = rows.find(({ m }) => m.classes.throttled > 0);
      findings.push({
        level: 'serious',
        text: `${cl.throttled.toLocaleString('pt-BR')} respostas HTTP 429 (rate limit do APIM)`
          + '.'
          + (firstThrottled ? ` Primeiro 429 no estágio ${firstThrottled.stage.label}.` : '')
          + ' Acima desse ponto o resultado mede o rate limit e não a capacidade do backend. Elevar o rate-limit-by-key antes de repetir.',
      });
    }
    if (cl.s5xx > 0) {
      const first5 = rows.find(({ m }) => m.classes.s5xx > 0);
      findings.push({
        level: 'critical',
        text: `${cl.s5xx.toLocaleString('pt-BR')} respostas 5xx (primeira ocorrência no estágio ${first5.stage.label}). `
          + 'A policy da API faz retry até 3x em 5xx (intervalo 3s): cada erro pode ter gerado até 4 chamadas ao backend, amplificando a carga e a latência. '
          + 'Avaliar retry apenas para 502/503/504 e com circuit breaker.',
      });
    }
    if (cl.timeout > 0) {
      findings.push({ level: 'critical', text: `${cl.timeout.toLocaleString('pt-BR')} timeouts no cliente (> ${crit.timeoutMs} ms sem resposta).` });
    }
    if (cl.net > 0) {
      findings.push({ level: 'serious', text: `${cl.net.toLocaleString('pt-BR')} erros de rede/conexão (reset, recusa ou resposta interrompida). Verificar WAF/CDN e limites de conexão.` });
    }
    if (cl.functional > 0) {
      const hits = t.functionalHits?.[api] || {};
      const rules = crit.functionalRules || [];
      const det = Object.entries(hits).map(([i, n]) => `${Number(i) === -2 ? '404 (opção 404 funcional)' : (rules[i] ? `${rules[i].status} ${rules[i].description || rules[i].contains || ''}`.trim() : i)}: ${n.toLocaleString('pt-BR')}`).join('; ');
      findings.push({ level: 'info', text: `${cl.functional.toLocaleString('pt-BR')} respostas funcionais (regra de negócio) contadas como sucesso${det ? ': ' + det : ''}.` });
    }
    const slow = t.slowInputs?.[api];
    if (slow?.top?.length) {
      const worst = slow.top[0];
      const ident = worst.endereco ? `${worst.endereco} (${worst.input})` : worst.input;
      let txt = `Consulta mais lenta: ${ident} com mediana de ${worst.medianMs} ms (${worst.ratioToApiP50}x a mediana da API, ${slow.apiP50} ms) em ${worst.calls} chamada(s).`;
      if (slow.consistentCount) txt += ` ${slow.consistentCount} entrada(s) foram lentas em todas as chamadas (acima do p95 da API): candidatas a análise do Inventário, ver ranking.`;
      if (slow.corrBytesLatency != null && slow.corrBytesLatency >= 0.5) txt += ` O tamanho da resposta acompanha a latência (correlação ${slow.corrBytesLatency}): respostas maiores tendem a ser mais lentas.`;
      else if (slow.corrBytesLatency != null) txt += ` Correlação entre tamanho da resposta e latência: ${slow.corrBytesLatency} (fraca: a lentidão não se explica só pelo volume retornado).`;
      findings.push({ level: slow.consistentCount ? 'warning' : 'info', text: txt });
    }
    if (cl.c4xx > 0) {
      const codes = Object.entries(totals.codes).filter(([k]) => /^4\d\d$/.test(k) && k !== '429')
        .sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v.toLocaleString('pt-BR')}`).join(', ');
      findings.push({ level: 'warning', text: `Respostas 4xx (exceto 429): ${codes}. Podem ser funcionais (endereço/ID sem cadastro, 404) ou de autorização (401/403); conferir amostras de erro.` });
    }
    if (cl.invalid > 0) {
      const hits = t.checkHits?.[api] || {};
      const list = meta?.checks || [];
      const det = Object.entries(hits).sort((a, b) => b[1] - a[1])
        .map(([i, n]) => `${list[i] ? describeCheck(list[i]) : `regra ${i}`}: ${n.toLocaleString('pt-BR')}`).join('; ');
      const pctOf = totals.completed ? r1((cl.invalid / totals.completed) * 100) : 0;
      findings.push({ level: 'serious', text: `${cl.invalid.toLocaleString('pt-BR')} respostas 2xx reprovadas na validação do conteúdo (${pctOf}% das respostas), contadas como erro${det ? ': ' + det : ''}. Conferir amostras de erro.` });
    }
    if (totals.skipped > 0) {
      findings.push({ level: 'warning', text: `${totals.skipped.toLocaleString('pt-BR')} requisições não disparadas: limite de requisições simultâneas do gerador (${plan.maxInFlight}) atingido porque as respostas ficaram lentas. Indica saturação do serviço (fila crescendo).` });
    }
    if (cl.ok_empty > 0 && totals.success > 0 && cl.ok_empty / totals.success > 0.1) {
      findings.push({ level: 'warning', text: `${r1((cl.ok_empty / totals.success) * 100)}% das respostas 2xx vieram vazias. Verificar se a massa é válida para esta API.` });
    }
    const firstLat = rows.find(({ m }) => m.latency.p95 != null);
    const sustainedRow = rows.filter(({ stage, m }) => m.pass && stage.tps === maxSustainedTps).pop();
    if (firstLat && sustainedRow && sustainedRow !== firstLat && firstLat.m.latency.p95 > 0) {
      const ratio = sustainedRow.m.latency.p95 / firstLat.m.latency.p95;
      if (ratio >= 1.5) {
        findings.push({ level: 'warning', text: `Latência p95 subiu de ${firstLat.m.latency.p95} ms (${firstLat.stage.label}) para ${sustainedRow.m.latency.p95} ms (${sustainedRow.stage.label}), ${r1(ratio)}x: sinal de saturação antes do ponto de ruptura.` });
      }
    }
    if (plan.mode === 'spike' && rows.length === 3) {
      const [b, p, rec] = rows.map((x) => x.m);
      findings.push({
        level: p.pass && rec.pass ? 'good' : 'serious',
        text: `Spike: base p95 ${b.latency.p95 ?? '-'} ms / erro ${b.errorPct}%, pico p95 ${p.latency.p95 ?? '-'} ms / erro ${p.errorPct}%, `
          + `recuperação p95 ${rec.latency.p95 ?? '-'} ms / erro ${rec.errorPct}%. `
          + (rec.pass ? 'O serviço voltou ao normal após a rajada.' : 'O serviço não se recuperou dentro da janela de recuperação.'),
      });
    }
    if (smoke) {
      const m0 = rows[0]?.m;
      if (m0) {
        findings.push({
          level: m0.pass ? 'good' : 'warning',
          text: `Smoke (linha de base sem carga): ${m0.success}/${m0.sent} respostas 2xx, latência p50 ${m0.latency.p50 ?? '-'} ms, p95 ${m0.latency.p95 ?? '-'} ms, máx ${m0.latency.max ?? '-'} ms.`
            + (m0.pass ? ' Pronto para os testes de carga.' : ` Fora dos critérios mesmo sem carga (${m0.reasons.join('; ')}): revisar o critério para esta API antes da escada.`),
        });
      }
    } else if (firstFail) {
      findings.push({ level: 'serious', text: `Ponto de ruptura: ${firstFail.label} reprovado (${firstFail.reasons.join('; ')}).` });
    }
    if (smoke) {
      findings.push({ level: 'info', text: 'Smoke não mede capacidade: valida acesso, massa e latência de referência.' });
    } else if (verdict === 'atende') {
      findings.push({ level: 'good', text: `TPS máximo sustentado: ${maxSustainedTps} TPS dentro dos critérios, atingindo a meta de referência de ${target} TPS.` });
    } else if (verdict === 'nao_testado') {
      findings.push({ level: 'info', text: `O pico testado (${testedPeak} TPS) é menor que a meta de referência (${target} TPS): o TPS máximo da API pode ser maior que o medido.` });
    } else if (verdict === 'limitado_rate_limit') {
      findings.push({ level: 'serious', text: `Meta de ${target} TPS não validada: o teste foi limitado pelo rate limit do APIM. Ajustar o limite e repetir para medir o backend.` });
    } else {
      findings.push({ level: maxSustainedTps ? 'info' : 'warning', text: `TPS máximo sustentado: ${maxSustainedTps ?? 0} TPS, ${target ? Math.round(((maxSustainedTps ?? 0) / target) * 100) : 0}% da meta de referência (${target} TPS). Acima disso os critérios deixam de ser atendidos: ver ponto de ruptura e gargalo provável para saber o que limita.` });
    }

    // ---------- insights adicionais ----------
    const loopLagApi = Math.max(...t.stages.map((st) => st.loopDelayP99 || 0), 0);
    const knee = smoke ? null : findKnee(rows, firstFail?.tps);
    if (knee) {
      const dup = findings.findIndex((f) => f.text.startsWith('Latência p95 subiu de'));
      if (dup >= 0) findings.splice(dup, 1);
      findings.push({ level: 'warning', text: `Ponto de saturação em ${knee.label}: p95 de ${fmt(knee.p95)} ms, ${knee.ratio}x a referência de ${fmt(knee.baseP95)} ms. A latência deixa de crescer de forma linear a partir daqui, antes de qualquer erro: operar abaixo de ~${knee.prevTps} TPS mantém a experiência estável.` });
    }
    const headroomPct = (!smoke && maxSustainedTps != null && target) ? r1(((maxSustainedTps - target) / target) * 100) : null;
    const susRow = rows.filter(({ stage, m }) => m.pass && stage.tps === maxSustainedTps).pop();
    let concurrency = null;
    if (susRow && susRow.m.latency.avg != null) {
      const at = Math.round(susRow.m.successTps * (susRow.m.latency.avg / 1000));
      const atTarget = Math.round(target * (susRow.m.latency.avg / 1000));
      concurrency = { atSustained: at, atTarget, avgMs: susRow.m.latency.avg, tps: susRow.stage.tps };
      if (!smoke) {
        findings.push({ level: 'info', text: `Concorrência (lei de Little = TPS x latência média): ~${fmt(at)} requisições simultâneas em ${susRow.stage.tps} TPS com ${fmt(susRow.m.latency.avg)} ms de média. Na meta de referência de ${target} TPS, com a mesma latência, seriam ~${fmt(atTarget)} conexões/threads simultâneas no backend; se a latência subir com a carga, esse número sobe junto. Referência para pools de conexão, threads e número de pods.` });
      }
    }
    const fine = sumFine(rows);
    const allP50 = rows.length ? median(rows.map(({ m }) => m.latency.p50).filter((v) => v != null)) : null;
    const retries = retryClusters(fine, allP50);
    if (retries.length) {
      findings.push({ level: 'serious', text: `Indício de retry do APIM: concentração de respostas em ${retries.map((x) => `~${fmt(Math.round(x.centerMs / 100) / 10)}s (${fmt(x.count)} resp., ${x.pct}%)`).join(', ')}, que corresponde a latência normal + 3s por tentativa. Falhas do backend estão sendo mascaradas como lentidão: conferir 5xx no backend (App Insights) nesse período.` });
    }
    const latAll = rows.map(({ m }) => m.latency).filter((l) => l.p50 != null);
    const ref = latAll.length ? latAll[0] : null;
    if (ref && ref.p50 > 0 && ref.p95 / ref.p50 >= 4 && ref.p95 - ref.p50 >= 200) {
      findings.push({ level: 'info', text: `Dois perfis de resposta já no primeiro estágio: p50 ${fmt(ref.p50)} ms e p95 ${fmt(ref.p95)} ms (${r1(ref.p95 / ref.p50)}x). Parte das consultas segue um caminho bem mais lento (cache, índice ou dado específico): ver ranking de consultas lentas e o mapa de calor de latência.` });
    }
    const maxRow = rows.filter(({ m }) => m.latency.max != null).sort((a, b) => b.m.latency.max - a.m.latency.max)[0];
    if (maxRow && maxRow.m.latency.p99 != null && maxRow.m.latency.max > Math.max(3 * maxRow.m.latency.p99, 2000)) {
      findings.push({ level: 'info', text: `Cauda longa: máximo de ${fmt(maxRow.m.latency.max)} ms em ${maxRow.stage.label} (p99 ${fmt(maxRow.m.latency.p99)} ms). Poucas requisições muito lentas, que o p95 não mostra.` });
    }
    const biz = Object.entries(t.bizCodes?.[api] || {}).sort((a, b) => b[1] - a[1]);
    if (biz.length) {
      findings.push({ level: 'info', text: `Códigos de negócio/erro retornados no corpo: ${biz.slice(0, 6).map(([k, v]) => `${k} (${fmt(v)})`).join(', ')}.` });
    }
    const evs = (t.events || []).filter((e) => e.api === api && e.type !== 'stage');
    const firstErr = evs.slice().sort((a, b) => a.t - b.t)[0] || null;
    const bottleneck = smoke ? null : inferBottleneck(rows, firstFail, loopLagApi);

    const gw = gatewayOf(t, api);
    for (const f of findings) f.text = withGateway(f.text, gw);
    perApi[api] = {
      label: meta.label, name: meta.name, color: meta.color, gateway: gw,
      maxSustainedTps, firstFail, verdict, totals, peakSecondOk, findings,
      limitTps: limitTps != null ? r1(limitTps) : null,
      knee, headroomPct, concurrency, retries, bottleneck, bottleneckLabel: bottleneck ? withGateway(BOTTLENECK[bottleneck], gw) : null,
      firstError: firstErr, bizCodes: biz.slice(0, 15),
      p95AtSustained: susRow ? susRow.m.latency.p95 : null,
      p99AtSustained: susRow ? susRow.m.latency.p99 : null,
      sla: (crit.slaP95ByApi && crit.slaP95ByApi[api]) || crit.slaP95Ms,
    };
  }

  const loopLag = Math.max(...t.stages.map((s) => s.loopDelayP99 || 0), 0);
  if (loopLag > 200) {
    global.push({ level: 'warning', text: `O gerador de carga ficou sobrecarregado (atraso do event loop p99 de ${loopLag} ms). Os números do topo da escada podem estar subestimados: considere rodar em uma VM maior ou distribuir em mais de uma máquina.` });
  }
  if (t.status === 'stopped' || t.status === 'error') {
    global.push({ level: 'warning', text: `Teste não concluído: ${t.stopReason}` });
  } else if (t.stopReason) {
    global.push({ level: 'info', text: t.stopReason });
  }
  if (t.lostInflight > 0) {
    global.push({ level: 'warning', text: `${t.lostInflight} requisições ainda sem resposta ao encerrar o teste (contadas como não atendidas).` });
  }
  if (t.plan.rehearsal) {
    const mc = t.plan.rehearsal.mock || {};
    global.unshift({ level: 'warning', text: `ENSAIO contra mock local: nenhuma chamada saiu desta máquina. Os números refletem o comportamento simulado (latência base ${mc.latencyMs} ms, capacidade ${mc.capacityTps} TPS por API, 5xx base ${mc.err5xxPct}%, 412 EC008 ${mc.ec008Pct}% no agendamento${mc.rateLimitPerMin ? `, rate limit ${mc.rateLimitPerMin}/min` : ''}${mc.retrySim ? ', retry de +3s' : ''}) e servem só para validar o procedimento e o relatório. Não há recomendações de ambiente.` });
  } else {
    // credenciais distintas usadas no teste (perfis por API); testes antigos so tem clientInfo
    const ids = t.auth
      ? [...new Set(Object.values(t.auth).map((x) => x.appid || x.azp || x.identity || x.profileName).filter(Boolean))]
      : [t.clientInfo?.appid || t.clientInfo?.azp || 'n/d'];
    const who = ids.length > 1 ? `${ids.length} credenciais (${ids.join(', ')})` : `um único client app (${ids[0] || 'n/d'})`;
    global.push({ level: 'info', text: `Carga gerada a partir de um único IP com ${who}. Em produção o tráfego vem de vários clientes: o rate limit é por client app, mas o WAF e o backend enxergam o total.` });
  }

  const executive = buildExecutive(t, perApi, target);
  if (t.plan.rehearsal) sanitizeRehearsal(perApi, global, executive);
  return { targetTps: target, perApi, global, executive };
}

// Resumo executivo em linguagem de negocio
function buildExecutive(t, perApi, target) {
  const apis = t.plan.apis;
  const smoke = t.plan.mode === 'smoke';
  const lines = [];
  const recs = [];
  let ok = 0; let tested = 0;
  for (const a of apis) {
    const x = perApi[a];
    if (smoke) {
      const m0 = t.stages[0]?.apis[a];
      lines.push({ api: a, level: m0?.pass ? 'good' : 'warning', text: `${x.label}: ${m0 ? `${m0.success}/${m0.sent} chamadas com sucesso, p95 de ${fmt(m0.latency.p95 ?? 0)} ms sem carga` : 'sem dados'}.` });
      continue;
    }
    if (x.verdict !== 'nao_testado') tested++;
    if (x.verdict === 'atende') ok++;
    const parts = [];
    const sus = x.maxSustainedTps;
    const stoppedEarly = !x.firstFail && x.verdict === 'nao_testado';
    parts.push(sus != null
      ? `${stoppedEarly ? 'aprovada em todos os estágios executados, até' : 'sustenta'} ${fmt(sus)} TPS com p95 de ${fmt(x.p95AtSustained ?? 0)} ms (SLA ${fmt(x.sla)} ms)`
      : 'não sustentou nenhum estágio dentro dos critérios');
    if (stoppedEarly) parts.push(`o teste terminou antes de chegar à meta de referência de ${target} TPS${t.stopReason ? ' (' + t.stopReason.replace(/\.$/, '') + ')' : ''}`);
    else if (x.headroomPct != null && sus != null) parts.push(x.headroomPct >= 0 ? `atinge a meta de referência de ${target} TPS (folga de ${x.headroomPct}%)` : `${Math.round((sus / target) * 100)}% da meta de referência de ${target} TPS`);
    if (x.knee) parts.push(`latência começa a disparar em ${x.knee.tps} TPS`);
    if (x.firstFail) parts.push(`ruptura em ${x.firstFail.tps} TPS`);
    if (x.bottleneckLabel) parts.push(`gargalo provável: ${x.bottleneckLabel}`);
    const level = x.verdict === 'atende' ? (x.knee && x.knee.tps <= target ? 'warning' : 'good') : x.verdict === 'limitado_rate_limit' ? 'serious' : sus == null ? 'warning' : 'info';
    lines.push({ api: a, level, text: `${x.label}: ${parts.join('; ')}.` });

    const gwName = x.gateway || 'APIM';
    if (x.bottleneck === 'rate_limit') recs.push(`${x.label}: elevar o rate limit de ${x.name} no ${gwName} e repetir o teste para medir o backend.`);
    else if (x.bottleneck === 'backend_errors' || x.bottleneck === 'backend_timeout') recs.push(`${x.label}: investigar o backend no ponto de ruptura (${x.firstFail?.tps} TPS): CPU/memória dos pods, pool de conexões com o banco e réplicas no AKS.`);
    else if (x.bottleneck === 'network') recs.push(`${x.label}: verificar WAF/CDN (rate rules) e limites de conexão no caminho até o ${gwName}.`);
    else if (x.bottleneck === 'latency' || x.bottleneck === 'queue') recs.push(`${x.label}: otimizar a consulta/backend ou escalar horizontalmente; a latência passou do SLA antes de haver erros.`);
    else if (x.bottleneck === 'generator') recs.push('Repetir com mais threads de disparo ou em máquina mais forte: o gerador limitou o teste.');
    if (x.retries?.length) recs.push(`${x.label}: revisar a policy de retry do ${gwName} (aplicar só a 502/503/504 e com circuit breaker): os retries amplificam a carga no backend.`);
    if (x.concurrency && x.verdict !== 'nao_testado' && x.concurrency.atTarget > 0) recs.push(`${x.label}: dimensionar pools/threads para pelo menos ~${fmt(x.concurrency.atTarget)} requisições simultâneas na meta (lei de Little, latência média de ${fmt(x.concurrency.avgMs)} ms).`);
    if (t.slowInputs?.[a]?.consistentCount) recs.push(`${x.label}: enviar o ranking de consultas lentas (${t.slowInputs[a].consistentCount} sempre lentas) para análise do Inventário.`);
  }
  let headline;
  if (smoke) headline = 'Smoke: valida acesso, massa e latência de referência. Não mede capacidade.';
  else {
    // O objetivo do teste e o TPS maximo por API; a meta e referencia (ainda a definir)
    const parts = apis.map((a) => `${perApi[a].label} ${perApi[a].maxSustainedTps == null ? 'nenhum estágio' : fmt(perApi[a].maxSustainedTps) + ' TPS'}`);
    headline = `TPS máximo sustentado: ${parts.join(', ')}.`;
    if (tested && ok === tested && ok === apis.length) headline += ` Todas atingem a meta de referência de ${target} TPS.`;
    else if (ok) headline += ` ${ok} de ${apis.length} atinge(m) a meta de referência de ${target} TPS.`;
    else headline += ` Meta de referência: ${target} TPS por API.`;
  }
  return { headline, lines, recommendations: [...new Set(recs)] };
}

