import fs from 'fs';
import path from 'path';
import '../config.js';

const tmpDir = path.join(process.cwd(), 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

function extraerUrl(texto = '') {
  const match = String(texto).match(/https?:\/\/[^\s<>()]+/i);
  return match ? match[0].replace(/[.,;!?]+$/, '') : null;
}

function esUrlPermitida(urlStr) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    return host === 'evogb.win' || host.endsWith('.evogb.win');
  } catch {
    return false;
  }
}

function nombreDesdeUrl(urlStr, mime = '') {
  try {
    const u = new URL(urlStr);
    const base = decodeURIComponent(path.basename(u.pathname || '')).trim();
    if (base && base.includes('.')) return base;
  } catch {}
  if (mime.includes('jpeg') || mime.includes('jpg')) return `archivo_${Date.now()}.jpg`;
  if (mime.includes('png')) return `archivo_${Date.now()}.png`;
  if (mime.includes('webp')) return `archivo_${Date.now()}.webp`;
  if (mime.includes('gif')) return `archivo_${Date.now()}.gif`;
  if (mime.includes('mp4')) return `video_${Date.now()}.mp4`;
  if (mime.includes('ogg') || mime.includes('opus')) return `audio_${Date.now()}.ogg`;
  if (mime.includes('mpeg') || mime.includes('mp3')) return `audio_${Date.now()}.mp3`;
  if (mime.includes('pdf')) return `documento_${Date.now()}.pdf`;
  return `archivo_${Date.now()}.bin`;
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
  const fuenteTexto = text || m.quoted?.text || m.quoted?.caption || '';
  const url = extraerUrl(fuenteTexto);

  if (!url) {
    return conn.reply(
      m.chat,
      `❖ Pasa o responde a un enlace de *evogb.win* con *${usedPrefix + command}* para descargarlo.`,
      m
    );
  }

  if (!esUrlPermitida(url)) {
    return conn.reply(m.chat, '❏ Solo se admiten enlaces de *evogb.win* o sus subdominios.', m);
  }

  let filePath = null;

  try {
    await m.react('🕒');

    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`No se pudo descargar el archivo (HTTP ${res.status}).`);
    }

    const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);

    if (!buffer.length) {
      throw new Error('El archivo descargado está vacío.');
    }

    const fileName = nombreDesdeUrl(url, mime);
    filePath = path.join(tmpDir, `dl_${Date.now()}_${fileName}`);
    await fs.promises.writeFile(filePath, buffer);

    if (mime.startsWith('image/') && mime !== 'image/webp') {
      await conn.sendMessage(m.chat, { image: buffer, caption: `❖ *${fileName}*` }, { quoted: m });
    } else if (mime.startsWith('video/')) {
      await conn.sendMessage(m.chat, { video: buffer, caption: `❖ *${fileName}*` }, { quoted: m });
    } else if (mime.startsWith('audio/')) {
      await conn.sendMessage(
        m.chat,
        { audio: buffer, mimetype: mime || 'audio/mpeg', ptt: false },
        { quoted: m }
      );
    } else {
      await conn.sendMessage(
        m.chat,
        {
          document: buffer,
          fileName,
          mimetype: mime || 'application/octet-stream'
        },
        { quoted: m }
      );
    }

    await m.react('✔️');
  } catch (err) {
    console.error('Error en descarga evogb:', err);
    await m.react('✖️');
    return conn.reply(
      m.chat,
      `⚠︎ No pude descargar el archivo.\n> Usa *${usedPrefix}report* para informarlo.\n\n${err.message}`,
      m
    );
  } finally {
    if (filePath) fs.promises.unlink(filePath).catch(() => {});
  }
};

handler.help = ['dl', 'bajar'];
handler.tags = ['tools'];
handler.command = ['dl', 'bajar'];

export default handler;
