// Validacao da resposta por API: regras aplicadas as respostas 2xx. Uma resposta 2xx que falha
// em alguma regra vira a classe "invalid" (resposta invalida), contada como erro no teste.
// Respostas fora de 2xx seguem as regras de sempre (status HTTP e regras funcionais).
// O valor das regras aceita {{variaveis}} (campos e colunas da massa, variaveis da API), resolvidas
// com o mesmo registro da massa usado na requisicao. O caminho JSON aceita [*] (todos os itens da lista).

export const CHECK_TYPES = {
  contains: { label: 'Corpo contém o texto', needs: 'value' },
  notContains: { label: 'Corpo não contém o texto', needs: 'value' },
  jsonExists: { label: 'Campo JSON existe', needs: 'path' },
  jsonNotEmpty: { label: 'Campo JSON não vazio', needs: 'path' },
  jsonEquals: { label: 'Campo JSON igual a', needs: 'both' },
  jsonArrayHas: { label: 'Lista JSON tem item com', needs: 'both' },
  maxMs: { label: 'Tempo de resposta até (ms)', needs: 'value' },
};

// Corpo lido no maximo ate este tamanho quando ha regra que depende do corpo
export const CHECK_MAX_BODY = 2 * 1024 * 1024;

const str = (v, max) => String(v ?? '').slice(0, max);
const WILD = Symbol('*');
// Comparacao da regra "Lista JSON tem item com": sem acento, sem caixa e com espacos normalizados
const loose = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

// "name=Quadra; value={{Complemento Valor}}" -> [{ path: 'name', keys, value }]
export function parseConds(text) {
  const out = [];
  for (const part of String(text || '').split(';')) {
    if (!part.trim()) continue;
    const eq = part.indexOf('=');
    if (eq <= 0) throw new Error(`Condição inválida "${part.trim()}": use campo=valor, separadas por ponto e vírgula.`);
    const path = part.slice(0, eq).trim();
    out.push({ path, keys: parsePath(path), value: part.slice(eq + 1).trim() });
  }
  if (!out.length) throw new Error('Informe ao menos uma condição campo=valor.');
  return out;
}

// Caminho no estilo $.a.b[0].c (o "$." e opcional); vazio = raiz do JSON
export function parsePath(p) {
  const s = String(p || '').trim().replace(/^\$\.?/, '');
  if (!s) return [];
  const out = [];
  const re = /([^.[\]]+)|\[(\d+|\*)\]|\[["']([^"']+)["']\]/g;
  let m;
  let last = 0;
  while ((m = re.exec(s))) {
    const gap = s.slice(last, m.index).replace(/\./g, '');
    if (gap) throw new Error(`Caminho JSON inválido: ${p}`);
    out.push(m[2] === '*' ? WILD : m[2] != null ? Number(m[2]) : (m[3] ?? m[1]));
    last = re.lastIndex;
  }
  if (s.slice(last).replace(/\./g, '')) throw new Error(`Caminho JSON inválido: ${p}`);
  return out;
}

function getPath(obj, keys) {
  let o = obj;
  for (const k of keys) {
    if (o == null || typeof o !== 'object') return { found: false };
    if (!Object.prototype.hasOwnProperty.call(o, k)) return { found: false };
    o = o[k];
  }
  return { found: true, value: o };
}

// Todos os valores do caminho; [*] percorre cada item da lista (ou cada valor do objeto)
function getAll(obj, keys) {
  let cur = [obj];
  for (const k of keys) {
    const next = [];
    for (const o of cur) {
      if (o == null || typeof o !== 'object') continue;
      if (k === WILD) next.push(...(Array.isArray(o) ? o : Object.values(o)));
      else if (Object.prototype.hasOwnProperty.call(o, k)) next.push(o[k]);
    }
    cur = next;
    if (!cur.length) break;
  }
  return cur;
}
const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
const asText = (v) => (v != null && typeof v === 'object' ? JSON.stringify(v) : String(v));

export function sanitizeChecks(list) {
  return (Array.isArray(list) ? list : []).slice(0, 30).map((c) => {
    const type = Object.prototype.hasOwnProperty.call(CHECK_TYPES, c?.type) ? c.type : null;
    if (!type) throw new Error('Tipo de validação inválido.');
    const out = { type, path: '', value: '', enabled: c?.enabled !== false };
    const needs = CHECK_TYPES[type].needs;
    if (needs === 'path' || needs === 'both') {
      out.path = str(c.path, 300).trim();
      parsePath(out.path);
    }
    if (needs === 'value' || needs === 'both') out.value = str(c.value, 500);
    if (type === 'maxMs') {
      const n = Math.round(Number(out.value));
      if (!(n > 0)) throw new Error('Validação de tempo: informe um valor em ms maior que zero.');
      out.value = String(Math.min(n, 600000));
    }
    if ((type === 'contains' || type === 'notContains') && !out.value) throw new Error(`Validação "${CHECK_TYPES[type].label}": informe o texto.`);
    if (type === 'jsonArrayHas') {
      try { parseConds(out.value); } catch (e) { throw new Error(`Validação "${CHECK_TYPES[type].label}": ${e.message}`); }
    }
    return out;
  });
}

