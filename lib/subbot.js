import {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore
} from '@whiskeysockets/baileys';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import qrcode from 'qrcode';
import chalk from 'chalk';
import NodeCache from 'node-cache';
import { handler, callUpdate, participantsUpdate, groupsUpdate } from '../handler.js';

const CARPETA = './jadibot';
const VERSION_TTL = 6 * 60 * 60 * 1000;
const ESPERA_MAX = 60 * 1000;
const VENCIDO_TTL = 5 * 60 * 1000;
const CORTE_BREVE = 5 * 60 * 1000;

export const MAX_SUBBOTS = Number(process.env.MAX_SUBBOTS) || 10;

if (!Array.isArray(globalThis.conns)) globalThis.conns = [];
globalThis.__subbots = globalThis.__subbots || new Map();

const registro = globalThis.__subbots;
const logger = pino({ level: 'silent' });
const msgRetryCounterCache = new NodeCache({ stdTTL: 600, checkperiod: 120 });
const userDevicesCache = new NodeCache({ stdTTL: 300, checkperiod: 120 });
let versionCache = { version: null, t: 0 };

if (!globalThis.__subbotErrores) {
  globalThis.__subbotErrores = true;
  process.on('uncaughtException', console.error);
  process.on('unhandledRejection', console.error);
}

const soloNumero = (jid = '') => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const carpetaDe = (id) => path.join(CARPETA, id);
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

const mismoNumero = (a, b) => a === b || (a.length > 8 && a.slice(-8) === b.slice(-8));

function borrarSesion(id) {
  if (!/^\d{7,16}$/.test(id)) return;
  try {
    fs.rmSync(carpetaDe(id), { recursive: true, force: true });
  } catch (e) {
    console.error(`[SUB-BOT ${id}] No se pudo borrar la sesión:`, e.message);
  }
}

function estadoSesion(id) {
  const ruta = path.join(carpetaDe(id), 'creds.json');
  if (!fs.existsSync(ruta)) return 'ninguna';
  try {
    return JSON.parse(fs.readFileSync(ruta, 'utf-8')).account ? 'vinculada' : 'incompleta';
  } catch {
    return 'ilegible';
  }
}

async function obtenerVersion() {
  if (versionCache.version && Date.now() - versionCache.t < VERSION_TTL) return versionCache.version;
  const { version } = await fetchLatestBaileysVersion();
  versionCache = { version, t: Date.now() };
  return version;
}

function quitarConexion(sock) {
  const i = globalThis.conns.indexOf(sock);
  if (i >= 0) globalThis.conns.splice(i, 1);
}

function ponerConexion(sock) {
  for (const previo of globalThis.conns.filter((c) => c.userId === sock.userId)) quitarConexion(previo);
  globalThis.conns.push(sock);
}

function idsOcupados() {
  const ids = new Set();
  if (fs.existsSync(CARPETA)) {
    for (const id of fs.readdirSync(CARPETA)) if (estadoSesion(id) === 'vinculada') ids.add(id);
  }
  for (const [id, e] of registro) if (e.estado !== 'vencido') ids.add(id);
  return ids;
}

export function listarSubBots() {
  return [...new Set([...idsOcupados(), ...registro.keys()])].map((id) => {
    const e = registro.get(id);
    return {
      id,
      numero: e?.numero || id,
      nombre: e?.sock?.user?.name || '',
      estado: e?.estado || 'conectando',
      conectado: e?.estado === 'activo' && e.desde ? Date.now() - e.desde : 0,
      metodo: e?.metodo || null,
      codigo: e?.codigo || null,
      qr: e?.qr || null,
      error: e?.error || null
    };
  });
}

function vencer(entrada, error) {
  entrada.estado = 'vencido';
  entrada.error = error;
  entrada.codigo = null;
  entrada.qr = null;
  entrada.origen = null;
  if (entrada.sock) quitarConexion(entrada.sock);
  entrada.sock = null;
  borrarSesion(entrada.id);
  setTimeout(() => {
    if (registro.get(entrada.id) === entrada && entrada.estado === 'vencido') registro.delete(entrada.id);
  }, VENCIDO_TTL).unref?.();
}

