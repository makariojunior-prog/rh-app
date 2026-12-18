// Carrega para o Node o bloco TREINAMENTOS do index.html (regras do arquivo enviado).
// Mesmo princípio de pontovivo.mjs: os testes rodam sobre o código que vai ao ar.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INICIO = '// ===== TREINAMENTOS:INICIO =====';
const FIM = '// ===== TREINAMENTOS:FIM =====';

export const HTML = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');

export function carregarTreinamentos() {
  const ini = HTML.indexOf(INICIO);
  const fim = HTML.indexOf(FIM);
  if (ini === -1 || fim === -1 || fim < ini) {
    throw new Error('Bloco TREINAMENTOS:INICIO/FIM não encontrado no index.html');
  }
  return new Function(`${HTML.slice(ini, fim)}\nreturn { erroArquivoTreinamento, linkDasObservacoes, CATEGORIA_TREINAMENTO };`)();
}
