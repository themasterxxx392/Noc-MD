import fs from 'fs'
import os from 'os'
import path from 'path'
import { pipeline } from 'stream/promises'

const SAVEFILES_API_KEY = '16471lp3mxt25jmbgb0wo'
const SAVEFILES_BASE_URL = 'https://savefiles.com/api/file/direct_link'
const CALIDADES_VALIDAS = new Set(['n', 'h', 'l', 'o'])

async function reaccionar(conn, m, emoji) {
  try {
    if (!conn?.sendMessage || !m?.key) return
    await conn.sendMessage(m.chat, {
      react: {
        text: emoji,
        key: m.key
      }
    })
  } catch (e) {
    console.log('[savefilesdl] no se pudo reaccionar:', e?.message || e)
  }
}

function extraerTextoDeMsg(msgObj) {
  if (!msgObj || typeof msgObj !== 'object') return ''
  const inner = msgObj?.msg || msgObj?.message || msgObj
  return (
    msgObj?.text ||
    msgObj?.caption ||
    inner?.text ||
    inner?.caption ||
    inner?.conversation ||
    inner?.extendedTextMessage?.text ||
    inner?.videoMessage?.caption ||
    inner?.imageMessage?.caption ||
    inner?.documentMessage?.caption ||
    ''
  )
}

function extraerTextoCitado(m) {
  const directos = [
    m?.quoted,
    m?.msg?.contextInfo?.quotedMessage,
    m?.message?.extendedTextMessage?.contextInfo?.quotedMessage
  ]
  for (const cand of directos) {
    const txt = extraerTextoDeMsg(cand)
    if (txt) return txt
  }
  return ''
}

function extraerParametros(args = [], textoActual = '', textoCitado = '') {
  const tokens = []
  if (Array.isArray(args) && args.length) {
    tokens.push(...args)
  } else if (textoActual) {
    tokens.push(...textoActual.trim().split(/\s+/))
  }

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

function esUrlMiniaturaOImagen(urlStr = '', clave = '') {
  const u = String(urlStr).toLowerCase()
  const k = String(clave).toLowerCase()
  if (
    k.includes('thumb') ||
    k.includes('poster') ||
    k.includes('splash') ||
    k.includes('image') ||
    k.includes('img') ||
    k.includes('preview')
  ) {
    return true
  }
  return /_xt\.(jpe?g|png|webp)|\/thumb|\.(jpe?g|png|gif|webp)(\?|$)/i.test(u)
}

function recolectarCandidatosUrl(payload, claveActual = '', profundidad = 0, out = []) {
  if (!payload || profundidad > 6) return out

  if (typeof payload === 'string') {
    const limpio = payload.trim()
    if (/^https?:\/\//i.test(limpio)) {
      out.push({ url: limpio, key: claveActual })
    }
    return out
  }

  if (Array.isArray(payload)) {
    for (const item of payload) {
      recolectarCandidatosUrl(item, claveActual, profundidad + 1, out)
    }
    return out
  }

  if (typeof payload === 'object') {
    const clavesPrioritarias = [
      'direct_link',
      'directLink',
      'download_url',
      'downloadUrl',
      'video_url',
      'videoUrl',
      'stream_url',
      'streamUrl',
      'url',
      'link',
      'file',
      'result'
    ]
    const usadas = new Set()

    for (const clave of clavesPrioritarias) {
      if (clave in payload) {
        usadas.add(clave)
        recolectarCandidatosUrl(payload[clave], clave, profundidad + 1, out)
      }
    }

    for (const [clave, valor] of Object.entries(payload)) {
      if (!usadas.has(clave)) {
        recolectarCandidatosUrl(valor, clave, profundidad + 1, out)
      }
    }
  }

  return out
}

function buscarUrlVideo(payload) {
  const candidatos = recolectarCandidatosUrl(payload)
  const sinMiniatura = candidatos.filter(c => !esUrlMiniaturaOImagen(c.url, c.key))

  const videoExplicito = sinMiniatura.find(c =>
    /\.(mp4|mkv|webm|mov|avi|m3u8)(\?|$)/i.test(c.url) ||
    /video|stream|download/i.test(c.key)
  )
  if (videoExplicito) return videoExplicito.url
  if (sinMiniatura.length) return sinMiniatura[0].url
  return candidatos[0]?.url || null
}

function obtenerNombreMp4(resp, urlStr, fallbackCode) {
  const disposition = resp.headers.get('content-disposition') || ''
  const utfMatch = disposition.match(/filename\*=UTF-8''([^;\r\n]+)/i)
  if (utfMatch?.[1]) {
    try {
      const limpio = decodeURIComponent(utfMatch[1]).trim()
      if (limpio) return limpio.replace(/\.[a-z0-9]{1,8}$/i, '') + '.mp4'
    } catch {}
  }

  const asciiMatch = disposition.match(/filename="?([^";\r\n]+)"?/i)
  if (asciiMatch?.[1]) {
    const limpio = asciiMatch[1].trim()
    if (limpio) return limpio.replace(/\.[a-z0-9]{1,8}$/i, '') + '.mp4'
  }

  try {
    const parsed = new URL(urlStr)
    const ultimoSegmento = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '')
    if (ultimoSegmento) {
      return ultimoSegmento.replace(/\.[a-z0-9]{1,8}$/i, '') + '.mp4'
    }
  } catch {}

  return `${fallbackCode}.mp4`
}

