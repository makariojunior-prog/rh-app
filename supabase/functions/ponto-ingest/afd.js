// Parser do AFD (Arquivo Fonte de Dados) do relógio de ponto — puro, sem dependências.
// Usado pela edge function ponto-ingest (Deno) e pelos testes (node --test scripts/afd.test.mjs).
//
// Só as marcações interessam; os demais registros (cabeçalho, ajuste de relógio, cadastro de
// empregado, trailer) são ignorados. Layouts aceitos:
//
//  Portaria 671/2021 (iDClass 671):
//    tipo 3 (REP-C/REP-A): NSR(9) tipo(1) dataHora(24 "AAAA-MM-DDThh:mm:00-0300") CPF(12) CRC(4)
//    tipo 7 (REP-P):       NSR(9) tipo(1) dataHora(24) CPF(12) dataHoraGravação(24) coletor(2) on/off(1) hash(64)
//  Portaria 1510/2009 (REPs antigos):
//    tipo 3:               NSR(9) tipo(1) data(8 DDMMAAAA) hora(4 HHMM) PIS(12)

const DATA_671 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?([+-]\d{2}:?\d{2}|Z)?$/;

function so(s) { return String(s || '').replace(/\D/g, ''); }

/** Converte "-0300" / "-03:00" / "Z" em "-03:00"; ausente → fuso de Brasília. */
function normOffset(off) {
  if (!off) return '-03:00';
  if (off === 'Z') return '+00:00';
  const d = off.replace(':', '');
  return `${d.slice(0, 3)}:${d.slice(3, 5)}`;
}

/**
 * Lê uma linha do AFD. Devolve null se não for marcação.
 * Retorno: { nsr, tipo, data:'AAAA-MM-DD', hora:'HH:MM', dataHora: ISO com fuso, cpf, pis, layout }
 * (data/hora são as do relógio, sem conversão de fuso — é o que aparece no espelho de ponto.)
 */
export function parseLinhaAFD(linha) {
  const l = String(linha || '').replace(/[\r\n]+$/, '');
  if (l.length < 22) return null;
  const nsrTxt = l.slice(0, 9);
  if (!/^\d{9}$/.test(nsrTxt)) return null;
  const nsr = Number(nsrTxt);
  if (nsr === 0 || nsr === 999999999) return null; // cabeçalho / trailer
  const tipo = l[9];
  if (tipo !== '3' && tipo !== '7') return null;

  // 671: a data começa na coluna 11 no formato AAAA-MM-DD
  if (l[14] === '-' && l[17] === '-') {
    const dh = l.slice(10, 34).trim();
    const m = DATA_671.exec(dh);
    if (!m) return null;
    const [, a, mo, d, h, mi, ss] = m;
    const off = normOffset(m[7]);
    const cpf = so(l.slice(34, 46)).slice(-11).padStart(11, '0');
    return {
      nsr, tipo: Number(tipo), layout: '671',
      data: `${a}-${mo}-${d}`, hora: `${h}:${mi}`,
      dataHora: `${a}-${mo}-${d}T${h}:${mi}:${ss || '00'}${off}`,
      cpf: /^0+$/.test(cpf) ? null : cpf, pis: null,
    };
  }

  // 1510: DDMMAAAA HHMM PIS
  if (tipo === '3' && /^\d{12}/.test(l.slice(10, 22))) {
    const d = l.slice(10, 12), mo = l.slice(12, 14), a = l.slice(14, 18);
    const h = l.slice(18, 20), mi = l.slice(20, 22);
    if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31) return null;
    const pis = so(l.slice(22, 34)) || null;
    return {
      nsr, tipo: 3, layout: '1510',
      data: `${a}-${mo}-${d}`, hora: `${h}:${mi}`,
      dataHora: `${a}-${mo}-${d}T${h}:${mi}:00-03:00`,
      cpf: null, pis: pis && !/^0+$/.test(pis) ? pis : null,
    };
  }
  return null;
}

/** Lê o AFD inteiro (texto). Devolve só as marcações, sem NSR repetido, em ordem de NSR. */
export function parseAFD(texto) {
  const porNsr = new Map();
  for (const linha of String(texto || '').split(/\r?\n/)) {
    const m = parseLinhaAFD(linha);
    if (m && !porNsr.has(m.nsr)) porNsr.set(m.nsr, m);
  }
  return [...porNsr.values()].sort((x, y) => x.nsr - y.nsr);
}
