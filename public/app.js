import { MODES, buildStages, planTotals, checkLimits } from './shared/plan.js';
import { initAuth, loadProfiles, renderAuthPick, authStatus, collectAuth, renderCredTab, coveredByActive, hasActiveCredential, profilesList } from './auth.js';
import { renderOnboarding } from './onboarding.js';
import { initApis, renderApisTab } from './apis.js';
import { initSources, renderSourcesTab } from './sources.js';

const R = window.StressReport;
const { esc, fInt, fNum, fMs, fPct, fDate, fDur, badge, swatch } = R;
const $ = (s, el = document) => el.querySelector(s);
const form = $('#form');
$('#themeSlot').appendChild(R.themeToggle());

let CONFIG = null;
let LIMITS = null;
let lastStatus = null;
const modeState = {
  mode: 'smoke',
  params: {
    fixed: { tps: 100, durationSec: 300 },
    step: { maxTps: 500, stageDurationSec: 60 },
    spike: { baseTps: 50, peakTps: 500, baseDurationSec: 60, peakDurationSec: 120, recoveryDurationSec: 120 },
    smoke: {},
  },
};

async function api(url, opts = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const txt = await res.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = { error: txt }; }
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

// ---------- abas ----------
function showTab(name) {
  if (!name || !document.getElementById(`tab-${name}`)) return;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
  document.querySelectorAll('#tabs button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  if (name === 'novo') refreshOnboard();
  if (name === 'historico') loadHistory();
  if (name === 'massa') renderSourcesTab($('#massaView'));
  if (name === 'execucao') renderRun(lastStatus);
  if (name === 'roteiro') renderScript(true);
  if (name === 'credenciais') renderCredTab($('#credView'), refreshAuthPick);
  if (name === 'apis') renderApisTab($('#apisView'));
  window.scrollTo(0, 0);
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
}
document.querySelectorAll('#tabs button[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------- guia de primeiros passos ----------
function focusMode(k) {
  modeState.mode = k;
  renderModeCards();
  renderModeParams();
  updatePlan();
  $('#modeCards').closest('.panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function refreshOnboard() {
  if (!CONFIG) return;
  renderOnboarding($('#onboard'), { config: CONFIG, profiles: profilesList(), apiFn: api, gotoTab: showTab, focusMode });
}

// ---------- formulario ----------
// SLA padrao de cada API vem do cadastro da API (aba APIs)
const SLA_DEFAULT = new Proxy({}, { get: (_, k) => CONFIG?.apis?.[k]?.slaP95Ms ?? 2000 });
let lastSmoke = null; // { id, createdAt, p95: {api: ms} }

function slaSaved() {
  try { return JSON.parse(localStorage.getItem('sto.sla') || '{}'); } catch { return {}; }
}
function saveSla() { localStorage.setItem('sto.sla', JSON.stringify(slaValues())); }

function renderSlaInputs() {
  const saved = slaSaved();
  // como na secao 2: so as APIs cobertas pelas credenciais escolhidas ficam editaveis (no ensaio, todas)
  $('#slaInputs').innerHTML = Object.values(CONFIG.apis).map((a) => {
    const on = apiEnabled(a.key);
    return `
    <div class="sla-item ${on ? '' : 'off'}" ${on ? '' : 'title="Nenhuma credencial escolhida em 1. Credenciais cobre esta API"'}>
      <label for="sla-${a.key}"><span>${swatch(R.apiColor(a.key))}${esc(a.label)}</span></label>
      <div class="sla-input"><input id="sla-${a.key}" type="number" min="100" step="1" data-sla="${a.key}" value="${saved[a.key] || SLA_DEFAULT[a.key] || 2000}" ${on ? '' : 'disabled'}><span>ms</span></div>
      <div class="sla-meta" data-sla-meta="${a.key}"></div>
    </div>`;
  }).join('');
  updateSlaMeta();
}

function updateSlaMeta() {
  document.querySelectorAll('[data-sla-meta]').forEach((el) => {
    const k = el.dataset.slaMeta;
    const inp = document.querySelector(`[data-sla="${k}"]`);
    if (inp.disabled) { el.innerHTML = '<div>sem credencial escolhida</div>'; return; }
    const v = Number(inp.value);
    const def = SLA_DEFAULT[k];
    const isDef = v === def;
    const base = lastSmoke?.p95?.[k];
    let warn = '';
    if (base != null && v > 0 && v < base) warn = `<div class="sla-warn">Abaixo do p95 sem carga (${fInt(base)} ms): vai reprovar já no primeiro estágio.</div>`;
    el.innerHTML = `${isDef ? badge('info', 'padrão') : badge('warning', 'personalizado')}
      ${isDef ? '' : `<button type="button" class="linkbtn" data-sla-reset="${k}">usar padrão (${fInt(def)} ms)</button>`}
      <div>Padrão: ${fInt(def)} ms${base != null ? ` | Sem carga (Smoke ${fDate(lastSmoke.createdAt).split(',')[0]}): p95 ${fInt(base)} ms` : ''}</div>${warn}`;
  });
}

async function loadLastSmoke() {
  try {
    const list = await api('/api/tests');
    const sm = list.find((t) => t.mode === 'smoke' && t.status === 'completed' && !t.rehearsal);
    lastSmoke = sm ? { id: sm.id, createdAt: sm.createdAt, p95: Object.fromEntries(Object.entries(sm.perApi).map(([k, v]) => [k, v.p95FirstStage])) } : null;
  } catch { lastSmoke = null; }
  updateSlaMeta();
}

$('#slaInputs').addEventListener('input', () => { saveSla(); updateSlaMeta(); });
$('#slaInputs').addEventListener('click', (e) => {
  const k = e.target.dataset?.slaReset;
  if (!k) return;
  document.querySelector(`[data-sla="${k}"]`).value = SLA_DEFAULT[k];
  saveSla(); updateSlaMeta();
});
$('#btnSlaDefault').addEventListener('click', () => {
  document.querySelectorAll('[data-sla]:not(:disabled)').forEach((i) => { i.value = SLA_DEFAULT[i.dataset.sla]; });
  saveSla(); updateSlaMeta();
  $('#slaMsg').className = 'inline-msg ok'; $('#slaMsg').textContent = 'Valores padrão restaurados.';
});
$('#btnSlaSmoke').addEventListener('click', async () => {
  await loadLastSmoke();
  const msg = $('#slaMsg');
  if (!lastSmoke) { msg.className = 'inline-msg err'; msg.textContent = 'Nenhum Smoke real concluído no histórico (ensaios não contam).'; return; }
  document.querySelectorAll('[data-sla]:not(:disabled)').forEach((i) => {
    const b = lastSmoke.p95[i.dataset.sla];
    if (b != null) i.value = Math.ceil((b * 1.5) / 500) * 500; // arredonda para cima de 500 em 500 ms
  });
  saveSla(); updateSlaMeta();
  msg.className = 'inline-msg ok';
  msg.textContent = `Sugestão aplicada a partir do Smoke ${lastSmoke.id} (1,5x o p95, arredondado para cima em 500 ms).`;
});

// ---------- regras de respostas funcionais ----------
let RULES = [];
let rulesDirty = false;
function ruleRow(r, i) {
  const opts = [['*', 'Todas as APIs'], ...Object.values(CONFIG.apis).map((a) => [a.key, a.label])]
    .map(([k, l]) => { const off = k !== '*' && k !== r.api && !apiEnabled(k); return `<option value="${k}" ${r.api === k ? 'selected' : ''} ${off ? 'disabled' : ''}>${esc(l)}${off ? ' (sem credencial)' : ''}</option>`; }).join('');
  return `<tr data-rule="${i}" class="${r.api === '*' || apiEnabled(r.api) ? '' : 'muted-row'}">
    <td><select data-f="api">${opts}</select></td>
    <td><input data-f="status" type="number" min="100" max="499" step="1" value="${esc(r.status ?? '')}" style="width:80px"></td>
    <td><input data-f="contains" value="${esc(r.contains || '')}" placeholder="ex.: EC008"></td>
    <td><input data-f="description" value="${esc(r.description || '')}" placeholder="o que significa"></td>
    <td><button type="button" class="danger small" data-rm="${i}">Remover</button></td></tr>`;
}
function renderRules() {
  $('#rulesView').innerHTML = `<div style="overflow-x:auto"><table class="table rules"><thead><tr><th>API</th><th>HTTP</th><th>Texto no corpo (opcional)</th><th>Descrição</th><th></th></tr></thead>
    <tbody>${RULES.map(ruleRow).join('') || '<tr><td colspan="5" class="hint">Nenhuma regra: toda resposta fora de 2xx conta como erro.</td></tr>'}</tbody></table></div>
    <div class="row"><button type="button" class="secondary small" id="btnRuleAdd">Adicionar regra</button>
      <button type="button" class="secondary small" id="btnRuleSave">Salvar regras</button>
      <button type="button" class="secondary small" id="btnRuleReset">Restaurar padrão</button>
      <span id="ruleMsg" class="inline-msg"></span></div>`;
}
// redesenha as regras mantendo o que foi digitado e ainda nao salvo
function rerenderRulesKeep() {
  if (!$('#rulesView tr[data-rule]') && !RULES.length) return;
  const msg = $('#ruleMsg')?.outerHTML;
  if ($('#rulesView tr[data-rule]')) RULES = readRules();
  renderRules();
  if (msg && rulesDirty) $('#ruleMsg').outerHTML = msg;
}
function readRules() {
  return [...document.querySelectorAll('#rulesView tr[data-rule]')].map((tr) => {
    const o = {};
    tr.querySelectorAll('[data-f]').forEach((el) => { o[el.dataset.f] = el.dataset.f === 'status' ? Number(el.value) : el.value; });
    return o;
  });
}
function ruleMsg(ok, text, dirty = !ok) { rulesDirty = dirty; const m = $('#ruleMsg'); m.className = `inline-msg ${ok ? 'ok' : 'err'}`; m.textContent = text; }
$('#rulesView').addEventListener('click', async (e) => {
  const t = e.target;
  if (t.dataset.rm != null) { RULES = readRules(); RULES.splice(Number(t.dataset.rm), 1); renderRules(); ruleMsg(false, 'Alterações não salvas.'); }
  if (t.id === 'btnRuleAdd') { RULES = readRules(); RULES.push({ api: CONFIG.apis.appointment ? 'appointment' : (Object.keys(CONFIG.apis)[0] || '*'), status: '', contains: '', description: '' }); renderRules(); ruleMsg(false, 'Alterações não salvas.'); }
  if (t.id === 'btnRuleSave') {
    try { RULES = await api('/api/functional-rules', { method: 'PUT', body: JSON.stringify({ rules: readRules() }) }); renderRules(); ruleMsg(true, 'Regras salvas. Valem a partir do próximo teste.'); }
    catch (err) { ruleMsg(false, err.message); }
  }
  if (t.id === 'btnRuleReset') {
    if (!confirm('Restaurar as regras padrão (412 EC008 no agendamento)?')) return;
    RULES = await api('/api/functional-rules/reset', { method: 'POST' }); renderRules(); ruleMsg(true, 'Regras padrão restauradas.');
  }
});
$('#rulesView').addEventListener('input', () => ruleMsg(false, 'Alterações não salvas: clique em Salvar regras.'));

function slaValues() {
  const out = {};
  document.querySelectorAll('[data-sla]').forEach((i) => { out[i.dataset.sla] = Number(i.value); });
  return out;
}
function selectedApis() {
  return [...document.querySelectorAll('input[name="api"]:checked:not(:disabled)')].map((i) => i.value);
}
// API liberada para marcar: no ensaio todas; no teste real so as cobertas pelas credenciais escolhidas
function apiEnabled(a) { return isRehearsal() || !CONFIG.auth || coveredByActive(a); }

// URL base de cada aplicacao neste teste (comeca com a do cadastro; editar aqui nao altera o cadastro)
const APP_BASE = {};
function savedApiSel() {
  try { const x = JSON.parse(localStorage.getItem('sto.apiSel')); return Array.isArray(x) ? x : null; } catch { return null; }
}
// guarda tambem as marcadas que estao bloqueadas agora (voltam marcadas quando a credencial for escolhida de novo)
function saveApiSel() {
  const off = new Set([...document.querySelectorAll('input[name="api"]:disabled')].map((i) => i.value));
  const kept = (savedApiSel() || []).filter((a) => off.has(a));
  localStorage.setItem('sto.apiSel', JSON.stringify([...new Set([...selectedApis(), ...kept])]));
}

// APIs em arvore (aplicacao > pastas > APIs): marcar a aplicacao ou uma pasta marca tudo o que esta dentro
function renderApiChecks() {
  if (document.querySelector('input[name="api"]')) saveApiSel();
  const keep = new Set(savedApiSel() || Object.keys(CONFIG.apis));
  const apis = Object.values(CONFIG.apis);
  // data-anc: nos acima da API (aplicacao e pastas), para marcar/desmarcar em grupo
  const apiRow = (a, anc, d) => {
    const on = apiEnabled(a.key);
    return `<label class="tcheck tapi ${on ? '' : 'off'}" style="--d:${d}" title="${on ? esc(a.url) : 'Nenhuma credencial escolhida em 1. Credenciais cobre esta API'}">
      <input type="checkbox" name="api" value="${esc(a.key)}" data-anc=" ${anc} " ${on && keep.has(a.key) ? 'checked' : ''} ${on ? '' : 'disabled'}>
      <span class="tmethod m-${esc(a.method.toLowerCase())}">${esc(a.method)}</span>${swatch(R.apiColor(a.key))}<span class="tname">${esc(a.label)}</span>
      <small class="turl">${on ? esc(a.url) : 'sem credencial escolhida'}</small></label>`;
  };
  const count = (g, fid) => apis.filter((a) => a.appId === g.id && (fid == null || [a.folderId, ...folderAncestors(g, a.folderId)].includes(fid))).length;
  const children = (g, parentId, anc, d) => {
    let h = '';
    for (const f of (g.folders || []).filter((x) => (x.parentId || null) === parentId).sort((x, y) => x.name.localeCompare(y.name))) {
      const n = count(g, f.id);
      if (!n) continue;
      const tok = `folder:${f.id}`;
      h += `<label class="tcheck tfolder-row" style="--d:${d}"><input type="checkbox" data-node="${tok}"><span class="tname"><b>${esc(f.name)}</b></span><small>${n} API(s)</small></label>`;
      h += children(g, f.id, `${anc} ${tok}`, d + 1);
    }
    h += apis.filter((a) => a.appId === g.id && (a.folderId || null) === parentId).map((a) => apiRow(a, anc, d)).join('');
    return h;
  };
  const groups = CONFIG.apps.map((g) => {
    const n = count(g, null);
    const tok = `app:${g.id}`;
    return `<div class="appgroup">
      <div class="appgroup-h">
        ${n ? `<label class="check"><input type="checkbox" data-node="${tok}"> <b>${esc(g.name)}</b></label>` : `<b>${esc(g.name)}</b>`}
        <span class="hint" style="margin:0">${n} API(s)</span>
        ${n ? `<label class="appbase">URL base<input data-appbase="${esc(g.id)}" value="${esc(APP_BASE[g.id] ?? g.baseUrl ?? '')}" placeholder="https://..." spellcheck="false"></label>` : ''}
      </div>
      ${n ? `<div class="tcheck-tree">${children(g, null, tok, 0)}</div>` : '<p class="hint">Nenhuma API neste domínio.</p>'}
    </div>`;
  });
  const solo = apis.filter((a) => !a.appId);
  if (solo.length) {
    groups.push(`<div class="appgroup"><div class="appgroup-h"><label class="check"><input type="checkbox" data-node="solo"> <b>APIs avulsas</b></label>
      <span class="hint" style="margin:0">${solo.length} API(s) | {{baseUrl}} usa a URL base geral (em Critérios, Endpoint)</span></div>
      <div class="tcheck-tree">${solo.map((a) => apiRow(a, 'solo', 0)).join('')}</div></div>`);
  }
  const warn = !isRehearsal() && CONFIG.auth && !hasActiveCredential()
    ? '<p class="obs" style="margin:0 0 10px">Escolha uma credencial em <b>1. Credenciais</b> para liberar as APIs que ela cobre.</p>' : '';
  $('#apiChecks').innerHTML = warn + (groups.join('') || '<p class="hint">Nenhuma API cadastrada. Cadastre na aba APIs.</p>');
  syncAppChecks();
}

// pastas acima de uma pasta (para contar as APIs dentro de uma pasta, em qualquer nivel)
function folderAncestors(g, fid) {
  const byId = new Map((g.folders || []).map((f) => [f.id, f]));
  const out = [];
  let cur = byId.get(byId.get(fid)?.parentId);
  for (let i = 0; cur && i < 50; i++) { out.push(cur.id); cur = byId.get(cur.parentId); }
  return out;
}

// Estado das caixas de aplicacao/pasta: marcada, desmarcada ou parcial
function syncAppChecks() {
  document.querySelectorAll('#apiChecks [data-node]').forEach((box) => {
    const items = [...document.querySelectorAll(`#apiChecks input[name="api"][data-anc~="${CSS.escape(box.dataset.node)}"]:not(:disabled)`)];
    const on = items.filter((i) => i.checked).length;
    box.disabled = !items.length;
    box.closest('label')?.classList.toggle('off', !items.length);
    box.checked = items.length > 0 && on === items.length;
    box.indeterminate = on > 0 && on < items.length;
  });
}
$('#apiChecks').addEventListener('input', (e) => {
  const id = e.target.dataset?.appbase;
  if (id != null) { APP_BASE[id] = e.target.value; }
});
function appBaseUrls() {
  return Object.fromEntries(CONFIG.apps.map((g) => [g.id, APP_BASE[g.id] ?? g.baseUrl ?? '']));
}

function renderModeCards() {
  $('#modeCards').innerHTML = Object.entries(MODES).map(([k, m]) => `
    <label class="modecard"><input type="radio" name="mode" value="${k}" ${k === modeState.mode ? 'checked' : ''}>
      <span><b>${esc(m.label)}</b><small>${esc(m.desc)}</small></span></label>`).join('');
}

function tpsOptions(sel) {
  return CONFIG.tpsOptions.map((t) => `<option value="${t}" ${t === Number(sel) ? 'selected' : ''}>${t} TPS</option>`).join('');
}

function renderModeParams() {
  const m = modeState.mode;
  const p = modeState.params[m];
  let h = '';
  if (m === 'smoke') h = '<p class="hint">1 TPS por API durante 30 segundos. Sem parâmetros.</p>';
  if (m === 'fixed') {
    h = `<label>TPS por API<select data-p="tps">${tpsOptions(p.tps)}</select></label>
         <label>Duração (s)<input data-p="durationSec" type="number" min="5" value="${p.durationSec}"></label>`;
  }
  if (m === 'step') {
    h = `<label>Subir até (TPS por API)<select data-p="maxTps">${tpsOptions(p.maxTps)}</select></label>
         <label>Duração de cada estágio (s)<input data-p="stageDurationSec" type="number" min="5" value="${p.stageDurationSec}"></label>`;
  }
  if (m === 'spike') {
    h = `<label>TPS base<select data-p="baseTps">${tpsOptions(p.baseTps)}</select></label>
         <label>TPS pico<select data-p="peakTps">${tpsOptions(p.peakTps)}</select></label>
         <label>Duração base (s)<input data-p="baseDurationSec" type="number" min="5" value="${p.baseDurationSec}"></label>
         <label>Duração pico (s)<input data-p="peakDurationSec" type="number" min="5" value="${p.peakDurationSec}"></label>
         <label>Duração recuperação (s)<input data-p="recoveryDurationSec" type="number" min="5" value="${p.recoveryDurationSec}"></label>`;
  }
  $('#modeParams').innerHTML = h;
  $('#modeParams').querySelectorAll('[data-p]').forEach((el) => {
    el.addEventListener('input', () => { modeState.params[m][el.dataset.p] = Number(el.value); updatePlan(); });
  });
}

function currentStages() {
  return buildStages(modeState.mode, modeState.params[modeState.mode]);
}

// Ensaio: a meta e o alvo do teste; a capacidade do mock e o quanto a API simulada aguenta.
function rehearsalObservation(stages) {
  const cap = mockConfig().capacityTps;
  const peak = Math.max(...stages.map((x) => x.tps));
  const target = Number(form.elements.targetTps.value) || 0;
  if (cap >= peak && cap >= target) {
    return `<div class="obs good"><b>Ensaio: a API simulada aguenta a carga</b>Capacidade do mock ${fInt(cap)} TPS por API, acima do pico (${fInt(peak)} TPS) e da meta (${fInt(target)} TPS): o resultado esperado é atingir a meta.</div>`;
  }
  return `<div class="obs warn"><b>Ensaio: a API simulada vai romper antes da meta</b>A meta (${fInt(target)} TPS) é o objetivo do teste; a capacidade do mock (${fInt(cap)} TPS por API) é o quanto a API simulada aguenta.
    Acima de ${fInt(cap)} TPS o mock passa a responder lento e com 5xx, de propósito, para ensaiar uma ruptura. Para ensaiar o cenário de sucesso, use capacidade de pelo menos ${fInt(Math.max(peak, target))} TPS.</div>`;
}

// Gateway da API (o da aplicacao dela): nome curto para os avisos, ex.: "APIM", "Kong"
function gatewayOfApi(k) {
  const app = (CONFIG.apps || []).find((g) => g.id === CONFIG.apis[k]?.appId);
  const gw = app?.gateway;
  if (!gw?.kind) return null;
  return { short: gw.kind === 'other' ? (gw.name || 'gateway') : (CONFIG.gatewayKinds?.[gw.kind]?.short || 'gateway'), name: gw.name || '', analyzedAt: gw.analyzedAt || '' };
}
// Nome generico nos avisos
function gatewayNames() {
  return 'API Gateway';
}

function limitObservation(checks) {
  // Observacao por modalidade com base nos limites cadastrados nas APIs e no gateway de cada aplicacao
  const exceeded = checks.filter((c) => c.exceeded);
  const gws = [...new Map(checks.map((c) => gatewayOfApi(c.api)).filter(Boolean).map((g) => [g.short + g.name, g])).values()];
  const date = gws.some((g) => g.analyzedAt) ? ` (análise de ${gws.map((g) => g.analyzedAt).filter(Boolean).join(', ')})` : '';
  const gwName = gatewayNames(checks.map((c) => c.api));
  if (!exceeded.length) {
    return `<div class="obs good"><b>Limites do ${esc(gwName)}${esc(date)}</b>O pico desta modalidade está dentro do rate limit registrado para as APIs selecionadas.</div>`;
  }
  return `<div class="obs crit"><b>Aumentar manualmente o rate limit no ${esc(gatewayNames(exceeded.map((c) => c.api)))} antes de executar${esc(date)}</b>
    <ul>${exceeded.map((c) => {
      const a = CONFIG.apis[c.api];
      return `<li><b style="display:inline">${esc(a.apimApi)} / ${esc(a.apimOperation)}</b>: atual ${fInt(c.limitCalls)} chamadas/${c.periodSec}s (~${fNum(c.limitTps)} TPS).
        Esta modalidade chega a ${fInt(c.peakTps)} TPS = ${fInt(c.requiredCalls)} chamadas/${c.periodSec}s.
        Configurar <b style="display:inline">calls="${c.recommendedCalls}"</b> (20% de margem). Sem ajuste, 429 a partir de ${fInt(c.firstBlockedTps)} TPS.</li>`;
    }).join('')}</ul>
    <div style="margin-top:6px">A alteração da policy é solicitada por você ao time responsável pelo ${esc(gatewayNames(exceeded.map((c) => c.api)))}; esta aplicação não altera o API Gateway.</div></div>`;
}

function updatePlan() {
  const apis = selectedApis();
  let stages;
  try {
    stages = currentStages();
  } catch (e) {
    $('#planSummary').innerHTML = `<div class="inline-msg err">${esc(e.message)}</div>`;
    $('#btnStart').disabled = true;
    return;
  }
  const tot = planTotals(stages, Math.max(1, apis.length));
  const checks = checkLimits(stages, apis, LIMITS, CONFIG.apis);
  const exceeded = !isRehearsal() && checks.some((c) => c.exceeded);
  $('#planSummary').innerHTML = `
    <dl class="kv">
      <dt>Modalidade</dt><dd>${esc(MODES[modeState.mode].label)}</dd>
      <dt>APIs</dt><dd>${apis.length}</dd>
      <dt>Estágios</dt><dd>${stages.length}</dd>
      <dt>Duração prevista</dt><dd>${fDur(tot.durationSec)}</dd>
      <dt>Pico por API</dt><dd>${fInt(tot.peakTps)} TPS</dd>
      <dt>Pico total</dt><dd>${fInt(tot.peakTotalTps)} TPS</dd>
      <dt>Chamadas previstas</dt><dd>${fInt(tot.totalCalls)}</dd>
    </dl>
    <div class="stagelist">${stages.map((s, i) => `${i + 1}. ${esc(s.label)} por ${fDur(s.durationSec)}`).join('<br>')}</div>`;
  $('#modeObs').innerHTML = !apis.length ? '' : isRehearsal() ? rehearsalObservation(stages) : limitObservation(checks);
  $('#limitWarn').innerHTML = exceeded
    ? `<div class="obs crit"><b>Pico acima do rate limit do ${esc(gatewayNames(checks.filter((c) => c.exceeded).map((c) => c.api)))}</b>${checks.filter((c) => c.exceeded).map((c) => `${esc(CONFIG.apis[c.api].apimApi)}: ${fInt(c.limitCalls)}/${c.periodSec}s, precisa de ${fInt(c.recommendedCalls)}`).join('<br>')}</div>`
    : '';
  $('#ackWrap').hidden = !exceeded;
  if (!exceeded) $('#ack').checked = false;
  const running = lastStatus?.running;
  const auth = isRehearsal() ? { ok: true, problems: [] } : authStatus(apis);
  $('#authWarn').innerHTML = auth.ok ? '' : `<div class="obs crit"><b>Credenciais pendentes</b>${auth.problems.map(esc).join('<br>')}</div>`;
  $('#btnStart').disabled = !apis.length || running || (exceeded && !$('#ack').checked) || !auth.ok;
  $('#btnStart').textContent = running ? 'Teste em execução' : (isRehearsal() ? 'Iniciar ensaio (mock)' : 'Iniciar teste');
  $('#btnStart').classList.toggle('rehearsal-btn', isRehearsal());
}

// ---------- modo de ensaio ----------
const MOCK_FIELDS = ['latencyMs', 'capacityTps', 'err5xxPct', 'rateLimitPerMin', 'ec008Pct'];
function isRehearsal() { return $('#rehearsal').checked; }
function mockConfig() {
  const c = Object.fromEntries(MOCK_FIELDS.map((k) => [k, Number($(`#mk-${k}`).value)]));
  c.retrySim = $('#mk-retrySim').checked;
  return c;
}
function fillMock(c) {
  MOCK_FIELDS.forEach((k) => { $(`#mk-${k}`).value = c[k]; });
  $('#mk-retrySim').checked = c.retrySim !== false;
}
function applyRehearsalUi() {
  const on = isRehearsal();
  $('#rehearsalBody').hidden = !on;
  $('#rehearsalPanel').classList.toggle('on', on);
  // credenciais nao sao usadas no ensaio
  $('#credPanel').classList.toggle('dimmed', on);
  document.body.classList.toggle('rehearsal-mode', on);
  renderApiChecks();
  renderSlaInputs();
  rerenderRulesKeep();
  renderAuthPick($('#authPick'), selectedApis());
  updatePlan();
  if ($('#tab-roteiro').classList.contains('active')) renderScript(true);
}
$('#rehearsal').addEventListener('change', applyRehearsalUi);
$('#rehearsalBody').addEventListener('input', () => { localStorage.setItem('sto.mock2', JSON.stringify(mockConfig())); updatePlan(); });
$('#btnMockDefault').addEventListener('click', () => { fillMock(CONFIG.mockDefaults); localStorage.removeItem('sto.mock2'); });

function collect() {
  const f = Object.fromEntries(new FormData(form).entries());
  const g = (n) => form.elements[n].value;
  return {
    rehearsal: isRehearsal(),
    mockConfig: isRehearsal() ? mockConfig() : undefined,
    auth: isRehearsal() ? undefined : collectAuth(selectedApis()),
    plan: {
      name: f.name, description: f.description, baseUrl: g('baseUrl'), appBaseUrls: appBaseUrls(),
      apis: selectedApis(),
      mode: modeState.mode,
      modeParams: modeState.params[modeState.mode],
      targetTps: Number(g('targetTps')),
      maxInFlight: Number(g('maxInFlight')),
      criteria: {
        timeoutMs: Number(g('timeoutMs')), slaP95Ms: 2000, slaP95ByApi: slaValues(), maxErrorPct: Number(g('maxErrorPct')),
        minAchievedPct: Number(g('minAchievedPct')), abortErrorPct: Number(g('abortErrorPct')),
        stopOnFail: form.elements.stopOnFail.checked,
        count404AsSuccess: form.elements.count404AsSuccess.checked,
      },
    },
  };
}

// Painel de credenciais do Novo teste (redesenhado ao mudar APIs ou perfis)
function refreshAuthPick() {
  renderApiChecks();
  renderSlaInputs();
  renderAuthPick($('#authPick'), selectedApis());
  updatePlan();
  refreshOnboard();
}

$('#btnStart').addEventListener('click', async () => {
  const msg = $('#startMsg');
  if (!form.reportValidity()) return;
  if (rulesDirty) {
    try {
      RULES = await api('/api/functional-rules', { method: 'PUT', body: JSON.stringify({ rules: readRules() }) });
      renderRules(); ruleMsg(true, 'Regras salvas automaticamente ao iniciar o teste.');
    } catch (err) {
      msg.className = 'inline-msg err'; msg.textContent = `Regras de respostas funcionais: ${err.message}`;
      return;
    }
  }
  const body = collect();
  msg.className = 'inline-msg';
  msg.textContent = body.rehearsal ? 'Subindo o mock local e iniciando o ensaio...' : 'Gerando token e iniciando...';
  $('#btnStart').disabled = true;
  try {
    await api('/api/run', { method: 'POST', body: JSON.stringify(body) });
    msg.textContent = '';
    await poll();
    showTab('execucao');
  } catch (e) {
    msg.className = 'inline-msg err';
    msg.textContent = e.message;
    updatePlan();
  }
});

form.addEventListener('change', (e) => {
  if (e.target.name === 'mode') { modeState.mode = e.target.value; renderModeParams(); }
  if (e.target.dataset?.node) {
    document.querySelectorAll(`#apiChecks input[name="api"][data-anc~="${CSS.escape(e.target.dataset.node)}"]:not(:disabled)`).forEach((i) => { i.checked = e.target.checked; });
  }
  if (e.target.name === 'api' || e.target.dataset?.node) {
    syncAppChecks();
    saveApiSel();
    renderAuthPick($('#authPick'), selectedApis());
  }
  updatePlan();
});
$('#ack').addEventListener('change', updatePlan);
// credencial escolhida ou retirada no painel 1: libera/bloqueia as APIs da secao 2
document.addEventListener('stresstest:authsel', () => {
  renderApiChecks();
  renderSlaInputs();
  rerenderRulesKeep();
  renderAuthPick($('#authPick'), selectedApis());
  updatePlan();
});

// ---------- execucao ----------
async function poll() {
  try {
    lastStatus = await api('/api/run/status');
  } catch { return; }
  $('#runDot').hidden = !lastStatus.running;
  $('#scriptDot').hidden = !lastStatus.script;
  notifyAlerts(lastStatus);
  if ($('#tab-execucao').classList.contains('active')) renderRun(lastStatus);
  if ($('#tab-roteiro').classList.contains('active') || lastStatus.script || scriptWasRunning) renderScript();
  updatePlan();
}

// Alertas criticos durante o teste: aviso sonoro + notificacao do navegador (uma vez por tipo)
const alerted = new Set();
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.35].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.15, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.3);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.3);
    });
  } catch { /* sem audio */ }
}
function notifyAlerts(s) {
  const list = (s && s.running && s.alerts) || [];
  if (!s?.running) alerted.clear();
  for (const a of list) {
    const key = `${s.id}|${a.code}`;
    if (alerted.has(key)) continue;
    alerted.add(key);
    beep();
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification('StressTestAPI: alerta no teste', { body: a.text }); } catch { /* ignora */ }
    }
  }
}
setInterval(poll, 1000);