function reintentar(entrada) {
  if (entrada.detenido || registro.get(entrada.id) !== entrada) return;
  const espera = Math.min(3000 * 2 ** Math.min(entrada.intentos, 5), ESPERA_MAX);
  entrada.intentos++;
  entrada.estado = 'reconectando';
  clearTimeout(entrada.timer);
  entrada.timer = setTimeout(() => abrir(entrada), espera);
}

async function enviarVinculacion(entrada, qr, sock) {
  if (entrada.metodo === 'codigo') {
    if (entrada.codigo || entrada.pidiendo) return;
    entrada.pidiendo = true;
    try {
      const propio = `JADI${Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4).padEnd(4, 'X')}`;
      const codigo = await sock.requestPairingCode(entrada.id, propio);
      if (entrada.sock !== sock) return;
      entrada.codigo = codigo.match(/.{1,4}/g)?.join('-') || codigo;
    } finally {
      entrada.pidiendo = false;
    }
  } else {
    entrada.qr = await qrcode.toDataURL(qr, { scale: 8, margin: 2 });
  }

  const o = entrada.origen;
  if (!o || o.enviado) return;
  o.enviado = true;
  delete o.flags[o.m.sender];

  const mensajes = [];
  if (entrada.metodo === 'codigo') {
    mensajes.push(await o.conn.sendMessage(o.chat, { image: { url: 'https://pub-fcd4abeffe684a27a91a47a0802753bc.r2.dev/banner_1794085764757_6t2q2t.jpeg' }, caption: o.caption }, { quoted: o.m })
      .catch(() => o.conn.sendMessage(o.chat, { text: o.caption }, { quoted: o.m })));
    mensajes.push(await o.conn.sendMessage(o.chat, { text: entrada.codigo }, { quoted: o.m }));
  } else {
    mensajes.push(await o.conn.sendMessage(o.chat, { image: await qrcode.toBuffer(qr, { scale: 8 }), caption: o.caption }, { quoted: o.m }));
  }
  setTimeout(() => {
    for (const msg of mensajes) if (msg?.key) o.conn.sendMessage(o.chat, { delete: msg.key }).catch(() => {});
  }, 60000);
}

function alConectar(entrada, sock) {
  sock.isInit = true;
  sock.userId = soloNumero(sock.user?.id);
  sock.uptime = Date.now();

  if (entrada.estricto && !mismoNumero(sock.userId, entrada.id)) {
    entrada.detenido = true;
    sock.logout().catch(() => {});
    vencer(entrada, 'El WhatsApp que vinculaste no es el número indicado.');
    return;
  }

  entrada.numero = sock.userId;
  if (!entrada.desde || Date.now() - entrada.caida > CORTE_BREVE) entrada.desde = Date.now();
  entrada.estado = 'activo';
  entrada.intentos = 0;
  entrada.rechazos = 0;
  entrada.codigo = null;
  entrada.qr = null;
  entrada.error = null;
  entrada.estricto = false;
  ponerConexion(sock);
  console.log(chalk.bold.cyanBright(`\n✅ SUB-BOT CONECTADO: ${sock.userId}`));

  const o = entrada.origen;
  entrada.origen = null;
  if (!o) return;
  delete o.flags[o.m.sender];
  const duenio = sock.user?.name || '-';
  o.conn.sendMessage(o.chat, {
    text: `*Conectado exitosamente con WhatsApp ✅*\n\n*💻 Bot:* +${sock.userId}\n*👤 Dueño:* ${duenio}\n\n*Nota:* si el bot principal se reinicia, los sub-bots se vuelven a conectar solos.\n\n> Edita tu sub-bot con el comando *.panel*`
  }, { quoted: o.m }).catch(() => {});
}

