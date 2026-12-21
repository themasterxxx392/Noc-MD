import axios from 'axios'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pipeline } from 'stream/promises'

const API_PRIMARY = 'https://api.omegatech.app/api/download/YouTube'
const API_FALLBACK = 'https://api.omegatech.app/api/download/yt-dl'
const MAX_SIZE = 500 * 1024 * 1024
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const activeDownloads = new Set()
const LOCK_TTL_MS = 5 * 60 * 1000

const ES_LINK = /^https?:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\/\S+/i

const formatMB = (bytes) => (bytes / (1024 * 1024)).toFixed(2)
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function parseHeight(q) {
  const m = String(q || '').match(/(\d{3,4})/)
  return m ? Number(m[1]) : 0
}

function extraerClen(url) {
  try {
    const u = new URL(url)
    const clen = Number(u.searchParams.get('clen'))
    return Number.isFinite(clen) && clen > 0 ? clen : 0
  } catch {
    return 0
  }
}

async function obtenerCanalOEmbed(url) {
  try {
    const { data } = await axios.get('https://www.youtube.com/oembed', {
      params: { url: url, format: 'json' },
      headers: { 'User-Agent': UA },
      timeout: 8000
    })
    return data && data.author_name ? data.author_name : null
  } catch {
    return null
  }
}

async function consultarPrimary(input, pedida) {
  const r = await axios.get(API_PRIMARY, {
    params: { action: 'download', url: input, quality: pedida, type: 'video', bitrate: 128 },
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    timeout: 120000
  })
  const res = r.data
  const d = res && res.data
  if (!res || !res.success || !d) return null

  const disponibles = []
  const vFormats = Array.isArray(d.videoFormats) ? d.videoFormats : []
  for (let i = 0; i < vFormats.length; i++) {
    const f = vFormats[i]
    if (!f || !f.downloadUrl) continue
    disponibles.push({
      height: Number(f.height) || parseHeight(f.label),
      url: f.downloadUrl,
      size: Number(f.sizeBytes) || extraerClen(f.downloadUrl),
      label: f.label || (f.height ? `${f.height}p` : `${pedida}p`)
    })
  }
  if (d.video && d.video.downloadUrl && !disponibles.some(f => f.url === d.video.downloadUrl)) {
    disponibles.push({
      height: Number(d.video.quality) || parseHeight(d.video.label),
      url: d.video.downloadUrl,
      size: Number(d.video.sizeBytes) || extraerClen(d.video.downloadUrl),
      label: d.video.label || (d.video.quality ? `${d.video.quality}p` : `${pedida}p`)
    })
  }

  return {
    title: d.title || '-',
    channel: d.channel || d.author || null,
    duration: d.durationLabel || d.duration || '-',
    thumbnail: d.thumbnail || null,
    link: d.url || input,
    disponibles: disponibles
  }
}

