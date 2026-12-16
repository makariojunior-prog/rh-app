import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carregarHorarios } from './horarios.mjs';

const H = carregarHorarios();

test('hora e data em formato de mensagem', () => {
  assert.equal(H.horHHMM('7:30'), '07:30');
  assert.equal(H.horHHMM('07h30'), '07:30');
  assert.equal(H.horHHMM('16:24:00'), '16:24');
  assert.equal(H.horHHMM('25:00'), '');
  assert.equal(H.horFmt('12:30'), '12h30');
  assert.equal(H.horDataBR('2026-12-16'), '16/12/2026');
});

test('faixa de horário aceita às / AS / a / -', () => {
  assert.deepEqual(H.horParseFaixa('07:00 às 16:24'), { ini: '07:00', fim: '16:24' });
  assert.deepEqual(H.horParseFaixa('07:30 AS 17:30 '), { ini: '07:30', fim: '17:30' });
  assert.deepEqual(H.horParseFaixa('7:30 - 16:00'), { ini: '07:30', fim: '16:00' });
  assert.equal(H.horParseFaixa('15 minutos'), null);
});

test('intervalo: começo igual ao fim ganha 1 hora; texto livre fica', () => {
  assert.deepEqual(H.horIntervalo('11:30 às 11:30'), { texto: '11:30 às 12:30', corrigido: true, livre: false });
  assert.deepEqual(H.horIntervalo('12:00 às 13:00'), { texto: '12:00 às 13:00', corrigido: false, livre: false });
  assert.deepEqual(H.horIntervalo('15 minutos'), { texto: '15 minutos', corrigido: false, livre: true });
  assert.equal(H.horIntervalo('').texto, '');
});

test('tabela colada do Excel (TSV com cabeçalho)', () => {
  const tsv = [
    'DEPART.\tHORÁRIO SEG A SEXTA\tNOVO HORÁRIO\tALMOÇO 1HS\tColaborador\tADMISSÃO',
    'COZINHA\t07:30 AS 17:30 \t07:00 às 16:24\t12:00 às 13:00\tFulana de Tal\t01/02/2024',
    'EXPEDICAO\t\t08:00 às 17:00\t11:30 às 11:30\tBeltrano da Silva\t',
    'ADM\t07:30 às 17:30\t07:30 às 16:00\t15 minutos\tCiclana\t',
    'ADM\t\tilegível\t12:00 às 13:00\tSem Horario\t',
  ].join('\r\n');
  const r = H.horParseTabela(tsv);
  assert.equal(r.linhas.length, 4);
  assert.deepEqual(
    [r.linhas[0].nome, r.linhas[0].antesEntrada, r.linhas[0].antesSaida, r.linhas[0].entrada, r.linhas[0].saida, r.linhas[0].intervalo],
    ['Fulana de Tal', '07:30', '17:30', '07:00', '16:24', '12:00 às 13:00']);
  assert.equal(r.linhas[1].intervalo, '11:30 às 12:30');
  assert.match(r.linhas[1].avisos[0], /corrigido/);
  assert.equal(r.linhas[1].antesEntrada, '');
  assert.equal(r.linhas[2].intervalo, '15 minutos');
  assert.equal(r.linhas[3].valido, false);
});

test('tabela sem cabeçalho segue a ordem da planilha de origem', () => {
  const r = H.horParseTabela('COZ\t\t07:00 às 16:24\t12:00 às 13:00\tFulana');
  assert.equal(r.linhas[0].nome, 'Fulana');
  assert.equal(r.linhas[0].entrada, '07:00');
});

test('nome casa sem acento nem caixa; ambíguo e ausente são avisados', () => {
  const colabs = [{ nome: 'João da Silva' }, { nome: 'Maria X' }, { nome: 'MARIA  x' }];
  assert.equal(H.horCasar('JOAO DA SILVA', colabs).achado.nome, 'João da Silva');
  assert.equal(H.horCasar('maria x', colabs).motivo, 'duplicado');
  assert.equal(H.horCasar('Ninguém', colabs).motivo, 'nao_encontrado');
});

test('comunicado de uma pessoa segue o texto aprovado', () => {
  const t = H.horComunicado({
    nome: 'FULANA', vigencia: '2026-12-16',
    antes: { entrada: '07:30', saida: '17:30', intervalo: '12:00 às 13:00', jornada: 'SEG-SEX' },
    depois: { entrada: '07:30', saida: '17:30', intervalo: '12:30 às 13:30', jornada: 'SEG-SEX' },
  });
  assert.equal(t, 'COMUNICADO DE ALTERAÇÃO DE HORÁRIO: O colaborador FULANA teve seu horário de intervalo para almoço alterado, passando a ser das 12h30 às 13h30, a partir de 16/12/2026.');
});

