// Carrega para o Node o bloco HORARIOS do index.html (horários com vigência, termo e comunicado à Contabilidade).
// Mesmo princípio de pontovivo.mjs: recorta HORARIOS:INICIO / HORARIOS:FIM e avalia, para os testes
// rodarem sobre o código que vai ao ar. O bloco é puro (sem React, Supabase ou DOM); pvJornadaEm vem do PONTOVIVO.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extrairBlocoPontoVivo } from './pontovivo.mjs';

const INICIO = '// ===== HORARIOS:INICIO =====';
const FIM = '// ===== HORARIOS:FIM =====';

const NOMES = [
  'HOR_VIGENCIA_CARGA', 'HOR_AVISO_DISPENSADO', 'HOR_TERMO_PADRAO', 'HOR_ABERTURA', 'horHHMM', 'horFmt', 'horDataBR', 'horParseFaixa', 'horIntervalo',
  'horIntervaloFrase', 'horParseTabela', 'horCasar', 'horDiff', 'horComunicado', 'horResumo', 'horResumoPartes', 'horItens', 'horMensagens', 'horCamposTermo', 'pvMontarPainel', 'pvJornadaEm',
];

export function extrairBlocoHorarios(html) {
  const ini = html.indexOf(INICIO);
  const fim = html.indexOf(FIM);
  if (ini === -1 || fim === -1 || fim < ini) {
    throw new Error('Bloco HORARIOS:INICIO/HORARIOS:FIM não encontrado no index.html');
  }
  return html.slice(ini + INICIO.length, fim);
}

export function carregarHorarios(html) {
  html ??= readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
  return new Function(`${extrairBlocoPontoVivo(html)}\n${extrairBlocoHorarios(html)}\nreturn { ${NOMES.join(', ')} };`)();
}
