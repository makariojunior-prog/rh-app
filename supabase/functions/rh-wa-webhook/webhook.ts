/**
 * Leitura tolerante do webhook de mensagens do DigiSAC. O formato exato não está na documentação
 * pública, então aceita as variações conhecidas (evento embrulhado em `data` ou não, número em
 * `contact`, arquivo em `file`) e devolve null quando não reconhece uma mensagem.
 * Funções puras: sem Deno, sem Supabase.
 */

export type TipoMidia = 'audio' | 'imagem' | 'documento'

export interface EventoMensagem {
  idExterno: string
  numero: string | null
  texto: string
  /** Mensagem enviada por nós (pelo celular, pelo app ou por robô): não é resposta do fornecedor. */
  deMim: boolean
  /** Mensagem de grupo: não é resposta de fornecedor. */
  grupo: boolean
  /** Conexão do DigiSAC que recebeu a mensagem (para ignorar as de outros setores). */
  serviceId: string | null
  /** Contato do DigiSAC, para buscar o número quando o evento não o traz. */
  contactId: string | null
  midia: { tipo: TipoMidia; url: string | null; base64: string | null; mimetype: string | null; nome: string | null } | null
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const texto = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : null)

export const soDigitos = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')

/** Texto comparável entre o que registramos à mão e o que o DigiSAC devolve (espaços, caixa, acentos). */
export function textoComparavel(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** Primeiro valor de texto encontrado nos caminhos indicados. */
function achar(o: Obj | null, ...caminhos: string[]): string | null {
  for (const caminho of caminhos) {
    let atual: unknown = o
    for (const parte of caminho.split('.')) atual = obj(atual)?.[parte]
    const t = texto(atual)
    if (t) return t
  }
  return null
}

function tipoDaMidia(tipo: string | null, mimetype: string | null): TipoMidia | null {
  const t = (tipo ?? '').toLowerCase()
  const m = (mimetype ?? '').toLowerCase()
  if (t === 'audio' || t === 'ptt' || t === 'voice' || m.startsWith('audio/')) return 'audio'
  if (t === 'image' || t === 'imagem' || t === 'sticker' || m.startsWith('image/')) return 'imagem'
  if (t === 'document' || t === 'documento' || t === 'file' || m === 'application/pdf') return 'documento'
  return null
}

/** Evento que não é de mensagem nova (atualização de status, chamado, contato…) é ignorado. */
function eventoDeMensagemNova(evento: string | null): boolean {
  if (!evento) return true
  const e = evento.toLowerCase()
  if (!e.includes('message')) return false
  return !/(update|updated|delete|deleted|ack|status|read)/.test(e)
}

export function lerEvento(payload: unknown): EventoMensagem | null {
  const raiz = obj(payload)
  if (!raiz) return null
  if (!eventoDeMensagemNova(achar(raiz, 'event', 'type', 'eventName'))) return null

  const dados = obj(raiz.data) ?? raiz
  const msg = obj(dados.message) ?? dados
  const idExterno = achar(msg, 'id', 'messageId', 'key.id') ?? achar(dados, 'id', 'messageId')
  if (!idExterno) return null

  const arquivo = obj(msg.file) ?? obj(msg.media) ?? obj(msg.attachment)
  const mimetype = achar(arquivo, 'mimetype', 'mimeType', 'type') ?? achar(msg, 'mimetype', 'mimeType')
  const tipo = tipoDaMidia(achar(msg, 'type', 'messageType'), mimetype)
  const url = achar(arquivo, 'url', 'fileUrl', 'link') ?? achar(msg, 'fileUrl', 'mediaUrl')
  const base64 = achar(arquivo, 'base64', 'data')
  const midia = tipo && (url || base64)
    ? { tipo, url, base64, mimetype, nome: achar(arquivo, 'name', 'fileName', 'filename') }
    : tipo ? { tipo, url: null, base64: null, mimetype, nome: null } : null

  const contato = obj(msg.contact) ?? obj(dados.contact)
  const chatId = achar(msg, 'chatId', 'from', 'remoteJid', 'key.remoteJid') ?? achar(dados, 'chatId', 'from')
  const numero = achar(contato, 'data.number', 'number', 'phone', 'data.phone', 'idFromService')
    ?? achar(msg, 'number', 'phone')
    ?? (chatId && !chatId.includes('@g.us') ? chatId : null)
    ?? achar(dados, 'number', 'from', 'phone')

  const deMim = [msg.isFromMe, msg.fromMe, msg.fromMe === undefined ? dados.isFromMe : undefined, obj(msg.key)?.fromMe]
    .some(v => v === true || v === 'true')

  return {
    idExterno,
    numero: numero ? soDigitos(numero.replace(/@.*/, '')) || null : null,
    texto: achar(msg, 'text', 'body', 'caption', 'conversation') ?? '',
    deMim,
    grupo: msg.isGroup === true || msg.isGroup === 'true' || (chatId ?? '').includes('@g.us'),
    serviceId: achar(msg, 'serviceId') ?? achar(dados, 'serviceId') ?? achar(raiz, 'serviceId'),
    contactId: achar(msg, 'contactId') ?? achar(contato, 'id') ?? achar(dados, 'contactId'),
    midia,
  }
}

/** Extensão do arquivo guardado, pelo tipo de mídia. */
export function extensaoDaMidia(tipo: TipoMidia, mimetype: string | null): string {
  const m = (mimetype ?? '').toLowerCase()
  if (m.includes('ogg')) return 'ogg'
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3'
  if (m.includes('mp4') || m.includes('m4a')) return 'm4a'
  if (m.includes('wav')) return 'wav'
  if (m.includes('png')) return 'png'
  if (m.includes('webp')) return 'webp'
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg'
  if (m.includes('pdf')) return 'pdf'
  return tipo === 'audio' ? 'ogg' : tipo === 'imagem' ? 'jpg' : 'bin'
}

/** Comparação do segredo sem pressa nem atalho (evita descobrir o segredo pelo tempo de resposta). */
export function segredoConfere(recebido: string | null, esperado: string | null | undefined): boolean {
  if (!recebido || !esperado || recebido.length !== esperado.length) return false
  let diferenca = 0
  for (let i = 0; i < esperado.length; i++) diferenca |= recebido.charCodeAt(i) ^ esperado.charCodeAt(i)
  return diferenca === 0
}

/**
 * Estrutura do payload sem os valores (só nomes de campos e tipos), para diagnosticar um formato novo
 * nos registros da função sem gravar dados de ninguém. Limita profundidade e quantidade de campos.
 */
export function formaDoPayload(valor: unknown, profundidade = 0): unknown {
  if (valor === null) return 'null'
  if (Array.isArray(valor)) return valor.length ? [formaDoPayload(valor[0], profundidade + 1)] : []
  if (typeof valor === 'object') {
    if (profundidade >= 4) return 'object'
    return Object.fromEntries(Object.entries(valor as Record<string, unknown>).slice(0, 40).map(([k, v]) => [k, formaDoPayload(v, profundidade + 1)]))
  }
  return typeof valor
}
