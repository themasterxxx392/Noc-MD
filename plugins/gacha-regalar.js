import { db } from '../lib/database.js'

const procesando = new Set()

const normalizar = (texto) => String(texto || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .trim()

const resolver = (jid, participants = []) => {
  if (!jid || !jid.endsWith('@lid')) return jid
  const p = participants.find(x => x.id === jid || x.lid === jid)
  return [p?.phoneNumber, p?.jid].find(x => x && x.endsWith('@s.whatsapp.net')) || jid
}

const handler = async (m, { conn, text, participants }) => {
  const sender = m.sender
  const nombre = (text || '').replace(/@\S+/g, ' ').replace(/\s+/g, ' ').trim()

  if (!nombre) {
    return m.reply('❀ Debes especificar un personaje para regalar.')
  }

  const crudo = m.mentionedJid?.[0] || m.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] || m.quoted?.sender || null
  const destino = resolver(crudo, participants)

  if (!destino) {
    return m.reply('❀ Debes mencionar o responder al mensaje de quién recibirá el personaje.')
  }

  if (!destino.endsWith('@s.whatsapp.net')) {
    return m.reply('⚠️ No pude identificar el número de esa persona.')
  }

  if (destino === sender) {
    return m.reply('⚠️ No puedes regalarte un personaje a ti mismo.')
  }

  if (procesando.has(sender)) return
  procesando.add(sender)

  try {
    const res = await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [sender])
    const q = normalizar(nombre)
    const personaje = (res.rows || []).find(p => normalizar(p.name) === q)

    if (!personaje) {
      return m.reply(`ꕥ No se encontró *${nombre}* en tu harem`)
    }

    await db.query('UPDATE gacha_characters SET owner_id = $1 WHERE id = $2', [destino, personaje.id])

    await conn.sendMessage(m.chat, {
      text: `❀ *${personaje.name}* fue regalado a *@${destino.split('@')[0]}* por *@${sender.split('@')[0]}*!`,
      mentions: [destino, sender]
    }, { quoted: m })
  } catch (error) {
    console.error('Error en regalar:', error.message)
    await m.reply(`⚠︎ Se ha producido un problema al regalar el personaje.\n\n${error.message}`)
  } finally {
    procesando.delete(sender)
  }
}

handler.help = ['regalar']
handler.tags = ['gacha']
handler.command = ['regalar']
handler.group = true

export default handler
