import { db } from '../lib/database.js'

const TTL_MS = 2 * 60 * 1000
const MAX_SESIONES = 100
const MARCA = 'confirmas regalar todo tu harem a'

const SESIONES = (globalThis.__giveHaremSesiones = globalThis.__giveHaremSesiones || new Map())
const procesando = new Set()

const resolver = (jid, participants = []) => {
  if (!jid || !jid.endsWith('@lid')) return jid
  const p = participants.find(x => x.id === jid || x.lid === jid)
  return [p?.phoneNumber, p?.jid].find(x => x && x.endsWith('@s.whatsapp.net')) || jid
}

function limpiarSesiones() {
  const ahora = Date.now()
  for (const [id, s] of SESIONES) {
    if (s.expira < ahora) SESIONES.delete(id)
  }
  while (SESIONES.size > MAX_SESIONES) {
    SESIONES.delete(SESIONES.keys().next().value)
  }
}

async function obtenerHarem(owner) {
  const res = await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [owner])
  const personajes = (res.rows || []).map(p => ({ id: p.id, valor: Number(p.value) || 0 }))
  return { personajes, total: personajes.reduce((suma, p) => suma + p.valor, 0) }
}

const nombreDe = async (m, conn) => m.pushName || await conn.getName(m.sender).catch(() => '') || m.sender.split('@')[0]

function buscarSesion(m) {
  const q = m.quoted
  if (!q) return { texto: '', id: null, sesion: null }
  limpiarSesiones()

  const citadoId = q.id || q.key?.id || m.message?.extendedTextMessage?.contextInfo?.stanzaId
  const texto = [q.text, q.caption, q.msg?.caption].find(t => typeof t === 'string' && t) || ''

  if (citadoId && SESIONES.has(citadoId)) return { texto, id: citadoId, sesion: SESIONES.get(citadoId) }

  if (texto.includes(MARCA)) {
    const entradas = [...SESIONES.entries()].reverse().find(([, s]) => s.chat === m.chat && s.usuario === m.sender)
    if (entradas) return { texto, id: entradas[0], sesion: entradas[1] }
  }

  return { texto, id: null, sesion: null }
}

async function confirmar(m, conn) {
  if (!/^aceptar$/i.test((m.originalText || '').trim())) return
  if (!m.quoted) return

  const { texto, id, sesion } = buscarSesion(m)

  if (!sesion) {
    if (texto.includes(MARCA)) {
      return m.reply('⚠️ Esa confirmación expiró. Vuelve a usar el comando para regalar tu harem.')
    }
    return
  }

  if (sesion.usuario !== m.sender) return
  if (procesando.has(m.sender)) return

  procesando.add(m.sender)
  SESIONES.delete(id)

  try {
    const { personajes, total } = await obtenerHarem(m.sender)

    if (!personajes.length) {
      return m.reply('ꕥ Ya no tienes personajes para regalar.')
    }

    for (const p of personajes) {
      await db.query('UPDATE gacha_characters SET owner_id = $1 WHERE id = $2', [sesion.destino, p.id])
    }

    const nombre = await nombreDe(m, conn)
    await conn.sendMessage(m.chat, {
      text: `❀ *${nombre}* regaló todo su harem a *@${sesion.destino.split('@')[0]}*\n\n❏ Personajes transferidos: *${personajes.length}*\n❏ Valor total: *${total.toLocaleString()}*`,
      mentions: [sesion.destino]
    }, { quoted: m })
  } catch (error) {
    console.error('Error en giveallharem:', error.message)
    await m.reply(`⚠︎ Se ha producido un problema al transferir tu harem.\n\n${error.message}`)
  } finally {
    procesando.delete(m.sender)
  }
}

const handler = async (m, { conn, participants, command }) => {
  if (String(command || '').toLowerCase() !== 'giveallharem') return confirmar(m, conn)

  const crudo = m.mentionedJid?.[0] || m.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] || m.quoted?.sender || null
  const destino = resolver(crudo, participants)

  if (!destino) {
    return m.reply('❀ Debes mencionar a quién le regalas tu harem.')
  }

  if (!destino.endsWith('@s.whatsapp.net')) {
    return m.reply('⚠️ No pude identificar el número de esa persona.')
  }

  if (destino === m.sender) {
    return m.reply('⚠️ No puedes regalarte tu harem a ti mismo.')
  }

  const { personajes, total } = await obtenerHarem(m.sender)

  if (!personajes.length) {
    return m.reply('ꕥ No tienes personajes para regalar.')
  }

  const nombre = await nombreDe(m, conn)

  const texto =
    `「✿」 *${nombre}*, ¿${MARCA} *@${destino.split('@')[0]}*?\n\n` +
    `❏ Personajes a transferir: *${personajes.length}*\n` +
    `❏ Valor total: *${total.toLocaleString()}*\n\n` +
    `✐ Para confirmar responde a este mensaje con "Aceptar".\n` +
    `> Esta acción no se puede deshacer.`

  const enviado = await conn.sendMessage(m.chat, { text: texto, mentions: [destino] }, { quoted: m })
  const idMensaje = enviado?.key?.id

  if (idMensaje) {
    limpiarSesiones()
    SESIONES.set(idMensaje, { chat: m.chat, usuario: m.sender, destino, expira: Date.now() + TTL_MS })
  }
}

handler.help = ['giveallharem']
handler.tags = ['gacha']
handler.command = ['giveallharem']
handler.group = true
handler.customPrefix = /^aceptar$/i
handler.exp = 0

export default handler
