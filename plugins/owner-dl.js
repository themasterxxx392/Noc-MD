import fs from 'fs'
import os from 'os'
import path from 'path'
import axios from 'axios'
import * as cheerio from 'cheerio'
import sharp from 'sharp'

const CONCURRENCY = 6
const MAX_STRIP_HEIGHT = 14500 // Altura máxima al unir tiras (igual que el original)
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Referer': 'https://dragontranslation.org'
}
const locks = new Set()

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

    const w = item.width
    const h = item.height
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
    if (src) {
      imageUrls.push(src.split(',')[0].trim().split(' ')[0])
    }
  })

  if (imageUrls.length === 0) {
    $('img').each((_, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || $(el).attr('data-lazy-src')
      if (src) imageUrls.push(src)
    })
  }

  // Filtrar URLs de publicidad y basura común
  const badKeywords = ['logo', 'avatar', 'cover', 'icon', 'banner', 'brumavale', 'puzzleledge', 'cartel', 'ads', 'promo', 'discord']
  const cleanUrls = imageUrls
    .map(img => {
      if (!img) return null
      if (img.startsWith('//')) return 'https:' + img
      if (img.startsWith('/')) return 'https://dragontranslation.org' + img
      return img
    })
    .filter(img => {
      if (!img) return false
      const lower = img.toLowerCase()
      return !badKeywords.some(word => lower.includes(word))
    })

  return { title: title || `Capítulo ${chapterNumber}`, images: cleanUrls }
}

async function downloadPage(imageUrl) {
  try {
    const res = await axios.get(imageUrl, { responseType: 'arraybuffer', headers: HEADERS, timeout: 25000 })
    const rawBuf = Buffer.from(res.data)
    if (!rawBuf.length) return null

    // Normaliza cualquier formato (WebP, PNG, JPG) a JPEG real y obtiene medidas exactas
    const { data, info } = await sharp(rawBuf)
      .jpeg({ quality: 88 })
      .toBuffer({ resolveWithObject: true })

    // Descartar banners publicitarios por dimensiones exactas (ej. 1000x622) o imágenes muy pequeñas
    if ((info.width === 1000 && info.height === 622) || info.width < 300 || info.height < 200) {
      return null
    }

    return { buf: data, width: info.width, height: info.height }
  } catch {
    return null
  }
}

// Une verticalmente las imágenes consecutivas del mismo ancho para quitar las líneas de corte
async function unirTirasCapitulo(pages) {
  const validas = pages.filter(Boolean)
  if (!validas.length) return []

  const unidas = []
  let grupo = [validas[0]]
  let alturaAcumulada = validas[0].height

  const fusionarGrupo = async (lista) => {
    if (lista.length === 1) return lista[0]
    const ancho = lista[0].width
    const altoTotal = lista.reduce((acc, item) => acc + item.height, 0)
    let topOffset = 0

    const composites = lista.map(item => {
      const comp = { input: item.buf, top: topOffset, left: 0 }
      topOffset += item.height
      return comp
    })

    const mergedBuf = await sharp({
      create: {
        width: ancho,
        height: altoTotal,
        channels: 3,
        background: { r: 255, g: 255, b: 255 }
      }
    })
      .composite(composites)
      .jpeg({ quality: 88 })
      .toBuffer()

    return { buf: mergedBuf, width: ancho, height: altoTotal }
  }

  for (let i = 1; i < validas.length; i++) {
    const actual = validas[i]
    const anterior = grupo[0]

    // Si tiene el mismo ancho (ej. 720px) y al sumarla no excede el límite, la pegamos
    if (actual.width === anterior.width && (alturaAcumulada + actual.height) <= MAX_STRIP_HEIGHT) {
      grupo.push(actual)
      alturaAcumulada += actual.height
    } else {
      unidas.push(await fusionarGrupo(grupo))
      grupo = [actual]
      alturaAcumulada = actual.height
    }
  }

  if (grupo.length > 0) {
    unidas.push(await fusionarGrupo(grupo))
  }

  return unidas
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
        results[current] = null
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker())
  await Promise.all(workers)
  return results
}

const handler = async (m, { conn, args, command }) => {
  if (!args[0]) {
    return m.reply(`❖ Ingresa un enlace de Dragon Translation.\n\n> ❒ *Capítulo:* .${command} https://dragontranslation.org 1\n> ❒ *Rango:* .${command} https://dragontranslation.org 1-5\n> ❒ *Info:* .${command} https://dragontranslation.org info`)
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
  const outPath = path.join(os.tmpdir(), `dragon_${Date.now()}.pdf`)

  try {
    const collected = []
    let seriesTitleName = 'Manga'
    let labelCap = ''

    if (rangeMatch) {
      const start = parseFloat(rangeMatch[1])
      const end = parseFloat(rangeMatch[2])
      if (start > end) {
        throw new Error('El rango inicial no puede ser mayor al final')
      }
      labelCap = `Del ${start} al ${end}`

      for (let chapNum = start; chapNum <= end; chapNum++) {
        const { title, images } = await getChapterData(url, chapNum)
        if (!images || !images.length) continue
        seriesTitleName = title.replace(/\s*-\s*Cap[ií]tulo.*$/i, '').trim()
        const rawPages = await mapWithConcurrency(images, CONCURRENCY, downloadPage)
        const mergedPages = await unirTirasCapitulo(rawPages)
        collected.push(...mergedPages)
      }
    } else {
      labelCap = `${targetChapterNumber}`
      const { title, images } = await getChapterData(url, targetChapterNumber)
      if (!images || !images.length) {
        throw new Error('No se encontraron imágenes en el capítulo')
      }
      seriesTitleName = title
      const rawPages = await mapWithConcurrency(images, CONCURRENCY, downloadPage)
      const mergedPages = await unirTirasCapitulo(rawPages)
      collected.push(...mergedPages)
    }

    if (!collected.length) {
      throw new Error('No se pudo descargar ninguna página')
    }

    // Genera miniatura de portada para que WhatsApp muestre la imagen previa del PDF
    const thumbBuf = await sharp(collected[0].buf)
      .resize({ width: 300, height: 300, fit: 'cover', position: 'top' })
      .jpeg({ quality: 80 })
      .toBuffer()

    const pdfBuf = construirPdfDesdeJpegs(collected)
    await fs.promises.writeFile(outPath, pdfBuf)

    const safeName = `${seriesTitleName}_${rangeMatch ? `Caps_${rangeMatch[1]}_${rangeMatch[2]}` : `Cap_${targetChapterNumber}`}`
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 80)

    await conn.sendMessage(m.chat, {
      document: { url: outPath },
      mimetype: 'application/pdf',
      fileName: `${safeName}.pdf`,
      jpegThumbnail: thumbBuf,
      caption: `*[ ${seriesTitleName} ]*\n\n> ❒ *Capítulo(s):* ${labelCap}\n> ❒ *Páginas:* ${collected.length}\n> ❒ *Fuente:* Dragon Translation`
    }, { quoted: m })

    await conn.sendMessage(m.chat, { react: { text: '✔️', key: m.key } })
  } catch (error) {
    await conn.sendMessage(m.chat, { react: { text: '✖️', key: m.key } })
    await m.reply(`> ✿︎ Ocurrió un error al generar el PDF.\n> *[Detalle: ${error.message || error}]*`)
  } finally {
    locks.delete(lockKey)
    await fs.promises.unlink(outPath).catch(() => {})
  }
}

handler.command = ['dragon', 'dragontranslation']
export default handler