// Texto curto da regra, usado nos relatorios e amostras de erro (value: valor ja resolvido, opcional)
export function describeCheck(c, value = c.value) {
  const raw = String(c.path || '').trim().replace(/^\$\.?/, '');
  const p = `$${raw ? (raw.startsWith('[') ? '' : '.') + raw : ''}`;
  switch (c.type) {
    case 'contains': return `corpo contém "${value}"`;
    case 'notContains': return `corpo não contém "${value}"`;
    case 'jsonExists': return `${p} existe`;
    case 'jsonNotEmpty': return `${p} não vazio`;
    case 'jsonEquals': return `${p} = "${value}"`;
    case 'jsonArrayHas': return `${p} tem item com ${value}`;
    case 'maxMs': return `tempo até ${c.value} ms`;
    default: return c.type;
  }
}

// Prepara as regras de uma API. tpl(texto, row) resolve {{variaveis}} com o registro da massa
// (compileApi(...).tpl); sem tpl o valor e usado como esta. run(text, latMs, truncated, row) devolve
// null (passou) ou { i: indice da regra na lista original, msg }.
export function compileChecks(list, tpl = null) {
  const active = (list || []).map((c, i) => ({ ...c, i })).filter((c) => c.enabled !== false);
  const needsBody = active.some((c) => c.type !== 'maxMs');
  const needsJson = active.some((c) => c.type.startsWith('json'));
  for (const c of active) {
    if (c.type.startsWith('json')) c.keys = parsePath(c.path);
    c.dyn = !!tpl && /\{\{/.test(c.value || '');
    if (c.type === 'jsonArrayHas') {
      c.conds = parseConds(c.value);
      for (const k of c.conds) k.dyn = !!tpl && /\{\{/.test(k.value);
    }
  }
  function run(text, latMs, truncated = false, row = null) {
    let json;
    let jsonErr = null;
    if (needsJson) {
      if (truncated) jsonErr = `resposta maior que ${CHECK_MAX_BODY / 1024 / 1024} MB, JSON não avaliado`;
      else {
        try { json = JSON.parse(text); } catch { jsonErr = 'corpo não é JSON'; }
      }
    }
    for (const c of active) {
      const val = c.dyn ? tpl(c.value, row) : c.value;
      const d = describeCheck(c, val);
      if (c.type === 'maxMs') { if (latMs > Number(c.value)) return { i: c.i, msg: `${d} (levou ${Math.round(latMs)} ms)` }; continue; }
      if (c.type === 'contains') { if (!(text || '').includes(val)) return { i: c.i, msg: d }; continue; }
      if (c.type === 'notContains') { if ((text || '').includes(val)) return { i: c.i, msg: d }; continue; }
      if (jsonErr) return { i: c.i, msg: `${d} (${jsonErr})` };
      const found = getAll(json, c.keys);
      if (c.type === 'jsonExists' && !found.length) return { i: c.i, msg: d };
      if (c.type === 'jsonNotEmpty' && !found.some((v) => !isEmpty(v))) return { i: c.i, msg: d };
      if (c.type === 'jsonEquals' && !found.some((v) => asText(v) === val)) {
        return { i: c.i, msg: `${d} (veio ${found.length ? `"${asText(found[0]).slice(0, 60)}"` : 'ausente'})` };
      }
      if (c.type === 'jsonArrayHas') {
        // itens candidatos: cada valor encontrado; se for lista, cada item dela
        const items = found.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => v && typeof v === 'object');
        const want = c.conds.map((k) => ({ keys: k.keys, v: loose(k.dyn ? tpl(k.value, row) : k.value) }));
        const hit = items.some((it) => want.every((w) => {
          const g = getPath(it, w.keys);
          return g.found && loose(asText(g.value)) === w.v;
        }));
        if (!hit) {
          const seen = items.slice(0, 3).map((it) => JSON.stringify(it)).join(', ').slice(0, 160);
          return { i: c.i, msg: `${d} (${items.length ? `veio ${items.length} item(ns): ${seen}` : 'lista ausente ou vazia'})` };
        }
      }
    }
    return null;
  }
  return { count: active.length, needsBody, run };
}

// Resultado de cada regra para uma resposta (botao Enviar do editor de APIs)
export function evaluateChecks(list, status, text, latMs, truncated = false, tpl = null, row = null) {
  const is2xx = status >= 200 && status < 300;
  return (list || []).map((c) => {
    const desc = describeCheck(c, tpl && /\{\{/.test(c.value || '') ? tpl(c.value, row) : c.value);
    if (c.enabled === false) return { desc, state: 'off' };
    if (!is2xx) return { desc, state: 'skip' };
    const f = compileChecks([c], tpl).run(text, latMs, truncated, row);
    return f ? { desc, state: 'fail', msg: f.msg } : { desc, state: 'pass' };
  });
}
