// Credenciais: cadastro de perfis (aba Credenciais) e escolha da credencial de cada API (Novo teste / Roteiro).
// O perfil salvo no servidor nao tem segredos. Os segredos digitados ficam so na memoria desta pagina
// (variavel SECRETS): nao vao para localStorage nem para disco e somem ao recarregar ou fechar a pagina.

const R = window.StressReport;
const { esc, swatch, badge, fDate } = R;
const $ = (s, el = document) => el.querySelector(s);

let CFG = null;
let api = null;
let onChange = () => {};
let goto = () => {};
let PROFILES = [];
const SECRETS = {};          // profileId -> { campo: valor }   (memoria da pagina)
let SEL = loadSel();         // api -> profileId                (nao secreto, fica no navegador)

function loadSel() {
  try { return JSON.parse(localStorage.getItem('sto.authSel') || '{}') || {}; } catch { return {}; }
}
function saveSel() { localStorage.setItem('sto.authSel', JSON.stringify(SEL)); }
// Credenciais escolhidas no Novo teste (so os ids dos perfis, nada secreto). null = ainda nao escolhido
let ACTIVE = (() => { try { const x = JSON.parse(localStorage.getItem('sto.authActive')); return Array.isArray(x) ? x : null; } catch { return null; } })();
function saveActive() { localStorage.setItem('sto.authActive', JSON.stringify(ACTIVE)); }
function activeIds() {
  // primeira vez: parte das credenciais que ja estavam escolhidas por API
  if (ACTIVE == null) ACTIVE = [...new Set(Object.values(SEL))];
  return ACTIVE.filter((id) => PROFILES.some((p) => p.id === id));
}
// credenciais escolhidas que cobrem a API
function activeFor(a) { const ids = activeIds(); return compatible(a).filter((p) => ids.includes(p.id)); }
// Para a secao 2 (APIs): a API pode ser marcada se alguma credencial escolhida cobre ela
export function coveredByActive(a) { return activeFor(a).length > 0; }
export function hasActiveCredential() { return activeIds().length > 0; }

const FIELD = {
  tokenUrl: { label: 'Token URL', placeholder: 'https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token' },
  clientId: { label: 'Client ID', placeholder: '00000000-0000-0000-0000-000000000000' },
  scope: { label: 'Scope (opcional)', placeholder: 'https://.../.default' },
  audience: { label: 'Audience (opcional: Auth0 e similares)', placeholder: '' },
  clientAuth: { label: 'Envio do client secret', options: [['body', 'No corpo (client_id e client_secret)'], ['basic', 'Header Authorization Basic']] },
  username: { label: 'Usuário', placeholder: '' },
  apiKeyIn: { label: 'Enviar a API key em', options: [['header', 'Header'], ['query', 'Parâmetro de query']] },
  apiKeyName: { label: 'Nome do header ou parâmetro', placeholder: 'Ocp-Apim-Subscription-Key' },
};

export function initAuth({ config, apiFn, changed, gotoTab }) {
  CFG = config;
  api = apiFn;
  onChange = changed || onChange;
  goto = gotoTab || goto;
}

// Servidor iniciado antes da versao com perfis: as paginas novas chegam, mas a API de credenciais nao existe
const OLD_SERVER = '<div class="obs crit"><b>Servidor desatualizado</b>O servidor em execução foi iniciado antes da versão com perfis de credenciais. Reinicie a aplicação (npm start, ou docker compose up -d --build) e recarregue a página.</div>';
function serverOk() { return !!CFG?.auth; }

// Mesma regra do servidor (lib/auth.js requiredSecrets)
function reqSecrets(p) {
  const sf = CFG.auth.secretFields;
  const t = CFG.auth.types[p.type];
  if (!t) return [];
  const out = t.secrets.map((s) => ({ id: s, ...sf[s] }));
  if (p.mtls) for (const s of ['mtlsCert', 'mtlsKey', 'mtlsPassphrase']) out.push({ id: s, ...sf[s] });
  for (const h of p.extraHeaders || []) if (h.secret && h.name) out.push({ id: `header:${h.name}`, label: `Valor do header ${h.name}`, input: 'password' });
  return out.map((s) => ({ ...s, key: s.key || s.id }));
}

