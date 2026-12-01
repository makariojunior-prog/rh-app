import { createClient } from 'jsr:@supabase/supabase-js@2'
import { parseAFD } from './afd.js'

// Recebe as batidas do relógio de ponto enviadas pelo agente local (agente-ponto/ponto-agente.ps1),
// que roda num PC da rede da empresa e lê o AFD do iDClass.
//
// Autenticação: o agente não tem login no app. Ele envia o cabeçalho `x-agente-token`, cujo
// SHA-256 precisa estar em public.ponto_agente_tokens (ativo) — ou ser igual ao secret opcional
// PONTO_AGENTE_TOKEN. Publicar com verify_jwt = false:
//   supabase functions deploy ponto-ingest --no-verify-jwt
//
// Ações (body.acao):
//   'status' -> { ultimo_nsr }  (o agente pede o AFD a partir do NSR seguinte)
//   'afd'    -> grava as marcações do texto do AFD em batidas_ponto (NSR repetido é ignorado)
//   'erro'   -> registra a falha do agente (ex.: relógio inacessível) para o painel avisar o RH

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const EMPRESAS = new Set(['cantina', 'lumar'])
const MAX_AFD = 8 * 1024 * 1024 // 8 MB — um ano de batidas de uma empresa pequena cabe folgado

function iguais(x: string, y: string): boolean {
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i)
  return diff === 0
}

async function sha256Hex(t: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  const token = req.headers.get('x-agente-token') ?? ''
  let autorizado = false
  if (token.length >= 24) {
    const envTok = Deno.env.get('PONTO_AGENTE_TOKEN')
    if (envTok && envTok.length >= 24 && iguais(token, envTok)) autorizado = true
    else {
      const { data } = await admin.from('ponto_agente_tokens').select('token_sha256')
        .eq('token_sha256', await sha256Hex(token)).eq('ativo', true).maybeSingle()
      autorizado = !!data
    }
  }
  if (!autorizado) return json({ error: 'Token do agente inválido.' }, 401)

  const bruto = await req.text()
  if (bruto.length > MAX_AFD + 4096) return json({ error: 'Envio grande demais; mande em partes.' }, 413)
  let body: Record<string, unknown>
  try { body = JSON.parse(bruto) } catch { return json({ error: 'JSON inválido.' }, 400) }

  const acao = String(body.acao ?? '')
  const empresa_id = String(body.empresa_id ?? '')
  const rep = String(body.rep ?? '').trim().slice(0, 40)
  const versao = String(body.versao ?? '').slice(0, 20) || null
  if (!EMPRESAS.has(empresa_id)) return json({ error: 'empresa_id inválido.' }, 400)
  if (!/^[\w.-]{1,40}$/.test(rep)) return json({ error: 'rep inválido (use letras, números, ponto, hífen).' }, 400)

  const agora = new Date().toISOString()

  const ultimoNsr = async (): Promise<number> => {
    const { data, error } = await admin.from('batidas_ponto').select('nsr')
      .eq('rep', rep).order('nsr', { ascending: false }).limit(1)
    if (error) throw new Error(error.message)
    return data?.[0]?.nsr ?? 0
  }

  const registrarAgente = async (extra: Record<string, unknown>) => {
    const { error } = await admin.from('ponto_agentes').upsert(
      { empresa_id, rep, ultimo_contato: agora, versao, ...extra },
      { onConflict: 'empresa_id,rep' },
    )
    if (error) console.error('ponto_agentes:', error.message)
  }

  try {
    if (acao === 'status') {
      const nsr = await ultimoNsr()
      await registrarAgente({})
      return json({ ultimo_nsr: nsr })
    }

    if (acao === 'erro') {
      const mensagem = String(body.mensagem ?? 'Erro não informado').slice(0, 500)
      await registrarAgente({ ultimo_erro: mensagem, ultimo_erro_em: agora })
      return json({ ok: true })
    }

    if (acao === 'afd') {
      const afd = String(body.afd ?? '')
      if (afd.length > MAX_AFD) return json({ error: 'AFD grande demais; mande em partes.' }, 413)
      const marcacoes = parseAFD(afd)
      // Um relógio pode registrar gente das duas empresas: a empresa de cada batida vem do CPF do
      // colaborador (ativo primeiro); CPF desconhecido fica com a empresa do agente.
      const empresaPorCpf = new Map<string, string>()
      if (marcacoes.some((m) => m.cpf)) {
        const { data: colabs, error } = await admin.from('colaboradores').select('cpf, empresa_id, ativo')
        if (error) throw new Error(error.message)
        for (const c of (colabs ?? []).sort((a, b) => Number(a.ativo) - Number(b.ativo))) {
          const d = String(c.cpf ?? '').replace(/\D/g, '')
          if (d.length >= 9 && EMPRESAS.has(c.empresa_id)) empresaPorCpf.set(d.padStart(11, '0'), c.empresa_id)
        }
      }
      const linhas = marcacoes.map((m) => ({
        empresa_id: (m.cpf && empresaPorCpf.get(m.cpf)) || empresa_id, rep, nsr: m.nsr, tipo: m.tipo, layout: m.layout,
        data: m.data, hora: m.hora, data_hora: m.dataHora, cpf: m.cpf, pis: m.pis,
      }))
      let gravadas = 0
      for (let i = 0; i < linhas.length; i += 1000) {
        const lote = linhas.slice(i, i + 1000)
        const { data, error } = await admin.from('batidas_ponto')
          .upsert(lote, { onConflict: 'rep,nsr', ignoreDuplicates: true })
          .select('nsr')
        if (error) throw new Error(error.message)
        gravadas += data?.length ?? 0
      }
      const nsr = await ultimoNsr()
      const ultima = marcacoes.length ? marcacoes[marcacoes.length - 1].dataHora : undefined
      await registrarAgente({
        ultimo_nsr: nsr, ultimo_erro: null, ultimo_erro_em: null,
        ...(ultima ? { ultima_batida: ultima } : {}),
      })
      return json({ recebidas: marcacoes.length, gravadas, ultimo_nsr: nsr })
    }

    return json({ error: 'Ação desconhecida.' }, 400)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('ponto-ingest:', msg)
    return json({ error: 'Falha ao gravar: ' + msg }, 500)
  }
})
