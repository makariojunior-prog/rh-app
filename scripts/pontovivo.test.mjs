// Painel "📡 Hoje" do Banco de Ponto (bloco PONTOVIVO do index.html).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carregarPontoVivo } from './pontovivo.mjs';

const { pvMin, pvCpf, pvEscalaPorColab, pvFolga, pvStatus, pvMontarPainel } = carregarPontoVivo();
const PREV = { e1: '08:00', s1: '12:00', e2: '13:00', s2: '17:00' };
const ter = '2026-12-01'; // terça-feira

test('horário cadastrado com data de início manda sobre a escala do iPonto, de segunda a sexta', () => {
  const antiga = { e1: '07:30', s1: '12:00', e2: '13:12', s2: '17:30' };
  const qua = '2026-12-16';
  const ana = (horarios) => ({ nome: 'Ana', cpf: '11111111111', jornada: 'SEG-SEX', horarios });
  const base = { vigencia_inicio: '2000-01-01', jornada: 'SEG-SEX', entrada: '07:30', saida: '17:30', intervalo: null };
  const nova = { vigencia_inicio: qua, jornada: 'SEG-SEX', entrada: '08:06', saida: '17:30', intervalo: '12:30 às 13:30' };
  const linha = (iso, horarios, batidas, agoraMin = 600) => pvMontarPainel({
    iso, ehHoje: true, agoraMin, colabs: [ana(horarios)],
    batidas: batidas.map((hora) => ({ cpf: '11111111111', hora })),
    escalas: { ANA: { 2: antiga, 3: antiga } },
  }).linhas[0];

  assert.equal(linha(qua, [base], ['08:02']).status, 'atrasado');
  assert.equal(linha(qua, [nova, base], ['08:02']).status, 'presente');
  assert.deepEqual(linha(qua, [base, nova], ['08:02']).previsto, { e1: '08:06', s1: '12:30', e2: '13:30', s2: '17:30' });
  assert.equal(linha(qua, [base, nova], ['08:17']).atrasoMin, 11);
  // ainda não chegou, mas ainda não deu a hora nova: não é ausente (não dispara pergunta)
  assert.equal(linha(qua, [base, nova], [], 8 * 60).status, 'aguardando');
  // antes da data de início vale a escala do iPonto
  assert.equal(linha('2026-12-15', [base, nova], ['08:02']).previsto.e1, '07:30');
  // intervalo em texto livre mantém o da escala
  assert.equal(linha(qua, [base, { ...nova, intervalo: '15 minutos' }], ['08:02']).previsto.e2, '13:12');
  // mudança só de dias, sem horário: segue a escala
  assert.equal(linha(qua, [base, { ...nova, entrada: null, saida: null, intervalo: null }], ['08:02']).previsto.e1, '07:30');
});

test('horário atual registrado na linha-base também manda sobre a escala', () => {
  const antiga = { e1: '07:30', s1: '12:00', e2: '13:12', s2: '17:30' };
  const painel = (base) => pvMontarPainel({
    iso: '2026-12-16', ehHoje: true, agoraMin: 600,
    colabs: [{ nome: 'Ana', cpf: '11111111111', jornada: 'SEG-SEX', horarios: [{ vigencia_inicio: '2000-01-01', jornada: 'SEG-SEX', ...base }] }],
    batidas: [{ cpf: '11111111111', hora: '08:02' }],
    escalas: { ANA: { 3: antiga } },
  }).linhas[0];

  const registrada = painel({ entrada: '08:06', saida: '17:30', intervalo: '12:00 as 13:00' });
  assert.equal(registrada.status, 'presente');
  assert.deepEqual(registrada.previsto, { e1: '08:06', s1: '12:00', e2: '13:00', s2: '17:30' });
  assert.deepEqual(painel({ entrada: null, saida: null, intervalo: null }).previsto, antiga);
});

test('horário cadastrado não muda o sábado', () => {
  const sabado = { e1: '07:00', s1: '', e2: '', s2: '11:00' };
  const c = { nome: 'Ana', cpf: '11111111111', jornada: 'SEG-SAB',
    horarios: [{ vigencia_inicio: '2026-12-16', jornada: 'SEG-SAB', entrada: '08:06', saida: '17:30' }] };
  const p = pvMontarPainel({ iso: '2026-12-19', ehHoje: false, colabs: [c], batidas: [], escalas: { ANA: { 6: sabado } } });
  assert.deepEqual(p.linhas[0].previsto, sabado);
});

