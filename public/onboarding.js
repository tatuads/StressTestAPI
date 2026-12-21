// Guia de primeiros passos (topo do Novo teste). Confere o cadastro na ordem de uso e aponta o proximo passo.
// Some sozinho quando tudo estiver pronto. Guarda no navegador so o que nao e secreto: quais APIs ja passaram
// no Enviar (id da API e data) e se o guia foi ocultado.

const R = window.StressReport;
const { esc, badge } = R;
const $ = (s, el = document) => el.querySelector(s);

const TRIED_KEY = 'sto.tried';
const HIDE_KEY = 'sto.onboardHide';
let openDone = false; // lista concluida aberta pelo link (so nesta pagina)

export function triedApis() {
  try { return JSON.parse(localStorage.getItem(TRIED_KEY) || '{}') || {}; } catch { return {}; }
}
// Chamado pelo botao Enviar: so conta resposta 2xx sem regra de validacao reprovada
export function markTried(apiId, out) {
  if (!apiId || apiId === 'new' || !out || out.error || !out.response) return;
  if (out.response.status < 200 || out.response.status >= 300) return;
  if ((out.checks || []).some((c) => c.state === 'fail')) return;
  const t = triedApis();
  t[apiId] = new Date().toISOString();
  localStorage.setItem(TRIED_KEY, JSON.stringify(t));
}

const names = (cfg, ids, max = 4) => {
  const l = ids.map((a) => cfg.apis[a]?.label || cfg.apis[a]?.name || a);
  return l.length > max ? `${l.slice(0, max).join(', ')} e mais ${l.length - max}` : l.join(', ');
};

