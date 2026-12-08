// Carrega para o Node o bloco CARTAZ do index.html (QR Code + cartaz A4 da Ouvidoria).
// Mesmo princípio de dominio.mjs: recorta CARTAZ:INICIO / CARTAZ:FIM e avalia, para os testes
// rodarem sobre o código que vai ao ar. O bloco é puro de propósito (sem React, Supabase ou DOM).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INICIO = '// ===== CARTAZ:INICIO =====';
const FIM = '// ===== CARTAZ:FIM =====';

const NOMES = [
  'OUV_URL_PADRAO', 'ouvidoriaQrMatriz', 'desenharQr', 'desenharQrAvulso', 'ouvidoriaQrPdf',
  'ouvidoriaUrlCurta', 'desenharCartazOuvidoria',
];

export function extrairBlocoCartaz(html) {
  const ini = html.indexOf(INICIO);
  const fim = html.indexOf(FIM);
  if (ini === -1 || fim === -1 || fim < ini) {
    throw new Error('Bloco CARTAZ:INICIO/CARTAZ:FIM não encontrado no index.html');
  }
  return html.slice(ini + INICIO.length, fim);
}

export function carregarCartaz(html) {
  html ??= readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
  return new Function(`${extrairBlocoCartaz(html)}\nreturn { ${NOMES.join(', ')} };`)();
}
