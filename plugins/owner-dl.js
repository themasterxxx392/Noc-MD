import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import axios from 'axios'
import * as cheerio from 'cheerio'

const execFileAsync = promisify(execFile)
const CONCURRENCY = 6
const TARGET_ALTO = 3600
const MIN_PASO = 1800
const MAX_PASO = 4800
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Referer': 'https://dragontranslation.org/'
}
const locks = new Set()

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

async function detectarFilasHueco(inPath, width, height) {
  const sampleW = 64
  const sampleH = Math.max(64, Math.min(4000, Math.round((height * sampleW) / Math.max(1, width))))
  try {
    const { stdout } = await execFileAsync('ffmpeg', [
      '-v', 'error',
      '-i', inPath,
      '-vf', `scale=${sampleW}:${sampleH},format=gray`,
      '-f', 'rawvideo',
      '-'
    ], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 25000 })

    const raw = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)
    if (raw.length < sampleW * sampleH) return null

    const rowMeans = new Float64Array(sampleH)
    const rowVars = new Float64Array(sampleH)

    for (let sy = 0; sy < sampleH; sy++) {
      const base = sy * sampleW
      let sum = 0
      let sumSq = 0
      for (let sx = 0; sx < sampleW; sx++) {
        const v = raw[base + sx]
        sum += v
        sumSq += v * v
      }
      const mean = sum / sampleW
      rowMeans[sy] = mean
      rowVars[sy] = Math.max(0, (sumSq / sampleW) - (mean * mean))
    }

    const scores = new Float64Array(sampleH)
    for (let sy = 0; sy < sampleH; sy++) {
      const prev = sy > 0 ? rowMeans[sy - 1] : rowMeans[sy]
      const next = sy + 1 < sampleH ? rowMeans[sy + 1] : rowMeans[sy]
      const delta = (Math.abs(rowMeans[sy] - prev) + Math.abs(next - rowMeans[sy])) * 0.5
      scores[sy] = rowVars[sy] + (delta * 18)
    }

    return { scores: scores, sampleH: sampleH, scaleY: height / sampleH }
  } catch {
    return null
  }
}

function elegirCorte(yActual, height, mapa) {
  const restante = height - yActual
  if (restante <= MAX_PASO) return height

  const minY = yActual + MIN_PASO
  const maxY = Math.min(height - 200, yActual + MAX_PASO)
  if (!mapa || maxY <= minY) {
    return Math.min(height, yActual + TARGET_ALTO)
  }

  const sStart = Math.max(1, Math.floor(minY / mapa.scaleY))
  const sEnd = Math.min(mapa.sampleH - 2, Math.ceil(maxY / mapa.scaleY))
  if (sEnd <= sStart) return Math.min(height, yActual + TARGET_ALTO)

  let mejorScore = Infinity
  let mejorSy = Math.round((yActual + TARGET_ALTO) / mapa.scaleY)

  for (let sy = sStart; sy <= sEnd; sy++) {
    const s = (mapa.scores[sy - 1] + mapa.scores[sy] + mapa.scores[sy + 1]) / 3
    if (s < mejorScore) {
      mejorScore = s
      mejorSy = sy
    }
  }

  const corte = Math.round(mejorSy * mapa.scaleY)
  if (corte <= yActual + 300 || corte >= height) {
    return Math.min(height, yActual + TARGET_ALTO)
  }
  return corte
}

