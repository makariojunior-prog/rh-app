import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { destino, gerarPainel } from './gerar-painel-alerta.mjs';
import { agoraLocal, chegadasAtrasadas, horaDePerguntar, montarChegada, chaveTelefone, montarMensagem, montarPergunta, naJanela, numeroParaEnvio } from '../supabase/functions/rh-alerta-ponto/mensagem.js';

test('painel.js da função está igual ao do index.html', () => {
  assert.equal(readFileSync(destino, 'utf8').replace(/\r\n/g, '\n'), gerarPainel());
});

test('número recebe o DDI e recusa incompleto', () => {
  assert.equal(numeroParaEnvio('+55 62 90000-0000'), '5562900000000');
  assert.equal(numeroParaEnvio('(62) 90000-0000'), '5562900000000');
  assert.equal(numeroParaEnvio('90000-0000'), null);
});

test('fixo com zero antes do DDD perde o zero (Contabilidade)', () => {
  assert.equal(numeroParaEnvio('062 3921-0000'), '556239210000');
  assert.equal(numeroParaEnvio('(62) 3921-0000'), '556239210000');
  assert.equal(numeroParaEnvio('556239210000'), '556239210000');
  assert.equal(numeroParaEnvio('0 62 90000-0000'), '5562900000000');
  assert.equal(numeroParaEnvio('3921-0000'), null);
});

test('hora de Goiás e janela do automático', () => {
  assert.deepEqual(agoraLocal(new Date('2026-12-08T12:05:00Z')), { iso: '2026-12-08', hora: '09:05', min: 545 });
  assert.equal(naJanela('09:00:00', 539), false);
  assert.equal(naJanela('09:00:00', 540), true);
  assert.equal(naJanela('09:00:00', 660), false);
});

test('mensagem lista faltantes e atrasados', () => {
  const linhas = [
    { nome: 'ANA TESTE', status: 'ausente', previsto: { e1: '07:00' }, batidas: [] },
    { nome: 'BIA TESTE', status: 'atrasado', atrasoTipo: 'entrada', atrasoMin: 25, batidas: ['07:25'] },
    { nome: 'CAIO TESTE', status: 'presente', batidas: ['07:00'] },
  ];
  const t = montarMensagem({ iso: '2026-12-08', hora: '09:00', empresas: [{ nome: 'Lumar', linhas }] });
  assert.match(t, /terça, 08\/12 às 09:00/);
  assert.match(t, /ANA TESTE — entrada 07:00/);
  assert.match(t, /BIA TESTE — chegou 07:25 \(\+25 min\)/);
  assert.doesNotMatch(t, /CAIO/);
  assert.match(montarMensagem({ iso: '2026-12-08', hora: '09:00', empresas: [{ nome: 'x', linhas: [] }] }), /Nenhuma falta ou atraso/);
});

test('telefone casa com e sem o nono dígito', () => {
  assert.equal(chaveTelefone('(62) 90000-1234'), chaveTelefone('556200001234'));
  assert.equal(chaveTelefone('1234'), null);
});

test('pergunta usa o primeiro nome', () => {
  assert.equal(montarPergunta('Oi, {nome}!', 'MARIA DAS DORES'), 'Oi, Maria!');
});

test('pergunta sai 30 min após a entrada, por até 2 h', () => {
  assert.equal(horaDePerguntar('07:00', 30, 449), false);
  assert.equal(horaDePerguntar('07:00', 30, 450), true);
  assert.equal(horaDePerguntar('07:00', 30, 570), false);
});

test('aviso de chegada só com mais de 1 h de atraso e recente', () => {
  const previsto = { e1: '07:00', e2: '13:00' };
  const linha = batidas => ({ status: 'atrasado', previsto, batidas });
  assert.equal(chegadasAtrasadas(linha(['08:00']), 485).length, 0);
  assert.equal(chegadasAtrasadas(linha(['13:05']), 790)[0].atraso, 365);
  assert.equal(chegadasAtrasadas(linha(['13:05']), 1000).length, 0);
  assert.equal(chegadasAtrasadas(linha(['07:00', '12:00', '14:10']), 855)[0].tipo, 'almoco');
  const t = montarChegada({ nome: 'ANA TESTE', tipo: 'entrada', hora: '09:15', previsto: '07:00', atraso: 135 });
  assert.match(t, /^\*Ponto de hoje\*/);
  assert.match(t, /atraso de 2h15/);
  assert.equal(montarPergunta('{saudacao}, {nome}', 'JOSE', 800), 'Boa tarde, Jose');
});
