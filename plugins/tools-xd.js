const GOFILE_REGEX = /(?:https?:\/\/)?gofile\.io\/d\/([A-Za-z0-9_-]+)/i
const GOFILE_TOKEN = 'pq4KiMnNUt8TniyWp395UFlJmZKsmZc6'
const GOFILE_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36'

function recolectarUrls(obj, encontrados = new Set()) {
  if (!obj) return encontrados
  if (typeof obj === 'string') {
    const matches = obj.match(/https?:\/\/[^\s"'<>]+/gi) || []
    for (const u of matches) {
      if (u.includes('gofile.io') || u.includes('/download/') || u.includes('store')) {
        encontrados.add(u)
      }
    }
    return encontrados
  }
  if (Array.isArray(obj)) {
    for (const item of obj) recolectarUrls(item, encontrados)
    return encontrados
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && /^https?:\/\//i.test(v)) {
        encontrados.add(v)
      } else if (
        typeof v === 'string' &&
        (k.toLowerCase().includes('link') || k.toLowerCase().includes('url') || k.toLowerCase().includes('download'))
      ) {
        encontrados.add(v)
      } else {
        recolectarUrls(v, encontrados)
      }
    }
  }
  return encontrados
}

async function consultarGofile(code) {
  const pageUrl = `https://gofile.io/d/${code}`
  const headers = {
    'User-Agent': GOFILE_UA,
    Accept: 'application/json, text/plain, */*',
    Authorization: `Bearer ${GOFILE_TOKEN}`,
    Cookie: `accountToken=${GOFILE_TOKEN}`,
    Referer: `${pageUrl}/`,
    Origin: 'https://gofile.io'
  }

  const candidatos = [
    `https://api.gofile.io/contents/${encodeURIComponent(code)}?wt=4fd6sg89d7s6`,
    `https://api.gofile.io/contents/${encodeURIComponent(code)}`
  ]

  for (const endpoint of candidatos) {
    try {
      const resp = await fetch(endpoint, { headers })
      const json = await resp.json().catch(() => null)
      if (json?.status === 'ok' && json?.data) {
        const urls = [...recolectarUrls(json.data)]
        const files = json.data?.children && typeof json.data.children === 'object'
          ? Object.values(json.data.children)
          : [json.data]
        return { ok: true, data: json.data, files, urls, pageUrl }
      }
      if (json?.status) {
        return { ok: false, status: json.status, pageUrl }
      }
    } catch {}
  }

  return { ok: false, status: 'sin_respuesta', pageUrl }
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  try {
    const texto = (args || []).join(' ').trim() || m?.quoted?.text || ''
    const match = texto.match(GOFILE_REGEX)

    if (!match) {
      return m.reply(`❖ Envía o responde a un enlace de Gofile.\nEjemplo: *${usedPrefix}${command} https://gofile.io/d/XTC6qO6v*`)
    }

    const code = match[1]
    const res = await consultarGofile(code)

    if (res.ok) {
      const nombres = (res.files || [])
        .map(f => f?.name || f?.fileName)
        .filter(Boolean)
      const directos = res.urls.filter(u => !u.includes('/d/'))

      const msg =
        `❀ *Gofile*\n\n` +
        `❏ Código » \`${code}\`\n` +
        (nombres.length ? `❖ Archivos » \`${nombres.slice(0, 10).join(', ')}\`\n` : '') +
        (directos.length
          ? `♡ Enlaces »\n${directos.slice(0, 5).map(u => `• ${u}`).join('\n')}`
          : `♡ Página » ${res.pageUrl}\n> _Gofile devolvió la metadata pero restringe el enlace directo de descarga sin plan compatible._`)

      return conn.sendMessage(m.chat, { text: msg }, { quoted: m })
    }

    const fallback =
      `❀ *Gofile*\n\n` +
      `❏ Código » \`${code}\`\n` +
      `♡ Página » ${res.pageUrl}\n\n` +
      `> _Estado devuelto: \`${res.status}\`. Si este endpoint requiere plan en tu cuenta o firma interna de la web, no se podrá descargar directo desde el bot._`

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