async function dividirTiraPorHuecos(buf, dir) {
  const dims = leerDimensionesJpeg(buf)
  if (dims.height <= MAX_PASO) {
    return [{ buf: buf, width: dims.width, height: dims.height }]
  }

  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  const inPath = path.join(dir, `in_${id}.jpg`)
  await fs.promises.writeFile(inPath, buf)

  const partes = []
  try {
    const mapa = await detectarFilasHueco(inPath, dims.width, dims.height)
    let y = 0
    let idx = 0

    while (y < dims.height) {
      const corteY = elegirCorte(y, dims.height, mapa)
      const h = Math.max(1, corteY - y)
      const outPath = path.join(dir, `part_${id}_${idx++}.jpg`)

      await execFileAsync('ffmpeg', [
        '-y',
        '-i', inPath,
        '-vf', `crop=${dims.width}:${h}:0:${y}`,
        '-q:v', '4',
        outPath
      ], { timeout: 30000 })

      const pBuf = await fs.promises.readFile(outPath)
      if (pBuf.length > 500) {
        const pDims = leerDimensionesJpeg(pBuf)
        partes.push({ buf: pBuf, width: pDims.width, height: pDims.height })
      }
      await fs.promises.unlink(outPath).catch(() => {})
      y = corteY
    }
  } catch {
    return [{ buf: buf, width: dims.width, height: dims.height }]
  } finally {
    await fs.promises.unlink(inPath).catch(() => {})
  }

  return partes.length ? partes : [{ buf: buf, width: dims.width, height: dims.height }]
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

  objs.push({ id: 1, header: `<< /Type /Catalog /Pages 2 0 R >>`, body: null, footer: '' })
  objs.push({ id: 2, header: `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`, body: null, footer: '' })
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

async function getChapterData(url, chapterNumber) {
  let targetUrl = url
  if (targetUrl.includes('/manga/') && !targetUrl.includes('/capitulo-')) {
    targetUrl = targetUrl.replace(/\/+$/, '')
    targetUrl = `${targetUrl}/capitulo-${chapterNumber}/`
  }

  const { data: html } = await axios.get(targetUrl, { headers: HEADERS, timeout: 30000 })
  const $ = cheerio.load(html)

  let title = 'Dragon Translation'
  const pageTitleTag = $('title').first().text() || ''
  if (pageTitleTag) {
    title = pageTitleTag.replace(/\s*[-–—]\s*Dragon Translation.*$/, '').trim()
  }

  const imageUrls = []
  $('.reading-content img, .page-break img, .chapter-content img, .entry-content img').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src') || $(el).attr('data-lazy-src') || $(el).attr('srcset')
    if (src) imageUrls.push(src.split(',')[0].trim().split(' ')[0])
  })

  if (imageUrls.length === 0) {
    $('img').each((_, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || $(el).attr('data-lazy-src')
      if (src && !src.includes('logo') && !src.includes('avatar') && !src.includes('cover') && !src.includes('icon') && !src.includes('banner')) {
        imageUrls.push(src)
      }
    })
  }

  const cleanUrls = imageUrls.map(img => {
    if (!img) return null
    if (img.startsWith('//')) return 'https:' + img
    if (img.startsWith('/')) return 'https://dragontranslation.org' + img
    return img
  }).filter(Boolean)

  return { title: title || `Capítulo ${chapterNumber}`, images: cleanUrls }
}

