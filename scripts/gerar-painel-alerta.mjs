// Gera supabase/functions/rh-alerta-ponto/painel.js a partir do index.html, para o alerta por WhatsApp
// usar a mesma regra do app. Rode depois de mexer no bloco PONTOVIVO ou em calcularFeriadosBR;
// o teste alerta-ponto.test.mjs falha se o arquivo ficar desatualizado.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extrairBlocoPontoVivo } from './pontovivo.mjs';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
export const destino = join(raiz, 'supabase', 'functions', 'rh-alerta-ponto', 'painel.js');

export function gerarPainel() {
  const html = readFileSync(join(raiz, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
  const feriados = /\n( +)function calcularFeriadosBR\([\s\S]*?\n\1\}\n/.exec(html);
  if (!feriados) throw new Error('calcularFeriadosBR não encontrada no index.html');
  return '// GERADO por scripts/gerar-painel-alerta.mjs a partir do index.html. Não edite à mão.\n'
    + extrairBlocoPontoVivo(html) + feriados[0]
    + '\nexport { pvNorm, pvCpf, pvEscalaPorColab, pvJornadaEm, pvMontarPainel, pvLeituraConfiavel, calcularFeriadosBR };\n';
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) writeFileSync(destino, gerarPainel());