function renderRun(s) {
  const v = $('#runView');
  // teste encerrado: desenha uma vez so, sem redesenhar a cada segundo
  const key = s && !s.running ? `${s.id}|${s.status}|${s.last?.id || ''}` : null;
  if (key && v.dataset.key === key && v.innerHTML.trim()) return;
  v.dataset.key = key || '';
  if (!s || (!s.id && !s.running)) {
    v.innerHTML = '<div class="panel empty">Nenhum teste em execução nesta sessão do servidor.</div>';
    return;
  }
  const apis = s.apiOrder;
  const cards = apis.map((a) => {
    const m = CONFIG.apis[a];
    const x = s.apis[a];
    return `<div class="livecard" style="--api:${R.apiColor(a)}">
      <div>${swatch(R.apiColor(a))}<b>${esc(m.label)}</b></div>
      <div class="big">${x.lastSec ? fInt(x.lastSec.ok) : '-'}<small style="font-size:13px;font-weight:400"> 2xx/s</small></div>
      <dl class="kv">
        <dt>p95 último segundo</dt><dd>${x.lastSec ? fMs(x.lastSec.p95) : '-'}</dd>
        <dt>Erros último segundo</dt><dd>${x.lastSec ? fInt(x.lastSec.err) : '-'}</dd>
        <dt>Disparadas</dt><dd>${fInt(x.sent)}</dd>
        <dt>Sucesso 2xx</dt><dd>${fInt(x.ok)} (${fPct(x.completed ? (x.ok / x.completed) * 100 : null)})</dd>
        <dt>Erros / 429</dt><dd>${fInt(x.err)} / ${fInt(x.throttled)}</dd>
        <dt>Em voo</dt><dd>${fInt(x.inflight)}</dd>
        <dt>Códigos no estágio</dt><dd>${Object.entries(x.codes).map(([k, n]) => `${esc(k)}: ${fInt(n)}`).join(', ') || '-'}</dd>
      </dl></div>`;
  }).join('');
  const st = s.stage;
  const header = `<div class="panel">
    <div class="row" style="justify-content:space-between;margin:0">
      <div><h2 style="margin:0">${esc(s.name)}</h2>
        <div class="hint">${esc(s.id)} | ${esc(R.MODE_LABEL[s.mode])} | ${authSummary(s)}</div></div>
      <div>${s.running
        ? `${s.stopRequested ? badge('warning', 'Encerrando...') : badge('good', 'Em execução')} <button class="danger" id="btnStop">Parar teste</button>`
        : `${badge(s.status === 'completed' ? 'good' : 'warning', R.STATUS_LABEL[s.status] || s.status)} <button class="secondary" id="btnOpen">Ver relatório</button>`}</div>
    </div>
    <div class="progress"><div style="width:${s.progressPct}%"></div></div>
    <div class="hint">Estágio ${s.stageIdx + 1} de ${s.stageCount}: <b>${esc(st?.label || '-')}</b> (${st ? st.elapsedSec + 's de ' + st.durationSec + 's' : ''}) | decorrido ${fDur(s.elapsedSec)} | ${s.progressPct}% | requisições em voo ${fInt(s.inflight)}</div>
    ${s.stopReason || s.stopRequested ? `<div class="obs">${esc(s.stopReason || s.stopRequested)}</div>` : ''}
    ${(s.alerts || []).map((a) => `<div class="obs crit alert-live"><b>Alerta:</b> ${esc(a.text)}</div>`).join('')}
    ${s.tokenError && !(s.alerts || []).some((a) => a.code === 'token') ? `<div class="obs crit">Falha ao renovar token: ${esc(s.tokenError)}</div>` : ''}
    ${s.script ? `<div class="obs">Parte do roteiro <b>${esc(s.script.title)}</b>: passo ${s.script.current + 1} de ${s.script.total}. <a href="#roteiro" data-goto="roteiro">Ver roteiro</a></div>` : ''}
    <div class="hint" style="margin-top:6px">${s.running
      ? (s.keepAwake?.active ? `Suspensão da máquina bloqueada durante o teste (${esc(s.keepAwake.method || '')}).` : (s.keepAwake?.error ? `<span class="err-text">${esc(s.keepAwake.error)}</span>` : ''))
      : ''}
      ${s.running && 'Notification' in window && Notification.permission === 'default' ? ' <button type="button" class="linkbtn" id="btnNotif">Ativar notificações de alerta</button>' : ''}</div>
  </div>`;
  v.innerHTML = header + `<div class="livegrid">${cards}</div><div class="panel" id="liveCharts"></div>`;
  const charts = $('#liveCharts');
  const series = (fn) => apis.map((a) => ({ name: CONFIG.apis[a].label, color: R.apiColor(a), points: s.apis[a].timeline.map((b) => ({ x: b.t, y: fn(b) })) }));
  charts.appendChild(R.lineChart({ title: 'Respostas 2xx por segundo', series: series((b) => b.ok), xFormat: R.fClock, height: 220, yFormat: (y) => fInt(Math.round(y)) + '/s' }));
  charts.appendChild(R.lineChart({ title: 'Erros por segundo', series: series((b) => b.err), xFormat: R.fClock, height: 200, yFormat: (y) => fInt(Math.round(y)) + '/s' }));
  charts.appendChild(R.lineChart({ title: 'Latência p95 por segundo', series: series((b) => b.p95), xFormat: R.fClock, height: 220, yFormat: (y) => fInt(Math.round(y)) + ' ms' }));
  $('#btnStop')?.addEventListener('click', async () => {
    if (!confirm('Parar o teste agora? O resultado parcial será salvo.')) return;
    await api('/api/run/stop', { method: 'POST' });
    poll();
  });
  $('#btnOpen')?.addEventListener('click', () => openReport(s.id));
  $('#btnNotif')?.addEventListener('click', () => Notification.requestPermission().then(() => renderRun(lastStatus)));
  v.querySelector('[data-goto]')?.addEventListener('click', (e) => { e.preventDefault(); showTab('roteiro'); });
}

