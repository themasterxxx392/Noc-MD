import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';

const tmpDir = path.join(process.cwd(), 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

function detectarTipoYMedia(quoted) {
  const msg = quoted?.message || quoted?.msg || {};
  const inner =
    msg?.viewOnceMessageV2Extension?.message ||
    msg?.viewOnceMessageV2?.message ||
    msg?.viewOnceMessage?.message ||
    msg?.ephemeralMessage?.message ||
    msg;

  const mime = String(quoted?.mimetype || '').toLowerCase();

  if (inner?.imageMessage || mime.includes('image')) {
    return { media: inner?.imageMessage || quoted, tipo: 'image', ext: 'jpg' };
  }
  if (inner?.videoMessage || inner?.ptvMessage || mime.includes('video')) {
    return { media: inner?.videoMessage || inner?.ptvMessage || quoted, tipo: 'video', ext: 'mp4' };
  }
  if (inner?.audioMessage || mime.includes('audio')) {
    return { media: inner?.audioMessage || quoted, tipo: 'audio', ext: 'ogg' };
  }
  return null;
}

let handler = async (m, { conn, usedPrefix }) => {
  if (!m.quoted) return conn.reply(m.chat, '❖ Responde a un mensaje ViewOnce.', m);

  const info = detectarTipoYMedia(m.quoted);
  if (!info) return conn.reply(m.chat, '❏ No se detectó contenido multimedia válido.', m);

  const tmpPath = path.join(tmpDir, `vo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${info.ext}`);

  try {
    await m.react('🕒');

    if (typeof m.quoted.download === 'function') {
      const data = await m.quoted.download();
      if (!data) throw new Error('No se pudo descargar con quoted.download()');

      if (Buffer.isBuffer(data)) {
        await fs.promises.writeFile(tmpPath, data);
      } else {
        await pipeline(data, fs.createWriteStream(tmpPath));
      }
    } else {
      const stream = await downloadContentFromMessage(info.media, info.tipo);
      await pipeline(stream, fs.createWriteStream(tmpPath));
    }

    const stats = fs.existsSync(tmpPath) ? fs.statSync(tmpPath) : null;
    if (!stats || stats.size === 0) throw new Error('El archivo descargado está vacío.');

    const caption = info.media?.caption || m.quoted?.text || '';
    const payload =
      info.tipo === 'video'
        ? { video: { url: tmpPath }, caption, mimetype: info.media?.mimetype || 'video/mp4' }
        : info.tipo === 'image'
          ? { image: { url: tmpPath }, caption }
          : { audio: { url: tmpPath }, mimetype: info.media?.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(info.media?.ptt) };

    await conn.sendMessage(m.chat, payload, { quoted: m });
    await m.react('✔️');
  } catch (e) {
    await m.react('✖️');
    conn.reply(m.chat, `⚠︎ Error al ver el mensaje.\n> Usa *${usedPrefix}report* para informarlo.\n\n${e.message}`, m);
  } finally {
    fs.promises.unlink(tmpPath).catch(() => {});
  }
};

handler.command = ['ver', 'viewonce', 'readvo'];
export default handler;
