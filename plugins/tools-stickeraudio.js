import { execFile } from 'child_process'
import { promisify } from 'util'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import webp from 'node-webpmux'
import * as baileys from '@whiskeysockets/baileys'

const { proto, prepareWAMessageMedia } = baileys.proto ? baileys : baileys.default
const run = promisify(execFile)

const DIR = path.join(process.cwd(), 'database', 'stickeraudios')
const INDICE = path.join(DIR, 'index.json')
const MAX_SEGUNDOS = 30
const MAX_ENTRADA = 25 * 1024 * 1024
const MAX_WEBP = 950 * 1024
const CALIDADES = [30, 20, 12]
const ocupados = new Set()

function instalarParche() {
  const Msg = proto.Message
  if (Msg.encode.__sonido) return

  const encodeSticker = Msg.StickerMessage.encode
  Msg.StickerMessage.encode = function (m, w) {
    const writer = encodeSticker.call(this, m, w)
    if (m && m.__audio) writer.uint32(210).bytes(Msg.AudioMessage.encode(m.__audio).finish())
    return writer
  }

  const encodeMensaje = Msg.encode
  Msg.encode = function (m, w) {
    const writer = encodeMensaje.call(this, m, w)
    if (m && m.__sonido) writer.uint32(1074).bytes(m.__sonido)
    return writer
  }
  Msg.encode.__sonido = true
}

function construirMensaje(stickerMsg, audioMsg) {
  const Msg = proto.Message
  const sticker = Msg.StickerMessage.create(stickerMsg)
  sticker.__audio = audioMsg

  const interno = Msg.create({ stickerMessage: sticker })
  const futuro = Msg.FutureProofMessage.encode(Msg.FutureProofMessage.create({ message: interno })).finish()

  const contenido = Msg.create({ stickerMessage: sticker })
  contenido.__sonido = futuro
  return contenido
}

try {
  instalarParche()
} catch (e) {
  console.error('Error instalando el parche de stickers con sonido:', e.message)
}

const claveUsuario = (jid) => String(jid).split('@')[0].replace(/\D/g, '')
const rutaAudio = (clave) => path.join(DIR, `${clave}.ogg`)
const temporal = (ext) => path.join(os.tmpdir(), `sa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`)
const limpiar = (...archivos) => archivos.forEach(f => fs.promises.unlink(f).catch(() => {}))
const infoFfmpeg = (archivo) => run('ffmpeg', ['-hide_banner', '-i', archivo]).then(r => r.stderr, e => e.stderr || '')

const leerDuracion = (info) => {
  const d = String(info).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  return d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0
}

function leerIndice() {
  try {
    return JSON.parse(fs.readFileSync(INDICE, 'utf8'))
  } catch {
    return {}
  }
}

function guardarIndice(indice) {
  fs.mkdirSync(DIR, { recursive: true })
  fs.writeFileSync(INDICE, JSON.stringify(indice, null, 2))
}

