// Parser do AFD usado pela edge function ponto-ingest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAFD, parseLinhaAFD } from '../supabase/functions/ponto-ingest/afd.js';

test('671 tipo 3 (REP-C): data, hora, fuso e CPF', () => {
  const m = parseLinhaAFD('00000012332026-12-01T07:58:00-0300012345678901ABCD');
  assert.deepEqual(m, {
    nsr: 123, tipo: 3, layout: '671', data: '2026-12-01', hora: '07:58',
    dataHora: '2026-12-01T07:58:00-03:00', cpf: '12345678901', pis: null,
  });
});

test('671 tipo 7 (REP-P) também é marcação', () => {
  const l = '0000002007' + '2026-12-01T12:01:00-0300' + '098765432100' + '2026-12-01T12:01:05-0300' + '01' + '1' + 'f'.repeat(64);
  const m = parseLinhaAFD(l);
  assert.equal(m.tipo, 7);
  assert.equal(m.hora, '12:01');
  assert.equal(m.cpf, '98765432100');
});

test('1510 tipo 3: DDMMAAAA HHMM PIS', () => {
  const m = parseLinhaAFD('0000000453011220260805012345678901');
  assert.equal(m.layout, '1510');
  assert.equal(m.data, '2026-12-01');
  assert.equal(m.hora, '08:05');
  assert.equal(m.pis, '012345678901');
  assert.equal(m.cpf, null);
});

test('ignora cabeçalho, trailer, outros tipos e lixo', () => {
  assert.equal(parseLinhaAFD('0000000001' + 'x'.repeat(200)), null);
  assert.equal(parseLinhaAFD('999999999000000001000000002'), null);
  assert.equal(parseLinhaAFD('00000005042026-12-01T08:00:00-0300'), null); // tipo 4 (ajuste de relógio)
  assert.equal(parseLinhaAFD(''), null);
  assert.equal(parseLinhaAFD('abc'), null);
});

test('parseAFD: CRLF, NSR repetido e ordenação', () => {
  const txt = [
    '0000000001CABECALHO.................',
    '00000000332026-12-01T17:00:00-0300012345678901AAAA',
    '00000000232026-12-01T08:00:00-0300012345678901AAAA',
    '00000000232026-12-01T08:00:00-0300012345678901AAAA',
    '999999999',
  ].join('\r\n');
  const r = parseAFD(txt);
  assert.deepEqual(r.map((m) => [m.nsr, m.hora]), [[2, '08:00'], [3, '17:00']]);
});
