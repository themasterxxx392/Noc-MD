import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)
const UPLOAD_URL = 'https://evogb.win/api/upload'
const MAX_IMAGENES = 40
const MAX_BYTES = 25 * 1024 * 1024
const sesiones = new Map()
const locks = new Set()

function getInfo() {
  return globalThis.info || global.info || {}
}

function extDesdeMime(mime) {
  const m = String(mime || '').toLowerCase()
  if (m.includes('png')) return 'png'
  if (m.includes('webp')) return 'webp'
  return 'jpg'
}

function resolverImagen(m) {
  const lista = [m.quoted, m].filter(Boolean)
  for (let i = 0; i < lista.length; i++) {
    const t = lista[i]
    const img = (t.message && t.message.imageMessage) || t.msg || t
    const mime = img && img.mimetype ? img.mimetype : (t.mtype === 'imageMessage' ? 'image/jpeg' : '')
    if (/image\/(png|jpe?g|webp)/i.test(mime)) {
      return { target: t, mime: mime }
    }
  }
  return null
}

async function subirEvogb(buf, mime, nombre) {
  const fd = new FormData()
  fd.append('file', new Blob([buf], { type: mime || 'image/jpeg' }), nombre)
  const r = await fetch(UPLOAD_URL, { method: 'POST', body: fd })
  const txt = await r.text()
  let j = null
  try { j = JSON.parse(txt) } catch { j = null }
  if (!r.ok || !j || !j.url) {
    throw new Error((j && (j.message || j.error)) || `Upload HTTP ${r.status}`)
  }
  return j.url
}

async function pdfDesdeApi(urls) {
  const info = getInfo()
  const base = String(info.evogb || 'https://api.evogb.org').replace(/\/+$/, '')
  const key = info.evogbkey || ''
  if (!key || !urls.length) return null

  const u = new URL(`${base}/api/converter-img-to-pdf`)
  u.searchParams.set('key', key)
  u.searchParams.set('method', 'url')
  u.searchParams.set('url', urls[0])
  u.searchParams.set('orientation', 'portrait')
  u.searchParams.set('pagesize', 'fit')
  u.searchParams.set('margin', '0')

  const r = await fetch(u.toString(), { signal: AbortSignal.timeout(45000) })
  if (!r.ok) return null

  const ct = String(r.headers.get('content-type') || '').toLowerCase()
  if (ct.includes('pdf')) {
    const b = Buffer.from(await r.arrayBuffer())
    return b.subarray(0, 4).toString() === '%PDF' ? b : null
  }

  const raw = await r.text()
  let j = null
  try { j = JSON.parse(raw) } catch { return null }
  const outUrl = (j && j.data && j.data.url) || j.url || (j && j.result && j.result.url) || ''
  if (!outUrl) return null

  const dr = await fetch(outUrl, { signal: AbortSignal.timeout(45000) })
  if (!dr.ok) return null
  const b = Buffer.from(await dr.arrayBuffer())
  return b.subarray(0, 4).toString() === '%PDF' ? b : null
}