// Credencial usada por API (perfil e identificacao, sem segredos)
function authSummary(s) {
  if (!s.auth) return `client app ${esc(s.clientInfo?.appid || s.clientInfo?.azp || '-')}`;
  const by = {};
  for (const [a, x] of Object.entries(s.auth)) {
    const k = `${x.profileName}|${x.appid || x.azp || x.identity || ''}`;
    (by[k] ||= { x, apis: [] }).apis.push(CONFIG.apis[a]?.label || a);
  }
  return Object.values(by).map(({ x, apis }) => `credencial ${esc(x.profileName)}${x.appid || x.azp || x.identity ? ` (${esc(x.appid || x.azp || x.identity)})` : ''}${Object.keys(by).length > 1 ? `: ${esc(apis.join(', '))}` : ''}`).join(' | ');
}

// ---------- historico e relatorio ----------
const VERDICT_SHORT = { atende: 'good', nao_atende: 'info', limitado_rate_limit: 'serious', nao_testado: 'info' };

async function loadHistory() {
  const v = $('#histView');
  if (!v.innerHTML.trim()) v.innerHTML = '<div class="panel empty">Carregando...</div>';
  const [list, scripts] = await Promise.all([api('/api/tests'), api('/api/scripts')]);
  if (!list.length && !scripts.length) { v.innerHTML = '<div class="panel empty">Nenhum teste realizado ainda.</div>'; return; }
  const SC_ST = { completed: ['good', 'Concluído'], stopped: ['warning', 'Interrompido'], running: ['info', 'Em execução'] };
  const scriptsHtml = scripts.length ? `<div class="panel" style="overflow-x:auto"><h2>Roteiros</h2>
    <p class="hint">Relatório consolidado de cada roteiro: resumo de todos os passos e comparação entre as modalidades. Os testes de cada passo também aparecem na lista abaixo.</p>
    <table class="table"><thead><tr><th>Roteiro</th><th>Início</th><th>Passos</th><th>Status</th><th></th></tr></thead><tbody>
    ${scripts.map((r) => `<tr><td>${r.rehearsal ? `${badge('warning', 'ENSAIO')} ` : ''}<b>${esc(String(r.title).replace(/^\[ENSAIO\]\s*/, ''))}</b><div class="hint" style="margin:0">${esc(r.id)}</div></td>
      <td>${fDate(r.startedAt)}</td><td>${r.steps.filter((x) => x.testId).length} de ${r.steps.length}</td>
      <td>${badge(...(SC_ST[r.status] || ['info', r.status]))}</td>
      <td class="actions"><button class="secondary small" data-sview="${esc(r.id)}">Ver</button>
        <a class="btn small" href="/api/scripts/${esc(r.id)}/export">Exportar HTML</a>
        ${r.running ? '' : `<button class="danger small" data-sdel="${esc(r.id)}">Excluir</button>`}</td></tr>`).join('')}
    </tbody></table></div>` : '';
  v.innerHTML = `${scriptsHtml}<div class="panel"><div class="row" style="margin:0">
    <button class="secondary" id="btnCompare" disabled>Comparar selecionados</button>
    <button class="danger" id="btnDelSel" disabled>Excluir selecionados</button>
    <button class="secondary small" id="btnSelOld" title="Marca os testes com mais de 30 dias">Selecionar mais antigos que 30 dias</button>
    <span class="hint" style="margin:0" id="selInfo">Marque de 2 a ${CMP_MAX} testes para comparar (o mais antigo é a referência A), ou vários para excluir de uma vez.</span></div></div>
    <div class="panel" style="overflow-x:auto"><table class="table"><thead><tr>
    <th><input type="checkbox" id="cmpAll" aria-label="Selecionar todos"></th><th>Teste</th><th>Data</th><th>Modalidade</th><th class="n">Pico</th><th>Status</th><th>Resultado por API (TPS máx. sustentado)</th><th></th></tr></thead><tbody>
    ${list.map((t) => `<tr>
      <td><input type="checkbox" data-cmp="${esc(t.id)}" aria-label="Selecionar para comparação"></td>
      <td>${t.rehearsal ? `${badge('warning', 'ENSAIO')} ` : ''}<b>${esc(t.name.replace(/^\[ENSAIO\]\s*/, ''))}</b><div class="hint" style="margin:0">${esc(t.id)}</div></td>
      <td>${fDate(t.createdAt)}<div class="hint" style="margin:0">${fDur(t.durationSec)}</div></td>
      <td>${esc(R.MODE_LABEL[t.mode] || t.mode)}<div class="hint" style="margin:0">${t.stagesRun} estágio(s)</div></td>
      <td class="n">${fInt(t.peakTps)} TPS</td>
      <td>${badge(t.status === 'completed' ? 'good' : 'warning', R.STATUS_LABEL[t.status] || t.status)}</td>
      <td>${t.apis.map((a) => {
        const x = t.perApi[a] || {};
        return `<div>${swatch(R.apiColor(a))}${esc(CONFIG.apis[a]?.label || a)}: <b>${fInt(x.maxSustainedTps ?? 0)}</b> TPS, ${fPct(x.successPct)} 2xx ${badge(VERDICT_SHORT[x.verdict] || 'info', R.VERDICT[x.verdict]?.label || x.verdict)}</div>`;
      }).join('')}</td>
      <td><div class="actions">
        <button class="secondary small" data-open="${esc(t.id)}">Ver</button>
        <a class="btn small" href="/api/tests/${esc(t.id)}/export">Exportar HTML</a>
        ${t.hasCsv ? `<a class="btn small" href="/api/tests/${esc(t.id)}/csv">CSV</a>` : ''}
        <button class="danger small" data-del="${esc(t.id)}">Excluir</button>
      </div></td></tr>`).join('')}
    </tbody></table></div>`;
  v.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openReport(b.dataset.open)));
  const sel = () => [...v.querySelectorAll('[data-cmp]:checked')].map((c) => c.dataset.cmp);
  const syncSel = () => {
    const n = sel().length;
    $('#btnCompare').disabled = n < 2 || n > CMP_MAX;
    $('#btnCompare').textContent = n >= 2 ? `Comparar selecionados (${n})` : 'Comparar selecionados';
    $('#btnDelSel').disabled = !n;
    $('#btnDelSel').textContent = n ? `Excluir selecionados (${n})` : 'Excluir selecionados';
    $('#selInfo').textContent = n > CMP_MAX ? `${n} selecionados: a comparação aceita no máximo ${CMP_MAX}.`
      : `Marque de 2 a ${CMP_MAX} testes para comparar (o mais antigo é a referência A), ou vários para excluir de uma vez.`;
    const all = v.querySelectorAll('[data-cmp]');
    $('#cmpAll').checked = n > 0 && n === all.length;
    $('#cmpAll').indeterminate = n > 0 && n < all.length;
  };
  v.querySelectorAll('[data-cmp]').forEach((c) => c.addEventListener('change', syncSel));
  $('#cmpAll').addEventListener('change', (e) => { v.querySelectorAll('[data-cmp]').forEach((c) => { c.checked = e.target.checked; }); syncSel(); });
  $('#btnSelOld').addEventListener('click', () => {
    const limit = Date.now() - 30 * 86400000;
    const old = new Set(list.filter((t) => new Date(t.createdAt).getTime() < limit).map((t) => t.id));
    v.querySelectorAll('[data-cmp]').forEach((c) => { c.checked = old.has(c.dataset.cmp); });
    syncSel();
    if (!old.size) $('#selInfo').textContent = 'Nenhum teste com mais de 30 dias.';
  });
  $('#btnCompare').addEventListener('click', () => openCompare(sel().sort()));
  $('#btnDelSel').addEventListener('click', async () => {
    const ids = sel();
    const inScripts = scripts.filter((r) => r.steps.some((s) => ids.includes(s.testId))).length;
    if (!confirm(`Excluir ${ids.length} teste(s) e seus dados brutos (CSV)?${inScripts ? ` ${inScripts} roteiro(s) usam algum deles e vão mostrar esses passos sem dados.` : ''} Esta ação não pode ser desfeita.`)) return;
    const r = await api('/api/tests/delete', { method: 'POST', body: JSON.stringify({ ids }) });
    if (r.skipped) alert(`${r.removed} teste(s) excluído(s). ${r.skipped} não foi(ram) excluído(s) (em execução ou já removido).`);
    loadHistory();
  });
  v.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Excluir o teste ${b.dataset.del} e seus dados brutos?`)) return;
    await api(`/api/tests/${b.dataset.del}`, { method: 'DELETE' });
    loadHistory();
  }));
  v.querySelectorAll('[data-sview]').forEach((b) => b.addEventListener('click', () => openScriptReport(b.dataset.sview)));
  v.querySelectorAll('[data-sdel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Excluir o relatório do roteiro ${b.dataset.sdel}? Os testes de cada passo continuam no histórico.`)) return;
    await api(`/api/scripts/${b.dataset.sdel}`, { method: 'DELETE' });
    loadHistory();
  }));
}

