// Aba APIs: cadastro no estilo Postman (metodo, URL, params, headers, body e variaveis {{nome}}),
// com botao Enviar para conferir a requisicao antes do teste e importacao de comando cURL.
import { profilesList, preferredProfile, secretsOf, renderSecretFields } from './auth.js';
import { markTried } from './onboarding.js';

const R = window.StressReport;
const { esc, badge, fInt } = R;
const $ = (s, el = document) => el.querySelector(s);

let cfg = () => ({});
let api = null;
let changed = async () => {};
let baseUrlOf = () => '';

let selKind = 'api';   // 'api' ou 'app' (aplicacao aberta no editor)
let selId = null;      // API/aplicacao aberta no editor ('new' = nova)
let appDraft = null;   // aplicacao em edicao
const collapsed = new Set(); // aplicacoes recolhidas na arvore
let draft = null;      // copia em edicao
let dirty = false;
let tab = 'params';
let tryOut = null;     // ultima resposta do Enviar
let tryProfile = null; // perfil escolhido para o Enviar

const METHOD_COLOR = { GET: 'good', POST: 'warning', PUT: 'info', PATCH: 'info', DELETE: 'critical', HEAD: 'info', OPTIONS: 'info' };
// Headers de credencial nao ficam no cadastro da API: vao nos perfis de credencial
const AUTH_HEADERS = /^(authorization|ocp-apim-subscription-key|x-api-key|api-key|apikey|x-auth-token|cookie)$/i;

export function initApis({ config, apiFn, changed: ch, baseUrl }) {
  cfg = config;
  api = apiFn;
  changed = ch || changed;
  baseUrlOf = baseUrl || baseUrlOf;
}

function blank(appId = null, folderId = null) {
  return {
    appId, folderId, label: '', name: '', description: '', method: 'GET', url: '{{baseUrl}}/',
    params: [], headers: [], body: { mode: 'none', raw: '', form: [] }, variables: [],
    color: '', slaP95Ms: 2000, limit: null, apimApi: '', apimOperation: '', checks: [], sourceId: null,
  };
}

function apisList() { return Object.values(cfg().apis || {}); }

function methodBadge(m) { return `<span class="mbadge ${METHOD_COLOR[m] || 'info'}">${esc(m)}</span>`; }

function appsList() { return cfg().apps || []; }
function appById(id) { return appsList().find((g) => g.id === id) || null; }

