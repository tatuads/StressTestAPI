// StressTestAPI - servidor web (sem framework) + motor de carga.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import https from 'node:https';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LIMITS, DEFAULT_FUNCTIONAL_RULES } from './lib/apis.js';
import { DEFAULT_APIS, DEFAULT_APP, GATEWAY_KINDS, sanitizeApi, sanitizeApp, sanitizeFolder, folderChain, effectiveDef, compileApi, METHODS, BODY_MODES, MASSA_FIELDS, DYNAMIC_HELP } from './lib/request.js';
import { SOURCE_TYPES, FIELD_DEFS, FILTER_OPS, FILE_EXT, listFiles, inspect, sanitizeSource, loadSource, defaultSource, guessFields, findRow, resolveFile } from './lib/sources.js';
import { evaluateChecks, CHECK_MAX_BODY, CHECK_TYPES } from './lib/checks.js';
import { AuthSet, AuthProvider, AUTH_TYPES, SECRET_FIELDS, PROFILE_TEMPLATE, sanitizeProfile, requiredSecrets, supports } from './lib/auth.js';
import { Runner } from './lib/runner.js';
import { analyze } from './lib/analysis.js';
import { KeepAwake } from './lib/keepawake.js';
import { ScriptRunner } from './lib/script.js';
import { MockManager, fakeAuth, normalizeMockCfg, MOCK_DEFAULTS } from './lib/rehearsal.js';
import { buildStages, MODES, TPS_OPTIONS } from './public/shared/plan.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const TESTS = path.join(DATA, 'tests');
const SCRIPTS = path.join(DATA, 'scripts');
const LIMITS_FILE = path.join(DATA, 'apim-limits.json');
// pasta das fontes de dados (planilhas e CSV); MASSA_FILE so e usado para criar a fonte "Massa padrao" na primeira vez
const FONTE_DIR = path.resolve(process.env.FONTE_DIR || path.join(ROOT, 'fonte'));
const MASSA_FILE = process.env.MASSA_FILE || path.join(FONTE_DIR, 'MassaTestePerfomance2.xlsx');
const UPLOAD_MAX = 50 * 1024 * 1024;
const PORT = Number(process.env.PORT) || 8090;
const HOST = process.env.HOST || '127.0.0.1';

fs.mkdirSync(TESTS, { recursive: true });
fs.mkdirSync(SCRIPTS, { recursive: true });
fs.mkdirSync(FONTE_DIR, { recursive: true });

let limits = fs.existsSync(LIMITS_FILE) ? JSON.parse(fs.readFileSync(LIMITS_FILE, 'utf8')) : structuredClone(DEFAULT_LIMITS);
if (!fs.existsSync(LIMITS_FILE)) fs.writeFileSync(LIMITS_FILE, JSON.stringify(limits, null, 2));

