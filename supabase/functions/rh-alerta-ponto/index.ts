// deno-lint-ignore-file no-explicit-any
/**
 * Envia por WhatsApp (conexão DigiSAC do Compras) a lista de faltantes e atrasados do dia.
 * Ações: 'previa' (só monta o texto), 'enviar' (manda agora) e 'auto' (agendador pg_cron).
 * Implante SEM verificação de JWT: exige o segredo do cofre (x-cron-secret) ou login de administrador.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { calcularFeriadosBR, pvCpf, pvEscalaPorColab, pvLeituraConfiavel, pvMontarPainel, pvNorm } from './painel.js'
import { agoraLocal, montarMensagem, naJanela } from './mensagem.js'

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
  for (const emp of [...new Set((agentes ?? []).map((a: any) => a.empresa_id))] as string[]) {
    const [colabs, batidas, registros, atestados, ferias] = await Promise.all([
      todas(() => db.from('colaboradores').select('nome,cpf,jornada,admissao,dispensado_ponto').eq('empresa_id', emp).eq('ativo', true).order('id')),
      todas(() => db.from('batidas_ponto').select('cpf,pis,hora').eq('empresa_id', emp).eq('data', iso).order('id')),
      todas(() => db.from('registros_ponto').select('colaborador_nome,data,previsto_e1,previsto_s1,previsto_e2,previsto_s2').eq('empresa_id', emp).gte('data', desde).lt('data', iso).order('id')),
      todas(() => db.from('atestados').select('colaborador_nome,periodo').eq('empresa_id', emp).lte('inicio', iso).gte('fim', iso).order('id')),
      todas(() => db.from('ferias').select('nome').eq('empresa_id', emp).not('status', 'in', '(cancelado,nao_gozado)').lte('gozo_inicio', iso).gte('gozo_fim', iso).order('id')),
    ])
    batidasHoje += batidas.length
    const dispensados = new Set(colabs.filter(c => c.dispensado_ponto).map(c => pvCpf(c.cpf)).filter(Boolean))
    const { linhas } = pvMontarPainel({
      iso, ehHoje: true, agoraMin: min, feriadosSet,
      colabs: colabs.filter(c => !c.dispensado_ponto && (!c.admissao || c.admissao <= iso)),
      batidas: batidas.filter(b => !dispensados.has(pvCpf(b.cpf))),
      escalas: pvEscalaPorColab(registros), ausencias: ausenciasDoDia(atestados, ferias, iso),
    })
    if (linhas.length) empresas.push({ nome: NOMES[emp] ?? emp, linhas })
  }
  return {
    iso, min,
    texto: montarMensagem({ iso, hora, empresas }),
    confiavel: pvLeituraConfiavel(agentes, instante.getTime()),
    diaUtil: new Date(iso + 'T12:00:00').getDay() !== 0 && !feriadosSet.has(iso),
    batidasHoje,
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return resposta({ erro: 'método não permitido' }, 405)
  const url = Deno.env.get('SUPABASE_URL')!
  const db: any = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

  const segredo = req.headers.get('x-cron-secret')
  let autorizado = false
  if (segredo) {
    const { data } = await db.rpc('rh_alerta_cron_confere', { p_segredo: segredo })
    autorizado = data === true
  } else {
    const doUsuario: any = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } }, auth: { persistSession: false },
    })
    const { data } = await doUsuario.rpc('rh_is_admin')
    autorizado = data === true
  }
  if (!autorizado) return resposta({ erro: 'Só administradores podem usar o alerta de ponto.' }, 401)

  let acao = ''
  try { acao = (await req.json())?.acao ?? '' } catch { /* corpo vazio */ }
  if (!['previa', 'enviar', 'auto'].includes(acao)) return resposta({ erro: 'Pedido inválido.' }, 400)

  const base = Deno.env.get('COMPRAS_WA_DIGISAC_URL'), token = Deno.env.get('COMPRAS_WA_DIGISAC_TOKEN'), serviceId = Deno.env.get('COMPRAS_WA_DIGISAC_SERVICE_ID')
  const conexao = !!(base && token && serviceId)

  try {
    if (acao === 'auto') {
      const { data: config } = await db.from('rh_alerta_ponto_config').select('envio_automatico,horario').eq('id', true).single()
      if (!config?.envio_automatico || !naJanela(config.horario, agoraLocal(new Date()).min)) return resposta({ pulado: 'fora do horário' })
    }
    const p = await painelDoDia(db, new Date())
    if (acao === 'previa') return resposta({ texto: p.texto, confiavel: p.confiavel, conexao })

    // Sem leitura recente do relógio, "faltou" pode ser só o PC da fábrica desligado.
    if (!p.confiavel) return resposta({ erro: 'O relógio de ponto está sem leitura recente. Nada foi enviado.' }, 409)
    // No automático, dia sem nenhuma batida é folga geral (ex.: feriado local).
    if (acao === 'auto' && (!p.diaUtil || !p.batidasHoje)) return resposta({ pulado: 'sem expediente' })
    if (!conexao) return resposta({ erro: 'A conexão com o DigiSAC não está configurada no servidor.' }, 503)

    const { data: destinos, error } = await db.from('rh_alerta_ponto_destinatarios').select('nome,numero').eq('ativo', true)
    if (error) throw new Error(error.message)
    if (!destinos?.length) return resposta({ erro: 'Nenhum número ativo para receber o alerta.' }, 422)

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
      let erro: string | null = null
      try {
        const r = await fetch(`${base!.replace(/\/+$/, '')}/api/v1/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: p.texto, number: d.numero, serviceId, origin: 'bot', dontOpenticket: true }),
          signal: AbortSignal.timeout(20000),
        })
        if (!r.ok) erro = `DigiSAC recusou (${r.status}) ${(await r.text()).slice(0, 200)}`
      } catch { erro = 'Não foi possível falar com o DigiSAC.' }
      await db.from('rh_alerta_ponto_envios').update({ status: erro ? 'erro' : 'enviado', erro }).eq('id', reserva.id)
      resultados.push({ nome: d.nome, ok: !erro, erro })
    }
    return resposta({ resultados })
  } catch (e) {
    console.error('rh-alerta-ponto', e)
    return resposta({ erro: 'Falha ao montar ou enviar o alerta.' }, 500)
  }
})
