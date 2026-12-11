// Carrega para o Node o bloco PONTOVIVO do index.html (painel "📡 Hoje" do Banco de Ponto).
// Mesmo princípio de dominio.mjs: recorta PONTOVIVO:INICIO / PONTOVIVO:FIM e avalia, para os testes
// rodarem sobre o código que vai ao ar. O bloco é puro de propósito (sem React, Supabase ou DOM).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INICIO = '// ===== PONTOVIVO:INICIO =====';
const FIM = '// ===== PONTOVIVO:FIM =====';

const NOMES = [
  'PV_TOLERANCIA', 'pvNorm', 'pvCpf', 'pvMin', 'pvEscalaPorColab', 'pvJornadaEm', 'pvFolga', 'pvStatus', 'pvMontarPainel', 'pvLeituraConfiavel',
];

export function extrairBlocoPontoVivo(html) {
  const ini = html.indexOf(INICIO);
  const fim = html.indexOf(FIM);
  if (ini === -1 || fim === -1 || fim < ini) {
    throw new Error('Bloco PONTOVIVO:INICIO/PONTOVIVO:FIM não encontrado no index.html');
  }
  return html.slice(ini + INICIO.length, fim);
}

export function carregarPontoVivo(html) {
  html ??= readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
  return new Function(`${extrairBlocoPontoVivo(html)}\nreturn { ${NOMES.join(', ')} };`)();
}