// ctx: { config, profiles, apiFn, gotoTab, focusMode }
export async function renderOnboarding(el, ctx) {
  if (!el) return;
  const cfg = ctx.config;
  if (!cfg) return;
  const apiIds = Object.keys(cfg.apis || {});
  const sources = cfg.sources || [];
  const apps = cfg.apps || [];
  const profiles = ctx.profiles || [];

  // dados de cada API na fonte que ela usa (a rota de cada fonte marca com current as APIs que a usam)
  const dataIssues = [];
  const loaded = sources.filter((s) => !s.error && s.rows);
  try {
    const lists = await Promise.all(loaded.map((s) => ctx.apiFn(`/api/sources/${encodeURIComponent(s.id)}/apis`).then((l) => [s, l])));
    const seen = new Set();
    for (const [s, list] of lists) {
      for (const a of list) {
        if (!a.current || seen.has(a.id)) continue;
        seen.add(a.id);
        if (!a.usesData && !a.missing.length) continue;
        if (a.missing.length) dataIssues.push(`${a.label}: falta ${a.missing.map((v) => `{{${v}}}`).join(', ')} na fonte ${s.name}`);
        else if (a.usable === 0) dataIssues.push(`${a.label}: nenhuma linha da fonte ${s.name} tem todas as variáveis preenchidas`);
      }
    }
  } catch { /* sem detalhe de dados: o passo fica so pela contagem */ }

  let tests = [];
  try { tests = await ctx.apiFn('/api/tests'); } catch { /* sem historico */ }
  const real = tests.filter((t) => t.status === 'completed' && !t.rehearsal);
  const inTests = new Set(real.flatMap((t) => Object.keys(t.perApi || {})));
  const smoke = real.find((t) => t.mode === 'smoke');

  const covered = new Set(profiles.flatMap((p) => p.coveredApis || p.apis || []));
  const noCred = apiIds.filter((a) => !covered.has(a));
  const tried = triedApis();
  const notTried = apiIds.filter((a) => !tried[a] && !inTests.has(a));
  const okSources = sources.filter((s) => !s.error && s.rows);
  const badSources = sources.filter((s) => s.error);
  const noGateway = apps.filter((g) => !g.gateway);

  const steps = [
    {
      title: 'Fonte de dados',
      done: okSources.length > 0,
      detail: okSources.length
        ? `${okSources.length} fonte(s) carregada(s). Padrão: ${esc(sources.find((s) => s.isDefault)?.name || okSources[0].name)}.`
          + (badSources.length ? ` Com erro: ${esc(badSources.map((s) => s.name).join(', '))}.` : '')
        : 'Envie a planilha (.xlsx ou .csv), confira aba, colunas e campos e clique em Salvar fonte.',
      tab: 'massa', action: 'Abrir Fontes',
    },
    {
      title: 'Domínio e API Gateway',
      done: apps.length > 0,
      detail: apps.length
        ? `${apps.length} domínio(s).` + (noGateway.length ? ` Sem API Gateway informado: ${esc(noGateway.map((g) => g.name).join(', '))} (opcional, vai para o relatório).` : '')
        : 'Crie o domínio (+ Domínio) com a URL base e, se quiser, o API Gateway e a fonte padrão.',
      tab: 'apis', action: 'Abrir APIs',
    },
    {
      title: 'APIs cadastradas e com dados',
      done: apiIds.length > 0 && !dataIssues.length,
      detail: !apiIds.length
        ? 'Cadastre as APIs dentro do domínio: método, URL, params com {{variáveis}} e validação.'
        : dataIssues.length
          ? `Corrija: ${esc(dataIssues.slice(0, 3).join('; '))}${dataIssues.length > 3 ? ` e mais ${dataIssues.length - 3}` : ''}.`
          : `${apiIds.length} API(s), todas com os dados de que precisam.`,
      tab: dataIssues.length && apiIds.length ? 'massa' : 'apis', action: dataIssues.length && apiIds.length ? 'Abrir Fontes' : 'Abrir APIs',
    },
    {
      title: 'Credenciais',
      done: apiIds.length > 0 && !noCred.length,
      detail: !profiles.length
        ? 'Crie um perfil (sem segredo) e marque o domínio inteiro em "APIs que este perfil suporta".'
        : noCred.length
          ? `Sem credencial: ${esc(names(cfg, noCred))}. Marque o domínio delas num perfil.`
          : `Todas as APIs têm credencial (${profiles.length} perfil(is)).`,
      tab: 'credenciais', action: 'Abrir Credenciais',
    },
    {
      title: 'Conferir cada API com Enviar',
      done: apiIds.length > 0 && !notTried.length,
      detail: !apiIds.length
        ? 'Depois de cadastrar as APIs, abra cada uma na aba APIs e use Enviar (resposta 2xx e validação aprovada).'
        : notTried.length
        ? `Ainda não conferidas: ${esc(names(cfg, notTried))}. Na aba APIs, abra a API e use Enviar (resposta 2xx e validação aprovada).`
        : 'Todas as APIs já responderam 2xx no Enviar ou num teste.',
      tab: 'apis', action: 'Abrir APIs',
    },
    {
      title: 'Smoke real',
      done: !!smoke,
      detail: smoke
        ? `Último Smoke: ${esc(smoke.name || smoke.id)}.`
        : 'Antes da carga, rode um Smoke (1 TPS por 30s) fora do modo de ensaio: valida token, massa e rede.',
      action: 'Escolher Smoke', smoke: true,
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const next = steps.findIndex((s) => !s.done);

  const allDone = next < 0;
  el.hidden = false;
  const hidden = !allDone && localStorage.getItem(HIDE_KEY) === '1';
  if (allDone && !openDone) {
    el.className = 'onboard-link';
    el.innerHTML = '<button type="button" class="linkbtn" data-ob-open>Primeiros passos</button>';
  } else if (hidden) {
    el.className = 'panel onboard compact';
    el.innerHTML = `<span>Primeiros passos: ${doneCount} de ${steps.length} concluídos. Próximo: <b>${esc(steps[next].title)}</b>.</span>
      <button type="button" class="secondary small" data-ob-show>Mostrar guia</button>`;
  } else {
    el.className = 'panel onboard';
    el.innerHTML = `<div class="ob-head"><h2>Primeiros passos <small>${doneCount} de ${steps.length}</small></h2>
        ${allDone ? '<button type="button" class="secondary small" data-ob-close>Fechar</button>' : '<button type="button" class="secondary small" data-ob-hide>Ocultar guia</button>'}</div>
      <p class="hint">${allDone ? 'Todos os passos estão concluídos. Se algum deixar de estar (ex.: API nova), o guia volta sozinho.' : 'Siga na ordem. Cada item é conferido sozinho; o guia some quando tudo estiver pronto.'}</p>
      <ol class="ob-steps">${steps.map((s, i) => `<li class="${s.done ? 'done' : i === next ? 'next' : ''}">
        <span class="ob-n">${i + 1}</span>
        <div class="ob-body"><div class="ob-title"><b>${esc(s.title)}</b> ${s.done ? badge('good', 'Feito') : i === next ? badge('warning', 'Próximo') : badge('info', 'Pendente')}</div>
          <div class="ob-detail">${s.detail}</div></div>
        ${s.done ? '' : `<button type="button" class="secondary small" data-ob-step="${i}">${esc(s.action)}</button>`}
      </li>`).join('')}</ol>`;
  }
  el.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-ob-hide')) { localStorage.setItem(HIDE_KEY, '1'); renderOnboarding(el, ctx); return; }
    if (b.hasAttribute('data-ob-open')) { openDone = true; renderOnboarding(el, ctx); return; }
    if (b.hasAttribute('data-ob-close')) { openDone = false; renderOnboarding(el, ctx); return; }
    if (b.hasAttribute('data-ob-show')) { localStorage.removeItem(HIDE_KEY); renderOnboarding(el, ctx); return; }
    const s = steps[Number(b.dataset.obStep)];
    if (!s) return;
    if (s.smoke) ctx.focusMode('smoke');
    else ctx.gotoTab(s.tab);
  };
}
