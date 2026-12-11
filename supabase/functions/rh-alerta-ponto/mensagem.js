// Funções puras do alerta de ponto (testadas em scripts/alerta-ponto.test.mjs).

// Número só com dígitos e DDI 55; null se não for um telefone brasileiro com DDD.
export function numeroParaEnvio(numero) {
  let d = String(numero || '').replace(/\D/g, '');
  // Fixo escrito com o zero do DDD (062 3921-0000): o zero não faz parte do número.
  if (d.startsWith('0') && (d.length === 11 || d.length === 12)) d = d.slice(1);
  if (d.length === 10 || d.length === 11) return '55' + d;
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) return d;
  return null;
}

// Data e hora de Goiás (America/Sao_Paulo).
export function agoraLocal(instante) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instante).map(x => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

// O automático vale do horário configurado até 2 h depois (para tentar de novo se o relógio atrasar).
export function naJanela(horario, agoraMin) {
  const [h, m] = String(horario).split(':').map(Number);
  const ini = h * 60 + m;
  return agoraMin >= ini && agoraMin < ini + 120;
}

const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

function textoAtraso(l) {
  if (l.atrasoTipo === 'almoco_pendente') return `ainda não voltou do almoço (+${l.atrasoMin} min)`;
  if (l.atrasoTipo === 'almoco') return `voltou do almoço +${l.atrasoMin} min`;
  return `chegou ${l.batidas[0]} (+${l.atrasoMin} min)`;
}

// empresas: [{ nome, linhas }] com as linhas de pvMontarPainel.
export function montarMensagem({ iso, hora, empresas }) {
  const dia = DIAS[new Date(iso + 'T12:00:00').getDay()];
  const partes = [`*Ponto de hoje* — ${dia}, ${iso.slice(8)}/${iso.slice(5, 7)} às ${hora}`];
  for (const e of empresas) {
    if (empresas.length > 1) partes.push('', `🏢 *${e.nome}*`);
    const de = s => e.linhas.filter(l => l.status === s);
    const faltantes = de('ausente').filter(l => !l.semCpf), atrasados = de('atrasado');
    const secao = (titulo, lista, f) => {
      if (lista.length) partes.push('', `${titulo} (${lista.length})`, ...lista.map(l => '• ' + f(l)));
    };
    secao('🔴 *Faltantes, sem batida*', faltantes, l => `${l.nome} — entrada ${l.previsto.e1.slice(0, 5)}`);
    secao('🟠 *Atrasados*', atrasados, l => `${l.nome} — ${textoAtraso(l)}`);
    if (!faltantes.length && !atrasados.length) partes.push('', '✅ Nenhuma falta ou atraso até agora.');
    secao('📄 *Atestado*', de('atestado'), l => l.nome);
    secao('🏖️ *Férias*', de('ferias'), l => l.nome);
    secao('❔ *Sem batida e sem escala, conferir*', de('sem_escala'), l => l.nome);
  }
  return partes.join('\n');
}

// DDD + últimos 8 dígitos: iguala o número com e sem o nono dígito.
export function chaveTelefone(numero) {
  const n = numeroParaEnvio(numero);
  return n ? n.slice(2, 4) + n.slice(-8) : null;
}

const minutos = h => { const [a, b] = String(h || '').split(':').map(Number); return a * 60 + b; };

// A pergunta sai `atraso` min depois da entrada prevista; passadas mais 2 h, não sai mais.
export function horaDePerguntar(entrada, atraso, agoraMin) {
  const alvo = minutos(entrada) + atraso;
  return agoraMin >= alvo && agoraMin < alvo + 120;
}

// Chegadas com mais de 1 h de atraso (entrada ou volta do almoço) registradas nas últimas 2 h.
export function chegadasAtrasadas(linha, agoraMin) {
  if (linha.status !== 'atrasado' || !linha.previsto) return [];
  return [['entrada', linha.batidas[0], linha.previsto.e1], ['almoco', linha.batidas[2], linha.previsto.e2]]
    .map(([tipo, hora, previsto]) => ({ tipo, hora, previsto, atraso: minutos(hora) - minutos(previsto) }))
    .filter(c => c.atraso > 60 && agoraMin - minutos(c.hora) <= 120);
}

// Começa com "*Ponto de hoje*" para o webhook não guardar como conversa.
export function montarChegada({ nome, setor, tipo, hora, previsto, atraso, justificativa }) {
  const h = Math.floor(atraso / 60), m = String(atraso % 60).padStart(2, '0');
  return [
    '*Ponto de hoje* — chegada com atraso',
    `🟢 ${nome}${setor ? ` (${setor})` : ''} ${tipo === 'almoco' ? 'voltou do almoço' : 'chegou'} às ${hora.slice(0, 5)}.`,
    `Previsto ${previsto.slice(0, 5)}, atraso de ${h}h${m}.`,
    ...(justificativa ? [`Justificativa: ${justificativa}`] : []),
  ].join('\n');
}

// Texto da pergunta ao colaborador; {nome} vira o primeiro nome e {saudacao} segue a hora.
export function montarPergunta(modelo, nomeCompleto, agoraMin = 480) {
  const saudacao = agoraMin < 720 ? 'Bom dia' : agoraMin < 1080 ? 'Boa tarde' : 'Boa noite';
  const p = String(nomeCompleto || '').trim().split(/\s+/)[0] || '';
  const nome = p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  return String(modelo).replace(/\{nome\}/g, nome).replace(/\{saudacao\}/g, saudacao);
}