function identity(p) {
  if (p.clientId) return `client ${p.clientId}`;
  if (p.username) return `usuário ${p.username}`;
  if (p.type === 'api_key') return `${p.apiKeyName} (${p.apiKeyIn === 'query' ? 'query' : 'header'})`;
  return '';
}

function apiLabel(a) { return CFG.apis[a]?.label || a; }

export async function loadProfiles() {
  if (!serverOk()) { PROFILES = []; return PROFILES; }
  PROFILES = await api('/api/auth/profiles');
  // migracao: o client ID que era lembrado no navegador vira o primeiro perfil (o secret nunca foi salvo)
  const oldCid = localStorage.getItem('sto.clientId');
  if (!PROFILES.length && oldCid) {
    try {
      await api('/api/auth/profiles', { method: 'POST', body: JSON.stringify({ ...CFG.auth.template, clientId: oldCid, apis: Object.keys(CFG.apis) }) });
      PROFILES = await api('/api/auth/profiles');
    } catch { /* segue sem migrar */ }
  }
  localStorage.removeItem('sto.clientId');
  for (const id of Object.keys(SECRETS)) if (!PROFILES.some((p) => p.id === id)) delete SECRETS[id];
  return PROFILES;
}

// ---------- selecao por API ----------
// O servidor calcula as APIs cobertas (marcadas + todas as das aplicacoes marcadas)
function compatible(a) { return PROFILES.filter((p) => (p.coveredApis || p.apis).includes(a)); }
function appName(id) { return (CFG.apps || []).find((g) => g.id === id)?.name || id; }

function effectiveSel(a) {
  const list = activeFor(a);
  if (SEL[a] && list.some((p) => p.id === SEL[a])) return SEL[a];
  return list[0]?.id || '';
}

function missingSecrets(p) {
  const s = SECRETS[p.id] || {};
  return reqSecrets(p).filter((x) => !x.optional && !String(s[x.key] || '').trim());
}

// Pendencias para iniciar com as APIs informadas
export function authStatus(apis) {
  const problems = [];
  const used = new Map();
  for (const a of apis) {
    if (!compatible(a).length) { problems.push(`${apiLabel(a)}: nenhum perfil de credencial suporta esta API.`); continue; }
    const id = effectiveSel(a);
    if (!id) { problems.push(`${apiLabel(a)}: nenhuma credencial escolhida em "1. Credenciais" cobre esta API.`); continue; }
    used.set(id, PROFILES.find((p) => p.id === id));
  }
  for (const p of used.values()) {
    const miss = missingSecrets(p);
    if (miss.length) problems.push(`Perfil "${p.name}": informe ${miss.map((x) => x.label.toLowerCase()).join(', ')}.`);
  }
  return { ok: !problems.length, problems };
}

export function collectAuth(apis) {
  const selection = {};
  const secrets = {};
  for (const a of apis) {
    const id = effectiveSel(a);
    if (!id) continue;
    selection[a] = id;
    secrets[id] = { ...(SECRETS[id] || {}) };
  }
  return { selection, secrets };
}

// Campo de segredo (sem atributo name: nao entra no FormData do formulario)
function secretInput(s, val, attr) {
  const v = esc(val || '');
  if (s.input === 'pem') {
    return `<label class="secret-pem">${esc(s.label)}
      <textarea ${attr} rows="3" spellcheck="false" placeholder="-----BEGIN ...-----">${v}</textarea>
      <span class="row" style="margin:2px 0 0"><input type="file" accept=".pem,.crt,.cer,.key,.txt" data-file-for="${esc(s.key)}"><small class="hint" style="margin:0">ou carregue o arquivo PEM</small></span></label>`;
  }
  if (s.input === 'textarea') return `<label>${esc(s.label)}<textarea ${attr} rows="2" spellcheck="false">${v}</textarea></label>`;
  return `<label>${esc(s.label)}<input type="password" autocomplete="new-password" ${attr} value="${v}"></label>`;
}