// APIs testadas (cadastro estilo Postman). Na primeira execucao recebe as 3 APIs originais,
// com os limites do APIM que estiverem em apim-limits.json.
const APIS_FILE = path.join(DATA, 'apis.json');
let API_LIST = [];
let API_DEFS = {}; // id -> definicao, na ordem do cadastro
function setApis(list) {
  API_LIST = list;
  API_DEFS = Object.fromEntries(list.map((a) => [a.id, a]));
}
function saveApis() { fs.writeFileSync(APIS_FILE, JSON.stringify(API_LIST, null, 2)); }
if (fs.existsSync(APIS_FILE)) {
  setApis(JSON.parse(fs.readFileSync(APIS_FILE, 'utf8')));
} else {
  setApis(DEFAULT_APIS.map((a) => {
    const l = limits.apis?.[a.id];
    return { ...structuredClone(a), limit: l ? { ...a.limit, ...l } : a.limit, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  }));
  saveApis();
}

// Aplicacoes: pasta/dominio que agrupa APIs, com URL base, variaveis e headers comuns.
// Na primeira execucao as 3 APIs originais vao para a aplicacao "APIs TMF (APIM)".
const APPS_FILE = path.join(DATA, 'apps.json');
let APP_LIST = [];
let APP_DEFS = {};
function setApps(list) {
  APP_LIST = list;
  APP_DEFS = Object.fromEntries(list.map((a) => [a.id, a]));
}
function saveApps() { fs.writeFileSync(APPS_FILE, JSON.stringify(APP_LIST, null, 2)); }
if (fs.existsSync(APPS_FILE)) {
  setApps(JSON.parse(fs.readFileSync(APPS_FILE, 'utf8')));
} else {
  setApps([{ ...structuredClone(DEFAULT_APP), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]);
  saveApps();
  const seeds = new Set(DEFAULT_APIS.map((a) => a.id));
  setApis(API_LIST.map((a) => (seeds.has(a.id) && !a.appId ? { ...a, appId: DEFAULT_APP.id } : a)));
  saveApis();
}
// A aplicacao original recebe, uma vez, o gateway que estava fixo em apim-limits.json (APIM de producao)
if (APP_DEFS[DEFAULT_APP.id] && APP_DEFS[DEFAULT_APP.id].gateway === undefined && limits.source) {
  const name = (String(limits.source).match(/APIM\s+(\S+)/) || [])[1] || '';
  setApps(APP_LIST.map((a) => (a.id === DEFAULT_APP.id ? {
    ...a,
    gateway: { kind: 'azure-apim', name, description: String(limits.source), analyzedAt: String(limits.analyzedAt || ''), notes: [...(limits.notes || [])] },
  } : a)));
  saveApps();
}
const appOf = (api) => API_DEFS[api]?.appId || null;
const folderIdsOf = (appId) => (APP_DEFS[appId]?.folders || []).map((f) => f.id);

const RULES_FILE = path.join(DATA, 'functional-rules.json');
let functionalRules = fs.existsSync(RULES_FILE) ? JSON.parse(fs.readFileSync(RULES_FILE, 'utf8')) : structuredClone(DEFAULT_FUNCTIONAL_RULES);
if (!fs.existsSync(RULES_FILE)) fs.writeFileSync(RULES_FILE, JSON.stringify(functionalRules, null, 2));

function sanitizeRules(list) {
  if (!Array.isArray(list)) throw new Error('Lista de regras inválida.');
  return list.slice(0, 50).map((r, i) => {
    const api = r.api === '*' || API_DEFS[r.api] ? r.api : null;
    const status = Number(r.status);
    if (!api) throw new Error(`Regra ${i + 1}: API inválida.`);
    if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error(`Regra ${i + 1}: código HTTP inválido.`);
    if (status === 429 || status >= 500) throw new Error(`Regra ${i + 1}: 429 e 5xx não podem ser considerados funcionais.`);
    return {
      api, status,
      contains: String(r.contains || '').trim().slice(0, 200),
      description: String(r.description || '').trim().slice(0, 200),
    };
  });
}

// Perfis de autenticacao: so configuracao nao secreta (os segredos chegam a cada uso e nunca vao para disco)
const PROFILES_FILE = path.join(DATA, 'auth-profiles.json');
let authProfiles = [];
try { authProfiles = fs.existsSync(PROFILES_FILE) ? JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8')) : []; } catch (e) { console.error(`[credenciais] ${PROFILES_FILE} ilegível: ${e.message}`); }
if (!Array.isArray(authProfiles)) authProfiles = [];
function saveProfiles() { fs.writeFileSync(PROFILES_FILE, JSON.stringify(authProfiles, null, 2)); }
const PID_RE = /^P[0-9a-f]{12}$/;
function profilePublic(p) {
  return {
    ...p, apps: p.apps || [], typeLabel: AUTH_TYPES[p.type]?.label || p.type, secrets: requiredSecrets(p),
    missingApis: p.apis.filter((a) => !API_DEFS[a]), missingApps: (p.apps || []).filter((a) => !APP_DEFS[a]),
    // APIs que o perfil atende hoje (marcadas + todas as das aplicacoes marcadas)
    coveredApis: API_LIST.filter((a) => supports(p, a.id, appOf)).map((a) => a.id),
  };
}
// Credenciais do teste: { selection: { api: profileId }, secrets: { profileId: { campo: valor } } }
function authFrom(body, apis) {
  const a = body.auth || {};
  return AuthSet.build(apis, authProfiles, a.selection || {}, a.secrets || {}, appOf);
}

// ---------- fontes de dados (lib/sources.js) ----------
// Cadastro em data/sources.json; registros em memoria (SOURCE_DATA). Na primeira execucao a massa
// usada ate aqui vira a fonte "Massa padrao".
const SOURCES_FILE = path.join(DATA, 'sources.json');
let SOURCE_LIST = [];
let SOURCE_DEFS = {};
const SOURCE_DATA = {}; // id -> { data } ou { error }
function setSources(list) {
  SOURCE_LIST = list;
  SOURCE_DEFS = Object.fromEntries(list.map((x) => [x.id, x]));
}
function saveSources() { fs.writeFileSync(SOURCES_FILE, JSON.stringify(SOURCE_LIST, null, 2)); }
if (fs.existsSync(SOURCES_FILE)) setSources(JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8')));
else {
  setSources([{ ...defaultSource(FONTE_DIR, MASSA_FILE), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]);
  saveSources();
}
const defaultSourceId = () => (SOURCE_LIST.find((x) => x.isDefault) || SOURCE_LIST[0])?.id || null;
// fonte efetiva da API: a dela, senao a da aplicacao, senao a padrao
const sourceIdOf = (def) => (def?.sourceId && SOURCE_DEFS[def.sourceId] ? def.sourceId : null)
  || (SOURCE_DEFS[APP_DEFS[def?.appId]?.sourceId] ? APP_DEFS[def.appId].sourceId : null)
  || defaultSourceId();
async function reloadSource(id) {
  const src = SOURCE_DEFS[id];
  if (!src) return;
  try {
    const data = await loadSource(FONTE_DIR, src);
    SOURCE_DATA[id] = { data };
    console.log(`[fonte] ${src.name}: ${data.rows.length} registros (${src.file}${src.sheet ? `, aba ${src.sheet}` : ''})`);
  } catch (e) {
    SOURCE_DATA[id] = { error: e.message };
    console.error(`[fonte] ${src.name}: ${e.message}`);
  }
}
for (const x of SOURCE_LIST) await reloadSource(x.id);
function checkSourceRef(x) { if (x.sourceId && !SOURCE_DEFS[x.sourceId]) throw new Error('Fonte de dados não encontrada.'); }
const columnsOf = (sid) => SOURCE_DATA[sid]?.data?.columns || [];
// Para o motor: registros da fonte gravada na definicao efetiva da API (plan.apiDefs[api].sourceId)
function dataFor(def) {
  const sid = def.sourceId || sourceIdOf(def);
  const src = SOURCE_DEFS[sid];
  if (!src) throw new Error('nenhuma fonte de dados cadastrada (crie uma na aba Fontes)');
  const st = SOURCE_DATA[sid];
  if (!st?.data) throw new Error(st?.error || 'fonte não carregada');
  return { rows: st.data.rows, columns: st.data.columns, source: { id: sid, name: src.name, file: src.file, sheet: src.sheet } };
}
function sourcePublic(x) {
  const st = SOURCE_DATA[x.id] || {};
  const d = st.data;
  return {
    ...x, isDefault: x.id === defaultSourceId(), typeLabel: SOURCE_TYPES[x.type] || x.type,
    error: st.error || null, loaded: !!d, rows: d?.rows.length ?? null, columnsLoaded: d?.columns || [], sheetsLoaded: d?.sheets || [],
    filteredOut: d?.filteredOut || 0, fieldCounts: d?.fieldCounts || {}, loadedAt: d?.loadedAt || null,
    // APIs e aplicacoes que usam esta fonte (direto, pela aplicacao ou por ser a padrao)
    apis: API_LIST.filter((a) => sourceIdOf(a) === x.id).map((a) => a.id),
    apps: APP_LIST.filter((g) => g.sourceId === x.id).map((g) => g.id),
  };
}
// APIs aptas a usar a fonte: as que so usam campos/colunas que ela tem, com quantos registros sorteaveis
function aptApis(sid) {
  const st = SOURCE_DATA[sid];
  return API_LIST.map((a) => {
    const def = effectiveDef(a, APP_DEFS[a.appId] || null, 'http://x');
    const c = compileApi(def, { columns: st?.data?.columns || [] });
    const missing = c.errors.filter((e) => e.includes('não encontrada')).map((e) => (e.match(/\{\{(.+?)\}\}/) || [])[1]).filter(Boolean);
    const usable = st?.data && !missing.length && c.massaFields.length ? st.data.rows.filter((r) => c.hasField(r)).length : null;
    return {
      id: a.id, label: a.label, appName: APP_DEFS[a.appId]?.name || null, current: sourceIdOf(a) === sid, own: a.sourceId === sid,
      currentName: SOURCE_DEFS[sourceIdOf(a)]?.name || null,
      fields: c.massaFields, missing, apt: !missing.length && !!c.massaFields.length, usesData: !!c.massaFields.length, usable,
    };
  });
}
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error(`Arquivo maior que ${limit / 1024 / 1024} MB.`)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const runner = new Runner({ testsDir: TESTS, getData: dataFor, getLimits: () => limits });
const keepAwake = new KeepAwake();
const mock = new MockManager(); // modo de ensaio
let script = null; // criado apos normalizePlan/loadTest (definidos abaixo)

// Impede a suspensao da maquina enquanto houver teste ou roteiro rodando
setInterval(() => {
  const busy = runner.isRunning() || script?.isRunning();
  if (busy && !keepAwake.active && !keepAwake.error) keepAwake.start('Teste de carga em execução');
  if (!busy && keepAwake.active) keepAwake.stop();
  if (!busy && mock.running) mock.stop();
  if (!busy) keepAwake.error = null;
}, 2000);

// ---------- utilitarios HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Corpo muito grande')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const txt = Buffer.concat(chunks).toString('utf8');
      try { resolve(txt ? JSON.parse(txt) : {}); } catch { reject(new Error('JSON inválido')); }
    });
    req.on('error', reject);
  });
}

const ID_RE = /^T\d{8}-\d{6}$/;
const testFile = (id, ext) => path.join(TESTS, `${id}.${ext}`);

