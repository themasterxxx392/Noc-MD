import { promises as fs } from 'fs'
import { db } from '../lib/database.js'

const FILE_PATH = new URL('../lib/characters.json', import.meta.url)
const MAX_POR_PAGINA = 80

let cache = { mtime: 0, series: [] }

async function cargarSeries() {
  const { mtimeMs } = await fs.stat(FILE_PATH)
  if (mtimeMs !== cache.mtime) {
    const data = JSON.parse(await fs.readFile(FILE_PATH, 'utf-8'))
    cache = {
      mtime: mtimeMs,
      series: Object.entries(data).map(([id, s]) => ({
        id,
        name: String(s?.name || 'Desconocido'),
        tags: Array.isArray(s?.tags) ? s.tags : [],
        characters: Array.isArray(s?.characters) ? s.characters : []
      }))
    }
  }
  return cache.series
}

const normalizar = (str = '') =>
  String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()

function buscarSerie(seriesList, query) {
  const q = normalizar(query)
  if (!q) return null

  return (
    seriesList.find(s => normalizar(s.name) === q || s.tags.some(t => normalizar(t) === q)) ||
    seriesList.find(s => normalizar(s.name).includes(q) || s.tags.some(t => normalizar(t).includes(q))) ||
    null
  )
}

async function obtenerIdsReclamados() {
  const reclamados = new Set()
  try {
    const res = await db.query('SELECT * FROM gacha_characters', [])
    const filas = Array.isArray(res) ? res : (res && Array.isArray(res.rows) ? res.rows : [])
    for (let i = 0; i < filas.length; i++) {
      const fila = filas[i]
      const charId = fila && (fila.character_id || fila.char_id || fila.id)
      const owner = fila && (fila.owner || fila.user_id || fila.claimant || fila.claimed_by)
      if (charId && owner) {
        reclamados.add(String(charId))
      }
    }
  } catch {}
  return reclamados
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  try {
    const seriesList = await cargarSeries()
    if (!seriesList.length) {
      return m.reply('⚠️ No hay series cargadas en `./lib/characters.json`.')
    }

    const cmd = String(command || '').toLowerCase()
    const textoArg = (args || []).join(' ').trim()

    if (cmd === 'series' || cmd === 'serie') {
      const totalPersonajes = seriesList.reduce((acc, s) => acc + s.characters.length, 0)
      const lista = seriesList
        .map((s, i) => `${i + 1}. *${s.name}* (${s.characters.length})`)
        .join('\n')

      const mensaje =
        `❀ *Series en el gacha* (${seriesList.length} series • ${totalPersonajes.toLocaleString()} personajes)\n\n` +
        `${lista}\n\n` +
        `> Usa *${usedPrefix}animeinfo <nombre de la serie>* para ver su información.`

      return conn.sendMessage(m.chat, { text: mensaje }, { quoted: m })
    }

    if (!textoArg) {
      return m.reply(`❖ Usa *${usedPrefix}${command} <nombre de la serie>* para ver su información.`)
    }

    const serie = buscarSerie(seriesList, textoArg)
    if (!serie) {
      return m.reply(`ꕥ No encontré ninguna serie que coincida con *${textoArg}*. Usa *${usedPrefix}series* para ver la lista.`)
    }

    if (!serie.characters.length) {
      return m.reply(`ꕥ La serie *${serie.name}* no tiene personajes registrados.`)
    }

    const reclamadosSet = await obtenerIdsReclamados()
    const totalChars = serie.characters.length
    let reclamadosCount = 0

    const lineas = serie.characters.map((c) => {
      const estaReclamado = reclamadosSet.has(String(c.id)) || Boolean(c.claimed || c.owner)
      if (estaReclamado) reclamadosCount += 1
      const nombre = c.name || 'Sin nombre'
      const valor = c.value !== undefined && c.value !== null ? c.value : 0
      const estado = estaReclamado ? 'Reclamado' : 'Libre'
      return `» *${nombre}* (${valor}) • ${estado}`
    })

    const porcentaje = Math.round((reclamadosCount / totalChars) * 100)
    const cabecera =
      `*❀ Fuente: \`${serie.name}\`*\n\n` +
      `❏ Personajes » \`${totalChars}\`\n` +
      `♡ Reclamados » \`${reclamadosCount} (${porcentaje}%)\`\n` +
      `❏ Lista de personajes:\n\n`

    if (lineas.length <= MAX_POR_PAGINA) {
      return conn.sendMessage(m.chat, { text: cabecera + lineas.join('\n') }, { quoted: m })
    }

    for (let i = 0; i < lineas.length; i += MAX_POR_PAGINA) {
      const parte = lineas.slice(i, i + MAX_POR_PAGINA)
      const numParte = Math.floor(i / MAX_POR_PAGINA) + 1
      const totalPartes = Math.ceil(lineas.length / MAX_POR_PAGINA)
      const tituloParte =
        i === 0
          ? cabecera.replace('❏ Lista de personajes:\n\n', `❏ Lista de personajes (Parte ${numParte}/${totalPartes}):\n\n`)
          : `*❀ Fuente: \`${serie.name}\`* (Parte ${numParte}/${totalPartes})\n\n`

      await conn.sendMessage(m.chat, { text: tituloParte + parte.join('\n') }, { quoted: m })
    }
  } catch (error) {
    console.error('Error en series/animeinfo:', error.message)
    await m.reply(
      `> ✿︎ Ocurrió un error al consultar la información de la serie.\n> *[Detalle: ${error.message}]*`
    )
  }
}

handler.help = ['series', 'animeinfo']
handler.tags = ['gacha']
handler.command = ['series', 'serie', 'animeinfo']

export default handler