function alCerrar(entrada, sock, lastDisconnect, creds) {
  const razon = lastDisconnect?.error?.output?.statusCode || 0;
  if (entrada.estado === 'activo') entrada.caida = Date.now();

  if (!creds.account) {
    if (entrada.origen) delete entrada.origen.flags[entrada.origen.m.sender];
    vencer(entrada, razon === 408 ? 'Se acabó el tiempo para vincular.' : 'No se pudo vincular, intenta de nuevo.');
    return;
  }

  if (razon === 401 || razon === 403) {
    entrada.rechazos = (entrada.rechazos || 0) + 1;
    if (entrada.rechazos > 5) {
      console.log(chalk.red(`[SUB-BOT ${entrada.id}] Sesión cerrada desde WhatsApp. Eliminando sesión.`));
      vencer(entrada, 'La sesión se cerró desde WhatsApp. Vuelve a vincularlo.');
      return;
    }
  }

  if (razon === 515) entrada.intentos = 0;
  reintentar(entrada);
}

const esDeOtroBot = (id = '') =>
  /^(NJX-|Lyru-|EvoGlobalBot-|3EB0|3E83|B24E|FizzxyTheGreat-)/.test(id) ||
  (id.startsWith('BAE5') && id.length === 16) ||
  (id.startsWith('3E38') && (id.length === 20 || id.length === 22)) ||
  (id.startsWith('8SCO') && id.length === 20);

async function abrir(entrada) {
  const vuelta = ++entrada.vuelta;
  const vigente = () => !entrada.detenido && registro.get(entrada.id) === entrada && entrada.vuelta === vuelta;

  let state, saveCreds, version;
  try {
    ({ state, saveCreds } = await useMultiFileAuthState(carpetaDe(entrada.id)));
    version = await obtenerVersion();
  } catch (e) {
    console.error(`[SUB-BOT ${entrada.id}]`, e.message);
    if (vigente()) reintentar(entrada);
    return;
  }
  if (!vigente()) return;

  console.info = () => {};
  const sock = makeWASocket({
    logger,
    browser: ['Windows', 'Chrome'],
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    markOnlineOnConnect: true,
    generateHighQualityLinkPreview: true,
    syncFullHistory: false,
    getMessage: async () => '',
    msgRetryCounterCache,
    userDevicesCache,
    version,
    keepAliveIntervalMs: 60000
  });

  const anterior = entrada.sock;
  entrada.sock = sock;
  sock.isInit = false;
  if (anterior && globalThis.conns.includes(anterior)) {
    sock.userId = anterior.userId;
    ponerConexion(sock);
  }

  sock.ev.on('creds.update', () => {
    if (entrada.detenido || entrada.estado === 'vencido') return;
    saveCreds().catch((e) => console.error(`[SUB-BOT ${entrada.id}] creds:`, e.message));
  });

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (entrada.sock !== sock || entrada.detenido) return;
    if (connection === 'open') return alConectar(entrada, sock);
    if (connection === 'close') return alCerrar(entrada, sock, lastDisconnect, state.creds);
    if (!qr) return;
    try {
      entrada.estado = 'vinculando';
      await enviarVinculacion(entrada, qr, sock);
    } catch (e) {
      console.error(`[SUB-BOT ${entrada.id}] vinculación:`, e.message);
      if (entrada.sock === sock && !entrada.codigo && !entrada.qr) {
        vencer(entrada, 'WhatsApp no entregó el código, intenta de nuevo.');
        sock.end(undefined);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' || entrada.sock !== sock) return;
    for (const msg of messages) {
      if (!msg.message) continue;
      const hora = Number(msg.messageTimestamp) || 0;
      if (hora < Math.floor((sock.uptime || 0) / 1000) || Date.now() / 1000 - hora > 60) continue;
      if (esDeOtroBot(msg.key?.id)) continue;
      try {
        await handler(sock, msg);
      } catch (e) {
        console.error(e);
      }
    }
  });

  sock.ev.on('call', async (calls) => {
    for (const call of calls) await callUpdate(sock, call).catch((e) => console.error('call:', e.message));
  });

  sock.ev.on('group-participants.update', (update) => {
    participantsUpdate(sock, update).catch((e) => console.error('SUB-BOT participantes:', e.message));
  });

  sock.ev.on('groups.update', async (updates) => {
    for (const update of updates) await groupsUpdate(sock, update).catch((e) => console.error('SUB-BOT grupos:', e.message));
  });
}

