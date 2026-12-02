const SAVEFILES_API_KEY = '16471lp3mxt25jmbgb0wo'
const SAVEFILES_BASE_URL = 'https://savefiles.com/api/file/direct_link'
const CALIDADES_VALIDAS = new Set(['n', 'h', 'l', 'o'])

function extraerParametros(args = [], textoCitado = '') {
  const tokens = [...(args || [])]
  if (!tokens.length && textoCitado) {
    tokens.push(...textoCitado.trim().split(/\s+/))
  }

  let fileCode = ''
  let q = ''
  let hls = ''

  for (const raw of tokens) {
    const token = String(raw).trim()
    if (!token) continue

    const qMatch = token.match(/^q=([nhlo])$/i)
    if (qMatch) {
      q = qMatch[1].toLowerCase()
      continue
    }

    if (/^hls=1$/i.test(token)) {
      hls = '1'
      continue
    }

    const urlMatch = token.match(/savefiles\.com\/(?:d\/|e\/|v\/|f\/)?([A-Za-z0-9_-]+)/i)
    if (urlMatch?.[1]) {
      fileCode = urlMatch[1]
      continue
    }

    if (!fileCode && /^[A-Za-z0-9_-]{4,}$/.test(token)) {
      fileCode = token
    }
  }

  return { fileCode, q, hls }
}

function buscarUrlDescarga(payload, profundidad = 0) {
  if (!payload || profundidad > 6) return null

  if (typeof payload === 'string') {
    const limpio = payload.trim()
    if (/^https?:\/\//i.test(limpio)) return limpio
    return null
  }

  if (Array.isArray(payload)) {
    for (const item of payload) {
      const encontrada = buscarUrlDescarga(item, profundidad + 1)
      if (encontrada) return encontrada
    }
    return null
  }

  if (typeof payload === 'object') {
    const clavesPrioritarias = ['direct_link', 'directLink', 'download_url', 'downloadUrl', 'url', 'link', 'file', 'result']
    for (const clave of clavesPrioritarias) {
      if (clave in payload) {
        const encontrada = buscarUrlDescarga(payload[clave], profundidad + 1)
        if (encontrada) return encontrada
      }
    }

    for (const valor of Object.values(payload)) {
      const encontrada = buscarUrlDescarga(valor, profundidad + 1)
      if (encontrada) return encontrada
    }
  }

  return null
}

function obtenerNombreArchivo(resp, urlStr, fallbackCode) {
  const disposition = resp.headers.get('content-disposition') || ''
  const utfMatch = disposition.match(/filename\*=UTF-8''([^;\r\n]+)/i)
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1]).trim()
    } catch {}
  }

  const asciiMatch = disposition.match(/filename="?([^";\r\n]+)"?/i)
  if (asciiMatch?.[1]) {
    return asciiMatch[1].trim()
  }

  try {
    const parsed = new URL(urlStr)
    const ultimoSegmento = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '')
    if (ultimoSegmento && ultimoSegmento.includes('.')) {
      return ultimoSegmento
    }
  } catch {}

  return `${fallbackCode}.mp4`
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  try {
    const textoCitado = m?.quoted?.text || m?.quoted?.caption || ''
    const { fileCode, q, hls } = extraerParametros(args, textoCitado)

    if (!fileCode) {
      return m.reply(
        `❖ Pasa el \`file_code\` o enlace de SaveFiles.\n` +
        `Ejemplo: *${usedPrefix}${command} fb5asfuj2snh*\n` +
        `Opcional: *${usedPrefix}${command} fb5asfuj2snh q=h*`
      )
    }

    if (q && !CALIDADES_VALIDAS.has(q)) {
      return m.reply('⚠️ Calidad `q` no válida. Usa `n`, `h`, `l` u `o`.')
    }

    const params = new URLSearchParams({
      key: SAVEFILES_API_KEY,
      file_code: fileCode
    })
    if (q) params.set('q', q)
    if (hls) params.set('hls', hls)

    const apiUrl = `${SAVEFILES_BASE_URL}?${params.toString()}`
    const apiResp = await fetch(apiUrl)
    const rawText = await apiResp.text()

    let data = null
    try {
      data = JSON.parse(rawText)
    } catch {
      data = rawText
    }

    if (!apiResp.ok || (typeof data === 'object' && data !== null && (data.status === 'error' || data.success === false))) {
      const detalle =
        (typeof data === 'object' && data !== null && (data.msg || data.message || data.error || data.result)) ||
        `HTTP ${apiResp.status}`
      return m.reply(`⚠︎ No se pudo obtener el enlace directo de SaveFiles.\n> *[Detalle: ${detalle}]*`)
    }

    const downloadUrl = buscarUrlDescarga(data)
    if (!downloadUrl) {
      return m.reply('⚠︎ SaveFiles respondió pero no encontré una URL de descarga en la respuesta.')
    }

    const fileResp = await fetch(downloadUrl)
    if (!fileResp.ok) {
      return m.reply(`⚠︎ Error al descargar el archivo desde SaveFiles (HTTP ${fileResp.status}).`)
    }

    const arrayBuffer = await fileResp.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)
    if (!buffer.length) {
      return m.reply('⚠️ El archivo descargado llegó vacío.')
    }

    const mimetype = fileResp.headers.get('content-type') || 'application/octet-stream'
    const fileName = obtenerNombreArchivo(fileResp, downloadUrl, fileCode)

    if (mimetype.startsWith('video/')) {
      return conn.sendMessage(
        m.chat,
        {
          video: buffer,
          mimetype,
          fileName,
          caption: `❀ *SaveFiles* • \`${fileCode}\``
        },
        { quoted: m }
      )
    }

    return conn.sendMessage(
      m.chat,
      {
        document: buffer,
        mimetype,
        fileName,
        caption: `❀ *SaveFiles* • \`${fileCode}\``
      },
      { quoted: m }
    )
  } catch (error) {
    console.error('Error en savefilesdl:', error.message)
    await m.reply(
      `> ✿︎ Ocurrió un error al descargar desde SaveFiles.\n> *[Detalle: ${error.message}]*`
    )
  }
}

handler.help = ['savefilesdl', 'sfdl']
handler.tags = ['downloader']
handler.command = ['savefilesdl', 'sfdl']

export default handler
