// Fontes de dados: de onde as APIs tiram os valores das {{variaveis}} a cada requisicao.
// Uma fonte aponta para um arquivo da pasta fonte/ (planilha xlsx ou CSV), uma aba (ou todas) e a
// linha do cabecalho; escolhe quais colunas viram variaveis (com nome proprio, se quiser), quais
// colunas alimentam os campos tratados (streetNr, postcode, externalId...) e filtros de linhas.
// O cadastro fica em data/sources.json (so metadados); os registros ficam em memoria.
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
export const SOURCE_TYPES = { xlsx: 'Planilha Excel (.xlsx)', csv: 'CSV (.csv)' };
export const FILE_EXT = { '.xlsx': 'xlsx', '.csv': 'csv' };

// Campos tratados: valor derivado de uma coluna escolhida na fonte
export const FIELD_DEFS = {
  endereco: { label: 'Endereço', guess: ['endereco', 'logradouro', 'address'], help: 'texto do endereço; o último termo com dígito vira streetNr quando não há coluna de número' },
  streetNr: { label: 'Número (streetNr)', guess: ['numero endereco', 'numero do endereco', 'numero', 'streetnr', 'nr'], help: 'coluna com o número, usada como está (SN = sem número é um valor válido); vazio = último termo do endereço com dígito' },
  postcode: { label: 'CEP (postcode)', guess: ['cep', 'postcode'], help: 'somente dígitos, com 8 posições (zeros à esquerda)' },
  externalId: { label: 'externalId', guess: ['sistema externo', 'externalid', 'id externo'], help: 'somente os dígitos (ISYS:0005741318 vira 0005741318)' },
  cidade: { label: 'Cidade', guess: ['cidade', 'city', 'municipio'], help: 'texto como está' },
  uf: { label: 'UF', guess: ['uf', 'estado', 'stateorprovince'], help: 'texto como está' },
};
export const FILTER_OPS = {
  filled: { label: 'preenchida', value: false },
  empty: { label: 'vazia', value: false },
  equals: { label: 'igual a', value: true },
  notEquals: { label: 'diferente de', value: true },
  contains: { label: 'contém', value: true },
};
export const MAX_ROWS = 200000;
const ALL = '';   // sheet vazio = todas as abas

// ---------- leitura de arquivo ----------
function decodeText(buf) {
  let txt = buf.toString('utf8');
  // planilhas salvas como CSV no Excel em portugues costumam vir em Windows-1252
  if (txt.includes('\uFFFD')) txt = buf.toString('latin1');
  return txt.replace(/^\uFEFF/, '');
}