async function openReport(id) {
  const t = await api(`/api/tests/${id}`);
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.id === 'tab-relatorio'));
  document.querySelectorAll('#tabs button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'historico'));
  $('#reportActions').innerHTML = `<button class="secondary" id="btnBack">Voltar ao histórico</button>
    <a class="btn" href="/api/tests/${esc(id)}/export">Exportar HTML para apresentação</a>
    <a class="btn" href="/api/tests/${esc(id)}/csv">Baixar CSV (por requisição)</a>
`;
  $('#btnBack').addEventListener('click', () => showTab('historico'));
  R.render($('#reportView'), t);
  history.replaceState(null, '', `#relatorio/${id}`);
  window.scrollTo(0, 0);
}


// Comparacao de 2 a CMP_MAX testes; ids em ordem cronologica (o primeiro e a referencia A)
const CMP_MAX = 6;
async function openCompare(ids) {
  ids = [...new Set(ids)].sort().slice(0, CMP_MAX);
  const tests = await Promise.all(ids.map((x) => api(`/api/tests/${x}`)));
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.id === 'tab-relatorio'));
  document.querySelectorAll('#tabs button[data-tab]').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'historico'));
  $('#reportActions').innerHTML = `<button class="secondary" id="btnBack">Voltar ao histórico</button>
    <a class="btn" href="/api/compare/export?ids=${ids.map(encodeURIComponent).join(',')}">Exportar HTML para apresentação</a>`;
  $('#btnBack').addEventListener('click', () => showTab('historico'));
  R.renderCompare($('#reportView'), tests);
  history.replaceState(null, '', `#comparar/${ids.join('/')}`);
  window.scrollTo(0, 0);
}

