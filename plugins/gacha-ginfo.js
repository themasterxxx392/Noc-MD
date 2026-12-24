import { db } from '../lib/database.js'

function formatoTiempo(ms) {
  const total = Math.ceil(ms / 1000)
  const horas = Math.floor(total / 3600)
  const min = Math.floor((total % 3600) / 60)
  const seg = total % 60
  return [
    horas ? `${horas} hora${horas !== 1 ? 's' : ''}` : '',
    min ? `${min} minuto${min !== 1 ? 's' : ''}` : '',
    !horas && seg ? `${seg} segundo${seg !== 1 ? 's' : ''}` : ''
  ].filter(Boolean).join(' y ')
}

async function restante(clave) {
  try {
    const res = await db.query('SELECT next_roll_at FROM gacha_cooldowns WHERE user_id = $1', [clave])
    const hasta = Number(res.rows?.[0]?.next_roll_at) || 0
    const falta = hasta - Date.now()
    return falta > 0 ? formatoTiempo(falta) : 'Ahora'
  } catch {
    return 'Ahora'
  }
}

const handler = async (m, { conn }) => {
  const sender = m.sender

  const nombre = m.pushName || await conn.getName(sender).catch(() => '') || sender.split('@')[0]

  const [claim, roll, vote, rob] = await Promise.all([
    restante(`claim:${sender}`),
    restante(sender),
    restante(`vote:${sender}`),
    restante(`rob:${sender}`)
  ])

  const texto =
    `*❀ Usuario \`${nombre}\`*\n\n` +
    `ⴵ RollWaifu » *${roll}*\n` +
    `ⴵ Claim » *${claim}*\n` +
    `ⴵ Vote » *${vote}*\n` +
    `ⴵ RobWaifu » *${rob}*`

  return conn.reply(m.chat, texto, m)
}

handler.help = ['ginfo']
handler.tags = ['gacha']
handler.command = ['ginfo']
handler.group = true

export default handler