test('comunicado de uma pessoa com várias mudanças e sem mudança', () => {
  const t = H.horComunicado({
    nome: 'FULANA', vigencia: '2026-12-16',
    antes: { entrada: '07:30', saida: '17:30', intervalo: '12:00 às 13:00', jornada: 'SEG-SAB' },
    depois: { entrada: '07:00', saida: '16:24', intervalo: '12:00 às 13:00', jornada: 'SEG-SEX' },
  });
  assert.equal(t, 'COMUNICADO DE ALTERAÇÃO DE HORÁRIO: O colaborador FULANA teve o horário alterado, a partir de 16/12/2026: horário de trabalho das 07h00 às 16h24; dias de trabalho de segunda a sexta-feira.');
  const igual = { entrada: '07:30', saida: '17:30', intervalo: '12:00 às 13:00', jornada: 'SEG-SEX' };
  assert.equal(H.horComunicado({ nome: 'X', vigencia: '2026-12-16', antes: igual, depois: { ...igual } }), '');
});

test('resumo: uma mensagem só, ordenada, sem quem não mudou', () => {
  const igual = { entrada: '07:30', saida: '17:30', intervalo: '12:00 às 13:00', jornada: 'SEG-SEX' };
  const r = H.horResumo([
    { nome: 'ZELIA', antes: {}, depois: { entrada: '07:00', saida: '16:24', intervalo: '12:00 às 13:00', jornada: 'SEG-SEX' } },
    { nome: 'ANA', antes: { entrada: '07:30', saida: '17:30' }, depois: { entrada: '07:30', saida: '16:00', intervalo: '15 minutos', jornada: 'SEG-SEX' } },
    { nome: 'SEM MUDANCA', antes: igual, depois: { ...igual } },
  ], '2026-12-16');
  assert.equal(r.length, 1);
  assert.match(r[0], /^COMUNICADO DE ALTERAÇÃO DE HORÁRIO: a partir de 16\/12\/2026 .* \(2 colaboradores\)\./);
  assert.ok(r[0].indexOf('• ANA') < r[0].indexOf('• ZELIA'));
  assert.match(r[0], /• ANA: horário das 07h30 às 16h00 \(antes das 07h30 às 17h30\), intervalo de 15 minutos, segunda a sexta-feira/);
  assert.ok(!r[0].includes('SEM MUDANCA'));
});

test('resumo grande é dividido para caber no WhatsApp', () => {
  const itens = Array.from({ length: 120 }, (_, i) => ({ nome: 'COLABORADOR NUMERO ' + String(i).padStart(3, '0'), antes: {}, depois: { entrada: '07:00', saida: '16:24', intervalo: '12:00 às 13:00', jornada: 'SEG-SEX' } }));
  const r = H.horResumo(itens, '2026-12-16');
  assert.ok(r.length > 1);
  r.forEach(t => assert.ok(t.length <= 4000, 'parte com ' + t.length));
  assert.equal(r.join('\n').split('• ').length - 1, 120);
});

test('jornada em vigor na data protege o passado', () => {
  const c = { jornada: 'SEG-SEX', horarios: [
    { vigencia_inicio: '2000-01-01', jornada: 'SEG-SAB' },
    { vigencia_inicio: '2026-12-16', jornada: 'SEG-SEX' },
  ] };
  assert.equal(H.pvJornadaEm(c, '2026-12-12'), 'SEG-SAB'); // sábado antes da mudança: ainda trabalha
  assert.equal(H.pvJornadaEm(c, '2026-12-15'), 'SEG-SAB');
  assert.equal(H.pvJornadaEm(c, '2026-12-16'), 'SEG-SEX');
  assert.equal(H.pvJornadaEm(c, '2027-01-02'), 'SEG-SEX');
  assert.equal(H.pvJornadaEm({ jornada: 'SEG-SEX' }, '2026-01-01'), 'SEG-SEX'); // sem histórico: cadastro
  assert.equal(H.pvJornadaEm({}, '2026-01-01'), 'SEG-SAB');
});

