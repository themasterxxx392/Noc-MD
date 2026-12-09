import fs from 'fs';
import path from 'path';
import '../config.js';

const API_URL = 'https://api.evogb.org/tools/upload';
const API_KEY = global.evogbKey ?? global.apiKey ?? 'evogb-7BKa57hD';
const SERVER = 'evogb';
const MAX_SUBIDA_BYTES = 25 * 1024 * 1024; // Ajusta si evogb admite más o menos
const tmpDir = path.join(process.cwd(), 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

function detectarExtension(mime = '', nombre = '') {
  const deNombre = path.extname(nombre || '').replace('.', '').toLowerCase();
  if (deNombre) return deNombre;
  const m = mime.toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('mp4')) return 'mp4';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('pdf')) return 'pdf';
  return 'bin';
}

function extraerLink(data) {
  if (!data || typeof data !== 'object') return null;
  return (
    data.result_url ||
    data.url ||
    data.link ||
    data.data?.result_url ||
    data.data?.url ||
    data.data?.link ||
    data.result?.url ||
    null
  );
}

let handler = async (m, { conn, usedPrefix, command }) => {
  const q = m.quoted ? m.quoted : m;
  const mime = (q.msg || q).mimetype || q.mediaType || '';
  const tieneMedia = Boolean(mime) || typeof q.download === 'function';

  if (!m.quoted && !mime) {
    return conn.reply(
      m.chat,
      `❖ Responde a una imagen, video, audio, sticker o documento con *${usedPrefix + command}* para subirlo a *${SERVER}*.`,
      m
    );
  }

  if (!tieneMedia) {
    return conn.reply(m.chat, '❏ Ese mensaje no contiene un archivo descargable.', m);
  }

  const author = global.author ?? global.info?.author ?? 'Platano67';
  const tmpFile = path.join(tmpDir, `up_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const nombreOriginal = (q.msg || q).fileName || '';
  const ext = detectarExtension(mime, nombreOriginal);
  const finalPath = `${tmpFile}.${ext}`;

  try {
    await m.react('🕒');

    const buffer = await q.download?.();
    if (!buffer || !buffer.length) {
      await m.react('✖️');
      return conn.reply(m.chat, '❏ No pude descargar el archivo citado.', m);
    }

    await fs.promises.writeFile(finalPath, buffer);
    const stats = await fs.promises.stat(finalPath);

    if (stats.size > MAX_SUBIDA_BYTES) {
      await m.react('✖️');
      const mb = (stats.size / (1024 * 1024)).toFixed(2);
      return conn.reply(
        m.chat,
        `❏ El archivo pesa *${mb} MB* y excede el límite permitido para subir a *${SERVER}* (413 Payload Too Large).`,
        m
      );
    }

    const bytes = await fs.promises.readFile(finalPath);
    const fileName = nombreOriginal || `archivo_${Date.now()}.${ext}`;

    const params = new URLSearchParams({
      server: SERVER,
      method: 'local',
      author,
      expireValue: '0',
      expireUnit: 'day'
    });

    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mime || 'application/octet-stream' }), fileName);

    const res = await fetch(`${API_URL}?${params.toString()}`, {
      method: 'POST',
      headers: {
        'x-api-key': API_KEY,
        'Accept': 'application/json'
      },
      body: form
    });

    const rawText = await res.text();
    if (res.status === 413) {
      throw new Error(`El servidor rechazó el archivo por peso excesivo (413 Payload Too Large).`);
    }

    let json;
    try {
      json = JSON.parse(rawText);
    } catch {
      throw new Error(`Respuesta no JSON (${res.status}): ${rawText.slice(0, 140)}`);
    }

    if (!res.ok || json?.status === false) {
      throw new Error(json?.message || json?.error || `Error HTTP ${res.status}`);
    }

    const link = extraerLink(json);
    if (!link) {
      throw new Error(`No vino enlace en la respuesta: ${JSON.stringify(json).slice(0, 140)}`);
    }

    await m.react('✔️');
    const pesoMB = (stats.size / (1024 * 1024)).toFixed(2);
    return conn.reply(
      m.chat,
      `❖ *Archivo subido*\n\n• *Servidor:* ${SERVER}\n• *Peso:* ${pesoMB} MB\n• *Enlace:* ${link}`,
      m
    );
  } catch (e) {
    console.error('Error en uploader:', e);
    await m.react('✖️');
    return conn.reply(
      m.chat,
      `⚠︎ Error al subir el archivo.\n> Usa *${usedPrefix}report* para informarlo.\n\n${e.message}`,
      m
    );
  } finally {
    fs.promises.unlink(finalPath).catch(() => {});
  }
};

handler.help = ['upload', 'tourl'];
handler.tags = ['tools'];
handler.command = ['upload', 'tourl', 'subir'];

export default handler;
