import { db } from '../lib/database.js'

const PROBABILIDAD = 0.6
const COOLDOWN = 8 * 60 * 60 * 1000

globalThis.__robwaifuCooldowns = globalThis.__robwaifuCooldowns || new Map()
globalThis.__robwaifuActivos = globalThis.__robwaifuActivos || new Set()

const cooldowns = globalThis.__robwaifuCooldowns
const activos = globalThis.__robwaifuActivos

const limpiarJid = (jid) => String(jid || '').replace(/:\d+(?=@)/, '')
const esTelefono = (jid) => jid.endsWith('@s.whatsapp.net')

async function resolverJid(jid, participants) {
  const limpio = limpiarJid(jid)
  if (!limpio || esTelefono(limpio)) return limpio

  const p = (participants || []).find((x) =>
    [x?.id, x?.lid, x?.jid].some((v) => v && limpiarJid(v) === limpio)
  )
  const telefono = [p?.phoneNumber, p?.jid, p?.id].map(limpiarJid).find(esTelefono)
  if (telefono) return telefono

  const { rows } = await db.query('SELECT * FROM usuarios WHERE lid = $1', [limpio])
  return rows[0]?.id || limpio
}

const limpiarNombre = (nombre) => String(nombre || '').replace(/[*\r\n]+/g, ' ').trim()

async function obtenerNombre(conn, jid) {
  const { rows } = await db.query('SELECT * FROM usuarios WHERE id = $1', [jid])
  const guardado = limpiarNombre(rows[0]?.nombre)
  if (guardado) return guardado

  let nombre = ''
  try {
    nombre = limpiarNombre(await conn.getName(jid))
  } catch {}
  return nombre || jid.split('@')[0]
}

function aMilisegundos(valor) {
  if (valor === null || valor === undefined || valor === '') return 0
  const numero = Number(valor)
  if (Number.isFinite(numero)) return numero
  return Date.parse(valor) || 0
}

async function leerCooldown(clave) {
  const { rows } = await db.query('SELECT * FROM gacha_cooldowns WHERE user_id = $1', [clave])
  return Math.max(aMilisegundos(rows[0]?.next_roll_at), cooldowns.get(clave) || 0)
}

function formatoTiempo(ms) {
  const total = Math.max(1, Math.ceil(ms / 1000))
  const partes = [
    [Math.floor(total / 3600), 'hora'],
    [Math.floor((total % 3600) / 60), 'minuto'],
    [total % 60, 'segundo']
  ]
  return partes
    .filter(([n]) => n > 0)
    .map(([n, unidad]) => `${n} ${unidad}${n === 1 ? '' : 's'}`)
    .join(' ')
}

const handler = async (m, { conn, usedPrefix, participants }) => {
  const mencionado = m.mentionedJid?.[0]
  if (!mencionado) return m.reply('❀ Debes mencionar a quién le quieres robar.')

  const ladron = m.sender
  const claveLadron = `ladron:${ladron}`
  if (activos.has(claveLadron)) return
  activos.add(claveLadron)

  const clave = `rob:${ladron}`
  let claveVictima = null
  let anterior = 0
  let reservado = false
  let resuelto = false

  try {
    const victima = await resolverJid(mencionado, participants)
    const nombreLadron = limpiarNombre(m.pushName) || await obtenerNombre(conn, ladron)

    if (victima === ladron) {
      return await m.reply(`ꕥ *${nombreLadron}*, no puedes robarte a ti mismo.`)
    }

    anterior = await leerCooldown(clave)
    const restante = anterior - Date.now()
    if (restante > 0) {
      return await m.reply(`ꕥ Debes esperar *${formatoTiempo(restante)}* para usar *${usedPrefix || '.'}robwaifu* de nuevo.`)
    }

    const bloqueo = `victima:${victima}`
    if (activos.has(bloqueo)) {
      return await m.reply('ꕥ Alguien más está intentando robarle ahora mismo, prueba en unos segundos.')
    }
    activos.add(bloqueo)
    claveVictima = bloqueo

    const nombreVictima = await obtenerNombre(conn, victima)
    const { rows: waifus } = await db.query('SELECT * FROM gacha_characters WHERE owner_id = $1', [victima])
    if (!waifus.length) {
      return await m.reply(`ꕥ *${nombreVictima}* no tiene waifus para robar.`)
    }

    const proximo = Date.now() + COOLDOWN
    cooldowns.set(clave, proximo)
    reservado = true

    const exito = Math.random() < PROBABILIDAD
    const waifu = waifus[Math.floor(Math.random() * waifus.length)]

    if (exito) {
      const res = await db.query('UPDATE gacha_characters SET owner_id = $1 WHERE id = $2', [ladron, waifu.id])
      if (res?.rowCount === 0) throw new Error('no se pudo transferir el personaje')
    }
    resuelto = true

    try {
      await db.query(
        'INSERT INTO gacha_cooldowns (user_id, next_roll_at) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET next_roll_at = EXCLUDED.next_roll_at',
        [clave, proximo]
      )
    } catch (e) {
      console.error('[robwaifu] cooldown:', e?.message || e)
    }

    if (!exito) {
      return await m.reply(`ꕥ El intento de robo ha fallado. *${nombreVictima}* defendió a su waifu heroicamente.`)
    }
    return await m.reply(`❀ *${nombreLadron}* le robó *${waifu.name}* a *${nombreVictima}*!`)
  } catch (e) {
    if (reservado && !resuelto) cooldowns.delete(clave)
    console.error('[robwaifu]', e?.message || e)
    const detalle = String(e?.message || e).slice(0, 100)
    await m.reply(`> ✿︎ Ocurrió un error al intentar el robo\n> *[Detalle: ${detalle}]*`)
  } finally {
    activos.delete(claveLadron)
    if (claveVictima) activos.delete(claveVictima)
  }
}

handler.help = ['robwaifu']
handler.tags = ['gacha']
handler.command = ['robwaifu']
handler.group = true

export default handler