function apiDefsPublic() {
  return Object.fromEntries(API_LIST.map((a) => [a.id, {
    key: a.id, ...a, appId: a.appId || null, folderId: a.folderId || null, appName: APP_DEFS[a.appId]?.name || null,
    folderPath: folderChain(APP_DEFS[a.appId], a.folderId).map((f) => f.name),
    apimApi: a.apimApi || a.name, apimOperation: a.apimOperation || '-',
  }]));
}
function appsPublic() {
  return APP_LIST.map((a) => ({ ...a, folders: a.folders || [], apis: API_LIST.filter((x) => x.appId === a.id).map((x) => x.id) }));
}
function updateApp(id, fn) {
  setApps(APP_LIST.map((a) => (a.id === id ? { ...fn(a), updatedAt: new Date().toISOString() } : a)));
  saveApps();
}

// Limites do APIM: notas da analise + limite cadastrado em cada API
function limitsView() {
  return { ...limits, apis: Object.fromEntries(API_LIST.filter((a) => a.limit).map((a) => [a.id, a.limit])) };
}

function normalizePlan(body) {
  const p = body.plan || {};
  const apis = (p.apis || []).filter((a) => API_DEFS[a]);
  if (!apis.length) throw new Error('Selecione ao menos uma API.');
  if (!MODES[p.mode]) throw new Error('Modalidade inválida.');
  const stages = buildStages(p.mode, p.modeParams || {});
  // URL base geral (APIs avulsas que usam {{baseUrl}}) e uma por aplicacao, ja preenchida com a da aplicacao
  const baseUrl = String(p.baseUrl || '').trim().replace(/\/+$/, '');
  if (baseUrl && !/^https?:\/\/[^\s/]+/.test(baseUrl)) throw new Error('URL base inválida.');
  const appBaseUrls = {};
  for (const a of apis) {
    const app = APP_DEFS[API_DEFS[a].appId];
    if (!app || appBaseUrls[app.id] != null) continue;
    const u = String(p.appBaseUrls?.[app.id] ?? app.baseUrl ?? '').trim().replace(/\/+$/, '');
    if (u && !/^https?:\/\/[^\s/]+/.test(u)) throw new Error(`URL base do domínio ${app.name} inválida.`);
    appBaseUrls[app.id] = u;
  }
  const effective = Object.fromEntries(apis.map((a) => {
    const app = APP_DEFS[API_DEFS[a].appId] || null;
    // a fonte de dados escolhida fica gravada na definicao efetiva (o teste registra de onde vieram os dados)
    return [a, { ...effectiveDef(API_DEFS[a], app, app ? appBaseUrls[app.id] : baseUrl), sourceId: sourceIdOf(API_DEFS[a]) }];
  }));
  const c = p.criteria || {};
  const n = (v, d, min, max) => { const x = Number(v); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : d; };
  const rehearsal = p.rehearsal ? { mock: normalizeMockCfg(p.rehearsal.mock) } : null;
  // variaveis que nao existem na API nem na massa param o teste antes de comecar
  for (const a of apis) {
    const c = compileApi(rehearsal ? { ...effective[a], baseUrl: effective[a].baseUrl || 'http://127.0.0.1' } : effective[a], { columns: columnsOf(effective[a].sourceId) });
    if (c.errors.length) throw new Error(`API ${API_DEFS[a].label}: ${c.errors[0]}`);
  }
  let name = String(p.name || '').trim().slice(0, 120) || `${MODES[p.mode].label} - ${apis.map((a) => API_DEFS[a].label).join(', ')}`;
  if (rehearsal && !name.startsWith('[ENSAIO]')) name = `[ENSAIO] ${name}`;
  return {
    rehearsal,
    name,
    description: String(p.description || '').slice(0, 2000),
    baseUrl,
    appBaseUrls,
    apis,
    mode: p.mode,
    modeParams: p.modeParams || {},
    stages,
    targetTps: n(p.targetTps, 500, 1, 100000),
    maxInFlight: Math.round(n(p.maxInFlight, 5000, 10, 20000)),
    criteria: {
      timeoutMs: Math.round(n(c.timeoutMs, 30000, 1000, 120000)),
      slaP95Ms: Math.round(n(c.slaP95Ms, 2000, 50, 120000)),
      slaP95ByApi: Object.fromEntries(apis.map((a) => [a, Math.round(n(c.slaP95ByApi?.[a], n(c.slaP95Ms, 2000, 50, 120000), 50, 120000))])),
      maxErrorPct: n(c.maxErrorPct, 1, 0, 100),
      minAchievedPct: n(c.minAchievedPct, 95, 0, 100),
      stopOnFail: c.stopOnFail !== false,
      functionalRules: structuredClone(functionalRules),
      count404AsSuccess: c.count404AsSuccess === true,
      abortErrorPct: n(c.abortErrorPct, 50, 0, 100),
    },
    // copia das definicoes efetivas (com aplicacao e URL base): o teste registra exatamente o que foi chamado
    apiDefs: effective,
  };
}

// Le o teste e recalcula a analise com a versao atual (testes antigos ganham os novos insights)
function loadTest(id) {
  if (!ID_RE.test(id) || !fs.existsSync(testFile(id, 'json'))) return null;
  const t = JSON.parse(fs.readFileSync(testFile(id, 'json'), 'utf8'));
  try { t.analysis = analyze(t); } catch (e) { console.error(`[analise] ${id}: ${e.message}`); }
  return t;
}