async function consultarFallback(input, pedida) {
  const r = await axios.get(API_FALLBACK, {
    params: { action: 'download', url: input, quality: `${pedida}p` },
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    timeout: 120000
  })
  const res = r.data
  const d = res && res.data
  if (!res || !res.success || !d) return null

  const disponibles = []
  if (d.downloadUrl) {
    disponibles.push({
      height: parseHeight(d.selectedQuality) || pedida,
      url: d.downloadUrl,
      size: Number(d.selectedSize) || Number(d.sizeBytes) || extraerClen(d.downloadUrl),
      label: d.selectedQuality || `${pedida}p`
    })
  }
  const medias = Array.isArray(d.allMedias) ? d.allMedias : []
  for (let i = 0; i < medias.length; i++) {
    const item = medias[i]
    if (!item || !item.url) continue
    if (disponibles.some(f => f.url === item.url)) continue
    disponibles.push({
      height: parseHeight(item.quality),
      url: item.url,
      size: Number(item.sizeBytes) || extraerClen(item.url),
      label: item.quality || `${pedida}p`
    })
  }

  return {
    title: d.title || d.fileName || '-',
    channel: d.author || d.channel || null,
    duration: d.duration || d.durationLabel || '-',
    thumbnail: d.thumbnail || null,
    link: input,
    disponibles: disponibles
  }
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
  const fuente = (text ? text.trim() : '') || (m.quoted && m.quoted.text ? m.quoted.text : '') || ''
  const matchUrl = fuente.match(/https?:\/\/\S+/)
  const input = matchUrl ? matchUrl[0] : ''

  if (!input || !ES_LINK.test(input)) {
    return conn.reply(m.chat, `❖ Ingresa un enlace de YouTube.\n\n*Ejemplos:*\n\`${usedPrefix + command} https://youtube.com/watch?v=xxxxxxxxxxx\`\n\`${usedPrefix + command} https://youtu.be/xxxxxxxxxxx 720\`\n\n> Calidades: 144, 240, 360, 480 (por defecto), 720 y 1080.`, m)
  }

  const matchQ = fuente.replace(input, '').match(/\b(144|240|360|480|720|1080)p?\b/)
  const pedida = matchQ ? Number(matchQ[1]) : 480

  const lockKey = `${m.chat}:${input}`
  if (activeDownloads.has(lockKey)) return
  activeDownloads.add(lockKey)
  const lockTimeout = setTimeout(() => activeDownloads.delete(lockKey), LOCK_TTL_MS)

  await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

  let tmpPath = null

  try {
    let info = null
    let lastErr = null

    for (let i = 0; i < 2; i++) {
      try {
        info = await consultarPrimary(input, pedida)
        if (info && info.disponibles.length) break
      } catch (err) {
        lastErr = err
        await sleep(1500)
      }
    }

    if (!info || !info.disponibles.length) {
      try {
        info = await consultarFallback(input, pedida)
      } catch (err) {
        lastErr = err
      }
    }

    if (!info) {
      const status = lastErr && lastErr.response ? `HTTP ${lastErr.response.status}` : (lastErr ? lastErr.message : 'Sin respuesta')
      throw new Error(`[paso 1/2: resolver video] ${status}`)
    }

    const disponibles = info.disponibles.slice().sort((a, b) => b.height - a.height)
    if (!disponibles.length) {
      throw new Error('[paso 1/2] La API no devolvió ninguna calidad disponible.')
    }

    const dentro = disponibles.filter(f => !f.size || f.size <= MAX_SIZE)
    if (!dentro.length) throw new Error('MAX_SIZE')

    const elegido = dentro.find(f => f.height <= pedida) || dentro[dentro.length - 1]
    const canal = info.channel || (await obtenerCanalOEmbed(input)) || '-'

    const txt = `*[ YOUTUBE MP4 ]*\n\n` +
                `> ❒ *Título:* ${info.title}\n` +
                `> ❒ *Canal:* ${canal}\n` +
                `> ❒ *Duración:* ${info.duration}\n` +
                `> ❒ *Calidad:* ${elegido.label}\n` +
                `> ❒ *Peso:* ${elegido.size ? `${formatMB(elegido.size)} MB` : '-'}\n` +
                `> ❒ *Link:* ${info.link}\n\n` +
                `⏳ _Descargando video..._`

    if (info.thumbnail) {
      await conn.sendMessage(m.chat, { image: { url: info.thumbnail }, caption: txt }, { quoted: m }).catch(() => conn.reply(m.chat, txt, m))
    } else {
      await conn.reply(m.chat, txt, m)
    }

    tmpPath = path.join(os.tmpdir(), `ytmp4_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`)

    try {
      const resp = await axios.get(elegido.url, {
        responseType: 'stream',
        headers: {
          'User-Agent': UA,
          'Referer': 'https://www.youtube.com/',
          'Origin': 'https://www.youtube.com'
        },
        timeout: 180000,
        maxRedirects: 5
      })

      const ct = String((resp.headers && resp.headers['content-type']) || '')
      if (ct.includes('text/html') || ct.includes('application/json')) {
        resp.data.destroy()
        throw new Error('El servidor devolvió una respuesta inválida (el enlace pudo expirar).')
      }

      const clHeader = Number(resp.headers && resp.headers['content-length'])
      if (clHeader > MAX_SIZE) {
        resp.data.destroy()
        throw new Error('MAX_SIZE')
      }

      let recibido = 0
      resp.data.on('data', chunk => {
        recibido += chunk.length
        if (recibido > MAX_SIZE) resp.data.destroy(new Error('MAX_SIZE'))
      })

      await pipeline(resp.data, fs.createWriteStream(tmpPath))
    } catch (err) {
      if (err.message === 'MAX_SIZE' || err.message.startsWith('El servidor')) throw err
      throw new Error(`[paso 2/2: descargar video] ${err.response ? `HTTP ${err.response.status}` : err.message}`)
    }

    const real = fs.statSync(tmpPath).size
    if (real < 1000) {
      throw new Error('El servidor devolvió una respuesta inválida (el enlace pudo expirar).')
    }

    const nombre = String(info.title || 'video').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video'

    await conn.sendMessage(m.chat, {
      document: { url: tmpPath },
      mimetype: 'video/mp4',
      fileName: `${nombre}.mp4`
    }, { quoted: m })

    await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })

  } catch (e) {
    console.error('Error en ytmp4:', e.message)
    await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })

    if (e.message === 'MAX_SIZE') {
      return conn.reply(m.chat, `ꕥ El video supera el límite permitido (Máx: ${formatMB(MAX_SIZE)} MB). Prueba con una calidad menor.`, m)
    }
    if (e.code === 'ECONNABORTED' || /timeout/i.test(e.message)) {
      return conn.reply(m.chat, '⚠️ Tiempo de espera agotado al procesar el video.', m)
    }
    return conn.reply(m.chat, `> ✿︎ Ocurrió un error al procesar el video.\n> *[Detalle: ${e.message}]*`, m)
  } finally {
    clearTimeout(lockTimeout)
    activeDownloads.delete(lockKey)
    if (tmpPath) fs.promises.unlink(tmpPath).catch(() => {})
  }
}

handler.help = ['ytmp4']
handler.tags = ['downloader']
handler.command = ['ytmp4']

export default handler