async function pdfConFfmpeg(buffers, exts, outPath) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'img2pdf_'))
  const pagePdfs = []
  try {
    for (let i = 0; i < buffers.length; i++) {
      const inFile = path.join(dir, `p${i}.${exts[i]}`)
      const onePdf = path.join(dir, `p${i}.pdf`)
      await fs.promises.writeFile(inFile, buffers[i])
      await execFileAsync('ffmpeg', [
        '-y',
        '-i', inFile,
        '-vf', 'scale=1240:-2:force_original_aspect_ratio=decrease',
        onePdf
      ])
      pagePdfs.push(onePdf)
    }

    if (pagePdfs.length === 1) {
      await fs.promises.copyFile(pagePdfs[0], outPath)
      return
    }

    const listFile = path.join(dir, 'list.txt')
    const lines = pagePdfs.map(p => `file '${p.replace(/'/g, "'\\''")}'`).join('\n')
    await fs.promises.writeFile(listFile, lines)
    await execFileAsync('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', outPath])
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  const sub = String((args && args[0]) || '').toLowerCase()
  const keySes = `${m.chat}:${m.sender}`

  if (sub === 'clear' || sub === 'cancel') {
    sesiones.delete(keySes)
    return conn.reply(m.chat, '❖ Sesión de PDF cancelada.', m)
  }

  if (sub === 'done') {
    const ses = sesiones.get(keySes)
    if (!ses || !ses.items.length) {
      return conn.reply(m.chat, `❖ No tienes imágenes guardadas. Responde a una imagen con \`${usedPrefix + command}\`.`, m)
    }

    const lockKey = `done:${keySes}`
    if (locks.has(lockKey)) return
    locks.add(lockKey)

    await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })
    const outPath = path.join(os.tmpdir(), `evogb_${Date.now()}.pdf`)

    try {
      let pdfBuf = null
      if (ses.items.length === 1) {
        pdfBuf = await pdfDesdeApi([ses.items[0].url])
      }

      if (!pdfBuf) {
        const bufs = ses.items.map(x => x.buf)
        const exts = ses.items.map(x => x.ext)
        await pdfConFfmpeg(bufs, exts, outPath)
        pdfBuf = await fs.promises.readFile(outPath)
      } else {
        await fs.promises.writeFile(outPath, pdfBuf)
      }

      const total = ses.items.length
      sesiones.delete(keySes)

      await conn.sendMessage(m.chat, {
        document: { url: outPath },
        mimetype: 'application/pdf',
        fileName: 'imagenes.pdf',
        caption: `*[ IMG TO PDF ]*\n\n> ❒ *Páginas:* ${total}`
      }, { quoted: m })

      await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })
    } catch (e) {
      await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })
      await conn.reply(m.chat, `> ✿︎ Ocurrió un error al generar el PDF.\n> *[Detalle: ${e.message}]*`, m)
    } finally {
      locks.delete(lockKey)
      await fs.promises.unlink(outPath).catch(() => {})
    }
    return
  }

  const img = resolverImagen(m)
  if (!img) {
    return conn.reply(m.chat, `❖ Responde a una imagen con \`${usedPrefix + command}\` para guardarla.\n\n> ❒ *Finalizar:* \`${usedPrefix + command} done\`\n> ❒ *Cancelar:* \`${usedPrefix + command} clear\``, m)
  }

  const lockKey = `add:${keySes}`
  if (locks.has(lockKey)) return
  locks.add(lockKey)

  await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

  try {
    const buf = await img.target.download()
    if (!buf || !buf.length) throw new Error('No se pudo descargar la imagen')
    if (buf.length > MAX_BYTES) throw new Error('Imagen supera 25 MB')

    const ext = extDesdeMime(img.mime)
    const url = await subirEvogb(buf, img.mime, `img_${Date.now()}.${ext}`)

    const ses = sesiones.get(keySes) || { items: [] }
    if (ses.items.length >= MAX_IMAGENES) {
      throw new Error(`Límite de ${MAX_IMAGENES} imágenes alcanzado`)
    }

    ses.items.push({ buf: Buffer.from(buf), ext: ext, url: url })
    sesiones.set(keySes, ses)

    await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })
    await conn.reply(m.chat, `ⴵ Guardada *#${ses.items.length}* para el PDF. Usa \`${usedPrefix + command} done\` para generar.`, m)
  } catch (e) {
    await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })
    await conn.reply(m.chat, `> ✿︎ Ocurrió un error al guardar la imagen.\n> *[Detalle: ${e.message}]*`, m)
  } finally {
    locks.delete(lockKey)
  }
}

handler.help = ['imgtopdf']
handler.tags = ['tools']
handler.command = ['imgtopdf']

export default handler