async function openScriptReport(id) {
  const d = await api(`/api/scripts/${id}`);
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.id === 'tab-relatorio'));
  document.querySelectorAll('#tabs button[data-tab]').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'historico'));
  $('#reportActions').innerHTML = `<button class="secondary" id="btnBack">Voltar ao histórico</button>
    <a class="btn" href="/api/scripts/${esc(id)}/export">Exportar HTML para apresentação</a>`;
  $('#btnBack').addEventListener('click', () => showTab('historico'));
  R.renderScript($('#reportView'), d.script, d.tests);
  history.replaceState(null, '', `#roteiro-relatorio/${id}`);
  window.scrollTo(0, 0);
}

// ---------- roteiro automatico ----------
// APIs cadastradas (aba APIs), na ordem do cadastro
const allApis = () => Object.keys(CONFIG?.apis || {});
// Roteiro padrao: smoke de todas, escada de cada API, carga combinada e spike
// Roteiro: o ESCOPO (aplicacoes/pastas/APIs escolhidas no topo) define as APIs do roteiro.
// Passo com allScope usa sempre todo o escopo; passo com perApi (escada) vira um passo por API ao iniciar.
// escopo padrao: todas as APIs (as sem credencial aparecem bloqueadas/avisadas no editor)
function scriptDefault(scope = allApis()) {
  return {
    title: 'Big moments - teste de capacidade',
    pauseSec: 60,
    scope,
    steps: [
      { key: 'smoke', enabled: true, name: 'Smoke', allScope: true, apis: [], mode: 'smoke', params: {}, gate: true },
      { key: 'step', enabled: true, name: 'Escada', allScope: true, perApi: true, apis: [], mode: 'step', params: { maxTps: 500, stageDurationSec: 60 } },
      { key: 'comb', enabled: true, name: 'Carga combinada', allScope: true, apis: [], mode: 'fixed', params: { tps: 'auto', durationSec: 300 }, auto: true },
      { key: 'spike', enabled: true, name: 'Spike', allScope: true, apis: [], mode: 'spike', params: { baseTps: 50, peakTps: 500, baseDurationSec: 60, peakDurationSec: 120, recoveryDurationSec: 120 } },
    ],
  };
}
let SCRIPT = null; // carregado no init, depois da lista de APIs
let scriptStatus = null;
let scriptWasRunning = false;
let scriptOpenStep = null;   // passo com a arvore de APIs aberta no editor
let scriptScopeOpen = false; // arvore do escopo aberta
// pico (TPS) para o qual o aviso de rate limit do roteiro foi confirmado; mudou o pico, pede de novo
let scriptAckPeak = null;
function loadScriptCfg() {
  try {
    const x = JSON.parse(localStorage.getItem('sto.script'));
    if (x?.steps?.length) {
      // roteiros salvos antes do escopo: o escopo vira a uniao das APIs dos passos
      if (!Array.isArray(x.scope)) x.scope = [...new Set(x.steps.flatMap((s) => s.apis || []))];
      return cleanScript(x);
    }
  } catch { /* padrao */ }
  return scriptDefault();
}
// APIs excluidas saem do escopo e dos passos
function cleanScript(x) {
  x.scope = x.scope.filter((a) => CONFIG.apis[a]);
  // escopo vazio (salvo por versao anterior deste editor): volta para todas as APIs
  if (!x.scope.length) x.scope = allApis();
  for (const st of x.steps) st.apis = (st.apis || []).filter((a) => x.scope.includes(a));
  return x;
}
function saveScriptCfg() { localStorage.setItem('sto.script', JSON.stringify(SCRIPT)); }
// APIs efetivas de um passo (sempre dentro do escopo)
// so as APIs do escopo liberadas pela credencial escolhida (no ensaio, todas)
function usableScope() { return SCRIPT.scope.filter((a) => apiEnabled(a)); }
function stepApis(st) { const u = usableScope(); return st.allScope ? u : st.apis.filter((a) => u.includes(a)); }
// Resumo curto das APIs: "Todas do escopo (5)" ou "2 de 5: Endereco, Viabilidade"
function apisSummary(st) {
  const a = stepApis(st);
  if (st.allScope) return `Todas do escopo <b>(${a.length})</b>`;
  if (!a.length) return '<span style="color:var(--sr-critical-ink)">nenhuma API</span>';
  const names = a.map((k) => CONFIG.apis[k].label);
  return `<b>${a.length} de ${usableScope().length}</b>: ${esc(names.slice(0, 2).join(', '))}${names.length > 2 ? ` +${names.length - 2}` : ''}`;
}
// Resumo do escopo por aplicacao: "APIs TMF (3), avulsas (1)"
function scopeSummary() {
  if (!SCRIPT.scope.length) return 'nenhuma API';
  const by = {};
  for (const a of SCRIPT.scope) { const n = CONFIG.apis[a].appName || 'avulsas'; by[n] = (by[n] || 0) + 1; }
  return Object.entries(by).map(([n, c]) => `${esc(n)} (${c})`).join(', ');
}

