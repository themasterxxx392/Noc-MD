import { db } from '../lib/database.js'

const POR_PAGINA = 50

const handler = async (m, { conn, args, usedPrefix, command }) => {
  const sender = m.sender
  const nombre = m.pushName || await conn.getName(sender).catch(() => '') || sender.split('@')[0]

  const res = await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [sender])
  const personajes = (res.rows || [])
    .map(p => ({ nombre: String(p.name || 'Sin nombre'), valor: Number(p.value) || 0 }))
    .sort((a, b) => b.valor - a.valor || a.nombre.localeCompare(b.nombre))

  const total = personajes.length
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA))
  const pedida = parseInt(args[0])
  const pagina = Number.isInteger(pedida) && pedida > 0 ? pedida : 1

  if (pagina > paginas) {
    return conn.reply(m.chat, `ꕥ Esa página no existe. Tienes *${paginas}* página${paginas !== 1 ? 's' : ''} en tu harem.`, m)
  }

  const lista = personajes
    .slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA)
    .map(p => `» *${p.nombre}* (*${p.valor.toLocaleString()}*)`)
    .join('\n')

  let texto = `✿ Personajes reclamados ✿\n\n`
  texto += `⌦ Usuario: *${nombre}*\n`
  texto += `♡ Personajes: *${total}*\n\n`
  texto += total ? `${lista}\n\n` : `> No tienes personajes reclamados todavía.\n\n`
  texto += `⌦ _Página *${pagina}* de *${paginas}*_`

  if (paginas > 1 && pagina < paginas) {
    texto += `\n> _Usa \`${usedPrefix + command} ${pagina + 1}\` para ver la siguiente._`
  }

  return conn.reply(m.chat, texto, m)
}

handler.help = ['harem']
handler.tags = ['gacha']
handler.command = ['harem']

export default handler
