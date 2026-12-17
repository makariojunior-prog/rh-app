// Regras das campanhas de vaga na Meta, definidas pelo RH (17/12/2026).
// Módulo puro: usado pela Edge Function e testado em scripts/campanha-regras.test.mjs.

// Pixel "Formulário Vagas" (compartilhado com as duas contas de anúncios): recebe o evento Lead do site de vagas
export const PIXEL_VAGAS = '1379390730611008'

export const LOCAL_VAGAS = { latitude: -16.7261, longitude: -49.2489, radius: 10, distance_unit: 'kilometer' }

export function htmlTemPixel(html) {
  return html.includes(PIXEL_VAGAS) && html.includes('fbevents.js')
}

// Público do conjunto: 10 km do local, só Facebook e Instagram (ficam de fora Audience Network,
// Threads, WhatsApp e Messenger). advantage_audience 0 impede a Meta de ampliar o público sozinha.
export function publicoVagas() {
  return {
    geo_locations: { custom_locations: [{ ...LOCAL_VAGAS }] },
    age_min: 18,
    age_max: 65,
    publisher_platforms: ['facebook', 'instagram'],
    targeting_automation: { advantage_audience: 0 },
  }
}

// Site com Pixel -> Leads; sem Pixel -> Tráfego. O RH ainda pode escolher Tráfego na tela.
export function objetivoVagas(temPixel, preferencia) {
  if (temPixel && preferencia !== 'cliques') {
    return {
      otimizar_para: 'candidaturas',
      objetivo: 'OUTCOME_LEADS',
      etiqueta: 'LEADS',
      optimization_goal: 'OFFSITE_CONVERSIONS',
      promoted_object: { pixel_id: PIXEL_VAGAS, custom_event_type: 'LEAD' },
    }
  }
  return {
    otimizar_para: 'cliques',
    objetivo: 'OUTCOME_TRAFFIC',
    etiqueta: 'TRAFEGO',
    optimization_goal: 'LINK_CLICKS',
    promoted_object: null,
  }
}

// ── Nomenclatura ─────────────────────────────────────────────────────────────
const numero = (n) => String(n).padStart(2, '0')

// Continua do maior número já usado na conta; campanhas antigas (sem número) também contam.
export function proximoNumero(nomes, antigasDoApp) {
  const usados = nomes.map((n) => Number(/^\s*\[(\d+)\]/.exec(n || '')?.[1] ?? 0))
  return Math.max(antigasDoApp, ...usados) + 1
}

export const nomeCampanha = (n, etiqueta, titulo) => `[${numero(n)}] [${etiqueta}] ${titulo}`

export const nomeConjunto = (n) => `[${numero(n)}] [Goiânia ${LOCAL_VAGAS.radius} km] [Aberto 18-65+]`

export const nomeAnuncio = (n, formato) => `[${numero(n)}] [Imagem ${formato === 'story' ? 'Story 9x16' : 'Feed 1x1'}]`
