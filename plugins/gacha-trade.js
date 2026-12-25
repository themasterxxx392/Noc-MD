import { promises as fs } from 'fs'
import { db } from '../lib/database.js'

const FILE_PATH = new URL('../lib/characters.json', import.meta.url)
const EXPIRA_MS = 60 * 1000
const GUARDAR_MS = 10 * 60 * 1000
const MAX_SESIONES = 200
const MARCA = 'te ha enviado una solicitud de intercambio'

const SESIONES = (globalThis.__tradeSesiones = globalThis.__tradeSesiones || new Map())
const procesando = (globalThis.__tradeProcesando = globalThis.__tradeProcesando || new Set())

let cache = { mtime: 0, personajes: [] }

async function cargarPersonajes() {
  const { mtimeMs } = await fs.stat(FILE_PATH)
  if (mtimeMs !== cache.mtime) {
    const data = JSON.parse(await fs.readFile(FILE_PATH, 'utf-8'))
    cache = {
      mtime: mtimeMs,
      personajes: Object.values(data).flatMap(serie => Array.isArray(serie?.characters) ? serie.characters : [])
    }
  }
  return cache.personajes
}

const normalizar = (texto) => {
  const base = String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  return base.replace(/[^a-z0-9]+/g, ' ').trim() || base
}

const limpiar = (texto) => String(texto || '').replace(/[*\r\n]+/g, ' ').trim()
const idBot = (conn) => String(conn.user?.id || '').split('@')[0].split(':')[0]
const valorDe = (p) => (Number(p.value) || 0).toLocaleString()

async function nombreDe(conn, jid, pushName) {
  if (limpiar(pushName)) return limpiar(pushName)
  const { rows } = await db.query('SELECT * FROM usuarios WHERE id = $1', [jid])
  if (limpiar(rows?.[0]?.nombre)) return limpiar(rows[0].nombre)
  let nombre = ''
  try {
    nombre = limpiar(await conn.getName(jid))
  } catch {}
  return nombre || jid.split('@')[0]
}

const leerPersonaje = async (id) => (await db.query('SELECT * FROM gacha_characters WHERE id = $1', [String(id)])).rows?.[0]

async function cambiarDueno(id, dueno) {
  const res = await db.query('UPDATE gacha_characters SET owner_id = $1 WHERE id = $2', [dueno, id])
  if (res?.rowCount === 0) throw new Error('no se pudo transferir el personaje')
}

function limpiarSesiones() {
  const ahora = Date.now()
  for (const [id, s] of SESIONES) {
    if (s.expira + GUARDAR_MS < ahora) SESIONES.delete(id)
  }
  while (SESIONES.size > MAX_SESIONES) SESIONES.delete(SESIONES.keys().next().value)
}

function buscarSesion(m) {
  const q = m.quoted
  const id = q.id || q.key?.id || m.message?.extendedTextMessage?.contextInfo?.stanzaId
  if (id && SESIONES.has(id)) return SESIONES.get(id)

  const texto = [q.text, q.caption, q.msg?.text].find(t => typeof t === 'string' && t) || ''
  if (!texto.includes(MARCA)) return null
  return [...SESIONES.values()].reverse().find(s => s.chat === m.chat && s.receptor === m.sender && s.texto === texto.trim()) || null
}

async function aceptar(m, conn) {
  if (!m.quoted || !/^aceptar$/i.test(String(m.originalText || '').trim())) return

  const sesion = buscarSesion(m)
  if (!sesion || sesion.usada || sesion.chat !== m.chat || sesion.receptor !== m.sender || sesion.bot !== idBot(conn)) return

  if (sesion.expira < Date.now()) {
    sesion.usada = true
    return m.reply('ꕥ La solicitud de intercambio ha expirado.')
  }

  const claves = [sesion.idEntrega, sesion.idRecibe]
  if (claves.some(c => procesando.has(c))) return
  sesion.usada = true
  claves.forEach(c => procesando.add(c))

  try {
    const [entrega, recibe] = await Promise.all([leerPersonaje(sesion.idEntrega), leerPersonaje(sesion.idRecibe)])

    if (entrega?.owner_id !== sesion.emisor || recibe?.owner_id !== sesion.receptor) {
      return m.reply('ꕥ El intercambio se canceló porque uno de los personajes cambió de dueño.')
    }

    await cambiarDueno(entrega.id, sesion.receptor)
    try {
      await cambiarDueno(recibe.id, sesion.emisor)
    } catch (error) {
      await cambiarDueno(entrega.id, sesion.emisor)
      throw error
    }

    await conn.sendMessage(m.chat, {
      text: `「✿」Intercambio aceptado!\n\n✦ ${sesion.nombreEmisor} » *${recibe.name}*\n✦ ${sesion.nombreReceptor} » *${entrega.name}*`,
      mentions: [sesion.emisor, sesion.receptor]
    }, { quoted: m })
  } catch (error) {
    console.error('Error en trade:', error.message)
    await m.reply(`> ✿︎ Ocurrió un error al intercambiar los personajes.\n> *[Detalle: ${String(error.message).slice(0, 100)}]*`)
  } finally {
    claves.forEach(c => procesando.delete(c))
  }
}