// CSV com separador detectado (; , ou tab) e aspas
export function parseCsv(text) {
  const first = text.split(/\r?\n/, 1)[0] || '';
  const count = (ch) => first.split(ch).length - 1;
  const sep = [';', ',', '\t'].sort((a, b) => count(b) - count(a))[0];
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') { q = true; continue; }
    if (ch === sep) { row.push(cell); cell = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
      continue;
    }
    cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// Le o arquivo e devolve as abas: [{ name, rows: [[texto...]] }] (linha 1 = indice 0)
async function readBook(file, type) {
  if (type === 'csv') {
    return [{ name: path.basename(file), rows: parseCsv(decodeText(fs.readFileSync(file))) }];
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  return wb.worksheets.map((ws) => {
    const rows = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const out = [];
      for (let c = 1; c <= row.cellCount; c++) out.push(row.getCell(c).text);
      rows.push(out);
    }
    return { name: ws.name, rows };
  });
}

// Cabecalho da aba (nomes nao vazios, primeira ocorrencia de cada nome)
function headerOf(rows, headerRow) {
  const h = rows[headerRow - 1] || [];
  const out = [];
  const seen = new Set();
  h.forEach((txt, i) => {
    const name = String(txt ?? '').trim();
    const k = norm(name);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push({ name, idx: i });
  });
  return out;
}

export function resolveFile(dir, file) {
  const f = String(file || '');
  if (path.isAbsolute(f)) return f;
  const full = path.resolve(dir, f);
  if (!full.startsWith(path.resolve(dir) + path.sep)) throw new Error('Arquivo fora da pasta de fontes.');
  return full;
}

export function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => FILE_EXT[path.extname(f).toLowerCase()] && !f.startsWith('~$')).map((f) => {
    const st = fs.statSync(path.join(dir, f));
    return { name: f, type: FILE_EXT[path.extname(f).toLowerCase()], size: st.size, modifiedAt: st.mtime.toISOString() };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

// Para a tela: abas do arquivo, colunas da aba escolhida (ou de todas) e as primeiras linhas
export async function inspect(dir, { file, sheet = ALL, headerRow = 1 }) {
  const type = FILE_EXT[path.extname(String(file || '')).toLowerCase()];
  if (!type) throw new Error('Escolha um arquivo .xlsx ou .csv.');
  const full = resolveFile(dir, file);
  if (!fs.existsSync(full)) throw new Error(`Arquivo não encontrado: ${file}`);
  const book = await readBook(full, type);
  const hr = Math.max(1, Math.min(50, Number(headerRow) || 1));
  const used = book.filter((s) => sheet === ALL || s.name === sheet);
  if (!used.length) throw new Error(`Aba "${sheet}" não existe no arquivo.`);
  const columns = [];
  const seen = new Set();
  const preview = [];
  let total = 0;
  for (const s of used) {
    const h = headerOf(s.rows, hr);
    for (const c of h) if (!seen.has(norm(c.name))) { seen.add(norm(c.name)); columns.push(c.name); }
    for (let r = hr; r < s.rows.length; r++) {
      const cells = s.rows[r];
      if (!cells.some((x) => String(x ?? '').trim())) continue;
      total++;
      if (preview.length < 20) preview.push({ sheet: s.name, line: r + 1, values: Object.fromEntries(h.map((c) => [c.name, String(cells[c.idx] ?? '').trim()])) });
    }
  }
  return { type, sheets: book.map((s) => ({ name: s.name, rows: Math.max(0, s.rows.length - hr) })), columns, preview, total };
}

// ---------- cadastro ----------
const str = (v, max = 300) => String(v ?? '').slice(0, max);
const VAR_NAME_RE = /^[^{}]{1,80}$/;

// Sugestao dos campos tratados pelo nome das colunas
export function guessFields(columns) {
  const out = {};
  for (const [f, d] of Object.entries(FIELD_DEFS)) {
    const hit = columns.find((c) => d.guess.includes(norm(c)));
    out[f] = hit || '';
  }
  return out;
}

export function sanitizeSource(b, existing = [], id = null) {
  const name = str(b.name, 80).trim();
  if (!name) throw new Error('Informe o nome da fonte.');
  if (existing.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('Já existe uma fonte com esse nome.');
  const file = str(b.file, 300).trim();
  if (!file) throw new Error('Escolha o arquivo da fonte.');
  const type = FILE_EXT[path.extname(file).toLowerCase()];
  if (!type) throw new Error('Arquivo deve ser .xlsx ou .csv.');
  // arquivo fora da pasta fonte/ so e aceito se ja era o da fonte (migracao do MASSA_FILE)
  const prev = existing.find((x) => x.id === id);
  if (path.isAbsolute(file) && prev?.file !== file) throw new Error('Escolha um arquivo da pasta de fontes.');
  if (!path.isAbsolute(file) && (file.includes('/') || file.includes('\\') || file.startsWith('.'))) throw new Error('Nome de arquivo inválido.');
  const columns = (Array.isArray(b.columns) ? b.columns : []).slice(0, 500).map((c) => ({
    name: str(c?.name, 200).trim(),
    alias: str(c?.alias, 80).trim(),
    enabled: c?.enabled !== false,
  })).filter((c) => c.name);
  const varNames = new Set();
  for (const c of columns.filter((x) => x.enabled)) {
    const v = c.alias || c.name;
    if (!VAR_NAME_RE.test(v)) throw new Error(`Nome de variável inválido para a coluna ${c.name}.`);
    if (v.startsWith('$')) throw new Error(`Nome de variável não pode começar com $ (coluna ${c.name}).`);
    if (varNames.has(norm(v))) throw new Error(`Duas colunas com o mesmo nome de variável: ${v}.`);
    varNames.add(norm(v));
  }
  const colNames = new Set(columns.map((c) => norm(c.name)));
  const fields = {};
  for (const f of Object.keys(FIELD_DEFS)) {
    const v = str(b.fields?.[f], 200).trim();
    if (v && columns.length && !colNames.has(norm(v))) throw new Error(`Campo ${FIELD_DEFS[f].label}: coluna "${v}" não existe na fonte.`);
    fields[f] = v;
  }
  const filters = (Array.isArray(b.filters) ? b.filters : []).slice(0, 20).map((x) => {
    const op = Object.prototype.hasOwnProperty.call(FILTER_OPS, x?.op) ? x.op : null;
    if (!op) throw new Error('Filtro com condição inválida.');
    const column = str(x.column, 200).trim();
    if (!column) throw new Error('Filtro sem coluna.');
    if (columns.length && !colNames.has(norm(column))) throw new Error(`Filtro: coluna "${column}" não existe na fonte.`);
    return { column, op, value: FILTER_OPS[op].value ? str(x.value, 300) : '' };
  });
  return {
    name,
    description: str(b.description, 500),
    type,
    file,
    sheet: str(b.sheet, 120),
    headerRow: Math.max(1, Math.min(50, Math.round(Number(b.headerRow) || 1))),
    columns,
    fields,
    filters,
  };
}

// ---------- carga ----------
const cleanCols = (src) => src.columns.filter((c) => c.enabled !== false);

// Le a fonte e monta os registros usados no sorteio:
// { cols: { nomeDaVariavelNormalizado: valor }, sheet, line, endereco, cidade, uf, streetNr, postcode, externalId }
export async function loadSource(dir, src) {
  const full = resolveFile(dir, src.file);
  if (!fs.existsSync(full)) throw new Error(`Arquivo não encontrado: ${src.file}`);
  const book = await readBook(full, src.type);
  const used = book.filter((s) => !src.sheet || s.name === src.sheet);
  if (!used.length) throw new Error(`Aba "${src.sheet}" não existe no arquivo ${src.file}.`);
  // colunas cadastradas; fonte sem colunas cadastradas usa todas as do arquivo com o nome original
  const declared = src.columns?.length ? cleanCols(src) : null;
  const rows = [];
  const sheets = [];
  const columnsSeen = new Map();
  let filteredOut = 0;
  const filters = (src.filters || []).map((f) => ({ ...f, k: norm(f.column), v: norm(f.value) }));
  const fieldKeys = Object.fromEntries(Object.entries(src.fields || {}).map(([f, c]) => [f, c ? norm(c) : null]));
  for (const s of used) {
    const h = headerOf(s.rows, src.headerRow || 1);
    const byName = new Map(h.map((c) => [norm(c.name), c.idx]));
    const vars = (declared || h.map((c) => ({ name: c.name, alias: '' }))).filter((c) => byName.has(norm(c.name)));
    for (const c of vars) { const v = c.alias || c.name; if (!columnsSeen.has(norm(v))) columnsSeen.set(norm(v), v); }
    let n = 0;
    for (let r = (src.headerRow || 1); r < s.rows.length; r++) {
      const cells = s.rows[r];
      if (!cells.some((x) => String(x ?? '').trim())) continue;
      const raw = (k) => { const i = byName.get(k); return i == null ? '' : String(cells[i] ?? '').trim(); };
      if (filters.length && !filters.every((f) => {
        const v = norm(raw(f.k));
        if (f.op === 'filled') return v !== '';
        if (f.op === 'empty') return v === '';
        if (f.op === 'equals') return v === f.v;
        if (f.op === 'notEquals') return v !== f.v;
        return v.includes(f.v);
      })) { filteredOut++; continue; }
      const cols = {};
      for (const c of vars) cols[norm(c.alias || c.name)] = raw(norm(c.name));
      const fv = (f) => (fieldKeys[f] ? raw(fieldKeys[f]) : '');
      const endereco = fv('endereco');
      const lastToken = endereco.split(/\s+/).pop() || '';
      const nr = fv('streetNr') || (/\d/.test(lastToken) ? lastToken : '');
      const cep = fv('postcode').replace(/\D/g, '');
      rows.push({
        cols, sheet: s.name, line: r + 1,
        endereco, cidade: fv('cidade'), uf: fv('uf'),
        streetNr: nr || null,
        postcode: cep ? cep.padStart(8, '0') : null,
        externalId: fv('externalId').replace(/\D/g, '') || null,
      });
      n++;
      if (rows.length > MAX_ROWS) throw new Error(`Fonte com mais de ${MAX_ROWS} linhas: use um filtro ou uma aba menor.`);
    }
    sheets.push({ name: s.name, rows: n });
  }
  const fieldCounts = Object.fromEntries(['streetNr', 'postcode', 'externalId'].map((f) => [f, rows.filter((r) => r[f]).length]));
  return { rows, columns: [...columnsSeen.values()], sheets, filteredOut, fieldCounts, loadedAt: new Date().toISOString() };
}

// Fonte criada na primeira execucao a partir da massa usada ate aqui (todas as abas juntas)
export function defaultSource(dir, massaFile) {
  const inside = path.resolve(path.dirname(massaFile)) === path.resolve(dir);
  return {
    id: 'default',
    name: 'Massa padrão',
    description: 'Criada a partir da massa usada antes do cadastro de fontes (todas as abas da planilha).',
    type: FILE_EXT[path.extname(massaFile).toLowerCase()] || 'xlsx',
    file: inside ? path.basename(massaFile) : massaFile,
    sheet: '',
    headerRow: 1,
    columns: [],
    fields: { endereco: 'Endereço', streetNr: '', postcode: 'CEP', externalId: 'Sistema externo', cidade: 'Cidade', uf: 'UF' },
    filters: [],
    isDefault: true,
  };
}

// Procura um registro pelo texto digitado na tela: "15" (linha 15 da primeira aba que a tiver) ou "Aba:15"
export function findRow(pool, ref) {
  const s = String(ref ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(?:(.+?)\s*[:!]\s*)?(\d+)$/);
  if (!m) return null;
  const line = Number(m[2]);
  const sheet = m[1] ? norm(m[1]) : null;
  const inSheet = (r) => !sheet || norm(r.sheet) === sheet;
  // aba pelo nome completo ou pelo comeco do nome (ex.: "Amostra(02)" para "Amostra(02) 4892")
  return pool.find((r) => r.line === line && inSheet(r))
    || (sheet ? pool.find((r) => r.line === line && norm(r.sheet).startsWith(sheet)) : null) || null;
}
