import { db } from '../lib/database.js'

const CAMPOS_USUARIO = {
  exp: 0,
  level: 0,
  role: 'novato',
  money: 0,
  banco: 0,
  ry_time: 0,
  lastwork: 0,
  lastmiming: 0,
  lastclaim: 0,
  dailystreak: 0,
  lastcofre: 0,
  lastrob: 0,
  lastslut: 0,
  timevot: 0,
  wait: 0,
  crime: 0
}

globalThis.__gachaCooldowns = globalThis.__gachaCooldowns || new Map()

const resolver = (jid, participants = []) => {
  if (!jid || !jid.endsWith('@lid')) return jid
  const p = participants.find(x => x.id === jid || x.lid === jid)
  return [p?.phoneNumber, p?.jid].find(x => x && x.endsWith('@s.whatsapp.net')) || jid
}

function obtenerObjetivo(m, args) {
  const mencionado = m.mentionedJid?.[0] || m.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0]
  if (mencionado) return mencionado

  const token = args.find(t => /^[+@]?\d{8,15}$/.test(t))
  if (token) return `${token.replace(/\D/g, '')}@s.whatsapp.net`

  return m.quoted?.sender || null
}

const handler = async (m, { conn, args, usedPrefix, command, participants }) => {
  const crudo = obtenerObjetivo(m, args)

  if (!crudo) {
    return conn.reply(m.chat, `❖ Indica a quién reiniciar: responde a su mensaje, etiquétalo o escribe su número.\n\n*Ejemplos:*\n\`${usedPrefix + command} @tag\`\n\`${usedPrefix + command} +51987654321\``, m)
  }

  const objetivo = resolver(crudo, participants)

  if (!objetivo.endsWith('@s.whatsapp.net')) {
    return conn.reply(m.chat, '⚠️ No pude identificar el número de esa persona.', m)
  }

  await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

  try {
    const existe = (await db.query('SELECT * FROM usuarios WHERE id = $1', [objetivo])).rows?.[0]

    let camposReiniciados = 0
    if (existe) {
      for (const [campo, valor] of Object.entries(CAMPOS_USUARIO)) {
        try {
          await db.query(`UPDATE usuarios SET ${campo} = $1 WHERE id = $2`, [valor, objetivo])
          camposReiniciados++
        } catch (error) {
          console.error(`Error reiniciando ${campo}:`, error.message)
        }
      }
    }

    const personajes = (await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [objetivo])).rows || []
    for (const p of personajes) {
      await db.query('UPDATE gacha_characters SET owner_id = $1 WHERE id = $2', [null, p.id])
    }

    const memoria = globalThis.__gachaCooldowns
    for (const clave of [objetivo, `claim:${objetivo}`, `vote:${objetivo}`, `rob:${objetivo}`]) {
      memoria.set(clave, 0)
      globalThis.__robwaifuCooldowns?.delete(clave)
      await db.query(
        `INSERT INTO gacha_cooldowns (user_id, next_roll_at)
         VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET next_roll_at = EXCLUDED.next_roll_at`,
        [clave, 0]
      )
    }

    await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })
    await conn.sendMessage(m.chat, {
      text: `❀ *@${objetivo.split('@')[0]}* fue reiniciado.\n\n` +
            `❏ Nivel, experiencia y rango: *${existe ? 'reiniciados' : 'sin registro en usuarios'}*\n` +
            `❏ Dinero y cooldowns de economía: *${existe ? 'reiniciados' : 'sin registro en usuarios'}*\n` +
            `❏ Personajes liberados: *${personajes.length}*\n` +
            `❏ Cooldowns del gacha: *reiniciados*`,
      mentions: [objetivo]
    }, { quoted: m })
  } catch (error) {
    console.error('Error en resetuser:', error.message)
    await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })
    return conn.reply(m.chat, `> ✿︎ Ocurrió un error al reiniciar al usuario.\n> *[Detalle: ${error.message}]*`, m)
  }
}

handler.help = ['resetuser @usuario']
handler.tags = ['owner']
handler.command = ['resetuser']
handler.owner = true

export default handler
