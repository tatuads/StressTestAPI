// Massa de teste no formato antigo (um arquivo, todas as abas): usado pelo autoteste.
// O servidor usa as fontes de dados (lib/sources.js); este modulo e so um atalho para elas.
import path from 'node:path';
import { loadSource, defaultSource, findRow } from './sources.js';

export { findRow };

export async function loadMassa(file) {
  const dir = path.dirname(file);
  const src = defaultSource(dir, file);
  const data = await loadSource(dir, src);
  return { file, ...data, all: data.rows };
}
