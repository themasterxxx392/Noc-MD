import axios from 'axios'

const MAX_SIZE = 100 * 1024 * 1024
const activeDownloads = new Set()
const LOCK_TTL_MS = 3 * 60 * 1000

const formatMB = (bytes) => (bytes / (1024 * 1024)).toFixed(2)

const handler = async (m, { conn, text, usedPrefix, command }) => {
  const base = global.info?.evogb
  const key = global.info?.evogbkey
  const query = (text || '').trim()

  if (!query) {
    return conn.reply(m.chat, `❖ Ingresa el nombre de la canción.\n\n*Ejemplo:* \`${usedPrefix + command} Alan Walker Alone\``, m)
  }

  const lockKey = `${m.chat}:${query.toLowerCase()}`
  if (activeDownloads.has(lockKey)) return
  activeDownloads.add(lockKey)
  const lockTimeout = setTimeout(() => activeDownloads.delete(lockKey), LOCK_TTL_MS)

  await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

  try {
    let res
    try {
      const r = await axios.get(`${base}/dl/spotifyplay`, {
        params: { key, query },
        timeout: 120000
      })
      res = r.data
    } catch (err) {
      throw new Error(`[paso 1/2: buscar canción] ${err.response ? `HTTP ${err.response.status}` : err.message}`)
    }

    const d = res?.data
    const fileUrl = d?.dl || d?.url

    if (!res?.status || !d || !fileUrl) {
      throw new Error('[paso 1/2] No se encontró esa canción.')
    }

    const txt = `*[ SPOTIFY ]*\n\n` +
                `> ❒ *Título:* ${d.title || '-'}\n` +
                `> ❒ *Artista:* ${d.artist || '-'}\n` +
                `> ❒ *Álbum:* ${d.album || '-'}\n` +
                `> ❒ *Duración:* ${d.duration || '-'}\n` +
                (d.year ? `> ❒ *Año:* ${d.year}\n` : '') +
                `> ❒ *Link:* ${d.spotify_url || '-'}`

    const portada = d.coverHd || d.cover || d.thumbnail
    if (portada) {
      await conn.sendMessage(m.chat, { image: { url: portada }, caption: txt }, { quoted: m }).catch(() => conn.reply(m.chat, txt, m))
    } else {
      await conn.reply(m.chat, txt, m)
    }

    let buffer
    try {
      const f = await axios.get(fileUrl, {
        responseType: 'arraybuffer',
        timeout: 300000,
        maxRedirects: 5,
        maxContentLength: MAX_SIZE,
        maxBodyLength: MAX_SIZE
      })
      buffer = Buffer.from(f.data)
    } catch (err) {
      if (/maxContentLength|maxBodyLength/i.test(err.message)) throw new Error('MAX_SIZE')
      throw new Error(`[paso 2/2: descargar audio] ${err.response ? `HTTP ${err.response.status}` : err.message}`)
    }

    if (buffer.length < 1000) {
      throw new Error('El servidor devolvió una respuesta inválida (el enlace pudo expirar). Inténtalo de nuevo.')
    }

    const nombre = `${d.artist ? `${d.artist} - ` : ''}${d.title || 'audio'}`
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100) || 'audio'

    await conn.sendMessage(m.chat, {
      audio: buffer,
      mimetype: 'audio/mpeg',
      fileName: `${nombre}.mp3`
    }, { quoted: m })

    await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })

  } catch (e) {
    console.error('Error en spotify:', e.message)
    await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })

    if (e.message === 'MAX_SIZE') {
      return conn.reply(m.chat, `ꕥ El audio supera el límite permitido (Máx: ${formatMB(MAX_SIZE)} MB).`, m)
    }
    if (e.code === 'ECONNABORTED' || /timeout/i.test(e.message)) {
      return conn.reply(m.chat, '⚠️ Tiempo de espera agotado al procesar la canción.', m)
    }
    return conn.reply(m.chat, `> ✿︎ Ocurrió un error al procesar la canción.\n> *[Detalle: ${e.message}]*`, m)
  } finally {
    clearTimeout(lockTimeout)
    activeDownloads.delete(lockKey)
  }
}

handler.help = ['spotify']
handler.tags = ['downloader']
handler.command = ['spotify']

export default handler
