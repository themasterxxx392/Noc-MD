import { promises as fs } from 'fs'
import { db } from '../lib/database.js'

const FILE_PATH = new URL('../lib/characters.json', import.meta.url)

const normalizar = (texto) => {
  const base = String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  return base.replace(/[^a-z0-9]+/g, ' ').trim() || base
}

async function existeEnGacha(busqueda) {
  const data = JSON.parse(await fs.readFile(FILE_PATH, 'utf-8'))
  return Object.values(data).some(serie =>
    Array.isArray(serie?.characters) && serie.characters.some(c => normalizar(c.name) === busqueda)
  )
}

const handler = async (m, { text, usedPrefix, command }) => {
  const consulta = String(text || '').trim()
  if (!consulta) {
    return m.reply(`❀ Debes especificar un personaje para eliminar.\n> Ejemplo » *${usedPrefix + command} Rem*`)
  }

  try {
    const harem = (await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [m.sender])).rows || []
    const busqueda = normalizar(consulta)
    const personaje = harem
      .filter(p => normalizar(p.name) === busqueda)
      .sort((a, b) => Number(a.value) - Number(b.value))[0]

    if (!personaje) {
      const nombre = consulta.replace(/\*/g, '').slice(0, 60)
      if (!await existeEnGacha(busqueda)) {
        return m.reply(`ꕥ No se ha encontrado ningún personaje con el nombre *${nombre}*.`)
      }
      return m.reply(`ꕥ No tienes a *${nombre}* en tu harem.`)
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