function tipoImagen(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg'
  if (b[0] === 0x89 && b[1] === 0x50) return 'png'
  if (b.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (b.subarray(0, 3).toString('ascii') === 'GIF') return 'gif'
  return 'jpg'
}

async function convertirAudio(buffer) {
  const entrada = temporal('bin')
  const salida = temporal('ogg')
  fs.writeFileSync(entrada, buffer)

  try {
    const info = await infoFfmpeg(entrada)
    if (!/Audio:/.test(info)) throw new Error('No encontré audio en ese archivo.')
    const original = leerDuracion(info)

    await run('ffmpeg', [
      '-y', '-nostdin', '-threads', '2', '-i', entrada, '-t', String(MAX_SEGUNDOS), '-vn',
      '-filter_complex', '[0:a]aresample=48000:async=1,loudnorm=I=-16:TP=-1.5:LRA=11[a]',
      '-map', '[a]', '-c:a', 'libopus', '-b:a', '48k', '-vbr', 'on', '-application', 'voip',
      '-ac', '1', '-ar', '48000', salida
    ], { timeout: 60000 })

    const segundos = Math.max(1, Math.min(MAX_SEGUNDOS, Math.ceil(leerDuracion(await infoFfmpeg(salida)))))
    return { ogg: fs.readFileSync(salida), segundos, recortado: original > MAX_SEGUNDOS + 0.5 }
  } finally {
    limpiar(entrada, salida)
  }
}

async function codificarWebp(args, salida, estatico = false) {
  let resultado
  const extraFlags = estatico ? ['-frames:v', '1'] : ['-loop', '0']
  for (const calidad of CALIDADES) {
    await run(
      'ffmpeg',
      [...args, '-q:v', String(calidad), '-compression_level', estatico ? '4' : '6', ...extraFlags, '-an', salida],
      { timeout: 90000 }
    )
    resultado = fs.readFileSync(salida)
    if (resultado.length <= MAX_WEBP) return resultado
  }
  throw new Error('El sticker pesa demasiado, prueba con algo más corto o simple.')
}

const FILTRO = 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,format=rgba'

async function videoASticker(buffer) {
  const entrada = temporal('mp4')
  const salida = temporal('webp')
  fs.writeFileSync(entrada, buffer)
  try {
    return await codificarWebp([
      '-y', '-nostdin', '-threads', '2', '-i', entrada, '-t', String(MAX_SEGUNDOS),
      '-vf', `setpts=PTS-STARTPTS,fps=12,${FILTRO}`, '-vcodec', 'libwebp', '-preset', 'default'
    ], salida, false)
  } finally {
    limpiar(entrada, salida)
  }
}

async function imagenASticker(buffer, segundos) {
  const ext = tipoImagen(buffer)
  const esAnimadoWebp = ext === 'webp' && buffer.includes(Buffer.from('ANIM'))
  const entrada = temporal(ext)
  const salida = temporal('webp')
  fs.writeFileSync(entrada, buffer)
  try {
    if (!esAnimadoWebp) {
      return await codificarWebp(
        ['-y', '-nostdin', '-threads', '2', '-i', entrada, '-vf', FILTRO, '-vcodec', 'libwebp', '-preset', 'picture'],
        salida,
        true
      )
    }
    return await codificarWebp(
      ['-y', '-nostdin', '-threads', '2', '-loop', '1', '-t', String(segundos), '-i', entrada, '-vf', `fps=12,${FILTRO}`, '-vcodec', 'libwebp'],
      salida,
      false
    )
  } finally {
    limpiar(entrada, salida)
  }
}

async function agregarExif(webpBuffer, packname, author) {
  const img = new webp.Image()
  await img.load(webpBuffer)

  const json = {
    'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
    'sticker-pack-name': packname,
    'sticker-pack-publisher': author,
    'emojis': ['']
  }

  const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8')
  const cabecera = Buffer.from([
    0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
    0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ])
  cabecera.writeUInt32LE(jsonBuf.length, 14)

  img.exif = Buffer.concat([cabecera, jsonBuf])
  return await img.save(null)
}

async function enviarStickerConAudio(conn, chat, stickerBuffer, oggBuffer, segundos) {
  const stickerMedia = await prepareWAMessageMedia({ sticker: stickerBuffer }, { upload: conn.waUploadToServer })
  const audioMedia = await prepareWAMessageMedia({
    audio: oggBuffer,
    mimetype: 'audio/ogg; codecs=opus',
    ptt: true,
    seconds: segundos
  }, { upload: conn.waUploadToServer })

  if (!stickerMedia?.stickerMessage || !audioMedia?.audioMessage) {
    throw new Error('No se pudieron subir los archivos a WhatsApp.')
  }

  instalarParche()

  const contenido = construirMensaje(
    { ...stickerMedia.stickerMessage, isAnimated: true, stickerSentTs: Date.now() },
    { ...audioMedia.audioMessage, seconds: segundos }
  )

  const messageId = '3EB0' + crypto.randomBytes(9).toString('hex').toUpperCase()
  await conn.relayMessage(chat, contenido, { messageId })
}

function tipoCitado(q) {
  const mime = (q.msg || q).mimetype || ''
  const tipo = q.mediaType || ''
  const sticker = /sticker/i.test(tipo) || mime === 'image/webp'
  return {
    sticker,
    audio: /audio/i.test(mime) || /audio/i.test(tipo),
    video: /video/i.test(mime) || /video/i.test(tipo),
    imagen: !sticker && (/image/i.test(mime) || /image/i.test(tipo))
  }
}

async function descargar(q) {
  const buffer = await q.download()
  if (!buffer || !buffer.length) throw new Error('No pude descargar el archivo.')
  if (buffer.length > MAX_ENTRADA) throw new Error('El archivo pesa demasiado (máx. 25 MB).')
  return buffer
}

async function guardarAudio(m, conn, usedPrefix) {
  const q = m.quoted
  const t = q ? tipoCitado(q) : {}

  if (!q || !(t.audio || t.video)) {
    return conn.reply(m.chat, `❖ Responde con *${usedPrefix}saveaudio* a una nota de voz, audio (mp3, etc.) o video.\n\n> ✩ Después úsalo con *${usedPrefix}saudio* respondiendo a una imagen o sticker.`, m)
  }

  await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

  try {
    const origen = await descargar(q)
    const { ogg, segundos, recortado } = await convertirAudio(origen)

    const clave = claveUsuario(m.sender)
    const indice = leerIndice()
    const reemplazo = !!indice[clave]

    fs.mkdirSync(DIR, { recursive: true })
    fs.writeFileSync(rutaAudio(clave), ogg)
    indice[clave] = { segundos }
    guardarIndice(indice)

    await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })
    return conn.reply(m.chat, `❖ Tu audio quedó guardado (${segundos}s).${reemplazo ? '\n> ✩ Reemplazó tu audio anterior.' : ''}${recortado ? `\n> ✩ Se guardaron solo los primeros ${MAX_SEGUNDOS} segundos.` : ''}\n\n> ➩ Úsalo con *${usedPrefix}saudio* respondiendo a una imagen o sticker.`, m)
  } catch (e) {
    console.error('Error en saveaudio:', e.message)
    await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })
    return conn.reply(m.chat, `> ✿︎ Ocurrió un error al guardar el audio.\n> *[Detalle: ${e.message}]*`, m)
  }
}

