import { promises as fs } from 'fs'
import { db } from '../lib/database.js'

const FILE_PATH = new URL('../lib/characters.json', import.meta.url)
const POR_PAGINA = 200

let cache = { mtime: 0, series: [] }

function extraerSerie(id, s) {
  const chars = Array.isArray(s)
    ? s
    : Array.isArray(s?.characters)
      ? s.characters
      : Array.isArray(s?.personajes)
        ? s.personajes
        : []
  return {
    id: String(id),
    name: Array.isArray(s) ? String(id) : String(s?.name || s?.nombre || id || 'Desconocido'),
    tags: Array.isArray(s?.tags) ? s.tags : [],
    characters: chars
  }
}

async function cargarSeries() {
  const { mtimeMs } = await fs.stat(FILE_PATH)
  if (mtimeMs !== cache.mtime) {
    const data = JSON.parse(await fs.readFile(FILE_PATH, 'utf-8'))
    const fuente = Array.isArray(data)
      ? data.map((s, i) => extraerSerie(s?.id || s?.name || i, s))
      : Object.entries(data?.series && typeof data.series === 'object' ? data.series : data || {}).map(
          ([id, s]) => extraerSerie(id, s)
        )
    cache = { mtime: mtimeMs, series: fuente.filter(s => Array.isArray(s.characters)) }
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

const tieneReclamo = v =>
  v !== null &&
  v !== undefined &&
  v !== false &&
  v !== 0 &&
  !['', '0', 'null', 'undefined', 'false'].includes(String(v).trim().toLowerCase())

async function obtenerIdsReclamados() {
  const reclamados = new Set()
  try {
    const res = await db.query('SELECT * FROM gacha_characters', [])
    const filas = Array.isArray(res) ? res : res?.rows || []
    for (const fila of filas) {
      if (!fila || typeof fila !== 'object') continue
      const ids = []
      let marcado = false
      for (const [k, v] of Object.entries(fila)) {
        const key = String(k).toLowerCase()
        if ((key.includes('id') || key.includes('char') || key === 'character') && v != null && String(v).trim()) {
          ids.push(String(v).trim())
        }
        if (
          (key.includes('owner') ||
            key.includes('user') ||
            key.includes('claim') ||
            key.includes('dueno') ||
            key.includes('dueño') ||
            key.includes('holder') ||
            key.includes('jid') ||
            key.includes('reclam')) &&
          tieneReclamo(v)
        ) {
          marcado = true
        }
      }
      if (marcado) ids.forEach(id => reclamados.add(id))
    }
  } catch {}
  return reclamados
}

function personajeReclamado(c, reclamadosSet) {
  if (!c || typeof c !== 'object') return false
  if (c.id != null && reclamadosSet.has(String(c.id).trim())) return true
  if (c.name && reclamadosSet.has(normalizar(c.name))) return true
  return [
    c.claimed,
    c.owner,
    c.claimedBy,
    c.claimed_by,
    c.userId,
    c.user_id,
    c.user,
    c.reclamado,
    c.dueno,
    c.dueño,
    c.holder
  ].some(tieneReclamo)
}

function parsearConsulta(args = []) {
  const partes = [...(args || [])]
  let pagina = 1
  if (partes.length > 1 && /^\d+$/.test(partes[partes.length - 1])) {
    pagina = Math.max(1, parseInt(partes.pop(), 10))
  }
  return { query: partes.join(' ').trim(), pagina }
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  try {
    const seriesList = await cargarSeries()
    if (!seriesList.length) {
      return m.reply('⚠️ No hay series cargadas en `./lib/characters.json`.')
    }

    const cmd = String(command || '').toLowerCase()
    if (cmd === 'series' || cmd === 'serie') {
      const totalPersonajes = seriesList.reduce((acc, s) => acc + s.characters.length, 0)
      const lista = seriesList.map((s, i) => `${i + 1}. *${s.name}* (${s.characters.length})`).join('\n')
      const mensaje =
        `❀ *Series en el gacha* (${seriesList.length} series • ${totalPersonajes.toLocaleString()} personajes)\n\n` +
        `${lista}\n\n` +
        `> Usa *${usedPrefix}animeinfo <nombre de la serie>* para ver su información.`
      return conn.sendMessage(m.chat, { text: mensaje }, { quoted: m })
    }

    const { query, pagina } = parsearConsulta(args)
    if (!query) {
      return m.reply(`❖ Usa *${usedPrefix}${command} <nombre de la serie> [página]* para ver su información.`)
    }

    const serie = buscarSerie(seriesList, query)
    if (!serie) {
      return m.reply(`ꕥ No encontré ninguna serie que coincida con *${query}*. Usa *${usedPrefix}series* para ver la lista.`)
    }

    if (!serie.characters.length) {
      return m.reply(`ꕥ La serie *${serie.name}* no tiene personajes registrados.`)
    }

    const reclamadosSet = await obtenerIdsReclamados()
    const totalChars = serie.characters.length
    let reclamadosCount = 0

    const lineas = serie.characters.map(c => {
      const estaReclamado = personajeReclamado(c, reclamadosSet)
      if (estaReclamado) reclamadosCount += 1
      const nombre = c.name || 'Sin nombre'
      const valor = c.value ?? 0
      const estado = estaReclamado ? 'Reclamado' : 'Libre'
      return `» *${nombre}* (${valor}) • ${estado}`
    })

    const totalPaginas = Math.max(1, Math.ceil(lineas.length / POR_PAGINA))
    if (pagina > totalPaginas) {
      return m.reply(`ꕥ La serie *${serie.name}* solo tiene *${totalPaginas}* página(s).`)
    }

    const inicio = (pagina - 1) * POR_PAGINA
    const sliceLineas = lineas.slice(inicio, inicio + POR_PAGINA)
    const porcentaje = Math.round((reclamadosCount / totalChars) * 100)

    const texto =
      `*❀ Fuente: \`${serie.name}\`*\n\n` +
      `❏ Personajes » \`${totalChars}\`\n` +
      `♡ Reclamados » \`${reclamadosCount}/${totalChars} (${porcentaje}%)\`\n` +
      `❏ Lista de personajes:\n\n` +
      `${sliceLineas.join('\n')}\n\n` +
      `> • _Página ${pagina}/${totalPaginas}_`

    return conn.sendMessage(m.chat, { text: texto }, { quoted: m })
  } catch (error) {
    console.error('Error en series/animeinfo:', error.message)
    await m.reply(
      `> ✿︎ Ocurrió un error al consultar la información de la serie.\n> *[Detalle: ${error.message}]*`
    )
  }
}

handler.help = ['series', 'animeinfo']
handler.tags = ['gacha']
handler.command = ['series', 'animeinfo']
handler.group = true

export default handler
