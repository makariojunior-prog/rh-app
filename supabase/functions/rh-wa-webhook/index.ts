// deno-lint-ignore-file no-explicit-any
/**
 * Recebe pelo webhook do DigiSAC as mensagens do WhatsApp do RH e guarda a conversa com o colaborador.
 * URL no DigiSAC: .../functions/v1/rh-wa-webhook?s=<segredo rh_wa_webhook_secret do cofre>
 * Implante SEM verificação de JWT. Só grava a conexão do RH e números de colaboradores (ou de teste).
 * webhook.ts é cópia do leitor usado pelo Compras.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { extensaoDaMidia, formaDoPayload, lerEvento } from './webhook.ts'
import { agoraLocal, chaveTelefone, numeroParaEnvio } from '../rh-alerta-ponto/mensagem.js'

const resposta = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })

/** O token do DigiSAC só vai para o próprio DigiSAC. */
async function baixar(url: string, base: string, token: string): Promise<Uint8Array | null> {
  try {
    const alvo = new URL(url, base)
    if (alvo.protocol !== 'https:') return null
    const r = await fetch(alvo, { headers: alvo.origin === new URL(base).origin ? { Authorization: `Bearer ${token}` } : {} })
    if (!r.ok) return null
    const bytes = new Uint8Array(await r.arrayBuffer())
    return bytes.length > 0 && bytes.length <= 18 * 1024 * 1024 ? bytes : null
  } catch { return null }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return resposta({ erro: 'método não permitido' }, 405)
  const db: any = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: confere } = await db.rpc('rh_wa_webhook_confere', { p_segredo: new URL(req.url).searchParams.get('s') ?? '' })
  if (confere !== true) return resposta({ erro: 'não autorizado' }, 401)

  let payload: unknown
  try { payload = await req.json() } catch { return resposta({ ignorada: 'JSON inválido' }) }
  const evento = lerEvento(payload)
  if (!evento || evento.grupo) return resposta({ ignorada: 'não é mensagem individual nova' })

  const { data: config } = await db.from('rh_alerta_ponto_config').select('service_id').eq('id', true).single()
  if (!config?.service_id || evento.serviceId !== config.service_id) {
    if (!evento.serviceId) console.log('sem serviceId:', JSON.stringify(formaDoPayload(payload)))
    return resposta({ ignorada: 'outra conexão' })
  }

  const base = (Deno.env.get('COMPRAS_WA_DIGISAC_URL') ?? '').replace(/\/+$/, ''), token = Deno.env.get('COMPRAS_WA_DIGISAC_TOKEN') ?? ''
  let numero = evento.numero
  if (!chaveTelefone(numero) && evento.contactId && base && token) {
    try {
      const r = await fetch(`${base}/api/v1/contacts/${encodeURIComponent(evento.contactId)}`, { headers: { Authorization: `Bearer ${token}` } })
      if (r.ok) { const c = await r.json(); numero = c?.data?.number ?? c?.number ?? null }
    } catch { /* segue sem número */ }
  }
  const chave = chaveTelefone(numero)
  if (!chave) return resposta({ ignorada: 'sem número' })

  const { data: colabs, error } = await db.from('colaboradores').select('id,nome,telefone').eq('ativo', true)
  if (error) return resposta({ erro: 'falha ao ler' }, 500)
  const colab = colabs.find((c: any) => chaveTelefone(c.telefone) === chave)
  if (!colab) {
    const { data: testes } = await db.from('rh_wa_mensagens').select('numero').eq('origem', 'teste')
      .gte('criado_em', new Date(Date.now() - 2 * 86_400_000).toISOString())
    if (!(testes ?? []).some((m: any) => chaveTelefone(m.numero) === chave)) return resposta({ ignorada: 'número que não é de colaborador' })
  }
  const n = numeroParaEnvio(numero)!

  if (evento.deMim) {
    // A lista da gerência não é conversa; o que o próprio app mandou já está gravado.
    if (evento.texto.startsWith('*Ponto de hoje*')) return resposta({ ignorada: 'lista da gerência' })
    const { data: iguais } = await db.from('rh_wa_mensagens').select('id').eq('direcao', 'enviada').eq('texto', evento.texto)
      .in('numero', [n, evento.numero ?? n]).gte('criado_em', new Date(Date.now() - 10 * 60_000).toISOString()).limit(1)
    if (iguais?.length) return resposta({ ignorada: 'já registrada' })
  }

  const { data: gravada, error: erroGravar } = await db.from('rh_wa_mensagens').insert({
    colaborador_id: colab?.id ?? null, nome: colab?.nome ?? 'Teste', numero: n,
    direcao: evento.deMim ? 'enviada' : 'recebida', origem: 'conversa',
    tipo: evento.midia?.tipo ?? 'texto', texto: evento.texto.slice(0, 8000),
    id_externo: evento.idExterno, data: agoraLocal(new Date()).iso,
  }).select('id').single()
  if (erroGravar) return erroGravar.code === '23505' ? resposta({ ignorada: 'duplicada' }) : resposta({ erro: 'falha ao gravar' }, 500)

  const m = evento.midia
  if (m) {
    const bytes = m.url ? await baixar(m.url, base, token)
      : m.base64 ? Uint8Array.from(atob(m.base64.replace(/^data:[^,]+,/, '')), c => c.charCodeAt(0)) : null
    if (bytes) {
      const caminho = `${colab?.id ?? 'teste'}/${gravada.id}.${extensaoDaMidia(m.tipo, m.mimetype)}`
      const { error: erroArq } = await db.storage.from('rh-wa-midia').upload(caminho, bytes, { contentType: m.mimetype ?? undefined })
      if (!erroArq) await db.from('rh_wa_mensagens').update({ arquivo_path: caminho }).eq('id', gravada.id)
    } else console.log('mídia sem arquivo:', JSON.stringify(formaDoPayload(payload)))
  }
  return resposta({ ok: true })
})
