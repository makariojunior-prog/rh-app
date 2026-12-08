import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');

function carregarRegras() {
  const INICIO = '// ===== FOLHA_REGRAS:INICIO =====';
  const FIM = '// ===== FOLHA_REGRAS:FIM =====';
  const ini = html.indexOf(INICIO);
  const fim = html.indexOf(FIM);
  assert.ok(ini !== -1 && fim > ini, 'Bloco FOLHA_REGRAS não encontrado no index.html');
  const corpo = html.slice(ini + INICIO.length, fim);
  return new Function(`${corpo}\nreturn { classificarDesligamento, indexarDesligamentos, diasUteisDoMes, calcularCaju100 };`)();
}

const { classificarDesligamento, indexarDesligamentos, diasUteisDoMes, calcularCaju100 } = carregarRegras();

// Folha de novembro/2026: período 26/10 a 25/11
const nov = (reg) => classificarDesligamento(reg, '2026-10-26', '2026-11-30');

test('sem desligamento fica na folha mensal', () => {
  assert.equal(nov(undefined), 'mensal');
  assert.equal(nov({ ativo: true }), 'mensal');
});

test('em processo com aviso até o fim do mês vai para a rescisão, mesmo com saída depois', () => {
  assert.equal(nov({ ativo: true, em_desligamento: true, desligamento_aviso: '2026-11-10', desligamento_previsto: '2026-12-10' }), 'rescisao');
  assert.equal(nov({ ativo: true, em_desligamento: true, desligamento_aviso: '2026-11-28', desligamento_previsto: '2026-12-28' }), 'rescisao');
});

test('aviso posterior ao mês não altera a folha antiga', () => {
  const reg = { ativo: true, em_desligamento: true, desligamento_aviso: '2026-12-03', desligamento_previsto: '2027-01-02' };
  assert.equal(nov(reg), 'mensal');
});

test('encerramento no período ou até o fim do mês vai para a rescisão', () => {
  assert.equal(nov({ ativo: false, data_encerramento: '2026-10-26' }), 'rescisao');
  assert.equal(nov({ ativo: false, data_encerramento: '2026-11-30' }), 'rescisao');
});

test('quem saiu antes do período não entra; quem saiu meses depois continua na folha antiga', () => {
  assert.equal(nov({ ativo: false, data_encerramento: '2026-10-25' }), 'desligado_antes');
  assert.equal(classificarDesligamento({ ativo: false, data_encerramento: '2026-11-15' }, '2026-02-26', '2026-03-31'), 'mensal');
});

test('em processo com data prevista vencida e não concluída segue na rescisão', () => {
  assert.equal(nov({ ativo: true, em_desligamento: true, desligamento_aviso: '2026-09-01', desligamento_previsto: '2026-10-01' }), 'rescisao');
});

test('recontratação: vale o cadastro ativo', () => {
  const norm = n => n.toUpperCase();
  const antigo = { nome: 'Ana', ativo: false, data_encerramento: '2026-11-05' };
  const novo = { nome: 'ana', ativo: true };
  assert.equal(indexarDesligamentos([antigo, novo], norm).ANA, novo);
  assert.equal(indexarDesligamentos([novo, antigo], norm).ANA, novo);
});

// Feriados usados pelo app
const feriadosDez = ['2026-12-25'];

test('dezembro/2026: 22 dias Seg-Sex e 26 Seg-Sáb pelo calendário', () => {
  assert.equal(diasUteisDoMes(2026, 12, 'SEG-SEX', feriadosDez).length, 22);
  assert.equal(diasUteisDoMes(2026, 12, 'SEG-SAB', feriadosDez).length, 26);
});

const diasSex = diasUteisDoMes(2026, 12, 'SEG-SEX', feriadosDez);
const diasSab = diasUteisDoMes(2026, 12, 'SEG-SAB', feriadosDez);
const base = { diasMes: diasSex, diasInformados: null, fimExperiencia: '', diasFerias: [], descontos: 0, valorDia: 5 };

test('Seg-Sex em dezembro: 22 dias x R$5 = R$110 (com R$200 de assiduidade = R$310)', () => {
  assert.equal(calcularCaju100(base).valor, 110);
});

test('falta no período abate do mês seguinte', () => {
  assert.equal(calcularCaju100({ ...base, descontos: 1 }).valor, 105);
});

test('quantidade informada na tela substitui a do calendário', () => {
  assert.equal(calcularCaju100({ ...base, diasMes: diasSab, diasInformados: 25 }).dias, 25);
});

test('férias e experiência no mês seguinte não pagam, sem contar o mesmo dia duas vezes', () => {
  // experiência até 04/12 (4 dias úteis: 1 a 4); férias 04 e 07/12 (07 é o único dia novo)
  const r = calcularCaju100({ ...base, fimExperiencia: '2026-12-04', diasFerias: ['2026-12-04', '2026-12-07', '2026-12-05'] });
  assert.equal(r.naoPagos, 5);
  assert.equal(r.dias, 17);
});

test('mês inteiro de férias zera mesmo com quantidade ajustada maior', () => {
  assert.equal(calcularCaju100({ ...base, diasInformados: 25, diasFerias: diasSex }).valor, 0);
});

test('nunca fica negativo', () => {
  assert.equal(calcularCaju100({ ...base, descontos: 40 }).valor, 0);
});
