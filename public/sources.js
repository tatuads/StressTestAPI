// Aba Fontes: cadastro das fontes de dados (planilha xlsx ou CSV da pasta fonte/), escolha da aba,
// das colunas que viram {{variaveis}}, dos campos tratados e de filtros, e a ligacao com as APIs.
const R = window.StressReport;
const { esc, badge, fInt, fDate } = R;
const $ = (s, el = document) => el.querySelector(s);

let api = null;
let cfg = () => ({});
let changed = async () => {};

let LIST = [];        // fontes cadastradas (GET /api/sources)
let FILES = [];       // arquivos da pasta de fontes
let DIR = '';
let selId = null;     // fonte aberta ('new' = nova)
let draft = null;
let dirty = false;
let insp = null;      // resultado de /api/sources/inspect para o arquivo/aba do rascunho
let inspErr = null;
let apts = null;      // APIs aptas da fonte aberta
let sample = null;    // registros carregados da fonte aberta

export function initSources({ apiFn, config, changed: ch }) {
  api = apiFn;
  cfg = config;
  changed = ch || changed;
}

// arquivo com a pasta do projeto, ex.: fonte/MassaTestePerfomance.xlsx (caminho absoluto fica como esta)
const fileLabel = (f) => (!f || f.startsWith('/') || /^[A-Za-z]:\\/.test(f) ? f : `${DIR}/${f}`);
const meta = () => cfg().sourceMeta || { fields: {}, filterOps: {}, types: {} };
// nova fonte comeca sem arquivo: o usuario envia um arquivo ou escolhe um da pasta
const blank = () => ({ name: '', description: '', file: '', sheet: '', headerRow: 1, columns: [], fields: {}, filters: [] });

async function loadAll() {
  [LIST, { files: FILES, dir: DIR }] = await Promise.all([api('/api/sources'), api('/api/sources/files')]);
}

async function inspectDraft() {
  insp = null; inspErr = null;
  if (!draft.file) return;
  try {
    insp = await api('/api/sources/inspect', { method: 'POST', body: JSON.stringify({ file: draft.file, sheet: draft.sheet, headerRow: draft.headerRow }) });
  } catch (e) { inspErr = e.message; return; }
  // colunas: mantem a configuracao das que ja existiam; as novas entram marcadas com o nome original
  const prev = new Map(draft.columns.map((c) => [c.name.toLowerCase(), c]));
  draft.columns = insp.columns.map((n) => prev.get(n.toLowerCase()) || { name: n, alias: '', enabled: true });
  // campos tratados: sugestao pelo nome da coluna quando ainda nao escolhido ou a coluna sumiu
  const has = new Set(insp.columns.map((n) => n.toLowerCase()));
  for (const f of Object.keys(meta().fields)) {
    if (!draft.fields[f] || !has.has(String(draft.fields[f]).toLowerCase())) draft.fields[f] = insp.guess?.[f] || '';
  }
}

async function openSource(id) {
  selId = id;
  dirty = false;
  apts = null; sample = null;
  if (id === 'new') draft = blank();
  else {
    const s = LIST.find((x) => x.id === id);
    draft = structuredClone({ name: s.name, description: s.description || '', file: s.file, sheet: s.sheet || '', headerRow: s.headerRow || 1, columns: s.columns || [], fields: s.fields || {}, filters: s.filters || [] });
    try { [apts, sample] = await Promise.all([api(`/api/sources/${id}/apis`), api(`/api/sources/${id}/sample`)]); } catch { /* mostrado vazio */ }
  }
  await inspectDraft();
}

export async function renderSourcesTab(el) {
  try { await loadAll(); } catch (e) { el.innerHTML = `<div class="panel"><div class="obs crit">${esc(e.message)}</div></div>`; return; }
  if (selId && selId !== 'new' && !LIST.some((x) => x.id === selId)) selId = null;
  if (!selId && LIST.length) await openSource((LIST.find((x) => x.isDefault) || LIST[0]).id);
  render(el);
}

