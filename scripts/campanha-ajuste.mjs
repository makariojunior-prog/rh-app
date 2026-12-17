// Carrega para o Node o bloco CAMPANHA-AJUSTE do index.html (prévia do ajuste de campanha no ar).
// Mesmo princípio de pontovivo.mjs: os testes rodam sobre o código que vai ao ar.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INICIO = '// ===== CAMPANHA-AJUSTE:INICIO =====';
const FIM = '// ===== CAMPANHA-AJUSTE:FIM =====';

export function carregarAjusteCampanha() {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
  const ini = html.indexOf(INICIO);
  const fim = html.indexOf(FIM);
  if (ini === -1 || fim === -1 || fim < ini) {
    throw new Error('Bloco CAMPANHA-AJUSTE:INICIO/FIM não encontrado no index.html');
  }
  return new Function(`${html.slice(ini, fim)}\nreturn { numAjuste, preverAjuste };`)();
}
