// deno-lint-ignore-file no-explicit-any
/**
 * WhatsApp do RH (DigiSAC): lista de faltantes e atrasados para a gerência e pergunta a quem não bateu ponto.
 * Ações: 'previa', 'enviar' (lista agora), 'teste' (pergunta para um número), 'conexoes', 'auto' (pg_cron)
 * e 'comunicado_horario' (aviso de mudança de horário à Contabilidade; só administrador, nunca automático).
 * Implante SEM verificação de JWT: exige o segredo do cofre (x-cron-secret) ou login de administrador.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { calcularFeriadosBR, pvCpf, pvEscalaPorColab, pvLeituraConfiavel, pvMontarPainel, pvNorm } from './painel.js'
import { agoraLocal, chegadasAtrasadas, horaDePerguntar, montarChegada, montarMensagem, montarPergunta, naJanela, numeroParaEnvio } from './mensagem.js'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const resposta = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const NOMES: Record<string, string> = { cantina: 'Cantina em Casa', lumar: 'Lumar Alimentos' }

async function todas(consulta: () => any) {
  const linhas: any[] = []
  for (let de = 0; ; de += 1000) {
    const { data, error } = await consulta().range(de, de + 999)
    if (error) throw new Error(error.message)
    linhas.push(...(data ?? []))
    if (!data || data.length < 1000) return linhas
  }
}

// Escala prevista (registros_ponto das últimas 6 semanas) só muda quando um CSV novo é importado
// no Banco de Ponto — não precisa ser relida a cada disparo do cron (a cada 5 min, 8h-23h). Cache em
// memória do isolate (melhor esforço: some num cold start, mas evita a releitura na maioria dos ticks).
const escalaCache: Record<string, { ts: number; registros: any[] }> = {}
const ESCALA_CACHE_MS = 15 * 60 * 1000
async function registrosComCache(db: any, emp: string, desde: string, dia: string) {
  const cache = escalaCache[emp]
  if (cache && Date.now() - cache.ts < ESCALA_CACHE_MS) return cache.registros
  const registros = await todas(() => db.from('registros_ponto').select('colaborador_nome,data,previsto_e1,previsto_s1,previsto_e2,previsto_s2').eq('empresa_id', emp).gte('data', desde).lt('data', dia).order('id'))
  escalaCache[emp] = { ts: Date.now(), registros }
  return registros
}

/** { NOME: { dia: status } } de atestados e férias do dia (atestado prevalece). */
function ausenciasDoDia(atestados: any[], ferias: any[], dia: string) {
  const mapa: Record<string, Record<string, string>> = {}
  for (const f of ferias) mapa[pvNorm(f.nome)] = { [dia]: 'ferias' }
  for (const a of atestados) {
    const k = pvNorm(a.colaborador_nome)
    if (mapa[k]?.[dia] === 'atestado') continue
    mapa[k] = { [dia]: a.periodo && a.periodo !== 'dia_todo' ? 'atestado_meio' : 'atestado' }
  }
  return mapa
}

