import moment from 'moment-timezone'
import { xpRange } from '../lib/levelling.js'
import { db, getSubbotConfig } from '../lib/postgres.js'
import { getUrlInfo, prepareWAMessageMedia } from '@whiskeysockets/baileys'

const LINK = 'https://themasterxxx392.github.io/bot/'

const NEWSLETTER_JID = '120363411871314247@newsletter'
const NEWSLETTER_NAME = 'Rem Bot • Canal'
const NOMBRE_BASE = 'Rem Bot'
const PREVIA_TTL = 60 * 60 * 1000
const LOGO_MAX = 5 * 1024 * 1024

const previas = new Map()

async function conCache(clave, crear) {
  const guardada = previas.get(clave)
  if (guardada && Date.now() - guardada.t < PREVIA_TTL) return guardada.valor
  const valor = await crear()
  if (!valor) return null
  if (previas.size >= 50) previas.delete(previas.keys().next().value)
  previas.set(clave, { valor, t: Date.now() })
  return valor
}

const previaWeb = (conn) => conCache('web', () => getUrlInfo(LINK, {
  thumbnailWidth: 192,
  fetchOpts: { timeout: 5000 },
  uploadImage: conn.waUploadToServer
}))

const previaLogo = (conn, url) => conCache(`logo:${url}`, async () => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`el logo respondió ${res.status}`)
  if (Number(res.headers.get('content-length')) > LOGO_MAX) throw new Error('el logo pesa demasiado')
  const imagen = Buffer.from(await res.arrayBuffer())
  if (imagen.length > LOGO_MAX) throw new Error('el logo pesa demasiado')
  const { imageMessage } = await prepareWAMessageMedia({ image: imagen }, {
    upload: conn.waUploadToServer,
    mediaTypeOverride: 'thumbnail-link'
  })
  return imageMessage
})

async function crearPrevia(conn, nombre, logo) {
  const avisar = (e) => console.error('[menu] vista previa:', e.message)
  const web = await previaWeb(conn).catch(avisar)
  const imagen = logo ? await previaLogo(conn, logo).catch(avisar) : null
  const previa = {
    'canonical-url': LINK,
    description: '',
    ...(web || {}),
    'matched-text': LINK,
    title: String(web?.title || `✨ ${NOMBRE_BASE} • Menú Principal`).replace(NOMBRE_BASE, () => nombre)
  }
  if (imagen) {
    previa.highQualityThumbnail = imagen
    previa.jpegThumbnail = imagen.jpegThumbnail ? Buffer.from(imagen.jpegThumbnail) : undefined
  }
  return previa
}

const tags = {
main: 'ℹ️ INFOBOT',
jadibot: '✨ SER SUB BOT',
anime: '⛩️ ANIME',
downloader: '🚀 DESCARGAS',
game: '👾 JUEGOS',
gacha: '✨️ NEW - RPG GACHA',
rg: '🟢 REGISTRO',
group: '⚙️ GRUPO',
nable: '🕹 ENABLE/DISABLE',
nsfw: '🥵 COMANDO +18',
buscadores: '🔍 BUSCADORES',
econ: '🛠 RPG',
tools: '🔧 HERRAMIENTAS',
owner: '👑 OWNER'
}

const defaultMenu = {
before: `┌ %nombre ┐

*• Web:* ${LINK}
*• Fecha:* %fecha
*• Hora:* %hora (🇵🇪) 
*• Usuarios:* %totalreg
*• Tiempo activo:* %muptime
%botOfc
`.trimStart(),
  header: '`<[ %category ]>`',
  body: ' %cmd %isPremium',
  footer: `\n`,
  after: ''
}

