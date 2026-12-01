import { downloadContentFromMessage } from '@whiskeysockets/baileys'

const PIXELDRAIN_API_KEY = 'b9519bf5-368c-40f4-bd1b-3ed4ced3350a'

const TIPOS_MEDIA = {
  imageMessage: { tipo: 'image', ext: 'jpg' },
  videoMessage: { tipo: 'video', ext: 'mp4' },
  audioMessage: { tipo: 'audio', ext: 'mp3' },
  documentMessage: { tipo: 'document', ext: 'bin' },
  stickerMessage: { tipo: 'sticker', ext: 'webp' }
}

async function reaccionar(conn, m, emoji) {
  try {
    if (!conn?.sendMessage || !m?.key) return
    await conn.sendMessage(m.chat, {
      react: {
        text: emoji,
        key: m.key
      }
    })
  } catch {}
}

function extraerMedia(m) {
  const candidatos = [m?.quoted, m]
  for (const msg of candidatos) {
    if (!msg) continue
    const base = msg?.msg || msg?.message || msg
    for (const [clave, cfg] of Object.entries(TIPOS_MEDIA)) {
      const data = base?.[clave] || msg?.[clave]
      if (data && typeof data === 'object') {
        const nombreBase = data.fileName || `${cfg.tipo}_${Date.now()}.${cfg.ext}`
        return { tipo: cfg.tipo, contenido: data, nombre: nombreBase }
      }
    }
  }
  return null
}

async function descargarBuffer(media) {
  if (typeof media.contenido?.download === 'function') {
    return await media.contenido.download()
  }
  const stream = await downloadContentFromMessage(media.contenido, media.tipo)
  const chunks = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

const handler = async (m, { conn, usedPrefix, command }) => {
  try {
    const media = extraerMedia(m)
    if (!media) {
      await reaccionar(conn, m, '✖️')
      return m.reply(`❖ Responde a un archivo, imagen, video, audio o documento con *${usedPrefix}${command}*.`)
    }

    await reaccionar(conn, m, '🕒')

    const buffer = await descargarBuffer(media)
    if (!buffer || !buffer.length) {
      await reaccionar(conn, m, '✖️')
      return m.reply('⚠️ No pude descargar el archivo.')
    }

    const authHeader = 'Basic ' + Buffer.from(`:${PIXELDRAIN_API_KEY}`).toString('base64')
    const url = `https://pixeldrain.com/api/file/${encodeURIComponent(media.nombre)}`

    const resp = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: authHeader
      },
      body: buffer
    })

    const data = await resp.json().catch(() => ({}))
    if (!resp.ok || data?.success === false || !data?.id) {
      await reaccionar(conn, m, '✖️')
      const detalle = data?.message || data?.value || `HTTP ${resp.status}`
      return m.reply(`⚠︎ Error al subir a Pixeldrain.\n> *[Detalle: ${detalle}]*`)
    }

    const enlace = `https://pixeldrain.com/u/${data.id}`
    const directo = `https://pixeldrain.com/api/file/${data.id}`

    const texto =
      `❀ *Subido a Pixeldrain*\n\n` +
      `❏ Archivo » \`${media.nombre}\`\n` +
      `♡ Enlace » ${enlace}\n` +
      `❖ Descarga » ${directo}`

    await conn.sendMessage(m.chat, { text: texto }, { quoted: m })
    await reaccionar(conn, m, '✔️')
  } catch (error) {
    console.error('Error en pixeldrain:', error.message)
    await reaccionar(conn, m, '✖️')
    await m.reply(
      `> ✿︎ Ocurrió un error al subir el archivo.\n> *[Detalle: ${error.message}]*`
    )
  }
}

handler.help = ['pixeldrain', 'pd']
handler.tags = ['tools']
handler.command = ['pixeldrain', 'pd']

export default handler
