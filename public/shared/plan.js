// Montagem dos estagios de cada modalidade e verificacao contra os limites do APIM.
// Compartilhado entre o navegador e o servidor.

export const TPS_OPTIONS = [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];

export const MODES = {
  smoke: {
    label: 'Smoke (validação)',
    desc: '1 TPS por API durante 30s. Valida credenciais, massa e conectividade antes de qualquer carga. Rode sempre antes das outras modalidades.',
  },
  fixed: {
    label: 'Carga constante',
    desc: 'Mantém um TPS fixo por API durante o tempo definido. Usado para validar um patamar (ex.: 500 TPS por 5 min) e a estabilidade nele.',
  },
  step: {
    label: 'Escada / Stress',
    desc: 'Sobe de 10 em 10 TPS até 100 e depois de 100 em 100 até o máximo escolhido. Identifica a capacidade máxima sustentada e o ponto de ruptura. Pode parar no primeiro estágio reprovado.',
  },
  spike: {
    label: 'Pico instantâneo (spike)',
    desc: 'Carga base, salto abrupto para o pico sem rampa e volta à base. Simula a rajada de mídia dos big moments e mostra se o ambiente aguenta sem depender de auto scaling e se recupera depois.',
  },
};

export function ladder(maxTps) {
  const out = [];
  for (let t = 10; t <= Math.min(100, maxTps); t += 10) out.push(t);
  for (let t = 200; t <= maxTps; t += 100) out.push(t);
  if (out.length === 0 || out[out.length - 1] !== maxTps) out.push(maxTps);
  return out;
}

const num = (v, min, max, name) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`Valor inválido para ${name}: ${v} (permitido ${min} a ${max})`);
  return Math.round(n);
};

export function buildStages(mode, p = {}) {
  switch (mode) {
    case 'smoke':
      return [{ tps: 1, durationSec: 30, label: 'Smoke 1 TPS' }];
    case 'fixed': {
      const tps = num(p.tps, 1, 5000, 'TPS');
      return [{ tps, durationSec: num(p.durationSec, 5, 7200, 'duração'), label: `Constante ${tps} TPS` }];
    }
    case 'step': {
      const d = num(p.stageDurationSec, 5, 3600, 'duração do estágio');
      return ladder(num(p.maxTps, 10, 5000, 'TPS máximo')).map((t) => ({ tps: t, durationSec: d, label: `${t} TPS` }));
    }
    case 'spike': {
      const base = num(p.baseTps, 1, 5000, 'TPS base');
      const peak = num(p.peakTps, 1, 5000, 'TPS pico');
      return [
        { tps: base, durationSec: num(p.baseDurationSec, 5, 3600, 'duração base'), label: `Base ${base} TPS` },
        { tps: peak, durationSec: num(p.peakDurationSec, 5, 3600, 'duração pico'), label: `Pico ${peak} TPS` },
        { tps: base, durationSec: num(p.recoveryDurationSec, 5, 3600, 'duração recuperação'), label: `Recuperação ${base} TPS` },
      ];
    }
    default:
      throw new Error(`Modalidade desconhecida: ${mode}`);
  }
}

export function planTotals(stages, apiCount) {
  const durationSec = stages.reduce((s, x) => s + x.durationSec, 0);
  const callsPerApi = stages.reduce((s, x) => s + x.tps * x.durationSec, 0);
  const peakTps = Math.max(...stages.map((s) => s.tps));
  return { durationSec, callsPerApi, totalCalls: callsPerApi * apiCount, peakTps, peakTotalTps: peakTps * apiCount };
}

// Compara o pico do plano com o rate-limit-by-key configurado no APIM.
export function checkLimits(stages, apis, limits, apiDefs) {
  const peakTps = Math.max(...stages.map((s) => s.tps));
  return apis.map((api) => {
    const l = limits?.apis?.[api];
    const def = apiDefs?.[api] || {};
    if (!l) return { api, unknown: true };
    const limitTps = l.calls / l.periodSec;
    const requiredCalls = Math.ceil(peakTps * l.periodSec);
    const recommendedCalls = Math.ceil((requiredCalls * 1.2) / 100) * 100;
    // TPS a partir do qual o 429 aparece
    const firstBlockedStage = stages.find((s) => s.tps > limitTps);
    return {
      api,
      apimApi: def.apimApi,
      apimOperation: def.apimOperation,
      limitCalls: l.calls,
      periodSec: l.periodSec,
      limitTps: Math.round(limitTps * 100) / 100,
      peakTps,
      requiredCalls,
      recommendedCalls,
      exceeded: peakTps > limitTps,
      firstBlockedTps: firstBlockedStage ? firstBlockedStage.tps : null,
    };
  });
}
