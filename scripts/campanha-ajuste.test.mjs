// Ajuste de campanha no ar: valor a gastar daqui pra frente e dias a partir de agora.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carregarAjusteCampanha } from './campanha-ajuste.mjs';

const { numAjuste, preverAjuste } = carregarAjusteCampanha();
const AGORA = Date.parse('2026-12-17T12:00:00Z');
const ESTADO = { orcamento_total: 120, orcamento_restante: 101.68, termina_em: '2026-12-19T11:37:00Z' };

test('reduz para R$ 40,00 em 1 dia sem mexer no que já foi gasto', () => {
  const p = preverAjuste(ESTADO, 40, 1, AGORA);
  assert.equal(p.jaGasto, 18.32);
  assert.equal(p.restDepois, 40);
  assert.equal(p.novoTotal, 58.32);
  assert.equal(p.novoFim.toISOString(), '2026-12-18T12:00:00.000Z');
  assert.equal(p.insuficiente, false);
});

test('campos vazios mantêm o disponível e o término atuais', () => {
  const p = preverAjuste(ESTADO, 0, 0, AGORA);
  assert.equal(p.restDepois, 101.68);
  assert.equal(p.novoTotal, 120);
  assert.equal(p.novoFim.toISOString(), '2026-12-19T11:37:00.000Z');
});

test('avisa quando o valor fica abaixo de R$ 6,00 por dia', () => {
  assert.equal(preverAjuste(ESTADO, 40, 7, AGORA).insuficiente, true);
  assert.equal(preverAjuste(ESTADO, 42, 7, AGORA).insuficiente, false);
});

test('valor digitado com vírgula ou com ponto decimal', () => {
  assert.equal(numAjuste('40,00'), 40);
  assert.equal(numAjuste('40.00'), 40);
  assert.equal(numAjuste('1.200,50'), 1200.5);
  assert.equal(numAjuste('1.200'), 1200);
  assert.equal(numAjuste(''), 0);
});