export function renderApisTab(el) {
  const list = apisList();
  if (selKind === 'api' && selId && selId !== 'new' && !cfg().apis[selId]) { selId = null; draft = null; }
  if (selKind === 'app' && selId && selId !== 'new' && !appById(selId)) { selKind = 'api'; selId = null; appDraft = null; }
  if (!selId && list.length) open(list[0].key);

  const ico = '<svg class="tfolder" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2h8.8A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';
  const acts = (node, plus = true) => `<span class="tacts">${plus ? `<button type="button" data-plus="${node}" title="Adicionar">+</button>` : ''}<button type="button" data-more="${node}" title="Mais ações">&middot;&middot;&middot;</button></span>`;
  const chev = (node) => `<button type="button" class="tchev" data-toggle="${node}">${collapsed.has(node) ? '&#9656;' : '&#9662;'}</button>`;
  const apiRow = (a, d) => `<div class="tnode tapi ${selKind === 'api' && a.key === selId ? 'active' : ''}" style="--d:${d}" data-open="${esc(a.key)}" draggable="true" data-drag="api:${esc(a.key)}" data-drop="api:${esc(a.key)}">
      <span class="tchev"></span><span class="tmethod m-${esc(a.method.toLowerCase())}">${esc(a.method)}</span><span class="tname">${esc(a.label)}</span>${acts(`api:${esc(a.key)}`, false)}</div>`;
  const pendingRow = (appId, folderId, d) => (selKind === 'api' && selId === 'new' && (draft.appId || null) === appId && (draft.folderId || null) === folderId
    ? `<div class="tnode tapi active" style="--d:${d}"><span class="tchev"></span><span class="tmethod m-${esc(draft.method.toLowerCase())}">${esc(draft.method)}</span><span class="tname">${esc(draft.label || 'Nova API')} <i>(não salva)</i></span></div>` : '');
  // filhos de uma pasta (ou da raiz da aplicacao): subpastas primeiro, depois as APIs
  const children = (app, parentId, d) => {
    const folders = (app.folders || []).filter((f) => (f.parentId || null) === parentId).sort((x, y) => x.name.localeCompare(y.name));
    const apis = list.filter((a) => a.appId === app.id && (a.folderId || null) === parentId);
    let h = '';
    for (const f of folders) {
      const node = `folder:${f.id}`;
      h += `<div class="tnode tfolder-row" style="--d:${d}" data-drop="${node}" draggable="true" data-drag="${node}" data-app="${esc(app.id)}">
        ${chev(node)}${ico}<span class="tname" data-toggle="${node}">${esc(f.name)}</span>${acts(node)}</div>`;
      if (!collapsed.has(node)) h += children(app, f.id, d + 1);
    }
    h += apis.map((a) => apiRow(a, d)).join('') + pendingRow(app.id, parentId, d);
    if (!folders.length && !apis.length && !pendingRow(app.id, parentId, d)) h += `<div class="tnode tempty" style="--d:${d}"><span class="tchev"></span>vazia</div>`;
    return h;
  };
  const tree = appsList().map((g) => {
    const node = `app:${g.id}`;
    return `<div class="tnode tapp ${selKind === 'app' && selId === g.id ? 'active' : ''}" style="--d:0" data-drop="${node}" data-app="${esc(g.id)}">
        ${chev(node)}${ico}<span class="tname" data-openapp="${esc(g.id)}" title="${esc(g.baseUrl || 'sem URL base')}">${esc(g.name)}</span>${acts(node)}</div>
      ${collapsed.has(node) ? '' : children(g, null, 1)}`;
  }).join('');
  const solo = list.filter((a) => !a.appId);
  const soloHtml = `<div class="tnode tapp" style="--d:0" data-drop="solo">${chev('solo')}${ico}<span class="tname" data-toggle="solo">APIs avulsas</span>
      <span class="tacts"><button type="button" data-plus="solo" title="Nova API avulsa">+</button></span></div>
    ${collapsed.has('solo') ? '' : (solo.map((a) => apiRow(a, 1)).join('') + pendingRow(null, null, 1) || '<div class="tnode tempty" style="--d:1"><span class="tchev"></span>vazia</div>')}`;
  const newApp = selKind === 'app' && selId === 'new' ? `<div class="tnode tapp active" style="--d:0"><span class="tchev"></span>${ico}<span class="tname">${esc(appDraft.name || 'Novo domínio')} <i>(não salva)</i></span></div>` : '';

  el.innerHTML = `<div class="apis-layout">
    <div class="panel apis-list">
      <h2 style="margin:0 0 10px">APIs</h2>
      <div class="apis-actions">
        <button type="button" class="secondary" id="appNew"><span aria-hidden="true">+</span> Domínio</button>
        <button type="button" class="secondary accent" id="apiNew"><span aria-hidden="true">+</span> API</button>
      </div>
      <div class="ttree" id="ttree">${tree}${newApp}${soloHtml}</div>
      <p class="hint" style="margin:10px 0 0">Arraste uma API para uma pasta ou domínio, ou sobre outra API para colocá-la na mesma pasta, antes dela (ordena). Também dá para usar "..." &gt; Mover para. Clique no nome do domínio para editar URL base, variáveis e headers comuns.</p>
      <div class="tmenu" id="tmenu" hidden></div>
    </div>
    <div id="apiEditor">${(selKind === 'api' ? draft : appDraft) ? '' : '<div class="panel empty">Selecione uma API ou domínio, ou crie um novo.</div>'}</div>
  </div>`;

  const rerender = () => renderApisTab(el);
  const msgErr = (e) => alert(e.message || e);
  const newApi = (appId, folderId = null) => {
    if (!confirmLeave()) return;
    selKind = 'api'; selId = 'new'; draft = blank(appId, folderId); dirty = false; tab = 'params'; tryOut = null;
    collapsed.delete(appId ? `app:${appId}` : 'solo');
    if (folderId) collapsed.delete(`folder:${folderId}`);
    rerender();
  };
  const appOfFolder = (fid) => appsList().find((g) => (g.folders || []).some((f) => f.id === fid));
  const newFolder = async (appId, parentId = null) => {
    const name = prompt('Nome da nova pasta:');
    if (!name || !name.trim()) return;
    try {
      await api(`/api/apps/${encodeURIComponent(appId)}/folders`, { method: 'POST', body: JSON.stringify({ name, parentId }) });
      collapsed.delete(`app:${appId}`);
      if (parentId) collapsed.delete(`folder:${parentId}`);
      await changed(); rerender();
    } catch (e) { msgErr(e); }
  };
  const menu = $('#tmenu', el);
  const showMenu = (btn, items) => {
    menu.innerHTML = items.map(([k, l, danger]) => `<button type="button" data-act="${k}" class="${danger ? 'danger-text' : ''}">${l}</button>`).join('');
    const r = btn.getBoundingClientRect();
    const host = el.querySelector('.apis-list').getBoundingClientRect();
    menu.style.top = `${r.bottom - host.top + 2}px`;
    menu.style.left = `${Math.max(8, r.right - host.left - 180)}px`;
    menu.hidden = false;
    return new Promise((ok) => {
      const close = (v) => { menu.hidden = true; document.removeEventListener('click', outside, true); ok(v); };
      const outside = (e) => { if (!menu.contains(e.target)) close(null); };
      setTimeout(() => document.addEventListener('click', outside, true));
      menu.onclick = (e) => { const k = e.target.closest('[data-act]')?.dataset.act; if (k) close(k); };
    });
  };

  $('#apiNew', el).addEventListener('click', () => newApi(selKind === 'app' && selId !== 'new' ? selId : (draft?.appId || null), selKind === 'api' ? (draft?.folderId || null) : null));
  $('#appNew', el).addEventListener('click', () => { if (confirmLeave()) { selKind = 'app'; selId = 'new'; appDraft = { name: '', description: '', baseUrl: 'https://', variables: [], headers: [] }; dirty = false; rerender(); } });

  const tree_ = $('#ttree', el);
  tree_.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-toggle],[data-openapp],[data-open],[data-plus],[data-more]');
    if (!t || !tree_.contains(t)) return;
    if (t.dataset.toggle) { const n = t.dataset.toggle; if (collapsed.has(n)) collapsed.delete(n); else collapsed.add(n); rerender(); return; }
    if (t.dataset.openapp) { if (!(selKind === 'app' && selId === t.dataset.openapp) && confirmLeave()) { openApp(t.dataset.openapp); rerender(); } return; }
    if (t.dataset.plus) {
      e.stopPropagation();
      const [kind, id] = t.dataset.plus.split(':');
      if (kind === 'solo') { newApi(null); return; }
      const appId = kind === 'app' ? id : appOfFolder(id)?.id;
      const folderId = kind === 'folder' ? id : null;
      const k = await showMenu(t, [['folder', 'Nova pasta'], ['api', 'Nova API (requisição)']]);
      if (k === 'folder') newFolder(appId, folderId);
      if (k === 'api') newApi(appId, folderId);
      return;
    }
    if (t.dataset.more) {
      e.stopPropagation();
      const [kind, id] = t.dataset.more.split(':');
      if (kind === 'app') {
        const g = appById(id);
        const k = await showMenu(t, [['edit', 'Editar domínio (URL base, variáveis, headers)'], ['rename', 'Renomear'], ['del', 'Excluir', true]]);
        if (k === 'edit') { if (confirmLeave()) { openApp(id); rerender(); } }
        if (k === 'rename') {
          const name = prompt('Novo nome do domínio:', g.name);
          if (name && name.trim() && name !== g.name) {
            const { apis, createdAt, updatedAt, folders, ...body } = g;
            try { await api(`/api/apps/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ ...body, name }) }); await changed(); rerender(); } catch (er) { msgErr(er); }
          }
        }
        if (k === 'del') {
          const n = list.filter((a) => a.appId === id).length;
          if (!confirm(`Excluir o domínio "${g.name}" e as pastas dele? ${n ? `As ${n} API(s) continuam cadastradas, como avulsas. ` : ''}Perfis de credencial que valiam para o domínio passam a listar essas APIs.`)) return;
          try { await api(`/api/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }); if (selKind === 'app' && selId === id) { selKind = 'api'; selId = null; appDraft = null; } await changed(); rerender(); } catch (er) { msgErr(er); }
        }
      }
      if (kind === 'folder') {
        const g = appOfFolder(id);
        const f = g.folders.find((x) => x.id === id);
        const k = await showMenu(t, [['rename', 'Renomear'], ['del', 'Excluir pasta', true]]);
        if (k === 'rename') {
          const name = prompt('Novo nome da pasta:', f.name);
          if (name && name.trim() && name !== f.name) {
            try { await api(`/api/apps/${encodeURIComponent(g.id)}/folders/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name }) }); await changed(); rerender(); } catch (er) { msgErr(er); }
          }
        }
        if (k === 'del') {
          if (!confirm(`Excluir a pasta "${f.name}"? As subpastas e APIs dela sobem para a pasta de cima (nada é apagado).`)) return;
          try { await api(`/api/apps/${encodeURIComponent(g.id)}/folders/${encodeURIComponent(id)}`, { method: 'DELETE' }); await changed(); rerender(); } catch (er) { msgErr(er); }
        }
      }
      if (kind === 'api') {
        const k = await showMenu(t, [['move', 'Mover para...'], ['dup', 'Duplicar'], ['del', 'Excluir', true]]);
        if (k === 'move') {
          if (dirty && selId === id) { alert('Salve ou descarte as alterações desta API antes de movê-la.'); return; }
          const cur = cfg().apis[id];
          // destinos: cada aplicacao, as pastas dela (em qualquer nivel) e APIs avulsas
          const dests = [];
          const walk = (g, parentId, depth) => (g.folders || []).filter((f) => (f.parentId || null) === parentId).sort((x, y) => x.name.localeCompare(y.name))
            .forEach((f) => { dests.push([`${g.id}|${f.id}`, `${'&nbsp;&nbsp;&nbsp;'.repeat(depth)}${esc(f.name)}`]); walk(g, f.id, depth + 1); });
          appsList().forEach((g) => { dests.push([`${g.id}|`, `<b>${esc(g.name)}</b>`]); walk(g, null, 1); });
          dests.push(['|', '<b>APIs avulsas</b>']);
          const here = `${cur.appId || ''}|${cur.folderId || ''}`;
          const dest = await showMenu(t, dests.map(([v, l]) => [v, v === here ? `${l} <i>(atual)</i>` : l]));
          if (!dest || dest === here) return;
          const [appId, folderId] = dest.split('|');
          try {
            await api(`/api/apis/${encodeURIComponent(id)}/move`, { method: 'POST', body: JSON.stringify({ appId: appId || null, folderId: folderId || null }) });
            if (selKind === 'api' && selId === id) { draft.appId = appId || null; draft.folderId = folderId || null; }
            if (appId) collapsed.delete(`app:${appId}`);
            if (folderId) collapsed.delete(`folder:${folderId}`);
            await changed(); rerender();
          } catch (er) { msgErr(er); }
          return;
        }
        if (k && (selId !== id || selKind !== 'api')) { if (!confirmLeave()) return; open(id); rerender(); }
        if (k === 'dup') $('#apiDup', el)?.click();
        if (k === 'del') $('#apiDel', el)?.click();
      }
      return;
    }
    if (t.dataset.open) { if (!(selKind === 'api' && t.dataset.open === selId) && confirmLeave()) { open(t.dataset.open); rerender(); } }
  });

  // arrastar e soltar: API para aplicacao/pasta/avulsas; pasta para outra pasta ou para a raiz da mesma aplicacao
  let dragging = null;
  tree_.addEventListener('dragstart', (e) => {
    const n = e.target.closest('[data-drag]');
    if (!n) return;
    dragging = n.dataset.drag;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragging);
    n.classList.add('dragging');
  });
  tree_.addEventListener('dragend', () => { dragging = null; tree_.querySelectorAll('.dragging,.dropok').forEach((x) => x.classList.remove('dragging', 'dropok')); });
  const target = (e) => e.target.closest('[data-drop]');
  tree_.addEventListener('dragover', (e) => {
    const t = target(e);
    if (!t || !dragging) return;
    if (dragging.startsWith('folder:') && (t.dataset.drop === 'solo' || t.dataset.drop.startsWith('api:'))) return;
    if (t.dataset.drop === dragging) return;
    e.preventDefault();
    tree_.querySelectorAll('.dropok').forEach((x) => x !== t && x.classList.remove('dropok'));
    t.classList.add('dropok');
  });
  tree_.addEventListener('dragleave', (e) => { const t = target(e); if (t && !t.contains(e.relatedTarget)) t.classList.remove('dropok'); });
  tree_.addEventListener('drop', async (e) => {
    const t = target(e);
    if (!t || !dragging) return;
    e.preventDefault();
    const [kind, id] = dragging.split(':');
    const [tk, tid] = t.dataset.drop.split(':');
    if (tk === 'api' && (kind !== 'api' || tid === id)) return;
    // sobre uma API: mesma aplicacao/pasta dela, antes dela
    const ref = tk === 'api' ? cfg().apis[tid] : null;
    const appId = ref ? (ref.appId || null) : tk === 'app' ? tid : tk === 'folder' ? t.dataset.app : null;
    const folderId = ref ? (ref.folderId || null) : tk === 'folder' ? tid : null;
    try {
      if (kind === 'api') {
        if (dirty && selId === id) { alert('Salve ou descarte as alterações desta API antes de movê-la.'); return; }
        await api(`/api/apis/${encodeURIComponent(id)}/move`, { method: 'POST', body: JSON.stringify({ appId, folderId, beforeId: ref ? tid : null }) });
        if (selKind === 'api' && selId === id) { draft.appId = appId; draft.folderId = folderId; }
      } else if (kind === 'folder') {
        const g = appOfFolder(id);
        if (!g || g.id !== appId) { alert('Pastas só podem ser movidas dentro do mesmo domínio.'); return; }
        if (folderId === id) return;
        await api(`/api/apps/${encodeURIComponent(g.id)}/folders/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ parentId: folderId }) });
      }
      if (appId) collapsed.delete(`app:${appId}`);
      if (folderId) collapsed.delete(`folder:${folderId}`);
      await changed();
      rerender();
    } catch (er) { msgErr(er); }
  });

  if (selKind === 'api' && draft) renderEditor($('#apiEditor', el), el);
  if (selKind === 'app' && appDraft) renderAppEditor($('#apiEditor', el), el);
}