function listTests() {
  return fs.readdirSync(TESTS).filter((f) => f.endsWith('.json')).map((f) => {
    try {
      const t = JSON.parse(fs.readFileSync(path.join(TESTS, f), 'utf8'));
      return {
        id: t.id, name: t.name, createdAt: t.createdAt, durationSec: t.durationSec, status: t.status,
        mode: t.plan.mode, apis: t.plan.apis, peakTps: Math.max(...t.plan.stages.map((s) => s.tps)),
        stagesRun: t.stages.length, targetTps: t.plan.targetTps, rehearsal: !!t.plan.rehearsal,
        perApi: Object.fromEntries(Object.entries(t.analysis.perApi).map(([k, v]) => [k, {
          maxSustainedTps: v.maxSustainedTps, verdict: v.verdict, successPct: v.totals.successPct, sent: v.totals.sent,
          p95FirstStage: t.stages[0]?.apis?.[k]?.latency?.p95 ?? null,
        }])),
        hasCsv: fs.existsSync(testFile(t.id, 'csv')),
      };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.id.localeCompare(a.id));
}

function exportHtml(t) {
  const css = fs.readFileSync(path.join(PUBLIC, 'report.css'), 'utf8');
  const js = fs.readFileSync(path.join(PUBLIC, 'report.js'), 'utf8');
  const data = JSON.stringify(t).replace(/</g, '\\u003c');
  const title = `Relatório de capacidade - ${t.name}`.replace(/[<>&"]/g, '');
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<script>var m='light';try{if(localStorage.getItem('sto.theme')==='dark')m='dark';}catch(e){}document.documentElement.setAttribute('data-theme',m);</script>
<title>${title}</title><style>${css}</style></head>
<body class="sr-export"><main id="report" class="sr-page"></main>
<script>${js}</script>
<script>window.StressReport.render(document.getElementById('report'), ${data}, { exported: true });</script>
</body></html>`;
}

// ---------- roteiros (relatorio consolidado) ----------
const SID_RE = /^R\d{8}-\d{6}$/;
const scriptFile = (id) => path.join(SCRIPTS, `${id}.json`);
function saveScript(rec) { fs.writeFileSync(scriptFile(rec.id), JSON.stringify(rec, null, 2)); }
function listScripts() {
  return fs.readdirSync(SCRIPTS).filter((f) => f.endsWith('.json')).map((f) => {
    try { return JSON.parse(fs.readFileSync(path.join(SCRIPTS, f), 'utf8')); } catch { return null; }
  }).filter(Boolean).map((r) => {
    if (r.running && !(script?.isRunning() && script.state?.id === r.id)) { r.running = false; r.status = 'stopped'; r.stopReason = r.stopReason || 'Servidor encerrado durante o roteiro'; }
    return r;
  }).sort((a, b) => b.id.localeCompare(a.id));
}
// Roteiro + testes completos de cada passo (os que ainda existem no historico)
function loadScriptFull(id) {
  if (!SID_RE.test(id) || !fs.existsSync(scriptFile(id))) return null;
  const rec = listScripts().find((r) => r.id === id);
  const tests = {};
  for (const s of rec.steps) if (s.testId && !tests[s.testId]) { const t = loadTest(s.testId); if (t) tests[s.testId] = t; }
  return { script: rec, tests };
}
function exportScriptHtml(full) {
  const css = fs.readFileSync(path.join(PUBLIC, 'report.css'), 'utf8');
  const js = fs.readFileSync(path.join(PUBLIC, 'report.js'), 'utf8');
  const data = JSON.stringify(full).replace(/</g, '\\u003c');
  const title = `Relatório do roteiro - ${full.script.title}`.replace(/[<>&"]/g, '');
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<script>var m='light';try{if(localStorage.getItem('sto.theme')==='dark')m='dark';}catch(e){}document.documentElement.setAttribute('data-theme',m);</script>
<title>${title}</title><style>${css}</style></head>
<body class="sr-export"><main id="report" class="sr-page"></main>
<script>${js}</script>
<script>var D=${data};window.StressReport.renderScript(document.getElementById('report'), D.script, D.tests, { exported: true });</script>
</body></html>`;
}

// Comparacao de 2 a 6 testes em HTML autocontido (mesmo renderizador da tela)
function exportCompareHtml(tests) {
  const css = fs.readFileSync(path.join(PUBLIC, 'report.css'), 'utf8');
  const js = fs.readFileSync(path.join(PUBLIC, 'report.js'), 'utf8');
  const data = JSON.stringify(tests).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<script>var m='light';try{if(localStorage.getItem('sto.theme')==='dark')m='dark';}catch(e){}document.documentElement.setAttribute('data-theme',m);</script>
<title>Comparação entre testes</title><style>${css}</style></head>
<body class="sr-export"><main id="report" class="sr-page"></main>
<script>${js}</script>
<script>window.StressReport.renderCompare(document.getElementById('report'), ${data}, { exported: true });</script>
</body></html>`;
}

script = new ScriptRunner({ runner, normalizePlan, loadTest, save: saveScript });

// ---------- envio avulso (botao Enviar da tela de APIs) ----------
const TRY_MAX_BODY = 20000;
async function tryRequest(def, b, keepProv) {
  const baseUrl = String(b.baseUrl || '').trim().replace(/\/+$/, '');
  if (baseUrl && !/^https?:\/\/[^\s/]+/.test(baseUrl)) throw new Error('URL base inválida.');
  const sid = sourceIdOf(def);
  const src = SOURCE_DEFS[sid];
  const c = compileApi(effectiveDef(def, APP_DEFS[def.appId] || null, baseUrl), { columns: columnsOf(sid) });
  if (c.errors.length) throw new Error(c.errors[0] + (src ? ` (fonte de dados: ${src.name})` : ''));
  let row = { line: null, cols: {} };
  if (c.massaFields.length) {
    if (!src) throw new Error('Nenhuma fonte de dados cadastrada: crie uma na aba Fontes.');
    const st = SOURCE_DATA[sid];
    if (!st?.data) throw new Error(`Fonte de dados ${src.name} não carregada${st?.error ? `: ${st.error}` : ''}.`);
    const pool = st.data.rows.filter((r) => c.hasField(r));
    if (!pool.length) throw new Error(`Nenhum registro da fonte ${src.name} tem ${c.massaFields.join(', ')} preenchidos.`);
    if (b.line != null && String(b.line).trim()) {
      row = findRow(pool, b.line);
      if (!row) throw new Error(`Linha "${b.line}" não encontrada entre os registros da massa com ${c.massaFields.join(', ')} preenchidos. Use o número da linha ou Aba:linha.`);
    } else row = pool[Math.floor(Math.random() * pool.length)];
  }
  const rq = c.build(row);
  let material = { headers: {}, query: {} };
  let tls = null;
  if (b.profileId) {
    const prof = authProfiles.find((x) => x.id === b.profileId);
    if (!prof) throw new Error('Perfil de credencial não encontrado.');
    const prov = new AuthProvider(prof, b.secrets || {});
    keepProv(prov);
    await prov.get();
    material = prov.material();
    tls = prov.tls();
  }
  const qs = new URLSearchParams(material.query).toString();
  const url = rq.url + (qs ? (rq.url.includes('?') ? '&' : '?') + qs : '');
  const headers = { Accept: 'application/json', 'User-Agent': 'StressTestAPI/1.0', ...rq.headers, ...material.headers };
  if (rq.body != null) headers['Content-Length'] = Buffer.byteLength(rq.body);
  const isHttps = url.startsWith('https:');
  const t0 = performance.now();
  const res = await new Promise((ok, ko) => {
    const r = (isHttps ? https : http).request(url, { method: rq.method, headers, ...(tls || {}), timeout: 30000 }, (resp) => {
      const chunks = [];
      let len = 0;
      resp.on('data', (d) => { if (len < CHECK_MAX_BODY) chunks.push(d); len += d.length; });
      resp.on('end', () => ok({ status: resp.statusCode, headers: resp.headers, body: Buffer.concat(chunks).toString('utf8'), bytes: len, timeMs: performance.now() - t0 }));
      resp.on('error', ko);
    });
    r.on('timeout', () => r.destroy(new Error('timeout de 30s')));
    r.on('error', (e) => ko(new Error(`Falha na requisição: ${e.code || e.message}`)));
    if (rq.body != null) r.write(rq.body);
    r.end();
  });
  // segredos da credencial nunca voltam para a tela
  const secretHeaders = new Set(Object.keys(material.headers).map((h) => h.toLowerCase()));
  const shownHeaders = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, secretHeaders.has(k.toLowerCase()) ? '***' : v]));
  let shownUrl = rq.url;
  if (qs) shownUrl += (rq.url.includes('?') ? '&' : '?') + Object.keys(material.query).map((k) => `${encodeURIComponent(k)}=***`).join('&');
  return {
    request: { method: rq.method, url: shownUrl, headers: shownHeaders, body: rq.body, massaLine: row.line, massaSheet: row.sheet || null, source: src && c.massaFields.length ? src.name : null, input: rq.input },
    response: { ...res, body: res.body.slice(0, TRY_MAX_BODY), truncated: res.bytes > TRY_MAX_BODY, timeMs: Math.round(res.timeMs) },
    // validacao da resposta (aba Validação da API), avaliada sobre o corpo completo
    checks: evaluateChecks(def.checks, res.status, res.body, res.timeMs, res.bytes > CHECK_MAX_BODY, c.tpl, row),
  };
}

// Modo de ensaio: sobe o mock com a configuracao pedida e devolve a URL e a credencial ficticia
async function prepareRehearsal(b) {
  const cfg = normalizeMockCfg(b.mockConfig);
  const url = await mock.start(cfg);
  return { url, cfg, auth: fakeAuth(Object.keys(API_DEFS)) };
}

// ---------- rotas ----------
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/config' && m === 'GET') {
    return json(res, 200, {
      apis: apiDefsPublic(), apps: appsPublic(), modes: MODES, tpsOptions: TPS_OPTIONS,
      sources: SOURCE_LIST.map((x) => { const st = SOURCE_DATA[x.id] || {}; return { id: x.id, name: x.name, file: x.file, sheet: x.sheet, isDefault: x.id === defaultSourceId(), rows: st.data?.rows.length ?? null, columns: st.data?.columns || [], error: st.error || null }; }),
      defaultSourceId: defaultSourceId(),
      sourceMeta: { types: SOURCE_TYPES, fields: FIELD_DEFS, filterOps: FILTER_OPS },
      request: { methods: METHODS, bodyModes: BODY_MODES, massaFields: MASSA_FIELDS, dynamic: DYNAMIC_HELP, checkTypes: CHECK_TYPES },
      gatewayKinds: GATEWAY_KINDS,
      running: runner.isRunning(), mockDefaults: MOCK_DEFAULTS,
      auth: { types: AUTH_TYPES, secretFields: SECRET_FIELDS, template: PROFILE_TEMPLATE },
    });
  }
  // ---------- fontes de dados ----------
  if (p === '/api/sources' && m === 'GET') return json(res, 200, SOURCE_LIST.map(sourcePublic));
  if (p === '/api/sources/files' && m === 'GET') {
    // caminho mostrado na tela: relativo a pasta do projeto (ex.: fonte/); absoluto so se a pasta estiver fora dele
    const rel = path.relative(ROOT, FONTE_DIR);
    const dir = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : FONTE_DIR;
    return json(res, 200, { dir, files: listFiles(FONTE_DIR) });
  }
  if (p === '/api/sources/inspect' && m === 'POST') {
    const b = await readBody(req);
    try {
      const r = await inspect(FONTE_DIR, b);
      return json(res, 200, { ...r, guess: guessFields(r.columns) });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  // upload de planilha/CSV para a pasta de fontes (corpo = bytes do arquivo)
  if (p === '/api/sources/upload' && m === 'POST') {
    const name = path.basename(String(url.searchParams.get('name') || '')).replace(/[^\w.\- ()À-ÿ]/g, '_').slice(0, 120);
    if (!name || name.startsWith('.') || name.startsWith('~$') || !FILE_EXT[path.extname(name).toLowerCase()]) return json(res, 400, { error: 'Envie um arquivo .xlsx ou .csv.' });
    const dest = path.join(FONTE_DIR, name);
    if (fs.existsSync(dest) && url.searchParams.get('overwrite') !== '1') return json(res, 409, { error: `Já existe ${name} na pasta de fontes.`, exists: true, name });
    let buf;
    try { buf = await readRaw(req, UPLOAD_MAX); } catch (e) { return json(res, 413, { error: e.message }); }
    if (!buf.length) return json(res, 400, { error: 'Arquivo vazio.' });
    if (path.extname(name).toLowerCase() === '.xlsx' && buf.subarray(0, 2).toString('latin1') !== 'PK') return json(res, 400, { error: 'O arquivo não é uma planilha .xlsx válida.' });
    fs.writeFileSync(dest, buf);
    // fontes que usam este arquivo sao recarregadas
    for (const x of SOURCE_LIST.filter((x) => x.file === name)) await reloadSource(x.id);
    return json(res, 200, { ok: true, name, size: buf.length });
  }
  if (p === '/api/sources' && m === 'POST') {
    const b = await readBody(req);
    let src;
    try { src = sanitizeSource(b, SOURCE_LIST); } catch (e) { return json(res, 400, { error: e.message }); }
    let id;
    do { id = `S${crypto.randomBytes(4).toString('hex')}`; } while (SOURCE_DEFS[id]);
    setSources([...SOURCE_LIST, { id, ...src, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]);
    saveSources();
    await reloadSource(id);
    return json(res, 200, sourcePublic(SOURCE_DEFS[id]));
  }
  const srcm = p.match(/^\/api\/sources\/([^/]+)(?:\/(reload|default|apis|bind|sample))?$/);
  if (srcm && SOURCE_DEFS[srcm[1]] === undefined) return json(res, 404, { error: 'Fonte não encontrada' });
  if (srcm) {
    const id = srcm[1];
    const cur = SOURCE_DEFS[id];
    const busy = () => runner.isRunning() && runner.run?.plan.apis.some((a) => runner.run.plan.apiDefs[a].sourceId === id);
    if (!srcm[2] && m === 'GET') return json(res, 200, sourcePublic(cur));
    if (!srcm[2] && m === 'PUT') {
      if (busy()) return json(res, 409, { error: 'Fonte em uso no teste em execução.' });
      const b = await readBody(req);
      let src;
      try { src = sanitizeSource(b, SOURCE_LIST, id); } catch (e) { return json(res, 400, { error: e.message }); }
      setSources(SOURCE_LIST.map((x) => (x.id === id ? { id, ...src, isDefault: x.isDefault, createdAt: x.createdAt, updatedAt: new Date().toISOString() } : x)));
      saveSources();
      await reloadSource(id);
      return json(res, 200, sourcePublic(SOURCE_DEFS[id]));
    }
    if (!srcm[2] && m === 'DELETE') {
      if (busy()) return json(res, 409, { error: 'Fonte em uso no teste em execução.' });
      // APIs e aplicacoes que apontavam para ela voltam a usar a padrao
      setApis(API_LIST.map((a) => (a.sourceId === id ? { ...a, sourceId: null } : a)));
      saveApis();
      setApps(APP_LIST.map((g) => (g.sourceId === id ? { ...g, sourceId: null } : g)));
      saveApps();
      // excluindo a padrao, a proxima da lista passa a ser a padrao (sem nenhuma, a primeira criada vira padrao)
      const wasDefault = id === defaultSourceId();
      const rest = SOURCE_LIST.filter((x) => x.id !== id);
      setSources(rest.map((x, i) => (wasDefault ? { ...x, isDefault: i === 0 } : x)));
      saveSources();
      delete SOURCE_DATA[id];
      return json(res, 200, { ok: true });
    }
    if (srcm[2] === 'reload' && m === 'POST') {
      if (busy()) return json(res, 409, { error: 'Fonte em uso no teste em execução.' });
      await reloadSource(id);
      const st = SOURCE_DATA[id];
      return json(res, st.error ? 500 : 200, { ok: !st.error, error: st.error || null, source: sourcePublic(cur) });
    }
    if (srcm[2] === 'default' && m === 'POST') {
      setSources(SOURCE_LIST.map((x) => ({ ...x, isDefault: x.id === id })));
      saveSources();
      return json(res, 200, { ok: true });
    }
    if (srcm[2] === 'apis' && m === 'GET') return json(res, 200, aptApis(id));
    if (srcm[2] === 'sample' && m === 'GET') {
      const d = SOURCE_DATA[id]?.data;
      if (!d) return json(res, 200, { error: SOURCE_DATA[id]?.error || 'Fonte não carregada.', rows: [] });
      return json(res, 200, { columns: d.columns, rows: d.rows.slice(0, 50) });
    }
    // liga (ou desliga, sourceId vazio) a fonte a uma API ou aplicacao
    if (srcm[2] === 'bind' && m === 'POST') {
      const b = await readBody(req);
      const on = b.on !== false;
      if (b.apiId) {
        if (!API_DEFS[b.apiId]) return json(res, 404, { error: 'API não encontrada' });
        setApis(API_LIST.map((a) => (a.id === b.apiId ? { ...a, sourceId: on ? id : null, updatedAt: new Date().toISOString() } : a)));
        saveApis();
      } else if (b.appId) {
        if (!APP_DEFS[b.appId]) return json(res, 404, { error: 'Domínio não encontrado' });
        updateApp(b.appId, (g) => ({ ...g, sourceId: on ? id : null }));
      } else return json(res, 400, { error: 'Informe a API ou o domínio.' });
      return json(res, 200, aptApis(id));
    }
    return json(res, 405, { error: 'Método não permitido' });
  }
  if (p === '/api/functional-rules' && m === 'GET') return json(res, 200, functionalRules);
  if (p === '/api/functional-rules' && m === 'PUT') {
    const b = await readBody(req);
    try { functionalRules = sanitizeRules(b.rules); } catch (e) { return json(res, 400, { error: e.message }); }
    fs.writeFileSync(RULES_FILE, JSON.stringify(functionalRules, null, 2));
    return json(res, 200, functionalRules);
  }
  if (p === '/api/functional-rules/reset' && m === 'POST') {
    functionalRules = structuredClone(DEFAULT_FUNCTIONAL_RULES);
    fs.writeFileSync(RULES_FILE, JSON.stringify(functionalRules, null, 2));
    return json(res, 200, functionalRules);
  }
  if (p === '/api/limits' && m === 'GET') return json(res, 200, limitsView());

  // ---------- aplicacoes ----------
  if (p === '/api/apps' && m === 'GET') return json(res, 200, appsPublic());
  if (p === '/api/apps' && m === 'POST') {
    const b = await readBody(req);
    let app;
    try { app = sanitizeApp(b, APP_LIST); checkSourceRef(app); } catch (e) { return json(res, 400, { error: e.message }); }
    let id;
    do { id = `G${crypto.randomBytes(4).toString('hex')}`; } while (APP_DEFS[id]);
    setApps([...APP_LIST, { id, ...app, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]);
    saveApps();
    return json(res, 200, appsPublic().find((a) => a.id === id));
  }
  // pastas da aplicacao (qualquer nivel)
  const fm = p.match(/^\/api\/apps\/([^/]+)\/folders(?:\/([^/]+))?$/);
  if (fm) {
    const app = APP_DEFS[fm[1]];
    if (!app) return json(res, 404, { error: 'Domínio não encontrado' });
    const fid = fm[2] || null;
    const folders = app.folders || [];
    if (!fid && m === 'POST') {
      const b = await readBody(req);
      let f;
      try { f = sanitizeFolder(b, app); } catch (e) { return json(res, 400, { error: e.message }); }
      let nid;
      do { nid = `F${crypto.randomBytes(4).toString('hex')}`; } while (folders.some((x) => x.id === nid));
      updateApp(app.id, (a) => ({ ...a, folders: [...folders, { id: nid, ...f }] }));
      return json(res, 200, { id: nid, ...f });
    }
    const cur = folders.find((f) => f.id === fid);
    if (!cur) return json(res, 404, { error: 'Pasta não encontrada' });
    if (m === 'PUT') {
      const b = await readBody(req);
      let f;
      try { f = sanitizeFolder({ name: b.name ?? cur.name, parentId: 'parentId' in b ? b.parentId : cur.parentId }, app, fid); } catch (e) { return json(res, 400, { error: e.message }); }
      updateApp(app.id, (a) => ({ ...a, folders: folders.map((x) => (x.id === fid ? { id: fid, ...f } : x)) }));
      return json(res, 200, { id: fid, ...f });
    }
    if (m === 'DELETE') {
      // o conteudo (subpastas e APIs) sobe para a pasta de cima
      const parent = cur.parentId || null;
      updateApp(app.id, (a) => ({ ...a, folders: folders.filter((x) => x.id !== fid).map((x) => (x.parentId === fid ? { ...x, parentId: parent } : x)) }));
      setApis(API_LIST.map((x) => (x.appId === app.id && x.folderId === fid ? { ...x, folderId: parent } : x)));
      saveApis();
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: 'Método não permitido' });
  }
  const gm = p.match(/^\/api\/apps\/([^/]+)$/);
  if (gm) {
    const id = gm[1];
    if (!APP_DEFS[id]) return json(res, 404, { error: 'Domínio não encontrado' });
    if (m === 'PUT') {
      const b = await readBody(req);
      let app;
      try { app = sanitizeApp(b, APP_LIST, id); checkSourceRef(app); } catch (e) { return json(res, 400, { error: e.message }); }
      updateApp(id, (a) => ({ id, ...app, folders: a.folders || [], createdAt: a.createdAt }));
      return json(res, 200, appsPublic().find((a) => a.id === id));
    }
    if (m === 'DELETE') {
      const mine = API_LIST.filter((a) => a.appId === id).map((a) => a.id);
      if (runner.isRunning() && runner.run?.plan.apis.some((a) => mine.includes(a))) return json(res, 409, { error: 'Domínio em uso no teste em execução.' });
      // as APIs continuam, como avulsas; perfis que valiam para a aplicacao passam a listar essas APIs
      // nomes repetidos entre as que viram avulsas ganham o caminho de pastas (ou a aplicacao) no nome
      const used = new Set(API_LIST.filter((a) => !a.appId).map((a) => a.label.toLowerCase()));
      setApis(API_LIST.map((a) => {
        if (a.appId !== id) return a;
        let label = a.label;
        if (used.has(label.toLowerCase())) {
          const where = folderChain(APP_DEFS[id], a.folderId).map((f) => f.name).join(' / ') || APP_DEFS[id].name;
          label = `${a.label} (${where})`;
          for (let n = 2; used.has(label.toLowerCase()); n++) label = `${a.label} (${where} ${n})`;
        }
        used.add(label.toLowerCase());
        return { ...a, label, appId: null, folderId: null };
      }));
      saveApis();
      let touched = false;
      for (const pr of authProfiles) {
        if (!(pr.apps || []).includes(id)) continue;
        pr.apps = pr.apps.filter((x) => x !== id);
        pr.apis = [...new Set([...pr.apis, ...mine])];
        touched = true;
      }
      if (touched) saveProfiles();
      setApps(APP_LIST.filter((a) => a.id !== id));
      saveApps();
      return json(res, 200, { ok: true, apisAvulsas: mine.length });
    }
    return json(res, 405, { error: 'Método não permitido' });
  }

  // ---------- cadastro de APIs ----------
  if (p === '/api/apis' && m === 'GET') return json(res, 200, apiDefsPublic());
  if (p === '/api/apis' && m === 'POST') {
    const b = await readBody(req);
    let def;
    try { def = sanitizeApi(b, API_LIST, null, Object.keys(APP_DEFS), folderIdsOf); checkSourceRef(def); } catch (e) { return json(res, 400, { error: e.message }); }
    // o identificador de uma API nova e sempre gerado aqui (um id enviado pela tela e ignorado)
    let id;
    do { id = `A${crypto.randomBytes(4).toString('hex')}`; } while (API_DEFS[id]);
    setApis([...API_LIST, { id, ...def, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]);
    saveApis();
    return json(res, 200, apiDefsPublic()[id]);
  }
  // Envia uma requisicao avulsa (botao Enviar, como no Postman) com um registro da massa
  if (p === '/api/apis/try' && m === 'POST') {
    const b = await readBody(req);
    let prov = null;
    try {
      const def = sanitizeApi(b.api || {}, [], null, Object.keys(APP_DEFS), folderIdsOf);
      const out = await tryRequest(def, b, (x) => { prov = x; });
      return json(res, 200, out);
    } catch (e) {
      return json(res, 400, { error: e.message });
    } finally {
      prov?.dispose();
    }
  }
  // mover API (arrastar na arvore): troca so aplicacao e pasta
  const mv = p.match(/^\/api\/apis\/([^/]+)\/move$/);
  if (mv && m === 'POST') {
    const cur = API_DEFS[mv[1]];
    if (!cur) return json(res, 404, { error: 'API não encontrada' });
    const b = await readBody(req);
    let def;
    try { def = sanitizeApi({ ...cur, appId: b.appId || null, folderId: b.folderId || null }, API_LIST, cur.id, Object.keys(APP_DEFS), folderIdsOf); } catch (e) { return json(res, 400, { error: e.message }); }
    // posicao na pasta: antes da API beforeId (soltar sobre ela); sem beforeId, mantem a posicao
    const moved = { ...cur, appId: def.appId, folderId: def.folderId, updatedAt: new Date().toISOString() };
    let list = API_LIST.map((a) => (a.id === cur.id ? moved : a));
    const before = b.beforeId && b.beforeId !== cur.id ? API_DEFS[b.beforeId] : null;
    if (before) {
      list = list.filter((a) => a.id !== cur.id);
      list.splice(list.findIndex((a) => a.id === before.id), 0, moved);
    }
    setApis(list);
    saveApis();
    return json(res, 200, apiDefsPublic()[cur.id]);
  }
  const am = p.match(/^\/api\/apis\/([^/]+)$/);
  if (am) {
    const id = am[1];
    const cur = API_DEFS[id];
    if (!cur) return json(res, 404, { error: 'API não encontrada' });
    if (m === 'GET') return json(res, 200, apiDefsPublic()[id]);
    if (m === 'PUT') {
      const b = await readBody(req);
      let def;
      try { def = sanitizeApi(b, API_LIST, id, Object.keys(APP_DEFS), folderIdsOf); checkSourceRef(def); } catch (e) { return json(res, 400, { error: e.message }); }
      setApis(API_LIST.map((a) => (a.id === id ? { id, ...def, createdAt: a.createdAt, updatedAt: new Date().toISOString() } : a)));
      saveApis();
      return json(res, 200, apiDefsPublic()[id]);
    }
    if (m === 'DELETE') {
      if (runner.isRunning() && runner.run?.plan.apis.includes(id)) return json(res, 409, { error: 'API em uso no teste em execução.' });
      setApis(API_LIST.filter((a) => a.id !== id));
      saveApis();
      // regras funcionais da API excluida deixam de valer
      const before = functionalRules.length;
      functionalRules = functionalRules.filter((r) => r.api !== id);
      if (functionalRules.length !== before) fs.writeFileSync(RULES_FILE, JSON.stringify(functionalRules, null, 2));
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: 'Método não permitido' });
  }
  // ---------- perfis de autenticacao ----------
  if (p === '/api/auth/profiles' && m === 'GET') return json(res, 200, authProfiles.map(profilePublic));
  if (p === '/api/auth/profiles' && m === 'POST') {
    const b = await readBody(req);
    let prof;
    try { prof = sanitizeProfile(b, Object.keys(API_DEFS), Object.keys(APP_DEFS)); } catch (e) { return json(res, 400, { error: e.message }); }
    if (authProfiles.some((x) => x.name.toLowerCase() === prof.name.toLowerCase())) return json(res, 400, { error: 'Já existe um perfil com esse nome.' });
    prof = { id: `P${crypto.randomBytes(6).toString('hex')}`, ...prof, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    authProfiles.push(prof);
    saveProfiles();
    return json(res, 200, profilePublic(prof));
  }
  // Teste de credencial: usa o perfil salvo (profileId) ou o rascunho da tela (profile) e descarta os segredos em seguida
  if (p === '/api/auth/test' && m === 'POST') {
    const b = await readBody(req);
    let prov = null;
    try {
      let prof = b.profileId ? authProfiles.find((x) => x.id === b.profileId) : null;
      if (b.profileId && !prof) throw new Error('Perfil não encontrado.');
      if (!prof) prof = sanitizeProfile(b.profile || {}, Object.keys(API_DEFS), Object.keys(APP_DEFS));
      prov = new AuthProvider(prof, b.secrets || {});
      await prov.get();
      const info = prov.info();
      const note = AUTH_TYPES[prof.type].token
        ? 'Token gerado com sucesso.'
        : 'Campos validados. Este tipo não tem etapa de token: a credencial só é confirmada pela API (rode um Smoke).';
      return json(res, 200, { ok: true, note, ...info });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    } finally {
      prov?.dispose();
    }
  }
  const pm = p.match(/^\/api\/auth\/profiles\/([^/]+)$/);
  if (pm) {
    const idx = authProfiles.findIndex((x) => x.id === pm[1]);
    if (!PID_RE.test(pm[1]) || idx < 0) return json(res, 404, { error: 'Perfil não encontrado' });
    if (m === 'DELETE') {
      authProfiles.splice(idx, 1);
      saveProfiles();
      return json(res, 200, { ok: true });
    }
    if (m === 'PUT') {
      const b = await readBody(req);
      let prof;
      try { prof = sanitizeProfile(b, Object.keys(API_DEFS), Object.keys(APP_DEFS)); } catch (e) { return json(res, 400, { error: e.message }); }
      if (authProfiles.some((x, i) => i !== idx && x.name.toLowerCase() === prof.name.toLowerCase())) return json(res, 400, { error: 'Já existe um perfil com esse nome.' });
      authProfiles[idx] = { id: authProfiles[idx].id, ...prof, createdAt: authProfiles[idx].createdAt, updatedAt: new Date().toISOString() };
      saveProfiles();
      return json(res, 200, profilePublic(authProfiles[idx]));
    }
    if (m === 'GET') return json(res, 200, profilePublic(authProfiles[idx]));
    return json(res, 405, { error: 'Método não permitido' });
  }
  if (p === '/api/run' && m === 'POST') {
    const b = await readBody(req);
    if (script.isRunning()) return json(res, 409, { error: 'Há um roteiro em execução. Pare o roteiro antes de iniciar um teste avulso.' });
    let auth = null;
    try {
      if (b.rehearsal) {
        const rh = await prepareRehearsal(b);
        b.plan = { ...b.plan, baseUrl: rh.url, rehearsal: { mock: rh.cfg } };
        auth = rh.auth;
      }
      const plan = normalizePlan(b);
      auth = auth || authFrom(b, plan.apis);
      const id = await runner.start(plan, auth, { ownsAuth: true });
      console.log(`[teste] ${id} iniciado: ${plan.mode}, APIs ${plan.apis.join(',')}, ${plan.stages.length} estágio(s)`);
      return json(res, 200, { id });
    } catch (e) {
      auth?.dispose();
      return json(res, 400, { error: e.message });
    }
  }
  if (p === '/api/run/stop' && m === 'POST') {
    if (script.isRunning()) script.stop();
    else runner.stop();
    return json(res, 200, { ok: true });
  }
  if (p === '/api/run/status' && m === 'GET') {
    const st = runner.status();
    st.keepAwake = { active: keepAwake.active, method: keepAwake.method, error: keepAwake.error };
    st.script = script.isRunning() ? { running: true, title: script.state.title, current: script.state.current, total: script.state.steps.length, pauseUntil: script.state.pauseUntil } : null;
    return json(res, 200, st);
  }

  if (p === '/api/script/run' && m === 'POST') {
    const b = await readBody(req);
    let auth = null;
    try {
      let extra = {};
      if (b.rehearsal) {
        const rh = await prepareRehearsal(b);
        auth = rh.auth;
        extra = { baseUrl: rh.url, rehearsal: { mock: rh.cfg } };
      } else {
        // uma credencial por API, cobrindo todas as APIs dos passos habilitados
        const apis = [...new Set((b.steps || []).filter((s) => s && s.enabled !== false).flatMap((s) => s.plan?.apis || []))].filter((a) => API_DEFS[a]);
        auth = authFrom(b, apis);
      }
      const steps = (b.steps || []).map((s) => ({ ...s, plan: { plan: { ...s.plan, ...extra } } }));
      await script.start({ steps, pauseSec: b.pauseSec, auth, rehearsal: !!b.rehearsal, title: b.rehearsal && !String(b.title || '').startsWith('[ENSAIO]') ? `[ENSAIO] ${b.title || 'Roteiro'}` : b.title });
      console.log(`[roteiro] iniciado: ${steps.filter((s) => s.enabled !== false).length} passo(s)`);
      return json(res, 200, script.status());
    } catch (e) {
      if (!script.isRunning() || script.state?.auth !== auth) auth?.dispose();
      return json(res, 400, { error: e.message });
    }
  }
  if (p === '/api/script/stop' && m === 'POST') {
    script.stop();
    return json(res, 200, { ok: true });
  }
  if (p === '/api/script/status' && m === 'GET') return json(res, 200, script.status());

  if (p === '/api/scripts' && m === 'GET') return json(res, 200, listScripts());
  const sm = p.match(/^\/api\/scripts\/([^/]+)(\/export)?$/);
  if (sm) {
    const id = sm[1];
    if (!SID_RE.test(id) || !fs.existsSync(scriptFile(id))) return json(res, 404, { error: 'Roteiro não encontrado' });
    if (m === 'DELETE') {
      if (script.isRunning() && script.state?.id === id) return json(res, 409, { error: 'Roteiro em execução' });
      fs.rmSync(scriptFile(id), { force: true }); // os testes de cada passo continuam no historico
      return json(res, 200, { ok: true });
    }
    if (m !== 'GET') return json(res, 405, { error: 'Método não permitido' });
    const full = loadScriptFull(id);
    if (sm[2]) {
      return send(res, 200, exportScriptHtml(full), {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="roteiro-${id}.html"`,
      });
    }
    return json(res, 200, full);
  }
  if (p === '/api/tests' && m === 'GET') return json(res, 200, listTests());
  // comparacao exportada: /api/compare/export?ids=T1,T2,... (2 a 6 testes, em ordem cronologica)
  if (p === '/api/compare/export' && m === 'GET') {
    const ids = [...new Set(String(url.searchParams.get('ids') || '').split(','))].filter((x) => ID_RE.test(x)).sort();
    if (ids.length < 2 || ids.length > 6) return json(res, 400, { error: 'Informe de 2 a 6 testes.' });
    const tests = ids.map((x) => (fs.existsSync(testFile(x, 'json')) ? loadTest(x) : null));
    if (tests.some((x) => !x)) return json(res, 404, { error: 'Teste não encontrado' });
    return send(res, 200, exportCompareHtml(tests), {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': `attachment; filename="StressTestAPI_comparacao_${ids[0]}_${ids.length}testes.html"`,
    });
  }
  // exclusao em lote no historico
  if (p === '/api/tests/delete' && m === 'POST') {
    const b = await readBody(req);
    const ids = (Array.isArray(b.ids) ? b.ids : []).filter((x) => ID_RE.test(x));
    const running = runner.isRunning() ? runner.run?.id : null;
    let removed = 0;
    for (const x of ids) {
      if (x === running) continue;
      for (const ext of ['json', 'csv']) if (fs.existsSync(testFile(x, ext))) { fs.rmSync(testFile(x, ext), { force: true }); if (ext === 'json') removed++; }
    }
    return json(res, 200, { removed, skipped: ids.length - removed });
  }
  const tm = p.match(/^\/api\/tests\/([^/]+)(\/(export|csv))?$/);
  if (tm) {
    const id = tm[1];
    if (!ID_RE.test(id) || !fs.existsSync(testFile(id, 'json'))) return json(res, 404, { error: 'Teste não encontrado' });
    if (m === 'DELETE' && !tm[2]) {
      if (runner.isRunning() && runner.run?.id === id) return json(res, 409, { error: 'Teste em execução' });
      for (const ext of ['json', 'csv']) fs.rmSync(testFile(id, ext), { force: true });
      return json(res, 200, { ok: true });
    }
    if (m !== 'GET') return json(res, 405, { error: 'Método não permitido' });
    if (!tm[2]) return json(res, 200, loadTest(id));
    if (tm[3] === 'export') {
      const t = loadTest(id);
      return send(res, 200, exportHtml(t), {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="StressTestAPI_${id}.html"`,
      });
    }
    if (tm[3] === 'csv') {
      if (!fs.existsSync(testFile(id, 'csv'))) return json(res, 404, { error: 'CSV não encontrado' });
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="StressTestAPI_${id}.csv"` });
      return fs.createReadStream(testFile(id, 'csv')).pipe(res);
    }
  }

  // arquivos estaticos
  if (m === 'GET') {
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
    const file = path.normalize(path.join(PUBLIC, rel));
    if (file.startsWith(PUBLIC + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return send(res, 200, fs.readFileSync(file), { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    }
  }
  return json(res, 404, { error: 'Não encontrado' });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    console.error('[erro]', e);
    if (!res.headersSent) json(res, 500, { error: e.message });
  });
});
server.listen(PORT, HOST, () => {
  console.log(`StressTestAPI em http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    keepAwake.stop();
    mock.stop();
    if (script.isRunning()) script.stop('Servidor encerrado durante o roteiro');
    if (runner.isRunning()) {
      console.log('[teste] encerrando: salvando resultado parcial...');
      runner.stop('Servidor encerrado durante o teste');
      setTimeout(() => {
        if (runner.isRunning()) {
          runner.run.status = 'stopped';
          runner.run.stopReason = 'Servidor encerrado durante o teste';
          runner.finish();
        }
        process.exit(0);
      }, 1500);
    } else process.exit(0);
  });
}
