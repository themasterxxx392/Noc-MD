import { db } from '../lib/database.js'

const POR_PAGINA = 50

const resolver = (jid, participants = []) => {
  if (!jid || !jid.endsWith('@lid')) return jid
  const p = participants.find(x => x.id === jid || x.lid === jid)
  return [p?.phoneNumber, p?.jid].find(x => x && x.endsWith('@s.whatsapp.net')) || jid
}

const handler = async (m, { conn, args, usedPrefix, command, participants }) => {
  const tokenMencion = args.find(t => /^@\d{6,}$/.test(t))
  const crudo = m.mentionedJid?.[0]
    || m.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0]
    || (tokenMencion ? `${tokenMencion.slice(1)}@s.whatsapp.net` : null)
    || m.quoted?.sender
    || m.sender

  const objetivo = resolver(crudo, participants)

  if (!objetivo.endsWith('@s.whatsapp.net')) {
    return conn.reply(m.chat, '⚠️ No pude identificar el número de esa persona.', m)
  }

  const esPropio = objetivo === m.sender
  const nombre = esPropio
    ? (m.pushName || await conn.getName(objetivo).catch(() => '') || objetivo.split('@')[0])
    : (await conn.getName(objetivo).catch(() => '') || objetivo.split('@')[0])

  const res = await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [objetivo])
  const personajes = (res.rows || [])
    .map(p => ({ nombre: String(p.name || 'Sin nombre'), valor: Number(p.value) || 0 }))
    .sort((a, b) => b.valor - a.valor || a.nombre.localeCompare(b.nombre))

  const total = personajes.length
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA))

  const numero = args.filter(t => !t.startsWith('@')).find(t => /^-?\d+$/.test(t))
  const pagina = numero === undefined ? 1 : parseInt(numero)

  if (pagina < 1 || pagina > paginas) {
    return conn.reply(m.chat, `ꕥ Página no válida. Hay un total de *${paginas}* página${paginas !== 1 ? 's' : ''}.`, m)
  }

  const lista = personajes
    .slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA)
    .map(p => `» *${p.nombre}* (*${p.valor.toLocaleString()}*)`)
    .join('\n')

  let texto = `✿ Personajes reclamados ✿\n\n`
  texto += `⌦ Usuario: *${nombre}*\n`
  texto += `♡ Personajes: *${total}*\n\n`
  texto += total
    ? `${lista}\n\n`
    : `> ${esPropio ? 'No tienes' : 'Esa persona no tiene'} personajes reclamados todavía.\n\n`
  texto += `⌦ _Página *${pagina}* de *${paginas}*_`

  if (pagina < paginas) {
    const destino = esPropio ? '' : `@${objetivo.split('@')[0]} `
    texto += `\n> _Usa \`${usedPrefix + command} ${destino}${pagina + 1}\` para ver la siguiente._`
  }

  return conn.reply(m.chat, texto, m)
}

handler.help = ['harem']
handler.tags = ['gacha']
handler.command = ['harem']
handler.group = true

export default handler