function readFileInto(inp, target, after) {
  const f = inp.files?.[0];
  if (!f) return;
  if (f.size > 200000) { alert('Arquivo grande demais para um PEM.'); return; }
  const rd = new FileReader();
  rd.onload = () => { target.value = String(rd.result || ''); target.dispatchEvent(new Event('input', { bubbles: true })); inp.value = ''; after?.(); };
  rd.readAsText(f);
}

// Painel "1. Credenciais" do Novo teste: lista de perfis para escolher quais usar.
// As APIs cobertas pelas credenciais escolhidas ficam habilitadas na secao 2 (ver coveredByActive).
// testApis: APIs marcadas no teste.
export function renderAuthPick(el, testApis) {
  if (!el) return;
  if (!serverOk()) { el.innerHTML = OLD_SERVER; return; }
  if (!PROFILES.length) {
    el.innerHTML = `<div class="obs crit"><b>Nenhum perfil de credencial cadastrado</b>Cadastre os perfis na aba <a href="#credenciais" data-goto-cred>Credenciais</a>: tipo de autenticação, dados não secretos e as APIs que cada um suporta.</div>`;
    el.querySelector('[data-goto-cred]')?.addEventListener('click', (e) => { e.preventDefault(); goto('credenciais'); });
    return;
  }
  const active = activeIds();
  const covers = (p) => (p.coveredApis || p.apis).filter((a) => CFG.apis[a]);
  const items = PROFILES.map((p) => {
    const on = active.includes(p.id);
    const cov = covers(p);
    const inTest = testApis.filter((a) => effectiveSel(a) === p.id);
    const req = reqSecrets(p);
    return `<div class="creditem ${on ? 'on' : ''}" data-prof="${esc(p.id)}">
      <label class="credhead">
        <input type="checkbox" data-cred="${esc(p.id)}" ${on ? 'checked' : ''}>
        <span class="credtxt"><b>${esc(p.name)}</b>
          <span class="hint" style="margin:0">${esc(p.typeLabel)}${p.mtls ? ' + mTLS' : ''}${identity(p) ? ` | ${esc(identity(p))}` : ''}</span>
          <span class="hint" style="margin:0">Cobre ${cov.length} API(s)${(p.apps || []).length ? `: ${p.apps.map((g) => esc(appName(g))).join(', ')}` : ''}${on && inTest.length ? ` | neste teste: ${inTest.length}` : ''}</span>
        </span>
        <span data-badge>${on ? secretBadge(p) : ''}</span>
      </label>
      ${on ? `<div class="credbody">
        ${req.length ? `<div class="grid2">${req.map((s) => secretInput(s, SECRETS[p.id]?.[s.key], `data-secret="${esc(s.key)}"`)).join('')}</div>` : '<p class="hint" style="margin:0">Este perfil não tem segredo para informar.</p>'}
        <div class="row" style="margin:8px 0 0"><button type="button" class="secondary small" data-auth-test="${esc(p.id)}">Testar credencial</button><span class="inline-msg" data-auth-msg="${esc(p.id)}"></span></div>
      </div>` : ''}
    </div>`;
  }).join('');
  // API marcada coberta por mais de uma credencial escolhida: escolher qual usar
  const conflicts = testApis.filter((a) => activeFor(a).length > 1).map((a) => {
    const sel = effectiveSel(a);
    return `<label class="row" style="margin:4px 0;gap:8px;font-size:13px;color:var(--sr-text)">${swatch(R.apiColor(a))}${esc(apiLabel(a))}
      <select data-auth-api="${esc(a)}" style="width:auto">${activeFor(a).map((p) => `<option value="${esc(p.id)}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`;
  }).join('');
  el.innerHTML = `<div class="credlist">${items}</div>
    ${conflicts ? `<div class="secret-block"><b>APIs cobertas por mais de uma credencial escolhida</b><p class="hint" style="margin:2px 0 4px">Escolha qual usar em cada uma.</p>${conflicts}</div>` : ''}
    <div class="row"><button type="button" class="secondary small" id="btnClearSecrets">Limpar segredos desta página</button>
      <a href="#credenciais" class="linkbtn" data-goto-cred>Gerenciar perfis</a></div>`;
  const changedActive = () => { renderAuthPick(el, testApis); document.dispatchEvent(new Event('stresstest:authsel')); onChange(); };
  el.querySelectorAll('[data-cred]').forEach((c) => c.addEventListener('change', () => {
    const set = new Set(activeIds());
    if (c.checked) set.add(c.dataset.cred); else set.delete(c.dataset.cred);
    ACTIVE = [...set];
    saveActive();
    changedActive();
  }));
  el.querySelectorAll('[data-auth-api]').forEach((s) => s.addEventListener('change', () => {
    SEL[s.dataset.authApi] = s.value;
    saveSel();
    renderAuthPick(el, testApis);
    onChange();
  }));
  el.querySelectorAll('.creditem.on').forEach((b) => {
    const id = b.dataset.prof;
    b.addEventListener('input', (e) => {
      const k = e.target.dataset?.secret;
      if (!k) return;
      (SECRETS[id] ||= {})[k] = e.target.value;
      // atualiza so o selo, sem redesenhar (mantem o foco no campo)
      $('[data-badge]', b).innerHTML = secretBadge(PROFILES.find((x) => x.id === id));
      onChange();
    });
    b.addEventListener('change', (e) => {
      const k = e.target.dataset?.fileFor;
      if (k) readFileInto(e.target, b.querySelector(`[data-secret="${CSS.escape(k)}"]`));
    });
  });
  el.querySelectorAll('[data-auth-test]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.authTest;
    const out = el.querySelector(`[data-auth-msg="${CSS.escape(id)}"]`);
    out.className = 'inline-msg'; out.textContent = 'Testando...';
    try {
      const r = await api('/api/auth/test', { method: 'POST', body: JSON.stringify({ profileId: id, secrets: SECRETS[id] || {} }) });
      out.className = 'inline-msg ok'; out.textContent = testText(r);
    } catch (e) { out.className = 'inline-msg err'; out.textContent = e.message; }
  }));
  $('#btnClearSecrets', el).addEventListener('click', () => {
    for (const k of Object.keys(SECRETS)) delete SECRETS[k];
    renderAuthPick(el, testApis);
    onChange();
  });
  el.querySelectorAll('[data-goto-cred]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); goto('credenciais'); }));
}