const handler = async (m, { conn, usedPrefix: _p, args }) => {
const chatId = m.key?.remoteJid;

const name = m.pushName || 'sin name';
const config = await getSubbotConfig(conn.user?.id);
const nombre = String(config.name || NOMBRE_BASE);
const fecha = moment.tz('America/Lima').format('DD/MM/YYYY');
const hora = moment.tz('America/Lima').format('HH:mm:ss');
const _uptime = process.uptime() * 1000;
const muptime = clockString(_uptime);

let user;
try {
const userRes = await db.query(`SELECT * FROM usuarios WHERE id = $1`, [m.sender]);
user = userRes.rows[0] || { limite: 0, level: 0, exp: 0, role: '-' };
} catch (err) {
user = { limite: 0, level: 0, exp: 0, role: '-' };
}

let totalreg = 0;
let rtotalreg = 0;

try {
  const totalRes = await db.query(`SELECT COUNT(*) AS total FROM usuarios`);
  const regRes = await db.query(`SELECT COUNT(*) AS total FROM usuarios WHERE registered = true`);

  totalreg = Number(totalRes?.rows?.[0]?.total ?? totalRes?.rows?.[0]?.count ?? 0);
  rtotalreg = Number(regRes?.rows?.[0]?.total ?? regRes?.rows?.[0]?.count ?? 0);
} catch (err) {
  console.error("❌ Error contando usuarios del menú:", err);
  totalreg = 0;
  rtotalreg = 0;
}

const toUsers = toNum(totalreg || 0);
const toUserReg = toNum(rtotalreg || 0);
const nombreBot = conn.user?.name || 'Bot'
const isPrincipal = conn === global.conn;
const tipo = isPrincipal ? 'Bot Oficial' : 'Sub Bot';
let botOfc = '';
let BoTag = "";
if (conn.user?.id && global.conn?.user?.id) {
const jidNum = conn.user.id.replace(/:\d+/, '').split('@')[0];
botOfc = (conn.user.id === global.conn.user.id) ? `*• Bot Ofc:* wa.me/${jidNum}` : `*• Soy un sub bot del:* wa.me/${global.conn.user.id.replace(/:\d+/, '').split('@')[0]}`;
BoTag = jidNum;
}

const multiplier = "750" || 1.5;
const { min, xp, max } = xpRange(user.level || 0, multiplier);

const help = Object.values(global.plugins).filter(p => !p.disabled).map(plugin => ({
help: Array.isArray(plugin.help) ? plugin.help : [plugin.help],
tags: Array.isArray(plugin.tags) ? plugin.tags : [plugin.tags],
prefix: 'customPrefix' in plugin,
limit: plugin.limit,
premium: plugin.premium
}));

const categoryRequested = args[0]?.toLowerCase();
const validTags = categoryRequested && tags[categoryRequested] ? [categoryRequested] : Object.keys(tags);
let text = defaultMenu.before;

for (const tag of validTags) {
const comandos = help.filter(menu => menu.tags && menu.tags.includes(tag) && menu.help);
if (!comandos.length) continue;

text += '\n' + defaultMenu.header.replace(/%category/g, tags[tag]) + '\n';
for (const plugin of comandos) {
for (const helpCmd of plugin.help) {
text += defaultMenu.body
.replace(/%cmd/g, plugin.prefix ? helpCmd : _p + helpCmd)
.replace(/%islimit/g, plugin.limit ? '(💎)' : '')
.replace(/%isPremium/g, plugin.premium ? '(💵)' : '') + '\n';
}}
text += defaultMenu.footer;
}
text += defaultMenu.after;

const replace = {
'%': '%', p: _p, name, nombre,
limit: user.limite || 0,
level: user.level || 0,
role: user.role || '-',
totalreg, rtotalreg, toUsers, toUserReg,
exp: (user.exp || 0) - min,
maxexp: xp,
totalexp: user.exp || 0,
xp4levelup: max - (user.exp || 0),
fecha, hora, muptime,
wm: info.wm,
botOfc: botOfc,
BoTag: BoTag,
nna2: info.nna
};

text = String(text).replace(new RegExp(`%(${Object.keys(replace).join('|')})`, 'g'), (_, key) => replace[key] ?? '');

try {
  const linkPreview = config.name || config.logo_url ? await crearPrevia(conn, nombre, config.logo_url) : undefined;
  await conn.sendMessage(chatId, {
    text: text,
    linkPreview,
    contextInfo: {
      mentionedJid: await conn.parseMention(text),
      isForwarded: true,
      forwardedNewsletterMessageInfo: {
        newsletterJid: NEWSLETTER_JID,
        newsletterName: NEWSLETTER_NAME,
        serverMessageId: '0'
      }
    }
  }, { quoted: m });

  m.react('🙌');
} catch (err) {
  m.react('❌');
  console.error(err);
}}

handler.help = ['menu']
handler.tags = ['main']
handler.command = /^(menu|help|allmenu|menú)$/i
export default handler

const clockString = ms => {
  const h = isNaN(ms) ? '--' : Math.floor(ms / 3600000)
  const m = isNaN(ms) ? '--' : Math.floor(ms / 60000) % 60
  const s = isNaN(ms) ? '--' : Math.floor(ms / 1000) % 60
  return [h, m, s].map(v => v.toString().padStart(2, 0)).join(':')
}

const toNum = n => {
  n = Number(n || 0)
  return n >= 1000000 ? (n / 1000000).toFixed(1) + 'M'
    : n >= 1000 ? (n / 1000).toFixed(1) + 'k'
    : n.toString()
}
