import { db } from '../lib/database.js'

const POR_PAGINA = 50

const handler = async (m, { conn, args, usedPrefix, command, participants }) => {
  let target = (m.mentionedJid && m.mentionedJid[0]) || (m.quoted && m.quoted.sender) || m.sender
  if (target && target.endsWith('@lid') && Array.isArray(participants)) {
    const p = participants.find(x => x.id === target || x.lid === target)
    if (p && p.phoneNumber) target = p.phoneNumber
  }

  const esOtro = target !== m.sender
  const nombre = (!esOtro && m.pushName) || await conn.getName(target).catch(() => '') || target.split('@')[0]

  const res = await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [target])
  const personajes = (res.rows || [])
    .map(p => ({ nombre: String(p.name || 'Sin nombre'), valor: Number(p.value) || 0 }))
    .sort((a, b) => b.valor - a.valor || a.nombre.localeCompare(b.nombre))

  const total = personajes.length
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA))
  const argPag = args.find(a => /^\d+$/.test(a))
  const pagina = argPag ? Math.max(1, parseInt(argPag, 10)) : 1

  if (pagina > paginas) {
    return conn.reply(m.chat, `ꕥ Esa página no existe. *${nombre}* tiene *${paginas}* página${paginas !== 1 ? 's' : ''} en su harem.`, m)
  }

  const lista = personajes.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA)
    .map(p => `» *${p.nombre}* (*${p.valor.toLocaleString()}*)`).join('\n')

  let texto = `✿ Personajes reclamados ✿\n\n⌦ Usuario: *${nombre}*\n♡ Personajes: *${total}*\n\n`
  texto += total ? `${lista}\n\n` : `> No tiene personajes reclamados todavía.\n\n`
  texto += `⌦ _Página *${pagina}* de *${paginas}*_`
  if (paginas > 1 && pagina < paginas) {
    texto += `\n> _Usa \`${usedPrefix + command} ${pagina + 1}${esOtro ? ` @${target.split('@')[0]}` : ''}\` para ver la siguiente._`
  }

  return conn.sendMessage(m.chat, { text: texto, mentions: esOtro ? [target] : [] }, { quoted: m })
}

handler.help = ['harem']
handler.tags = ['gacha']
handler.command = ['harem']

export default handler
