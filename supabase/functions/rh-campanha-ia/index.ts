// deno-lint-ignore-file no-explicit-any
import { createClient } from 'jsr:@supabase/supabase-js@2'
import {
  PIXEL_VAGAS, htmlTemPixel, publicoVagas, objetivoVagas,
  proximoNumero, nomeCampanha, nomeConjunto, nomeAnuncio,
} from './regras.mjs'

/**
 * Edge Function: rh-campanha-ia
 *
 * Gerencia a geração de criativo com IA (Gemini 3.8 Flash + Gemini Nano Banana 2.1) e a
 * publicação de campanhas de recrutamento no Meta Ads (contas Lumar Alimentos ou Cantina em Casa),
 * com registro na fila de comandos/auditoria do Marketing (mkt_comandos / mkt_auditoria) e
 * sincronização em mkt_campanhas.
 *
 * Ações (body.acao):
 *   - 'gerar_previa' -> gera os textos persuasivos do anúncio (headline, subheadline, badges,
 *                       legenda, titulo_link) via Gemini 3.8 Flash (Interactions API) e,
 *                       opcionalmente, gera uma foto de fundo ambiente sem texto via
 *                       Gemini Nano Banana 2.1 (gemini-nano-banana-2.1).
 *   - 'publicar'     -> recebe os dados aprovados + imagem final em base64 (PNG 1080x1080 renderizada
 *                       no Canvas do RH), grava no Storage, cria Campanha + Conjunto + Criativo +
 *                       Anúncio na Graph API da Meta (conta Cantina ou Lumar), registra em
 *                       mkt_comandos / mkt_auditoria e faz upsert em mkt_campanhas.
 *   - 'pausar'       -> pausa uma campanha publicada pelo RH na Meta API e atualiza o status.
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

// Contas e Páginas oficiais levantadas em docs/SETUP-META.md
const CONTAS_META: Record<'cantina' | 'lumar', {
  nome: string
  conta_id_externo: string
  pagina_id_externo: string
  empresa_id: string
  cor_primaria: string
}> = {
  cantina: {
    nome: 'Cantina em Casa - Cartão',
    conta_id_externo: '338176501855182',
    pagina_id_externo: '111645087198984',
    empresa_id: 'cantina',
    cor_primaria: '#E8560A',
  },
  lumar: {
    nome: 'Lumar Alimentos',
    conta_id_externo: '462816038169791',
    pagina_id_externo: '106182958374926',
    empresa_id: 'lumar',
    cor_primaria: '#28458E',
  },
}

// Confere se o site de vagas está com o Pixel; decide entre o objetivo Leads e Tráfego
async function siteTemPixel(): Promise<boolean> {
  try {
    const r = await fetch('https://vagas.cantinaemcasa.com/', { signal: AbortSignal.timeout(6000) })
    return r.ok && htmlTemPixel(await r.text())
  } catch {
    return false
  }
}

// Token de escrita da Meta para a conta (mesma ordem em publicar e pausar)
function resolverTokenMeta(contaKey: 'cantina' | 'lumar', credencialRef?: string | null): string {
  const sufixo = contaKey === 'lumar' ? '_LUMAR' : '_CANTINA'
  // trim: quem cola o token no painel costuma levar junto uma quebra de linha
  const ler = (nome?: string | null) => (nome ? Deno.env.get(nome)?.trim() : '') || ''
  return (
    ler(`META_ACCESS_TOKEN_ESCRITA${sufixo}`) ||
    ler('META_ACCESS_TOKEN_ESCRITA') ||
    ler(credencialRef) ||
    ler(`META_ACCESS_TOKEN${sufixo}`) ||
    ler('META_ACCESS_TOKEN') ||
    ''
  )
}

// UTMs dos anúncios do RH (url_tags do criativo): o site de vagas identifica a origem do candidato
function utmTagsRecrutamento(contaKey: 'cantina' | 'lumar', slugVaga: string, formato: 'feed' | 'story'): string {
  return new URLSearchParams({
    utm_source: 'meta',
    utm_medium: 'paid_social',
    utm_campaign: `rh-${contaKey}-${slugVaga}`,
    utm_content: formato,
    utm_id: '{{campaign.id}}',
  }).toString().replace(/%7B/gi, '{').replace(/%7D/gi, '}')
}

// Redige tokens de qualquer mensagem de erro antes de devolver ou salvar no banco
// Limita o texto sem cortar palavra ao meio (ex.: "...CARRO E MOT" -> "...CARRO E")
function cortarNaPalavra(texto: string, max: number): string {
  const t = texto.trim()
  if (t.length <= max) return t
  const corte = t.slice(0, max)
  const ultimoEspaco = corte.lastIndexOf(' ')
  return (ultimoEspaco > 0 ? corte.slice(0, ultimoEspaco) : corte).trim()
}

function redigirSegredos(msg: string, segredos: string[]): string {
  let out = msg.replace(/access_token=[^&\s"']+/gi, 'access_token=[REDACTED]')
  for (const s of segredos) {
    if (s && s.length >= 8) {
      out = out.split(s).join('[REDACTED]')
    }
  }
  return out
}

// Extrai o texto de uma resposta da Interactions API (v1beta/interactions)
function extrairOutputText(resJson: any): string | null {
  if (typeof resJson?.output_text === 'string' && resJson.output_text.trim()) {
    return resJson.output_text.trim()
  }
  const steps = Array.isArray(resJson?.steps) ? resJson.steps : []
  const textos: string[] = []
  for (const step of steps) {
    if (step?.type === 'model_output' && Array.isArray(step?.content)) {
      for (const item of step.content) {
        if (item?.type === 'text' && typeof item?.text === 'string') {
          textos.push(item.text)
        }
      }
    }
  }
  return textos.length ? textos.join('\n').trim() : null
}

// Extrai a imagem base64 de uma resposta da Interactions API (v1beta/interactions)
function extrairOutputImage(resJson: any): { data: string; mime_type: string } | null {
  if (resJson?.output_image?.data) {
    return {
      data: resJson.output_image.data,
      mime_type: resJson.output_image.mime_type || 'image/png',
    }
  }
  const steps = Array.isArray(resJson?.steps) ? resJson.steps : []
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    if (step?.type === 'model_output' && Array.isArray(step?.content)) {
      for (let j = step.content.length - 1; j >= 0; j--) {
        const item = step.content[j]
        if (item?.type === 'image' && typeof item?.data === 'string') {
          return {
            data: item.data,
            mime_type: item.mime_type || 'image/png',
          }
        }
      }
    }
  }
  return null
}

// Monta cópia padrão estruturada caso a chave de IA não esteja configurada ou falhe
function gerarCopyFallback(params: {
  conta: 'cantina' | 'lumar'
  vaga: string
  divulgar_salario: boolean
  salario_texto: string
  gratificacao_fixa: string
  gratificacoes_adicionais: string
  divulgar_beneficios: boolean
  beneficios: string[]
  divulgar_horario: boolean
  horario_texto: string
  divulgar_local: boolean
  local_texto: string
  requisitos_texto: string
  whatsapp_contato: string
  instagram_handle: string
  url_candidatura: string
}) {
  const nomeMarca = params.conta === 'lumar' ? 'Lumar Alimentos' : 'Cantina em Casa'

  // Requisitos (3 a 4 tópicos para a caixa marrom)
  const reqLinhas = params.requisitos_texto
    ? params.requisitos_texto.split(/\n|;/).map((s) => s.trim()).filter(Boolean)
    : []
  const requisitos_bullets = reqLinhas.length >= 2
    ? reqLinhas.slice(0, 4)
    : [
        `Experiência comprovada na função de ${params.vaga.toLowerCase()}`,
        `Conhecimento nas rotinas e boas práticas da área`,
        `Agilidade, organização e atenção aos detalhes`,
        `Capacidade de trabalhar em equipe`,
      ]

  // Remuneração (com suporte a **negrito**)
  const remuneracao_bullets: string[] = []
  if (params.divulgar_salario) {
    if (params.salario_texto) {
      remuneracao_bullets.push(`Salário: **${params.salario_texto}**`)
    }
    if (params.gratificacao_fixa) {
      remuneracao_bullets.push(`Gratificação fixa: **${params.gratificacao_fixa}**`)
    }
    if (params.gratificacoes_adicionais) {
      remuneracao_bullets.push(
        `Possibilidade de receber mais **${params.gratificacoes_adicionais} em gratificações adicionais**, conforme as regras e critérios estabelecidos pela empresa.`
      )
    }
    if (remuneracao_bullets.length === 0) {
      remuneracao_bullets.push(`**Salário compatível com o mercado** + pacote de gratificações CLT.`)
    }
  } else {
    remuneracao_bullets.push(`**Salário compatível com a função (CLT)** + possibilidade de gratificações por desempenho.`)
  }

  // Benefícios (com suporte a **negrito** no estilo oficial). Se o RH escolheu não divulgar,
  // a arte e a legenda saem sem o bloco (antes caíam na lista padrão mesmo assim).
  const beneficios_bullets = !params.divulgar_beneficios
    ? []
    : params.beneficios.length > 0
      ? params.beneficios
      : [
          `**Vale Alimentação de R$ 300,00**, concedido após o período de experiência, conforme critérios e regras da empresa;`,
          `**Vale-transporte**;`,
          `**Alimentação completa na empresa:** café da manhã, almoço e lanche da tarde.`,
        ]

  const linhasLegenda = [
    `🚀 VAGA DE EMPREGO: ${params.vaga.toUpperCase()}!`,
    ``,
    `Venha fazer parte da equipe ${nomeMarca} em ${params.local_texto || 'Goiânia - GO'}!`,
    ``,
    `📋 REQUISITOS:`,
    ...requisitos_bullets.map((r) => `• ${r.replace(/\*\*/g, '')}`),
    ``,
  ]
  if (params.divulgar_salario && remuneracao_bullets.length) {
    linhasLegenda.push(`💰 REMUNERAÇÃO:`)
    remuneracao_bullets.forEach((r) => linhasLegenda.push(`• ${r.replace(/\*\*/g, '')}`))
    linhasLegenda.push(``)
  }
  if (params.divulgar_beneficios && beneficios_bullets.length > 0) {
    linhasLegenda.push(`🎁 BENEFÍCIOS:`)
    beneficios_bullets.forEach((b) => linhasLegenda.push(`• ${b.replace(/\*\*/g, '')}`))
    linhasLegenda.push(``)
  }
  if (params.divulgar_horario && params.horario_texto) {
    linhasLegenda.push(`⏰ Horário: ${params.horario_texto}`)
  }
  if (params.whatsapp_contato) {
    linhasLegenda.push(`📲 Entre em contato: ${params.whatsapp_contato}`)
  }
  linhasLegenda.push(
    ``,
    `👉 Candidate-se também pelo link: ${params.url_candidatura}`
  )

  return {
    cargo_banner: params.vaga.toUpperCase(),
    requisitos_bullets,
    remuneracao_bullets,
    beneficios_bullets,
    horario_texto: params.divulgar_horario ? (params.horario_texto || 'Segunda à Sexta: 07:30 às 17:30') : '',
    whatsapp_contato: params.whatsapp_contato || '62 9 9330-9428',
    instagram_handle: params.instagram_handle || (params.conta === 'lumar' ? 'lumaralimentos' : 'cantina.em.casa'),
    titulo_link: `Vaga: ${params.vaga} — Envie seu currículo`,
    legenda: linhasLegenda.join('\n'),
    prompt_foto_funcao: `Close-up professional commercial photography of a ${params.vaga} in action in a clean Brazilian artisanal food bakery/kitchen workplace, warm natural lighting, shallow depth of field, high detail, no text, no logos`,
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Não autenticado.' }, 401)

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const anonKey     = Deno.env.get('SUPABASE_ANON_KEY')!

    // 1. Identifica o chamador e confirma que é membro ativo do RH
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user: caller } } = await callerClient.auth.getUser()
    if (!caller) return json({ error: 'Sessão inválida. Faça login novamente.' }, 401)

    const { data: isMember } = await callerClient.rpc('rh_is_member')
    if (!isMember) {
      return json({ error: 'Apenas membros autorizados do RH podem gerenciar campanhas.' }, 403)
    }
    // Publicar gasta verba de anúncio: exige a mesma liberação da tela (admin ou página
    // 'recrutamento'), não só ser membro do RH.
    const { data: perfil } = await callerClient
      .from('perfis').select('role, paginas').eq('id', caller.id).maybeSingle()
    const podeRecrutamento = perfil?.role === 'admin' ||
      (Array.isArray(perfil?.paginas) && perfil.paginas.includes('recrutamento'))
    if (!podeRecrutamento) {
      return json({ error: 'Seu acesso não inclui o módulo de Recrutamento.' }, 403)
    }

    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object') return json({ error: 'Corpo inválido.' }, 400)
    const acao = String((body as Record<string, unknown>).acao ?? '')

    const admin = createClient(supabaseUrl, serviceKey)

    // ── AÇÃO 1: GERAR PRÉVIA COM IA (TEXTO ESTRUTURADO + FOTO DA FUNÇÃO) ────────
    if (acao === 'gerar_previa') {
      const b = body as Record<string, any>
      const conta: 'cantina' | 'lumar' = b.conta_anuncio === 'lumar' ? 'lumar' : 'cantina'
      const vaga = String(b.vaga ?? '').trim()
      if (!vaga) return json({ error: 'Informe o nome da vaga para gerar a prévia.' }, 400)
      const urlCandidatura = new URL('https://vagas.cantinaemcasa.com/')
      urlCandidatura.searchParams.set('e', conta)
      urlCandidatura.searchParams.set('vaga', vaga)
      const linkCandidatura = urlCandidatura.toString()

      const divulgar_salario         = Boolean(b.divulgar_salario)
      const salario_texto            = String(b.salario_texto ?? '').trim()
      const gratificacao_fixa        = String(b.gratificacao_fixa ?? '').trim()
      const gratificacoes_adicionais = String(b.gratificacoes_adicionais ?? '').trim()
      const divulgar_beneficios      = Boolean(b.divulgar_beneficios)
      const beneficios               = Array.isArray(b.beneficios) ? b.beneficios.map(String).filter(Boolean) : []
      const divulgar_horario         = Boolean(b.divulgar_horario)
      const horario_texto            = String(b.horario_texto ?? 'Segunda à Sexta: 07:30 às 17:30').trim()
      const divulgar_local           = Boolean(b.divulgar_local)
      const local_texto              = String(b.local_texto ?? 'Goiânia - GO').trim()
      const requisitos_texto         = String(b.requisitos_texto ?? '').trim()
      const observacoes_ia           = String(b.observacoes_ia ?? '').trim()
      const whatsapp_contato         = String(b.whatsapp_contato ?? '62 9 9330-9428').trim()
      const instagram_handle         = String(b.instagram_handle ?? (conta === 'lumar' ? 'lumaralimentos' : 'cantina.em.casa')).trim()
      const gerar_foto_ia            = Boolean(b.gerar_foto_ia)
      // Modo ajuste: a IA recebe a arte atual (com as edições do RH) e altera só o que foi pedido
      const ajuste_ia                = String(b.ajuste_ia ?? '').trim().slice(0, 1000)
      const copyAtualRaw             = (b.copy_atual && typeof b.copy_atual === 'object') ? b.copy_atual : null
      const modoAjuste               = Boolean(ajuste_ia && copyAtualRaw)

      const geminiKey =
        Deno.env.get('RH_GEMINI_API_KEY') ??
        Deno.env.get('GEMINI_API_KEY') ??
        Deno.env.get('GOOGLE_API_KEY') ??
        Deno.env.get('COMPRAS_WA_GEMINI_API_KEY') ??
        ''

      const fallback = gerarCopyFallback({
        conta,
        vaga,
        divulgar_salario,
        salario_texto,
        gratificacao_fixa,
        gratificacoes_adicionais,
        divulgar_beneficios,
        beneficios,
        divulgar_horario,
        horario_texto,
        divulgar_local,
        local_texto,
        requisitos_texto,
        whatsapp_contato,
        instagram_handle,
        url_candidatura: linkCandidatura,
      })

      const listaTexto = (v: unknown) => Array.isArray(v) ? v.map(String).filter((s) => s.trim()) : []
      const copyAtual = copyAtualRaw ? {
        cargo_banner: String(copyAtualRaw.cargo_banner ?? ''),
        requisitos_bullets: listaTexto(copyAtualRaw.requisitos_bullets),
        remuneracao_bullets: listaTexto(copyAtualRaw.remuneracao_bullets),
        beneficios_bullets: listaTexto(copyAtualRaw.beneficios_bullets),
        titulo_link: String(copyAtualRaw.titulo_link ?? ''),
        legenda: String(copyAtualRaw.legenda ?? ''),
        prompt_foto_funcao: String(copyAtualRaw.prompt_foto_funcao ?? ''),
      } : null
      // No ajuste, o que a IA não devolver fica como o RH deixou (não volta ao template)
      const base: typeof fallback = modoAjuste && copyAtual
        ? {
            ...fallback,
            ...Object.fromEntries(Object.entries(copyAtual).filter(([, v]) => Array.isArray(v) ? v.length : String(v).trim())),
          }
        : fallback

      let copy = { ...base }
      let usouIA = false
      let avisoIA: string | null = null

      if (geminiKey) {
        try {
          const nomeMarca = conta === 'lumar' ? 'Lumar Alimentos (indústria e distribuição de alimentos)' : 'Cantina em Casa (panificação, confeitaria e gastronomia)'
          const promptTexto = [
            `Você é um especialista em recrutamento e seleção da empresa ${nomeMarca}, localizada em ${local_texto || 'Goiânia - GO'}.`,
            `Estamos gerando a arte oficial de "VAGA DE EMPREGO" para Feed (1:1) e Story (9:16) do Instagram/Facebook seguindo nosso layout padrão.`,
            ``,
            `DADOS INFORMADOS PELO RH:`,
            `- Cargo/Vaga: ${vaga}`,
            divulgar_salario
              ? `- Remuneração a divulgar: Salário base=${salario_texto || 'não informado'} | Gratificação fixa=${gratificacao_fixa || 'não informada'} | Gratificações adicionais=${gratificacoes_adicionais || 'não informada'}`
              : `- Remuneração: NÃO expor valores numéricos (indicar salário compatível com a função + pacote CLT).`,
            !divulgar_beneficios
              ? `- Benefícios: NÃO divulgar. Devolva "beneficios_bullets" como lista vazia e não cite benefícios na legenda.`
              : beneficios.length
                ? `- Benefícios selecionados: ${beneficios.join(' | ')}`
                : `- Benefícios: usar lista padrão da empresa.`,
            divulgar_horario
              ? `- Horário de trabalho: ${horario_texto}`
              : `- Horário: NÃO divulgar (não cite horário na legenda).`,
            requisitos_texto ? `- Requisitos informados pelo RH: ${requisitos_texto}` : `- Requisitos: elabore 4 tópicos objetivos e profissionais típicos para a função de ${vaga}.`,
            observacoes_ia ? `- Instruções adicionais do recrutador: ${observacoes_ia}` : ``,
            ``,
            `Regras para o JSON de saída:`,
            `1. "cargo_banner": nome do cargo em MAIÚSCULAS para a faixa branca principal (ex: "PADEIRO", "AUXILIAR DE COZINHA", até 40 caracteres; cargos longos são quebrados em 2 linhas pela arte, então NUNCA corte nem abrevie palavras, mantenha o nome completo informado pelo RH).`,
            `2. "requisitos_bullets": lista com 3 ou 4 tópicos curtos e diretos de requisitos do cargo (ex: ["Experiência comprovada na função de padeiro", "Conhecimento em preparo de produtos de panificação em geral.", "Agilidade, organização e atenção aos detalhes", "Capacidade de trabalhar em equipe"]). Sem marcador "•" no início.`,
            `3. "remuneracao_bullets": lista de 1 a 3 tópicos para o bloco REMUNERAÇÃO. Use **negrito** (dois asteriscos) nos valores e palavras-chave importantes, exatamente neste estilo:`,
            `   - "Salário: **R$ 2.670,00**"`,
            `   - "Gratificação fixa: **R$ 350,00**"`,
            `   - "Possibilidade de receber mais **R$ 450,00 em gratificações adicionais**, conforme as regras e critérios estabelecidos pela empresa."`,
            `   Respeite rigorosamente os valores passados pelo RH (se divulgar_salario=false, coloque apenas 1 frase elegante sem valores numéricos).`,
            `4. "beneficios_bullets": lista de 2 a 4 tópicos para o bloco BENEFÍCIOS, usando **negrito** nos termos principais, no mesmo padrão:`,
            `   - "**Vale Alimentação de R$ 300,00**, concedido após o período de experiência, conforme critérios e regras da empresa;"`,
            `   - "**Vale-transporte**;"`,
            `   - "**Alimentação completa na empresa:** café da manhã, almoço e lanche da tarde."`,
            `5. "titulo_link": título curto do anúncio no Meta Ads (ex: "Vaga: ${vaga} — Candidate-se").`,
            `6. "legenda": legenda completa e persuasiva para o post do Instagram e Facebook, contendo os dados da vaga, WhatsApp (${whatsapp_contato}) e o link exato ${linkCandidatura}.`,
            `7. "prompt_foto_funcao": descrição detalhada em INGLÊS para gerar uma fotografia ilustrativa da função "${vaga}" (foco nas mãos/profissional executando a atividade típica do cargo, ex: padeiro segurando pão artesanal rústico em mesa de madeira, cozinheiro preparando prato, motorista/estoquista em operação limpa; iluminação quente e apetitosa, estilo fotografia publicitária, SEM nenhum texto ou logotipo).`,
            ...(modoAjuste && copyAtual ? [
              ``,
              `MODO AJUSTE — a arte já existe e o RH pode tê-la editado à mão. Esta é a versão ATUAL (JSON):`,
              JSON.stringify(copyAtual),
              ``,
              `PEDIDO DE AJUSTE DO RECRUTADOR: ${ajuste_ia}`,
              ``,
              `Aplique SOMENTE o que foi pedido. Todos os campos que o pedido não menciona devem voltar EXATAMENTE iguais à versão atual (mesmo texto, mesma ordem, mesmo **negrito**).`,
              `Continue respeitando as regras acima (limites de tópicos, valores do RH, o que não deve ser divulgado). Se o pedido entrar em conflito com elas, siga as regras.`,
              `Se o pedido for sobre a foto/imagem, reescreva "prompt_foto_funcao" de acordo; caso contrário, mantenha-o igual.`,
            ] : []),
          ].filter(Boolean).join('\n')

          const schema = {
            type: 'object',
            properties: {
              cargo_banner: { type: 'string' },
              requisitos_bullets: { type: 'array', items: { type: 'string' } },
              remuneracao_bullets: { type: 'array', items: { type: 'string' } },
              beneficios_bullets: { type: 'array', items: { type: 'string' } },
              titulo_link: { type: 'string' },
              legenda: { type: 'string' },
              prompt_foto_funcao: { type: 'string' },
            },
            required: [
              'cargo_banner',
              'requisitos_bullets',
              'remuneracao_bullets',
              'beneficios_bullets',
              'titulo_link',
              'legenda',
              'prompt_foto_funcao',
            ],
          }

          const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiKey,
            },
            body: JSON.stringify({
              model: 'gemini-3.8-flash',
              input: promptTexto,
              store: false,
              response_format: [
                {
                  type: 'text',
                  mime_type: 'application/json',
                  schema,
                },
              ],
            }),
          })

          if (resp.ok) {
            const data = await resp.json()
            const rawText = extrairOutputText(data)
            if (rawText) {
              const parsed = JSON.parse(rawText)
              copy = {
                cargo_banner: cortarNaPalavra(String(parsed.cargo_banner || base.cargo_banner).toUpperCase(), 48),
                requisitos_bullets: Array.isArray(parsed.requisitos_bullets) && parsed.requisitos_bullets.length
                  ? parsed.requisitos_bullets.map(String).slice(0, 4)
                  : base.requisitos_bullets,
                remuneracao_bullets: Array.isArray(parsed.remuneracao_bullets) && parsed.remuneracao_bullets.length
                  ? parsed.remuneracao_bullets.map(String).slice(0, 4)
                  : base.remuneracao_bullets,
                beneficios_bullets: !divulgar_beneficios
                  ? []
                  : Array.isArray(parsed.beneficios_bullets) && parsed.beneficios_bullets.length
                    ? parsed.beneficios_bullets.map(String).slice(0, 5)
                    : base.beneficios_bullets,
                horario_texto: base.horario_texto,
                whatsapp_contato: whatsapp_contato || base.whatsapp_contato,
                instagram_handle: instagram_handle || base.instagram_handle,
                titulo_link: String(parsed.titulo_link || base.titulo_link).slice(0, 65),
                legenda: String(parsed.legenda || base.legenda),
                prompt_foto_funcao: String(parsed.prompt_foto_funcao || base.prompt_foto_funcao),
              }
              usouIA = true
            }
          } else {
            const errTxt = await resp.text().catch(() => '')
            avisoIA = `IA de texto indisponível (${resp.status}); usamos o modelo oficial estruturado. Detalhe: ${redigirSegredos(errTxt.slice(0, 140), [geminiKey])}`
          }
        } catch (err) {
          avisoIA = `IA de texto falhou (${redigirSegredos(String(err), [geminiKey])}); usamos o modelo oficial estruturado.`
        }
      } else {
        avisoIA = 'Chave RH_GEMINI_API_KEY não encontrada nos secrets; prévia montada com o template oficial da empresa.'
      }

      // No ajuste, devolver o template no lugar da arte editada apagaria o trabalho do RH: melhor falhar
      if (modoAjuste && !usouIA) {
        return json({ error: `A IA não conseguiu aplicar o ajuste agora. A arte atual foi mantida. ${avisoIA ?? ''}`.trim() }, 502)
      }

      // Gera a fotografia ilustrativa da função (quadro superior direito) via Gemini Nano Banana 2.1
      let imagem_funcao_base64: string | null = null
      let imagem_funcao_mime = 'image/png'
      if (gerar_foto_ia && geminiKey) {
        try {
          const promptImg = `${copy.prompt_foto_funcao}. High quality commercial photography, warm natural lighting, shallow depth of field, strictly NO text, NO words, NO letters, NO watermarks.`
          const imgResp = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiKey,
            },
            body: JSON.stringify({
              model: 'gemini-nano-banana-2.1',
              input: [{ type: 'text', text: promptImg }],
              store: false,
            }),
          })
          if (imgResp.ok) {
            const imgData = await imgResp.json()
            const imgObj = extrairOutputImage(imgData)
            if (imgObj) {
              imagem_funcao_base64 = imgObj.data
              imagem_funcao_mime = imgObj.mime_type
            }
          } else {
            const errImg = await imgResp.text().catch(() => '')
            avisoIA = (avisoIA ? avisoIA + ' | ' : '') + `Foto da função por IA não gerada (${imgResp.status}: ${redigirSegredos(errImg.slice(0, 100), [geminiKey])}).`
          }
        } catch (err) {
          avisoIA = (avisoIA ? avisoIA + ' | ' : '') + `Falha ao gerar foto da função: ${redigirSegredos(String(err), [geminiKey])}`
        }
      }

      return json({
        ok: true,
        usou_ia: usouIA,
        aviso_ia: avisoIA,
        copy,
        imagem_funcao_base64,
        imagem_funcao_mime,
      })
    }

    // ── AÇÃO 2: APROVAR E PUBLICAR CAMPANHA NA META ADS (FEED 1:1 + STORY 9:16) ──
    if (acao === 'publicar') {
      const b = body as Record<string, any>
      const contaKey: 'cantina' | 'lumar' = b.conta_anuncio === 'lumar' ? 'lumar' : 'cantina'
      const contaCfg = CONTAS_META[contaKey]

      const vaga            = String(b.vaga ?? '').trim()
      const dias_duracao    = Math.max(1, Math.min(90, Math.round(Number(b.dias_duracao) || 7)))
      const orcamento_total = Number(b.orcamento_total) || 0
      const urlCandidatura  = new URL('https://vagas.cantinaemcasa.com/')
      urlCandidatura.searchParams.set('e', contaKey)
      if (vaga) urlCandidatura.searchParams.set('vaga', vaga)
      const url_destino     = urlCandidatura.toString()
      const imagem_feed_b64 = String(b.imagem_feed_base64 || b.imagem_base64 || '').replace(/^data:image\/\w+;base64,/, '').trim()
      const imagem_story_b64 = String(b.imagem_story_base64 || '').replace(/^data:image\/\w+;base64,/, '').trim()
      const ia_copy         = (b.ia_copy && typeof b.ia_copy === 'object') ? b.ia_copy : {}

      if (!vaga) return json({ error: 'Informe a vaga da campanha.' }, 400)
      // A Meta recusa conjuntos abaixo de ~R$ 5,13/dia; R$ 6/dia dá margem para a variação dela
      const orcamentoMinimo = Math.max(10, 6 * dias_duracao)
      if (orcamento_total < orcamentoMinimo) {
        return json({ error: `Gasto total mínimo para ${dias_duracao} dia(s): R$ ${orcamentoMinimo.toFixed(2).replace('.', ',')} (R$ 6,00 por dia, exigência da Meta).` }, 400)
      }
      if (!imagem_feed_b64) return json({ error: 'A imagem do criativo de Feed não foi enviada.' }, 400)

      const temPixel = await siteTemPixel()
      const { otimizar_para, objetivo: objetivoMeta, etiqueta, optimization_goal, promoted_object } =
        objetivoVagas(temPixel, b.otimizar_para)

      // Conta no Marketing: usada na numeração e em mkt_comandos / mkt_campanhas
      const { data: mktConta } = await admin
        .from('mkt_contas')
        .select('id, credencial_ref, moeda')
        .eq('plataforma', 'meta')
        .eq('id_externo', contaCfg.conta_id_externo)
        .maybeSingle()

      // Nome: [número] [objetivo] título. O título mantém "Vaga de Emprego", que
      // rh_campanhas_recrutamento usa para reconhecer campanhas de recrutamento.
      const [doMarketing, doRh] = await Promise.all([
        mktConta?.id
          ? admin.from('mkt_campanhas').select('nome, origem').eq('conta_id', mktConta.id)
          : Promise.resolve({ data: [], error: null }),
        admin.from('rh_campanhas_criadas').select('nome_campanha').eq('conta_anuncio', contaKey),
      ])
      if (doMarketing.error || doRh.error) {
        return json({ error: 'Não foi possível numerar a campanha. Tente publicar de novo.' }, 500)
      }
      const numeroCampanha = proximoNumero(
        [
          ...(doMarketing.data ?? []).map((c: any) => c.nome),
          ...(doRh.data ?? []).map((c: any) => c.nome_campanha),
        ],
        (doMarketing.data ?? []).filter((c: any) => c.origem === 'app' && /vaga/i.test(c.nome ?? '')).length,
      )
      const nomeMarca = contaKey === 'lumar' ? 'Lumar Alimentos' : 'Cantina em Casa'
      const nome_campanha = nomeCampanha(numeroCampanha, etiqueta, `Vaga de Emprego — ${vaga} (${nomeMarca})`)

      const agora = new Date()
      const dataInicio = b.data_inicio ? new Date(b.data_inicio) : agora
      const dataFim = new Date(dataInicio.getTime() + dias_duracao * 86400 * 1000)

      const slugVaga = vaga.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30)
      const ts = Date.now()

      // 1. Salva os PNGs de Feed (1080x1080) e Story (1080x1920) no bucket 'rh-documentos'
      const decodeB64 = (b64: string) => {
        const binStr = atob(b64)
        const bytes = new Uint8Array(binStr.length)
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i)
        return bytes
      }

      const nomeArqFeed = `campanhas-rh/${contaKey}_${ts}_${slugVaga}_feed.png`
      const { error: upFeedErr } = await admin.storage
        .from('rh-documentos')
        .upload(nomeArqFeed, decodeB64(imagem_feed_b64), { contentType: 'image/png', upsert: true })
      const criativo_url = upFeedErr ? null : nomeArqFeed

      let criativo_story_url: string | null = null
      if (imagem_story_b64) {
        const nomeArqStory = `campanhas-rh/${contaKey}_${ts}_${slugVaga}_story.png`
        const { error: upStoryErr } = await admin.storage
          .from('rh-documentos')
          .upload(nomeArqStory, decodeB64(imagem_story_b64), { contentType: 'image/png', upsert: true })
        if (!upStoryErr) criativo_story_url = nomeArqStory
      }

      // 2. Insere o registro em rh_campanhas_criadas com status 'publicando'
      const registroBase: Record<string, any> = {
        empresa_id: String(b.empresa_id || 'cantina'),
        conta_anuncio: contaKey,
        conta_id_externo: contaCfg.conta_id_externo,
        pagina_id_externo: contaCfg.pagina_id_externo,
        nome_campanha,
        vaga,
        funcao_id: b.funcao_id || null,
        divulgar_salario: Boolean(b.divulgar_salario),
        salario_texto: b.salario_texto ? String(b.salario_texto) : null,
        divulgar_beneficios: Boolean(b.divulgar_beneficios),
        beneficios: Array.isArray(b.beneficios) ? b.beneficios.map(String) : [],
        divulgar_horario: Boolean(b.divulgar_horario),
        horario_texto: b.horario_texto ? String(b.horario_texto) : null,
        divulgar_local: Boolean(b.divulgar_local),
        local_texto: b.local_texto ? String(b.local_texto) : 'Goiânia - GO',
        requisitos_texto: b.requisitos_texto ? String(b.requisitos_texto) : null,
        observacoes_ia: b.observacoes_ia ? String(b.observacoes_ia) : null,
        dias_duracao,
        orcamento_total,
        data_inicio: dataInicio.toISOString(),
        data_fim: dataFim.toISOString(),
        url_destino,
        ia_copy,
        criativo_url,
        criativo_story_url,
        status: 'publicando',
        criado_por: caller.id,
        criado_por_email: caller.email ?? null,
        aprovado_em: agora.toISOString(),
        atualizado_em: agora.toISOString(),
      }

      const { data: campRh, error: insErr } = await admin
        .from('rh_campanhas_criadas')
        .insert(registroBase)
        .select('*')
        .single()
      if (insErr || !campRh) {
        return json({ error: 'Falha ao registrar campanha no banco: ' + (insErr?.message ?? 'erro') }, 500)
      }

      // 3. Registra o comando na fila do Marketing
      const metaToken = resolverTokenMeta(contaKey, mktConta?.credencial_ref)

      const graphVersion = Deno.env.get('META_GRAPH_VERSION') || 'v23.0'

      let comandoId: string | null = null
      if (mktConta?.id) {
        const { data: cmd } = await admin
          .from('mkt_comandos')
          .insert({
            conta_id: mktConta.id,
            entidade_tipo: 'campanha',
            acao: 'criar',
            payload: {
              origem_modulo: 'rh_recrutamento',
              rh_campanha_id: campRh.id,
              nome_campanha,
              vaga,
              formatos: ['feed_1x1', 'story_9x16'],
              otimizar_para,
              dias_duracao,
              orcamento_total,
              data_inicio: dataInicio.toISOString(),
              data_fim: dataFim.toISOString(),
              url_destino,
              pagina_id: contaCfg.pagina_id_externo,
              ia_copy,
            },
            status: 'executando',
            solicitado_por: caller.id,
            aprovado_por: caller.id,
            aprovado_em: agora.toISOString(),
          })
          .select('id')
          .single()
        comandoId = cmd?.id ?? null
      }

      if (!metaToken) {
        const msgErro =
          'Token da Meta (META_ACCESS_TOKEN_ESCRITA / META_ACCESS_TOKEN) ainda não configurado nos Secrets do Supabase. A campanha e as duas artes aprovadas (Feed e Story) foram salvas no RH e na fila de Marketing para publicação assim que o token for inserido.'
        await admin
          .from('rh_campanhas_criadas')
          .update({
            status: 'erro',
            mkt_comando_id: comandoId,
            erro_detalhe: msgErro,
            atualizado_em: new Date().toISOString(),
          })
          .eq('id', campRh.id)

        if (comandoId) {
          await admin
            .from('mkt_comandos')
            .update({ status: 'falhou', erro: msgErro })
            .eq('id', comandoId)
        }

        return json({
          ok: false,
          salvo_rascunho: true,
          campanha: { ...campRh, status: 'erro', erro_detalhe: msgErro },
          error: msgErro,
        }, 200)
      }

      // 4. Publicação passo a passo na Graph API da Meta (Feed + Story)
      const actId = `act_${contaCfg.conta_id_externo}`
      const baseUrl = `https://graph.facebook.com/${graphVersion}/${actId}`

      const postMeta = async (edge: string, params: Record<string, string>) => {
        const bodyForm = new URLSearchParams({ ...params, access_token: metaToken })
        const r = await fetch(`${baseUrl}/${edge}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: bodyForm.toString(),
        })
        const j = await r.json().catch(() => ({}))
        if (!r.ok || j?.error) {
          const erro = j?.error
          const detalhe = erro?.error_user_msg || erro?.message || JSON.stringify(j)
          const codigo = erro?.code != null
            ? ` (código ${erro.code}${erro.error_subcode != null ? `/${erro.error_subcode}` : ''})`
            : ''
          const semAcessoConta = edge === 'adimages' &&
            (Number(erro?.code) === 100 || /unsupported post request/i.test(String(detalhe)))
          const dica = semAcessoConta
            ? ` A resposta pode indicar ID de conta incorreto ou falta de acesso do token à conta ${contaCfg.conta_id_externo}; confirme o ativo atribuído e a permissão ads_management no Meta Business.`
            : ''
          throw new Error(`Meta API (${edge}, act_${contaCfg.conta_id_externo})${codigo}: ${redigirSegredos(String(detalhe), [metaToken])}${dica}`)
        }
        return j
      }

      // Ajuste direto num objeto da Meta (campanha), fora do /act_
      const atualizarObjetoMeta = async (objectId: string, params: Record<string, string>) => {
        const r = await fetch(`https://graph.facebook.com/${graphVersion}/${objectId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ ...params, access_token: metaToken }).toString(),
        })
        const j = await r.json().catch(() => ({}))
        if (!r.ok || j?.error) {
          const detalhe = j?.error?.error_user_msg || j?.error?.message || JSON.stringify(j)
          throw new Error(`Meta API (${objectId}): ${redigirSegredos(String(detalhe), [metaToken])}`)
        }
        return j
      }

      // A campanha nasce PAUSADA e só é ativada depois que conjunto, criativos e anúncios
      // existem: uma falha no meio não deixa nada veiculando nem gastando.
      let campaignId = ''
      try {
        // Passo 4.1: Upload da imagem de Feed 1:1 (/adimages)
        const imgFeedRes = await postMeta('adimages', { bytes: imagem_feed_b64 })
        const feedMap = imgFeedRes?.images || {}
        const feedKey = Object.keys(feedMap)[0]
        const imageHashFeed: string | undefined = feedMap[feedKey]?.hash
        if (!imageHashFeed) {
          throw new Error('Meta API não retornou o hash da imagem de Feed.')
        }

        // Passo 4.1b: Upload da imagem de Story 9:16 (/adimages)
        let imageHashStory: string | null = null
        const avisos: string[] = []
        if (!temPixel && b.otimizar_para !== 'cliques') {
          avisos.push('Pixel não encontrado no site de vagas: campanha criada com objetivo de Tráfego.')
        }
        if (imagem_story_b64) {
          try {
            const imgStoryRes = await postMeta('adimages', { bytes: imagem_story_b64 })
            const storyMap = imgStoryRes?.images || {}
            const storyKey = Object.keys(storyMap)[0]
            imageHashStory = storyMap[storyKey]?.hash ?? null
            if (!imageHashStory) avisos.push('Meta não retornou o hash da imagem de Story; só o anúncio de Feed foi criado.')
          } catch (eStory) {
            imageHashStory = null
            avisos.push(`Imagem de Story não enviada; só o anúncio de Feed foi criado. ${redigirSegredos(String(eStory), [metaToken])}`)
          }
        }

        // Passo 4.2: Criar a Campanha (/campaigns), sem categoria de anúncio especial (regra do RH).
        // Com a categoria EMPLOYMENT a Meta não aceitaria o raio de 10 km.
        const campRes = await postMeta('campaigns', {
          name: nome_campanha,
          objective: objetivoMeta,
          status: 'PAUSED',
          special_ad_categories: JSON.stringify([]),
          // Orçamento fica no conjunto; a Meta passou a exigir o campo explícito (inclusive na v23)
          is_adset_budget_sharing_enabled: 'false',
        })
        campaignId = String(campRes.id)

        // Passo 4.3: Criar Conjunto de Anúncios (/adsets): 10 km do local, Facebook e Instagram
        const lifetimeBudgetCents = String(Math.round(orcamento_total * 100))
        const adsetRes = await postMeta('adsets', {
          name: nomeConjunto(1),
          campaign_id: campaignId,
          billing_event: 'IMPRESSIONS',
          optimization_goal,
          ...(promoted_object ? { promoted_object: JSON.stringify(promoted_object) } : {}),
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          lifetime_budget: lifetimeBudgetCents,
          start_time: dataInicio.toISOString(),
          end_time: dataFim.toISOString(),
          targeting: JSON.stringify(publicoVagas()),
          destination_type: 'WEBSITE',
          status: 'ACTIVE',
        })
        const adsetId = String(adsetRes.id)

        // Passo 4.4: Criar Criativo e Anúncio de FEED (1:1)
        const legendaFinal = String(ia_copy.legenda || `Estamos contratando: ${vaga}! Candidate-se pelo link.`)
        const tituloLink = String(ia_copy.titulo_link || `Vaga: ${vaga} — Envie seu currículo`)
        const subtituloLink = String(ia_copy.horario_texto || 'Cadastro rápido pelo formulário')

        const objectStorySpecFeed = {
          page_id: contaCfg.pagina_id_externo,
          link_data: {
            image_hash: imageHashFeed,
            link: url_destino,
            message: legendaFinal,
            name: tituloLink,
            description: subtituloLink,
            call_to_action: {
              type: 'APPLY_NOW',
              value: { link: url_destino },
            },
          },
        }

        const creativeFeedRes = await postMeta('adcreatives', {
          name: nomeAnuncio(1, 'feed'),
          object_story_spec: JSON.stringify(objectStorySpecFeed),
          url_tags: utmTagsRecrutamento(contaKey, slugVaga, 'feed'),
        })
        const creativeId = String(creativeFeedRes.id)

        // Pixel "Formulário Vagas" selecionado no anúncio, também quando o objetivo é Tráfego
        const trackingSpecs = JSON.stringify([{ 'action.type': ['offsite_conversion'], fb_pixel: [PIXEL_VAGAS] }])

        const adFeedRes = await postMeta('ads', {
          name: nomeAnuncio(1, 'feed'),
          tracking_specs: trackingSpecs,
          adset_id: adsetId,
          creative: JSON.stringify({ creative_id: creativeId }),
          status: 'ACTIVE',
        })
        const adId = String(adFeedRes.id)

        // Passo 4.5: Criar Criativo e Anúncio dedicado de STORY (9:16) no mesmo Conjunto
        let creativeStoryId: string | null = null
        let adStoryId: string | null = null
        if (imageHashStory) {
          try {
            const objectStorySpecStory = {
              page_id: contaCfg.pagina_id_externo,
              link_data: {
                image_hash: imageHashStory,
                link: url_destino,
                message: legendaFinal,
                name: tituloLink,
                description: subtituloLink,
                call_to_action: {
                  type: 'APPLY_NOW',
                  value: { link: url_destino },
                },
              },
            }
            const creativeStoryRes = await postMeta('adcreatives', {
              name: nomeAnuncio(2, 'story'),
              object_story_spec: JSON.stringify(objectStorySpecStory),
              url_tags: utmTagsRecrutamento(contaKey, slugVaga, 'story'),
            })
            creativeStoryId = String(creativeStoryRes.id)

            const adStoryRes = await postMeta('ads', {
              name: nomeAnuncio(2, 'story'),
              tracking_specs: trackingSpecs,
              adset_id: adsetId,
              creative: JSON.stringify({ creative_id: creativeStoryId }),
              status: 'ACTIVE',
            })
            adStoryId = String(adStoryRes.id)
          } catch (eStoryAd) {
            // Se falhar apenas o 2º anúncio, o anúncio principal já está ativo
            avisos.push(`Anúncio de Story não criado; o de Feed está ativo. ${redigirSegredos(String(eStoryAd), [metaToken])}`)
          }
        }

        // Passo 4.6: tudo criado — ativa a campanha
        await atualizarObjetoMeta(campaignId, { status: 'ACTIVE' })

        // Passo 5: Atualiza rh_campanhas_criadas como 'ativa'
        const { data: campAtualizada } = await admin
          .from('rh_campanhas_criadas')
          .update({
            status: 'ativa',
            meta_image_hash: imageHashFeed,
            meta_image_hash_story: imageHashStory,
            meta_campaign_id: campaignId,
            meta_adset_id: adsetId,
            meta_creative_id: creativeId,
            meta_ad_id: adId,
            mkt_comando_id: comandoId,
            erro_detalhe: avisos.length ? `Aviso: ${avisos.join(' | ')}` : null,
            publicado_em: new Date().toISOString(),
            atualizado_em: new Date().toISOString(),
          })
          .eq('id', campRh.id)
          .select('*')
          .single()

        // Passo 6: Espelha imediatamente em mkt_campanhas, mkt_comandos e mkt_auditoria
        if (mktConta?.id) {
          await admin.from('mkt_campanhas').upsert(
            {
              conta_id: mktConta.id,
              id_externo: campaignId,
              nome: nome_campanha,
              objetivo: objetivoMeta,
              status: 'ativa',
              status_efetivo: 'ACTIVE',
              orcamento_total,
              inicio: dataInicio.toISOString(),
              fim: dataFim.toISOString(),
              origem: 'app',
              payload: {
                id: campaignId,
                name: nome_campanha,
                objective: objetivoMeta,
                status: 'ACTIVE',
                effective_status: 'ACTIVE',
                lifetime_budget: lifetimeBudgetCents,
                start_time: dataInicio.toISOString(),
                stop_time: dataFim.toISOString(),
                rh_campanha_id: campRh.id,
                formatos: ['feed_1x1', 'story_9x16'],
                ad_feed_id: adId,
                ad_story_id: adStoryId,
              },
              sincronizada_em: new Date().toISOString(),
            },
            { onConflict: 'conta_id,id_externo' }
          )

          if (comandoId) {
            await admin
              .from('mkt_comandos')
              .update({
                entidade_id_externo: campaignId,
                status: 'aplicado',
                executado_em: new Date().toISOString(),
                resposta_externa: {
                  campaign_id: campaignId,
                  adset_id: adsetId,
                  creative_feed_id: creativeId,
                  ad_feed_id: adId,
                  creative_story_id: creativeStoryId,
                  ad_story_id: adStoryId,
                  image_hash_feed: imageHashFeed,
                  image_hash_story: imageHashStory,
                },
              })
              .eq('id', comandoId)
          }

          await admin.from('mkt_auditoria').insert({
            usuario_id: caller.id,
            conta_id: mktConta.id,
            comando_id: comandoId,
            acao: 'criar_campanha_rh',
            entidade_tipo: 'campanha',
            entidade_id_externo: campaignId,
            antes: null,
            depois: {
              nome_campanha,
              vaga,
              orcamento_total,
              dias_duracao,
              campaign_id: campaignId,
              adset_id: adsetId,
              ad_feed_id: adId,
              ad_story_id: adStoryId,
            },
            origem: 'app',
          })
        }

        return json({
          ok: true,
          campanha: campAtualizada,
        })
      } catch (errMeta) {
        let msgLimpa = redigirSegredos(String(errMeta), [metaToken])
        // Remove a campanha incompleta (estava pausada) para não sobrar lixo na conta.
        if (campaignId) {
          try {
            await atualizarObjetoMeta(campaignId, { status: 'DELETED' })
          } catch (eDel) {
            msgLimpa += ` | Campanha ${campaignId} ficou pausada na Meta e não pôde ser excluída: ${redigirSegredos(String(eDel), [metaToken])}`
          }
        }
        await admin
          .from('rh_campanhas_criadas')
          .update({
            status: 'erro',
            mkt_comando_id: comandoId,
            erro_detalhe: msgLimpa,
            atualizado_em: new Date().toISOString(),
          })
          .eq('id', campRh.id)

        if (comandoId) {
          await admin
            .from('mkt_comandos')
            .update({
              status: 'falhou',
              executado_em: new Date().toISOString(),
              erro: msgLimpa,
            })
            .eq('id', comandoId)
        }

        return json({
          ok: false,
          salvo_rascunho: true,
          campanha: { ...campRh, status: 'erro', erro_detalhe: msgLimpa },
          error: msgLimpa,
        }, 200)
      }
    }

    // ── AÇÃO 3: PAUSAR CAMPANHA PUBLICADA ────────────────────────────────────────
    if (acao === 'pausar') {
      const id = String((body as Record<string, unknown>).id ?? '')
      if (!id) return json({ error: 'Informe o ID da campanha.' }, 400)

      const { data: camp } = await admin
        .from('rh_campanhas_criadas')
        .select('*')
        .eq('id', id)
        .single()
      if (!camp) return json({ error: 'Campanha não encontrada.' }, 404)

      const contaKey: 'cantina' | 'lumar' = camp.conta_anuncio === 'lumar' ? 'lumar' : 'cantina'
      const { data: mktContaP } = await admin
        .from('mkt_contas').select('credencial_ref')
        .eq('plataforma', 'meta').eq('id_externo', camp.conta_id_externo).maybeSingle()
      const metaToken = resolverTokenMeta(contaKey, mktContaP?.credencial_ref)
      if (camp.meta_campaign_id && !metaToken) {
        return json({ error: 'Token da Meta não configurado: não foi possível pausar a campanha na Meta.' }, 500)
      }
      const graphVersion = Deno.env.get('META_GRAPH_VERSION') || 'v23.0'

      if (camp.meta_campaign_id && metaToken) {
        const bodyForm = new URLSearchParams({ status: 'PAUSED', access_token: metaToken })
        const r = await fetch(`https://graph.facebook.com/${graphVersion}/${camp.meta_campaign_id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: bodyForm.toString(),
        })
        if (!r.ok) {
          const txt = await r.text().catch(() => '')
          return json({ error: `Falha ao pausar na Meta: ${redigirSegredos(txt.slice(0, 200), [metaToken])}` }, 502)
        }
      }

      await admin
        .from('rh_campanhas_criadas')
        .update({ status: 'pausada', atualizado_em: new Date().toISOString() })
        .eq('id', id)

      if (camp.meta_campaign_id) {
        await admin
          .from('mkt_campanhas')
          .update({ status: 'pausada', status_efetivo: 'PAUSED', atualizado_em: new Date().toISOString() })
          .eq('id_externo', camp.meta_campaign_id)
      }

      return json({ ok: true })
    }

    // ── AÇÕES 5 e 6: ESTADO E AJUSTE DE UMA CAMPANHA NO AR (orçamento, duração, reativar) ──
    if (acao === 'estado' || acao === 'ajustar' || acao === 'redefinir') {
      const b = body as Record<string, any>
      const id = String(b.id ?? '')
      if (!id) return json({ error: 'Informe o ID da campanha.' }, 400)
      const { data: camp } = await admin.from('rh_campanhas_criadas').select('*').eq('id', id).maybeSingle()
      if (!camp) return json({ error: 'Campanha não encontrada.' }, 404)
      if (!camp.meta_campaign_id || !camp.meta_adset_id) {
        return json({ error: 'Esta campanha não foi publicada na Meta; não há o que ajustar.' }, 400)
      }

      const contaKey: 'cantina' | 'lumar' = camp.conta_anuncio === 'lumar' ? 'lumar' : 'cantina'
      const { data: mktContaA } = await admin
        .from('mkt_contas').select('id, credencial_ref')
        .eq('plataforma', 'meta').eq('id_externo', camp.conta_id_externo).maybeSingle()
      const metaToken = resolverTokenMeta(contaKey, mktContaA?.credencial_ref)
      if (!metaToken) return json({ error: 'Token da Meta não configurado.' }, 500)
      const graphVersion = Deno.env.get('META_GRAPH_VERSION') || 'v23.0'

      const chamarMeta = async (path: string, params?: Record<string, string>) => {
        const r = params
          ? await fetch(`https://graph.facebook.com/${graphVersion}/${path}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ ...params, access_token: metaToken }).toString(),
            })
          : await fetch(`https://graph.facebook.com/${graphVersion}/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(metaToken)}`)
        const j = await r.json().catch(() => ({}))
        if (!r.ok || j?.error) {
          const e = j?.error
          // 613: a Meta aceita uma alteração por conjunto a cada 30 s
          if (Number(e?.code) === 613) throw new Error('A Meta limita alterações seguidas na mesma campanha. Aguarde 30 segundos e tente de novo.')
          const detalhe = e?.error_user_msg || e?.message || JSON.stringify(j)
          throw new Error(redigirSegredos(String(detalhe).slice(0, 300), [metaToken]))
        }
        return j
      }

      try {
        const conj = await chamarMeta(`${camp.meta_adset_id}?fields=lifetime_budget,budget_remaining,end_time,status,effective_status`)
        const cmp = await chamarMeta(`${camp.meta_campaign_id}?fields=status,effective_status`)
        const agora = Date.now()
        const fimAtual = conj.end_time ? new Date(conj.end_time).getTime() : new Date(camp.data_fim).getTime()
        const encerrada = fimAtual <= agora
        const estadoMeta = {
          orcamento_total: Number(conj.lifetime_budget) / 100,
          orcamento_restante: Number(conj.budget_remaining) / 100,
          termina_em: new Date(fimAtual).toISOString(),
          encerrada,
          status_campanha: cmp.status,
          status_conjunto: conj.status,
          efetivo_campanha: cmp.effective_status,
          efetivo_conjunto: conj.effective_status,
        }
        if (acao === 'estado') return json({ ok: true, estado: estadoMeta })

        // ── redefinir: quanto gastar daqui pra frente e por quantos dias a partir de agora (aumenta ou diminui)
        // ── ajustar: somar orçamento/dias (mantido para telas abertas antes da mudança) ──
        const redefinir = acao === 'redefinir'
        const gastar = redefinir ? Math.max(0, Math.round((Number(b.gastar) || 0) * 100) / 100) : 0
        const adicionarOrcamento = redefinir ? 0 : Math.max(0, Number(b.adicionar_orcamento) || 0)
        const dias = Math.max(0, Math.min(90, Math.round(Number(redefinir ? b.dias : b.adicionar_dias) || 0)))
        const mudaValor = gastar > 0 || adicionarOrcamento > 0
        const reativar = Boolean(b.reativar)
        if (!mudaValor && dias === 0 && !reativar) {
          return json({ error: 'Informe o valor ou os dias, ou marque para reativar.' }, 400)
        }
        if (encerrada && dias === 0) {
          return json({ error: 'A campanha já terminou: informe por quantos dias ela deve rodar a partir de agora.' }, 400)
        }

        // redefinir e campanha encerrada contam os dias a partir de agora; somar conta da data final atual
        const novoFim = dias > 0 ? new Date((redefinir || encerrada ? agora : fimAtual) + dias * 86400000) : new Date(fimAtual)
        const diasRestantes = Math.max(0, (novoFim.getTime() - agora) / 86400000)
        const restanteDepois = gastar > 0 ? gastar : estadoMeta.orcamento_restante + adicionarOrcamento
        const jaGasto = Math.max(0, estadoMeta.orcamento_total - estadoMeta.orcamento_restante)
        const totalMeta = mudaValor ? Math.round((jaGasto + restanteDepois) * 100) / 100 : estadoMeta.orcamento_total
        const minimoRestante = Math.round(6 * diasRestantes * 100) / 100
        if (diasRestantes > 0 && restanteDepois < minimoRestante) {
          return json({
            error: `Para ${Math.ceil(diasRestantes)} dia(s) o valor a gastar precisa ser de pelo menos R$ ${minimoRestante.toFixed(2).replace('.', ',')} (R$ 6,00 por dia, exigência da Meta).`,
          }, 400)
        }

        // Uma única alteração no conjunto (a Meta barra alterações seguidas); a campanha é outro objeto
        const paramsConjunto: Record<string, string> = {}
        if (mudaValor) paramsConjunto.lifetime_budget = String(Math.round(totalMeta * 100))
        if (dias > 0) paramsConjunto.end_time = novoFim.toISOString()
        if (reativar) paramsConjunto.status = 'ACTIVE'
        if (Object.keys(paramsConjunto).length) await chamarMeta(camp.meta_adset_id, paramsConjunto)
        if (reativar) await chamarMeta(camp.meta_campaign_id, { status: 'ACTIVE' })

        const novoOrcamento = !mudaValor ? Number(camp.orcamento_total) : redefinir ? totalMeta : Number(camp.orcamento_total) + adicionarOrcamento
        const fimFinal = novoFim
        const diasTotais = Math.max(1, Math.ceil((fimFinal.getTime() - new Date(camp.data_inicio).getTime()) / 86400000))
        const { data: campAtualizada } = await admin.from('rh_campanhas_criadas').update({
          orcamento_total: novoOrcamento,
          data_fim: fimFinal.toISOString(),
          dias_duracao: diasTotais,
          // Sem reativar, uma campanha pausada continua pausada
          status: reativar ? 'ativa' : camp.status,
          erro_detalhe: null,
          atualizado_em: new Date().toISOString(),
        }).eq('id', id).select('*').single()

        await admin.from('mkt_campanhas').update({
          orcamento_total: novoOrcamento,
          fim: fimFinal.toISOString(),
          ...(reativar ? { status: 'ativa', status_efetivo: 'ACTIVE' } : {}),
          atualizado_em: new Date().toISOString(),
        }).eq('id_externo', camp.meta_campaign_id)

        if (mktContaA?.id) {
          await admin.from('mkt_auditoria').insert({
            usuario_id: caller.id,
            conta_id: mktContaA.id,
            comando_id: camp.mkt_comando_id ?? null,
            acao: 'ajustar_campanha_rh',
            entidade_tipo: 'campanha',
            entidade_id_externo: camp.meta_campaign_id,
            antes: { orcamento_total: Number(camp.orcamento_total), data_fim: camp.data_fim, encerrada },
            depois: { orcamento_total: novoOrcamento, data_fim: fimFinal.toISOString(), ...(redefinir ? { gastar, dias } : { adicionar_orcamento: adicionarOrcamento, adicionar_dias: dias }), reativar },
            origem: 'app',
          })
        }
        return json({ ok: true, campanha: campAtualizada })
      } catch (err) {
        return json({ error: redigirSegredos(String((err as Error)?.message ?? err), [metaToken]) }, 502)
      }
    }

    // ── AÇÃO 4: EXCLUIR CAMPANHA (na Meta, se publicada, e do histórico do RH) ────
    if (acao === 'excluir') {
      const id = String((body as Record<string, unknown>).id ?? '')
      if (!id) return json({ error: 'Informe o ID da campanha.' }, 400)

      const { data: camp } = await admin
        .from('rh_campanhas_criadas')
        .select('*')
        .eq('id', id)
        .single()
      if (!camp) return json({ error: 'Campanha não encontrada.' }, 404)
      // 'publicando' há menos de 10 min ainda pode estar no meio da criação na Meta
      const idadeMs = Date.now() - new Date(camp.atualizado_em || camp.criado_em || 0).getTime()
      if (camp.status === 'publicando' && idadeMs < 10 * 60 * 1000) {
        return json({ error: 'A campanha ainda está sendo publicada. Aguarde alguns minutos e tente de novo.' }, 409)
      }

      const contaKey: 'cantina' | 'lumar' = camp.conta_anuncio === 'lumar' ? 'lumar' : 'cantina'
      const { data: mktContaE } = await admin
        .from('mkt_contas').select('id, credencial_ref')
        .eq('plataforma', 'meta').eq('id_externo', camp.conta_id_externo).maybeSingle()

      // Publicada: exclui na Meta antes (para de veicular e de gastar); o histórico de gasto continua na Meta
      if (camp.meta_campaign_id) {
        const metaToken = resolverTokenMeta(contaKey, mktContaE?.credencial_ref)
        if (!metaToken) {
          return json({ error: 'Token da Meta não configurado: não foi possível excluir a campanha na Meta.' }, 500)
        }
        const graphVersion = Deno.env.get('META_GRAPH_VERSION') || 'v23.0'
        const r = await fetch(`https://graph.facebook.com/${graphVersion}/${camp.meta_campaign_id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ status: 'DELETED', access_token: metaToken }).toString(),
        })
        const j = await r.json().catch(() => ({}))
        // Já excluída direto no Gerenciador de Anúncios (objeto inexistente): segue com a exclusão no RH
        const jaNaoExiste = Number(j?.error?.code) === 100 && Number(j?.error?.error_subcode) === 33
        if ((!r.ok || j?.error) && !jaNaoExiste) {
          const detalhe = j?.error?.error_user_msg || j?.error?.message || JSON.stringify(j)
          return json({ error: `Falha ao excluir na Meta: ${redigirSegredos(String(detalhe).slice(0, 300), [metaToken])}` }, 502)
        }

        await admin
          .from('mkt_campanhas')
          .update({ status: 'removida', status_efetivo: 'DELETED', atualizado_em: new Date().toISOString() })
          .eq('id_externo', camp.meta_campaign_id)
      }

      if (mktContaE?.id) {
        await admin.from('mkt_auditoria').insert({
          usuario_id: caller.id,
          conta_id: mktContaE.id,
          comando_id: camp.mkt_comando_id ?? null,
          acao: 'excluir_campanha_rh',
          entidade_tipo: 'campanha',
          entidade_id_externo: camp.meta_campaign_id ?? null,
          antes: {
            rh_campanha_id: camp.id,
            nome_campanha: camp.nome_campanha,
            vaga: camp.vaga,
            status: camp.status,
            orcamento_total: camp.orcamento_total,
          },
          depois: null,
          origem: 'app',
        })
      }

      const arquivos = [camp.criativo_url, camp.criativo_story_url].filter(Boolean) as string[]
      if (arquivos.length) await admin.storage.from('rh-documentos').remove(arquivos)

      const { error: delErr } = await admin.from('rh_campanhas_criadas').delete().eq('id', id)
      if (delErr) return json({ error: 'Falha ao excluir do histórico: ' + delErr.message }, 500)

      return json({ ok: true, excluida_na_meta: Boolean(camp.meta_campaign_id) })
    }

    return json({ error: 'Ação inválida.' }, 400)
  } catch (err) {
    return json({ error: String(err) }, 500)
  }
})
