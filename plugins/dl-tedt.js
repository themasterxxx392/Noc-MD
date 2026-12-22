import fs from 'fs'
import os from 'os'
import path from 'path'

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

function leerDimensionesJpeg(buf) {
  let i = 2
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++
      continue
    }
    const marker = buf[i + 1]
    if (marker === 0xc0 || marker === 0xc2) {
      const h = buf.readUInt16BE(i + 5)
      const w = buf.readUInt16BE(i + 7)
      if (w > 0 && h > 0) return { width: w, height: h }
    }
    const len = buf.readUInt16BE(i + 2)
    if (len < 2) break
    i += 2 + len
  }
  return { width: 736, height: 736 }
}

function construirPdfDesdeJpegs(jpegs) {
  const objs = []
  const pageIds = []
  let nextId = 3

  for (let i = 0; i < jpegs.length; i++) {
    const item = jpegs[i]
    const imgId = nextId++
    const contentId = nextId++
    const pageId = nextId++
    pageIds.push(pageId)

    const w = item.width || 736
    const h = item.height || 736
    const streamCmd = `q ${w} 0 0 ${h} 0 0 cm /Im${i} Do Q\n`

    objs.push({
      id: imgId,
      header: `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${item.buf.length} >>\nstream\n`,
      body: item.buf,
      footer: `\nendstream`
    })

    objs.push({
      id: contentId,
      header: `<< /Length ${Buffer.byteLength(streamCmd, 'latin1')} >>\nstream\n`,
      body: Buffer.from(streamCmd, 'latin1'),
      footer: `endstream`
    })

    objs.push({
      id: pageId,
      header: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
      body: null,
      footer: ''
    })
  }

  objs.push({
    id: 1,
    header: `<< /Type /Catalog /Pages 2 0 R >>`,
    body: null,
    footer: ''
  })

  objs.push({
    id: 2,
    header: `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
    body: null,
    footer: ''
  })

  objs.sort((a, b) => a.id - b.id)

  const parts = [Buffer.from('%PDF-1.4\n', 'latin1')]
  const offsets = [0]
  let pos = parts[0].length

  for (let i = 0; i < objs.length; i++) {
    const o = objs[i]
    offsets.push(pos)
    const head = Buffer.from(`${o.id} 0 obj\n${o.header}`, 'latin1')
    parts.push(head)
    pos += head.length
    if (o.body) {
      parts.push(o.body)
      pos += o.body.length
    }
    const foot = Buffer.from(`${o.footer}\nendobj\n`, 'latin1')
    parts.push(foot)
    pos += foot.length
  }

  const xrefPos = pos
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objs.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }

  const trailer = `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  parts.push(Buffer.from(xref + trailer, 'latin1'))
  return Buffer.concat(parts)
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

async function pdfDesdeApi(url) {
  const info = getInfo()
  const base = String(info.evogb || 'https://api.evogb.org').replace(/\/+$/, '')
  const key = info.evogbkey || ''
  if (!key || !url) return null

  const u = new URL(`${base}/api/converter-img-to-pdf`)
  u.searchParams.set('key', key)
  u.searchParams.set('method', 'url')
  u.searchParams.set('url', url)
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
        pdfBuf = await pdfDesdeApi(ses.items[0].url)
      }

      if (!pdfBuf) {
        const jpegs = ses.items.map(x => {
          const dims = x.ext === 'jpg' ? leerDimensionesJpeg(x.buf) : { width: 736, height: 736 }
          return { buf: x.buf, width: dims.width, height: dims.height }
        })
        pdfBuf = construirPdfDesdeJpegs(jpegs)
      }

      await fs.promises.writeFile(outPath, pdfBuf)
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
