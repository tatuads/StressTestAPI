// Definicao de APIs no estilo Postman: metodo, URL, params, headers, body e variaveis {{nome}}.
// Uma API e so dados (data/apis.json); o motor compila a definicao uma vez por teste e monta cada
// requisicao a partir de um registro da massa.
//
// De onde vem o valor de {{nome}}, nesta ordem:
//   {{baseUrl}}            URL base da aplicacao da API (ou a URL base geral do teste, para API avulsa)
//   {{$guid}}, {{$timestamp}}, {{$isoTimestamp}}, {{$randomInt}}, {{$data}}, {{$data+N}}, {{$data-N}}
//                          valores dinamicos, gerados a cada requisicao
//   variaveis da API       tabela "Variáveis" da propria API (podem usar outras variaveis)
//   variaveis da aplicacao compartilhadas por todas as APIs da aplicacao (a da API tem prioridade)
//   campos da massa        line, endereco, cidade, uf, streetNr, postcode, externalId
//   colunas da fonte       qualquer coluna da fonte de dados da API (lib/sources.js), pelo nome da variavel
import crypto from 'node:crypto';
import { sanitizeChecks } from './checks.js';

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const BODY_MODES = ['none', 'json', 'text', 'form'];
export const MASSA_FIELDS = ['line', 'endereco', 'cidade', 'uf', 'streetNr', 'postcode', 'externalId'];
export const DYNAMIC_HELP = [
  ['$guid', 'UUID aleatório'],
  ['$timestamp', 'segundos desde 1970'],
  ['$isoTimestamp', 'data e hora atual ISO 8601 (UTC)'],
  ['$randomInt', 'inteiro aleatório de 0 a 1000'],
  ['$data', 'data de hoje AAAA-MM-DD'],
  ['$data+N / $data-N', 'hoje mais/menos N dias, AAAA-MM-DD'],
];
const PALETTE = ['#6c5ce7', '#e84393', '#0984e3', '#d63031', '#00a3a3', '#b8860b', '#2d3436', '#8e44ad', '#16a085', '#c0392b'];

const VAR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

// Texto -> partes literais e variaveis
export function parseTpl(s) {
  const parts = [];
  let last = 0;
  const str = String(s ?? '');
  for (const m of str.matchAll(VAR_RE)) {
    if (m.index > last) parts.push({ l: str.slice(last, m.index) });
    parts.push({ v: m[1] });
    last = m.index + m[0].length;
  }
  if (last < str.length) parts.push({ l: str.slice(last) });
  return parts;
}

