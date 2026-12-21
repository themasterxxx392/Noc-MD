import { db } from '../lib/database.js'

const POR_PAGINA = 50

function resolverObjetivo(m, participants = []) {
  let raw = ''
  if (m.mentionedJid && m.mentionedJid.length) {
    raw = m.mentionedJid[0]
  } else if (m.quoted && m.quoted.sender) {
    raw = m.quoted.sender
  } else {
    raw = m.sender
  }

  if (raw && raw.endsWith('@lid') && Array.isArray(participants)) {
    const match = participants.find(p => p.id === raw || p.lid === raw)
    if (match && match.phoneNumber) {
      raw = match.phoneNumber
    }
  }

  return raw || m.sender
}

const handler = async (m, { conn, args, usedPrefix, command, participants }) => {
  const objetivo = resolverObjetivo(m, participants)
  const esOtro = objetivo !== m.sender

  let nombre = ''
  if (!esOtro && m.pushName) {
    nombre = m.pushName
  } else {
    nombre = await conn.getName(objetivo).catch(() => '') || objetivo.split('@')[0]
  }

  const res = await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [objetivo])
  const personajes = (res.rows || [])
    .map(p => ({ nombre: String(p.name || 'Sin nombre'), valor: Number(p.value) || 0 }))
    .sort((a, b) => b.valor - a.valor || a.nombre.localeCompare(b.nombre))

  const total = personajes.length
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA))
  const argPagina = args.find(a => /^\d+$/.test(a))
  const pedida = argPagina ? parseInt(argPagina, 10) : 1
  const pagina = Number.isInteger(pedida) && pedida > 0 ? pedida : 1

  if (pagina > paginas) {
    return conn.reply(m.chat, `ꕥ Esa página no existe. *${nombre}* tiene *${paginas}* página${paginas !== 1 ? 's' : ''} en su harem.`, m)
  }

  const lista = personajes
    .slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA)
    .map(p => `» *${p.nombre}* (*${p.valor.toLocaleString()}*)`)
    .join('\n')

  let texto = `✿ Personajes reclamados ✿\n\n`
  texto += `⌦ Usuario: *${nombre}*\n`
  texto += `♡ Personajes: *${total}*\n\n`
  texto += total ? `${lista}\n\n` : `> No tiene personajes reclamados todavía.\n\n`
  texto += `⌦ _Página *${pagina}* de *${paginas}*_`

  if (paginas > 1 && pagina < paginas) {
    const sufijo = esOtro ? ` @${objetivo.split('@')[0]}` : ''
    texto += `\n> _Usa \`${usedPrefix + command} ${pagina + 1}${sufijo}\` para ver la siguiente._`
  }

  const opts = { quoted: m }
  if (esOtro) {
    opts.mentions = [objetivo]
  }

  return conn.sendMessage(m.chat, { text: texto, mentions: esOtro ? [objetivo] : [] }, opts)
}

handler.help = ['harem']
handler.tags = ['gacha']
handler.command = ['harem']

export default handler
