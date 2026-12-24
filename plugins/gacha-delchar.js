import { promises as fs } from 'fs'
import { db } from '../lib/database.js'

const FILE_PATH = new URL('../lib/characters.json', import.meta.url)

const normalizar = (texto) => {
  const base = String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  return base.replace(/[^a-z0-9]+/g, ' ').trim() || base
}

async function cargarSeries() {
  const series = new Map()
  try {
    const data = JSON.parse(await fs.readFile(FILE_PATH, 'utf-8'))
    for (const serie of Object.values(data)) {
      if (!Array.isArray(serie?.characters)) continue
      for (const c of serie.characters) series.set(String(c.id), serie.name || 'Desconocido')
    }
  } catch (error) {
    console.error('Error leyendo characters.json:', error.message)
  }
  return series
}

const handler = async (m, { text, usedPrefix, command }) => {
  const consulta = String(text || '').trim()
  if (!consulta) {
    return m.reply(`❀ Debes especificar un personaje para eliminar.\n> Ejemplo » *${usedPrefix + command} Rem*`)
  }

  try {
    const harem = (await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [m.sender])).rows || []
    const busqueda = normalizar(consulta)
    let coincidencias = harem.filter(p => normalizar(p.name) === busqueda)

    if (coincidencias.length !== 1 && harem.length) {
      const series = await cargarSeries()
      const serieDe = (p) => series.get(String(p.id)) || 'Desconocido'

      if (!coincidencias.length) {
        coincidencias = harem.filter(p => normalizar(`${p.name} ${serieDe(p)}`) === busqueda).slice(0, 1)
      } else {
        const lista = coincidencias.map(p => `> ❒ *${p.name}* (${serieDe(p)})`).join('\n')
        const ejemplo = `${coincidencias[0].name} ${serieDe(coincidencias[0])}`
        return m.reply(`ꕥ Tienes varios personajes con ese nombre:\n${lista}\n\nEscribe también la serie » *${usedPrefix + command} ${ejemplo}*`)
      }
    }

    const personaje = coincidencias[0]
    if (!personaje) {
      return m.reply(`ꕥ No tienes a *${consulta.replace(/\*/g, '').slice(0, 60)}* en tu harem.`)
    }

    const res = await db.query('UPDATE gacha_characters SET owner_id = $1 WHERE id = $2', [null, personaje.id])
    if (res?.rowCount === 0) throw new Error('no se pudo actualizar el personaje')

    return m.reply(`*${personaje.name}* fue eliminado de tu harem.`)
  } catch (error) {
    console.error('Error en delchar:', error.message)
    return m.reply(`> ✿︎ Ocurrió un error al eliminar el personaje.\n> *[Detalle: ${String(error.message).slice(0, 100)}]*`)
  }
}

handler.help = ['delchar <personaje>']
handler.tags = ['gacha']
handler.command = ['delchar']
handler.group = true

export default handler