function statusBadge(s) {
  if (s.error) return badge('critical', 'erro');
  if (!s.loaded) return badge('info', 'não carregada');
  return badge('good', `${fInt(s.rows)} registros`);
}

function render(el) {
  const listHtml = LIST.map((s) => `<div class="tnode tapp ${s.id === selId ? 'active' : ''}" style="--d:0;cursor:pointer" data-open="${esc(s.id)}">
      <span class="tname" data-open="${esc(s.id)}"><b data-open="${esc(s.id)}">${esc(s.name)}</b>${s.isDefault ? ' <i>(padrão)</i>' : ''}
      <div class="hint" style="margin:0" data-open="${esc(s.id)}">${esc(fileLabel(s.file))}${s.sheet ? `, aba ${esc(s.sheet)}` : ''}</div></span>${statusBadge(s)}</div>`).join('')
    + (selId === 'new' ? `<div class="tnode tapp active" style="--d:0"><span class="tname">${esc(draft.name || 'Nova fonte')} <i>(não salva)</i></span></div>` : '');
  el.innerHTML = `<div class="apis-layout" id="srcRoot">
    <div class="panel apis-list">
      <h2 style="margin:0 0 10px">Fontes de dados</h2>
      <div class="apis-actions"><button type="button" class="secondary accent" id="srcNew"><span aria-hidden="true">+</span> Fonte</button>
        <button type="button" class="secondary" id="srcUploadNewBtn" title="Envia uma planilha Excel (.xlsx) ou CSV e abre uma fonte nova com ela">Enviar arquivo</button>
        <input type="file" id="srcUploadNew" accept=".xlsx,.csv" hidden></div>
      <div class="ttree">${listHtml || '<p class="hint">Nenhuma fonte cadastrada.</p>'}</div>
      <p class="hint" style="margin:10px 0 0">Cada API usa a sua fonte (aba Configurações da API), a do domínio ou a fonte padrão.
        Arquivos ficam na pasta <code>${esc(DIR)}/</code> do projeto.</p>
    </div>
    <div id="srcEditor">${draft ? editorHtml() : '<div class="panel empty">Selecione uma fonte ou crie uma nova.</div>'}</div>
  </div>`;
  bind(el, $('#srcRoot', el));
}