function pad(n) { return String(n).padStart(2, '0'); }
function localDate(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Valor dinamico ou undefined quando o nome nao e um dinamico conhecido
function dynamic(name) {
  if (name === '$guid') return crypto.randomUUID();
  if (name === '$timestamp') return String(Math.floor(Date.now() / 1000));
  if (name === '$isoTimestamp') return new Date().toISOString();
  if (name === '$randomInt') return String(Math.floor(Math.random() * 1001));
  const m = name.match(/^\$data(?:\s*([+-])\s*(\d{1,4}))?$/);
  if (m) return localDate(m[1] ? (m[1] === '-' ? -1 : 1) * Number(m[2]) : 0);
  return undefined;
}

const kv = (list) => (Array.isArray(list) ? list : []).filter((x) => x && x.enabled !== false && String(x.key ?? '').trim());

// Compila a definicao para um teste. ctx: { baseUrl, columns: nomes das colunas da planilha }
export function compileApi(def, ctx = {}) {
  // def.baseUrl: URL base efetiva gravada no plano (aplicacao ou geral do teste)
  const baseUrl = String(def.baseUrl || ctx.baseUrl || '').replace(/\/+$/, '');
  const cols = new Set((ctx.columns || []).map(norm));
  const vars = new Map(kv(def.variables).map((v) => [String(v.key).trim(), parseTpl(v.value)]));
  const errors = [];
  const massaFields = new Set();

  // Classifica cada variavel usada (e as usadas dentro das variaveis da API)
  const seen = new Set();
  const visit = (parts, depth) => {
    for (const p of parts) {
      if (p.v == null) continue;
      const n = p.v;
      if (n === 'baseUrl') { if (!baseUrl) errors.push('{{baseUrl}} usada, mas não há URL base: preencha a do domínio (aba APIs ou Novo teste) ou, para API avulsa, a URL base geral em Novo teste.'); continue; }
      if (n.startsWith('$')) { if (dynamic(n) === undefined) errors.push(`Variável dinâmica desconhecida {{${n}}}.`); continue; }
      if (vars.has(n)) {
        if (depth > 3) { errors.push(`Variável {{${n}}} com referência circular.`); continue; }
        if (!seen.has(`${n}|${depth}`)) { seen.add(`${n}|${depth}`); visit(vars.get(n), depth + 1); }
        continue;
      }
      if (MASSA_FIELDS.includes(n) || cols.has(norm(n))) { massaFields.add(n); continue; }
      errors.push(`Variável {{${n}}} não encontrada: não é da API, nem campo ou coluna da massa.`);
    }
  };
  const urlT = parseTpl(def.url);
  const paramsT = kv(def.params).map((p) => [parseTpl(p.key), parseTpl(p.value)]);
  const headersT = kv(def.headers).map((h) => [parseTpl(h.key), parseTpl(h.value)]);
  const body = def.body || { mode: 'none' };
  const rawT = body.mode === 'json' || body.mode === 'text' ? parseTpl(body.raw) : null;
  const formT = body.mode === 'form' ? kv(body.form).map((f) => [parseTpl(f.key), parseTpl(f.value)]) : [];
  // valores das regras de validacao tambem podem usar variaveis (lib/checks.js)
  const checksT = (Array.isArray(def.checks) ? def.checks : []).filter((c) => c && c.enabled !== false && /\{\{/.test(c.value || '')).map((c) => parseTpl(c.value));
  for (const t of [urlT, ...paramsT.flat(), ...headersT.flat(), ...(rawT ? [rawT] : []), ...formT.flat(), ...checksT]) visit(t, 0);

  const field = (row, n) => {
    if (MASSA_FIELDS.includes(n)) return row?.[n];
    return row?.cols?.[norm(n)];
  };
  const resolve = (n, row, depth = 0) => {
    if (n === 'baseUrl') return baseUrl;
    if (n.startsWith('$')) return dynamic(n) ?? '';
    if (vars.has(n) && depth < 4) return render(vars.get(n), row, null, depth + 1);
    const v = field(row, n);
    return v == null ? '' : String(v);
  };
  // enc: funcao de escape aplicada so ao valor das variaveis
  function render(parts, row, enc, depth = 0) {
    let out = '';
    for (const p of parts) {
      if (p.v == null) { out += p.l; continue; }
      const v = resolve(p.v, row, depth);
      out += enc ? enc(v, p.v) : v;
    }
    return out;
  }
  // Na URL, valores entram codificados; URLs completas (baseUrl ou variavel com http...) entram como estao
  const urlEnc = (v, n) => (n === 'baseUrl' || /^https?:\/\//i.test(v) ? v : encodeURIComponent(v));
  const jsonEnc = (v) => JSON.stringify(v).slice(1, -1);
  const noCrLf = (v) => v.replace(/[\r\n]+/g, ' ');

  // URL relativa (comeca com /) usa a URL base do teste
  const relative = /^\s*\//.test(def.url || '');
  if (!relative && !/^\s*(\{\{\s*baseUrl\s*\}\}|https?:\/\/|\{\{)/i.test(def.url || '')) errors.push('A URL deve começar com http://, https://, {{baseUrl}} ou /.');
  if (relative && !baseUrl) errors.push('URL relativa (começa com /) exige URL base: a do domínio ou, para API avulsa, a URL base geral do teste.');

  const hasCt = headersT.some(([k]) => norm(render(k, {})) === 'content-type');
  const defaultCt = body.mode === 'json' ? 'application/json' : body.mode === 'form' ? 'application/x-www-form-urlencoded' : body.mode === 'text' ? 'text/plain' : null;
  const method = String(def.method || 'GET').toUpperCase();

  function build(row) {
    let url = render(urlT, row, urlEnc).trim();
    if (relative) url = baseUrl + url;
    if (paramsT.length) {
      const qs = paramsT.map(([k, v]) => `${encodeURIComponent(render(k, row))}=${encodeURIComponent(render(v, row))}`).join('&');
      url += (url.includes('?') ? '&' : '?') + qs;
    }
    const headers = {};
    for (const [k, v] of headersT) {
      const hk = noCrLf(render(k, row)).trim();
      if (hk) headers[hk] = noCrLf(render(v, row));
    }
    let bodyStr = null;
    if (rawT) bodyStr = render(rawT, row, body.mode === 'json' ? jsonEnc : null);
    else if (formT.length) bodyStr = formT.map(([k, v]) => `${encodeURIComponent(render(k, row))}=${encodeURIComponent(render(v, row))}`).join('&');
    if (bodyStr != null && defaultCt && !hasCt) headers['Content-Type'] = defaultCt;
    const m = url.match(/^(https?:\/\/[^/?#]+)(.*)$/i);
    const input = [...massaFields].map((f) => field(row, f) ?? '').join('/') || '-';
    return { method, url, origin: m ? m[1] : '', path: m ? (m[2] || '/') : url, headers, body: bodyStr, input };
  }

  // resolve {{variaveis}} de um texto qualquer com o registro da massa (valores das regras de validacao)
  const tplCache = new Map();
  const tpl = (text, row) => {
    let t = tplCache.get(text);
    if (!t) { t = parseTpl(text); if (tplCache.size < 200) tplCache.set(text, t); }
    return render(t, row);
  };

  return { method, build, tpl, errors: [...new Set(errors)], massaFields: [...massaFields], hasField: (row) => [...massaFields].every((f) => String(field(row, f) ?? '').trim() !== '') };
}

// ---------- cadastro ----------
const str = (v, max = 2000) => String(v ?? '').slice(0, max);
function rows(list, max, withEnabled = true) {
  return (Array.isArray(list) ? list : []).slice(0, max).map((x) => ({
    key: str(x?.key, 200).trim(), value: str(x?.value, 4000), ...(withEnabled ? { enabled: x?.enabled !== false } : {}),
  })).filter((x) => x.key || x.value);
}

// Valida e normaliza uma API vinda da tela. existing: APIs ja cadastradas (para cor e nome unico na aplicacao).
// appIds: aplicacoes existentes; appId vazio = API avulsa. folderIdsOf(appId): pastas da aplicacao.
export function sanitizeApi(b, existing = [], id = null, appIds = null, folderIdsOf = () => []) {
  const label = str(b.label, 80).trim();
  if (!label) throw new Error('Informe o nome da API.');
  const appId = str(b.appId, 60).trim() || null;
  if (appId && appIds && !appIds.includes(appId)) throw new Error('Domínio não encontrado.');
  // pasta (opcional) dentro da aplicacao; API avulsa nao tem pasta
  const folderId = appId ? (str(b.folderId, 60).trim() || null) : null;
  if (folderId && !folderIdsOf(appId).includes(folderId)) throw new Error('Pasta não encontrada neste domínio.');
  if (existing.some((x) => x.id !== id && (x.appId || null) === appId && (x.folderId || null) === folderId && x.label.toLowerCase() === label.toLowerCase())) {
    throw new Error(appId ? 'Já existe uma API com esse nome nesta pasta.' : 'Já existe uma API avulsa com esse nome.');
  }
  const method = String(b.method || 'GET').toUpperCase();
  if (!METHODS.includes(method)) throw new Error('Método inválido.');
  const url = str(b.url, 2000).trim();
  if (!url) throw new Error('Informe a URL.');
  const mode = BODY_MODES.includes(b.body?.mode) ? b.body.mode : 'none';
  const body = { mode, raw: mode === 'json' || mode === 'text' ? str(b.body?.raw, 100000) : '', form: mode === 'form' ? rows(b.body?.form, 100) : [] };
  if (mode === 'json') {
    // valida o JSON trocando cada variavel por 0 (vale dentro e fora de aspas)
    try { JSON.parse(body.raw.replace(VAR_RE, '0')); } catch (e) { throw new Error(`Body JSON inválido: ${e.message}`); }
  }
  const n = (v, d, min, max) => { const x = Number(v); return Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : d; };
  const calls = Number(b.limit?.calls);
  const limit = calls > 0 ? { calls: n(calls, 0, 1, 1e9), periodSec: n(b.limit?.periodSec, 60, 1, 86400), policy: str(b.limit?.policy, 300), counterKey: str(b.limit?.counterKey, 200) } : null;
  const color = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : PALETTE[existing.length % PALETTE.length];
  const def = {
    label,
    appId,
    folderId,
    name: str(b.name, 120).trim() || label,
    description: str(b.description, 500),
    method, url,
    params: rows(b.params, 100),
    headers: rows(b.headers, 50),
    body,
    variables: rows(b.variables, 100, false),
    color,
    slaP95Ms: n(b.slaP95Ms, 2000, 50, 120000),
    limit,
    apimApi: str(b.apimApi, 120).trim(),
    apimOperation: str(b.apimOperation, 120).trim(),
    // validacao da resposta (lib/checks.js)
    checks: sanitizeChecks(b.checks),
    // fonte de dados (lib/sources.js); vazio = a da aplicacao ou a padrao
    sourceId: str(b.sourceId, 60).trim() || null,
  };
  for (const h of def.headers) {
    if (/[\r\n]/.test(h.key) || /^(host|content-length|connection|transfer-encoding)$/i.test(h.key)) throw new Error(`Header ${h.key} não permitido.`);
  }
  // erros de sintaxe que nao dependem da massa
  const c = compileApi(def, { baseUrl: 'http://x', columns: [] });
  const fatal = c.errors.filter((e) => !e.includes('não encontrada'));
  if (fatal.length) throw new Error(fatal[0]);
  return def;
}

// ---------- API Gateway da aplicacao ----------
// Por onde as APIs da aplicacao passam (APIM, Kong...): nome, origem da analise e observacoes que vao para o
// relatorio. O rate limit continua em cada API (limit, apimApi, apimOperation).
export const GATEWAY_KINDS = {
  'azure-apim': { label: 'Azure API Management', short: 'APIM' },
  kong: { label: 'Kong', short: 'Kong' },
  'aws-apigw': { label: 'AWS API Gateway', short: 'API Gateway da AWS' },
  apigee: { label: 'Apigee', short: 'Apigee' },
  other: { label: 'Outro', short: 'gateway' },
};
// Nome usado nos textos da analise e do relatorio: sempre o generico "API Gateway"
// (o tipo e o nome da instancia ficam so no cadastro e no subtitulo do relatorio)
export function gatewayShort() {
  return 'API Gateway';
}
export function sanitizeGateway(g) {
  if (!g || !GATEWAY_KINDS[g.kind]) return null;   // sem tipo = sem gateway (chamada direta ao backend)
  const notes = (Array.isArray(g.notes) ? g.notes : String(g.notes || '').split(/\r?\n/)).map((x) => str(x, 600).trim()).filter(Boolean).slice(0, 30);
  const analyzedAt = str(g.analyzedAt, 10).trim();
  if (analyzedAt && !/^\d{4}-\d{2}-\d{2}$/.test(analyzedAt)) throw new Error('Data da análise do gateway inválida (use AAAA-MM-DD).');
  return { kind: g.kind, name: str(g.name, 120).trim(), description: str(g.description, 500).trim(), analyzedAt, notes };
}

// ---------- aplicacoes (pasta/dominio que agrupa APIs) ----------
export function sanitizeApp(b, existing = [], id = null) {
  const name = str(b.name, 80).trim();
  if (!name) throw new Error('Informe o nome do domínio.');
  if (existing.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('Já existe um domínio com esse nome.');
  const baseUrl = str(b.baseUrl, 500).trim().replace(/\/+$/, '');
  if (baseUrl && !/^https?:\/\/[^\s/]+/i.test(baseUrl)) throw new Error('URL base do domínio inválida (use http:// ou https://).');
  const app = {
    name,
    description: str(b.description, 500),
    baseUrl,
    variables: rows(b.variables, 100, false),
    headers: rows(b.headers, 50),
    // fonte de dados padrao das APIs da aplicacao; vazio = a fonte padrao geral
    sourceId: str(b.sourceId, 60).trim() || null,
    // API Gateway por onde as APIs da aplicacao passam (null = chamada direta)
    gateway: sanitizeGateway(b.gateway),
  };
  for (const h of app.headers) {
    if (/[\r\n]/.test(h.key) || /^(host|content-length|connection|transfer-encoding)$/i.test(h.key)) throw new Error(`Header ${h.key} não permitido.`);
  }
  return app;
}

// Definicao efetiva da API para um teste: variaveis e headers da aplicacao + os da API (a API tem prioridade)
// e a URL base que {{baseUrl}} vai usar. baseUrl: URL escolhida no teste para a aplicacao (ou a geral, se avulsa).
export function effectiveDef(def, app, baseUrl) {
  const { createdAt, updatedAt, ...d } = structuredClone(def);
  if (!app) return { ...d, app: null, path: [], baseUrl: baseUrl || '', gateway: null };
  const apiVars = new Set(d.variables.map((v) => v.key));
  const apiHeaders = new Set(d.headers.filter((h) => h.enabled !== false).map((h) => h.key.toLowerCase()));
  return {
    ...d,
    app: { id: app.id, name: app.name },
    // gateway da aplicacao no momento do teste (relatorio e textos da analise)
    gateway: app.gateway ? structuredClone(app.gateway) : null,
    // caminho de pastas ate a API (ex.: ["APIM", "TMF673 - Geographic Address"]), usado nos relatorios
    path: [app.name, ...folderChain(app, d.folderId).map((f) => f.name)],
    baseUrl: baseUrl || app.baseUrl || '',
    variables: [...app.variables.filter((v) => !apiVars.has(v.key)), ...d.variables],
    headers: [...app.headers.filter((h) => !apiHeaders.has(h.key.toLowerCase())), ...d.headers],
  };
}

// ---------- pastas (dentro de uma aplicacao, em qualquer nivel) ----------
// Pastas da raiz ate a pasta informada
export function folderChain(app, folderId) {
  const byId = new Map((app?.folders || []).map((f) => [f.id, f]));
  const out = [];
  let cur = byId.get(folderId);
  for (let i = 0; cur && i < 50; i++) { out.unshift(cur); cur = byId.get(cur.parentId); }
  return out;
}

// Valida nome e pai de uma pasta; impede ciclo (mover a pasta para dentro dela mesma)
export function sanitizeFolder(b, app, id = null) {
  const name = str(b.name, 80).trim();
  if (!name) throw new Error('Informe o nome da pasta.');
  const folders = app.folders || [];
  const parentId = str(b.parentId, 60).trim() || null;
  if (parentId && !folders.some((f) => f.id === parentId)) throw new Error('Pasta de destino não encontrada.');
  if (id && parentId && folderChain(app, parentId).some((f) => f.id === id)) throw new Error('Não é possível mover a pasta para dentro dela mesma.');
  if (folders.some((f) => f.id !== id && (f.parentId || null) === parentId && f.name.toLowerCase() === name.toLowerCase())) throw new Error('Já existe uma pasta com esse nome aqui.');
  return { name, parentId };
}

export const DEFAULT_APP = {
  id: 'apim', name: 'APIs TMF (APIM)', description: 'APIs de endereço, viabilidade e agendamento publicadas no APIM.',
  baseUrl: 'https://apim.example.com', variables: [], headers: [],
};

// As 3 APIs originais, no mesmo formato (geram exatamente as mesmas requisicoes de antes)
export const DEFAULT_APIS = [
  {
    id: 'geographicAddress', appId: 'apim', label: 'Consulta de endereço', name: 'geographicAddressManagement', color: '#257de0',
    description: '', method: 'GET', url: '{{baseUrl}}/geographicAddressManagement/geographicAddress',
    params: [{ key: 'streetNr', value: '{{streetNr}}', enabled: true }, { key: 'postcode', value: '{{postcode}}', enabled: true }],
    headers: [], body: { mode: 'none', raw: '', form: [] }, variables: [],
    slaP95Ms: 2000, apimApi: 'geographicAddressManagement', apimOperation: 'listGeographicAddress',
    limit: { calls: 400, periodSec: 60, policy: 'rate-limit-by-key calls="400" renewal-period="60" na operação listGeographicAddress', counterKey: 'appid (ou azp) do token + id da API' },
  },
  {
    id: 'serviceQualification', appId: 'apim', label: 'Consulta de viabilidade', name: 'serviceQualificationManagement', color: '#f47230',
    description: '', method: 'POST', url: '{{baseUrl}}/serviceQualificationManagement/checkServiceQualification',
    params: [], headers: [],
    body: { mode: 'json', raw: '{"action":"add","geographicAddress":{"externalId":"{{externalId}}"}}', form: [] }, variables: [],
    slaP95Ms: 3000, apimApi: 'serviceQualificationManagement', apimOperation: 'createCheckServiceQualification',
    limit: { calls: 200, periodSec: 60, policy: 'rate-limit-by-key calls="200" renewal-period="60" na operação createCheckServiceQualification', counterKey: 'azp do token + id da API' },
  },
  {
    id: 'appointment', appId: 'apim', label: 'Consulta de slot de agendamento', name: 'appointment', color: '#00b894',
    description: '', method: 'GET', url: '{{baseUrl}}/appointment/searchTimeSlot',
    params: ['externalId', 'startDateTime', 'endDateTime', 'category', 'serviceType'].map((k) => ({ key: k, value: `{{${k}}}`, enabled: true })),
    headers: [], body: { mode: 'none', raw: '', form: [] },
    variables: [
      { key: 'startDateTime', value: '{{$data+1}}T08:00:00' },
      { key: 'endDateTime', value: '{{$data+16}}T22:00:00' },
      { key: 'category', value: 'Instalacao BL VoIP' },
      { key: 'serviceType', value: 'FTTH' },
    ],
    slaP95Ms: 7000, apimApi: 'appointment', apimOperation: 'listSearchTimeSlot',
    limit: { calls: 400, periodSec: 60, policy: 'rate-limit-by-key calls="400" renewal-period="60" na operação listSearchTimeSlot', counterKey: 'appid (ou azp) do token + id da API' },
  },
];