const handler = async (m, { conn, text, usedPrefix, command }) => {
  if (String(command || '').toLowerCase() !== 'trade') return aceptar(m, conn)

  const partes = String(text || '').split('/').map(p => p.trim())
  if (partes.length !== 2 || !partes[0] || !partes[1]) {
    return m.reply(
      `❀ Debes especificar dos personajes para intercambiarlos.\n` +
      `> ✐ Ejemplo: *${usedPrefix + command} Personaje1 / Personaje2*\n` +
      `> "Personaje1" es el que entregas y "Personaje2" el que quieres recibir.`
    )
  }

  try {
    const emisor = m.sender
    const personajes = await cargarPersonajes()
    const elegidos = []

    for (const parte of partes) {
      const busqueda = normalizar(parte)
      const encontrados = personajes.filter(p => normalizar(p.name) === busqueda)
      if (!encontrados.length) {
        return m.reply(`ꕥ No se ha encontrado ningún personaje con el nombre *${limpiar(parte).slice(0, 60)}*.`)
      }
      const filas = await Promise.all(encontrados.map(p => leerPersonaje(p.id)))
      elegidos.push({ nombre: encontrados[0].name, filas: filas.filter(f => f?.owner_id) })
    }

    const [dado, pedido] = elegidos
    const entrega = dado.filas.find(f => f.owner_id === emisor)
    const recibe = pedido.filas.find(f => f.owner_id !== emisor)

    if (!entrega) {
      return m.reply(`ꕥ No tienes a *${dado.nombre}* en tu harem.`)
    }
    if (!pedido.filas.length) {
      return m.reply(`ꕥ *${pedido.nombre}* no tiene dueño, no se puede intercambiar.`)
    }
    if (!recibe) {
      return m.reply(`ꕥ *${pedido.nombre}* ya es tuyo.`)
    }

    const receptor = recibe.owner_id
    const nombreEmisor = await nombreDe(conn, emisor, m.pushName)
    const nombreReceptor = await nombreDe(conn, receptor)

    const texto =
      `「✿」 *${nombreEmisor}* ${MARCA}.\n\n` +
      `✦ [${nombreEmisor}] » *${entrega.name}* (${valorDe(entrega)})\n` +
      `✦ [${nombreReceptor}] » *${recibe.name}* (${valorDe(recibe)})\n\n` +
      `✐ Para aceptar responde a este mensaje con "aceptar", expira en 60 segundos.`

    const enviado = await conn.sendMessage(m.chat, { text: texto, mentions: [receptor] }, { quoted: m })
    if (!enviado?.key?.id) return

    SESIONES.set(enviado.key.id, {
      bot: idBot(conn),
      chat: m.chat,
      emisor,
      receptor,
      nombreEmisor,
      nombreReceptor,
      idEntrega: String(entrega.id),
      idRecibe: String(recibe.id),
      texto,
      usada: false,
      expira: Date.now() + EXPIRA_MS
    })
    limpiarSesiones()
  } catch (error) {
    console.error('Error en trade:', error.message)
    return m.reply(`> ✿︎ Ocurrió un error al crear el intercambio.\n> *[Detalle: ${String(error.message).slice(0, 100)}]*`)
  }
}

handler.help = ['trade']
handler.tags = ['gacha']
handler.command = ['trade']
handler.customPrefix = /^aceptar$/i
handler.group = true
handler.exp = 0

export default handler