function openApp(id) {
  const g = appById(id);
  const { apis, createdAt, updatedAt, ...d } = structuredClone(g);
  selKind = 'app';
  selId = id;
  appDraft = d;
  dirty = false;
}

// Formulario do API Gateway da aplicacao (sem tipo = chamada direta ao backend)
function gatewayForm(gw) {
  const kinds = cfg().gatewayKinds || {};
  const g = gw || {};
  const notes = Array.isArray(g.notes) ? g.notes.join('\n') : (g.notes || '');
  return `<div class="grid2">
      <label>Tipo<select data-gw="kind"><option value="" ${!g.kind ? 'selected' : ''}>Sem gateway (chamada direta)</option>
        ${Object.entries(kinds).map(([k, v]) => `<option value="${esc(k)}" ${k === g.kind ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
      ${g.kind ? `<label>Nome / instância<input data-gw="name" value="${esc(g.name || '')}" placeholder="ex.: apim-br-i-system-integration-prd-001" spellcheck="false"></label>
      <label>Origem da análise<input data-gw="description" value="${esc(g.description || '')}" placeholder="ex.: resource group, domínio, ambiente"></label>
      <label>Data da análise<input type="date" data-gw="analyzedAt" value="${esc(g.analyzedAt || '')}"></label>` : ''}
    </div>
    ${g.kind ? `<label>Observações para o relatório (uma por linha)<textarea data-gw="notes" rows="5" spellcheck="false" placeholder="ex.: Quando o limite é atingido o gateway responde HTTP 429 sem chamar o backend.">${esc(notes)}</textarea></label>` : ''}`;
}

// ---------- editor da aplicacao ----------
function renderAppEditor(el, root) {
  const g = appDraft;
  const mine = apisList().filter((a) => a.appId === selId);
  el.innerHTML = `<div class="panel">
    <div class="row" style="margin:0;justify-content:space-between">
      <input class="api-title" data-g="name" value="${esc(g.name)}" placeholder="Nome do domínio (ex.: Portal de vendas)">
      <div class="row" style="margin:0"><span id="dirtyMark">${dirty ? badge('warning', 'não salva') : ''}</span>
        ${selId !== 'new' ? '<button type="button" class="danger small" id="appDel">Excluir</button>' : ''}</div>
    </div>
    <div class="grid2" style="margin-top:10px">
      <label>URL base<input data-g="baseUrl" value="${esc(g.baseUrl || '')}" placeholder="https://api.exemplo.com.br" spellcheck="false"><small>Valor de {{baseUrl}} nas APIs deste domínio. Em Novo teste dá para trocar só para um teste.</small></label>
      <label>Descrição<input data-g="description" value="${esc(g.description || '')}"></label>
      <label>Fonte de dados padrão<select data-g="sourceId">${sourceOpts(g.sourceId, 'Fonte padrão geral')}</select><small>Usada pelas APIs deste domínio que não escolhem uma fonte própria.</small></label>
    </div>
    <h3 class="subh">API Gateway</h3>
    <p class="hint">Por onde as APIs deste domínio passam. Vai para o relatório (observações do gateway) e para os textos da análise (ex.: "rate limit do Kong").
      O rate limit de cada operação fica na API (aba Configurações).</p>
    ${gatewayForm(g.gateway)}
    <h3 class="subh">Variáveis compartilhadas</h3>
    <p class="hint">Valem para todas as APIs do domínio. Uma variável com o mesmo nome na API tem prioridade.</p>
    ${kvTable('appvars', g.variables, { enabled: false, keyLabel: 'Variável' })}
    <h3 class="subh">Headers compartilhados</h3>
    <p class="hint">Enviados em todas as APIs do domínio (credenciais ficam nos perfis da aba Credenciais). Um header com o mesmo nome na API tem prioridade.</p>
    ${kvTable('appheaders', g.headers)}
    <div class="row">
      <button type="button" class="primary" style="width:auto" id="appSave">Salvar domínio</button>
      ${selId !== 'new' ? '<button type="button" class="secondary" id="appAddApi">Nova API neste domínio</button>' : ''}
      <span class="inline-msg" id="apiMsg"></span>
    </div>
  </div>
  ${selId !== 'new' ? `<div class="panel"><h2>APIs deste domínio (${mine.length})</h2>
    ${mine.length ? `<table class="table"><tbody>${mine.map((a) => `<tr><td>${methodBadge(a.method)}</td><td><b>${esc(a.label)}</b><div class="hint" style="margin:0">${esc(a.url)}</div></td>
      <td><button type="button" class="secondary small" data-goapi="${esc(a.key)}">Abrir</button></td></tr>`).join('')}</tbody></table>` : '<p class="hint">Nenhuma API. Use "Nova API neste domínio" ou mova uma API existente pelo campo Local dela.</p>'}</div>` : ''}`;

  const msg = (ok, t) => { const m = $('#apiMsg', el); m.className = `inline-msg ${ok ? 'ok' : 'err'}`; m.textContent = t; };
  const touch = () => { if (!dirty) { dirty = true; $('#dirtyMark', el).innerHTML = badge('warning', 'não salva'); } };
  const lists = { appvars: g.variables, appheaders: g.headers };
  el.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.gw) { g.gateway = { ...(g.gateway || {}), [t.dataset.gw]: t.value }; touch(); }
    if (t.dataset.g) { g[t.dataset.g] = t.value; touch(); }
    if (t.dataset.kv) { lists[t.dataset.kv][Number(t.dataset.i)][t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value; touch(); }
  });
  el.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.kv && t.type === 'checkbox') { lists[t.dataset.kv][Number(t.dataset.i)].enabled = t.checked; touch(); }
    if (t.dataset.gw === 'kind') { g.gateway = { ...(g.gateway || {}), kind: t.value }; touch(); renderApisTab(root); }
  });
  el.addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.kvadd) { lists[t.dataset.kvadd].push(t.dataset.kvadd === 'appvars' ? { key: '', value: '' } : { key: '', value: '', enabled: true }); touch(); renderApisTab(root); }
    if (t.dataset.kvrm) { lists[t.dataset.kvrm].splice(Number(t.dataset.i), 1); touch(); renderApisTab(root); }
    if (t.dataset.goapi && confirmLeave()) { open(t.dataset.goapi); renderApisTab(root); }
  });
  $('#appAddApi', el)?.addEventListener('click', () => { if (confirmLeave()) { const id = selId; selKind = 'api'; selId = 'new'; draft = blank(id); dirty = false; tab = 'params'; tryOut = null; renderApisTab(root); } });
  $('#appSave', el).addEventListener('click', async () => {
    try {
      const saved = await api(selId === 'new' ? '/api/apps' : `/api/apps/${encodeURIComponent(selId)}`, { method: selId === 'new' ? 'POST' : 'PUT', body: JSON.stringify(g) });
      await changed();
      openApp(saved.id);
      renderApisTab(root);
      const m = root.querySelector('#apiMsg');
      if (m) { m.className = 'inline-msg ok'; m.textContent = 'Domínio salvo.'; }
    } catch (err) { msg(false, err.message); }
  });
  $('#appDel', el)?.addEventListener('click', async () => {
    if (!confirm(`Excluir o domínio "${g.name}"? ${mine.length ? `As ${mine.length} API(s) dela continuam cadastradas, como avulsas ({{baseUrl}} passa a usar a URL base geral do teste). ` : ''}Perfis de credencial que valiam para o domínio passam a listar essas APIs.`)) return;
    try {
      await api(`/api/apps/${encodeURIComponent(selId)}`, { method: 'DELETE' });
      selKind = 'api'; selId = null; appDraft = null; dirty = false;
      await changed();
      renderApisTab(root);
    } catch (err) { msg(false, err.message); }
  });
}

function open(id) {
  const a = cfg().apis[id];
  selKind = 'api';
  selId = id;
  // id, key e folderPath sao do cadastro/exibicao: nao vao no rascunho (senao a copia herda o id da original)
  const { id: _id, key, createdAt, updatedAt, appName, folderPath, ...d } = structuredClone(a);
  draft = { ...blank(), ...d, body: { mode: 'none', raw: '', form: [], ...(d.body || {}) }, checks: d.checks || [] };
  dirty = false;
  tryOut = null;
  tryProfile = null;
}

function confirmLeave() {
  return !dirty || confirm('Há alterações não salvas nesta API. Descartar?');
}

// ---------- tabelas chave/valor ----------
function kvTable(name, rows, opts = {}) {
  const en = opts.enabled !== false;
  return `<table class="table kv-table"><thead><tr>${en ? '<th style="width:32px"></th>' : ''}<th>${opts.keyLabel || 'Chave'}</th><th>Valor</th><th style="width:40px"></th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr>${en ? `<td><input type="checkbox" data-kv="${name}" data-i="${i}" data-f="enabled" ${r.enabled !== false ? 'checked' : ''}></td>` : ''}
      <td><input data-kv="${name}" data-i="${i}" data-f="key" value="${esc(r.key)}" spellcheck="false"></td>
      <td><input data-kv="${name}" data-i="${i}" data-f="value" value="${esc(r.value)}" spellcheck="false"></td>
      <td><button type="button" class="linkbtn" data-kvrm="${name}" data-i="${i}" title="Remover">remover</button></td></tr>`).join('')
      || `<tr><td colspan="${en ? 4 : 3}" class="hint">Nenhum item.</td></tr>`}
  </tbody></table>
  <div class="row" style="margin-top:6px"><button type="button" class="secondary small" data-kvadd="${name}">Adicionar</button></div>`;
}
function kvList(name) {
  if (name === 'form') return draft.body.form;
  return draft[name];
}

// fonte de dados efetiva da API em edicao: a dela, a da aplicacao ou a padrao
function sourceOfDraft(d) {
  const list = cfg().sources || [];
  const byId = (id) => list.find((x) => x.id === id);
  return byId(d?.sourceId) || byId(appById(d?.appId)?.sourceId) || byId(cfg().defaultSourceId) || null;
}

function varsHelp(appVars = [], src = null) {
  const c = cfg();
  const cols = src?.columns || [];
  const r = c.request || {};
  const chip = (v, t) => `<code class="varchip" data-insert="{{${esc(v)}}}" title="${esc(t || '')}">{{${esc(v)}}}</code>`;
  return `<div class="sla-help vars-help">
    <p><b>Variáveis disponíveis</b> (clique num campo e depois na variável para inserir no cursor; sem campo selecionado, ela é copiada). Use <code>{{nome}}</code> na URL, params, headers, body ou nas variáveis da API.</p>
    <p>Teste: ${chip('baseUrl', 'URL base do domínio (ou a geral, para API avulsa)')}</p>
    ${appVars.length ? `<p>Do domínio: ${appVars.map((v) => chip(v.key, v.value)).join(' ')}</p>` : ''}
    <p>Massa (campos tratados): ${(r.massaFields || []).map((f) => chip(f)).join(' ')}</p>
    <p>Colunas da fonte ${src ? `<b>${esc(src.name)}</b>` : ''}: ${cols.length ? cols.map((f) => chip(f)).join(' ') : `<span class="hint">${src?.error ? `fonte com erro: ${esc(src.error)}` : 'nenhuma'}</span>`} <span class="hint">(troque em Configurações ou na aba Fontes)</span></p>
    <p>Dinâmicas: ${(r.dynamic || []).map(([v, t]) => chip(v.split(' ')[0], t)).join(' ')} <span class="hint">($data+N: hoje mais N dias)</span></p>
    <p class="hint" style="margin:0">Na URL e nos params os valores são codificados automaticamente; no body JSON, escapados. Cada requisição usa um registro sorteado da massa entre os que têm todos os campos usados preenchidos.</p>
  </div>`;
}

// opcoes do seletor de fonte de dados; vazio = herdada (aplicacao ou padrao)
function sourceOpts(cur, inheritLabel) {
  const list = cfg().sources || [];
  const def = list.find((x) => x.id === cfg().defaultSourceId);
  return `<option value="" ${!cur ? 'selected' : ''}>${esc(inheritLabel)}${!inheritLabel.startsWith('Do domínio') && def ? ` (${esc(def.name)})` : ''}</option>`
    + list.map((x) => `<option value="${esc(x.id)}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}${x.error ? ' (com erro)' : x.rows != null ? ` (${fInt(x.rows)} registros)` : ''}</option>`).join('');
}

function renderEditor(el, root) {
  const d = draft;
  const c = cfg();
  const tabs = [['params', `Params${d.params.length ? ` (${d.params.length})` : ''}`], ['headers', `Headers${d.headers.length ? ` (${d.headers.length})` : ''}`],
    ['body', `Body${d.body.mode !== 'none' ? ' *' : ''}`], ['variables', `Variáveis${d.variables.length ? ` (${d.variables.length})` : ''}`],
    ['checks', `Validação${d.checks.length ? ` (${d.checks.filter((x) => x.enabled !== false).length})` : ''}`], ['settings', 'Configurações']];
  let pane = '';
  const app = appById(d.appId);
  const inherited = (list, label) => (list.length
    ? `<div class="sla-help"><b>Herdados do domínio ${esc(app.name)}</b> (um item com o mesmo nome aqui tem prioridade): ${list.map((x) => `<code>${esc(x.key)}</code> = ${esc(x.value)}`).join(', ')}</div>` : '');
  if (tab === 'params') pane = `<p class="hint">Parâmetros de query adicionados à URL (também pode escrever direto na URL).</p>${kvTable('params', d.params)}`;
  if (tab === 'headers') pane = `<p class="hint">Credenciais (Authorization, subscription key, API key) não ficam aqui: configure nos perfis da aba Credenciais. Content-Type é definido pelo tipo de body se não for informado.</p>${app ? inherited(app.headers.filter((h) => h.enabled !== false), 'headers') : ''}${kvTable('headers', d.headers)}`;
  if (tab === 'body') {
    pane = `<div class="row" style="margin:0 0 8px">${(c.request?.bodyModes || ['none', 'json', 'text', 'form']).map((m) => `<label class="check"><input type="radio" name="bodyMode" value="${m}" ${d.body.mode === m ? 'checked' : ''}> ${{ none: 'Nenhum', json: 'raw JSON', text: 'raw texto', form: 'x-www-form-urlencoded' }[m]}</label>`).join('')}</div>
      ${d.body.mode === 'json' || d.body.mode === 'text' ? `<textarea class="code" rows="12" data-d="body.raw" spellcheck="false">${esc(d.body.raw)}</textarea>
        ${d.body.mode === 'json' ? '<div class="row"><button type="button" class="secondary small" id="fmtJson">Formatar JSON</button><span class="inline-msg" id="jsonMsg"></span></div>' : ''}` : ''}
      ${d.body.mode === 'form' ? kvTable('form', d.body.form, { enabled: true }) : ''}
      ${d.body.mode === 'none' ? '<p class="hint">Requisição sem corpo.</p>' : ''}`;
  }
  if (tab === 'variables') pane = `<p class="hint">Valores próprios desta API. Podem usar outras variáveis, ex.: <code>{{$data+1}}T08:00:00</code>.</p>${app ? inherited(app.variables, 'variáveis') : ''}${kvTable('variables', d.variables, { enabled: false, keyLabel: 'Variável' })}`;
  if (tab === 'checks') pane = checksPane(d.checks);
  if (tab === 'settings') {
    pane = `<div class="grid2">
      <label>Identificador técnico (relatórios e CSV)<input data-d="name" value="${esc(d.name || '')}" placeholder="${esc(d.label || 'ex.: geographicAddressManagement')}"></label>
      <label>Descrição<input data-d="description" value="${esc(d.description || '')}"></label>
      <label>SLA p95 padrão (ms)<input type="number" min="50" data-d="slaP95Ms" value="${esc(d.slaP95Ms)}"><small>Sugestão inicial do SLA em Novo teste.</small></label>
      <label>Cor nos gráficos<input type="color" data-d="color" value="${esc(d.color || '#6c5ce7')}" style="height:36px"></label>
      <label>Fonte de dados<select data-d="sourceId">${sourceOpts(d.sourceId, app ? `Do domínio ${app.name} (${sourceOfDraft({ appId: d.appId })?.name || 'sem fonte'})` : 'Fonte padrão')}</select>
        <small>De onde vêm as colunas {{nome}} e os campos tratados. Veja na aba Fontes quais APIs estão aptas a cada fonte.</small></label>
    </div>
    <h3 class="subh">Rate limit no gateway (opcional)</h3>
    <p class="hint">Limite desta operação no API Gateway do domínio${app?.gateway?.kind ? ` (${esc(cfg().gatewayKinds?.[app.gateway.kind]?.label || '')}${app.gateway.name ? ` ${esc(app.gateway.name)}` : ''})` : ''}. Se informado, o Novo teste avisa quando o pico passa do limite e sugere o valor de calls.</p>
    <div class="grid2">
      <label>Chamadas (calls)<input type="number" min="0" data-d="limit.calls" value="${esc(d.limit?.calls ?? '')}" placeholder="vazio = sem limite conhecido"></label>
      <label>Período (s)<input type="number" min="1" data-d="limit.periodSec" value="${esc(d.limit?.periodSec ?? 60)}"></label>
      <label>API no gateway<input data-d="apimApi" value="${esc(d.apimApi || '')}"></label>
      <label>Operação no gateway<input data-d="apimOperation" value="${esc(d.apimOperation || '')}"></label>
      <label>Policy (texto)<input data-d="limit.policy" value="${esc(d.limit?.policy || '')}"></label>
      <label>Chave do contador<input data-d="limit.counterKey" value="${esc(d.limit?.counterKey || '')}" placeholder="ex.: appid do token + id da API"></label>
    </div>`;
  }

  const profiles = profilesList();
  if (tryProfile == null) tryProfile = preferredProfile(selId !== 'new' ? selId : '') || '';
  // local da API: avulsa, raiz de uma aplicacao ou uma pasta (qualquer nivel)
  const cur = `${d.appId || ''}|${d.folderId || ''}`;
  const folderOpts = (g, parentId, depth) => (g.folders || []).filter((f) => (f.parentId || null) === parentId).sort((x, y) => x.name.localeCompare(y.name))
    .map((f) => `<option value="${esc(g.id)}|${esc(f.id)}" ${cur === `${g.id}|${f.id}` ? 'selected' : ''}>${'&nbsp;&nbsp;&nbsp;'.repeat(depth)}${esc(f.name)}</option>${folderOpts(g, f.id, depth + 1)}`).join('');
  const appOpts = `<option value="|" ${cur === '|' ? 'selected' : ''}>Avulsa (sem domínio)</option>${appsList().map((g) => `<option value="${esc(g.id)}|" ${cur === `${g.id}|` ? 'selected' : ''}>${esc(g.name)}</option>${folderOpts(g, null, 1)}`).join('')}`;
  el.innerHTML = `<div class="panel">
    <div class="row" style="margin:0;justify-content:space-between">
      <input class="api-title" data-d="label" value="${esc(d.label)}" placeholder="Nome da API (ex.: Consulta de endereço)">
      <label class="row" style="margin:0;gap:6px;font-size:12.5px">Local<select data-loc style="max-width:260px">${appOpts}</select></label>
      <div class="row" style="margin:0"><span id="dirtyMark">${dirty ? badge('warning', 'não salva') : ''}</span>
        <button type="button" class="secondary small" id="apiCurl">Importar cURL</button>
        ${selId !== 'new' ? '<button type="button" class="secondary small" id="apiDup">Duplicar</button><button type="button" class="danger small" id="apiDel">Excluir</button>' : ''}</div>
    </div>
    <div class="reqline">
      <select data-d="method">${(c.request?.methods || ['GET', 'POST']).map((m) => `<option ${m === d.method ? 'selected' : ''}>${m}</option>`).join('')}</select>
      <input data-d="url" value="${esc(d.url)}" placeholder="{{baseUrl}}/caminho/recurso" spellcheck="false">
      <button type="button" class="primary" id="apiSend" style="width:auto">Enviar</button>
      <button type="button" class="primary" id="apiSave" style="width:auto">Salvar</button>
    </div>
    <div id="apiMsg" class="inline-msg"></div>
    <div class="subtabs">${tabs.map(([k, l]) => `<button type="button" class="${k === tab ? 'active' : ''}" data-tab-api="${k}">${l}</button>`).join('')}</div>
    <div class="subpane">${pane}</div>
    ${varsHelp(app ? app.variables : [], sourceOfDraft(d))}
  </div>
  <div class="panel">
    <h2>Enviar (requisição de conferência)</h2>
    <p class="hint">Envia <b>uma</b> requisição real com um registro sorteado da massa, para conferir URL, body e resposta antes do teste de carga. Usa a URL base ${app ? `do domínio ${esc(app.name)} (como está em Novo teste)` : 'geral de Novo teste'} e a credencial escolhida abaixo; os segredos são os mesmos da memória desta página.</p>
    <div class="grid2">
      <label>URL base ({{baseUrl}})<input id="tryBase" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore value="${esc(baseUrlOf(d.appId || null) || '')}"></label>
      <label>Credencial<select id="tryProfile"><option value="">Sem credencial</option>${profiles.map((p) => `<option value="${esc(p.id)}" ${p.id === tryProfile ? 'selected' : ''}>${esc(p.name)} (${esc(p.typeLabel)})</option>`).join('')}</select></label>
      <label>Linha da massa (opcional)<input id="tryLine" name="massaLine" placeholder="aleatória (ex.: 15 ou Aba:15)" spellcheck="false" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore></label>
    </div>
    <div id="trySecrets"></div>
    <div id="tryOut">${tryOut ? tryHtml(tryOut) : ''}</div>
  </div>`;

  if (tryProfile) renderSecretFields($('#trySecrets', el), tryProfile);
  bindEditor(el, root);
}

// Aba Validação: regras aplicadas a cada resposta 2xx durante o teste (lib/checks.js)
const CHECK_HELP = {
  contains: ['', 'texto que deve aparecer'], notContains: ['', 'texto que não pode aparecer (ex.: "erro")'],
  jsonExists: ['ex.: $.id ou $[0].id', ''], jsonNotEmpty: ['ex.: $.geographicAddress ou $ (raiz)', ''],
  jsonEquals: ['ex.: $.status', 'valor esperado (texto)'], maxMs: ['', 'ex.: 3000'],
  jsonArrayHas: ['ex.: $[*].geographicAddressComplement', 'ex.: name={{Complemento}}; value={{Complemento Valor}}'],
};
function checksPane(list) {
  const types = cfg().request?.checkTypes || {};
  const needs = (t) => types[t]?.needs || 'value';
  const row = (c, i) => {
    const n = needs(c.type);
    const [ph1, ph2] = CHECK_HELP[c.type] || ['', ''];
    return `<tr>
      <td><input type="checkbox" data-ck="${i}" data-f="enabled" ${c.enabled !== false ? 'checked' : ''} aria-label="Regra ativa"></td>
      <td><select data-ck="${i}" data-f="type">${Object.entries(types).map(([k, v]) => `<option value="${k}" ${k === c.type ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></td>
      <td>${n === 'path' || n === 'both' ? `<input data-ck="${i}" data-f="path" value="${esc(c.path || '')}" placeholder="${esc(ph1)}" spellcheck="false">` : '<span class="hint">-</span>'}</td>
      <td>${n === 'value' || n === 'both' ? `<input data-ck="${i}" data-f="value" value="${esc(c.value || '')}" placeholder="${esc(ph2)}" spellcheck="false" ${c.type === 'maxMs' ? 'inputmode="numeric"' : ''}>` : '<span class="hint">-</span>'}</td>
      <td><button type="button" class="linkbtn" data-ckrm="${i}" title="Remover">remover</button></td></tr>`;
  };
  return `<p class="hint">Regras conferidas em cada resposta <b>2xx</b> durante o teste. Se alguma falhar, a resposta conta como <b>2xx inválida</b> (erro), com o motivo nas amostras de erro do relatório.
      Respostas fora de 2xx seguem as regras de sempre (status HTTP e respostas funcionais). Caminho JSON no formato <code>$.campo.lista[0].id</code>; <code>[*]</code> pega todos os itens de uma lista (passa se algum atender).
      O valor aceita <code>{{variáveis}}</code> (colunas da fonte de dados, campos e variáveis da API), resolvidas com o mesmo registro da massa da requisição.
      <b>Lista JSON tem item com</b>: condições <code>campo=valor</code> separadas por <code>;</code>, comparadas sem diferenciar maiúsculas e acentos.
      Regras que leem o corpo fazem o gerador ler a resposta inteira (até 2 MB), o que usa um pouco mais de CPU em cargas altas.</p>
    <table class="table kv-table"><thead><tr><th style="width:32px"></th><th style="width:230px">Regra</th><th>Caminho JSON</th><th>Valor</th><th style="width:40px"></th></tr></thead><tbody>
    ${list.map(row).join('') || '<tr><td colspan="5" class="hint">Nenhuma regra: qualquer 2xx conta como sucesso.</td></tr>'}
    </tbody></table>
    <div class="row" style="margin-top:6px"><button type="button" class="secondary small" data-ckadd>Adicionar regra</button></div>`;
}

function tryHtml(o) {
  if (o.error) return `<div class="obs crit"><b>Falha</b>${esc(o.error)}</div>`;
  const rs = o.response;
  const rq = o.request;
  let body = rs.body;
  try { body = JSON.stringify(JSON.parse(rs.body), null, 2); } catch { /* texto */ }
  const lvl = rs.status < 300 ? 'good' : rs.status < 500 ? 'warning' : 'critical';
  return `<div class="row" style="margin:10px 0 6px">${badge(lvl, `HTTP ${rs.status}`)} <span>${fInt(rs.timeMs)} ms</span> <span>${fInt(rs.bytes)} bytes${rs.truncated ? ' (corpo cortado em 20 KB)' : ''}</span>
      ${rq.massaLine ? `<span class="hint" style="margin:0">${rq.source ? `fonte ${esc(rq.source)}, ` : ''}${rq.massaSheet ? `aba ${esc(rq.massaSheet)}, ` : ''}linha ${esc(rq.massaLine)} (${esc(rq.input)})</span>` : ''}</div>
    ${o.checks?.length ? `<ul class="checklist">${o.checks.map((c) => `<li>${badge({ pass: 'good', fail: 'critical', skip: 'info', off: 'info' }[c.state], { pass: 'passou', fail: 'falhou', skip: 'não aplicada (não 2xx)', off: 'desativada' }[c.state])} ${esc(c.msg || c.desc)}</li>`).join('')}</ul>` : ''}
    <pre class="code-out">${esc(body || '(sem corpo)')}</pre>
    <details class="adv"><summary>Requisição enviada</summary><pre class="code-out">${esc(`${rq.method} ${rq.url}\n${Object.entries(rq.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}${rq.body != null ? `\n\n${rq.body}` : ''}`)}</pre></details>
    <details class="adv"><summary>Headers da resposta</summary><pre class="code-out">${esc(Object.entries(rs.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n'))}</pre></details>`;
}

function setPath(obj, pathStr, val) {
  const ks = pathStr.split('.');
  let o = obj;
  for (let i = 0; i < ks.length - 1; i++) o = (o[ks[i]] ||= {});
  o[ks[ks.length - 1]] = val;
}

// Copia para a area de transferencia; navigator.clipboard so existe em https ou localhost,
// entao usa o metodo antigo (textarea + execCommand) como alternativa.
async function copyText(v) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(v); return true; } } catch { /* tenta o metodo antigo */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = v; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

function bindEditor(el, root) {
  const rerender = () => renderApisTab(root);
  const msg = (ok, t) => { const m = $('#apiMsg', el); m.className = `inline-msg ${ok ? 'ok' : 'err'}`; m.textContent = t; };
  const touch = () => { if (!dirty) { dirty = true; $('#dirtyMark', el).innerHTML = badge('warning', 'não salva'); } };

  el.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.d) {
      let v = t.type === 'number' ? (t.value === '' ? '' : Number(t.value)) : t.value;
      if (t.dataset.d.startsWith('limit.')) draft.limit ||= { calls: '', periodSec: 60, policy: '', counterKey: '' };
      setPath(draft, t.dataset.d, v);
      touch();
    }
    if (t.dataset.kv) {
      const row = kvList(t.dataset.kv)[Number(t.dataset.i)];
      row[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value;
      touch();
    }
    if (t.dataset.ck != null && t.tagName === 'INPUT' && t.type !== 'checkbox') { draft.checks[Number(t.dataset.ck)][t.dataset.f] = t.value; touch(); }
  });
  el.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.kv && t.type === 'checkbox') { kvList(t.dataset.kv)[Number(t.dataset.i)].enabled = t.checked; touch(); }
    if (t.name === 'bodyMode') { draft.body.mode = t.value; touch(); rerender(); }
    if (t.dataset.ck != null && t.type === 'checkbox') { draft.checks[Number(t.dataset.ck)].enabled = t.checked; touch(); }
    if (t.dataset.ck != null && t.dataset.f === 'type') { draft.checks[Number(t.dataset.ck)].type = t.value; touch(); rerender(); }
    if (t.dataset.d === 'method' || t.dataset.d === 'sourceId') rerender();
    if (t.dataset.loc != null) { const [ap, fo] = t.value.split('|'); draft.appId = ap || null; draft.folderId = fo || null; touch(); rerender(); }
  });
  el.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.dataset.tabApi) { tab = t.dataset.tabApi; rerender(); return; }
    if (t.dataset.kvadd) { kvList(t.dataset.kvadd).push(t.dataset.kvadd === 'variables' ? { key: '', value: '' } : { key: '', value: '', enabled: true }); touch(); rerender(); return; }
    if (t.dataset.ckadd != null) { draft.checks.push({ type: 'jsonNotEmpty', path: '', value: '', enabled: true }); touch(); rerender(); return; }
    if (t.dataset.ckrm != null) { draft.checks.splice(Number(t.dataset.ckrm), 1); touch(); rerender(); return; }
    if (t.dataset.kvrm) { kvList(t.dataset.kvrm).splice(Number(t.dataset.i), 1); touch(); rerender(); return; }
    if (t.dataset.insert) {
      const v = t.dataset.insert;
      // insere no ultimo campo de texto em que o usuario clicou (como no Postman)
      const f = lastField && lastField.isConnected && el.contains(lastField) ? lastField : null;
      if (f) {
        const a = f.selectionStart ?? f.value.length;
        const b = f.selectionEnd ?? a;
        f.value = f.value.slice(0, a) + v + f.value.slice(b);
        f.focus();
        f.setSelectionRange?.(a + v.length, a + v.length);
        f.dispatchEvent(new Event('input', { bubbles: true }));
        msg(true, `${v} inserido.`);
        return;
      }
      msg(true, (await copyText(v)) ? `${v} copiado. Cole com Ctrl+V no campo desejado.` : `Não foi possível copiar: clique antes no campo e depois na variável, ou digite ${v}.`);
    }
  });
  // ultimo campo de texto focado no editor, destino do clique numa variavel
  let lastField = null;
  el.addEventListener('focusin', (e) => {
    const t = e.target;
    if ((t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && /^(text|search|url|)$/.test(t.type || ''))) && (t.dataset.kv || t.dataset.d || t.dataset.ck != null)) lastField = t;
  });
  // o clique na variavel nao tira o foco (nem a selecao) do campo
  el.addEventListener('mousedown', (e) => { if (e.target.dataset?.insert) e.preventDefault(); });

  $('#fmtJson', el)?.addEventListener('click', () => {
    // formata preservando as variaveis: troca cada {{x}} por um marcador antes do parse
    const vars = [];
    const tmp = draft.body.raw.replace(/\{\{[^{}]+\}\}/g, (m) => { vars.push(m); return `"__v${vars.length - 1}__"`; });
    try {
      let out = JSON.stringify(JSON.parse(tmp), null, 2);
      out = out.replace(/"__v(\d+)__"/g, (_, i) => vars[Number(i)]);
      draft.body.raw = out; touch(); rerender();
    } catch (err) { const m = $('#jsonMsg', el); m.className = 'inline-msg err'; m.textContent = `JSON inválido: ${err.message}`; }
  });

  $('#tryProfile', el).addEventListener('change', (e) => { tryProfile = e.target.value; renderSecretFields($('#trySecrets', el), tryProfile); if (!tryProfile) $('#trySecrets', el).innerHTML = ''; });

  $('#apiSend', el).addEventListener('click', async () => {
    const out = $('#tryOut', el);
    // o gerenciador de senhas do navegador pode preencher este campo com o login salvo (ex.: client ID)
    const lineIn = $('#tryLine', el);
    const line = lineIn.value.trim();
    if (line && !/^(\d+|[^:]+:\s*\d+)$/.test(line)) {
      lineIn.value = '';
      tryOut = { error: `O campo Linha da massa tinha "${line}", que não é um número de linha (o navegador pode ter preenchido sozinho com um login salvo). O campo foi limpo: clique em Enviar de novo para sortear um registro, ou informe 15 ou Aba:15.` };
      out.innerHTML = tryHtml(tryOut);
      return;
    }
    out.innerHTML = '<p class="hint">Enviando...</p>';
    try {
      tryOut = await api('/api/apis/try', { method: 'POST', body: JSON.stringify({
        api: draft, baseUrl: $('#tryBase', el).value, profileId: tryProfile || null, secrets: tryProfile ? secretsOf(tryProfile) : {}, line: line || null,
      }) });
    } catch (err) { tryOut = { error: err.message }; }
    if (selKind === 'api') markTried(selId, tryOut);
    out.innerHTML = tryHtml(tryOut);
    out.scrollIntoView({ block: 'nearest' });
  });

  $('#apiSave', el).addEventListener('click', async () => {
    const body = structuredClone(draft);
    if (body.limit && !(Number(body.limit.calls) > 0)) body.limit = null;
    try {
      const saved = await api(selId === 'new' ? '/api/apis' : `/api/apis/${encodeURIComponent(selId)}`, { method: selId === 'new' ? 'POST' : 'PUT', body: JSON.stringify(body) });
      await changed();
      open(saved.key);
      renderApisTab(root);
      // a tela foi redesenhada: a mensagem vai no editor novo
      const m = root.querySelector('#apiMsg');
      if (m) { m.className = 'inline-msg ok'; m.textContent = 'API salva. Já aparece em Novo teste, Credenciais e Roteiro.'; }
    } catch (err) { msg(false, err.message); }
  });

  $('#apiDel', el)?.addEventListener('click', async () => {
    if (!confirm(`Excluir a API "${draft.label}"? Testes antigos continuam no histórico; perfis de credencial deixam de listar esta API.`)) return;
    try {
      await api(`/api/apis/${encodeURIComponent(selId)}`, { method: 'DELETE' });
      selId = null; draft = null; dirty = false;
      await changed();
      renderApisTab(root);
    } catch (err) { msg(false, err.message); }
  });

  $('#apiDup', el)?.addEventListener('click', () => {
    if (!confirmLeave()) return;
    const { id: _id, ...copy } = structuredClone(draft);
    // nome livre na mesma pasta: "X (cópia)", "X (cópia 2)", ...
    const taken = new Set(apisList().filter((a) => (a.appId || null) === (copy.appId || null) && (a.folderId || null) === (copy.folderId || null)).map((a) => a.label.toLowerCase()));
    const base = copy.label.replace(/ \(cópia(?: \d+)?\)$/, '');
    let label = `${base} (cópia)`;
    for (let n = 2; taken.has(label.toLowerCase()); n++) label = `${base} (cópia ${n})`;
    selId = 'new';
    draft = { ...copy, label, color: '' };
    dirty = true; tryOut = null;
    renderApisTab(root);
  });

  $('#apiCurl', el).addEventListener('click', () => {
    const txt = prompt('Cole o comando cURL (no Postman: Code > cURL):');
    if (!txt) return;
    try {
      const { def, dropped } = parseCurl(txt);
      draft = { ...draft, ...def, label: draft.label || def.label };
      dirty = true;
      tab = def.body.mode !== 'none' ? 'body' : 'params';
      rerender();
      msg(true, `cURL importado.${dropped.length ? ` Headers de credencial ignorados (use um perfil na aba Credenciais): ${dropped.join(', ')}.` : ''} Troque os valores fixos por variáveis da massa, ex.: {{externalId}}.`);
    } catch (err) { msg(false, err.message); }
  });
}