// Arvore com caixas (aplicacao > pastas > APIs), compacta, para o roteiro.
// only: APIs que aparecem (null = todas); sel: marcadas; lock(a): motivo para bloquear (ou '')
function apiTreeHtml(only, sel, lock) {
  const show = (a) => !only || only.includes(a.key);
  const apis = Object.values(CONFIG.apis).filter(show);
  const row = (a, anc, d) => {
    const why = lock(a.key);
    return `<label class="tcheck ${why ? 'off' : ''}" style="--d:${d}" title="${esc(why || a.url)}"><input type="checkbox" data-tapi="${esc(a.key)}" data-anc=" ${anc} " ${!why && sel.includes(a.key) ? 'checked' : ''} ${why ? 'disabled' : ''}>
      <span class="tmethod m-${esc(a.method.toLowerCase())}">${esc(a.method)}</span>${swatch(R.apiColor(a.key))}<span class="tname">${esc(a.label)}</span>${why ? `<small class="turl">${esc(why)}</small>` : ''}</label>`;
  };
  const inside = (g, fid) => apis.filter((a) => a.appId === g.id && [a.folderId, ...folderAncestors(g, a.folderId)].includes(fid));
  const kids = (g, parentId, anc, d) => {
    let h = '';
    for (const f of (g.folders || []).filter((x) => (x.parentId || null) === parentId).sort((x, y) => x.name.localeCompare(y.name))) {
      if (!inside(g, f.id).length) continue;
      const tok = `folder:${f.id}`;
      h += `<label class="tcheck tfolder-row" style="--d:${d}"><input type="checkbox" data-tnode="${tok}"><span class="tname"><b>${esc(f.name)}</b></span></label>${kids(g, f.id, `${anc} ${tok}`, d + 1)}`;
    }
    return h + apis.filter((a) => a.appId === g.id && (a.folderId || null) === parentId).map((a) => row(a, anc, d)).join('');
  };
  let h = '';
  for (const g of CONFIG.apps) {
    if (!apis.some((a) => a.appId === g.id)) continue;
    const tok = `app:${g.id}`;
    h += `<label class="tcheck tapp-row"><input type="checkbox" data-tnode="${tok}"><span class="tname"><b>${esc(g.name)}</b></span></label>${kids(g, null, tok, 1)}`;
  }
  const solo = apis.filter((a) => !a.appId);
  if (solo.length) h += `<label class="tcheck tapp-row"><input type="checkbox" data-tnode="solo"><span class="tname"><b>APIs avulsas</b></span></label>${solo.map((a) => row(a, 'solo', 1)).join('')}`;
  return `<div class="tcheck-tree mini">${h || '<p class="hint">Nenhuma API.</p>'}</div>`;
}
// liga marcar/desmarcar em grupo e o estado parcial; onPick(lista) a cada mudanca
function bindApiTree(box, onPick) {
  const sync = () => box.querySelectorAll('[data-tnode]').forEach((n) => {
    const items = [...box.querySelectorAll(`[data-tapi][data-anc~="${CSS.escape(n.dataset.tnode)}"]:not(:disabled)`)];
    const on = items.filter((i) => i.checked).length;
    n.disabled = !items.length;
    n.checked = items.length > 0 && on === items.length;
    n.indeterminate = on > 0 && on < items.length;
  });
  sync();
  box.addEventListener('change', (e) => {
    e.stopPropagation();
    const n = e.target.dataset?.tnode;
    if (n) box.querySelectorAll(`[data-tapi][data-anc~="${CSS.escape(n)}"]:not(:disabled)`).forEach((i) => { i.checked = e.target.checked; });
    sync();
    onPick([...box.querySelectorAll('[data-tapi]:checked')].map((i) => i.dataset.tapi));
  });
}

const PARAM_LABEL = { maxTps: 'TPS máx.', stageDurationSec: 's/estágio', tps: 'TPS', durationSec: 'duração (s)', baseTps: 'base', peakTps: 'pico', baseDurationSec: 's base', peakDurationSec: 's pico', recoveryDurationSec: 's recup.' };
const STEP_PARAMS = {
  smoke: {},
  step: { maxTps: 500, stageDurationSec: 60 },
  fixed: { tps: 100, durationSec: 300 },
  spike: { baseTps: 50, peakTps: 500, baseDurationSec: 60, peakDurationSec: 120, recoveryDurationSec: 120 },
};
function stepStages(st) {
  const p = { ...st.params };
  if (p.tps === 'auto') p.tps = SCRIPT.steps.find((x) => x.mode === 'step')?.params.maxTps || 500;
  return buildStages(st.mode, p);
}
// quantas execucoes o passo gera (escada por API = uma por API)
function stepRuns(st) { return st.perApi ? stepApis(st).length : 1; }
function scriptEstimate() {
  let sec = 0; let peak = 0; let runs = 0;
  const enabled = SCRIPT.steps.filter((x) => x.enabled && stepApis(x).length);
  for (const st of enabled) {
    const n = stepRuns(st);
    runs += n;
    try { const sg = stepStages(st); sec += n * sg.reduce((a, b) => a + b.durationSec, 0); peak = Math.max(peak, ...sg.map((x) => x.tps)); } catch { /* invalido */ }
  }
  sec += Math.max(0, runs - 1) * (Number(SCRIPT.pauseSec) || 0);
  return { sec, peak, steps: runs };
}