function crearEntrada(id, datos = {}) {
  const entrada = {
    id,
    numero: id,
    estado: 'conectando',
    metodo: null,
    codigo: null,
    qr: null,
    error: null,
    origen: null,
    estricto: false,
    intentos: 0,
    rechazos: 0,
    vuelta: 0,
    desde: 0,
    caida: 0,
    timer: null,
    sock: null,
    detenido: false,
    ...datos
  };
  registro.set(id, entrada);
  return entrada;
}

export async function detenerSubBot(numero, { borrar = false } = {}) {
  const pedido = soloNumero(numero);
  const entrada = registro.get(pedido) || [...registro.values()].find((e) => e.numero === pedido);
  const id = entrada?.id || pedido;
  const existia = !!entrada || estadoSesion(id) !== 'ninguna';

  if (entrada) {
    const { sock, estado } = entrada;
    entrada.detenido = true;
    clearTimeout(entrada.timer);
    if (sock) {
      quitarConexion(sock);
      try {
        if (borrar && estado === 'activo') await Promise.race([sock.logout(), pausa(5000)]);
        else sock.end(undefined);
      } catch {}
    }
    await pausa(300);
    if (registro.get(id) === entrada) registro.delete(id);
  }
  if (borrar && !registro.has(id)) borrarSesion(id);
  return existia;
}

async function prepararNuevo(id) {
  const actual = registro.get(id);
  if (actual?.estado === 'activo') throw new Error('Ese número ya tiene un subbot conectado.');
  if (id === soloNumero(globalThis.conn?.user?.id)) throw new Error('Ese número es el del bot principal.');

  if (estadoSesion(id) === 'vinculada') {
    if (!actual) await abrir(crearEntrada(id));
    throw new Error('Ese subbot ya está vinculado y se está reconectando.');
  }

  const ocupados = idsOcupados();
  ocupados.delete(id);
  if (ocupados.size >= MAX_SUBBOTS) throw new Error(`No hay espacio: el límite es de ${MAX_SUBBOTS} subbots.`);
  await detenerSubBot(id, { borrar: true });
  if (registro.has(id)) throw new Error('Ya se está preparando ese subbot, espera unos segundos.');
}

export async function vincularSubBot(numero, metodo = 'codigo') {
  const id = soloNumero(numero);
  if (!/^\d{8,15}$/.test(id)) throw new Error('El número no es válido.');
  await prepararNuevo(id);
  await abrir(crearEntrada(id, { metodo: metodo === 'qr' ? 'qr' : 'codigo', estricto: true }));
}

export async function reiniciarSubBot(numero) {
  const id = soloNumero(numero);
  if (estadoSesion(id) !== 'vinculada') throw new Error('Ese subbot no está vinculado.');
  await detenerSubBot(id);
  if (!registro.has(id)) await abrir(crearEntrada(id));
}

export async function startSubBot(m, conn, caption = '', isCode = false, phone = '', chatId = '', commandFlags = {}) {
  const id = soloNumero(phone || m?.sender);
  if (!id) return;

  if (!m || !conn) {
    if (registro.has(id)) return;
    const sesion = estadoSesion(id);
    if (sesion === 'incompleta') return borrarSesion(id);
    if (sesion === 'vinculada') await abrir(crearEntrada(id));
    return;
  }

  try {
    await prepararNuevo(id);
  } catch (e) {
    delete commandFlags[m.sender];
    return conn.sendMessage(chatId || m.chat, { text: `⚠️ ${e.message}` }, { quoted: m });
  }

  await abrir(crearEntrada(id, {
    metodo: isCode ? 'codigo' : 'qr',
    origen: { m, conn, caption, chat: chatId || m.chat, flags: commandFlags, enviado: false }
  }));
}