function secretBadge(p) {
  if (!reqSecrets(p).length) return badge('good', 'sem segredo');
  return missingSecrets(p).length ? badge('warning', 'falta segredo') : badge('good', 'pronto');
}

function testText(r) {
  const parts = [r.note];
  if (r.appid || r.azp) parts.push(`appid/azp: ${r.appid || r.azp}`);
  if (r.roles?.length) parts.push(`roles: ${r.roles.join(', ')}`);
  if (r.expiresAt) parts.push(`expira ${fDate(r.expiresAt)}`);
  return parts.filter(Boolean).join(' | ');
}

// ---------- aba Credenciais ----------
let editing = null;        // rascunho do perfil em edicao
let draftSecrets = {};     // segredos digitados no editor (memoria da pagina)
let filterApi = '';

function blankProfile() {
  return { ...CFG.auth.template, name: '', description: '', clientId: '', apis: [], apps: [], mtls: false, extraHeaders: [] };
}

export function renderCredTab(el, changedProfiles) {
  if (!serverOk()) { el.innerHTML = OLD_SERVER; return; }
  const list = PROFILES.filter((p) => !filterApi || (p.coveredApis || p.apis).includes(filterApi));
  const table = PROFILES.length ? `<div style="overflow-x:auto"><table class="table"><thead><tr><th>Perfil</th><th>Tipo</th><th>Identificação</th><th>APIs suportadas</th><th></th></tr></thead><tbody>
    ${list.map((p) => `<tr><td><b>${esc(p.name)}</b>${p.description ? `<div class="hint" style="margin:0">${esc(p.description)}</div>` : ''}</td>
      <td>${esc(p.typeLabel)}${p.mtls ? ` ${badge('info', 'mTLS')}` : ''}${(p.extraHeaders || []).length ? `<div class="hint" style="margin:0">+ ${p.extraHeaders.length} header(s)</div>` : ''}</td>
      <td>${esc(identity(p)) || '-'}</td>
      <td>${(p.apps || []).filter((g) => !p.missingApps?.includes(g)).map((g) => `<div><b>${esc(appName(g))}</b> <span class="hint" style="margin:0">(domínio inteiro)</span></div>`).join('')}
        ${p.apis.filter((a) => CFG.apis[a]).map((a) => `<div>${swatch(R.apiColor(a))}${esc(apiLabel(a))}</div>`).join('')}
        ${p.missingApis?.length ? `<div class="err-text">API removida: ${esc(p.missingApis.join(', '))}</div>` : ''}</td>
      <td><div class="actions"><button class="secondary small" data-edit="${esc(p.id)}">Editar</button>
        <button class="secondary small" data-dup="${esc(p.id)}">Duplicar</button>
        <button class="danger small" data-del="${esc(p.id)}">Excluir</button></div></td></tr>`).join('') || '<tr><td colspan="5" class="hint">Nenhum perfil suporta esta API.</td></tr>'}
    </tbody></table></div>` : `<div class="empty">Nenhum perfil cadastrado. <button class="secondary small" id="btnEntra">Criar perfil Entra ID - APIM</button></div>`;
  el.innerHTML = `<div class="panel">
      <div class="row" style="justify-content:space-between;margin:0"><h2 style="margin:0">Perfis de credenciais</h2>
        <div class="row" style="margin:0"><label class="row" style="margin:0;gap:6px">Filtrar por API<select id="credFilter"><option value="">Todas</option>${Object.keys(CFG.apis).map((a) => `<option value="${esc(a)}" ${a === filterApi ? 'selected' : ''}>${esc(apiLabel(a))}</option>`).join('')}</select></label>
        <button class="primary" style="width:auto" id="btnNewProf">Novo perfil</button></div></div>
      <p class="hint">O perfil guarda só como autenticar (tipo, token URL, client ID, usuário, nome do header) e as APIs que ele suporta. Secrets, senhas, API keys, tokens e chaves de certificado <b>nunca são salvos</b>: são pedidos na tela do teste e ficam só na memória desta página até ela ser recarregada ou fechada.</p>
      ${table}</div>
    <div id="credEditor"></div>`;
  $('#credFilter', el).addEventListener('change', (e) => { filterApi = e.target.value; renderCredTab(el, changedProfiles); });
  $('#btnNewProf', el).addEventListener('click', () => { editing = blankProfile(); draftSecrets = {}; renderCredTab(el, changedProfiles); });
  $('#btnEntra', el)?.addEventListener('click', () => {
    const apps = CFG.apps || [];
    const oss = apps.find((g) => g.id === 'apim') || (apps.length === 1 ? apps[0] : null);
    editing = { ...blankProfile(), name: CFG.auth.template.name, apps: oss ? [oss.id] : [], apis: oss ? [] : Object.keys(CFG.apis) };
    draftSecrets = {};
    renderCredTab(el, changedProfiles);
  });
  el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    editing = structuredClone(PROFILES.find((p) => p.id === b.dataset.edit));
    draftSecrets = { ...(SECRETS[editing.id] || {}) };
    renderCredTab(el, changedProfiles);
  }));
  el.querySelectorAll('[data-dup]').forEach((b) => b.addEventListener('click', () => {
    const src = PROFILES.find((p) => p.id === b.dataset.dup);
    editing = { ...structuredClone(src), id: undefined, name: `${src.name} (cópia)` };
    draftSecrets = {};
    renderCredTab(el, changedProfiles);
  }));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const p = PROFILES.find((x) => x.id === b.dataset.del);
    if (!confirm(`Excluir o perfil "${p.name}"? As APIs que o usam ficam sem credencial selecionada.`)) return;
    await api(`/api/auth/profiles/${p.id}`, { method: 'DELETE' });
    delete SECRETS[p.id];
    if (editing?.id === p.id) editing = null;
    await loadProfiles();
    renderCredTab(el, changedProfiles);
    changedProfiles();
  }));
  if (editing) renderEditor($('#credEditor', el), () => renderCredTab(el, changedProfiles), changedProfiles);
}