async function renderScript(force) {
  try { scriptStatus = await api('/api/script/status'); } catch { return; }
  const running = !!scriptStatus.running;
  const v = $('#scriptView');
  // durante a execucao (ou logo apos) mostra o acompanhamento; editor apenas quando parado
  if (running || (scriptStatus.steps && scriptWasRunning)) {
    scriptWasRunning = running;
    renderScriptProgress(v, scriptStatus);
    return;
  }
  if (!force && v.dataset.mode === 'editor') return;
  v.dataset.mode = 'editor';
  cleanScript(SCRIPT);
  const est = scriptEstimate();
  const checks = checkLimits([{ tps: est.peak || 1 }], SCRIPT.scope, LIMITS, CONFIG.apis);
  const rh = isRehearsal();
  const exceeded = !rh && checks.some((c) => c.exceeded);
  const lock = (a) => (apiEnabled(a) ? '' : 'sem credencial escolhida');
  const blocked = SCRIPT.scope.filter((a) => !apiEnabled(a));
  v.innerHTML = `${rh ? `<div class="panel rehearsal on"><b>Modo de ensaio ligado</b> (em Novo teste): o roteiro roda contra o mock local, sem chamar as APIs reais. Mock: latência ${fInt(mockConfig().latencyMs)} ms, capacidade ${fInt(mockConfig().capacityTps)} TPS por API.
      <div class="row" style="margin-bottom:0"><button type="button" class="secondary small" id="btnShortScript">Usar durações curtas para o ensaio (~6 min)</button></div></div>` : ''}
  <div class="panel">
    <h2>Roteiro automático</h2>
    <p class="hint">Executa os passos em sequência, sem intervenção, com pausa entre eles para o ambiente se estabilizar. Usa as credenciais, critérios, SLAs e regras funcionais preenchidos em <b>Novo teste</b>.
    O passo marcado como <b>verificação</b> interrompe o roteiro se reprovar. A carga combinada com TPS <b>auto</b> usa o menor TPS máximo sustentado encontrado nas escadas (limitado ao valor do pico das escadas).
    A <b>escada por API</b> roda uma escada para cada API, uma depois da outra. Cada execução gera um teste normal no histórico.</p>
    <div class="grid3">
      <label>Nome do roteiro<input id="scTitle" value="${esc(SCRIPT.title)}"></label>
      <label>Pausa entre passos (s)<input id="scPause" type="number" min="0" max="1800" value="${esc(SCRIPT.pauseSec)}"></label>
      <div><div class="hint" style="margin:0">Estimativa</div><b>${fDur(est.sec)}</b> no máximo (${est.steps} execuções; escadas podem parar antes). Pico ${fInt(est.peak)} TPS por API.</div>
    </div>
    <div class="scope">
      <div class="scope-h">
        <div><b>Escopo:</b> ${SCRIPT.scope.length} API(s) <span class="hint" style="margin:0">${scopeSummary()}</span></div>
        <button type="button" class="secondary small" id="scScopeBtn">${scriptScopeOpen ? 'Fechar' : 'Escolher domínios e APIs'}</button>
      </div>
      ${!rh && blocked.length ? `<div class="obs" style="margin:8px 0 0">${blocked.length} API(s) do escopo sem credencial escolhida em <b>Novo teste &gt; 1. Credenciais</b>: ${esc(blocked.map((a) => CONFIG.apis[a].label).join(', '))}.</div>` : ''}
      ${scriptScopeOpen ? `<div class="scope-body"><p class="hint" style="margin:0 0 6px">Marque o domínio ou a pasta para incluir tudo o que está dentro. Os passos com "todas do escopo" acompanham esta escolha.</p>${!rh && allApis().some((x) => !apiEnabled(x)) ? `<p class="obs" style="margin:0 0 6px">${hasActiveCredential() ? 'As APIs apagadas não são cobertas pelas credenciais escolhidas' : 'Nenhuma credencial escolhida: todas as APIs ficam bloqueadas'}. Escolha a credencial em <a href="#novo" data-goto-novo>Novo teste &gt; 1. Credenciais</a> (ou ligue o modo de ensaio). Para liberar uma API nova, marque-a no perfil, na aba Credenciais.</p>` : ''}<div id="scScopeTree">${apiTreeHtml(null, SCRIPT.scope, lock)}</div></div>` : ''}
    </div>
    <div style="overflow-x:auto"><table class="table scripttable"><thead><tr><th>Ativo</th><th>#</th><th>Passo</th><th>APIs</th><th>Parâmetros</th><th>Verificação</th><th></th></tr></thead><tbody>
    ${SCRIPT.steps.map((st, i) => `<tr data-i="${i}">
      <td><input type="checkbox" data-f="enabled" ${st.enabled ? 'checked' : ''}></td>
      <td>${i + 1}</td>
      <td><input data-f="name" value="${esc(st.name)}"><div class="hint" style="margin:0">${esc(R.MODE_LABEL[st.mode])}${st.perApi ? ` | uma por API (${stepApis(st).length} execuções)` : ''}</div></td>
      <td class="apisum"><button type="button" class="linkbtn" data-apis="${i}">${apisSummary(st)}</button>
        ${st.mode === 'step' ? `<label class="check tiny"><input type="checkbox" data-f="perApi" ${st.perApi ? 'checked' : ''}>uma escada por API</label>` : ''}</td>
      <td class="params">${Object.entries(st.params).map(([k, val]) => `<label class="pp">${esc(PARAM_LABEL[k] || k)}<input data-p="${k}" value="${esc(val)}" ${k === 'tps' && st.auto ? 'title="auto = menor TPS máximo sustentado das escadas; ou informe um número"' : ''}></label>`).join('') || '<span class="hint">1 TPS por 30s</span>'}</td>
      <td><input type="checkbox" data-f="gate" ${st.gate ? 'checked' : ''}></td>
      <td class="stepacts"><button type="button" class="tbtn" data-mv="${i}:-1" title="Mover para cima" ${i ? '' : 'disabled'}>&#9650;</button><button type="button" class="tbtn" data-mv="${i}:1" title="Mover para baixo" ${i < SCRIPT.steps.length - 1 ? '' : 'disabled'}>&#9660;</button><button type="button" class="tbtn" data-dup="${i}" title="Duplicar">&#10697;</button><button type="button" class="tbtn danger-text" data-rmstep="${i}" title="Remover">&#10005;</button></td></tr>
      ${scriptOpenStep === i ? `<tr class="steppick"><td colspan="7"><div class="row" style="margin:0 0 6px;gap:14px"><label class="check" style="margin:0"><input type="checkbox" data-allscope="${i}" ${st.allScope ? 'checked' : ''}> Todas do escopo (acompanha o escopo)</label><button type="button" class="secondary small" data-apis="${i}">Fechar</button></div>
        ${SCRIPT.scope.length ? `<div data-steptree="${i}">${apiTreeHtml(SCRIPT.scope, stepApis(st), lock)}</div>` : '<p class="hint">O escopo está vazio: escolha os domínios e APIs no botão "Escolher domínios e APIs" acima.</p>'}</td></tr>` : ''}`).join('')}
    </tbody></table></div>
    <div class="row"><label class="row" style="margin:0;gap:6px;font-size:12.5px">Adicionar passo
      <select id="scAddMode" style="width:auto"><option value="">escolha a modalidade...</option>${['smoke', 'step', 'fixed', 'spike'].map((m) => `<option value="${m}">${esc(R.MODE_LABEL[m] || m)}</option>`).join('')}</select></label></div>
    ${exceeded ? `<div class="obs crit"><b>Rate limit do ${esc(gatewayNames(checks.filter((c) => c.exceeded).map((c) => c.api)))} abaixo do pico do roteiro (${fInt(est.peak)} TPS)</b>${checks.filter((c) => c.exceeded).map((c) => `${esc(CONFIG.apis[c.api].apimApi)} ${fInt(c.limitCalls)}/${c.periodSec}s, precisa de ${fInt(c.recommendedCalls)}`).join('; ')}. Ajuste a policy no APIM antes (ou o roteiro vai medir 429).</div>
      <label class="check"><input type="checkbox" id="scAck" ${scriptAckPeak === est.peak ? 'checked' : ''}> Ciente: os limites do API Gateway foram ou serão ajustados</label>` : ''}
    <div class="row">
      <button class="primary${rh ? ' rehearsal-btn' : ''}" id="btnScriptStart" type="button" style="width:auto">${rh ? 'Iniciar ensaio do roteiro (mock)' : 'Iniciar roteiro'}</button>
      <button class="secondary" id="btnScriptReset" type="button">Restaurar roteiro padrão</button>
      <span id="scMsg" class="inline-msg"></span>
    </div>
  </div>
  ${scriptStatus.steps ? `<div class="panel"><div class="row" style="justify-content:space-between;margin:0"><h2 style="margin:0">Última execução do roteiro</h2>
    ${scriptStatus.id && !scriptStatus.running ? '<button class="primary" style="width:auto" type="button" id="btnLastReport">Ver relatório do roteiro</button>' : ''}</div><div id="scLast"></div></div>` : ''}`;
  if (scriptStatus.steps) renderScriptProgress($('#scLast'), scriptStatus, true);
  $('#btnLastReport')?.addEventListener('click', () => openScriptReport(scriptStatus.id));
  v.querySelector('[data-goto-novo]')?.addEventListener('click', (e) => { e.preventDefault(); showTab('novo'); $('#credPanel')?.scrollIntoView(); });
  const rerender = () => { saveScriptCfg(); renderScript(true); };
  const readEditor = () => {
    SCRIPT.title = $('#scTitle').value;
    SCRIPT.pauseSec = Number($('#scPause').value) || 0;
    v.querySelectorAll('tr[data-i]').forEach((tr) => {
      const st = SCRIPT.steps[Number(tr.dataset.i)];
      st.enabled = tr.querySelector('[data-f="enabled"]').checked;
      st.gate = tr.querySelector('[data-f="gate"]').checked;
      st.name = tr.querySelector('[data-f="name"]').value;
      const pa = tr.querySelector('[data-f="perApi"]');
      if (pa) st.perApi = pa.checked;
      tr.querySelectorAll('[data-p]').forEach((inp) => {
        const val = inp.value.trim();
        st.params[inp.dataset.p] = inp.dataset.p === 'tps' && st.auto && /^auto$/i.test(val) ? 'auto' : Number(val);
      });
    });
    saveScriptCfg();
  };
  v.querySelectorAll('tr[data-i] input, #scTitle, #scPause').forEach((i) => i.addEventListener('change', () => { readEditor(); renderScript(true); }));
  // escopo: os passos com APIs escolhidas a mao ficam so com as que continuam no escopo
  $('#scScopeBtn').addEventListener('click', () => { readEditor(); scriptScopeOpen = !scriptScopeOpen; renderScript(true); });
  const scopeTree = $('#scScopeTree');
  if (scopeTree) bindApiTree(scopeTree, (list) => { readEditor(); SCRIPT.scope = allApis().filter((a) => list.includes(a)); cleanScript(SCRIPT); rerender(); });
  v.querySelectorAll('[data-apis]').forEach((b) => b.addEventListener('click', () => { readEditor(); const i = Number(b.dataset.apis); scriptOpenStep = scriptOpenStep === i ? null : i; renderScript(true); }));
  v.querySelectorAll('[data-allscope]').forEach((c) => c.addEventListener('change', (e) => {
    e.stopPropagation();
    readEditor();
    const st = SCRIPT.steps[Number(c.dataset.allscope)];
    st.apis = usableScope(); // ao desmarcar, comeca com tudo marcado para tirar o que nao quer
    st.allScope = c.checked;
    rerender();
  }));
  v.querySelectorAll('[data-steptree]').forEach((box) => bindApiTree(box, (list) => {
    readEditor();
    // mexer na arvore troca o passo para "APIs escolhidas" (se marcar todas de novo, volta a acompanhar o escopo)
    const st = SCRIPT.steps[Number(box.dataset.steptree)];
    st.apis = SCRIPT.scope.filter((a) => list.includes(a));
    st.allScope = st.apis.length === usableScope().length;
    rerender();
  }));
  v.querySelectorAll('[data-mv]').forEach((b) => b.addEventListener('click', () => {
    readEditor();
    const [i, d] = b.dataset.mv.split(':').map(Number);
    const [x] = SCRIPT.steps.splice(i, 1);
    SCRIPT.steps.splice(i + d, 0, x);
    if (scriptOpenStep === i) scriptOpenStep = i + d;
    rerender();
  }));
  v.querySelectorAll('[data-dup]').forEach((b) => b.addEventListener('click', () => {
    readEditor();
    const i = Number(b.dataset.dup);
    SCRIPT.steps.splice(i + 1, 0, { ...structuredClone(SCRIPT.steps[i]), key: `s${Date.now()}`, name: `${SCRIPT.steps[i].name} (cópia)` });
    scriptOpenStep = null;
    rerender();
  }));
  v.querySelectorAll('[data-rmstep]').forEach((b) => b.addEventListener('click', () => {
    readEditor();
    const i = Number(b.dataset.rmstep);
    if (!confirm(`Remover o passo "${SCRIPT.steps[i].name}"?`)) return;
    SCRIPT.steps.splice(i, 1);
    scriptOpenStep = null;
    rerender();
  }));
  $('#scAddMode').addEventListener('change', (e) => {
    const m = e.target.value;
    if (!m) return;
    readEditor();
    SCRIPT.steps.push({ key: `s${Date.now()}`, enabled: true, name: R.MODE_LABEL[m] || m, allScope: true, perApi: m === 'step', apis: [], mode: m, params: { ...STEP_PARAMS[m] } });
    rerender();
  });
  $('#scAck')?.addEventListener('change', (e) => { scriptAckPeak = e.target.checked ? est.peak : null; $('#scMsg').textContent = ''; });
  $('#btnScriptReset').addEventListener('click', () => {
    if (!confirm('Restaurar o roteiro padrão (Smoke, Escada por API, Carga combinada e Spike)? O escopo atual é mantido.')) return;
    SCRIPT = { ...scriptDefault(SCRIPT.scope) };
    scriptOpenStep = null;
    rerender();
  });
  $('#btnShortScript')?.addEventListener('click', () => {
    SCRIPT.pauseSec = 5;
    for (const st of SCRIPT.steps) {
      if (st.mode === 'step') st.params.stageDurationSec = 10;
      if (st.mode === 'fixed') st.params.durationSec = 30;
      if (st.mode === 'spike') Object.assign(st.params, { baseDurationSec: 10, peakDurationSec: 20, recoveryDurationSec: 20 });
    }
    rerender();
  });
  $('#btnScriptStart').addEventListener('click', async () => {
    readEditor();
    const msg = $('#scMsg');
    if (exceeded && !$('#scAck')?.checked) { msg.className = 'inline-msg err'; msg.textContent = 'Confirme o aviso de rate limit do API Gateway.'; return; }
    if (!form.reportValidity()) { showTab('novo'); return; }
    if (!SCRIPT.scope.length) { msg.className = 'inline-msg err'; msg.textContent = 'Escolha o escopo do roteiro (domínios e APIs).'; return; }
    const base = collect();
    const rhOn = base.rehearsal;
    const enabled = SCRIPT.steps.filter((x) => x.enabled);
    const scApis = [...new Set(enabled.flatMap(stepApis))];
    if (!rhOn) {
      const au = authStatus(scApis);
      if (!au.ok) { msg.className = 'inline-msg err'; msg.textContent = `Credenciais (preencha em Novo teste): ${au.problems.join(' ')}`; return; }
    }
    const cap = Math.max(...enabled.filter((x) => x.mode === 'step').map((x) => Number(x.params.maxTps) || 0), 1);
    const steps = [];
    for (const st of enabled) {
      const apis = stepApis(st);
      if (!apis.length) { msg.className = 'inline-msg err'; msg.textContent = `Passo "${st.name}" sem APIs.`; return; }
      const params = { ...st.params };
      const auto = st.auto && params.tps === 'auto';
      if (auto) params.tps = 1;
      // escada por API: uma execucao para cada API, com o nome da API
      const runs = st.perApi ? apis.map((a) => ({ name: `${st.name} - ${CONFIG.apis[a].label}`, apis: [a] })) : [{ name: `${st.name} - ${apis.length} API(s)`, apis }];
      for (const r of runs) {
        steps.push({
          name: r.name, enabled: true, gate: !!st.gate,
          autoTps: auto ? { cap } : null,
          plan: { ...base.plan, name: r.name, apis: r.apis, mode: st.mode, modeParams: params },
        });
      }
    }
    if (!confirm(`${rhOn ? 'ENSAIO (mock local, sem chamar as APIs reais): ' : 'ATENÇÃO: teste REAL contra as APIs de produção. '}Iniciar o roteiro "${SCRIPT.title}" com ${steps.length} execuções (até ${fDur(est.sec)})?`)) return;
    msg.className = 'inline-msg'; msg.textContent = rhOn ? 'Subindo o mock local e iniciando o ensaio...' : 'Gerando token e iniciando...';
    try {
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
      await api('/api/script/run', { method: 'POST', body: JSON.stringify({ rehearsal: rhOn, mockConfig: base.mockConfig, auth: rhOn ? null : collectAuth(scApis), title: SCRIPT.title, pauseSec: SCRIPT.pauseSec, steps }) });
      scriptWasRunning = true;
      v.dataset.mode = '';
      renderScript(true);
      poll();
    } catch (e) {
      msg.className = 'inline-msg err'; msg.textContent = e.message;
    }
  });
}

