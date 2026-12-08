import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bloco = html.slice(html.indexOf('// ===== CRACHA:INICIO ====='), html.indexOf('// ===== CRACHA:FIM ====='));
const { aplicarCrachas } = new Function(bloco + '\nreturn { aplicarCrachas };')();
const csv = (cracha, nome, data = '2026-12-01') => ({ [nome]: { cracha, nome, dias: { [data]: {} } } });

test('crachá do cadastro vence o nome do CSV', () => {
  const r = aplicarCrachas(csv('0000000000000012', 'MARIA FELIZ'), [{ id: 1, nome: 'MARIA FELIX', cracha_ponto: '12' }]);
  assert.deepEqual(Object.keys(r.empMap), ['MARIA FELIX']);
  assert.equal(r.nomes['MARIA FELIZ'], 'MARIA FELIX');
});

test('aprende o crachá de quem casa pelo nome', () => {
  const r = aplicarCrachas(csv('0000000000000007', 'JOSÉ TESTE'), [{ id: 2, nome: 'Jose Teste', cracha_ponto: null }]);
  assert.deepEqual(r.aprender, [{ id: 2, cracha: '7' }]);
});

test('não atribui CSV anterior à admissão (número reaproveitado)', () => {
  const r = aplicarCrachas(csv('5', 'ANTIGO', '2025-01-10'), [{ id: 3, nome: 'NOVO', cracha_ponto: '5', admissao: '2026-01-01' }]);
  assert.deepEqual(Object.keys(r.empMap), ['ANTIGO']);
});