// Checklist do perfil agrupado por aplicacao; aplicacao inteira marcada desabilita as APIs dela (ja cobertas)
function profileApiChecks(p) {
  const apis = Object.values(CFG.apis);
  const apps = p.apps || [];
  const box = (a, covered) => `<label class="apicheck"><input type="checkbox" data-papi="${esc(a.key)}" ${covered || p.apis.includes(a.key) ? 'checked' : ''} ${covered ? 'disabled' : ''}>
      <span>${swatch(R.apiColor(a.key))}<b style="display:inline">${esc(a.label)}</b><small>${esc(a.method)} ${esc(a.name)}</small></span></label>`;
  const groups = (CFG.apps || []).map((g) => {
    const mine = apis.filter((a) => a.appId === g.id);
    const all = apps.includes(g.id);
    return `<div class="appgroup"><div class="appgroup-h"><label class="check"><input type="checkbox" data-papp="${esc(g.id)}" ${all ? 'checked' : ''}> <b>${esc(g.name)}</b>: domínio inteiro</label>
      <span class="hint" style="margin:0">${mine.length} API(s)${g.baseUrl ? ` | ${esc(g.baseUrl)}` : ''}</span></div>
      ${mine.length ? `<div class="apichecks">${mine.map((a) => box(a, all)).join('')}</div>` : ''}</div>`;
  });
  const solo = apis.filter((a) => !a.appId);
  if (solo.length) groups.push(`<div class="appgroup"><div class="appgroup-h"><b>APIs avulsas</b></div><div class="apichecks">${solo.map((a) => box(a, false)).join('')}</div></div>`);
  return groups.join('');
}