async function painelDoDia(db: any, instante: Date) {
  const { iso, hora, min } = agoraLocal(instante)
  const d0 = new Date(iso + 'T12:00:00Z'); d0.setUTCDate(d0.getUTCDate() - 42)
  const desde = d0.toISOString().slice(0, 10)
  const { data: agentes, error } = await db.from('ponto_agentes').select('*')
  if (error) throw new Error(error.message)
  const feriadosSet = new Set(Object.keys(calcularFeriadosBR(Number(iso.slice(0, 4)))))
  const empresas: { nome: string; linhas: any[] }[] = []
  let batidasHoje = 0
  const semBatida: any[] = []
  for (const emp of [...new Set((agentes ?? []).map((a: any) => a.empresa_id))] as string[]) {
    const [colabs, batidas, registros, atestados, ferias] = await Promise.all([
      todas(() => db.from('colaboradores').select('id,nome,telefone,setor,cpf,jornada,admissao,dispensado_ponto').eq('empresa_id', emp).eq('ativo', true).order('id')),
      todas(() => db.from('batidas_ponto').select('cpf,pis,hora').eq('empresa_id', emp).eq('data', iso).order('id')),
      registrosComCache(db, emp, desde, iso),
      todas(() => db.from('atestados').select('colaborador_nome,periodo').eq('empresa_id', emp).lte('inicio', iso).gte('fim', iso).order('id')),
      todas(() => db.from('ferias').select('nome').eq('empresa_id', emp).not('status', 'in', '(cancelado,nao_gozado)').lte('gozo_inicio', iso).gte('gozo_fim', iso).order('id')),
    ])
    batidasHoje += batidas.length
    // Histórico de horários (jornada que valia em cada data). Sem a tabela (migration pendente), usa a jornada do cadastro.
    const { data: horarios } = await db.from('colaborador_horarios').select('colaborador_id,vigencia_inicio,jornada,entrada,saida,intervalo').lte('vigencia_inicio', iso)
    const horariosDe: Record<string, any[]> = {}
    for (const h of horarios ?? []) (horariosDe[h.colaborador_id] ??= []).push(h)
    for (const c of colabs) c.horarios = horariosDe[c.id] ?? []
    const dispensados = new Set(colabs.filter(c => c.dispensado_ponto).map(c => pvCpf(c.cpf)).filter(Boolean))
    const { linhas } = pvMontarPainel({
      iso, ehHoje: true, agoraMin: min, feriadosSet,
      colabs: colabs.filter(c => !c.dispensado_ponto && (!c.admissao || c.admissao <= iso)),
      batidas: batidas.filter(b => !dispensados.has(pvCpf(b.cpf))),
      escalas: pvEscalaPorColab(registros), ausencias: ausenciasDoDia(atestados, ferias, iso),
    })
    for (const l of linhas) {
      if (l.status !== 'ausente' || l.semCpf) continue
      const c = colabs.find(c => c.nome === l.nome)
      if (c) semBatida.push({ ...c, entrada: l.previsto.e1 })
    }
    if (linhas.length) empresas.push({ nome: NOMES[emp] ?? emp, linhas: linhas.map((l: any) => { const c = colabs.find(c => c.nome === l.nome); return { ...l, id: c?.id ?? null, setor: c?.setor ?? null } }) })
  }
  return {
    iso, min, empresas,
    texto: montarMensagem({ iso, hora, empresas }),
    confiavel: pvLeituraConfiavel(agentes, instante.getTime()),
    diaUtil: new Date(iso + 'T12:00:00').getDay() !== 0 && !feriadosSet.has(iso),
    batidasHoje, semBatida,
  }
}

/** Respostas de hoje à pergunta automática, por colaborador (o resto da conversa não sai do RH). */
async function justificativas(db: any, iso: string) {
  const { data, error } = await db.from('rh_wa_mensagens')
    .select('colaborador_id,direcao,origem,status,tipo,texto,arquivo_path').eq('data', iso).not('colaborador_id', 'is', null).order('id')
  if (error) throw new Error(error.message)
  const perguntados = new Set<string>()
  const mapa: Record<string, { texto: string; arquivo: string | null }[]> = {}
  for (const m of data ?? []) {
    if (m.origem === 'pergunta' && m.status === 'ok') perguntados.add(m.colaborador_id)
    else if (m.direcao === 'recebida' && perguntados.has(m.colaborador_id)) {
      const rotulo = m.tipo === 'audio' ? '🎤 Áudio' : m.tipo === 'imagem' ? '🖼️ Imagem' : m.tipo === 'documento' ? '📄 Documento' : ''
      ;(mapa[m.colaborador_id] ??= []).push({ texto: m.texto || rotulo, arquivo: m.arquivo_path })
    }
  }
  return mapa
}

async function desfalques(db: any, p: Awaited<ReturnType<typeof painelDoDia>>) {
  const pessoas = p.empresas.flatMap(e => e.linhas)
  const de = (status: string) => pessoas.filter((l: any) => l.status === status)
  const respostas = await justificativas(db, p.iso)
  const links: Record<string, string> = {}
  const caminhos = Object.values(respostas).flat().map(r => r.arquivo).filter(Boolean) as string[]
  if (caminhos.length) {
    const { data } = await db.storage.from('rh-wa-midia').createSignedUrls(caminhos, 3600)
    for (const s of data ?? []) if (s.signedUrl) links[s.path] = s.signedUrl
  }
  const curto = (l: any) => ({
    nome: l.nome, setor: l.setor,
    respostas: (respostas[l.id] ?? []).map(r => ({ texto: r.texto, link: r.arquivo ? links[r.arquivo] ?? null : null })),
  })
  return {
    data: p.iso, confiavel: p.confiavel,
    // sem leitura recente do relógio não dá para afirmar que alguém faltou
    faltantes: p.confiavel ? de('ausente').filter((l: any) => !l.semCpf).map((l: any) => ({ ...curto(l), entrada: l.previsto?.e1 ?? null })) : [],
    atrasados: de('atrasado').map((l: any) => ({ ...curto(l), minutos: l.atrasoMin })),
    afastados: [...de('atestado').map((l: any) => ({ ...curto(l), motivo: 'Atestado' })), ...de('ferias').map((l: any) => ({ ...curto(l), motivo: 'Férias' }))],
  }
}