const STEP_LEVEL = { pendente: 'info', executando: 'info', concluido: 'good', pulado: 'warning', cancelado: 'warning', reprovado: 'critical', erro: 'critical' };
function renderScriptProgress(v, st, compact) {
  v.dataset.mode = 'progress';
  const pause = st.pauseUntil ? Math.max(0, Math.round((new Date(st.pauseUntil) - Date.now()) / 1000)) : 0;
  const done = st.steps.filter((x) => !['pendente', 'executando'].includes(x.status)).length;
  v.innerHTML = `${compact ? '' : `<div class="panel"><div class="row" style="justify-content:space-between;margin:0">
      <div><h2 style="margin:0">${esc(st.title)}</h2><div class="hint">Iniciado em ${fDate(st.startedAt)}${st.finishedAt ? ` | terminado em ${fDate(st.finishedAt)}` : ''}</div></div>
      <div>${st.running ? `${badge('good', 'Em execução')} <button class="danger" id="btnScriptStop">Parar roteiro</button>` : `${badge(st.stopReason ? 'warning' : 'good', st.stopReason ? 'Interrompido' : 'Concluído')} ${st.id ? `<button class="primary" style="width:auto" id="btnScriptReport">Ver relatório do roteiro</button> ` : ''}<button class="secondary" id="btnScriptEdit">Editar roteiro</button>`}</div></div>
    <div class="progress"><div style="width:${Math.round((done / st.steps.length) * 100)}%"></div></div>
    ${pause ? `<div class="obs">Pausa entre passos: próximo passo em ${pause}s.</div>` : ''}
    ${st.stopReason ? `<div class="obs">${esc(st.stopReason)}</div>` : ''}</div>`}
    <div class="${compact ? '' : 'panel'}"><div style="overflow-x:auto"><table class="table"><thead><tr><th>#</th><th>Passo</th><th>Situação</th><th>Resultado por API</th><th></th></tr></thead><tbody>
    ${st.steps.map((x, i) => `<tr${i === st.current ? ' class="current"' : ''}><td>${i + 1}</td>
      <td><b>${esc(x.name)}</b><div class="hint" style="margin:0">${esc(R.MODE_LABEL[x.mode] || '')}${x.gate ? ' | verificação' : ''}${x.auto ? ' | TPS automático' : ''}</div></td>
      <td>${badge(STEP_LEVEL[x.status] || 'info', x.statusLabel)}${x.note ? `<div class="hint" style="margin:0">${esc(x.note)}</div>` : ''}</td>
      <td>${x.summary ? Object.entries(x.summary).map(([a, y]) => `<div>${swatch(R.apiColor(a))}${esc(CONFIG.apis[a]?.label || a)}: ${y.maxSustainedTps != null ? `<b>${fInt(y.maxSustainedTps)}</b> TPS` : '-'}, ${fPct(y.successPct)} 2xx</div>`).join('') : '-'}</td>
      <td>${x.testId ? `<button class="secondary small" data-open="${esc(x.testId)}">${x.status === 'executando' ? 'Acompanhar' : 'Relatório'}</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div></div>`;
  v.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => {
    const s2 = st.steps.find((x) => x.testId === b.dataset.open);
    if (s2?.status === 'executando') showTab('execucao'); else openReport(b.dataset.open);
  }));
  $('#btnScriptStop')?.addEventListener('click', async () => {
    if (!confirm('Parar o roteiro? O passo atual é interrompido (resultado parcial salvo) e os seguintes são cancelados.')) return;
    await api('/api/script/stop', { method: 'POST' });
    poll();
  });
  $('#btnScriptEdit')?.addEventListener('click', () => { scriptWasRunning = false; v.dataset.mode = ''; renderScript(true); });
  $('#btnScriptReport')?.addEventListener('click', () => openScriptReport(st.id));
}

// ---------- fontes de dados: public/sources.js ----------

// Cadastro de APIs mudou: recarrega a configuracao e redesenha tudo que lista APIs
async function refreshApis() {
  await init(true);
  initAuth({ config: CONFIG, apiFn: api, changed: updatePlan, gotoTab: showTab });
  try { await loadProfiles(); } catch { /* mostrado no painel */ }
  cleanScript(SCRIPT);
  saveScriptCfg();
  renderApiChecks();
  renderAuthPick($('#authPick'), selectedApis());
  renderSlaInputs();
  RULES = await api('/api/functional-rules');
  renderRules();
  updatePlan();
  refreshOnboard();
}

// ---------- inicio ----------
async function init(reloadOnly) {
  CONFIG = await api('/api/config');
  LIMITS = await api('/api/limits');
  R.registerApis(CONFIG.apis);
  if (reloadOnly) return;
  SCRIPT = loadScriptCfg();
  initApis({ config: () => CONFIG, apiFn: api, changed: refreshApis, baseUrl: (appId) => (appId ? appBaseUrls()[appId] : form.elements.baseUrl.value) });
  initAuth({ config: CONFIG, apiFn: api, changed: updatePlan, gotoTab: showTab });
  initSources({ apiFn: api, config: () => CONFIG, changed: refreshApis });
  try { await loadProfiles(); } catch (e) { $('#authPick').innerHTML = `<div class="obs crit">Falha ao carregar os perfis de credencial: ${esc(e.message)}</div>`; }
  renderApiChecks();
  renderAuthPick($('#authPick'), selectedApis());
  renderSlaInputs();
  loadLastSmoke();
  RULES = await api('/api/functional-rules');
  renderRules();
  renderModeCards();
  renderModeParams();
  let savedMock = null;
  try { savedMock = JSON.parse(localStorage.getItem('sto.mock2')); } catch { /* padrao */ }
  fillMock({ ...CONFIG.mockDefaults, ...(savedMock || {}) });
  const badSources = (CONFIG.sources || []).filter((x) => x.error);
  if (badSources.length) $('#startMsg').innerHTML = badSources.map((x) => `<span class="inline-msg err">Fonte de dados ${esc(x.name)}: ${esc(x.error)}</span>`).join(' ');
  updatePlan();
  refreshOnboard();
  poll();
  const h = location.hash.slice(1);
  if (h.startsWith('relatorio/')) openReport(h.split('/')[1]);
  else if (h.startsWith('comparar/')) openCompare(h.split('/').slice(1).filter(Boolean));
  else if (h.startsWith('roteiro-relatorio/')) openScriptReport(h.split('/')[1]);
  else if (document.getElementById(`tab-${h}`)) showTab(h);
}
init();