async function guardarStreamEnArchivo(resp, tmpPath) {
  if (!resp.body) {
    const ab = await resp.arrayBuffer()
    await fs.promises.writeFile(tmpPath, Buffer.from(ab))
    return Buffer.byteLength(ab)
  }

  let total = 0
  let proximoLog = 25 * 1024 * 1024

  const contador = new TransformStream
    ? null
    : null

  await pipeline(
    resp.body,
    async function* (source) {
      for await (const chunk of source) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.length
        if (total >= proximoLog) {
          console.log(`[savefilesdl] descargados ${(total / (1024 * 1024)).toFixed(1)} MB...`)
          proximoLog += 25 * 1024 * 1024
        }
        yield buf
      }
    },
    fs.createWriteStream(tmpPath)
  )

  return total
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  let tmpPath = null

  try {
    const textoActual = extraerTextoDeMsg(m)
    const textoCitado = extraerTextoCitado(m)
    const { fileCode, q, hls } = extraerParametros(args, textoActual, textoCitado)

    if (!fileCode) {
      await reaccionar(conn, m, '✖️')
      return m.reply(
        `❖ Pasa el \`file_code\` o enlace de SaveFiles.\n` +
        `Ejemplo: *${usedPrefix}${command} fb5asfuj2snh*\n` +
        `Opcional: *${usedPrefix}${command} fb5asfuj2snh q=h*`
      )
    }

    if (q && !CALIDADES_VALIDAS.has(q)) {
      await reaccionar(conn, m, '✖️')
      return m.reply('⚠️ Calidad `q` no válida. Usa `n`, `h`, `l` u `o`.')
    }

    await reaccionar(conn, m, '🕒')

    const params = new URLSearchParams({
      key: SAVEFILES_API_KEY,
      file_code: fileCode
    })
    if (q) params.set('q', q)
    if (hls) params.set('hls', hls)

    const apiUrl = `${SAVEFILES_BASE_URL}?${params.toString()}`
    console.log('[savefilesdl] 1. consultando API:', fileCode)
    const apiResp = await fetch(apiUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://savefiles.com/'
      }
    })
    const rawText = await apiResp.text()

    let data = null
    try {
      data = JSON.parse(rawText)
    } catch {
      data = rawText
    }

    if (!apiResp.ok || (typeof data === 'object' && data !== null && (data.status === 'error' || data.success === false))) {
      await reaccionar(conn, m, '✖️')
      const detalle =
        (typeof data === 'object' && data !== null && (data.msg || data.message || data.error || data.result)) ||
        `HTTP ${apiResp.status}`
      return m.reply(`⚠︎ No se pudo obtener el enlace directo de SaveFiles.\n> *[Detalle: ${detalle}]*`)
    }

    const downloadUrl = buscarUrlVideo(data)
    console.log('[savefilesdl] 2. downloadUrl:', downloadUrl)
    if (!downloadUrl) {
      await reaccionar(conn, m, '✖️')
      return m.reply('⚠︎ SaveFiles respondió pero no encontré una URL de descarga en la respuesta.')
    }

    console.log('[savefilesdl] 3. descargando archivo a temporal...')
    const fileResp = await fetch(downloadUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://savefiles.com/'
      }
    })
    if (!fileResp.ok) {
      await reaccionar(conn, m, '✖️')
      return m.reply(`⚠︎ Error al descargar el archivo desde SaveFiles (HTTP ${fileResp.status}).`)
    }

    const mimetype = fileResp.headers.get('content-type') || 'application/octet-stream'
    const fileName = obtenerNombreMp4(fileResp, downloadUrl, fileCode)

    if (mimetype.startsWith('image/') || /_xt\.(jpe?g|png|webp)/i.test(downloadUrl)) {
      await reaccionar(conn, m, '✖️')
      return m.reply('⚠️ SaveFiles devolvió una imagen/miniatura en vez del video.')
    }

    tmpPath = path.join(os.tmpdir(), `sf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${fileName}`)
    const bytesDescargados = await guardarStreamEnArchivo(fileResp, tmpPath)
    const sizeReal = fs.existsSync(tmpPath) ? fs.statSync(tmpPath).size : bytesDescargados

    if (!sizeReal) {
      await reaccionar(conn, m, '✖️')
      return m.reply('⚠️ El archivo descargado llegó vacío.')
    }

    console.log('[savefilesdl] 4. enviando como documento MP4:', {
      fileName,
      mb: (sizeReal / (1024 * 1024)).toFixed(2)
    })

    await conn.sendMessage(
      m.chat,
      {
        document: { url: tmpPath },
        mimetype: 'video/mp4',
        fileName,
        caption: `❀ *SaveFiles* • \`${fileCode}\``
      },
      { quoted: m }
    )

    await reaccionar(conn, m, '✔️')
  } catch (error) {
    console.error('Error en savefilesdl:', error)
    await reaccionar(conn, m, '✖️')
    await m.reply(
      `> ✿︎ Ocurrió un error al descargar desde SaveFiles.\n> *[Detalle: ${error.message}]*`
    )
  } finally {
    if (tmpPath) {
      fs.promises.unlink(tmpPath).catch(() => {})
    }
  }
}

handler.help = ['savefilesdl', 'sfdl']
handler.tags = ['downloader']
handler.command = ['savefilesdl', 'sfdl']

export default handler