type Wa = { base: string; token: string; serviceId: string }

const ABERTURA_COMUNICADO = 'COMUNICADO DE ALTERAÇÃO DE HORÁRIO'

/** Manda um texto pela conexão do RH. Retorna o id externo ou o erro. */
async function enviar(wa: Wa, numero: string, texto: string): Promise<{ id: string | null; erro: string | null }> {
  try {
    const r = await fetch(`${wa.base}/api/v1/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${wa.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: texto, number: numero, serviceId: wa.serviceId, origin: 'bot', dontOpenticket: true }),
      signal: AbortSignal.timeout(20000),
    })
    const bruto = await r.text()
    if (!r.ok) return { id: null, erro: `DigiSAC recusou (${r.status}) ${bruto.slice(0, 200)}` }
    let id: unknown = null
    try { const c = JSON.parse(bruto); id = c?.id ?? c?.data?.id ?? c?.message?.id } catch { /* sem corpo */ }
    return { id: typeof id === 'string' ? id : null, erro: null }
  } catch { return { id: null, erro: 'Não foi possível falar com o DigiSAC.' } }
}

/** Envia a pergunta e guarda no histórico. A linha é reservada antes (uma pergunta por dia). */
async function perguntar(db: any, wa: Wa, p: { colaborador_id: string | null; nome: string; numero: string; texto: string; data: string; origem: 'pergunta' | 'teste' }) {
  const { data: reserva } = await db.from('rh_wa_mensagens')
    .insert({ ...p, direcao: 'enviada', status: 'enviando' }).select('id').single()
  if (!reserva) return null
  const r = await enviar(wa, p.numero, p.texto)
  const { error } = await db.from('rh_wa_mensagens').update({ status: r.erro ? 'erro' : 'ok', erro: r.erro, id_externo: r.id }).eq('id', reserva.id)
  if (error) await db.from('rh_wa_mensagens').update({ status: r.erro ? 'erro' : 'ok', erro: r.erro }).eq('id', reserva.id)
  return r
}

async function perguntarAosAusentes(db: any, wa: Wa, config: any, iso: string, agoraMin: number, ausentes: any[]) {
  let enviadas = 0
  for (const c of ausentes) {
    if (!horaDePerguntar(c.entrada, config.pergunta_atraso_min, agoraMin)) continue
    const numero = numeroParaEnvio(c.telefone)
    if (!numero) continue
    const { data: hoje } = await db.from('rh_wa_mensagens').select('status')
      .eq('colaborador_id', c.id).eq('data', iso).eq('origem', 'pergunta')
    if ((hoje ?? []).some((m: any) => m.status !== 'erro') || (hoje ?? []).length >= 3) continue
    const r = await perguntar(db, wa, { colaborador_id: c.id, nome: c.nome, numero, texto: montarPergunta(config.pergunta_texto, c.nome, agoraMin), data: iso, origem: 'pergunta' })
    if (r && !r.erro) enviadas++
  }
  return enviadas
}

/** Avisa a gerência quando chega quem estava com mais de 1 h de atraso. */
async function avisarChegadas(db: any, wa: Wa, p: Awaited<ReturnType<typeof painelDoDia>>) {
  const chegadas = p.empresas.flatMap(e => e.linhas).flatMap((l: any) => chegadasAtrasadas(l, p.min).map(c => ({ ...c, l })))
  if (!chegadas.length) return 0
  const { data: destinos, error } = await db.from('rh_alerta_ponto_destinatarios').select('nome,numero').eq('ativo', true)
  if (error) throw new Error(error.message)
  const respostas = await justificativas(db, p.iso)
  let enviadas = 0
  for (const c of chegadas) {
    const ref = `${c.l.id}:${c.tipo}`
    const texto = montarChegada({ ...c, nome: c.l.nome, setor: c.l.setor, justificativa: (respostas[c.l.id] ?? []).map(r => r.texto).join(' / ') })
    for (const d of destinos ?? []) {
      const { count } = await db.from('rh_alerta_ponto_envios').select('id', { count: 'exact', head: true })
        .eq('data', p.iso).eq('numero', d.numero).eq('origem', 'chegada').eq('ref', ref).eq('status', 'erro')
      if ((count ?? 0) >= 3) continue
      const { data: reserva } = await db.from('rh_alerta_ponto_envios')
        .insert({ data: p.iso, numero: d.numero, nome: d.nome, origem: 'chegada', ref }).select('id').single()
      if (!reserva) continue // já avisado
      const { erro } = await enviar(wa, d.numero, texto)
      await db.from('rh_alerta_ponto_envios').update({ status: erro ? 'erro' : 'enviado', erro }).eq('id', reserva.id)
      if (!erro) enviadas++
    }
  }
  return enviadas
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return resposta({ erro: 'método não permitido' }, 405)
  const url = Deno.env.get('SUPABASE_URL')!
  const db: any = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

  let corpo: { acao?: string; numero?: string; texto?: string; ref?: string; ids?: string[]; forcar?: boolean } = {}
  try { corpo = await req.json() } catch { /* corpo vazio */ }
  const acao = corpo.acao ?? ''

  const segredo = req.headers.get('x-cron-secret')
  let autorizado = false
  if (segredo) {
    const { data } = await db.rpc('rh_alerta_cron_confere', { p_segredo: segredo })
    autorizado = data === true
  } else {
    const doUsuario: any = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } }, auth: { persistSession: false },
    })
    // Quadro de desfalques do app de Produção: gestor de lá vê só nomes e situação, sem batidas nem conversas.
    if (acao === 'desfalques') {
      const { data: papel } = await doUsuario.rpc('producao_papel')
      if (papel !== 'admin' && papel !== 'gestor') return resposta({ erro: 'Sem acesso.' }, 403)
      try { return resposta(await desfalques(db, await painelDoDia(db, new Date()))) }
      catch (e) { console.error('desfalques', e); return resposta({ erro: 'Falha ao ler o ponto.' }, 500) }
    }
    const { data } = await doUsuario.rpc('rh_is_admin')
    autorizado = data === true
  }
  if (!autorizado) return resposta({ erro: 'Só administradores podem usar o alerta de ponto.' }, 401)

  if (!['previa', 'enviar', 'teste', 'conexoes', 'auto', 'comunicado_horario'].includes(acao)) return resposta({ erro: 'Pedido inválido.' }, 400)

  try {
    const { data: config, error: erroConfig } = await db.from('rh_alerta_ponto_config').select('*').eq('id', true).single()
    if (erroConfig) throw new Error(erroConfig.message)
    // Mesma conta DigiSAC do Compras (lumar.digisac.io); a conexão é a do número do RH.
    const base = (Deno.env.get('COMPRAS_WA_DIGISAC_URL') ?? '').replace(/\/+$/, ''), token = Deno.env.get('COMPRAS_WA_DIGISAC_TOKEN') ?? ''
    const wa: Wa = { base, token, serviceId: config.service_id ?? '' }
    const conexao = !!(base && token && wa.serviceId)
    const semConexao = () => resposta({ erro: 'A conexão do WhatsApp do RH ainda não está configurada.' }, 503)

    if (acao === 'conexoes') {
      const r = await fetch(`${base}/api/v1/services?perPage=100`, { headers: { Authorization: `Bearer ${token}` } })
      if (!r.ok) return resposta({ erro: `DigiSAC respondeu ${r.status}` }, 502)
      const j = await r.json()
      return resposta({ conexoes: (j?.data ?? j ?? []).map((s: any) => ({ id: s.id, nome: s.name, numero: s.data?.status?.number ?? s.data?.myNumber ?? s.data?.number ?? null })) })
    }

    const agora = agoraLocal(new Date())

    // Comunicado de mudança de horário à Contabilidade: só quando um administrador pede (botão no app).
    // Fica registrado em rh_alerta_ponto_envios e a mesma ref não sai duas vezes sem forcar.
    if (acao === 'comunicado_horario') {
      if (segredo) return resposta({ erro: 'O comunicado só sai por pedido de um administrador.' }, 403)
      const texto = String(corpo.texto ?? '').trim()
      const ref = String(corpo.ref ?? '').trim().slice(0, 200)
      if (!texto.startsWith(ABERTURA_COMUNICADO) || texto.length > 4000) return resposta({ erro: 'Texto do comunicado inválido.' }, 400)
      if (!ref) return resposta({ erro: 'Falta a referência do comunicado.' }, 400)
      const numero = numeroParaEnvio(config.contabilidade_numero)
      if (!numero) return resposta({ erro: 'O WhatsApp da Contabilidade ainda não foi configurado.' }, 422)
      if (!conexao) return semConexao()
      const refEnvio = corpo.forcar ? `${ref}#${Date.now()}` : ref
      const { data: reserva } = await db.from('rh_alerta_ponto_envios')
        .insert({ data: agora.iso, numero, nome: 'Contabilidade', origem: 'comunicado_horario', ref: refEnvio, texto }).select('id').single()
      if (!reserva) return resposta({ erro: 'Este comunicado já foi enviado à Contabilidade.', jaEnviado: true }, 409)
      const { erro } = await enviar(wa, numero, texto)
      await db.from('rh_alerta_ponto_envios').update({ status: erro ? 'erro' : 'enviado', erro }).eq('id', reserva.id)
      if (erro) return resposta({ erro }, 502)
      const ids = (Array.isArray(corpo.ids) ? corpo.ids : []).filter(i => typeof i === 'string').slice(0, 500)
      if (ids.length) await db.from('colaborador_horarios').update({ aviso_enviado_em: new Date().toISOString() }).in('id', ids)
      return resposta({ ok: true })
    }

    if (acao === 'teste') {
      const numero = numeroParaEnvio(corpo.numero)
      if (!numero) return resposta({ erro: 'Informe o número com DDD.' }, 400)
      if (!conexao) return semConexao()
      const r = await perguntar(db, wa, { colaborador_id: null, nome: 'Teste', numero, texto: montarPergunta(config.pergunta_texto, 'Teste', agora.min), data: agora.iso, origem: 'teste' })
      return r && !r.erro ? resposta({ ok: true }) : resposta({ erro: r?.erro ?? 'Não foi possível registrar o teste.' }, 502)
    }

    const querLista = acao !== 'auto' || (config.envio_automatico && naJanela(config.horario, agora.min))
    const querPergunta = acao === 'auto' && config.pergunta_ativa
    const querChegada = acao === 'auto' && config.avisar_chegada
    if (!querLista && !querPergunta && !querChegada) return resposta({ pulado: 'fora do horário' })

    const p = await painelDoDia(db, new Date())
    if (acao === 'previa') return resposta({ texto: p.texto, confiavel: p.confiavel, conexao })

    // A chegada é uma batida lida: vale mesmo que a leitura esteja atrasada.
    const chegadas = querChegada && conexao && p.diaUtil ? await avisarChegadas(db, wa, p) : 0

    // Sem leitura recente do relógio, "faltou" pode ser só o PC da fábrica desligado.
    if (!p.confiavel) return resposta({ erro: 'O relógio de ponto está sem leitura recente. Nada foi enviado.' }, 409)
    // No automático, dia sem nenhuma batida é folga geral (ex.: feriado local).
    if (acao === 'auto' && (!p.diaUtil || !p.batidasHoje)) return resposta({ pulado: 'sem expediente' })
    if (!conexao) return semConexao()

    const perguntas = querPergunta ? await perguntarAosAusentes(db, wa, config, p.iso, p.min, p.semBatida) : 0
    if (!querLista) return resposta({ perguntas, chegadas })

    const { data: destinos, error } = await db.from('rh_alerta_ponto_destinatarios').select('nome,numero').eq('ativo', true)
    if (error) throw new Error(error.message)
    if (!destinos?.length) return resposta({ erro: 'Nenhum número ativo para receber o alerta.', perguntas }, 422)

    const origem = acao === 'auto' ? 'auto' : 'manual'
    const resultados = []
    for (const d of destinos) {
      if (origem === 'auto') {
        const { count } = await db.from('rh_alerta_ponto_envios').select('id', { count: 'exact', head: true })
          .eq('data', p.iso).eq('numero', d.numero).eq('origem', 'auto').eq('status', 'erro')
        if ((count ?? 0) >= 3) continue
      }
      const { data: reserva } = await db.from('rh_alerta_ponto_envios')
        .insert({ data: p.iso, numero: d.numero, nome: d.nome, origem }).select('id').single()
      if (!reserva) continue // automático de hoje já enviado
      const { erro } = await enviar(wa, d.numero, p.texto)
      await db.from('rh_alerta_ponto_envios').update({ status: erro ? 'erro' : 'enviado', erro }).eq('id', reserva.id)
      resultados.push({ nome: d.nome, ok: !erro, erro })
    }
    return resposta({ resultados, perguntas })
  } catch (e) {
    console.error('rh-alerta-ponto', e)
    return resposta({ erro: 'Falha ao montar ou enviar.' }, 500)
  }
})
