import axios from 'axios'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pipeline } from 'stream/promises'

const API = 'https://api.omegatech.app/api/download/yt-dl'
const MAX_SIZE = 600 * 1024 * 1024
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const activeDownloads = new Set()
const LOCK_TTL_MS = 5 * 60 * 1000

const ES_LINK = /^https?:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\/\S+/i

const formatMB = (bytes) => (bytes / (1024 * 1024)).toFixed(2)
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function parseHeight(q = '') {
  const m = String(q).match(/(\d{3,4})/)
  return m ? Number(m[1]) : 0
}

function extraerClen(url = '') {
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
      params: { url, format: 'json' },
      headers: { 'User-Agent': UA },
      timeout: 8000
    })
    return data?.author_name || null
  } catch {
    return null
  }
}

async function resolverConReintentos(url, qualityHeight, retries = 2) {
  let lastErr
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await axios.get(API, {
        params: { action: 'download', url, quality: `${qualityHeight}p` },
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        timeout: 120000
      })
      return r.data
    } catch (err) {
      lastErr = err
      const status = err.response?.status
      const esReintentable = !status || status >= 500 || status === 429
      if (!esReintentable || attempt === retries) break
      await sleep(1500 * (attempt + 1))
    }
  }
  throw lastErr
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
  const fuente = text?.trim() || m.quoted?.text || ''
  const input = (fuente.match(/https?:\/\/\S+/) || [])[0]

  if (!input || !ES_LINK.test(input)) {
    return conn.reply(m.chat, `❖ Ingresa un enlace de YouTube.\n\n*Ejemplos:*\n\`${usedPrefix + command} https://youtube.com/watch?v=xxxxxxxxxxx\`\n\`${usedPrefix + command} https://youtu.be/xxxxxxxxxxx 720\`\n\n> Calidades: 144, 240, 360, 480 (por defecto), 720 y 1080.`, m)
  }

  const pedida = Number((fuente.replace(input, '').match(/\b(144|240|360|480|720|1080)p?\b/) || [])[1]) || 480

  const lockKey = `${m.chat}:${input}`
  if (activeDownloads.has(lockKey)) return
  activeDownloads.add(lockKey)
  const lockTimeout = setTimeout(() => activeDownloads.delete(lockKey), LOCK_TTL_MS)

  await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

  let tmpPath = null

  try {
    let res
    try {
      res = await resolverConReintentos(input, pedida, 2)
    } catch (err) {
      throw new Error(`[paso 1/2: resolver video] ${err.response ? `HTTP ${err.response.status}` : err.message}`)
    }

    const d = res?.data
    if (!res?.success || !d) {
      throw new Error('[paso 1/2] La API no devolvió resultados para este video.')
    }

    const disponibles = []

    if (d.downloadUrl) {
      disponibles.push({
        height: parseHeight(d.selectedQuality) || pedida,
        url: d.downloadUrl,
        size: Number(d.selectedSize) || Number(d.sizeBytes) || extraerClen(d.downloadUrl),
        label: d.selectedQuality || `${pedida}p`
      })
    }

    for (const item of (d.allMedias || [])) {
      if (!item?.url) continue
      if (disponibles.some(f => f.url === item.url)) continue
      disponibles.push({
        height: parseHeight(item.quality),
        url: item.url,
        size: Number(item.sizeBytes) || extraerClen(item.url),
        label: item.quality || 'video'
      })
    }

    for (const f of (d.videoFormats || [])) {
      if (!f?.downloadUrl) continue
      if (disponibles.some(x => x.url === f.downloadUrl)) continue
      disponibles.push({
        height: Number(f.height) || parseHeight(f.label),
        url: f.downloadUrl,
        size: Number(f.sizeBytes) || extraerClen(f.downloadUrl),
        label: f.label || `${f.height}p`
      })
    }

    if (!disponibles.length) {
      throw new Error('[paso 1/2] La API no devolvió ninguna calidad disponible.')
    }

    disponibles.sort((a, b) => b.height - a.height)

    const dentro = disponibles.filter(f => !f.size || f.size <= MAX_SIZE)
    if (!dentro.length) throw new Error('MAX_SIZE')

    const elegido = dentro.find(f => f.height <= pedida) || dentro[dentro.length - 1]

    const canal = d.author || d.channel || d.owner || (await obtenerCanalOEmbed(input)) || '-'
    const pesoBytes = elegido.size || 0

    const txt = `*[ YOUTUBE MP4 ]*\n\n` +
                `> ❒ *Título:* ${d.title || '-'}\n` +
                `> ❒ *Canal:* ${canal}\n` +
                `> ❒ *Duración:* ${d.duration || d.durationLabel || '-'}\n` +
                `> ❒ *Calidad:* ${elegido.label}\n` +
                `> ❒ *Peso:* ${pesoBytes ? `${formatMB(pesoBytes)} MB` : '-'}\n` +
                `> ❒ *Link:* ${input}\n\n` +
                `⏳ _Descargando video..._`

    if (d.thumbnail) {
      await conn.sendMessage(m.chat, { image: { url: d.thumbnail }, caption: txt }, { quoted: m }).catch(() => conn.reply(m.chat, txt, m))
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

      const ct = String(resp.headers['content-type'] || '')
      if (ct.includes('text/html') || ct.includes('application/json')) {
        resp.data.destroy()
        throw new Error('El servidor devolvió una respuesta inválida (el enlace pudo expirar).')
      }

      const clHeader = Number(resp.headers['content-length'])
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
      const status = err.response?.status
      throw new Error(`[paso 2/2: descargar video] ${status ? `HTTP ${status}` : err.message}`)
    }

    const real = fs.statSync(tmpPath).size
    if (real < 1000) {
      throw new Error('El servidor devolvió una respuesta inválida (el enlace pudo expirar).')
    }

    const nombre = String(d.title || d.fileName || 'video').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video'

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
