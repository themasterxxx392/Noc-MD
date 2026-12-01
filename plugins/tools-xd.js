const GOFILE_REGEX = /(?:https?:\/\/)?gofile\.io\/d\/([A-Za-z0-9_-]+)/i

async function obtenerTokenInvitado() {
  try {
    const resp = await fetch('https://api.gofile.io/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    })
    const json = await resp.json().catch(() => null)
    if (json?.status === 'ok' && json?.data?.token) {
      return json.data.token
    }
  } catch {}
  return null
}

async function buscarEnlaceDescarga(code) {
  const pageUrl = `https://gofile.io/d/${code}`
  const token = await obtenerTokenInvitado()

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  const resp = await fetch(pageUrl, { headers, redirect: 'follow' })
  const html = await resp.text()

  const urlMatch = html.match(/https?:\/\/[a-z0-9-]+\.gofile\.io\/download\/[^\s"'<>]+/i)
  if (urlMatch?.[0]) {
    return { directUrl: urlMatch[0], pageUrl, token }
  }

  return { directUrl: null, pageUrl, token }
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  try {
    const texto = (args || []).join(' ').trim() || m?.quoted?.text || ''
    const match = texto.match(GOFILE_REGEX)

    if (!match) {
      return m.reply(`❖ Envía o responde a un enlace de Gofile.\nEjemplo: *${usedPrefix}${command} https://gofile.io/d/XTC6qO6v*`)
    }

    const code = match[1]
    const info = await buscarEnlaceDescarga(code)

    if (info.directUrl) {
      const msg =
        `❀ *Gofile encontrado*\n\n` +
        `❏ Código » \`${code}\`\n` +
        `♡ Enlace directo » ${info.directUrl}\n\n` +
        `> _Nota: los enlaces directos temporales pueden requerir la misma sesión/headers o no estar disponibles sin cuenta habilitada._`
      return conn.sendMessage(m.chat, { text: msg }, { quoted: m })
    }

    const fallback =
      `❀ *Gofile*\n\n` +
      `❏ Código » \`${code}\`\n` +
      `♡ Página » ${info.pageUrl}\n\n` +
      `> _No se pudo extraer un enlace directo automáticamente desde el HTML; Gofile carga el contenido dinámicamente o restringe el acceso directo por API sin plan compatible._`

    return conn.sendMessage(m.chat, { text: fallback }, { quoted: m })
  } catch (error) {
    console.error('Error en gofiledl:', error.message)
    await m.reply(
      `> ✿︎ Ocurrió un error al consultar el enlace de Gofile.\n> *[Detalle: ${error.message}]*`
    )
  }
}

handler.help = ['gofiledl', 'gfdl']
handler.tags = ['downloader']
handler.command = ['gofiledl', 'gfdl']

export default handler