function editorHtml() {
  const d = draft;
  const s = selId !== 'new' ? LIST.find((x) => x.id === selId) : null;
  const m = meta();
  const cols = insp?.columns || d.columns.map((c) => c.name);
  const colOpts = (cur, empty) => `<option value="">${esc(empty)}</option>${cols.map((c) => `<option value="${esc(c)}" ${String(cur || '').toLowerCase() === c.toLowerCase() ? 'selected' : ''}>${esc(c)}</option>`).join('')}`;
  const first = insp?.preview?.[0]?.values || {};
  const fileOpts = `<option value="" ${!d.file ? 'selected' : ''}>${FILES.length ? 'Escolha um arquivo já enviado...' : 'Nenhum arquivo enviado ainda'}</option>` + FILES.map((f) => `<option value="${esc(f.name)}" ${f.name === d.file ? 'selected' : ''}>${esc(f.name)}</option>`).join('')
    + (d.file && !FILES.some((f) => f.name === d.file) ? `<option value="${esc(d.file)}" selected>${esc(d.file)}</option>` : '');
  const sheetOpts = `<option value="" ${!d.sheet ? 'selected' : ''}>Todas as abas (juntas)</option>${(insp?.sheets || []).map((x) => `<option value="${esc(x.name)}" ${x.name === d.sheet ? 'selected' : ''}>${esc(x.name)} (${fInt(x.rows)} linhas)</option>`).join('')}`;
  const enabled = d.columns.filter((c) => c.enabled !== false);

  const colsTable = d.columns.length ? `<table class="table kv-table"><thead><tr><th style="width:32px"></th><th>Coluna</th><th>Nome da variável</th><th>Exemplo (1ª linha)</th></tr></thead><tbody>
    ${d.columns.map((c, i) => `<tr><td><input type="checkbox" data-col="${i}" data-f="enabled" ${c.enabled !== false ? 'checked' : ''} aria-label="Usar a coluna"></td>
      <td>${esc(c.name)}</td>
      <td><input data-col="${i}" data-f="alias" value="${esc(c.alias || '')}" placeholder="${esc(c.name)}" spellcheck="false" ${c.enabled === false ? 'disabled' : ''}></td>
      <td class="hint" style="margin:0">${esc(String(first[c.name] ?? '').slice(0, 60))}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">Escolha o arquivo para ler as colunas.</p>';

  // exemplo de cada campo tratado com a 1a linha da previa (mesma regra do servidor)
  const fieldExample = (f) => {
    const v = (col) => (col ? String(first[cols.find((c) => c.toLowerCase() === String(col).toLowerCase())] ?? '').trim() : '');
    if (f === 'streetNr') {
      if (d.fields.streetNr) return v(d.fields.streetNr);
      const last = v(d.fields.endereco).split(/\s+/).pop() || '';
      return /\d/.test(last) ? last : '';
    }
    if (f === 'postcode') { const x = v(d.fields.postcode).replace(/\D/g, ''); return x ? x.padStart(8, '0') : ''; }
    if (f === 'externalId') return v(d.fields.externalId).replace(/\D/g, '');
    return v(d.fields[f]);
  };
  const fields = Object.entries(m.fields).map(([f, fd]) => {
    const ex = insp?.preview?.length ? fieldExample(f) : null;
    const auto = f === 'streetNr' ? `automático: último termo de ${d.fields.endereco || 'Endereço'} com dígito` : 'não usar';
    return `<label>Variável <code>{{${esc(f)}}}</code> (${esc(fd.label)})<select data-field="${esc(f)}">${colOpts(d.fields[f], auto)}</select>
      <small>${esc(fd.help)}.${ex != null ? ` Exemplo da 1ª linha: <b>${ex ? esc(ex) : 'vazio'}</b>` : ''}</small></label>`;
  }).join('');

  const filters = `<table class="table kv-table"><thead><tr><th>Coluna</th><th style="width:170px">Condição</th><th>Valor</th><th style="width:40px"></th></tr></thead><tbody>
    ${d.filters.map((x, i) => `<tr><td><select data-flt="${i}" data-f="column">${colOpts(x.column, 'escolha')}</select></td>
      <td><select data-flt="${i}" data-f="op">${Object.entries(m.filterOps).map(([k, o]) => `<option value="${k}" ${k === x.op ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></td>
      <td>${m.filterOps[x.op]?.value ? `<input data-flt="${i}" data-f="value" value="${esc(x.value || '')}" spellcheck="false">` : '<span class="hint">-</span>'}</td>
      <td><button type="button" class="linkbtn" data-fltrm="${i}">remover</button></td></tr>`).join('') || '<tr><td colspan="4" class="hint">Sem filtro: todas as linhas da aba entram.</td></tr>'}
    </tbody></table><div class="row" style="margin-top:6px"><button type="button" class="secondary small" id="fltAdd">Adicionar filtro</button></div>`;

  const prevCols = enabled.map((c) => c.name);
  const preview = insp?.preview?.length ? `<div style="overflow-x:auto"><table class="table"><thead><tr>${!d.sheet ? '<th>Aba</th>' : ''}<th>Linha</th>${prevCols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>
    ${insp.preview.slice(0, 10).map((r) => `<tr>${!d.sheet ? `<td>${esc(r.sheet)}</td>` : ''}<td>${r.line}</td>${prevCols.map((c) => `<td>${esc(String(r.values[c] ?? '').slice(0, 50))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="hint">${fInt(insp.total)} linhas no arquivo${d.sheet ? ' nesta aba' : ' (todas as abas)'}, antes dos filtros.</p>` : '';

  const loaded = s ? `<div class="panel"><h2>Situação</h2>
    ${s.error ? `<div class="obs crit"><b>Erro ao carregar</b>${esc(s.error)}</div>` : ''}
    <dl class="kv" style="max-width:640px">
      <dt>Registros carregados</dt><dd>${s.loaded ? fInt(s.rows) : '-'}${s.filteredOut ? ` (${fInt(s.filteredOut)} fora pelos filtros)` : ''}</dd>
      ${(s.sheetsLoaded || []).map((x) => `<dt>Aba ${esc(x.name)}</dt><dd>${fInt(x.rows)} registros</dd>`).join('')}
      <dt>Carregada em</dt><dd>${s.loadedAt ? fDate(s.loadedAt) : '-'}</dd>
      <dt>Variáveis dos campos tratados</dt><dd>${s.loaded ? ['streetNr', 'postcode', 'externalId'].map((f) => `<code>{{${f}}}</code> ${fInt(s.fieldCounts[f] || 0)} preenchidos`).join(' &nbsp; ')
        + ' &nbsp; ' + ['endereco', 'cidade', 'uf'].filter((f) => s.fields?.[f]).map((f) => `<code>{{${f}}}</code>`).join(' ') + ' <code>{{line}}</code>' : '-'}</dd>
      <dt>Variáveis das colunas</dt><dd>${(s.columnsLoaded || []).map((c) => `<code>{{${esc(c)}}}</code>`).join(' ') || '-'}</dd>
    </dl>
    <div class="row"><button type="button" class="secondary" id="srcReload">Recarregar arquivo</button>
      ${s.isDefault ? '' : '<button type="button" class="secondary" id="srcDefault">Tornar padrão</button>'}</div>
  </div>
  ${aptsHtml(s)}
  ${sampleHtml()}` : '';

  return `<div class="panel">
    <div class="row" style="margin:0;justify-content:space-between">
      <input class="api-title" data-d="name" value="${esc(d.name)}" placeholder="Nome da fonte (ex.: Endereços com complemento)">
      <div class="row" style="margin:0"><span id="dirtyMark">${dirty ? badge('warning', 'não salva') : ''}</span>
        ${s ? '<button type="button" class="danger small" id="srcDel">Excluir</button>' : ''}</div>
    </div>
    <div class="grid2" style="margin-top:10px">
      <label>Arquivo
        <span class="row" style="margin:0;gap:6px;flex-wrap:nowrap"><select id="srcFile" style="flex:1;min-width:0">${fileOpts}</select>
          <button type="button" class="secondary small" id="srcUploadBtn" style="white-space:nowrap">Enviar arquivo...</button></span>
        <input type="file" id="srcUpload" accept=".xlsx,.csv" hidden>
        <small>Envie uma planilha .xlsx ou .csv do seu computador, ou escolha uma já enviada.</small></label>
      <label>Aba<select id="srcSheet" ${insp?.type === 'csv' ? 'disabled' : ''}>${sheetOpts}</select><small>Todas as abas: as colunas de todas viram variáveis; a que falta numa aba fica vazia.</small></label>
      <label>Linha do cabeçalho<input type="number" min="1" max="50" id="srcHeader" value="${esc(d.headerRow)}"></label>
      <label>Descrição<input data-d="description" value="${esc(d.description || '')}"></label>
    </div>
    ${inspErr ? `<div class="obs crit"><b>Não foi possível ler o arquivo</b>${esc(inspErr)}</div>` : ''}
    <h3 class="subh">Colunas</h3>
    <p class="hint">Colunas marcadas viram variáveis <code>{{nome}}</code> nas APIs que usam esta fonte. Deixe o nome da variável vazio para usar o nome da coluna.</p>
    ${colsTable}
    <h3 class="subh">Campos tratados</h3>
    <p class="hint">Variáveis calculadas a partir de uma coluna, usadas nas APIs como <code>{{streetNr}}</code>, <code>{{postcode}}</code>, <code>{{externalId}}</code> etc.
      Elas não aparecem na lista de colunas: <code>{{streetNr}}</code>, por padrão, é o número no fim do endereço (endereço SN fica sem número).</p>
    <div class="grid2">${fields}</div>
    <h3 class="subh">Filtros</h3>
    <p class="hint">Só as linhas que atendem a todos os filtros entram na fonte (comparação sem maiúsculas e acentos). Além disso, cada API só sorteia linhas com todas as variáveis que ela usa preenchidas.</p>
    ${filters}
    <div class="row" style="margin-top:12px">
      <button type="button" class="primary" style="width:auto" id="srcSave">Salvar fonte</button>
      <span class="inline-msg" id="srcMsg"></span>
    </div>
    ${preview ? `<h3 class="subh">Prévia do arquivo</h3>${preview}` : ''}
  </div>
  ${loaded}`;
}

function aptsHtml(s) {
  if (!apts) return '';
  const rows = apts.map((a) => {
    const state = !a.usesData ? badge('info', 'não usa dados')
      : a.apt ? badge('good', 'apta') : badge('critical', `faltam ${a.missing.map((x) => `{{${x}}}`).join(', ')}`);
    const action = a.own ? `<button type="button" class="secondary small" data-unbind="${esc(a.id)}">Voltar ao padrão</button>`
      : a.current ? '<span class="hint" style="margin:0">usa (padrão)</span>'
        : `<button type="button" class="secondary small" data-bind="${esc(a.id)}" ${a.apt || !a.usesData ? '' : 'disabled'}>Usar esta fonte</button>`;
    return `<tr><td><b>${esc(a.label)}</b>${a.appName ? `<div class="hint" style="margin:0">${esc(a.appName)}</div>` : ''}</td>
      <td>${a.fields.map((f) => `<code>${esc(f)}</code>`).join(' ') || '-'}</td><td>${state}</td>
      <td>${a.usable != null ? fInt(a.usable) : '-'}</td><td>${esc(a.currentName || '-')}</td><td>${action}</td></tr>`;
  }).join('');
  const apps = (cfg().apps || []).map((g) => `<tr><td><b>${esc(g.name)}</b></td><td>${g.sourceId === s.id ? badge('good', 'usa esta fonte') : esc((cfg().sources || []).find((x) => x.id === g.sourceId)?.name || 'fonte padrão')}</td>
    <td>${g.sourceId === s.id ? `<button type="button" class="secondary small" data-unbindapp="${esc(g.id)}">Voltar ao padrão</button>` : `<button type="button" class="secondary small" data-bindapp="${esc(g.id)}">Usar neste domínio</button>`}</td></tr>`).join('');
  return `<div class="panel"><h2>APIs aptas a usar esta fonte</h2>
    <p class="hint">Apta = todas as variáveis da API (URL, params, headers, body e validação) existem nesta fonte. Registros sorteáveis = linhas com todas elas preenchidas.</p>
    <div style="overflow-x:auto"><table class="table"><thead><tr><th>API</th><th>Usa</th><th>Situação</th><th>Registros sorteáveis</th><th>Fonte atual</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    ${apps ? `<h3 class="subh">Fonte padrão por domínio</h3><p class="hint">APIs do domínio sem fonte própria usam esta.</p>
      <table class="table"><tbody>${apps}</tbody></table>` : ''}
  </div>`;
}

function sampleHtml() {
  if (!sample?.rows?.length) return '';
  const cols = sample.columns || [];
  const key = (c) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  return `<div class="panel"><h2>Registros carregados (20 primeiros)</h2>
    <div style="overflow-x:auto"><table class="table"><thead><tr><th>Aba</th><th>Linha</th><th>{{streetNr}}</th><th>{{postcode}}</th><th>{{externalId}}</th>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>
    ${sample.rows.slice(0, 20).map((r) => `<tr><td>${esc(r.sheet)}</td><td>${r.line}</td><td>${esc(r.streetNr ?? '-')}</td><td>${esc(r.postcode ?? '-')}</td><td>${esc(r.externalId ?? '-')}</td>
      ${cols.map((c) => `<td>${esc(String(r.cols?.[key(c)] ?? '').slice(0, 50))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
}

// Envia o arquivo para a pasta de fontes; pergunta antes de substituir um arquivo com o mesmo nome.
// Devolve { name, size } ou null se o usuario desistiu.
async function uploadFile(f) {
  if (!/\.(xlsx|csv)$/i.test(f.name)) throw new Error('Envie uma planilha Excel (.xlsx) ou um arquivo CSV (.csv). Arquivo .xls (Excel antigo): abra no Excel e salve como .xlsx.');
  const send = (overwrite) => fetch(`/api/sources/upload?name=${encodeURIComponent(f.name)}${overwrite ? '&overwrite=1' : ''}`, { method: 'POST', body: f });
  let res = await send(false);
  let out = await res.json();
  if (res.status === 409 && out.exists) {
    if (!confirm(`Já existe ${out.name} na pasta de fontes. Substituir? As fontes que usam este arquivo serão recarregadas.`)) return null;
    res = await send(true);
    out = await res.json();
  }
  if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
  return out;
}

function bind(el, root) {
  const rerender = () => render(el);
  const msg = (ok, t) => { const m = $('#srcMsg', el); if (m) { m.className = `inline-msg ${ok ? 'ok' : 'err'}`; m.textContent = t; } };
  const touch = () => { if (!dirty) { dirty = true; const d = $('#dirtyMark', root); if (d) d.innerHTML = badge('warning', 'não salva'); } };
  const confirmLeave = () => !dirty || confirm('Há alterações não salvas nesta fonte. Descartar?');
  const reread = async () => { await inspectDraft(); touch(); rerender(); };

  root.addEventListener('click', async (e) => {
    const t = e.target;
    const open = t.closest?.('[data-open]')?.dataset.open;
    if (open) { if (open !== selId && confirmLeave()) { await openSource(open); rerender(); } return; }
    if (t.id === 'srcUploadNewBtn') { if (confirmLeave()) $('#srcUploadNew', root).click(); return; }
    if (t.id === 'srcNew') { if (confirmLeave()) { await openSource('new'); dirty = true; rerender(); } return; }
    if (t.id === 'srcUploadBtn') { e.preventDefault(); $('#srcUpload', root).click(); return; }
    if (t.id === 'fltAdd') { draft.filters.push({ column: draft.columns[0]?.name || '', op: 'filled', value: '' }); touch(); rerender(); return; }
    if (t.dataset.fltrm != null) { draft.filters.splice(Number(t.dataset.fltrm), 1); touch(); rerender(); return; }
    if (t.id === 'srcSave') {
      const body = JSON.stringify(draft);
      try {
        const out = selId === 'new' ? await api('/api/sources', { method: 'POST', body }) : await api(`/api/sources/${selId}`, { method: 'PUT', body });
        dirty = false;
        await changed();
        await loadAll();
        await openSource(out.id);
        rerender();
        msg(!out.error, out.error ? `Salva, mas o carregamento falhou: ${out.error}` : `Fonte salva: ${fInt(out.rows)} registros.`);
      } catch (err) { msg(false, err.message); }
      return;
    }
    if (t.id === 'srcDel') {
      const s = LIST.find((x) => x.id === selId);
      const others = LIST.filter((x) => x.id !== s.id);
      const effect = !s.isDefault ? 'As APIs e domínios que usam esta fonte passam a usar a fonte padrão.'
        : others.length ? `A fonte "${others[0].name}" passa a ser a padrão e as APIs que usavam esta fonte passam a usá-la.`
          : 'Esta é a única fonte: as APIs que usam dados ficam sem fonte até você criar outra (a primeira criada vira a padrão).';
      if (!confirm(`Excluir a fonte "${s.name}"?\n\n${effect}\nO arquivo da planilha continua na pasta.`)) return;
      try { await api(`/api/sources/${selId}`, { method: 'DELETE' }); selId = null; draft = null; dirty = false; await changed(); await renderSourcesTab(el); } catch (err) { alert(err.message); }
      return;
    }
    if (t.id === 'srcReload') {
      try { await api(`/api/sources/${selId}/reload`, { method: 'POST' }); } catch (err) { alert(err.message); }
      await changed(); await loadAll(); const keep = dirty ? draft : null; await openSource(selId); if (keep) { draft = keep; dirty = true; } rerender();
      return;
    }
    if (t.id === 'srcDefault') {
      try { await api(`/api/sources/${selId}/default`, { method: 'POST' }); await changed(); await loadAll(); apts = await api(`/api/sources/${selId}/apis`); rerender(); } catch (err) { alert(err.message); }
      return;
    }
    const bindReq = async (payload) => {
      try { apts = await api(`/api/sources/${selId}/bind`, { method: 'POST', body: JSON.stringify(payload) }); await changed(); await loadAll(); rerender(); } catch (err) { alert(err.message); }
    };
    if (t.dataset.bind) return bindReq({ apiId: t.dataset.bind });
    if (t.dataset.unbind) return bindReq({ apiId: t.dataset.unbind, on: false });
    if (t.dataset.bindapp) return bindReq({ appId: t.dataset.bindapp });
    if (t.dataset.unbindapp) return bindReq({ appId: t.dataset.unbindapp, on: false });
  });

  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.d) { draft[t.dataset.d] = t.value; touch(); }
    if (t.dataset.col != null && t.dataset.f === 'alias') { draft.columns[Number(t.dataset.col)].alias = t.value; touch(); }
    if (t.dataset.flt != null && t.dataset.f === 'value') { draft.filters[Number(t.dataset.flt)].value = t.value; touch(); }
  });

  root.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.id === 'srcFile') { draft.file = t.value; draft.sheet = ''; if (!t.value) { draft.columns = []; draft.fields = {}; } await reread(); return; }
    if (t.id === 'srcSheet') { draft.sheet = t.value; await reread(); return; }
    if (t.id === 'srcHeader') { draft.headerRow = Math.max(1, Number(t.value) || 1); await reread(); return; }
    if (t.dataset.col != null && t.dataset.f === 'enabled') { draft.columns[Number(t.dataset.col)].enabled = t.checked; touch(); rerender(); return; }
    if (t.dataset.field) { draft.fields[t.dataset.field] = t.value; touch(); return; }
    if (t.dataset.flt != null && t.dataset.f !== 'value') { draft.filters[Number(t.dataset.flt)][t.dataset.f] = t.value; touch(); if (t.dataset.f === 'op') rerender(); return; }
    // envio pela lista: sobe o arquivo e abre uma fonte nova ja com ele
    if (t.id === 'srcUploadNew' && t.files?.[0]) {
      const f = t.files[0];
      t.value = '';
      try {
        const out = await uploadFile(f);
        if (!out) return;
        await loadAll();
        await openSource('new');
        draft.file = out.name;
        draft.name = out.name.replace(/\.(xlsx|csv)$/i, '');
        await inspectDraft();
        dirty = true;
        rerender();
        msg(true, `Arquivo ${out.name} enviado (${fInt(Math.round(out.size / 1024))} KB). Confira aba, colunas e campos e clique em Salvar fonte.`);
      } catch (err) { alert(err.message); }
      return;
    }
    if (t.id === 'srcUpload' && t.files?.[0]) {
      const f = t.files[0];
      t.value = '';
      try {
        const out = await uploadFile(f);
        if (!out) return;
        await loadAll();
        draft.file = out.name; draft.sheet = '';
        if (!draft.name.trim()) draft.name = out.name.replace(/\.(xlsx|csv)$/i, '');
        await reread();
        await changed();
        msg(true, `Arquivo ${out.name} enviado (${fInt(Math.round(out.size / 1024))} KB).`);
      } catch (err) { msg(false, err.message); }
    }
  });
}