// ---------- importacao de cURL ----------
function shellSplit(s) {
  const out = [];
  let cur = '';
  let q = null;
  let has = false;
  const src = s.replace(/\\\r?\n/g, ' ');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === q) { q = null; continue; }
      if (ch === '\\' && q === '"' && i + 1 < src.length) { cur += src[++i]; continue; }
      cur += ch; continue;
    }
    if (ch === "'" || ch === '"') { q = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < src.length) { cur += src[++i]; has = true; continue; }
    if (/\s/.test(ch)) { if (cur || has) { out.push(cur); cur = ''; has = false; } continue; }
    cur += ch; has = true;
  }
  if (q) throw new Error('Aspas não fechadas no comando cURL.');
  if (cur || has) out.push(cur);
  return out;
}

export function parseCurl(txt) {
  const t = shellSplit(txt.trim());
  if (!t.length || !/^curl(\.exe)?$/i.test(t[0])) throw new Error('O texto não começa com curl.');
  let method = null;
  let url = null;
  const headers = [];
  const data = [];
  let isForm = false;
  for (let i = 1; i < t.length; i++) {
    const a = t[i];
    const next = () => t[++i];
    if (a === '-X' || a === '--request') method = String(next()).toUpperCase();
    else if (a === '-H' || a === '--header') { const h = next(); const k = h.indexOf(':'); if (k > 0) headers.push({ key: h.slice(0, k).trim(), value: h.slice(k + 1).trim(), enabled: true }); }
    else if (['-d', '--data', '--data-raw', '--data-binary', '--data-ascii'].includes(a)) data.push(next());
    else if (a === '--data-urlencode') { data.push(next()); isForm = true; }
    else if (a === '--url') url = next();
    else if (a === '-u' || a === '--user') next();
    else if (['-A', '--user-agent', '-e', '--referer', '-o', '--output', '-b', '--cookie', '-m', '--max-time', '--connect-timeout', '-w', '--write-out'].includes(a)) next();
    else if (a === '-G' || a === '--get') method = 'GET';
    else if (!a.startsWith('-') && !url) url = a;
  }
  if (!url) throw new Error('URL não encontrada no comando cURL.');
  const dropped = headers.filter((h) => AUTH_HEADERS.test(h.key)).map((h) => h.key);
  const keep = headers.filter((h) => !AUTH_HEADERS.test(h.key) && !/^(content-length|host|connection|accept-encoding)$/i.test(h.key));
  const params = [];
  const qi = url.indexOf('?');
  if (qi >= 0) {
    for (const [k, v] of new URLSearchParams(url.slice(qi + 1))) params.push({ key: k, value: v, enabled: true });
    url = url.slice(0, qi);
  }
  const ct = keep.find((h) => /^content-type$/i.test(h.key))?.value || '';
  const raw = data.join('&');
  let body = { mode: 'none', raw: '', form: [] };
  if (data.length) {
    if (isForm || /x-www-form-urlencoded/i.test(ct)) {
      body = { mode: 'form', raw: '', form: [...new URLSearchParams(raw)].map(([k, v]) => ({ key: k, value: v, enabled: true })) };
    } else {
      let isJson = /json/i.test(ct);
      try { JSON.parse(raw); isJson = true; } catch { /* texto */ }
      body = { mode: isJson ? 'json' : 'text', raw, form: [] };
    }
  }
  // Content-Type padrao do body nao precisa ficar como header
  const headersOut = keep.filter((h) => !(/^content-type$/i.test(h.key) && ((body.mode === 'json' && /application\/json/i.test(h.value)) || (body.mode === 'form' && /x-www-form-urlencoded/i.test(h.value)))));
  const last = url.replace(/^https?:\/\/[^/]+/i, '').split('/').filter(Boolean).pop() || 'API importada';
  return {
    def: { method: method || (data.length ? 'POST' : 'GET'), url, params, headers: headersOut, body, label: last },
    dropped,
  };
}