test('termo padrão tem os campos novos e eles são preenchidos', () => {
  const campos = H.horCamposTermo(
    { entrada: '07:30', saida: '17:30', intervalo: '12:00 às 13:00' },
    { entrada: '07:00', saida: '16:24', intervalo: '12:00 às 13:00', jornada: 'SEG-SEX' }, '2026-12-16');
  assert.deepEqual(campos, {
    horario_anterior: 'das 07h30 às 17h30, intervalo das 12h00 às 13h00',
    horario_novo: 'das 07h00 às 16h24', intervalo: 'das 12h00 às 13h00',
    dias_trabalho: 'segunda a sexta-feira', data_inicio: '16/12/2026',
  });
  for (const k of Object.keys(campos)) assert.ok(H.HOR_TERMO_PADRAO.includes('{{' + k + '}}'), k);
  assert.match(H.HOR_TERMO_PADRAO, /O salário não será reduzido/);
});

test('mudanças pendentes: base não conta, enviadas não voltam, uma mensagem por data', () => {
  const nomes = { a: 'ANA', b: 'BIA', c: 'CAIO' };
  const base = (id, j = 'SEG-SAB') => ({ id: 'base-' + id, colaborador_id: id, vigencia_inicio: '2000-01-01', jornada: j, entrada: '07:30', saida: '17:30', intervalo: '', aviso_enviado_em: null });
  const nova = (id, extra = {}) => ({ id: 'novo-' + id, colaborador_id: id, vigencia_inicio: '2026-12-16', jornada: 'SEG-SEX', entrada: '07:00', saida: '16:24', intervalo: '12:00 às 13:00', aviso_enviado_em: null, ...extra });
  const linhas = [base('a'), nova('a'), base('b'), nova('b'), base('c'), nova('c', { aviso_enviado_em: '2026-12-11T10:00:00Z' })];
  const itens = H.horItens(linhas, nomes);
  assert.deepEqual(itens.map(i => i.nome).sort(), ['ANA', 'BIA']);
  const msgs = H.horMensagens(itens);
  assert.equal(msgs.length, 1);
  assert.deepEqual(msgs[0].ids, ['novo-a', 'novo-b']);
  assert.match(msgs[0].texto, /\(2 colaboradores\)/);
  assert.match(msgs[0].ref, /^horarios:2026-12-16:\w+:2$/);
  // uma pessoa só: texto individual
  const so = H.horMensagens(H.horItens([base('a'), nova('a')], nomes));
  assert.match(so[0].texto, /^COMUNICADO DE ALTERAÇÃO DE HORÁRIO: O colaborador ANA teve o horário alterado, a partir de 16\/12\/2026:/);
  // a mesma mudança gera sempre a mesma referência (trava de envio duplicado)
  assert.equal(H.horMensagens(H.horItens([base('a'), nova('a')], nomes))[0].ref, so[0].ref);
});

test('mudança com o aviso à Contabilidade dispensado não fica nos pendentes', () => {
  const linha = (id, vig, jornada, aviso) => ({ id, colaborador_id: 'a', vigencia_inicio: vig, jornada, entrada: '08:06', saida: '17:30', intervalo: '', aviso_enviado_em: aviso });
  const base = linha('base', '2000-01-01', 'SEG-SAB', null);
  const dispensada = linha('dias', '2026-12-16', 'SEG-SEX', H.HOR_AVISO_DISPENSADO);
  assert.deepEqual(H.horItens([base, dispensada], { a: 'ANA' }), []);
  // uma mudança posterior volta a avisar, comparada com a que foi dispensada
  const seguinte = { ...linha('depois', '2027-01-04', 'SEG-SEX', null), entrada: '07:00' };
  const itens = H.horItens([base, dispensada, seguinte], { a: 'ANA' });
  assert.deepEqual(itens.map((i) => [i.id, i.antes.jornada, i.antes.entrada]), [['depois', 'SEG-SEX', '08:06']]);
});

test('painel do ponto: sábado antes da mudança ainda é dia de trabalho', () => {
  const colab = { nome: 'ANA', cpf: '', jornada: 'SEG-SEX', horarios: [
    { vigencia_inicio: '2000-01-01', jornada: 'SEG-SAB' }, { vigencia_inicio: '2026-12-16', jornada: 'SEG-SEX' }] };
  const dia = iso => H.pvMontarPainel({ iso, ehHoje: false, colabs: [colab], batidas: [], escalas: {}, ausencias: {}, feriadosSet: new Set() }).linhas[0].status;
  assert.notEqual(dia('2026-12-12'), 'folga'); // sábado antigo: trabalha
  assert.equal(dia('2026-12-19'), 'folga');   // sábado novo: folga
});