test('pvMin / pvCpf', () => {
  assert.equal(pvMin('08:05'), 485);
  assert.equal(pvMin('00:00'), null);
  assert.equal(pvMin(''), null);
  assert.equal(pvCpf('123.456.789-01'), '12345678901');
  assert.equal(pvCpf('1234567890'), '01234567890');
  assert.equal(pvCpf(''), '');
});

test('escala: registro mais recente com entrada, por dia da semana', () => {
  const esc = pvEscalaPorColab([
    { colaborador_nome: 'Ana Sá', data: '2026-11-17', previsto_e1: '07:00', previsto_e2: '12:00' }, // terça
    { colaborador_nome: 'ANA SA', data: '2026-11-24', previsto_e1: '08:00', previsto_e2: '13:00' }, // terça, mais recente
    { colaborador_nome: 'Ana Sá', data: '2026-11-29', previsto_e1: '00:00' },                      // domingo sem escala
  ]);
  assert.equal(esc.ANA_SA, undefined);
  assert.equal(esc['ANA SA'][2].e1, '08:00');
  assert.equal(esc['ANA SA'][0], undefined);
});

test('folga: domingo, sábado na SEG-SEX e feriado', () => {
  assert.equal(pvFolga('2026-12-06', 'SEG-SAB'), true);
  assert.equal(pvFolga('2026-12-05', 'SEG-SEX'), true);
  assert.equal(pvFolga('2026-12-05', 'SEG-SAB'), false);
  assert.equal(pvFolga('2026-12-25', 'SEG-SAB', new Set(['2026-12-25'])), true);
});

test('sem batida: aguardando dentro da tolerância, ausente depois', () => {
  const base = { batidas: [], previsto: PREV, ehHoje: true };
  assert.equal(pvStatus({ ...base, agoraMin: 8 * 60 + 10 }).status, 'aguardando');
  assert.equal(pvStatus({ ...base, agoraMin: 8 * 60 + 11 }).status, 'ausente');
  assert.equal(pvStatus({ ...base, ehHoje: false }).status, 'ausente');
  assert.equal(pvStatus({ ...base, agoraMin: 900, ausencia: 'atestado' }).status, 'atestado');
  assert.equal(pvStatus({ ...base, agoraMin: 900, folga: true }).status, 'folga');
  assert.equal(pvStatus({ batidas: [], previsto: null, ehHoje: true, agoraMin: 900 }).status, 'sem_escala');
});

test('atraso na entrada só acima de 10 min (regra da Folha)', () => {
  const a = pvStatus({ batidas: ['08:10'], previsto: PREV, ehHoje: true, agoraMin: 600 });
  assert.equal(a.status, 'presente');
  assert.equal(a.situacao, 'trabalhando');
  const b = pvStatus({ batidas: ['08:25'], previsto: PREV, ehHoje: true, agoraMin: 600 });
  assert.equal(b.status, 'atrasado');
  assert.equal(b.atrasoMin, 25);
  assert.equal(b.atrasoTipo, 'entrada');
});

test('volta do almoço: atrasada, e pendente enquanto está no intervalo', () => {
  const v = pvStatus({ batidas: ['08:00', '12:00', '13:20'], previsto: PREV, ehHoje: true, agoraMin: 900 });
  assert.equal(v.status, 'atrasado');
  assert.equal(v.atrasoTipo, 'almoco');
  assert.equal(v.atrasoMin, 20);
  const p = pvStatus({ batidas: ['08:00', '12:00'], previsto: PREV, ehHoje: true, agoraMin: 13 * 60 + 15 });
  assert.equal(p.situacao, 'intervalo');
  assert.equal(p.atrasoTipo, 'almoco_pendente');
  const ok = pvStatus({ batidas: ['08:00', '12:00'], previsto: PREV, ehHoje: true, agoraMin: 12 * 60 + 30 });
  assert.equal(ok.status, 'presente');
});