async function crearSticker(m, conn, usedPrefix) {
  const q = m.quoted
  const t = q ? tipoCitado(q) : {}

  if (!q || !(t.video || t.imagen || t.sticker)) {
    return conn.reply(m.chat, `❖ Responde con *${usedPrefix}saudio* a un video, imagen o sticker.\n\n> ✩ Video: lo convierte en sticker con su sonido.\n> ✩ Imagen o sticker: le pone tu audio guardado (*${usedPrefix}saveaudio*).`, m)
  }

  const clave = claveUsuario(m.sender)
  const guardado = leerIndice()[clave]
  const tieneGuardado = !!guardado && fs.existsSync(rutaAudio(clave))

  if (!t.video && !tieneGuardado) {
    return conn.reply(m.chat, `⚠️ No tienes un audio guardado.\n\n> ✩ Responde a una nota de voz, audio o video usando *${usedPrefix}saveaudio*.`, m)
  }

  await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

  try {
    const original = await descargar(q)
    const paquete = global.info?.packname || 'Sticker'
    const autor = global.info?.author || ''

    let sticker
    let ogg
    let segundos

    if (t.video) {
      try {
        const audio = await convertirAudio(original)
        ogg = audio.ogg
        segundos = audio.segundos
      } catch {
        if (!tieneGuardado) throw new Error(`El video no tiene audio. Guarda uno con ${usedPrefix}saveaudio y vuelve a intentar.`)
        ogg = fs.readFileSync(rutaAudio(clave))
        segundos = guardado.segundos
      }
      sticker = await agregarExif(await videoASticker(original), paquete, autor)
    } else {
      ogg = fs.readFileSync(rutaAudio(clave))
      segundos = guardado.segundos
      const baseSticker = (t.sticker && original.includes(Buffer.from('ANIM')))
        ? original
        : await imagenASticker(original, segundos)
      sticker = await agregarExif(baseSticker, paquete, autor)
    }

    await enviarStickerConAudio(conn, m.chat, sticker, ogg, segundos)
    await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })
  } catch (e) {
    console.error('Error en saudio:', e.message)
    await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })
    return conn.reply(m.chat, `> ✿︎ Ocurrió un error al crear el sticker con audio.\n> *[Detalle: ${e.message}]*`, m)
  }
}

async function borrarAudio(m, conn) {
  const clave = claveUsuario(m.sender)
  const indice = leerIndice()

  if (!indice[clave]) {
    return conn.reply(m.chat, '⚠️ No tienes ningún audio guardado.', m)
  }

  fs.promises.unlink(rutaAudio(clave)).catch(() => {})
  delete indice[clave]
  guardarIndice(indice)
  return conn.reply(m.chat, '❖ Tu audio guardado fue eliminado.', m)
}

let handler = async (m, { conn, usedPrefix, command }) => {
  const cmd = command.toLowerCase()

  if (cmd === 'delaudio') return borrarAudio(m, conn)

  if (ocupados.has(m.sender)) return
  ocupados.add(m.sender)

  try {
    if (cmd === 'saveaudio') return await guardarAudio(m, conn, usedPrefix)
    return await crearSticker(m, conn, usedPrefix)
  } finally {
    ocupados.delete(m.sender)
  }
}

handler.help = ['stickeraudio', 'saudio', 'saveaudio', 'delaudio']
handler.tags = ['sticker']
handler.command = ['stickeraudio', 'saudio', 'saveaudio', 'delaudio']

export default handler
