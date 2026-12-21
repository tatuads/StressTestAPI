// Limites do APIM levantados na analise inicial e regras de respostas funcionais.

// As definicoes das APIs (metodo, URL, params, body...) ficam em data/apis.json: veja lib/request.js.

// Exemplo de levantamento das policies do APIM (az cli, leitura somente). Ajuste para o seu ambiente.
export const DEFAULT_LIMITS = {
  analyzedAt: '2026-12-14',
  source: 'APIM apim-exemplo-prd (dominio custom apim.example.com)',
  apis: {
    geographicAddress: {
      calls: 400, periodSec: 60,
      policy: 'rate-limit-by-key calls="400" renewal-period="60" na operação listGeographicAddress',
      counterKey: 'appid (ou azp) do token + id da API',
    },
    serviceQualification: {
      calls: 200, periodSec: 60,
      policy: 'rate-limit-by-key calls="200" renewal-period="60" na operação createCheckServiceQualification',
      counterKey: 'azp do token + id da API',
    },
    appointment: {
      calls: 400, periodSec: 60,
      policy: 'rate-limit-by-key calls="400" renewal-period="60" na operação listSearchTimeSlot',
      counterKey: 'appid (ou azp) do token + id da API',
    },
  },
  notes: [
    'O limite é por client app (claim appid/azp do token) e por API: cada clientId tem seu próprio contador em cada uma das 3 APIs.',
    'Quando o limite é atingido o APIM responde HTTP 429 sem chamar o backend; resultados com 429 medem o rate limit, não a capacidade do backend.',
    'As 3 APIs têm retry no APIM: condition StatusCode >= 500, count=3, interval=3s, first-fast-retry. Sob estresse cada 5xx pode virar até 4 chamadas ao backend e somar 10s+ de latência.',
    'Não há circuit breaker nos backends (geographicAddress_backend, serviceQualification_backend, appointment_backend).',
    'APIM Premium com 1 unidade e sem zonas de disponibilidade: avaliar escalar unidades antes do big moment (scale out do APIM leva de 15 a 45 min, não serve para rajada).',
    'O domínio do APIM passa por um WAF/CDN. Rajadas de um único IP podem ser bloqueadas/limitadas pelo WAF: alinhar liberação do IP gerador com segurança.',
    'Todas as APIs validam JWT (validate-jwt) com o tenant da organização.',
  ],
};

// Respostas que representam regra de negocio (o servico respondeu corretamente) e nao contam como erro.
// api: chave da API ou '*' para todas; contains: texto que deve aparecer no corpo (opcional).
export const DEFAULT_FUNCTIONAL_RULES = [
  {
    api: 'appointment',
    status: 412,
    contains: 'EC008',
    description: 'Sem slots disponíveis para o período solicitado (EC008)',
  },
];

export function matchFunctionalRule(rules, api, status, text) {
  if (!rules?.length) return -1;
  return rules.findIndex((r) => (r.api === '*' || r.api === api)
    && Number(r.status) === status
    && (!r.contains || (text || '').includes(r.contains)));
}