test('almoço deslocado pela demanda do trabalho: sem atraso se a 1h foi respeitada', () => {
  // saiu 12:40 (40 min depois do previsto) e voltou 13:42: 62 min de almoço, dentro da tolerância de 10 min.
  const deslocado = pvStatus({ batidas: ['08:00', '12:40', '13:42'], previsto: PREV, ehHoje: true, agoraMin: 900 });
  assert.equal(deslocado.status, 'presente');
  assert.equal(deslocado.atrasoMin, 0);
  // mesmo deslocamento, mas ficou 75 min no almoço: os 15 min além da 1h+tolerância continuam contando.
  const estourou = pvStatus({ batidas: ['08:00', '12:40', '13:55'], previsto: PREV, ehHoje: true, agoraMin: 900 });
  assert.equal(estourou.status, 'atrasado');
  assert.equal(estourou.atrasoTipo, 'almoco');
  assert.equal(estourou.atrasoMin, 15);
  // ainda no almoço, mas saiu depois (12:40): não conta como atraso só por já ter passado das 13:00.
  const aindaNoAlmoco = pvStatus({ batidas: ['08:00', '12:40'], previsto: PREV, ehHoje: true, agoraMin: 13 * 60 + 35 });
  assert.equal(aindaNoAlmoco.status, 'presente');
});

test('dia passado com batida ímpar = incompleto; 4 batidas = saiu', () => {
  assert.equal(pvStatus({ batidas: ['08:00', '12:00', '13:00'], previsto: PREV, ehHoje: false }).situacao, 'incompleto');
  assert.equal(pvStatus({ batidas: ['08:00', '12:00', '13:00', '17:00'], previsto: PREV, ehHoje: false }).situacao, 'saiu');
});

test('trabalho em folga não gera atraso', () => {
  const r = pvStatus({ batidas: ['10:00'], previsto: PREV, folga: true, ehHoje: true, agoraMin: 700 });
  assert.equal(r.status, 'presente');
  assert.equal(r.extra, true);
});

test('painel: casa batidas por CPF, ordena por gravidade e lista não identificadas', () => {
  const p = pvMontarPainel({
    iso: ter, ehHoje: true, agoraMin: 9 * 60,
    colabs: [
      { nome: 'Bruno', cpf: '111.111.111-11', jornada: 'SEG-SAB' },
      { nome: 'Ana', cpf: '22222222222', jornada: 'SEG-SAB' },
      { nome: 'Caio', cpf: '', jornada: 'SEG-SAB' },
      { nome: 'Duda', cpf: '33333333333', jornada: 'SEG-SAB' },
    ],
    batidas: [
      { cpf: '11111111111', hora: '08:30' },
      { cpf: '22222222222', hora: '07:58' },
      { cpf: '99999999999', hora: '08:01' },
      { cpf: null, pis: '012345678901', hora: '08:02' },
    ],
    escalas: { BRUNO: { 2: PREV }, ANA: { 2: PREV }, CAIO: { 2: PREV }, DUDA: { 2: PREV } },
    ausencias: { DUDA: { [ter]: 'ferias' } },
  });
  assert.deepEqual(p.linhas.map((l) => [l.nome, l.status]), [
    ['Caio', 'ausente'], ['Bruno', 'atrasado'], ['Ana', 'presente'], ['Duda', 'ferias'],
  ]);
  assert.equal(p.linhas[0].semCpf, true);
  assert.deepEqual(p.naoIdentificadas, [
    { id: 'CPF 99999999999', horas: ['08:01'] },
    { id: 'PIS 012345678901', horas: ['08:02'] },
  ]);
  assert.equal(p.resumo.ausente, 1);
});

test('atraso coberto por atestado não conta; leitura confiável exige contato recente e sem erro', () => {
  const r = pvStatus({ batidas: ['10:00'], previsto: PREV, ausencia: 'atestado_meio', ehHoje: true, agoraMin: 700 });
  assert.equal(r.status, 'presente');
  const { pvLeituraConfiavel } = carregarPontoVivo();
  const agora = Date.parse('2026-12-08T10:00:00-03:00');
  const ok = { ultimo_contato: '2026-12-08T09:55:00-03:00', ultimo_erro: null };
  assert.equal(pvLeituraConfiavel([ok], agora), true);
  assert.equal(pvLeituraConfiavel([], agora), false);
  assert.equal(pvLeituraConfiavel([{ ...ok, ultimo_erro: 'x' }], agora), false);
  assert.equal(pvLeituraConfiavel([{ ...ok, ultimo_contato: '2026-12-08T09:00:00-03:00' }], agora), false);
});