async function downloadPage(imageUrl, workDir) {
  try {
    const res = await axios.get(imageUrl, { responseType: 'arraybuffer', headers: HEADERS, timeout: 25000 })
    const buf = Buffer.from(res.data)
    if (!buf.length) return []
    return await dividirTiraPorHuecos(buf, workDir)
  } catch {
    return []
  }
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length)
  let nextIndex = 0

  async function worker() {
    while (nextIndex < items.length) {
      const current = nextIndex++
      try {
        results[current] = await mapper(items[current], current)
      } catch {
        results[current] = []
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker())
  await Promise.all(workers)
  return results
}

const handler = async (m, { conn, args, command }) => {
  if (!args[0]) {
    return m.reply(`❖ Ingresa un enlace de Dragon Translation.\n\n> ❒ *Capítulo:* .${command} https://dragontranslation.org/manga/un-mundo-sin-hombres/ 1\n> ❒ *Rango:* .${command} https://dragontranslation.org/manga/un-mundo-sin-hombres/ 1-5\n> ❒ *Info:* .${command} https://dragontranslation.org/manga/un-mundo-sin-hombres/ info`)
  }

  const url = args[0]
  if (!url.includes('dragontranslation')) {
    return m.reply('> ✿︎ Ocurrió un error al validar el enlace.\n> *[Detalle: URL no válida de Dragon Translation]*')
  }

  const chapterArg = args[1] ? args[1].trim() : undefined
  if (url.includes('/manga/') && !url.includes('/capitulo-') && !chapterArg) {
    return m.reply(`❖ Falta el número o rango de capítulos.\n\n> ❒ *Ejemplo:* .${command} ${url} 1\n> ❒ *Rango:* .${command} ${url} 1-5`)
  }

  if (chapterArg && chapterArg.toLowerCase() === 'info') {
    try {
      const { data: html } = await axios.get(url, { headers: HEADERS, timeout: 30000 })
      const $ = cheerio.load(html)
      const pageTitle = $('title').first().text() || ''
      const seriesName = pageTitle.replace(/\s*[-–—]\s*Dragon Translation.*$/, '').trim() || 'Esta serie'

      let coverImg = ''
      $('.summary_image img, .tab-summary img, .profile-manga img, img.wp-post-image').each((_, el) => {
        const src = $(el).attr('data-src') || $(el).attr('src') || $(el).attr('data-lazy-src')
        if (src && !coverImg && !src.includes('logo')) coverImg = src
      })

      if (coverImg.startsWith('//')) coverImg = 'https:' + coverImg
      else if (coverImg.startsWith('/')) coverImg = 'https://dragontranslation.org' + coverImg

      const chapterNumbers = []
      $('.listing-chapters_wrap li a, li.wp-manga-chapter a, .version-chap li a').each((_, el) => {
        const href = $(el).attr('href') || ''
        const text = $(el).text() || ''
        if (href.includes('/capitulo-')) {
          const match = href.match(/capitulo-(\d+(?:\.\d+)?)/i) || text.match(/Cap[ií]tulo\s*(\d+(?:\.\d+)?)/i)
          if (match) {
            const num = parseFloat(match[1])
            if (!chapterNumbers.includes(num)) chapterNumbers.push(num)
          }
        }
      })

      chapterNumbers.sort((a, b) => a - b)
      const listText = chapterNumbers.length > 0 ? `\n\n> ❒ *Capítulos:* ${chapterNumbers.join(', ')}` : ''
      const caption = `*[ ${seriesName} ]*\n\n> ❒ *Total de capítulos:* ${chapterNumbers.length}${listText}`

      if (coverImg) {
        return await conn.sendMessage(m.chat, { image: { url: coverImg }, caption: caption }, { quoted: m })
      }
      return m.reply(caption)
    } catch (error) {
      return m.reply(`> ✿︎ Ocurrió un error al consultar la serie.\n> *[Detalle: ${error.message || error}]*`)
    }
  }

  const rangeMatch = chapterArg ? chapterArg.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/) : null
  let targetChapterNumber = chapterArg
  if (url.includes('/capitulo-')) {
    const matchCap = url.match(/capitulo-(\d+(?:\.\d+)?)/i)
    if (matchCap) targetChapterNumber = matchCap[1]
  }

  if (!rangeMatch && (!targetChapterNumber || !/^\d+(\.\d+)?$/.test(targetChapterNumber))) {
    return m.reply('> ✿︎ Ocurrió un error al leer el capítulo.\n> *[Detalle: Número o rango inválido]*')
  }

  const lockKey = `dragon:${m.chat}:${url}:${chapterArg || targetChapterNumber}`
  if (locks.has(lockKey)) return
  locks.add(lockKey)

  await conn.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })
  const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dragon_'))
  const outPath = path.join(workDir, 'out.pdf')

  try {
    const collected = []
    let seriesTitleName = 'Manga'
    let labelCap = ''

    if (rangeMatch) {
      const start = parseFloat(rangeMatch[1])
      const end = parseFloat(rangeMatch[2])
      if (start > end) throw new Error('El rango inicial no puede ser mayor al final')
      labelCap = `Del ${start} al ${end}`

      for (let chapNum = start; chapNum <= end; chapNum++) {
        const { title, images } = await getChapterData(url, chapNum)
        if (!images || !images.length) continue
        seriesTitleName = title.replace(/\s*-\s*Cap[ií]tulo.*$/i, '').trim()
        const pages = await mapWithConcurrency(images, CONCURRENCY, (imgUrl) => downloadPage(imgUrl, workDir))
        for (let i = 0; i < pages.length; i++) {
          for (let j = 0; j < pages[i].length; j++) collected.push(pages[i][j])
        }
      }
    } else {
      labelCap = `${targetChapterNumber}`
      const { title, images } = await getChapterData(url, targetChapterNumber)
      if (!images || !images.length) throw new Error('No se encontraron imágenes en el capítulo')
      seriesTitleName = title
      const pages = await mapWithConcurrency(images, CONCURRENCY, (imgUrl) => downloadPage(imgUrl, workDir))
      for (let i = 0; i < pages.length; i++) {
        for (let j = 0; j < pages[i].length; j++) collected.push(pages[i][j])
      }
    }

    if (!collected.length) throw new Error('No se pudo descargar ninguna página')

    const pdfBuf = construirPdfDesdeJpegs(collected)
    await fs.promises.writeFile(outPath, pdfBuf)

    const safeName = `${seriesTitleName}_${rangeMatch ? `Caps_${rangeMatch[1]}_${rangeMatch[2]}` : `Cap_${targetChapterNumber}`}`
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 80)

    await conn.sendMessage(m.chat, {
      document: { url: outPath },
      mimetype: 'application/pdf',
      fileName: `${safeName}.pdf`,
      caption: `*[ ${seriesTitleName} ]*\n\n> ❒ *Capítulo(s):* ${labelCap}\n> ❒ *Páginas:* ${collected.length}\n> ❒ *Fuente:* Dragon Translation`
    }, { quoted: m })

    await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })
  } catch (error) {
    await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })
    await m.reply(`> ✿︎ Ocurrió un error al generar el PDF.\n> *[Detalle: ${error.message || error}]*`)
  } finally {
    locks.delete(lockKey)
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

handler.command = ['dragon', 'dragontranslation']
export default handler
