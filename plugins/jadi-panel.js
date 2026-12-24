import { crearAcceso, iniciarPanel } from '../lib/panel.js'
import { db } from '../lib/postgres.js'

iniciarPanel()

async function numeroDe(m) {
  const jid = [m.sender, m.key?.participantAlt, m.key?.remoteJidAlt]
    .map(j => String(j || '').replace(/:\d+(?=@)/, ''))
    .find(j => j.endsWith('@s.whatsapp.net'))
  if (jid) return jid.split('@')[0]

  const { rows } = await db.query('SELECT * FROM usuarios WHERE lid = $1', [m.sender])
  return String(rows[0]?.id || '').endsWith('@s.whatsapp.net') ? rows[0].id.split('@')[0] : null
}

const handler = async (m, { conn }) => {
  const numero = await numeroDe(m)
  if (!numero) return m.reply('⚠️ No pude identificar tu número. Escríbeme el comando desde otro chat.')

  await conn.sendMessage(`${numero}@s.whatsapp.net`, {
    text: `*❀ Panel de subbots*\n\n${crearAcceso(numero)}\n\n> ⴵ Vence en 10 minutos y sirve una sola vez.\n> ✩ No lo compartas: quien lo abra entra como tú.`,
    linkPreview: null
  })
  if (m.isGroup) return m.reply('❀ Te envié el enlace del panel por privado.')
}

handler.help = ['panel']
handler.tags = ['jadibot']
handler.command = ['panel']
handler.exp = 0

export default handler