function renderEditor(el, rerender, changedProfiles) {
  const p = editing;
  const types = CFG.auth.types;
  const t = types[p.type];
  const fields = t.fields.map((f) => {
    const d = FIELD[f];
    if (d.options) return `<label>${esc(d.label)}<select data-pf="${f}">${d.options.map(([v, l]) => `<option value="${v}" ${(p[f] || d.options[0][0]) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    return `<label>${esc(d.label)}<input data-pf="${f}" value="${esc(p[f] || '')}" placeholder="${esc(d.placeholder || '')}" spellcheck="false"></label>`;
  }).join('');
  const req = reqSecrets(p);
  el.innerHTML = `<div class="panel">
    <h2>${p.id ? `Editar perfil: ${esc(p.name)}` : 'Novo perfil'}</h2>
    <div class="grid2">
      <label>Nome do perfil<input data-pf="name" value="${esc(p.name || '')}" placeholder="Ex.: Entra ID - APIM produção"></label>
      <label>Descrição (opcional)<input data-pf="description" value="${esc(p.description || '')}" placeholder="Ambiente, dono do client, observações"></label>
    </div>
    <h3 class="subh">Tipo de autenticação</h3>
    <div class="modecards">${Object.entries(types).map(([k, x]) => `<label class="modecard"><input type="radio" name="authType" value="${k}" ${k === p.type ? 'checked' : ''}><span><b>${esc(x.label)}</b><small>${esc(x.desc)}</small></span></label>`).join('')}</div>
    ${fields ? `<div class="grid2">${fields}</div>` : ''}
    ${t.fields.includes('tokenUrl') ? `<div class="row"><label class="row" style="margin:0;gap:6px">Tenant Entra ID<input id="entraTenant" placeholder="contoso.onmicrosoft.com" style="width:240px"></label><button type="button" class="secondary small" id="btnEntraUrl">Montar token URL do Entra ID</button></div>` : ''}
    <label class="check" style="margin-top:10px"><input type="checkbox" data-pf="mtls" ${p.mtls ? 'checked' : ''}> Usar certificado de cliente (mTLS) nas chamadas às APIs</label>
    <h3 class="subh">Headers extras (opcional)</h3>
    <p class="hint">Enviados em toda requisição das APIs deste perfil. Ex.: Ocp-Apim-Subscription-Key junto com o OAuth2. Marque "secreto" para o valor ser pedido na hora, sem salvar.</p>
    <table class="table rules"><thead><tr><th>Header</th><th>Valor</th><th>Secreto</th><th></th></tr></thead><tbody>
      ${(p.extraHeaders || []).map((h, i) => `<tr data-h="${i}"><td><input data-hf="name" value="${esc(h.name)}"></td>
        <td>${h.secret ? '<span class="hint" style="margin:0">pedido na hora</span>' : `<input data-hf="value" value="${esc(h.value || '')}">`}</td>
        <td><input type="checkbox" data-hf="secret" ${h.secret ? 'checked' : ''} style="width:auto"></td>
        <td><button type="button" class="danger small" data-hrm="${i}">Remover</button></td></tr>`).join('') || '<tr><td colspan="4" class="hint">Nenhum header extra.</td></tr>'}
    </tbody></table>
    <div class="row"><button type="button" class="secondary small" id="btnAddHeader">Adicionar header</button></div>
    <h3 class="subh">APIs que este perfil suporta</h3>
    <p class="hint">Marque o domínio inteiro para o perfil valer também para as APIs criadas depois nele, ou escolha APIs individuais.</p>
    ${profileApiChecks(p)}
    ${req.length ? `<h3 class="subh">Testar agora (opcional)</h3>
      <p class="hint">Os segredos abaixo não são salvos com o perfil. Ao salvar, ficam só na memória desta página para usar no teste.</p>
      <div class="grid2">${req.map((s) => secretInput(s, draftSecrets[s.key], `data-dsecret="${esc(s.key)}"`)).join('')}</div>` : ''}
    <div class="row">
      <button type="button" class="primary" style="width:auto" id="btnSaveProf">Salvar perfil</button>
      <button type="button" class="secondary" id="btnTestProf">Testar credencial</button>
      <button type="button" class="secondary" id="btnCancelProf">Cancelar</button>
      <span class="inline-msg" id="profMsg"></span>
    </div></div>`;

  const sync = () => {
    el.querySelectorAll('[data-pf]').forEach((i) => { p[i.dataset.pf] = i.type === 'checkbox' ? i.checked : i.value; });
    p.apps = [...el.querySelectorAll('[data-papp]:checked')].map((i) => i.dataset.papp);
    p.apis = [...el.querySelectorAll('[data-papi]:checked:not(:disabled)')].map((i) => i.dataset.papi);
    p.extraHeaders = [...el.querySelectorAll('tr[data-h]')].map((tr) => {
      const old = p.extraHeaders[Number(tr.dataset.h)] || {};
      const secret = tr.querySelector('[data-hf="secret"]').checked;
      const v = tr.querySelector('[data-hf="value"]');
      return { name: tr.querySelector('[data-hf="name"]').value.trim(), secret, value: secret ? '' : (v ? v.value : old.value || '') };
    });
  };
  const msg = (ok, text) => { const m = $('#profMsg', el); m.className = `inline-msg ${ok ? 'ok' : 'err'}`; m.textContent = text; };

  el.addEventListener('change', (e) => {
    const tg = e.target;
    if (tg.name === 'authType') { sync(); p.type = tg.value; rerender(); return; }
    if (tg.dataset?.pf === 'mtls' || tg.dataset?.hf === 'secret' || tg.dataset?.papp) { sync(); rerender(); return; }
    if (tg.dataset?.fileFor) readFileInto(tg, el.querySelector(`[data-dsecret="${CSS.escape(tg.dataset.fileFor)}"]`));
  });
  el.addEventListener('input', (e) => {
    const k = e.target.dataset?.dsecret;
    if (k) draftSecrets[k] = e.target.value;
  });
  el.addEventListener('click', (e) => {
    const i = e.target.dataset?.hrm;
    if (i == null) return;
    sync(); p.extraHeaders.splice(Number(i), 1); rerender();
  });
  $('#btnAddHeader', el).addEventListener('click', () => { sync(); p.extraHeaders.push({ name: '', value: '', secret: false }); rerender(); });
  $('#btnEntraUrl', el)?.addEventListener('click', () => {
    const tn = $('#entraTenant', el).value.trim();
    if (!tn) { $('#entraTenant', el).focus(); return; }
    el.querySelector('[data-pf="tokenUrl"]').value = `https://login.microsoftonline.com/${encodeURIComponent(tn)}/oauth2/v2.0/token`;
  });
  $('#btnCancelProf', el).addEventListener('click', () => { editing = null; draftSecrets = {}; rerender(); });
  $('#btnTestProf', el).addEventListener('click', async () => {
    sync();
    msg(true, 'Testando...');
    try {
      const r = await api('/api/auth/test', { method: 'POST', body: JSON.stringify({ profile: { ...p, apis: p.apis.length || p.apps?.length ? p.apis : Object.keys(CFG.apis) }, secrets: draftSecrets }) });
      msg(true, testText(r));
    } catch (err) { msg(false, err.message); }
  });
  $('#btnSaveProf', el).addEventListener('click', async () => {
    sync();
    const { id, createdAt, updatedAt, typeLabel, secrets, missingApis, missingApps, coveredApis, ...body } = p;
    try {
      const saved = await api(id ? `/api/auth/profiles/${id}` : '/api/auth/profiles', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
      const keep = Object.fromEntries(Object.entries(draftSecrets).filter(([, v]) => String(v || '').trim()));
      if (Object.keys(keep).length) SECRETS[saved.id] = { ...(SECRETS[saved.id] || {}), ...keep };
      editing = null;
      draftSecrets = {};
      await loadProfiles();
      rerender();
      changedProfiles();
    } catch (err) { msg(false, err.message); }
  });
}

// ---------- usado pelo botao Enviar da aba APIs ----------
export function profilesList() { return PROFILES; }
// Para o "Enviar" da aba APIs: credencial escolhida, ou a unica compativel
export function preferredProfile(apiKey) {
  if (!apiKey) return '';
  const list = compatible(apiKey);
  return effectiveSel(apiKey) || (SEL[apiKey] && list.some((p) => p.id === SEL[apiKey]) ? SEL[apiKey] : list.length === 1 ? list[0].id : '');
}
export function secretsOf(id) { return { ...(SECRETS[id] || {}) }; }

// Campos de segredo de um perfil, ligados a mesma memoria da pagina usada em Novo teste
export function renderSecretFields(el, id) {
  const p = PROFILES.find((x) => x.id === id);
  if (!p) { el.innerHTML = ''; return; }
  const req = reqSecrets(p);
  el.innerHTML = req.length
    ? `<div class="grid2">${req.map((s) => secretInput(s, SECRETS[id]?.[s.key], `data-secret="${esc(s.key)}"`)).join('')}</div>`
    : '<p class="hint" style="margin:4px 0">Este perfil não pede segredo.</p>';
  el.oninput = (e) => {
    const k = e.target.dataset?.secret;
    if (k) { (SECRETS[id] ||= {})[k] = e.target.value; onChange(); }
  };
  el.onchange = (e) => {
    const k = e.target.dataset?.fileFor;
    if (k) readFileInto(e.target, el.querySelector(`[data-secret="${CSS.escape(k)}"]`));
  };
}
